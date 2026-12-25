import type {
  BudgetPlanPeriodView,
  BudgetPlanPeriodViewLine,
  BudgetPlanPeriodViewLineGoal,
  BudgetPlanScheduledItem,
} from '@bt/shared/types';

import { summarizeBudget } from './budget-widget-summary';

const NOW = new Date(2030, 5, 20, 12);

const line = ({
  lineId,
  assigned = 0,
  carriedIn = 0,
  activity = 0,
  autoAssigned = 0,
  ...rest
}: Partial<BudgetPlanPeriodViewLine> & { lineId: string }) =>
  ({
    lineId,
    name: lineId,
    assigned,
    carriedIn,
    activity,
    autoAssigned,
    available: carriedIn + assigned + autoAssigned + activity,
    autoCover: false,
    carryPolicy: 'none',
    goal: null,
    pace: null,
    ...rest,
  }) as BudgetPlanPeriodViewLine;

const yearlyGoal = (overrides: Partial<BudgetPlanPeriodViewLineGoal> = {}) =>
  ({
    frequency: 'yearly',
    behavior: 'budget_another',
    amount: 1200,
    target: 1200,
    progress: 600,
    dueDate: '2030-12-31',
    startPeriodStart: '2030-01-01',
    stopAtBalance: null,
    ...overrides,
  }) as BudgetPlanPeriodViewLineGoal;

const annualLine = (goal?: Partial<BudgetPlanPeriodViewLineGoal>) =>
  line({ lineId: 'annual', carriedIn: -250, assigned: 100, carryPolicy: 'signed', goal: yearlyGoal(goal) });

const bill = ({ lineId, amount }: { lineId: string | null; amount: number }) =>
  ({ lineId, amount }) as BudgetPlanScheduledItem;

const summarize = ({
  lines,
  bills = [],
  isCurrent = true,
  periods = [],
}: {
  lines: BudgetPlanPeriodViewLine[];
  bills?: BudgetPlanScheduledItem[] | null;
  isCurrent?: boolean;
  periods?: { startDate: string; endDate: string }[];
}) =>
  summarizeBudget({
    view: { lines, period: { isCurrent, endDate: '2030-07-01' } as BudgetPlanPeriodView['period'] },
    scheduled: bills && { items: bills },
    decimals: 2,
    periods,
    now: NOW,
  });

describe('components/widgets/budget-widget-summary', () => {
  test('reserves the split and earlier unpaid bills once instead of charging the whole bill to its parent line', () => {
    const { everyday, annual, outsideBills } = summarizeBudget({
      view: {
        period: { isCurrent: true } as BudgetPlanPeriodView['period'],
        lines: [line({ lineId: 'a', assigned: 300 }), annualLine()],
      },
      scheduled: {
        items: [bill({ lineId: 'a', amount: -100 })],
        outflowsByLine: [
          { lineId: 'a', amount: -70 },
          { lineId: 'annual', amount: -40 },
          { lineId: null, amount: -15 },
        ],
      },
      decimals: 2,
      periods: [],
      now: NOW,
    });

    expect(everyday).toMatchObject({ bills: 70, remaining: 230 });
    expect(annual[0]).toMatchObject({ bills: 40, remaining: -190 });
    expect(outsideBills).toBe(15);
  });

  test('takes unpaid bills off the everyday lines and keeps the annual deficit apart', () => {
    const { isSplit, everyday, annual, totalRemaining } = summarize({
      lines: [
        line({ lineId: 'a', assigned: 300, activity: -100 }),
        line({ lineId: 'b', assigned: 200, activity: -50 }),
        annualLine(),
      ],
      bills: [bill({ lineId: 'a', amount: -80 }), bill({ lineId: 'annual', amount: -20 })],
    });

    expect(isSplit).toBe(true);
    expect(everyday).toMatchObject({ limit: 500, spent: 150, bills: 80, remaining: 270, overCount: 0 });
    expect(everyday.spentPercent).toBeCloseTo(30);
    expect(everyday.committedPercent).toBeCloseTo(46);
    expect(annual).toHaveLength(1);
    expect(annual[0]).toMatchObject({ assigned: 100, bills: 20, remaining: -170, target: 1200 });
    expect(totalRemaining).toBe(100);
  });

  test.each([{ autoCover: false }, { autoCover: true }])(
    'leaves the same amount once a bill posts as a transaction ($autoCover)',
    ({ autoCover }) => {
      const other = line({ lineId: 'b', assigned: 100 });
      const before = summarize({
        lines: [line({ lineId: 'a', assigned: 50, autoCover }), other],
        bills: [bill({ lineId: 'a', amount: -80 })],
      });
      const after = summarize({
        lines: [line({ lineId: 'a', assigned: 50, activity: -80, autoCover, autoAssigned: autoCover ? 30 : 0 }), other],
      });

      expect(before.everyday.remaining).toBe(autoCover ? 100 : 70);
      expect(after.everyday).toMatchObject({
        remaining: before.everyday.remaining,
        limit: before.everyday.limit,
        overCount: before.everyday.overCount,
      });
    },
  );

  test('counts a line its bills push over while the group is still under', () => {
    const { everyday } = summarize({
      lines: [line({ lineId: 'a', assigned: 50 }), line({ lineId: 'b', assigned: 500 })],
      bills: [bill({ lineId: 'a', amount: -80 })],
    });

    expect(everyday).toMatchObject({ remaining: 470, overCount: 1 });
  });

  test('expects no automatic cover in a period that has not started', () => {
    const { everyday } = summarize({
      lines: [line({ lineId: 'a', assigned: 50, autoCover: true })],
      bills: [bill({ lineId: 'a', amount: -80 })],
      isCurrent: false,
    });

    expect(everyday).toMatchObject({ remaining: -30, overCount: 1 });
  });

  test('ignores expected income and reports bills no line holds without taking them off', () => {
    const { everyday, outsideBills } = summarize({
      lines: [line({ lineId: 'a', assigned: 100 })],
      bills: [
        bill({ lineId: 'a', amount: 900 }),
        bill({ lineId: null, amount: -40 }),
        bill({ lineId: 'gone', amount: -2 }),
      ],
    });

    expect(everyday).toMatchObject({ bills: 0, remaining: 100 });
    expect(outsideBills).toBe(42);
  });

  test('takes nothing off when the bills are unknown', () => {
    const { everyday, outsideBills } = summarize({
      lines: [line({ lineId: 'a', assigned: 100, activity: -30 })],
      bills: null,
    });

    expect(everyday).toMatchObject({ bills: 0, remaining: 70, limit: 100 });
    expect(outsideBills).toBe(0);
  });

  test('strips float noise, so a fully used budget is not over', () => {
    const { everyday } = summarize({
      lines: [line({ lineId: 'a', assigned: 0.3, activity: -0.1 })],
      bills: [bill({ lineId: 'a', amount: -0.1 }), bill({ lineId: 'a', amount: -0.1 })],
    });

    expect(everyday).toMatchObject({ remaining: 0, overCount: 0 });
    expect(everyday.rows[0]?.remaining).toBe(0);
  });

  test.each([
    { name: 'no annual goal', lines: [line({ lineId: 'a', assigned: 10 }), line({ lineId: 'b', assigned: 20 })] },
    { name: 'only annual goals', lines: [annualLine()] },
    {
      name: 'a yearly goal whose line resets',
      lines: [line({ lineId: 'a', assigned: 10 }), line({ lineId: 'b', goal: yearlyGoal() })],
    },
    { name: 'no lines', lines: [] },
  ])('keeps one group with $name', ({ lines }) => {
    const { isSplit, everyday, annual, totalRemaining } = summarize({ lines });

    expect(isSplit).toBe(false);
    expect(annual).toEqual([]);
    expect(everyday.rows).toHaveLength(lines.length);
    expect(everyday.remaining).toBe(totalRemaining);
  });

  describe('annual funding', () => {
    test('uses the first period boundary after a mid-month due date', () => {
      const { annual } = summarize({
        lines: [line({ lineId: 'a' }), annualLine({ dueDate: '2030-12-15' })],
        periods: [{ startDate: '2029-12-01', endDate: '2030-01-01' }],
      });
      expect(annual[0]?.annualRemaining).toEqual({ amount: 450, until: '2030-12-15' });
    });

    test.each([
      { repeatEvery: 1, repeatUnit: 'years' as const },
      { repeatEvery: 12, repeatUnit: 'months' as const },
    ])('separates a repeating annual due date in $repeatUnit', (repeat) => {
      expect(annualOf({ frequency: 'by_date', ...repeat })?.target).toBe(1200);
    });

    const annualOf = (goal?: Partial<BudgetPlanPeriodViewLineGoal>) =>
      summarize({ lines: [line({ lineId: 'a', assigned: 10 }), annualLine(goal)] }).annual[0];

    test('adds the unfunded part of the target to what is available', () => {
      expect(annualOf()).toMatchObject({
        funded: { amount: 600, since: null },
        annualRemaining: { amount: 450, until: '2030-12-31' },
      });
      expect(annualOf({ progress: 1300 })?.annualRemaining?.amount).toBe(-150);
    });

    test('auto-cover counts toward the target before and after an unpaid bill posts', () => {
      const groceries = line({ lineId: 'a', assigned: 300 });
      const travel = { lineId: 'annual', assigned: 100, carryPolicy: 'signed', autoCover: true } as const;
      const before = summarize({
        lines: [groceries, line({ ...travel, goal: yearlyGoal() })],
        bills: [bill({ lineId: 'annual', amount: -130 })],
      });
      const after = summarize({
        lines: [groceries, line({ ...travel, goal: yearlyGoal({ progress: 630 }), activity: -130, autoAssigned: 30 })],
      });

      expect(before.annual[0]?.annualRemaining?.amount).toBe(570);
      expect(before.annual[0]?.annualRemaining).toEqual(after.annual[0]?.annualRemaining);
      expect(before.annual[0]?.funded?.amount).toBe(600);
    });

    test('a deficit that resets next period only reduces the annual amount if the target is due this period', () => {
      const projection = (dueDate: string) =>
        summarize({
          lines: [
            line({ lineId: 'a', assigned: 100 }),
            line({
              lineId: 'annual',
              assigned: 100,
              activity: -150,
              carryPolicy: 'floor',
              goal: yearlyGoal({ dueDate, startPeriodStart: '2029-01-01' }),
            }),
          ],
        }).annual[0];
      expect(projection('2030-06-30')?.annualRemaining?.amount).toBe(550);
      expect(projection('2030-07-01')?.annualRemaining?.amount).toBe(600);
      expect(projection('2030-07-01')?.remaining).toBe(-50);
    });

    test('gives no annual figure when the goal started mid-cycle', () => {
      expect(annualOf({ startPeriodStart: '2030-06-01' })).toMatchObject({
        funded: { amount: 600, since: '2030-06-01' },
        annualRemaining: null,
      });
    });

    test('gives no annual figure past the due date or with a balance cap', () => {
      expect(annualOf({ dueDate: '2030-06-19', startPeriodStart: '2029-01-01' })?.annualRemaining).toBeNull();
      expect(annualOf({ stopAtBalance: 500 })?.annualRemaining).toBeNull();
    });

    test('does not read a balance goal as contributions', () => {
      expect(annualOf({ behavior: 'refill_up_to' })).toMatchObject({ funded: null, annualRemaining: null });
    });
  });
});
