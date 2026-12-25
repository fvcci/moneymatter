/**
 * Year-by-year projection of a financial plan.
 *
 * Timing of a year: opening balances are held for the whole year, returns and debt interest accrue on them, then
 * income, debt service and spending settle together at year-end prices. The first row is therefore labelled `startYear` and
 * covers a full twelve months from the opening snapshot, even when it starts partway through a calendar year.
 *
 * Balances are carried in nominal money and divided by the year's `factor` only when reported, so fixed nominal
 * amounts (cash, debt, debt payments) lose purchasing power without a separate adjustment.
 *
 * Plans are expected to be validated already: non-negative amounts, whole ages, and inflation above -100%.
 */
import { getSmallestCurrencyUnit } from '@/js/helpers/currency-decimals';
import type { ProjectionFlow, ProjectionPlan } from '@bt/shared/types';

/** Every money field is in today's purchasing power. Multiply by `factor` to get that year's nominal amount. */
export interface ProjectionYear {
  age: number;
  year: number;
  /** Year-end price level relative to today. */
  factor: number;
  /** Cash + investments + property - debt, at year end. */
  netWorth: number;
  cash: number;
  investments: number;
  property: number;
  debt: number;
  /** Salary or retirement income, plus income flows. */
  income: number;
  /** Planned spending plus expense flows, including any part that `shortfall` reports as unmet. */
  spending: number;
  /** Debt service actually paid, which is below the amount due when money runs out. */
  debtPayment: number;
  /** Interest charged on the opening debt. */
  interest: number;
  /** Nominal investment return on the opening balance, before subtracting inflation's effect on that balance. */
  growth: number;
  /** Surplus added to cash and investments. */
  saved: number;
  /** Amount taken from cash and investments to cover a deficit. */
  withdrawn: number;
  /** Spending and debt service that no liquid money was left to cover. */
  shortfall: number;
  /** Income - spending - debt service due. Always equals `saved - withdrawn - shortfall`. */
  netFlow: number;
}

interface ScheduledYear {
  age: number;
  year: number;
  factor: number;
  shortfallTolerance: number;
  income: number;
  spending: number;
}

interface NominalBalances {
  cash: number;
  investments: number;
  debt: number;
}

/** Keeps a mistyped end age from freezing the page while the user edits a plan. */
const MAX_YEARS = 150;
const MAX_TRIALS = 5000;
const DEFAULT_TRIALS = 500;
/** An investment can lose everything, never more. */
const MIN_RETURN_RATE = -100;
const STRESS_TEST_SEED = 20_011;
const UINT32_RANGE = 2 ** 32;

export const resolveFlowAge = ({ age, retireAge }: { age: ProjectionFlow['start']; retireAge: number }): number =>
  age === 'retirement' ? retireAge : age;

/** Leave the year blank while the user is retyping an age or the starting year. */
export const yearLabelAtAge = ({ plan, age }: { plan: ProjectionPlan; age: number }): string => {
  const year = plan.startYear + age - plan.age;
  return Number.isInteger(year) ? String(year) : '';
};

export const isFlowActive = ({
  flow,
  age,
  retireAge,
}: {
  flow: ProjectionFlow;
  age: number;
  retireAge: number;
}): boolean => {
  const start = resolveFlowAge({ age: flow.start, retireAge });
  const end = resolveFlowAge({ age: flow.end ?? flow.start, retireAge });

  return age >= start && age <= end;
};

const sumFlows = ({ plan, kind, age }: { plan: ProjectionPlan; kind: ProjectionFlow['kind']; age: number }): number =>
  plan.flows.reduce(
    (total, flow) =>
      flow.kind === kind && isFlowActive({ flow, age, retireAge: plan.retireAge }) ? total + flow.amount : total,
    0,
  );

/** Income and spending per year, in today's money. Independent of returns, so all stress-test trials share it. */
const buildSchedule = ({ plan }: { plan: ProjectionPlan }): ScheduledYear[] => {
  const shortfallTolerance = getSmallestCurrencyUnit({ code: plan.currency }) / 2;
  const yearCount = Math.min(Math.max(plan.endAge - plan.age + 1, 0), MAX_YEARS);

  return Array.from({ length: yearCount }, (_, index) => {
    const age = plan.age + index;
    const isRetired = age >= plan.retireAge;
    const regularIncome = isRetired ? plan.retirementIncome : plan.income * (1 + plan.raiseRate / 100) ** index;
    const regularSpending = isRetired ? plan.retirementSpending : plan.spending;

    return {
      age,
      year: plan.startYear + index,
      shortfallTolerance,
      factor: (1 + plan.inflation / 100) ** (index + 1),
      income: regularIncome + sumFlows({ plan, kind: 'income', age }),
      spending: regularSpending + sumFlows({ plan, kind: 'expense', age }),
    };
  });
};

const getOpeningBalances = ({ plan }: { plan: ProjectionPlan }): NominalBalances => ({
  cash: plan.cash,
  investments: plan.investments,
  debt: plan.debt,
});

const simulateYear = ({
  plan,
  scheduled,
  opening,
  returnRate,
}: {
  plan: ProjectionPlan;
  scheduled: ScheduledYear;
  opening: NominalBalances;
  returnRate: number;
}): { row: ProjectionYear; closing: NominalBalances } => {
  const { age, year, factor } = scheduled;
  const income = scheduled.income * factor;
  const spending = scheduled.spending * factor;

  const growth = opening.investments * (returnRate / 100);
  const availableInvestments = Math.max(opening.investments + growth, 0);

  const interest = opening.debt * (plan.debtRate / 100);
  const debtOwed = opening.debt + interest;
  const debtDue = Math.min(plan.debtPayment, debtOwed);
  // Debt is served before spending, and only money that exists can reduce it.
  const debtPayment = Math.min(debtDue, income + opening.cash + availableInvestments);

  const netFlow = income - spending - debtDue;
  const surplus = Math.max(netFlow, 0);
  const deficit = Math.max(-netFlow, 0);

  const addedToCash = Math.min(surplus, Math.max(plan.reserve * factor - opening.cash, 0));
  const takenFromCash = Math.min(deficit, opening.cash);
  const takenFromInvestments = Math.min(deficit - takenFromCash, availableInvestments);
  const shortfall = (deficit - takenFromCash - takenFromInvestments) / factor;

  const closing: NominalBalances = {
    cash: opening.cash + addedToCash - takenFromCash,
    investments: availableInvestments + (surplus - addedToCash) - takenFromInvestments,
    debt: debtOwed - debtPayment,
  };

  return {
    closing,
    row: {
      age,
      year,
      factor,
      netWorth: (closing.cash + closing.investments - closing.debt) / factor + plan.property,
      cash: closing.cash / factor,
      investments: closing.investments / factor,
      property: plan.property,
      debt: closing.debt / factor,
      income: scheduled.income,
      spending: scheduled.spending,
      debtPayment: debtPayment / factor,
      interest: interest / factor,
      growth: growth / factor,
      saved: surplus / factor,
      withdrawn: (takenFromCash + takenFromInvestments) / factor,
      shortfall: shortfall < scheduled.shortfallTolerance ? 0 : shortfall,
      netFlow: netFlow / factor,
    },
  };
};

/** One row per age from `plan.age` through `plan.endAge`, using the plan's expected return every year. */
export const project = ({ plan }: { plan: ProjectionPlan }): ProjectionYear[] => {
  let balances = getOpeningBalances({ plan });

  return buildSchedule({ plan }).map((scheduled) => {
    const { row, closing } = simulateYear({ plan, scheduled, opening: balances, returnRate: plan.returnRate });
    balances = closing;
    return row;
  });
};

/** Scrambles an integer into an unsigned 32-bit one, so that neighbouring inputs give unrelated outputs. */
const scramble = ({ value }: { value: number }): number => {
  let bits = value | 0;
  bits = Math.imul(bits ^ (bits >>> 16), 0x45d9f3b);
  bits = Math.imul(bits ^ (bits >>> 15), 0x2c1b3c6d);
  return (bits ^ (bits >>> 16)) >>> 0;
};

/**
 * Standard normal draw fixed by trial and calendar year. Plans that start in different years or run for different
 * lengths meet the same market in the same year, so their success rates differ only because the plans do.
 */
const drawMarketShock = ({ trial, year }: { trial: number; year: number }): number => {
  const trialSeed = scramble({ value: STRESS_TEST_SEED + trial });
  const radiusBits = scramble({ value: trialSeed + year });
  const angleBits = scramble({ value: radiusBits + STRESS_TEST_SEED });
  // The half step keeps the logarithm's input above zero.
  const radius = Math.sqrt(-2 * Math.log((radiusBits + 0.5) / UINT32_RANGE));

  return radius * Math.cos((2 * Math.PI * angleBits) / UINT32_RANGE);
};

/**
 * Share of trials (0..100) in which every year's spending and debt service is met, with each year's return drawn from
 * a normal distribution around `returnRate`. The returned `trials` is the number run, between 1 and `MAX_TRIALS`.
 */
export const stressTest = ({
  plan,
  trials = DEFAULT_TRIALS,
}: {
  plan: ProjectionPlan;
  trials?: number;
}): { successRate: number; trials: number } => {
  const schedule = buildSchedule({ plan });
  const trialCount = Math.min(Math.max(Math.trunc(trials), 1), MAX_TRIALS);
  let successes = 0;

  for (let trial = 0; trial < trialCount; trial++) {
    let balances = getOpeningBalances({ plan });

    const hasShortfall = schedule.some((scheduled) => {
      const shock = drawMarketShock({ trial, year: scheduled.year });
      const returnRate = Math.max(plan.returnRate + plan.volatility * shock, MIN_RETURN_RATE);
      const { row, closing } = simulateYear({ plan, scheduled, opening: balances, returnRate });
      balances = closing;
      return row.shortfall > 0;
    });

    if (!hasShortfall) successes++;
  }

  return { successRate: (successes / trialCount) * 100, trials: trialCount };
};
