import { placeWidgets } from '@bt/shared/dashboard/place-widgets';
import {
  DASHBOARD_WIDGET_TYPES,
  type DashboardWidgetType,
  isDashboardWidgetType,
} from '@bt/shared/dashboard/widget-types';
import {
  DASHBOARD_GRID_COLS,
  DASHBOARD_WIDGET_MAX_H,
  DEFAULT_BANK_SYNC_HOURS_UTC,
  DEFAULT_DASHBOARD_LAYOUT,
  assignDashboardWidgetIds,
} from '@bt/shared/types';
import { recordId } from '@common/lib/zod/custom-types';
import { DASHBOARD_GRID_MAX_ROWS, ZodSettingsPatchSchema } from '@models/user-settings.model';
import type { RedactedSettingsSchema } from '@services/user-settings/redact-key-material';
import { z } from 'zod';

const scheduled = { includePlanned: z.boolean(), includeRecurring: z.boolean() };
const categorySort = z.enum(['custom', 'spend-desc', 'spend-asc']);
const budgetSort = z.enum([...categorySort.options, 'overspent']);

// Widget config is an arbitrary JSON record. Only these typed fields cross the MCP boundary.
const widgetFields: Record<DashboardWidgetType, Record<string, z.ZodType>> = {
  'balance-trend': {
    ...scheduled,
    fitToLatestData: z.boolean(),
    includeVehiclesInTotal: z.boolean(),
    includeVenturesInTotal: z.boolean(),
    includeRealAssetsInTotal: z.boolean(),
    includeLoansInTotal: z.boolean(),
    spikesEnabled: z.boolean(),
    spikePercentThreshold: z.number().min(1).max(50),
    spikeAbsoluteThreshold: z.number().min(1).max(10000),
    spikeMaxCount: z.int().min(1).max(20),
  },
  'cash-flow': { ...scheduled, showSavingsRateLine: z.boolean() },
  'spending-categories': { ...scheduled, showIncome: z.boolean() },
  'spending-pace': {
    includePlanned: z.boolean(),
    compare: z.enum(['last', 'avg']),
    spikePercent: z.int().min(1).max(100),
  },
  'category-spending-tracker': { ...scheduled, showTrend: z.boolean(), sortBy: categorySort },
  budget: { sortBy: budgetSort },
  'latest-records': {
    ...scheduled,
    showAccount: z.boolean(),
    excludeTransfers: z.boolean(),
    excludeOutOfWallet: z.boolean(),
    excludeBalanceAdjustments: z.boolean(),
    tagsVariant: z.enum(['chips', 'rails']),
  },
  'subscriptions-overview': {
    showStrip: z.boolean(),
    lookbackMonths: z.literal([1, 3, 6, 12]),
    type: z.enum(['', 'subscription', 'bill', 'installment']),
  },
  'net-worth': {
    includeVehicles: z.boolean(),
    includeVentures: z.boolean(),
    includeRealAssets: z.boolean(),
    includeLoans: z.boolean(),
  },
  'tag-analysis': { includeTransfers: z.boolean(), percentBase: z.enum(['income', 'tags']) },
  'fire-progress': { style: z.enum(['ring', 'numbers']) },
  goals: { showReached: z.boolean() },
  taxes: { months: z.enum(['3', '6', '12']) },
  'cash-accounts': {},
  'assets-liabilities': {},
  'credit-utilization': {},
  'planned-overview': {},
  trackers: {},
};

// Keep per-widget options in get_preferences rather than repeating them in every tools/list.
const widgetSchemas = Object.fromEntries(
  Object.entries(widgetFields).map(([key, fields]) => [
    key,
    z
      .strictObject({
        ...fields,
        moveToTop: z.literal(true).describe('Move this widget to the top left once, keeping its size.'),
      })
      .partial(),
  ]),
);
export const widgetInstanceId = z
  .string()
  .max(100)
  .regex(/^[a-zA-Z0-9_-]+$/);
const settings = ZodSettingsPatchSchema.shape;
// Listed loosely to keep tools/list small; the settings service checks the grid and type limits.
const placementInput = z
  .partialRecord(z.enum(['x', 'y', 'w', 'h']), z.int().min(0).max(DASHBOARD_GRID_MAX_ROWS))
  .refine((value) => Object.keys(value).length > 0)
  .optional();
const dashboard = settings.dashboard.unwrap().pick({ density: true, freePlacement: true }).strict();

export const preferenceInput = {
  bankSyncHoursUtc: settings.bankSyncHoursUtc.describe('Two UTC hours (0-23). Repeat the hour to sync once a day.'),
  importPendingBankTransactions: settings.importPendingBankTransactions,
  matchTransfersWithManualAccounts: settings.matchTransfersWithManualAccounts,
  includeCreditLimitInStats: settings.includeCreditLimitInStats,
  forceIncludeScheduled: settings.forceIncludeScheduled,
  dashboard: dashboard.refine((value) => Object.keys(value).length > 0).optional(),
  widget: z
    .strictObject({
      widgetId: z.string().refine(isDashboardWidgetType),
      instanceId: widgetInstanceId,
      config: z
        .record(z.string(), z.unknown())
        .refine((value) => Object.keys(value).length > 0)
        .optional(),
      placement: placementInput,
      remove: z.literal(true).optional(),
    })
    .refine(
      ({ widgetId, config }) =>
        isDashboardWidgetType(widgetId) && (!config || widgetSchemas[widgetId]!.safeParse(config).success),
      'Unsupported setting or value for this widget type.',
    )
    .refine(
      ({ config, placement, remove }) => (remove ? !config && !placement : config || placement),
      'Supply config, placement or both, or only remove.',
    )
    .refine(({ config, placement }) => !(config?.moveToTop && placement), 'Use moveToTop or placement, not both.')
    .optional(),
  addWidget: z.strictObject({ widgetId: z.string(), placement: placementInput }).optional(),
};

// Returned with the widgets instead of in the tool description, which every tools/list repeats.
const layoutRules = [
  `Placement counts cells in a ${DASHBOARD_GRID_COLS}-column grid: x + w is at most ${DASHBOARD_GRID_COLS}, h at most ${DASHBOARD_WIDGET_MAX_H}, and w and h at least the type’s minSize.`,
  'Omitted fields keep their value. Widgets that a placement covers move down.',
  'With freePlacement off, moving a widget first closes the gap it leaves, then puts it at x, y in the resulting grid, then stacks everything upward. In a column of 6-high widgets A, B, C, moving A to y 6 gives B, A, C and moving it to y 12 gives B, C, A.',
  'A new widget takes the first free space that fits its size. An x or y you give replaces that coordinate, even on its own, so the widget can land on others and push them down.',
  'widget.remove deletes the instance and its settings. The last widget cannot be removed.',
].join(' ');

export function preferencesForMcp({ settings: stored }: { settings: RedactedSettingsSchema }) {
  const saved = stored.dashboard?.widgets;
  // Computed the way the web shows them, so a layout saved without positions still reads as placed.
  const widgets = placeWidgets({
    widgets: assignDashboardWidgetIds({ widgets: saved?.length ? saved : DEFAULT_DASHBOARD_LAYOUT }).filter(
      ({ widgetId }) => isDashboardWidgetType(widgetId),
    ),
  });
  const placedTypes = new Set<string>(widgets.map(({ widgetId }) => widgetId));
  return {
    bankSyncHoursUtc: settings.bankSyncHoursUtc
      .unwrap()
      .catch(DEFAULT_BANK_SYNC_HOURS_UTC)
      .parse(stored.bankSyncHoursUtc),
    importPendingBankTransactions: stored.importPendingBankTransactions === true,
    matchTransfersWithManualAccounts: stored.matchTransfersWithManualAccounts === true,
    includeCreditLimitInStats: stored.includeCreditLimitInStats === true,
    forceIncludeScheduled: stored.forceIncludeScheduled === true,
    dashboard: {
      density: dashboard.shape.density.unwrap().catch('standard').parse(stored.dashboard?.density),
      freePlacement: stored.dashboard?.freePlacement === true,
      layoutRules,
      widgetTypes: Object.entries(DASHBOARD_WIDGET_TYPES).map(
        ([widgetId, { defaultW, defaultH, minW, minH, multiInstance }]) => ({
          widgetId,
          defaultSize: { w: defaultW, h: defaultH },
          minSize: { w: minW, h: minH },
          multiInstance,
          canAdd: multiInstance || !placedTypes.has(widgetId),
        }),
      ),
      widgets: widgets.flatMap(({ widgetId, id, config, x, y, w, h }) => {
        if (!isDashboardWidgetType(widgetId) || !widgetInstanceId.safeParse(id).success) return [];
        const fields = widgetFields[widgetId];
        const visible: Record<string, unknown> = {};
        for (const [key, schema] of Object.entries(fields)) {
          // Older clients stored includeRecurring as includeScheduled or a boolean string.
          let value = config?.[key];
          if (key === 'includeRecurring') {
            value ??= config?.includeScheduled;
            if (value === 'true' || value === 'false') value = value === 'true';
          }
          const parsed = schema.safeParse(value);
          if (parsed.success) visible[key] = parsed.data;
        }
        // Category filters are readable even though this tool cannot change them.
        if (
          ['spending-pace', 'cash-flow', 'spending-categories', 'latest-records'].includes(widgetId) &&
          Array.isArray(config?.excludedCategoryIds)
        ) {
          visible.excludedCategoryIds = config.excludedCategoryIds.flatMap((id) => recordId().safeParse(id).data ?? []);
        }
        const configurable = z.toJSONSchema(widgetSchemas[widgetId]!).properties;
        return [{ widgetId, instanceId: id, config: visible, configurable, placement: { x, y, w, h } }];
      }),
    },
  };
}
