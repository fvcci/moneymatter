import { parseISO } from 'date-fns';

import { type CashFlowPeriodData, MAX_CURRENCY_DECIMALS } from '../types';
import { getPrevPeriod } from './pay-period';

export interface DatePeriod {
  from: Date;
  to: Date;
}

interface TrendPeriod extends DatePeriod {
  isCurrent: boolean;
}

export interface CashFlowTotals {
  income: number;
  expenses: number;
  netFlow: number;
  // percentage (0-100)
  savingsRate: number;
}

// The trend bars show this many past periods before the current one.
const PREV_PERIOD_COUNT = 5;

/**
 * The five periods preceding the selected one, plus the selected one itself
 * (flagged `isCurrent`), oldest first — the buckets behind the trend bars.
 */
export function computeTrendPeriods({
  from,
  to,
  payday = 1,
}: DatePeriod & { payday?: number }): [TrendPeriod, ...TrendPeriod[]] {
  const periods: [TrendPeriod, ...TrendPeriod[]] = [{ from, to, isCurrent: true }];

  for (let i = 0; i < PREV_PERIOD_COUNT; i++) {
    periods.unshift({ ...getPrevPeriod({ period: periods[0], payday }), isCurrent: false });
  }

  return periods;
}

/** Past bars group monthly buckets by start day. Only the current bar uses the exact selected range. */
export function computeTrendBuckets({
  windows,
  periods,
  posted,
}: {
  windows: TrendPeriod[];
  periods: Pick<CashFlowPeriodData, 'periodStart' | 'income' | 'netFlow'>[];
  posted: CashFlowTotals;
}) {
  return windows.map((bucket) => {
    if (bucket.isCurrent) {
      return { ...bucket, income: posted.income, netFlow: posted.netFlow };
    }

    const totals = { income: 0, netFlow: 0 };
    for (const ap of periods) {
      const apStart = parseISO(ap.periodStart);
      if (apStart >= bucket.from && apStart <= bucket.to) {
        totals.income += ap.income;
        totals.netFlow += ap.netFlow;
      }
    }

    return { ...bucket, ...totals };
  });
}

/**
 * Aggregates the monthly buckets whose start falls inside [from, to] into a
 * single totals object.
 *
 * The cash-flow widget fetches one wide monthly span and slices the current and
 * previous months out of it instead of firing a request per month. This mirrors
 * the endpoint's own totals math (totals = sum of periods, savingsRate =
 * round(netFlow / income * 100)), so a slice of the wide response is identical
 * to a dedicated narrow-range call.
 *
 * Only valid for month-aligned ranges: a partial month can't be reconstructed
 * from a whole-month bucket, so callers fall back to a dedicated call there.
 */
export function sliceCashFlowTotals({
  periods,
  from,
  to,
}: {
  periods: Pick<CashFlowPeriodData, 'periodStart' | 'income' | 'expenses'>[];
  from: Date;
  to: Date;
}): CashFlowTotals {
  const fromTime = from.getTime();
  const toTime = to.getTime();

  let income = 0;
  let expenses = 0;

  for (const period of periods) {
    const startTime = parseISO(period.periodStart).getTime();
    if (startTime >= fromTime && startTime <= toTime) {
      income += period.income;
      expenses += period.expenses;
    }
  }

  const netFlow = income - expenses;
  const savingsRate = computeSavingsRate({ income, netFlow }) ?? 0;

  return { income, expenses, netFlow, savingsRate };
}

/** Share of income kept, as a whole percentage. Null when there is no income to divide by. */
export function computeSavingsRate({ income, netFlow }: { income: number; netFlow: number }): number | null {
  return income > 0 ? Math.round((netFlow / income) * 100) : null;
}

/** Money expected in the period that has not posted. */
export interface UpcomingCashFlow {
  income: number;
  expenses: number;
}

// Drops the binary noise of float sums; `+ 0` turns -0 into 0.
export const roundAmount = ({ amount }: { amount: number }): number =>
  Number(amount.toFixed(MAX_CURRENCY_DECIMALS)) + 0;

/**
 * What the scheduled sources add on top of the posted totals. `withScheduled` comes from the same
 * endpoint and filters as `posted`, so a payment that has posted is in both and cancels out.
 */
export function computeUpcoming({
  posted,
  withScheduled,
}: {
  posted: Pick<CashFlowTotals, 'income' | 'expenses'>;
  withScheduled: Pick<CashFlowTotals, 'income' | 'expenses'>;
}): UpcomingCashFlow {
  return {
    income: roundAmount({ amount: withScheduled.income - posted.income }),
    expenses: roundAmount({ amount: withScheduled.expenses - posted.expenses }),
  };
}

export function computeProjectedNet({
  postedNet,
  upcoming,
  whatIfPay,
}: {
  postedNet: number;
  upcoming: UpcomingCashFlow;
  whatIfPay: number;
}): number {
  return roundAmount({ amount: postedNet + upcoming.income - upcoming.expenses + whatIfPay });
}
