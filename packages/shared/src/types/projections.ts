export const PROJECTION_FLOW_KINDS = ['income', 'expense'] as const;
export type ProjectionFlowKind = (typeof PROJECTION_FLOW_KINDS)[number];

/** Flow age that follows the plan's `retireAge`. */
export const PROJECTION_RETIREMENT_AGE = 'retirement';

export interface ProjectionFlow {
  id: string;
  name: string;
  kind: ProjectionFlowKind;
  amount: number;
  /** Age the flow starts at. */
  start: number | typeof PROJECTION_RETIREMENT_AGE;
  /** Last age the flow applies to; `null` makes it a one-time flow at `start`. */
  end: number | typeof PROJECTION_RETIREMENT_AGE | null;
}

/**
 * A saved financial projection, persisted in the user-settings JSONB. Amounts are major units of
 * `currency`; `debtRate`, `returnRate`, `inflation`, `volatility` and `raiseRate` are percentage
 * points (7 means 7%).
 */
export interface ProjectionPlan {
  id: string;
  name: string;
  currency: string;
  startYear: number;
  age: number;
  retireAge: number;
  endAge: number;
  cash: number;
  investments: number;
  property: number;
  debt: number;
  debtRate: number;
  debtPayment: number;
  income: number;
  spending: number;
  retirementSpending: number;
  retirementIncome: number;
  returnRate: number;
  inflation: number;
  volatility: number;
  raiseRate: number;
  reserve: number;
  flows: ProjectionFlow[];
}

export const MAX_PROJECTION_PLANS = 10;
export const MAX_PROJECTION_FLOWS = 40;
export const PROJECTION_ID_MAX_LENGTH = 64;
export const PROJECTION_NAME_MAX_LENGTH = 80;
export const PROJECTION_CURRENCY_PATTERN = /^[A-Z]{3}$/;

export const PROJECTION_LIMITS = {
  startYear: { min: 1900, max: 2200 },
  age: { min: 0, max: 120 },
  money: { min: 0, max: 1e12 },
  returnRate: { min: -50, max: 50 },
  raiseRate: { min: -50, max: 50 },
  inflation: { min: 0, max: 50 },
  debtRate: { min: 0, max: 50 },
  volatility: { min: 0, max: 100 },
} as const;
