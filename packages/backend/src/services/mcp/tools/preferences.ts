import { DEFAULT_BANK_SYNC_HOURS_UTC, DEFAULT_DASHBOARD_LAYOUT, assignDashboardWidgetIds } from '@bt/shared/types';
import { recordId } from '@common/lib/zod/custom-types';
import { ZodSettingsPatchSchema } from '@models/user-settings.model';
import type { RedactedSettingsSchema } from '@services/user-settings/redact-key-material';
import { z } from 'zod';

const scheduled = { includePlanned: z.boolean(), includeRecurring: z.boolean() };
const categorySort = z.enum(['custom', 'spend-desc', 'spend-asc']);
const budgetSort = z.enum([...categorySort.options, 'overspent']);

// Widget config is an arbitrary JSON record. Only these typed fields cross the MCP boundary.
const widgetFields: Record<string, Record<string, z.ZodType>> = {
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
      widgetId: z.string().refine((id) => Object.hasOwn(widgetFields, id)),
      instanceId: widgetInstanceId,
      config: z.record(z.string(), z.unknown()).refine((value) => Object.keys(value).length > 0),
    })
    .refine(
      ({ widgetId, config }) =>
        Object.hasOwn(widgetSchemas, widgetId) && widgetSchemas[widgetId]!.safeParse(config).success,
      'Unsupported setting or value for this widget type.',
    )
    .optional(),
};

export function preferencesForMcp({ settings: stored }: { settings: RedactedSettingsSchema }) {
  const widgets = stored.dashboard?.widgets;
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
      widgets: assignDashboardWidgetIds({ widgets: widgets?.length ? widgets : DEFAULT_DASHBOARD_LAYOUT }).flatMap(
        ({ widgetId, id, config, x, y, w, h }) => {
          if (!Object.hasOwn(widgetFields, widgetId) || !widgetInstanceId.safeParse(id).success) return [];
          const fields = widgetFields[widgetId]!;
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
            visible.excludedCategoryIds = config.excludedCategoryIds.flatMap(
              (id) => recordId().safeParse(id).data ?? [],
            );
          }
          const configurable = z.toJSONSchema(widgetSchemas[widgetId]!).properties;
          const placement =
            x !== undefined && y !== undefined && w !== undefined && h !== undefined ? { x, y, w, h } : undefined;
          return [{ widgetId, instanceId: id, config: visible, configurable, placement }];
        },
      ),
    },
  };
}
