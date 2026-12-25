import { MAX_PROJECTION_FLOWS, type ProjectionFlow, type ProjectionPlan } from '@bt/shared/types';
import { describe, expect, it } from 'vitest';

import { getPlanErrors, validatePlan } from './validate-plan';

const ERRORS = 'analytics.projections.inputs.errors';

const makeFlow = (overrides: Partial<ProjectionFlow> = {}): ProjectionFlow => ({
  id: 'flow-1',
  name: 'New car',
  kind: 'expense',
  amount: 20_000,
  start: 40,
  end: null,
  ...overrides,
});

const makePlan = (overrides: Partial<ProjectionPlan> = {}): ProjectionPlan => ({
  id: 'plan-1',
  name: 'Base plan',
  currency: 'USD',
  startYear: 2026,
  age: 35,
  retireAge: 60,
  endAge: 95,
  cash: 20_000,
  investments: 150_000,
  property: 300_000,
  debt: 200_000,
  debtRate: 4,
  debtPayment: 15_000,
  income: 90_000,
  spending: 50_000,
  retirementSpending: 45_000,
  retirementIncome: 20_000,
  returnRate: 7,
  inflation: 2.5,
  volatility: 15,
  raiseRate: 1,
  reserve: 15_000,
  flows: [],
  ...overrides,
});

const validate = (overrides: Partial<ProjectionPlan>) => validatePlan({ plan: makePlan(overrides) });
const validateFlow = (overrides: Partial<ProjectionFlow>) => validate({ flows: [makeFlow(overrides)] });

describe('validatePlan', () => {
  it.each<[string, Partial<ProjectionPlan>]>([
    ['a typical plan', {}],
    ['a single-year plan', { age: 60, retireAge: 60, endAge: 60 }],
    ['the widest ages', { age: 0, retireAge: 0, endAge: 120 }],
    ['zero and maximum money', { cash: 0, investments: 1e12 }],
    ['the lowest rates', { returnRate: -50, raiseRate: -50, inflation: 0, debtRate: 0, volatility: 0 }],
    ['the highest rates', { returnRate: 50, raiseRate: 50, inflation: 50, debtRate: 50, volatility: 100 }],
    ['a name that fits once trimmed', { name: ` ${'a'.repeat(80)} ` }],
    ['the longest id', { id: 'a'.repeat(64) }],
  ])('accepts %s', (_, overrides) => {
    expect(validate(overrides)).toBeNull();
  });

  it.each<[string, Partial<ProjectionPlan>, string]>([
    ['a blank id', { id: ' ' }, 'id'],
    ['a long id', { id: 'a'.repeat(65) }, 'id'],
    ['a blank name', { name: '  ' }, 'planName'],
    ['a long name', { name: 'a'.repeat(81) }, 'planName'],
    ['a lowercase currency', { currency: 'usd' }, 'currency'],
    ['a long currency', { currency: 'USDT' }, 'currency'],
    ['an early start year', { startYear: 1899 }, 'startYear'],
    ['a late start year', { startYear: 2201 }, 'startYear'],
    ['a fractional age', { age: 35.5 }, 'age'],
    ['a negative age', { age: -1 }, 'age'],
    ['an end age above the limit', { endAge: 121 }, 'age'],
    ['a blank age', { retireAge: NaN }, 'age'],
    ['retirement before the current age', { retireAge: 34 }, 'retireBeforeCurrentAge'],
    ['an end before retirement', { endAge: 59 }, 'endBeforeRetirement'],
  ])('rejects %s', (_, overrides, error) => {
    expect(validate(overrides)).toBe(`${ERRORS}.${error}`);
  });

  it.each([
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
  ] as const)('rejects an out-of-range or blank %s', (key) => {
    for (const value of [-1, 1e12 + 1, NaN, Infinity]) {
      expect(getPlanErrors({ plan: makePlan({ [key]: value }) }).fields).toEqual({ [key]: `${ERRORS}.amount` });
    }
  });

  it.each([
    { key: 'returnRate', min: -50, max: 50, error: 'signedRate' },
    { key: 'raiseRate', min: -50, max: 50, error: 'signedRate' },
    { key: 'inflation', min: 0, max: 50, error: 'rate' },
    { key: 'debtRate', min: 0, max: 50, error: 'rate' },
    { key: 'volatility', min: 0, max: 100, error: 'volatility' },
  ] as const)('rejects $key outside $min..$max', ({ key, min, max, error }) => {
    for (const value of [min - 0.1, max + 0.1, NaN]) {
      expect(getPlanErrors({ plan: makePlan({ [key]: value }) }).fields).toEqual({ [key]: `${ERRORS}.${error}` });
    }
  });

  it('caps the number of events', () => {
    const flows = Array.from({ length: MAX_PROJECTION_FLOWS + 1 }, (_, index) => makeFlow({ id: `flow-${index}` }));

    expect(validate({ flows: flows.slice(1) })).toBeNull();
    expect(validate({ flows })).toBe(`${ERRORS}.tooManyEvents`);
  });
});

describe('validatePlan events', () => {
  it.each<[string, Partial<ProjectionFlow>]>([
    ['a one-time event', { end: null }],
    ['the whole plan', { start: 35, end: 95 }],
    ['a single repeated year', { start: 40, end: 40 }],
    ['a start and end at retirement', { start: 'retirement', end: 'retirement' }],
    ['an end at retirement', { start: 60, end: 'retirement' }],
    ['a start at retirement', { start: 'retirement', end: 60 }],
  ])('accepts %s', (_, overrides) => {
    expect(validateFlow(overrides)).toBeNull();
  });

  it.each<[string, Partial<ProjectionFlow>, string]>([
    ['a blank id', { id: '' }, 'id'],
    ['a blank name', { name: ' ' }, 'eventName'],
    ['a long name', { name: 'a'.repeat(81) }, 'eventName'],
    ['a negative amount', { amount: -1 }, 'amount'],
    ['a blank amount', { amount: NaN }, 'amount'],
    ['a start before the plan', { start: 34 }, 'eventAge'],
    ['a fractional start', { start: 40.5 }, 'eventAge'],
    ['an end after the plan', { end: 96 }, 'eventAge'],
    ['an end before the start', { start: 50, end: 49 }, 'eventEndBeforeStart'],
    ['an end at retirement for a later start', { start: 61, end: 'retirement' }, 'eventEndBeforeStart'],
    ['an end before a start at retirement', { start: 'retirement', end: 59 }, 'eventEndBeforeStart'],
  ])('rejects %s', (_, overrides, error) => {
    expect(validateFlow(overrides)).toBe(`${ERRORS}.${error}`);
  });

  it('reports duplicate ids and keeps errors in event order', () => {
    const flows = [makeFlow({ id: 'a' }), makeFlow({ id: 'b', name: '' }), makeFlow({ id: 'a' })];

    expect(getPlanErrors({ plan: makePlan({ flows }) }).flows).toEqual([
      { id: `${ERRORS}.duplicateEvent` },
      { name: `${ERRORS}.eventName` },
      { id: `${ERRORS}.duplicateEvent` },
    ]);
  });
});
