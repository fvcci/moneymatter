import {
  type CashFlowTotals,
  computeProjectedNet,
  computeSavingsRate,
  computeTrendBuckets,
  computeTrendPeriods,
  computeUpcoming,
  roundAmount,
  sliceCashFlowTotals,
} from '@bt/shared/dashboard/cash-flow';
import { getPrevPeriod, isFullMonthPeriod, isMonthAligned } from '@bt/shared/dashboard/pay-period';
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
  const previous = getPrevPeriod({ period, payday });
  const windows = computeTrendPeriods({ ...period, payday });
  const aligned = isMonthAligned({ period, payday });
  const query = { userId, timezone, granularity: 'monthly' as const, excludedCategoryIds, excludePlanned: true };
  const canProject = to >= today;
  // As in the widget, monthly buckets feed the bars. Custom ranges need separate headline totals.
  const [history, exact, previousExact, scheduled] = await Promise.all([
    getCashFlowReport({
      ...query,
      from: format(windows[0].from, 'yyyy-MM-dd'),
      to,
      alignToPayday: isFullMonthPeriod({ period, payday }),
    }),
    aligned ? null : getCashFlowReport({ ...query, from, to }),
    aligned
      ? null
      : getCashFlowReport({
          ...query,
          from: format(previous.from, 'yyyy-MM-dd'),
          to: format(previous.to, 'yyyy-MM-dd'),
        }),
    canProject && (includePlanned || includeRecurring)
      ? getCashFlowReport({ ...query, from, to, excludePlanned: !includePlanned, includeRecurring })
      : null,
  ]);
  const totals = (range: typeof period): CashFlowTotals => {
    const sliced = sliceCashFlowTotals({ ...range, periods: history.periods });
    return {
      income: roundAmount({ amount: sliced.income }),
      expenses: roundAmount({ amount: sliced.expenses }),
      netFlow: roundAmount({ amount: sliced.netFlow }),
      savingsRate: sliced.savingsRate,
    };
  };
  const posted = exact?.totals ?? totals(period);
  const upcoming = computeUpcoming({ posted, withScheduled: scheduled?.totals ?? posted });
  return {
    posted,
    previousNetFlow: previousExact?.totals.netFlow ?? totals(previous).netFlow,
    // For a custom date range the widget bars use monthly buckets, unlike the previous headline.
    trendBasis: aligned ? 'whole-periods' : 'past-bars-by-monthly-bucket-start',
    trend: computeTrendBuckets({ windows, periods: history.periods, posted }).map((bucket) => ({
      from: format(bucket.from, 'yyyy-MM-dd'),
      to: format(bucket.to, 'yyyy-MM-dd'),
      income: roundAmount({ amount: bucket.income }),
      netFlow: roundAmount({ amount: bucket.netFlow }),
      savingsRate: computeSavingsRate(bucket),
    })),
    projection: canProject
      ? { upcoming, projectedNet: computeProjectedNet({ postedNet: posted.netFlow, upcoming, whatIfPay: 0 }) }
      : null,
  };
}
