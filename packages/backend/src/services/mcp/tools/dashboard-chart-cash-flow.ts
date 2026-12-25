import {
  type CashFlowTotals,
  computeProjectedTotals,
  computeRecordedComparison,
  computeSavingsRate,
  computeTrendBuckets,
  computeUpcoming,
  getCashFlowRanges,
  sliceCashFlowTotals,
} from '@bt/shared/dashboard/cash-flow';
import type { RecordId } from '@bt/shared/types';
import { getCashFlowReport } from '@services/stats/reports/cash-flow.report';
import { format, parseISO } from 'date-fns';

export async function getCashFlowChart({
  userId,
  timezone,
  from,
  to,
  today,
  payday,
  excludedCategoryIds,
  includePlanned,
  includeRecurring,
}: {
  userId: number;
  timezone: string;
  from: string;
  to: string;
  today: string;
  payday: number;
  excludedCategoryIds: RecordId[];
  includePlanned: boolean;
  includeRecurring: boolean;
}) {
  const period = { from: parseISO(from), to: parseISO(to) };
  const ranges = getCashFlowRanges({ period, payday, today: parseISO(today) });
  const { windows, aligned, previous, trailing } = ranges;
  const dates = ({ from, to }: typeof period) => ({ from: format(from, 'yyyy-MM-dd'), to: format(to, 'yyyy-MM-dd') });
  const query = { userId, timezone, granularity: 'monthly' as const, excludedCategoryIds, excludePlanned: true };
  const canProject = to >= today;
  const [history, exact, previousExact, scheduled, trailingExact] = await Promise.all([
    getCashFlowReport({
      ...query,
      from: format(windows[0].from, 'yyyy-MM-dd'),
      to,
      granularity: ranges.granularity,
      alignToPayday: ranges.alignToPayday,
    }),
    aligned ? null : getCashFlowReport({ ...query, from, to }),
    aligned ? null : getCashFlowReport({ ...query, ...dates(previous) }),
    canProject && (includePlanned || includeRecurring)
      ? getCashFlowReport({ ...query, from, to, excludePlanned: !includePlanned, includeRecurring })
      : null,
    ranges.needsTrailingQuery ? getCashFlowReport({ ...query, ...dates(trailing) }) : null,
  ]);
  const { periods } = history;
  const posted = exact?.totals ?? sliceCashFlowTotals({ periods, ...period });
  const previousNetFlow = previousExact?.totals.netFlow ?? sliceCashFlowTotals({ periods, ...previous }).netFlow;
  const comparison = computeRecordedComparison({ ranges, periods, posted, previousNetFlow });
  const upcoming = computeUpcoming({ posted, withScheduled: scheduled?.totals ?? posted });
  const projected = computeProjectedTotals({ posted, upcoming });
  const trend = (totals: CashFlowTotals) =>
    computeTrendBuckets({ windows, periods, posted: totals }).map((bucket) => ({
      ...dates(bucket),
      income: bucket.income,
      netFlow: bucket.netFlow,
      savingsRate: computeSavingsRate(bucket),
    }));

  return {
    posted: { ...posted, savingsRate: computeSavingsRate(posted) },
    previousNetFlow: comparison.previous.netFlow,
    comparison: {
      current: { ...dates(comparison.current), netFlow: comparison.current.netFlow },
      previous: { ...dates(comparison.previous), netFlow: comparison.previous.netFlow },
    },
    trailingSavingsPeriod: dates(trailing),
    trailingSavingsRate: computeSavingsRate(trailingExact?.totals ?? sliceCashFlowTotals({ periods, ...trailing })),
    trendBasis: aligned ? 'whole-periods' : 'past-bars-by-monthly-bucket-start',
    trend: trend(posted),
    projection: canProject
      ? {
          upcoming,
          totals: { ...projected, savingsRate: computeSavingsRate(projected) },
          projectedNet: projected.netFlow,
          previousNetFlow,
          comparison: {
            current: { from, to, netFlow: projected.netFlow },
            previous: { ...dates(previous), netFlow: previousNetFlow },
          },
          trend: trend(projected),
        }
      : null,
  };
}
