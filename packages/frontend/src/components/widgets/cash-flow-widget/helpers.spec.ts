import type { CashFlowPeriodData } from '@bt/shared/types';
import { endOfDay, format, parseISO } from 'date-fns';
import { describe, expect, it } from 'vitest';

import {
  buildSavingsRateLine,
  computeProjectedNet,
  computeProjectedTotals,
  getCashFlowRanges,
  computeRemainingWhatIfPay,
  computeTrendPeriods,
  computeUpcoming,
  getRemainingEstimateRange,
  sliceCashFlowTotals,
} from './helpers';

const ymd = (date: Date) => format(date, 'yyyy-MM-dd');

const period = ({
  start,
  income,
  expenses,
}: {
  start: string;
  income: number;
  expenses: number;
}): CashFlowPeriodData => ({
  periodStart: start,
  periodEnd: start,
  income,
  expenses,
  netFlow: income - expenses,
});

const PERIODS: CashFlowPeriodData[] = [
  period({ start: '2026-02-01', income: 1000, expenses: 400 }),
  period({ start: '2026-03-01', income: 1200, expenses: 500 }),
  period({ start: '2026-04-01', income: 1000, expenses: 1100 }),
  period({ start: '2026-05-01', income: 1100, expenses: 300 }),
  period({ start: '2026-06-01', income: 2000, expenses: 800 }),
  period({ start: '2026-07-01', income: 1500, expenses: 600 }),
];

describe('getCashFlowRanges', () => {
  const ranges = ({ from, to, today, payday = 1 }: { from: string; to: string; today: string; payday?: number }) =>
    getCashFlowRanges({ period: { from: parseISO(from), to: endOfDay(parseISO(to)) }, today: parseISO(today), payday });

  it('compares equal calendar days across a payday and daylight saving change', () => {
    const { comparison, trailing } = ranges({ from: '2026-02-15', to: '2026-03-14', today: '2026-03-10', payday: 15 });
    expect([ymd(comparison.current.to), ymd(comparison.previous.to)]).toEqual(['2026-03-10', '2026-02-07']);
    expect([ymd(trailing.from), ymd(trailing.to)]).toEqual(['2025-11-15', '2026-02-14']);
  });

  it('caps both sides to the days shared with February even with a different configured payday', () => {
    const { comparison } = ranges({ from: '2026-03-01', to: '2026-03-31', today: '2026-03-30', payday: 15 });
    expect([ymd(comparison.current.to), ymd(comparison.previous.to)]).toEqual(['2026-03-28', '2026-02-28']);
  });

  it('includes a finished selected month in savings and compares full months', () => {
    const { comparison, trailing } = ranges({ from: '2026-02-01', to: '2026-02-28', today: '2026-03-01' });
    expect(ymd(comparison.previous.to)).toBe('2026-01-31');
    expect([ymd(trailing.from), ymd(trailing.to)]).toEqual(['2025-12-01', '2026-02-28']);
  });

  it('uses the last completed months for distant future selections without expanding trend history', () => {
    const { comparison, trailing, needsTrailingQuery } = ranges({
      from: '2027-02-01',
      to: '2027-02-28',
      today: '2026-03-01',
    });
    expect(ymd(comparison.previous.to)).toBe('2027-01-31');
    expect([ymd(trailing.from), ymd(trailing.to)]).toEqual(['2025-12-01', '2026-02-28']);
    expect(needsTrailingQuery).toBe(true);
  });
});

describe('computeProjectedTotals', () => {
  it('includes scheduled income and expenses and only extra pay in the same savings rate', () => {
    expect(
      computeProjectedTotals({
        posted: { income: 100, expenses: 150, netFlow: -50, savingsRate: -50 },
        upcoming: { income: 250, expenses: 50 },
        whatIfPay: 50,
      }),
    ).toEqual({ income: 400, expenses: 200, netFlow: 200, savingsRate: 50 });
  });
});

describe('computeTrendPeriods', () => {
  it('returns 5 past months + the current month for a full month', () => {
    const periods = computeTrendPeriods({ from: parseISO('2026-07-01'), to: parseISO('2026-07-31') });

    expect(periods).toHaveLength(6);
    expect(periods.map((p) => ymd(p.from))).toEqual([
      '2026-02-01',
      '2026-03-01',
      '2026-04-01',
      '2026-05-01',
      '2026-06-01',
      '2026-07-01',
    ]);
    expect(periods.slice(0, 5).every((p) => !p.isCurrent)).toBe(true);
    expect(periods[5]!.isCurrent).toBe(true);
  });

  it('flags only the last period as current for a custom range', () => {
    const periods = computeTrendPeriods({ from: parseISO('2026-07-10'), to: parseISO('2026-07-20') });

    expect(periods).toHaveLength(6);
    expect(periods.filter((p) => p.isCurrent)).toHaveLength(1);
    expect(periods[5]!.isCurrent).toBe(true);
    // Each window is the same 11-day length, back-to-back.
    expect(ymd(periods[5]!.from)).toBe('2026-07-10');
    expect(ymd(periods[4]!.to)).toBe('2026-07-09');
  });
});

describe('pay periods', () => {
  const PAY_PERIOD = { from: parseISO('2026-09-22'), to: parseISO('2026-10-21'), payday: 22 };

  it('steps back by whole pay months regardless of their length', () => {
    const periods = computeTrendPeriods(PAY_PERIOD);
    expect([ymd(periods[4]!.from), ymd(periods[4]!.to)]).toEqual(['2026-08-22', '2026-09-21']);

    expect(periods.map((p) => ymd(p.from))).toEqual([
      '2026-04-22',
      '2026-05-22',
      '2026-06-22',
      '2026-07-22',
      '2026-08-22',
      '2026-09-22',
    ]);
  });

  it('steps back by calendar months for a calendar month under a payday, across the year end', () => {
    const periods = computeTrendPeriods({ from: parseISO('2026-02-01'), to: parseISO('2026-02-28'), payday: 22 });
    expect(periods.map((p) => ymd(p.from))).toEqual([
      '2025-09-01',
      '2025-10-01',
      '2025-11-01',
      '2025-12-01',
      '2026-01-01',
      '2026-02-01',
    ]);
  });
});

describe('sliceCashFlowTotals', () => {
  it('slices a single month (current-period case)', () => {
    expect(sliceCashFlowTotals({ periods: PERIODS, from: parseISO('2026-07-01'), to: parseISO('2026-07-31') })).toEqual(
      { income: 1500, expenses: 600, netFlow: 900, savingsRate: 60 },
    );
  });

  it('slices the previous month independently of the current one', () => {
    expect(sliceCashFlowTotals({ periods: PERIODS, from: parseISO('2026-06-01'), to: parseISO('2026-06-30') })).toEqual(
      { income: 2000, expenses: 800, netFlow: 1200, savingsRate: 60 },
    );
  });

  it('produces a negative savings rate when expenses exceed income', () => {
    expect(sliceCashFlowTotals({ periods: PERIODS, from: parseISO('2026-04-01'), to: parseISO('2026-04-30') })).toEqual(
      { income: 1000, expenses: 1100, netFlow: -100, savingsRate: -10 },
    );
  });

  it('sums every month whose start falls inside a multi-month span', () => {
    // Feb..Jun: income 6300, expenses 3100, netFlow 3200, round(3200/6300*100) = 51
    expect(sliceCashFlowTotals({ periods: PERIODS, from: parseISO('2026-02-01'), to: parseISO('2026-06-30') })).toEqual(
      { income: 6300, expenses: 3100, netFlow: 3200, savingsRate: 51 },
    );
  });

  it('excludes buckets outside the range', () => {
    // July only — Feb..Jun buckets must not leak in.
    const july = sliceCashFlowTotals({ periods: PERIODS, from: parseISO('2026-07-01'), to: parseISO('2026-07-31') });
    expect(july.income).toBe(1500);
  });

  it('returns zeroed totals (savingsRate 0) when no bucket matches', () => {
    expect(sliceCashFlowTotals({ periods: PERIODS, from: parseISO('2026-01-01'), to: parseISO('2026-01-31') })).toEqual(
      { income: 0, expenses: 0, netFlow: 0, savingsRate: 0 },
    );
  });

  it('keeps savingsRate at 0 when income is 0 (no divide-by-zero)', () => {
    const periods = [period({ start: '2026-08-01', income: 0, expenses: 500 })];
    expect(sliceCashFlowTotals({ periods, from: parseISO('2026-08-01'), to: parseISO('2026-08-31') })).toEqual({
      income: 0,
      expenses: 500,
      netFlow: -500,
      savingsRate: 0,
    });
  });
});

describe('buildSavingsRateLine', () => {
  const bucket = ({
    income,
    expenses,
    isInProgress = false,
  }: {
    income: number;
    expenses: number;
    isInProgress?: boolean;
  }) => ({ income, netFlow: income - expenses, isInProgress });

  it('scales positive rates from 0% at the bottom to the best bucket near the top', () => {
    const { points, segments, zeroYPercent } = buildSavingsRateLine({
      buckets: [bucket({ income: 1000, expenses: 500 }), bucket({ income: 1000, expenses: 750, isInProgress: true })],
    });

    expect(points).toEqual([
      { rate: 50, xPercent: 25, yPercent: 8, isOffScale: false },
      { rate: 25, xPercent: 75, yPercent: 54, isOffScale: false },
    ]);
    expect(segments).toEqual(['25,8 75,54']);
    expect(zeroYPercent).toBeNull();
  });

  it('keeps the line running through a finished bucket that spent without earning', () => {
    const { points, segments, zeroYPercent } = buildSavingsRateLine({
      buckets: [
        bucket({ income: 1000, expenses: 500 }),
        bucket({ income: 0, expenses: 300 }),
        bucket({ income: 1000, expenses: 500 }),
      ],
    });

    expect(points[1]).toMatchObject({ rate: null, yPercent: 100, isOffScale: true });
    expect(segments).toHaveLength(1);
    // Scale is -100..50, so 0% sits a third of the way down the 92% drawable height.
    expect(zeroYPercent).toBeCloseTo(8 + 92 / 3);
  });

  it.each([
    { name: 'no income yet', income: 0, expenses: 300 },
    { name: 'income far behind its spending', income: 100, expenses: 2000 },
  ])('leaves an in-progress bucket with $name without a point', ({ income, expenses }) => {
    const { points, segments, zeroYPercent } = buildSavingsRateLine({
      buckets: [
        bucket({ income: 1000, expenses: 500 }),
        bucket({ income: 1000, expenses: 600 }),
        bucket({ income, expenses, isInProgress: true }),
      ],
    });

    expect(points[2]).toBeNull();
    expect(segments).toHaveLength(1);
    expect(zeroYPercent).toBeNull();
  });

  it('draws a rate beyond -100% at the limit and flags it, but not a rate exactly at it', () => {
    const { points } = buildSavingsRateLine({
      buckets: [bucket({ income: 500, expenses: 2200 }), bucket({ income: 500, expenses: 1000 })],
    });

    expect(points[0]).toMatchObject({ rate: -340, yPercent: 100, isOffScale: true });
    expect(points[1]).toMatchObject({ rate: -100, yPercent: 100, isOffScale: false });
  });

  it('breaks the line around a bucket with no activity and keeps a lone point out of the segments', () => {
    const { points, segments } = buildSavingsRateLine({
      buckets: [
        bucket({ income: 1000, expenses: 500 }),
        bucket({ income: 0, expenses: 0 }),
        bucket({ income: 1000, expenses: 500 }),
        bucket({ income: 1000, expenses: 500 }),
      ],
    });

    expect(points[0]).not.toBeNull();
    expect(points[1]).toBeNull();
    expect(segments).toEqual(['62.5,8 87.5,8']);
  });

  it('puts break-even buckets on the baseline', () => {
    const { points, segments, zeroYPercent } = buildSavingsRateLine({
      buckets: [bucket({ income: 1000, expenses: 1000 }), bucket({ income: 1000, expenses: 1000 })],
    });

    expect(points.map((p) => p?.yPercent)).toEqual([100, 100]);
    expect(segments).toEqual(['25,100 75,100']);
    expect(zeroYPercent).toBeNull();
  });

  it('returns nothing to draw when no bucket has a rate', () => {
    expect(buildSavingsRateLine({ buckets: [] })).toEqual({ points: [], segments: [], zeroYPercent: null });
    expect(
      buildSavingsRateLine({
        buckets: [bucket({ income: 0, expenses: 0 }), bucket({ income: 0, expenses: 300, isInProgress: true })],
      }),
    ).toEqual({ points: [null, null], segments: [], zeroYPercent: null });
  });
});

describe('computeUpcoming', () => {
  it('returns only what the scheduled sources add to the posted totals', () => {
    expect(
      computeUpcoming({ posted: { income: 100, expenses: 700 }, withScheduled: { income: 600, expenses: 950 } }),
    ).toEqual({ income: 500, expenses: 250 });
  });

  it('is unchanged in total when a scheduled payment posts', () => {
    const scheduled = { posted: { income: 0, expenses: 200 }, withScheduled: { income: 500, expenses: 240 } };
    // The 500 deposit and the 40 bill moved into the posted totals and left the schedule.
    const posted = { posted: { income: 500, expenses: 240 }, withScheduled: { income: 500, expenses: 240 } };

    const net = ({ posted: totals, withScheduled }: typeof scheduled) =>
      computeProjectedNet({
        postedNet: totals.income - totals.expenses,
        upcoming: computeUpcoming({ posted: totals, withScheduled }),
        whatIfPay: 0,
      });

    expect(computeUpcoming(posted)).toEqual({ income: 0, expenses: 0 });
    expect(net(posted)).toBe(net(scheduled));
  });

  it('drops float noise', () => {
    expect(
      computeUpcoming({ posted: { income: 0.1, expenses: 0.3 }, withScheduled: { income: 0.3, expenses: 0.3 } }),
    ).toEqual({ income: 0.2, expenses: 0 });
  });
});

describe('computeProjectedNet', () => {
  it('adds upcoming income and the what-if pay, and takes off upcoming bills', () => {
    expect(computeProjectedNet({ postedNet: -300, upcoming: { income: 0, expenses: 50 }, whatIfPay: 500 })).toBe(150);
    expect(computeProjectedNet({ postedNet: -300, upcoming: { income: 400, expenses: 50 }, whatIfPay: 0 })).toBe(50);
  });
});

describe('computeRemainingWhatIfPay', () => {
  it.each([
    { name: 'nothing posted since', postedIncome: 100, expected: 500 },
    { name: 'one part of a split deposit posted', postedIncome: 300, expected: 300 },
    { name: 'all of it posted', postedIncome: 600, expected: 0 },
    { name: 'more than expected posted', postedIncome: 900, expected: 0 },
    { name: 'earlier income was removed', postedIncome: 0, expected: 500 },
  ])('$name', ({ postedIncome, expected }) => {
    expect(computeRemainingWhatIfPay({ amount: 500, postedIncomeAtEntry: 100, postedIncome })).toBe(expected);
  });
});

describe('getRemainingEstimateRange', () => {
  const rangeOf = ({
    period: [from, to],
    prev: [prevFrom, prevTo],
    now,
    isMonthAligned = true,
  }: {
    period: [string, string];
    prev: [string, string];
    now: string;
    isMonthAligned?: boolean;
  }) => {
    const range = getRemainingEstimateRange({
      period: { from: parseISO(from), to: endOfDay(parseISO(to)) },
      prevPeriod: { from: parseISO(prevFrom), to: endOfDay(parseISO(prevTo)) },
      isMonthAligned,
      now: parseISO(now),
    });
    return range && [ymd(range.from), ymd(range.to)];
  };
  const JULY = { period: ['2026-07-01', '2026-07-31'], prev: ['2026-06-01', '2026-06-30'] } as {
    period: [string, string];
    prev: [string, string];
  };

  it('starts the day after the matching day of the previous month', () => {
    expect(rangeOf({ ...JULY, now: '2026-07-14T15:00:00' })).toEqual(['2026-06-15', '2026-06-30']);
  });

  it('follows a pay period that spans two months', () => {
    expect(
      rangeOf({ period: ['2026-09-22', '2026-10-21'], prev: ['2026-08-22', '2026-09-21'], now: '2026-10-05T09:00:00' }),
    ).toEqual(['2026-09-06', '2026-09-21']);
  });

  it('shifts a custom range by its length', () => {
    expect(
      rangeOf({
        period: ['2026-07-11', '2026-07-20'],
        prev: ['2026-07-01', '2026-07-10'],
        now: '2026-07-15T09:00:00',
        isMonthAligned: false,
      }),
    ).toEqual(['2026-07-06', '2026-07-10']);
  });

  it('is null outside the period and when no matching days are left', () => {
    expect(
      rangeOf({ period: ['2026-02-01', '2026-02-28'], prev: ['2026-01-01', '2026-01-31'], now: '2026-02-28T12:00:00' }),
    ).toBeNull();
    expect(rangeOf({ ...JULY, now: '2026-06-30T12:00:00' })).toBeNull();
    expect(rangeOf({ ...JULY, now: '2026-08-01T00:00:00' })).toBeNull();
    expect(rangeOf({ ...JULY, now: '2026-07-31T12:00:00' })).toBeNull();
  });
});
