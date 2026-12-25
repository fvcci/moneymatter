import { getPayPeriod } from '@bt/shared/dashboard/pay-period';
import { readScheduledFlags, readWidgetConfigFlag } from '@bt/shared/dashboard/scheduled-flags';
import { INCLUDE_PLANNED_DEFAULT } from '@bt/shared/dashboard/spending-pace';
import {
  DEFAULT_DASHBOARD_LAYOUT,
  MAX_BALANCE_FORECAST_RANGE_DAYS,
  TRANSACTION_TYPES,
  assignDashboardWidgetIds,
} from '@bt/shared/types';
import { getReportBaseCurrencyPrecision } from '@common/lib/currency-precision';
import { recordId } from '@common/lib/zod/custom-types';
import { Money } from '@common/types/money';
import { toZonedDateString } from '@common/utils/date';
import { ValidationError } from '@js/errors';
import { getSpendingsByCategoriesReport } from '@services/stats/reports/spendings-by-categories.report';
import { getUserSettings } from '@services/user-settings/get-user-settings';
import { getUserTimezone } from '@services/user-settings/get-user-timezone';
import { differenceInCalendarDays, format, parseISO } from 'date-fns';
import { z } from 'zod';

import { defineTool } from '../define-tool';
import { getBalanceTrendChart } from './dashboard-chart-balance-trend';
import { getCashFlowChart } from './dashboard-chart-cash-flow';
import { getSpendingPaceChart } from './dashboard-chart-spending-pace';
import { widgetInstanceId } from './preferences';
import { assertStatsRangeOrder, statsRangeInput } from './stats-input';

export const getDashboardChartTool = defineTool({
  name: 'get_dashboard_chart',
  toolset: 'core',
  access: 'read',
  description:
    'Read dashboard figures and projections in base currency with saved widget settings or defaults. Supply both dates or neither for the current pay period. Spending pace always uses the current pay period. Excludes unsaved what-if income.',
  input: {
    chart: z.enum(['cash-flow', 'balance-trend', 'spending-pace', 'spending-categories']),
    instanceId: widgetInstanceId.optional().describe('From get_preferences. Required for duplicate widgets.'),
    from: statsRangeInput.from.optional(),
    to: statsRangeInput.to.optional(),
  },
  run: async ({ userId, args }) => {
    const { chart, instanceId } = args;
    if (args.from && args.to) {
      assertStatsRangeOrder({ from: args.from, to: args.to });
      if (
        chart === 'balance-trend' &&
        differenceInCalendarDays(parseISO(args.to), parseISO(args.from)) >= MAX_BALANCE_FORECAST_RANGE_DAYS
      ) {
        throw new ValidationError({
          message: `Request Balance Trend in windows of at most ${MAX_BALANCE_FORECAST_RANGE_DAYS} days.`,
        });
      }
    } else if (args.from || args.to) {
      throw new ValidationError({ message: 'Supply both from and to, or omit both.' });
    }

    const [settings, timezone, { code: currencyCode }] = await Promise.all([
      getUserSettings({ userId }),
      getUserTimezone({ userId }),
      getReportBaseCurrencyPrecision({ userId }),
    ]);
    const saved = settings.dashboard?.widgets;
    const widgets = assignDashboardWidgetIds({ widgets: saved?.length ? saved : DEFAULT_DASHBOARD_LAYOUT });
    const matching = widgets.filter((widget) => widget.widgetId === chart && (!instanceId || widget.id === instanceId));
    if (matching.length > 1 || (instanceId && !matching.length)) {
      throw new ValidationError({ message: 'Choose a matching instanceId for this chart from get_preferences.' });
    }
    const config = matching[0]?.config ?? {};
    const excludedCategoryIds = Array.isArray(config.excludedCategoryIds)
      ? config.excludedCategoryIds.flatMap((id) => recordId().safeParse(id).data ?? [])
      : [];
    const today = toZonedDateString({ date: new Date(), timezone });
    const payday = settings.payday ?? 1;
    const current = getPayPeriod({ date: parseISO(today), payday });
    const currentFrom = format(current.from, 'yyyy-MM-dd');
    const currentTo = format(current.to, 'yyyy-MM-dd');
    const from = args.from ?? currentFrom;
    const to = args.to ?? currentTo;
    const context = {
      chart,
      instanceId: widgetInstanceId.safeParse(matching[0]?.id).data ?? null,
      currencyCode,
      timezone,
      today,
    };

    // Spending Pace has its own planned switch and ignores the global scheduled-payment override.
    if (chart === 'spending-pace') {
      if (from !== currentFrom || to !== currentTo) {
        throw new ValidationError({ message: 'Spending pace covers the current pay period only. Omit both dates.' });
      }
      const includePlanned = readWidgetConfigFlag({
        config,
        key: 'includePlanned',
        defaultValue: INCLUDE_PLANNED_DEFAULT,
      });
      const pace = await getSpendingPaceChart({
        userId,
        timezone,
        today,
        payday,
        excludedCategoryIds,
        includePlanned,
        config,
      });
      return { ...context, includePlanned, ...pace };
    }

    const flags = readScheduledFlags({
      config,
      isForcedGlobally: settings.forceIncludeScheduled === true,
      plannedDefault: true,
      recurringDefault: chart === 'cash-flow',
    });
    const result = { ...context, from, to, ...flags };
    const query = { userId, timezone, from, to };
    if (chart === 'balance-trend') {
      return { ...result, ...(await getBalanceTrendChart({ ...query, ...flags, today, config })) };
    }
    if (chart === 'cash-flow') {
      return { ...result, ...(await getCashFlowChart({ ...query, ...flags, today, payday, excludedCategoryIds })) };
    }

    const transactionType = config.showIncome === true ? TRANSACTION_TYPES.income : TRANSACTION_TYPES.expense;
    const breakdown = await getSpendingsByCategoriesReport({
      ...query,
      transactionType,
      excludedCategoryIds,
      excludePlanned: !flags.includePlanned,
      includeRecurring: flags.includeRecurring,
    });
    // The dashboard donut omits nonpositive slices, including categories with net refunds.
    const categories = Object.entries(breakdown)
      .filter(([id, data]) => !excludedCategoryIds.some((excluded) => excluded === id) && data.amount > 0)
      .map(([categoryId, { name, amount }]) => ({ categoryId, name, amount }));
    const total = categories.reduce((sum, row) => sum.add(Money.fromDecimal(row.amount)), Money.zero()).toNumber();
    return { ...result, transactionType, categories, total };
  },
});
