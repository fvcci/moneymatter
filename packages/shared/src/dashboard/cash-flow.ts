import {
  addDays,
  addMonths,
  differenceInCalendarDays,
  endOfDay,
  isSameDay,
  min,
  parseISO,
  startOfDay,
  subDays,
  subMonths,
} from 'date-fns';

import { type CashFlowPeriodData, MAX_CURRENCY_DECIMALS } from '../types';
import { getPayPeriod, getPrevPeriod, isFullMonthPeriod, isMonthAligned } from './pay-period';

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
  // Whole percentage. The report uses zero for missing income.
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

const SAVINGS_MONTHS = 3;

export function getCashFlowRanges({ period, today, payday }: { period: DatePeriod; today: Date; payday: number }) {
  const windows = computeTrendPeriods({ ...period, payday });
  const previous = getPrevPeriod({ period, payday });
  const aligned = isMonthAligned({ period, payday });
  const alignToPayday = isFullMonthPeriod({ period, payday });
  const nextDay = addDays(startOfDay(period.to), 1);
  const activeMonth =
    aligned && isSameDay(addMonths(period.from, 1), nextDay) && today >= startOfDay(period.from) && today < nextDay;
  // A shorter previous month caps both sides of the comparison, never the reported totals.
  const offset = Math.min(
    differenceInCalendarDays(today, period.from),
    differenceInCalendarDays(previous.to, previous.from),
  );
  const comparison = activeMonth
    ? {
        current: { from: period.from, to: endOfDay(addDays(period.from, offset)) },
        previous: { from: previous.from, to: endOfDay(addDays(previous.from, offset)) },
      }
    : { current: period, previous };

  const { from: cutoff } = getPayPeriod({
    date: min([nextDay, today]),
    payday: alignToPayday || !aligned ? payday : 1,
  });
  const trailing = { from: subMonths(cutoff, SAVINGS_MONTHS), to: endOfDay(subDays(cutoff, 1)) };
  // Custom windows can start partway through a month. Distant future windows can miss the history entirely.
  const needsTrailingQuery = !aligned || trailing.from < windows[0].from;
  // Only the active single month needs partial buckets. Its six trend months fit the daily endpoint limit.
  const granularity = activeMonth ? ('daily' as const) : ('monthly' as const);
  return { windows, previous, aligned, alignToPayday, comparison, trailing, needsTrailingQuery, granularity };
}

export function computeRecordedComparison({
  ranges,
  periods,
  posted,
  previousNetFlow,
}: {
  ranges: ReturnType<typeof getCashFlowRanges>;
  periods: Pick<CashFlowPeriodData, 'periodStart' | 'income' | 'expenses'>[];
  posted: CashFlowTotals;
  previousNetFlow: number;
}) {
  const { current, previous } = ranges.comparison;
  const daily = ranges.granularity === 'daily';
  return {
    current: { ...current, netFlow: daily ? sliceCashFlowTotals({ periods, ...current }).netFlow : posted.netFlow },
    previous: { ...previous, netFlow: daily ? sliceCashFlowTotals({ periods, ...previous }).netFlow : previousNetFlow },
  };
}

/** Past bars group report buckets by start day. Only the current bar uses the exact selected range. */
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

    return {
      ...bucket,
      income: roundAmount({ amount: totals.income }),
      netFlow: roundAmount({ amount: totals.netFlow }),
    };
  });
}

/** Use whole buckets only. A partial month needs daily data or an exact report. */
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

  income = roundAmount({ amount: income });
  expenses = roundAmount({ amount: expenses });
  const netFlow = roundAmount({ amount: income - expenses });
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

export function computeProjectedTotals({
  posted,
  upcoming,
  whatIfPay = 0,
}: {
  posted: CashFlowTotals;
  upcoming: UpcomingCashFlow;
  whatIfPay?: number;
}): CashFlowTotals {
  const income = roundAmount({ amount: posted.income + upcoming.income + whatIfPay });
  const expenses = roundAmount({ amount: posted.expenses + upcoming.expenses });
  const netFlow = computeProjectedNet({ postedNet: posted.netFlow, upcoming, whatIfPay });
  return { income, expenses, netFlow, savingsRate: computeSavingsRate({ income, netFlow }) ?? 0 };
}
