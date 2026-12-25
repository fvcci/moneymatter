import { ACCOUNT_CATEGORIES, type NetWorthHistoryPoint } from '@bt/shared/types';
import { describe, expect, it } from 'vitest';

import { buildProjectionSeed } from './use-projection-seed';

const NOW = new Date(2026, 8, 24);

const period = ({ month, income, expenses }: { month: string; income: number; expenses: number }) => ({
  periodStart: `${month}-01`,
  periodEnd: `${month}-28`,
  income,
  expenses,
  netFlow: income - expenses,
});

const point = ({
  assets = {},
  liabilities = {},
}: {
  assets?: Partial<NetWorthHistoryPoint['assets']>;
  liabilities?: Partial<NetWorthHistoryPoint['liabilities']>;
} = {}): NetWorthHistoryPoint => {
  const allAssets = { cash: 0, investments: 0, vehicles: 0, ventures: 0, realAssets: 0, ...assets };
  const allLiabilities = {
    [ACCOUNT_CATEGORIES.creditCard]: 0,
    [ACCOUNT_CATEGORIES.loan]: 0,
    [ACCOUNT_CATEGORIES.overdraft]: 0,
    ...liabilities,
  };
  const assetsTotal = Object.values(allAssets).reduce((total, value) => total + value, 0);
  const liabilitiesTotal = Object.values(allLiabilities).reduce((total, value) => total + value, 0);
  return {
    date: '2026-09-24',
    assets: allAssets,
    assetsTotal,
    liabilities: allLiabilities,
    liabilitiesTotal,
    loanSecuredBy: { realAssets: 0, vehicles: 0 },
    netWorth: assetsTotal + liabilitiesTotal,
  };
};

const THREE_MONTHS = ['2026-06', '2026-07', '2026-08'].map((month) =>
  period({ month, income: 5_000, expenses: 3_000 }),
);

const build = (overrides: Partial<Parameters<typeof buildProjectionSeed>[0]> = {}) =>
  buildProjectionSeed({
    history: { points: [point({ assets: { cash: 1_000 } })] },
    periods: THREE_MONTHS,
    currency: 'USD',
    now: NOW,
    ...overrides,
  });

describe('buildProjectionSeed', () => {
  it('returns a zeroed, incomplete seed with the default assumptions when there is no data', () => {
    expect(build({ history: undefined, periods: [] })).toEqual({
      seed: {
        id: '',
        name: '',
        currency: 'USD',
        startYear: 2026,
        age: 35,
        retireAge: 65,
        endAge: 90,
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
        returnRate: 6,
        inflation: 2,
        volatility: 15,
        raiseRate: 0,
        reserve: 0,
        flows: [],
      },
      monthsUsed: 0,
      incomplete: true,
    });
  });

  describe('cash flow', () => {
    it('annualizes the average month and ignores the current partial month', () => {
      const periods = [...THREE_MONTHS, period({ month: '2026-09', income: 90_000, expenses: 90_000 })];
      const { seed, monthsUsed, incomplete } = build({ periods });
      expect(seed).toMatchObject({ income: 60_000, spending: 36_000, retirementSpending: 36_000 });
      expect(monthsUsed).toBe(3);
      expect(incomplete).toBe(false);
    });

    it('counts empty months after the first active one but not the ones before it', () => {
      const periods = [
        period({ month: '2026-04', income: 0, expenses: 0 }),
        period({ month: '2026-05', income: 4_000, expenses: 2_000 }),
        period({ month: '2026-06', income: 0, expenses: 0 }),
        period({ month: '2026-07', income: 4_000, expenses: 2_000 }),
        period({ month: '2026-08', income: 4_000, expenses: 2_000 }),
      ];
      const { seed, monthsUsed } = build({ periods });
      expect(monthsUsed).toBe(4);
      expect(seed).toMatchObject({ income: 36_000, spending: 18_000 });
    });

    it('annualizes a short history but marks it incomplete', () => {
      const { seed, monthsUsed, incomplete } = build({ periods: THREE_MONTHS.slice(-2) });
      expect(seed).toMatchObject({ income: 60_000, spending: 36_000 });
      expect(monthsUsed).toBe(2);
      expect(incomplete).toBe(true);
    });

    it('keeps a deficit', () => {
      const periods = THREE_MONTHS.map((p) => ({ ...p, income: 2_000, netFlow: -1_000 }));
      expect(build({ periods }).seed).toMatchObject({ income: 24_000, spending: 36_000 });
    });

    it('floors spending at zero when refunds exceed purchases', () => {
      const periods = THREE_MONTHS.map((p) => ({ ...p, expenses: -100 }));
      expect(build({ periods }).seed.spending).toBe(0);
    });

    it('rounds annualized amounts to the currency decimals', () => {
      const periods = THREE_MONTHS.map((p, i) => ({ ...p, income: i === 0 ? 100.01 : 100 }));
      expect(build({ periods }).seed.income).toBe(1_200.04);
      expect(build({ periods, currency: 'JPY' }).seed.income).toBe(1_200);
    });
  });

  describe('balances', () => {
    it('uses the last point and keeps illiquid assets out of cash and investments', () => {
      const current = point({
        assets: { cash: 10_000, investments: 50_000, realAssets: 300_000, vehicles: 15_000, ventures: 5_000 },
      });
      const { seed } = build({ history: { points: [point({ assets: { cash: 1 } }), current] } });
      expect(seed).toMatchObject({ cash: 10_000, investments: 50_000, property: 320_000, debt: 0 });
    });

    it('turns signed liabilities into one positive debt without reducing assets', () => {
      const current = point({
        assets: { cash: 10_000, realAssets: 300_000 },
        liabilities: { [ACCOUNT_CATEGORIES.creditCard]: -1_500, overdraft: -500, loan: -200_000 },
      });
      const { seed } = build({ history: { points: [current] } });
      expect(seed).toMatchObject({ cash: 10_000, property: 300_000, debt: 202_000 });
      expect(seed.cash + seed.investments + seed.property - seed.debt).toBe(current.netWorth);
    });

    it('moves negative assets into debt and an overpaid loan into property', () => {
      const current = point({
        assets: { cash: 1_000, investments: -200 },
        liabilities: { [ACCOUNT_CATEGORIES.creditCard]: -300, loan: 50 },
      });
      const { seed } = build({ history: { points: [current] } });
      expect(seed).toMatchObject({ cash: 1_000, investments: 0, property: 50, debt: 500 });
      expect(seed.cash + seed.investments + seed.property - seed.debt).toBe(current.netWorth);
    });

    it('leaves the debt payment out of the plan and asks for loan terms', () => {
      const withLoan = build({ history: { points: [point({ liabilities: { loan: -10_000 } })] } });
      expect(withLoan.seed).toMatchObject({ debt: 10_000, debtRate: 0, debtPayment: 0, spending: 36_000 });
      expect(withLoan.incomplete).toBe(true);

      const cardPoint = point({ liabilities: { [ACCOUNT_CATEGORIES.creditCard]: -500 } });
      const withCard = build({ history: { points: [cardPoint] } });
      expect(withCard.incomplete).toBe(false);
    });

    it('is incomplete when the snapshot could not be valued fully', () => {
      const history = { points: [point()], degraded: { fxFallbackCurrencies: ['UAH'] } };
      expect(build({ history }).incomplete).toBe(true);
    });
  });

  describe('ages', () => {
    it.each([
      { birthYear: 1986, expected: { age: 40, retireAge: 65, endAge: 90 } },
      { birthYear: 1956, expected: { age: 70, retireAge: 70, endAge: 90 } },
      { birthYear: 1920, expected: { age: 35, retireAge: 65, endAge: 90 } },
      { birthYear: 2030, expected: { age: 35, retireAge: 65, endAge: 90 } },
      { birthYear: null, expected: { age: 35, retireAge: 65, endAge: 90 } },
    ])('birth year $birthYear -> $expected', ({ birthYear, expected }) => {
      expect(build({ birthYear }).seed).toMatchObject(expected);
    });
  });
});
