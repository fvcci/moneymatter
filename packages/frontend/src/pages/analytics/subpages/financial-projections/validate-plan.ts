import {
  MAX_PROJECTION_FLOWS,
  PROJECTION_CURRENCY_PATTERN,
  PROJECTION_ID_MAX_LENGTH,
  PROJECTION_LIMITS,
  PROJECTION_NAME_MAX_LENGTH,
  type ProjectionFlow,
  type ProjectionPlan,
} from '@bt/shared/types';

import { resolveFlowAge } from './projection';

const MONEY_FIELDS = [
  'cash',
  'reserve',
  'investments',
  'property',
  'debt',
  'debtPayment',
  'income',
  'spending',
  'retirementIncome',
  'retirementSpending',
] as const satisfies (keyof ProjectionPlan)[];

/** i18n error key per invalid field. */
export type FlowErrors = Partial<Record<keyof ProjectionFlow, string>>;

interface PlanErrors {
  /** `fields.flows` is about the list as a whole; problems inside one event are in `flows`. */
  fields: Partial<Record<keyof ProjectionPlan, string>>;
  /** One entry per event, in the plan's order. Empty for a valid event. */
  flows: FlowErrors[];
}

// Blank inputs reach the plan as NaN, which every range check below has to reject.
const isWithin = ({ value, min, max }: { value: number; min: number; max: number }): boolean =>
  Number.isFinite(value) && value >= min && value <= max;

const isWholeWithin = ({ value, min, max }: { value: number; min: number; max: number }): boolean =>
  Number.isInteger(value) && isWithin({ value, min, max });

const isValidId = ({ id }: { id: string }): boolean => id.trim() !== '' && id.length <= PROJECTION_ID_MAX_LENGTH;

const isValidName = ({ name }: { name: string }): boolean =>
  isWithin({ value: name.trim().length, min: 1, max: PROJECTION_NAME_MAX_LENGTH });

const getFlowErrors = ({ flow, plan }: { flow: ProjectionFlow; plan: ProjectionPlan }): FlowErrors => {
  const errors: FlowErrors = {};
  const isInPlan = ({ age }: { age: number | 'retirement' }): boolean =>
    age === 'retirement' || isWholeWithin({ value: age, min: plan.age, max: plan.endAge });
  const { retireAge } = plan;

  if (!isValidId({ id: flow.id })) errors.id = 'analytics.projections.inputs.errors.id';
  else if (plan.flows.filter(({ id }) => id === flow.id).length > 1) {
    errors.id = 'analytics.projections.inputs.errors.duplicateEvent';
  }
  if (!isValidName({ name: flow.name })) errors.name = 'analytics.projections.inputs.errors.eventName';
  if (!isWithin({ value: flow.amount, ...PROJECTION_LIMITS.money })) {
    errors.amount = 'analytics.projections.inputs.errors.amount';
  }
  if (!isInPlan({ age: flow.start })) errors.start = 'analytics.projections.inputs.errors.eventAge';
  if (flow.end !== null) {
    if (!isInPlan({ age: flow.end })) errors.end = 'analytics.projections.inputs.errors.eventAge';
    else if (resolveFlowAge({ age: flow.end, retireAge }) < resolveFlowAge({ age: flow.start, retireAge })) {
      errors.end = 'analytics.projections.inputs.errors.eventEndBeforeStart';
    }
  }

  return errors;
};

export const getPlanErrors = ({ plan }: { plan: ProjectionPlan }): PlanErrors => {
  const fields: PlanErrors['fields'] = {};

  if (!isValidId({ id: plan.id })) fields.id = 'analytics.projections.inputs.errors.id';
  if (!isValidName({ name: plan.name })) fields.name = 'analytics.projections.inputs.errors.planName';
  if (!PROJECTION_CURRENCY_PATTERN.test(plan.currency)) {
    fields.currency = 'analytics.projections.inputs.errors.currency';
  }
  if (!isWholeWithin({ value: plan.startYear, ...PROJECTION_LIMITS.startYear })) {
    fields.startYear = 'analytics.projections.inputs.errors.startYear';
  }

  for (const key of ['age', 'retireAge', 'endAge'] as const) {
    if (!isWholeWithin({ value: plan[key], ...PROJECTION_LIMITS.age })) {
      fields[key] = 'analytics.projections.inputs.errors.age';
    }
  }
  if (!fields.retireAge && plan.retireAge < plan.age) {
    fields.retireAge = 'analytics.projections.inputs.errors.retireBeforeCurrentAge';
  }
  if (!fields.endAge && plan.endAge < plan.retireAge) {
    fields.endAge = 'analytics.projections.inputs.errors.endBeforeRetirement';
  }

  for (const key of MONEY_FIELDS) {
    if (!isWithin({ value: plan[key], ...PROJECTION_LIMITS.money })) {
      fields[key] = 'analytics.projections.inputs.errors.amount';
    }
  }
  for (const key of ['returnRate', 'raiseRate'] as const) {
    if (!isWithin({ value: plan[key], ...PROJECTION_LIMITS[key] })) {
      fields[key] = 'analytics.projections.inputs.errors.signedRate';
    }
  }
  for (const key of ['inflation', 'debtRate'] as const) {
    if (!isWithin({ value: plan[key], ...PROJECTION_LIMITS[key] })) {
      fields[key] = 'analytics.projections.inputs.errors.rate';
    }
  }
  if (!isWithin({ value: plan.volatility, ...PROJECTION_LIMITS.volatility })) {
    fields.volatility = 'analytics.projections.inputs.errors.volatility';
  }
  if (plan.flows.length > MAX_PROJECTION_FLOWS) fields.flows = 'analytics.projections.inputs.errors.tooManyEvents';

  return { fields, flows: plan.flows.map((flow) => getFlowErrors({ flow, plan })) };
};

/** The i18n key of the plan's first problem, or null when it can be projected and saved. */
export const validatePlan = ({ plan }: { plan: ProjectionPlan }): string | null => {
  const { fields, flows } = getPlanErrors({ plan });

  return [fields, ...flows].flatMap((errors) => Object.values(errors))[0] ?? null;
};
