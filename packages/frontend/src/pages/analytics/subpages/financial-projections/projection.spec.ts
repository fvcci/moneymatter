import type { ProjectionFlow, ProjectionPlan } from '@bt/shared/types';
import { describe, expect, it } from 'vitest';

import { type ProjectionYear, project, stressTest } from './projection';

/** Everything is zero, so each test sets only the inputs it is about. */
const buildPlan = (overrides: Partial<ProjectionPlan> = {}): ProjectionPlan => ({
  id: 'plan',
  name: 'Plan',
  currency: 'USD',
  startYear: 2026,
  age: 40,
  retireAge: 65,
  endAge: 42,
  cash: 0,
  investments: 0,
  property: 0,
  debt: 0,
  debtRate: 0,
  debtPayment: 0,
  income: 0,
  spending: 0,
  retirementSpending: 0,
  retirementIncome: 0,
  returnRate: 0,
  inflation: 0,
  volatility: 0,
  raiseRate: 0,
  reserve: 0,
  flows: [],
  ...overrides,
});

const buildFlow = (overrides: Partial<ProjectionFlow> = {}): ProjectionFlow => ({
  id: 'flow',
  name: 'Flow',
  kind: 'income',
  amount: 100,
  start: 40,
  end: null,
  ...overrides,
});

/** A plan that saves, retires, repays debt and eventually runs out of money. */
const buildEventfulPlan = (overrides: Partial<ProjectionPlan> = {}): ProjectionPlan =>
  buildPlan({
    age: 50,
    retireAge: 60,
    endAge: 95,
    cash: 20_000,
    investments: 150_000,
    property: 300_000,
    debt: 90_000,
    debtRate: 5,
    debtPayment: 9_000,
    income: 80_000,
    spending: 50_000,
    retirementSpending: 45_000,
    retirementIncome: 15_000,
    returnRate: 6,
    inflation: 3,
    volatility: 12,
    raiseRate: 1,
    reserve: 25_000,
    flows: [
      buildFlow({ id: 'gift', amount: 10_000, start: 55 }),
      buildFlow({ id: 'travel', kind: 'expense', amount: 5_000, start: 'retirement', end: 70 }),
    ],
    ...overrides,
  });

const rowAt = ({ rows, age }: { rows: ProjectionYear[]; age: number }): ProjectionYear => {
  const row = rows.find((candidate) => candidate.age === age);
  if (!row) throw new Error(`No projection row for age ${age}`);
  return row;
};

describe('project', () => {
  describe('rows', () => {
    it('returns one row per age from the current age through the end age', () => {
      const rows = project({ plan: buildPlan({ age: 40, endAge: 42, startYear: 2026 }) });

      expect(rows.map(({ age, year }) => ({ age, year }))).toEqual([
        { age: 40, year: 2026 },
        { age: 41, year: 2027 },
        { age: 42, year: 2028 },
      ]);
    });

    it('returns a single row when the plan ends at the current age', () => {
      expect(project({ plan: buildPlan({ age: 40, endAge: 40 }) })).toHaveLength(1);
    });

    it('limits the number of years for an unrealistic end age', () => {
      expect(project({ plan: buildPlan({ endAge: 1_000_000_000 }) })).toHaveLength(150);
    });

    it('does not change the plan', () => {
      const plan = buildEventfulPlan();
      const snapshot = structuredClone(plan);

      project({ plan });

      expect(plan).toEqual(snapshot);
    });
  });

  describe('inflation', () => {
    it('erodes idle cash and compounds the nominal conversion factor', () => {
      const rows = project({ plan: buildPlan({ cash: 1_000, inflation: 25 }) });

      expect(rowAt({ rows, age: 40 }).factor).toBeCloseTo(1.25);
      expect(rowAt({ rows, age: 40 }).cash).toBeCloseTo(800);
      expect(rowAt({ rows, age: 41 }).factor).toBeCloseTo(1.5625);
      expect(rowAt({ rows, age: 41 }).cash).toBeCloseTo(640);
      rows.forEach((row) => expect(row.cash * row.factor).toBeCloseTo(1_000));
    });

    it('converts investment returns by dividing by inflation instead of subtracting it', () => {
      const rows = project({ plan: buildPlan({ investments: 1_000, returnRate: 10, inflation: 25 }) });
      const first = rowAt({ rows, age: 40 });

      expect(first.investments).toBeCloseTo(880);
      expect(first.growth).toBeCloseTo(80);
    });

    it('keeps income and spending constant in today’s money', () => {
      const rows = project({ plan: buildPlan({ income: 500, spending: 300, inflation: 25 }) });

      rows.forEach((row) => {
        expect(row.income).toBeCloseTo(500);
        expect(row.spending).toBeCloseTo(300);
        expect(row.saved).toBeCloseTo(200);
      });
    });

    it('keeps the real value of property', () => {
      const rows = project({ plan: buildPlan({ property: 1_000, inflation: 25 }) });

      rows.forEach((row) => {
        expect(row.property).toBe(1_000);
        expect(row.netWorth).toBeCloseTo(1_000);
      });
    });
  });

  describe('debt', () => {
    it('lets inflation reduce the real value of a fixed nominal debt', () => {
      const rows = project({ plan: buildPlan({ debt: 1_000, inflation: 25 }) });

      expect(rowAt({ rows, age: 40 }).debt).toBeCloseTo(800);
      expect(rowAt({ rows, age: 41 }).debt).toBeCloseTo(640);
      expect(rowAt({ rows, age: 41 }).netWorth).toBeCloseTo(-640);
    });

    it('charges nominal interest and pays a fixed nominal amount', () => {
      // Nominal: 1,000 + 100 interest - 100 payment = 1,000 every year.
      const rows = project({
        plan: buildPlan({ debt: 1_000, debtRate: 10, debtPayment: 100, income: 1_000, inflation: 25 }),
      });
      const first = rowAt({ rows, age: 40 });
      const second = rowAt({ rows, age: 41 });

      expect(first.interest).toBeCloseTo(80);
      expect(first.debtPayment).toBeCloseTo(80);
      expect(first.debt).toBeCloseTo(800);
      expect(second.interest).toBeCloseTo(64);
      expect(second.debtPayment).toBeCloseTo(64);
      expect(second.debt).toBeCloseTo(640);
    });

    it('caps the last payment at the amount owed and then stops paying', () => {
      const rows = project({ plan: buildPlan({ cash: 1_000, debt: 100, debtRate: 10, debtPayment: 500 }) });
      const first = rowAt({ rows, age: 40 });
      const second = rowAt({ rows, age: 41 });

      expect(first.debtPayment).toBeCloseTo(110);
      expect(first.debt).toBeCloseTo(0);
      expect(first.cash).toBeCloseTo(890);
      expect(second.interest).toBeCloseTo(0);
      expect(second.debtPayment).toBeCloseTo(0);
      expect(second.cash).toBeCloseTo(890);
    });

    it('pays debt before spending and reduces debt only by money that exists', () => {
      const rows = project({
        plan: buildPlan({ cash: 120, debt: 1_000, debtRate: 10, debtPayment: 300, spending: 50 }),
      });
      const first = rowAt({ rows, age: 40 });

      expect(first.debtPayment).toBeCloseTo(120);
      expect(first.debt).toBeCloseTo(980);
      expect(first.cash).toBeCloseTo(0);
      expect(first.withdrawn).toBeCloseTo(120);
      expect(first.shortfall).toBeCloseTo(230);
      expect(first.netFlow).toBeCloseTo(-350);
    });

    it('pays the full debt service when only spending is unaffordable', () => {
      const rows = project({ plan: buildPlan({ cash: 120, debt: 1_000, debtPayment: 100, spending: 50 }) });
      const first = rowAt({ rows, age: 40 });

      expect(first.debtPayment).toBeCloseTo(100);
      expect(first.debt).toBeCloseTo(900);
      expect(first.shortfall).toBeCloseTo(30);
    });
  });

  describe('saving', () => {
    it('fills the cash reserve before investing', () => {
      const rows = project({ plan: buildPlan({ cash: 10, reserve: 50, income: 100, spending: 40 }) });
      const first = rowAt({ rows, age: 40 });
      const second = rowAt({ rows, age: 41 });

      expect(first).toMatchObject({ cash: 50, investments: 20, saved: 60, withdrawn: 0, shortfall: 0 });
      expect(second).toMatchObject({ cash: 50, investments: 80, saved: 60 });
    });

    it('tops the reserve up to its value in today’s money', () => {
      const rows = project({ plan: buildPlan({ cash: 50, reserve: 50, income: 30, inflation: 25 }) });
      const first = rowAt({ rows, age: 40 });

      // Inflation cuts the 50 to 40, so 10 of the 30 surplus restores the reserve.
      expect(first.cash).toBeCloseTo(50);
      expect(first.investments).toBeCloseTo(20);
    });

    it('invests new savings but leaves existing cash above the reserve alone', () => {
      const rows = project({ plan: buildPlan({ cash: 200, reserve: 50, income: 10 }) });

      expect(rowAt({ rows, age: 40 })).toMatchObject({ cash: 200, investments: 10 });
    });

    it('starts earning on savings the year after they are made', () => {
      const rows = project({ plan: buildPlan({ income: 100, returnRate: 10 }) });

      expect(rowAt({ rows, age: 40 }).investments).toBeCloseTo(100);
      expect(rowAt({ rows, age: 41 }).growth).toBeCloseTo(10);
      expect(rowAt({ rows, age: 41 }).investments).toBeCloseTo(210);
    });
  });

  describe('deficits', () => {
    it('uses cash, then investments, then reports a shortfall', () => {
      const rows = project({ plan: buildPlan({ cash: 30, investments: 50, reserve: 30, spending: 40 }) });

      expect(rowAt({ rows, age: 40 })).toMatchObject({ cash: 0, investments: 40, withdrawn: 40, shortfall: 0 });
      expect(rowAt({ rows, age: 41 })).toMatchObject({ cash: 0, investments: 0, withdrawn: 40, shortfall: 0 });
      expect(rowAt({ rows, age: 42 })).toMatchObject({ cash: 0, investments: 0, withdrawn: 0, shortfall: 40 });
    });

    it('never sells property and never turns a shortfall into debt', () => {
      const rows = project({ plan: buildPlan({ property: 500_000, spending: 100 }) });

      rows.forEach((row) => {
        expect(row).toMatchObject({ property: 500_000, debt: 0, netWorth: 500_000, shortfall: 100 });
      });
    });

    it('counts one fils as an unmet expense in a three-decimal currency', () => {
      const plan = buildPlan({ currency: 'KWD', spending: 0.001, retireAge: 42 });
      expect(project({ plan })[0]?.shortfall).toBe(0.001);
      expect(stressTest({ plan }).successRate).toBe(0);
    });

    it('does not report rounding residue as a shortfall', () => {
      // 0.3 - 0.1 - 0.1 is slightly below 0.1 in floating point.
      const rows = project({ plan: buildPlan({ cash: 0.3, spending: 0.1 }) });

      expect(rowAt({ rows, age: 42 }).shortfall).toBe(0);
    });
  });

  describe('retirement', () => {
    it('treats the retirement age as the first retired year and stops raises there', () => {
      const rows = project({
        plan: buildPlan({
          age: 63,
          retireAge: 65,
          endAge: 66,
          income: 100,
          raiseRate: 10,
          spending: 50,
          retirementIncome: 20,
          retirementSpending: 70,
          inflation: 25,
          cash: 10_000,
        }),
      });

      expect(rowAt({ rows, age: 63 }).income).toBeCloseTo(100);
      expect(rowAt({ rows, age: 64 }).income).toBeCloseTo(110);
      expect(rowAt({ rows, age: 65 }).income).toBeCloseTo(20);
      expect(rowAt({ rows, age: 66 }).income).toBeCloseTo(20);
      expect(rows.map(({ spending }) => spending)).toEqual([50, 50, 70, 70]);
    });

    it('uses retirement amounts from the first row for someone already retired', () => {
      const rows = project({
        plan: buildPlan({ age: 70, retireAge: 65, endAge: 71, income: 100, retirementIncome: 20 }),
      });

      expect(rows.map(({ income }) => income)).toEqual([20, 20]);
    });
  });

  describe('flows', () => {
    it.each<{ name: string; start: ProjectionFlow['start']; end: ProjectionFlow['end']; ages: number[] }>([
      { name: 'once when the end is null', start: 41, end: null, ages: [41] },
      { name: 'once when start equals end', start: 41, end: 41, ages: [41] },
      { name: 'every year of an inclusive range', start: 41, end: 43, ages: [41, 42, 43] },
      { name: 'once at retirement', start: 'retirement', end: null, ages: [43] },
      { name: 'from retirement to an age', start: 'retirement', end: 45, ages: [43, 44, 45] },
      { name: 'through the first retired year', start: 42, end: 'retirement', ages: [42, 43] },
      { name: 'only the remaining years of a range already under way', start: 30, end: 41, ages: [40, 41] },
      { name: 'never when a one-off is in the past', start: 30, end: null, ages: [] },
      { name: 'never when the end is before the start', start: 44, end: 42, ages: [] },
    ])('applies $name', ({ start, end, ages }) => {
      const rows = project({
        plan: buildPlan({ age: 40, retireAge: 43, endAge: 45, flows: [buildFlow({ start, end })] }),
      });

      expect(rows.filter(({ income }) => income > 0).map(({ age }) => age)).toEqual(ages);
    });

    it('moves retirement events with the scenario while fixed-age events stay put', () => {
      const plan = buildPlan({
        retireAge: 41,
        endAge: 44,
        flows: [
          buildFlow({ id: 'pension', start: 'retirement', end: 44 }),
          buildFlow({ id: 'move', kind: 'expense', amount: 500, start: 'retirement' }),
          buildFlow({ id: 'car', kind: 'expense', amount: 300, start: 42 }),
        ],
      });
      const original = project({ plan });
      const later = project({ plan: { ...plan, retireAge: 43 } });

      expect(original.map(({ netFlow }) => netFlow)).toEqual([0, -400, -200, 100, 100]);
      expect(later.map(({ netFlow }) => netFlow)).toEqual([0, 0, -300, -400, 100]);
    });

    it('keeps a retirement event in the same calendar year when advancing both the start year and age', () => {
      const plan = buildPlan({
        startYear: 2026,
        age: 40,
        retireAge: 42,
        endAge: 43,
        flows: [buildFlow({ start: 'retirement' })],
      });
      const next = { ...plan, startYear: 2027, age: 41 };

      for (const scenario of [plan, next]) {
        const rows = project({ plan: scenario });
        expect(rows.filter(({ income }) => income > 0).map(({ year }) => year)).toEqual([2028]);
      }
    });

    it('adds income and expense flows to the regular amounts', () => {
      const rows = project({
        plan: buildPlan({
          income: 1_000,
          spending: 400,
          flows: [
            buildFlow({ id: 'bonus', amount: 50, start: 41 }),
            buildFlow({ id: 'rent', amount: 25, start: 41 }),
            buildFlow({ id: 'car', kind: 'expense', amount: 300, start: 41 }),
          ],
        }),
      });

      expect(rowAt({ rows, age: 40 })).toMatchObject({ income: 1_000, spending: 400, netFlow: 600 });
      expect(rowAt({ rows, age: 41 })).toMatchObject({ income: 1_075, spending: 700, netFlow: 375 });
    });
  });

  describe('reconciliation', () => {
    it('explains every year’s balances by its flows', () => {
      const plan = buildEventfulPlan();
      const rows = project({ plan });
      let previousNominalNetWorth = plan.cash + plan.investments - plan.debt;

      // The checks below must cover both saving and running out of money.
      expect(rows.some(({ saved }) => saved > 0)).toBe(true);
      expect(rows.some(({ shortfall }) => shortfall > 0)).toBe(true);

      rows.forEach((row) => {
        const nominalNetWorth = (row.netWorth - row.property) * row.factor;
        const nominalChange = (row.growth - row.interest + row.saved - row.withdrawn + row.debtPayment) * row.factor;

        expect(row.netWorth).toBeCloseTo(row.cash + row.investments + row.property - row.debt, 4);
        expect(row.netFlow).toBeCloseTo(row.saved - row.withdrawn - row.shortfall, 4);
        expect(nominalNetWorth - previousNominalNetWorth).toBeCloseTo(nominalChange, 4);
        expect(Math.min(row.cash, row.investments, row.debt)).toBeGreaterThanOrEqual(0);

        previousNominalNetWorth = nominalNetWorth;
      });
    });
  });

  describe('comparison', () => {
    const totalShortfall = ({ plan }: { plan: ProjectionPlan }): number =>
      project({ plan }).reduce((total, { shortfall }) => total + shortfall, 0);

    it('leaves less unmet when retiring later or spending less', () => {
      const baseline = totalShortfall({ plan: buildEventfulPlan() });

      expect(baseline).toBeGreaterThan(0);
      expect(totalShortfall({ plan: buildEventfulPlan({ retireAge: 63 }) })).toBeLessThan(baseline);
      expect(totalShortfall({ plan: buildEventfulPlan({ retirementSpending: 40_000 }) })).toBeLessThan(baseline);
    });

    it('matches the baseline in every year before a scenario diverges', () => {
      const baseline = project({ plan: buildEventfulPlan() });
      const laterRetirement = project({ plan: buildEventfulPlan({ retireAge: 63 }) });

      // Ages 50 to 59 come before either retirement; at 60 only the baseline has retired.
      expect(laterRetirement.slice(0, 10)).toEqual(baseline.slice(0, 10));
      expect(laterRetirement.at(10)).not.toEqual(baseline.at(10));
    });
  });
});

describe('stressTest', () => {
  /** One year in which the plan succeeds only if investments of 100 grow to cover `spending`. */
  const buildOneYearPlan = (overrides: Partial<ProjectionPlan> = {}): ProjectionPlan =>
    buildPlan({ endAge: 40, investments: 100, spending: 100, volatility: 10, ...overrides });

  it('returns the same result for the same plan and does not change it', () => {
    const plan = buildEventfulPlan();
    const snapshot = structuredClone(plan);

    expect(stressTest({ plan })).toEqual(stressTest({ plan }));
    expect(plan).toEqual(snapshot);
  });

  it('runs 500 trials by default and keeps requested counts within limits', () => {
    const plan = buildOneYearPlan();

    expect(stressTest({ plan }).trials).toBe(500);
    expect(stressTest({ plan, trials: 20 }).trials).toBe(20);
    expect(stressTest({ plan, trials: 0 }).trials).toBe(1);
    expect(stressTest({ plan, trials: 1_000_000 }).trials).toBe(5_000);
  });

  it('agrees with the projection when there is no volatility', () => {
    expect(stressTest({ plan: buildOneYearPlan({ volatility: 0 }) }).successRate).toBe(100);
    expect(stressTest({ plan: buildOneYearPlan({ volatility: 0, spending: 101 }) }).successRate).toBe(0);
  });

  it('counts a temporary shortfall as a failure even if the plan recovers', () => {
    const plan = buildPlan({
      flows: [
        buildFlow({ id: 'bill', kind: 'expense', amount: 100, start: 40 }),
        buildFlow({ id: 'windfall', amount: 10_000, start: 41 }),
      ],
    });

    expect(stressTest({ plan }).successRate).toBe(0);
  });

  it('counts unpaid debt service as a failure', () => {
    expect(stressTest({ plan: buildPlan({ debt: 1_000, debtPayment: 100 }) }).successRate).toBe(0);
  });

  it('draws returns from a normal distribution around the expected return', () => {
    // Success needs a return at or above the mean (50%), then one standard deviation above it (about 15.9%).
    const atMean = stressTest({ plan: buildOneYearPlan(), trials: 5_000 }).successRate;
    const oneDeviationAbove = stressTest({ plan: buildOneYearPlan({ spending: 110 }), trials: 5_000 }).successRate;

    expect(atMean).toBeGreaterThan(47);
    expect(atMean).toBeLessThan(53);
    expect(oneDeviationAbove).toBeGreaterThan(13.5);
    expect(oneDeviationAbove).toBeLessThan(18.5);
  });

  it('never loses more than the whole investment', () => {
    const plan = buildOneYearPlan({ cash: 100, volatility: 1_000 });

    expect(stressTest({ plan }).successRate).toBe(100);
  });

  it('gives plans with different start years the same return in the same calendar year', () => {
    const startsIn2027 = buildOneYearPlan({ startYear: 2027, spending: 105 });
    // Receives the same 100 at the end of 2026, so it is also invested only during 2027.
    const startsIn2026 = buildPlan({
      startYear: 2026,
      endAge: 41,
      volatility: 10,
      flows: [
        buildFlow({ id: 'deposit', amount: 100, start: 40 }),
        buildFlow({ id: 'bill', kind: 'expense', amount: 105, start: 41 }),
      ],
    });

    expect(stressTest({ plan: startsIn2026 })).toEqual(stressTest({ plan: startsIn2027 }));
  });

  it('never rates a cheaper version of the same plan lower', () => {
    const rates = [45_000, 40_000, 35_000, 30_000, 25_000].map(
      (retirementSpending) => stressTest({ plan: buildEventfulPlan({ retirementSpending }) }).successRate,
    );

    expect(rates).toEqual(rates.toSorted((a, b) => a - b));
    expect(rates.at(-1)).toBeGreaterThan(rates.at(0) ?? 100);
  });
});
