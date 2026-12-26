import { compactUpward, placeWidgets, resizeWidget, sortByPosition } from '@bt/shared/dashboard/place-widgets';
import { DASHBOARD_WIDGET_TYPES, isDashboardWidgetType } from '@bt/shared/dashboard/widget-types';
import {
  DASHBOARD_GRID_COLS,
  DASHBOARD_WIDGET_MAX_H,
  DEFAULT_DASHBOARD_LAYOUT,
  type PlacedDashboardWidget,
  assignDashboardWidgetIds,
} from '@bt/shared/types';
import { ValidationError } from '@js/errors';
import type { SettingsSchema } from '@models/user-settings.model';
import partition from 'lodash/partition';

type Dashboard = NonNullable<SettingsSchema['dashboard']>;
type WidgetPlacement = Partial<Pick<PlacedDashboardWidget, 'x' | 'y' | 'w' | 'h'>>;

/** Edits to single widgets, so a caller never has to send the whole layout. */
export interface DashboardWidgetEdits {
  widget?: {
    widgetId: string;
    instanceId: string;
    config?: Record<string, unknown>;
    placement?: WidgetPlacement;
    remove?: boolean;
  };
  addWidget?: { widgetId: string; placement?: WidgetPlacement };
}

/** Checks only the dimensions given, so a widget already below a later-raised minimum can still move. */
const assertSize = ({ widgetId, w, h }: { widgetId: string } & Pick<WidgetPlacement, 'w' | 'h'>) => {
  if (!isDashboardWidgetType(widgetId)) return;
  const { minW, minH } = DASHBOARD_WIDGET_TYPES[widgetId];
  if (
    (w !== undefined && (w < minW || w > DASHBOARD_GRID_COLS)) ||
    (h !== undefined && (h < minH || h > DASHBOARD_WIDGET_MAX_H))
  ) {
    throw new ValidationError({
      message: `This widget takes ${minW}-${DASHBOARD_GRID_COLS} columns and ${minH}-${DASHBOARD_WIDGET_MAX_H} rows.`,
    });
  }
};

/** Applies the given fields of `placement`; the widgets it lands on move down. */
const placeInstance = <T extends PlacedDashboardWidget>({
  widgets,
  id,
  placement,
  stackUpward,
}: {
  widgets: T[];
  id: string;
  placement: WidgetPlacement;
  stackUpward: boolean;
}): T[] => {
  const target = widgets.find((item) => item.id === id)!;
  const { x = target.x, y = target.y, w = target.w, h = target.h } = placement;

  assertSize({ widgetId: target.widgetId, ...placement });
  if (x + w > DASHBOARD_GRID_COLS) {
    throw new ValidationError({ message: `x + w must not exceed the ${DASHBOARD_GRID_COLS} grid columns.` });
  }

  // Close the gap the widget leaves first. Otherwise a widget moved down would push the ones it
  // lands on below it, and stacking upward would return it to where it started.
  const isMoved = x !== target.x || y !== target.y;
  const rest = widgets.filter((item) => item.id !== id);
  const others = isMoved && stackUpward ? compactUpward({ widgets: rest }) : rest;
  return resizeWidget({ widgets: [target, ...others], id, rect: { x, y, w, h }, stackUpward });
};

export function editDashboardWidgets({
  dashboard,
  widget,
  addWidget,
}: DashboardWidgetEdits & { dashboard: Partial<Dashboard> | undefined }): Dashboard['widgets'] {
  const stackUpward = !dashboard?.freePlacement;
  let widgets: Dashboard['widgets'] = dashboard?.widgets?.length ? dashboard.widgets : DEFAULT_DASHBOARD_LAYOUT;

  // A move is a one-time command. Never persist it as a preference that could undo a drag.
  const { moveToTop, ...config } = widget?.config ?? {};
  if (widget) {
    const target = widgets.find((item) => item.id === widget.instanceId && item.widgetId === widget.widgetId);
    if (!target) throw new ValidationError({ message: 'Widget instance is not on this dashboard.' });
    if (Object.keys(config).length) {
      widgets = widgets.map((item) => (item === target ? { ...item, config: { ...item.config, ...config } } : item));
    }
    // Config edits leave an unplaced layout unplaced.
    if (moveToTop !== true && !widget.placement && !widget.remove) return widgets;
  }

  if (addWidget) {
    const { widgetId, placement } = addWidget;
    if (!isDashboardWidgetType(widgetId)) {
      throw new ValidationError({ message: 'Unknown widget type. Choose one from widgetTypes in get_preferences.' });
    }
    const { defaultW, defaultH, multiInstance } = DASHBOARD_WIDGET_TYPES[widgetId];
    if (!multiInstance && widgets.some((item) => item.widgetId === widgetId)) {
      throw new ValidationError({ message: 'This widget type is already on the dashboard and allows one instance.' });
    }
    // First-fit searches with this size, so the space it finds holds the size asked for.
    const { w = defaultW, h = defaultH } = placement ?? {};
    assertSize({ widgetId, w, h });
    widgets = [...widgets, { widgetId, w, h }];
  }

  // The web hides types it does not know. They keep their entry but take no grid space.
  const [shown, hidden] = partition(assignDashboardWidgetIds({ widgets }), ({ widgetId }) =>
    isDashboardWidgetType(widgetId),
  );
  let placed = placeWidgets({ widgets: shown });

  if (widget?.remove) {
    // An empty saved layout reads as never saved and brings the default widgets back.
    if (placed.length === 1) {
      throw new ValidationError({ message: 'Keep at least one widget. Add another before removing the last one.' });
    }
    placed = placed.filter((item) => item.id !== widget.instanceId);
    if (stackUpward) placed = compactUpward({ widgets: placed });
  } else if (moveToTop === true) {
    const { id, w, h } = placed.find((item) => item.id === widget!.instanceId)!;
    placed = resizeWidget({ widgets: placed, id, rect: { x: 0, y: 0, w, h }, stackUpward });
  } else {
    const id = widget?.instanceId ?? placed.at(-1)!.id;
    const placement = widget?.placement ?? addWidget?.placement;
    if (placement) placed = placeInstance({ widgets: placed, id, placement, stackUpward });
  }

  return [...sortByPosition({ widgets: placed }), ...hidden];
}
