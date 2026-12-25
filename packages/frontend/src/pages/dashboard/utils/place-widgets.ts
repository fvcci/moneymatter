import type { DashboardDensity, PlacedDashboardWidget } from '@/api/user-settings';
import { clamp } from '@bt/shared/dashboard/place-widgets';
import { DASHBOARD_GRID_COLS, DASHBOARD_WIDGET_MAX_H } from '@bt/shared/types';

export { DASHBOARD_GRID_COLS, DASHBOARD_WIDGET_MAX_H };
export const DASHBOARD_ROW_HEIGHT_PX = 50;
export const DASHBOARD_GAP_PX: Record<DashboardDensity, number> = { tight: 4, compact: 8, standard: 16 };

export { clamp, compactUpward, placeWidgets, resizeWidget, sortByPosition } from '@bt/shared/dashboard/place-widgets';
type Rect = Pick<PlacedDashboardWidget, 'x' | 'y' | 'w' | 'h'>;
const BUDGET_WIDGET_ID = 'budget';

/** A display order only: positions stay as they are, and a dashboard without the budget keeps its order. */
export const budgetFirst = <T extends PlacedDashboardWidget>({ widgets }: { widgets: T[] }): T[] => [
  ...widgets.filter((widget) => widget.widgetId === BUDGET_WIDGET_ID),
  ...widgets.filter((widget) => widget.widgetId !== BUDGET_WIDGET_ID),
];

export type ResizeEdge = 'w' | 'e' | 's' | 'sw' | 'se';

/** The rect after dragging `edge` by whole cells, kept inside the grid and the size limits. */
export function resizeRect({
  start,
  edge,
  dCols,
  dRows,
  minW,
  minH,
}: {
  start: Rect;
  edge: ResizeEdge;
  dCols: number;
  dRows: number;
  minW: number;
  minH: number;
}): Rect {
  let { x, w, h } = start;
  if (edge.includes('e')) {
    w = clamp({ value: start.w + dCols, min: minW, max: DASHBOARD_GRID_COLS - start.x });
  }
  if (edge.includes('w')) {
    x = clamp({ value: start.x + dCols, min: 0, max: start.x + start.w - minW });
    w = start.x + start.w - x;
  }
  if (edge.includes('s')) {
    h = clamp({ value: start.h + dRows, min: minH, max: DASHBOARD_WIDGET_MAX_H });
  }
  return { x, y: start.y, w, h };
}

/** `next`, with every widget whose rect matches its `previous` one swapped for that previous object. */
export const keepUnchangedWidgets = <T extends PlacedDashboardWidget>({
  previous,
  next,
}: {
  previous: T[];
  next: T[];
}): T[] => {
  const previousById = new Map(previous.map((widget) => [widget.id, widget]));
  return next.map((widget) => {
    const before = previousById.get(widget.id);
    return before && before.x === widget.x && before.y === widget.y && before.w === widget.w && before.h === widget.h
      ? before
      : widget;
  });
};

export const toStoredWidget = ({ widgetId, id, x, y, w, h, config }: PlacedDashboardWidget): PlacedDashboardWidget =>
  config ? { widgetId, id, x, y, w, h, config } : { widgetId, id, x, y, w, h };
