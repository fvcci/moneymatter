import {
  COMPARISON_MONTHS,
  computeSpendingPace,
  getPayMonth,
  parseCompareMode,
  parseSpikePercent,
  spikeDays,
  splitDailyExpenses,
  upcomingPlannedExpenses,
} from '@bt/shared/dashboard/spending-pace';
import type { RecordId } from '@bt/shared/types';
import { getCashFlowReport } from '@services/stats/reports/cash-flow.report';
import { addDays, format, parseISO, subMonths } from 'date-fns';

export const getSpendingPaceChart = async ({
  userId,
  timezone,
  today,
  payday,
  excludedCategoryIds,
  includePlanned,
  config,
}: {
  userId: number;
  timezone: string;
  today: string;
  payday: number;
  excludedCategoryIds: RecordId[];
  includePlanned: boolean;
  config: Record<string, unknown>;
}) => {
  // The caller already resolved today in the user's timezone. Keep these as calendar dates.
  const now = parseISO(today);
  const { start, end, daysInMonth, todayIndex, daysLeft } = getPayMonth({ now, payday });
  const query = {
    userId,
    timezone,
    from: format(subMonths(start, COMPARISON_MONTHS), 'yyyy-MM-dd'),
    to: format(end, 'yyyy-MM-dd'),
    granularity: 'daily' as const,
    excludedCategoryIds: excludedCategoryIds.length ? excludedCategoryIds : undefined,
  };
  const [actual, planned] = await Promise.all([
    getCashFlowReport({ ...query, excludePlanned: true }),
    includePlanned ? getCashFlowReport(query) : null,
  ]);
  const { currentMonth, fullMonths } = splitDailyExpenses({ periods: actual.periods, now, payday });
  const compare = parseCompareMode({ value: config.compare });
  const percent = parseSpikePercent({ value: config.spikePercent });
  const pace = computeSpendingPace({
    currentMonth,
    comparisonMonths: compare === 'last' ? fullMonths.slice(-1) : fullMonths,
    daysInMonth,
    plannedExpenses: planned
      ? upcomingPlannedExpenses({ actualPeriods: actual.periods, withPlannedPeriods: planned.periods, now, payday })
      : [],
  });
  const spikes = compare === 'last' ? spikeDays({ values: fullMonths.at(-1) ?? [], percent }) : [];
  return {
    from: format(start, 'yyyy-MM-dd'),
    to: query.to,
    compare,
    hasForecast: pace.comparison !== null && daysLeft > 0,
    forecastSpikeDates: spikes
      .filter((day) => day > todayIndex && day < daysInMonth)
      .map((day) => format(addDays(start, day), 'yyyy-MM-dd')),
    ...pace,
  };
};
