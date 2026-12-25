import { SUPPORTED_LOCALES } from '@bt/shared/i18n/locales';
import type { ProjectionFlow, ProjectionPlan } from '@bt/shared/types';
import { describe, expect, it } from '@jest/globals';

import { ZodSettingsPatchSchema, ZodSettingsSchema } from './user-settings.model';

describe('ZodSettingsSchema – locale field', () => {
  it('accepts English locale', () => {
    const result = ZodSettingsSchema.safeParse({ locale: SUPPORTED_LOCALES.ENGLISH });
    expect(result.success).toBe(true);
  });

  it('accepts Ukrainian locale', () => {
    const result = ZodSettingsSchema.safeParse({ locale: SUPPORTED_LOCALES.UKRAINIAN });
    expect(result.success).toBe(true);
  });

  it.each(Object.values(SUPPORTED_LOCALES))('accepts every supported locale (%s)', (locale) => {
    const result = ZodSettingsSchema.safeParse({ locale });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.locale).toBe(locale);
  });

  it('rejects an unsupported locale', () => {
    const result = ZodSettingsSchema.safeParse({ locale: 'xx' });
    expect(result.success).toBe(false);
  });

  it('defaults to English when locale is omitted', () => {
    const result = ZodSettingsSchema.safeParse({});
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.locale).toBe(SUPPORTED_LOCALES.ENGLISH);
  });
});

describe('ZodSettingsPatchSchema – locale field', () => {
  it('accepts English locale', () => {
    const result = ZodSettingsPatchSchema.safeParse({ locale: SUPPORTED_LOCALES.ENGLISH });
    expect(result.success).toBe(true);
  });

  it('accepts Ukrainian locale', () => {
    const result = ZodSettingsPatchSchema.safeParse({ locale: SUPPORTED_LOCALES.UKRAINIAN });
    expect(result.success).toBe(true);
  });

  it.each(Object.values(SUPPORTED_LOCALES))('accepts every supported locale (%s)', (locale) => {
    const result = ZodSettingsPatchSchema.safeParse({ locale });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.locale).toBe(locale);
  });

  it('rejects an unsupported locale', () => {
    const result = ZodSettingsPatchSchema.safeParse({ locale: 'xx' });
    expect(result.success).toBe(false);
  });

  it('omits locale when not provided (patch schema has no default)', () => {
    const result = ZodSettingsPatchSchema.safeParse({});
    expect(result.success).toBe(true);
    // Patch schema intentionally has no default – absent locale stays undefined
    // so the deep-merge preserves the stored value instead of clobbering it
    if (result.success) expect(result.data.locale).toBeUndefined();
  });
});

const FLOW: ProjectionFlow = { id: 'flow-1', name: 'Consulting', kind: 'income', amount: 1200.5, start: 40, end: 50 };

const PLAN: ProjectionPlan = {
  id: 'plan-1',
  name: 'Base case',
  currency: 'USD',
  startYear: 2026,
  age: 30,
  retireAge: 65,
  endAge: 90,
  cash: 10_000,
  investments: 50_000,
  property: 0,
  debt: 5_000,
  debtRate: 4.5,
  debtPayment: 200,
  income: 80_000,
  spending: 45_000,
  retirementSpending: 40_000,
  retirementIncome: 15_000,
  returnRate: 6,
  inflation: 2.5,
  volatility: 12,
  raiseRate: 3,
  reserve: 10_000,
  flows: [FLOW],
};

const MONEY_KEYS = [
  'cash',
  'investments',
  'property',
  'debt',
  'debtPayment',
  'income',
  'spending',
  'retirementSpending',
  'retirementIncome',
  'reserve',
] as const satisfies readonly (keyof ProjectionPlan)[];

const numberedPlans = ({ count }: { count: number }) =>
  Array.from({ length: count }, (_, index) => ({ ...PLAN, id: `plan-${index}` }));

const numberedFlows = ({ count }: { count: number }) =>
  Array.from({ length: count }, (_, index) => ({ ...FLOW, id: `flow-${index}` }));

describe.each([
  { schemaName: 'ZodSettingsSchema', schema: ZodSettingsSchema },
  { schemaName: 'ZodSettingsPatchSchema', schema: ZodSettingsPatchSchema },
])('$schemaName – projectionPlans field', ({ schema }) => {
  const parsePlans = ({ plans }: { plans: unknown }) => schema.safeParse({ projectionPlans: plans });
  const isPlanValid = ({ plan }: { plan: Record<string, unknown> }) =>
    parsePlans({ plans: [{ ...PLAN, ...plan }] }).success;
  const isFlowValid = ({ flow }: { flow: Record<string, unknown> }) =>
    isPlanValid({ plan: { flows: [{ ...FLOW, ...flow }] } });

  it('keeps a valid plan unchanged next to unrelated settings', () => {
    const settings = { locale: SUPPORTED_LOCALES.UKRAINIAN, payday: 15, projectionPlans: [PLAN] };
    expect(schema.parse(settings)).toStrictEqual(settings);
  });

  it('stays absent when omitted and keeps an explicit empty list', () => {
    expect(schema.parse({ payday: 15 })).not.toHaveProperty('projectionPlans');
    expect(schema.parse({ projectionPlans: [] }).projectionPlans).toStrictEqual([]);
    expect(parsePlans({ plans: null }).success).toBe(false);
  });

  it('keeps zero amounts, rates and ages', () => {
    const zeroPlan: ProjectionPlan = {
      ...PLAN,
      age: 0,
      retireAge: 0,
      endAge: 0,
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
      flows: [{ ...FLOW, amount: 0, start: 0, end: 0 }],
    };
    expect(schema.parse({ projectionPlans: [zeroPlan] }).projectionPlans).toStrictEqual([zeroPlan]);
  });

  it('trims names', () => {
    const plans = [{ ...PLAN, name: '  Base case ', flows: [{ ...FLOW, name: ' Consulting  ' }] }];
    expect(schema.parse({ projectionPlans: plans }).projectionPlans).toStrictEqual([PLAN]);
  });

  it.each([
    { id: 'x'.repeat(64) },
    { name: 'x'.repeat(80) },
    { startYear: 1900 },
    { startYear: 2200 },
    { age: 40, retireAge: 40, endAge: 50 },
    { retireAge: 120, endAge: 120 },
    { debtRate: 50 },
    { returnRate: -50 },
    { returnRate: 50 },
    { raiseRate: -50 },
    { raiseRate: 50 },
    { inflation: 50 },
    { volatility: 100 },
    { flows: [] },
  ])('accepts plan boundary %j', (plan) => {
    expect(isPlanValid({ plan })).toBe(true);
  });

  it.each([
    { id: '' },
    { id: '   ' },
    { id: 'x'.repeat(65) },
    { name: '   ' },
    { name: 'x'.repeat(81) },
    { currency: 'usd' },
    { currency: 'US' },
    { currency: 'USDT' },
    { currency: 'ÄBC' },
    { startYear: 1899 },
    { startYear: 2201 },
    { startYear: 2026.5 },
    { age: -1 },
    { age: 30.5 },
    { age: 66 },
    { retireAge: 64.5 },
    { retireAge: 91 },
    { endAge: 121 },
    { debtRate: -0.1 },
    { debtRate: 50.1 },
    { returnRate: -50.1 },
    { returnRate: 50.1 },
    { raiseRate: -50.1 },
    { raiseRate: 50.1 },
    { inflation: -0.1 },
    { inflation: 50.1 },
    { volatility: -0.1 },
    { volatility: 100.1 },
    { flows: undefined },
  ])('rejects plan with %j', (plan) => {
    expect(isPlanValid({ plan })).toBe(false);
  });

  it.each(MONEY_KEYS)('limits %s to 0..1e12', (key) => {
    expect(isPlanValid({ plan: { [key]: 1e12 } })).toBe(true);
    for (const value of [-0.01, 1e12 + 1, Number.NaN, Number.POSITIVE_INFINITY, '100', null, undefined]) {
      expect({ value, valid: isPlanValid({ plan: { [key]: value } }) }).toEqual({ value, valid: false });
    }
  });

  it.each([
    { kind: 'expense' },
    { amount: 1e12 },
    { start: 30, end: 90 },
    { start: 40, end: 40 },
    { start: 40, end: null },
    { start: 90, end: null },
    { start: 'retirement', end: null },
    { start: 'retirement', end: 'retirement' },
    { start: 'retirement', end: 65 },
    { start: 30, end: 'retirement' },
  ])('accepts flow with %j', (flow) => {
    expect(isFlowValid({ flow })).toBe(true);
  });

  it.each([
    { id: ' ' },
    { id: 'x'.repeat(65) },
    { name: ' ' },
    { name: 'x'.repeat(81) },
    { kind: 'transfer' },
    { amount: -1 },
    { amount: 1e12 + 1 },
    { start: 29 },
    { start: 91, end: null },
    { start: 40.5 },
    { start: null },
    { start: 'retired' },
    { end: 91 },
    { end: 50.5 },
    { end: undefined },
    { start: 50, end: 49 },
    { start: 'retirement', end: 64 },
    { start: 66, end: 'retirement' },
  ])('rejects flow with %j', (flow) => {
    expect(isFlowValid({ flow })).toBe(false);
  });

  it('caps plans at 10 and flows per plan at 40', () => {
    expect(parsePlans({ plans: numberedPlans({ count: 10 }) }).success).toBe(true);
    expect(parsePlans({ plans: numberedPlans({ count: 11 }) }).success).toBe(false);
    expect(isPlanValid({ plan: { flows: numberedFlows({ count: 40 }) } })).toBe(true);
    expect(isPlanValid({ plan: { flows: numberedFlows({ count: 41 }) } })).toBe(false);
  });

  it('rejects duplicate ids within a list but lets two plans reuse a flow id', () => {
    expect(parsePlans({ plans: [PLAN, PLAN] }).success).toBe(false);
    expect(isPlanValid({ plan: { flows: [FLOW, FLOW] } })).toBe(false);
    expect(parsePlans({ plans: [PLAN, { ...PLAN, id: 'plan-2' }] }).success).toBe(true);
  });
});
