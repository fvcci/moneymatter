import { type UserSettingsSchema, getUserSettings, patchUserSettings } from '@/api/user-settings';
import { MAX_PROJECTION_PLANS, type ProjectionFlow, type ProjectionPlan } from '@bt/shared/types';
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, reactive } from 'vue';

import { useProjectionPlans } from './use-projection-plans';

vi.mock('@/api/user-settings', () => ({
  getUserSettings: vi.fn(),
  updateUserSettings: vi.fn(),
  patchUserSettings: vi.fn(),
}));
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/components/notification-center', () => ({
  useNotificationCenter: () => ({ addErrorNotification: vi.fn() }),
}));
vi.mock('@/lib/sentry', () => ({ captureException: vi.fn() }));

const buildPlan = ({ id, flows = [] }: { id: string; flows?: ProjectionFlow[] }): ProjectionPlan => ({
  id,
  name: `Plan ${id}`,
  currency: 'USD',
  startYear: 2030,
  age: 40,
  retireAge: 65,
  endAge: 90,
  cash: 1000,
  investments: 5000,
  property: 0,
  debt: 0,
  debtRate: 0,
  debtPayment: 0,
  income: 60000,
  spending: 40000,
  retirementSpending: 30000,
  retirementIncome: 10000,
  returnRate: 5,
  inflation: 2,
  volatility: 10,
  raiseRate: 1,
  reserve: 0,
  flows,
});

const FLOW: ProjectionFlow = { id: 'flow', name: 'Consulting', kind: 'income', amount: 500, start: 41, end: null };

const buildPlans = ({ count }: { count: number }) =>
  Array.from({ length: count }, (_, index) => buildPlan({ id: `plan-${index}` }));

/** What the server holds. Assigning to it stands for a change made in another tab. */
let stored: UserSettingsSchema;

const mountPlans = async ({ plans }: { plans?: ProjectionPlan[] } = {}) => {
  stored = { locale: 'en', projectionPlans: plans };

  let result!: ReturnType<typeof useProjectionPlans>;
  mount(
    defineComponent({
      setup() {
        result = useProjectionPlans();
        return () => null;
      },
    }),
    {
      global: {
        plugins: [
          [VueQueryPlugin, { queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }) }],
        ],
      },
    },
  );
  await vi.waitFor(() => expect(result.isLoading.value).toBe(false));

  return result;
};

describe('useProjectionPlans', () => {
  const a = buildPlan({ id: 'a' });
  const b = buildPlan({ id: 'b' });

  beforeEach(() => {
    vi.mocked(getUserSettings)
      .mockReset()
      .mockImplementation(async () => structuredClone(stored));
    vi.mocked(patchUserSettings)
      .mockReset()
      .mockImplementation(async (patch) => {
        stored = { ...stored, ...(structuredClone(patch) as UserSettingsSchema) };
        return structuredClone(stored);
      });
  });

  it('saves the first plan when none are stored', async () => {
    const { plans, save } = await mountPlans();
    expect(plans.value).toEqual([]);

    expect(await save({ plan: a, original: null })).toBe('ok');
    expect(plans.value).toEqual([a]);
  });

  it('adds a plan next to one saved in another tab and patches only the plans', async () => {
    const { plans, save } = await mountPlans({ plans: [a] });
    stored = { ...stored, locale: 'uk', projectionPlans: [a, b] };
    const c = buildPlan({ id: 'c' });

    expect(await save({ plan: c, original: null })).toBe('ok');

    expect(patchUserSettings).toHaveBeenCalledTimes(1);
    expect(vi.mocked(patchUserSettings).mock.calls[0]![0]).toEqual({ projectionPlans: [a, b, c] });
    expect(stored.locale).toBe('uk');
    expect(plans.value).toEqual([a, b, c]);
  });

  it('updates a plan in place and keeps an edit of a different plan made in another tab', async () => {
    const { save } = await mountPlans({ plans: [a, b] });
    const editedElsewhere = { ...b, name: 'Edited elsewhere' };
    stored = { ...stored, projectionPlans: [a, editedElsewhere] };
    const renamed = { ...a, name: 'Renamed' };

    expect(await save({ plan: renamed, original: a })).toBe('ok');
    expect(stored.projectionPlans).toEqual([renamed, editedElsewhere]);
  });

  it.each([
    { change: 'renamed', latest: [{ ...a, name: 'Edited elsewhere' }, b] },
    { change: 'given a flow', latest: [buildPlan({ id: 'a', flows: [FLOW] }), b] },
    { change: 'deleted', latest: [b] },
  ])('refuses to save or delete a plan $change in another tab and shows the stored plans', async ({ latest }) => {
    const { plans, save, remove } = await mountPlans({ plans: [a, b] });
    stored = { ...stored, projectionPlans: latest };

    expect(await save({ plan: { ...a, name: 'Mine' }, original: a })).toBe('conflict');
    expect(plans.value).toEqual(latest);
    expect(await remove({ original: a })).toBe('conflict');

    expect(patchUserSettings).not.toHaveBeenCalled();
    expect(stored.projectionPlans).toEqual(latest);
  });

  it('refuses a new plan whose id is already stored', async () => {
    const { save } = await mountPlans({ plans: [a] });

    expect(await save({ plan: { ...a, name: 'Copy' }, original: null })).toBe('conflict');
    expect(patchUserSettings).not.toHaveBeenCalled();
  });

  it('counts plans from other tabs towards the limit, and still allows edits at the limit', async () => {
    const full = buildPlans({ count: MAX_PROJECTION_PLANS });
    const { save } = await mountPlans({ plans: full.slice(0, -1) });
    stored = { ...stored, projectionPlans: full };

    expect(await save({ plan: a, original: null })).toBe('limit');
    expect(patchUserSettings).not.toHaveBeenCalled();

    expect(await save({ plan: { ...full[0]!, name: 'Renamed' }, original: full[0]! })).toBe('ok');
    expect(stored.projectionPlans).toHaveLength(MAX_PROJECTION_PLANS);
  });

  it('removes only the given plan', async () => {
    const { plans, remove } = await mountPlans({ plans: [a] });
    stored = { ...stored, projectionPlans: [a, b] };

    expect(await remove({ original: a })).toBe('ok');
    expect(plans.value).toEqual([b]);
  });

  it('saves the draft as it was when save was called, leaving earlier plans untouched', async () => {
    const { plans, save } = await mountPlans({ plans: [a] });
    const plansBefore = plans.value;
    const draft = reactive({ ...a, name: 'Submitted' });

    const saving = save({ plan: draft, original: plansBefore[0]! });
    draft.name = 'Still typing';

    expect(await saving).toBe('ok');
    expect(plans.value[0]!.name).toBe('Submitted');
    expect(plansBefore).toEqual([a]);
  });

  it('runs overlapping saves one after another so both plans are kept', async () => {
    const { plans, isSaving, save } = await mountPlans();

    const saving = Promise.all([save({ plan: a, original: null }), save({ plan: b, original: null })]);
    await vi.waitFor(() => expect(isSaving.value).toBe(true));

    expect(await saving).toEqual(['ok', 'ok']);
    expect(plans.value).toEqual([a, b]);
    await vi.waitFor(() => expect(isSaving.value).toBe(false));
  });

  it('writes nothing when the latest settings cannot be fetched, and keeps the loaded plans', async () => {
    const { plans, isError, save } = await mountPlans({ plans: [a] });
    vi.mocked(getUserSettings).mockRejectedValueOnce(new Error('offline'));

    expect(await save({ plan: b, original: null })).toBe('error');

    expect(patchUserSettings).not.toHaveBeenCalled();
    expect(plans.value).toEqual([a]);
    expect(isError.value).toBe(false);
  });

  it('returns an error when the patch fails, and accepts a retry', async () => {
    const { plans, save } = await mountPlans({ plans: [a] });
    vi.mocked(patchUserSettings).mockRejectedValueOnce(new Error('rejected'));

    expect(await save({ plan: b, original: null })).toBe('error');
    expect(stored.projectionPlans).toEqual([a]);

    expect(await save({ plan: b, original: null })).toBe('ok');
    expect(plans.value).toEqual([a, b]);
  });

  it('reports a failed first load', async () => {
    vi.mocked(getUserSettings).mockRejectedValueOnce(new Error('offline'));
    const { plans, isError } = await mountPlans({ plans: [a] });

    expect(isError.value).toBe(true);
    expect(plans.value).toEqual([]);
  });
});
