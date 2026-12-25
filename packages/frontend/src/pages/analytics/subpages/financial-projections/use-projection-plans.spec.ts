import { api } from '@/api/_api';
import { type UserSettingsSchema, getUserSettings, patchUserSettings } from '@/api/user-settings';
import { useUserSettings } from '@/composable/data-queries/user-settings';
import { ApiErrorResponseError, NetworkError } from '@/js/errors';
import { captureException } from '@/lib/sentry';
import { API_ERROR_CODES, MAX_PROJECTION_PLANS, type ProjectionFlow, type ProjectionPlan } from '@bt/shared/types';
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { mount } from '@vue/test-utils';
import { isEqual } from 'lodash-es';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, reactive } from 'vue';

import { useProjectionPlans } from './use-projection-plans';

const { addErrorNotification } = vi.hoisted(() => ({ addErrorNotification: vi.fn() }));

vi.mock('@/api/_api', () => ({ api: { patch: vi.fn() } }));
vi.mock('@/api/user-settings', () => ({
  getUserSettings: vi.fn(),
  updateUserSettings: vi.fn(),
  patchUserSettings: vi.fn(),
}));
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/i18n', () => ({ i18n: { global: { t: (key: string) => key } } }));
vi.mock('@/components/notification-center', () => ({
  useNotificationCenter: () => ({ addErrorNotification }),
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

type SettingsPatch = Parameters<typeof patchUserSettings>[0];

/** Like the server: plans are written only when the patch names the stored ones as expected. */
const applyPatch = ({ patch }: { patch: SettingsPatch }): UserSettingsSchema => {
  const { expectedProjectionPlans, ...changes } = structuredClone(patch);
  if (changes.projectionPlans && !isEqual(expectedProjectionPlans, stored.projectionPlans ?? [])) {
    throw new ApiErrorResponseError('Projection plans changed', { code: API_ERROR_CODES.conflict });
  }
  stored = { ...stored, ...(changes as UserSettingsSchema) };
  return structuredClone(stored);
};

/** The next fetch still returns the current plans, and another device saves `plans` right after it. */
const saveElsewhereAfterNextFetch = ({ plans }: { plans: ProjectionPlan[] }) =>
  vi.mocked(getUserSettings).mockImplementationOnce(async () => {
    const fetched = structuredClone(stored);
    stored = { ...stored, projectionPlans: plans };
    return fetched;
  });

/** The server stores the next patch, but its response never arrives. */
const loseNextPatchResponse = ({ onStored }: { onStored?: () => void } = {}) =>
  vi.mocked(patchUserSettings).mockImplementationOnce(async (patch) => {
    applyPatch({ patch });
    onStored?.();
    throw new NetworkError('Response lost');
  });

const mountComposable = <T>({ use }: { use: () => T }): T => {
  let result!: T;
  mount(
    defineComponent({
      setup() {
        result = use();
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
  return result;
};

const mountPlans = async ({ plans }: { plans?: ProjectionPlan[] } = {}) => {
  stored = { locale: 'en', projectionPlans: plans };

  const result = mountComposable({ use: useProjectionPlans });
  await vi.waitFor(() => expect(result.isLoading.value).toBe(false));

  return result;
};

type Plans = Awaited<ReturnType<typeof mountPlans>>;

describe('useProjectionPlans', () => {
  const a = buildPlan({ id: 'a' });
  const b = buildPlan({ id: 'b' });
  const c = buildPlan({ id: 'c' });
  const renamedA = { ...a, name: 'Renamed' };

  /** Every kind of write, each starting from the stored plans `[a, b]`. */
  const WRITES = [
    { write: 'adding a plan', run: ({ save }: Plans) => save({ plan: c, original: null }), result: [a, b, c] },
    { write: 'editing a plan', run: ({ save }: Plans) => save({ plan: renamedA, original: a }), result: [renamedA, b] },
    { write: 'deleting a plan', run: ({ remove }: Plans) => remove({ original: a }), result: [b] },
  ];

  beforeEach(() => {
    addErrorNotification.mockClear();
    vi.mocked(captureException).mockClear();
    vi.mocked(getUserSettings)
      .mockReset()
      .mockImplementation(async () => structuredClone(stored));
    vi.mocked(patchUserSettings)
      .mockReset()
      .mockImplementation(async (patch) => applyPatch({ patch }));
  });

  it('saves the first plan when none are stored', async () => {
    const { plans, save } = await mountPlans();
    expect(plans.value).toEqual([]);

    expect(await save({ plan: a, original: null })).toBe('ok');
    expect(vi.mocked(patchUserSettings).mock.calls[0]![0]).toEqual({
      projectionPlans: [a],
      expectedProjectionPlans: [],
    });
    expect(plans.value).toEqual([a]);
  });

  it.each(WRITES)('sends the fetched plans along when $write', async ({ run, result }) => {
    const composable = await mountPlans({ plans: [a, b] });

    expect(await run(composable)).toBe('ok');

    expect(patchUserSettings).toHaveBeenCalledTimes(1);
    expect(vi.mocked(patchUserSettings).mock.calls[0]![0]).toEqual({
      projectionPlans: result,
      expectedProjectionPlans: [a, b],
    });
    expect(composable.plans.value).toEqual(result);
  });

  it('adds a plan next to one saved in another tab and patches only the plans', async () => {
    const { plans, save } = await mountPlans({ plans: [a] });
    stored = { ...stored, locale: 'uk', projectionPlans: [a, b] };

    expect(await save({ plan: c, original: null })).toBe('ok');

    expect(patchUserSettings).toHaveBeenCalledTimes(1);
    expect(vi.mocked(patchUserSettings).mock.calls[0]![0]).toEqual({
      projectionPlans: [a, b, c],
      expectedProjectionPlans: [a, b],
    });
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
  ])('refuses to save or delete a plan $change in another tab and shows the stored plans', async ({ latest }) => {
    const { plans, save, remove } = await mountPlans({ plans: [a, b] });
    stored = { ...stored, projectionPlans: latest };

    expect(await save({ plan: { ...a, name: 'Mine' }, original: a })).toBe('conflict');
    expect(plans.value).toEqual(latest);
    expect(await remove({ original: a })).toBe('conflict');

    expect(patchUserSettings).not.toHaveBeenCalled();
    expect(stored.projectionPlans).toEqual(latest);
  });

  it('does not restore a deleted plan and treats a second delete as already complete', async () => {
    const { plans, save, remove } = await mountPlans({ plans: [a, b] });
    stored = { ...stored, projectionPlans: [b] };

    expect(await save({ plan: renamedA, original: a })).toBe('conflict');
    expect(await remove({ original: a })).toBe('ok');
    expect(plans.value).toEqual([b]);
    expect(patchUserSettings).toHaveBeenCalledTimes(1);
    expect(vi.mocked(patchUserSettings).mock.lastCall![0]).toEqual({
      projectionPlans: [b],
      expectedProjectionPlans: [b],
    });
  });

  it.each(WRITES)('does not report success for $write based on a stale matching read', async ({ run, result }) => {
    const composable = await mountPlans({ plans: [a, b] });
    vi.mocked(getUserSettings).mockResolvedValueOnce({ locale: 'en', projectionPlans: result });

    expect(await run(composable)).toBe('conflict');
    expect(stored.projectionPlans).toEqual([a, b]);
    expect(composable.plans.value).toEqual([a, b]);
  });

  it.each(WRITES)('refuses $write when another device saves after the fetch, and shows its plans', async ({ run }) => {
    const composable = await mountPlans({ plans: [a, b] });
    const savedElsewhere = [{ ...a, name: 'Edited elsewhere' }, b];
    saveElsewhereAfterNextFetch({ plans: savedElsewhere });

    expect(await run(composable)).toBe('conflict');

    expect(patchUserSettings).toHaveBeenCalledTimes(1);
    expect(stored.projectionPlans).toEqual(savedElsewhere);
    expect(composable.plans.value).toEqual(savedElsewhere);
    expect(addErrorNotification).not.toHaveBeenCalled();
    expect(captureException).not.toHaveBeenCalled();
  });

  it('still reports a refused patch as a conflict when the plans cannot be fetched again', async () => {
    const { save } = await mountPlans({ plans: [a, b] });
    saveElsewhereAfterNextFetch({ plans: [b] }).mockRejectedValueOnce(new NetworkError('offline'));

    expect(await save({ plan: renamedA, original: a })).toBe('conflict');
    expect(stored.projectionPlans).toEqual([b]);
    expect(captureException).not.toHaveBeenCalled();
  });

  it.each(WRITES)('reports success for $write when only the response was lost', async ({ run, result }) => {
    const composable = await mountPlans({ plans: [a, b] });
    loseNextPatchResponse();

    expect(await run(composable)).toBe('ok');

    expect(patchUserSettings).toHaveBeenCalledTimes(2);
    expect(vi.mocked(patchUserSettings).mock.lastCall![0]).toEqual({
      projectionPlans: result,
      expectedProjectionPlans: result,
    });
    expect(stored.projectionPlans).toEqual(result);
    expect(composable.plans.value).toEqual(result);
    expect(addErrorNotification).not.toHaveBeenCalled();
    expect(captureException).not.toHaveBeenCalled();
  });

  it('confirms a lost response by the submitted plan, whatever happened to the other plans', async () => {
    const { plans, save } = await mountPlans({ plans: [a, b] });
    loseNextPatchResponse({ onStored: () => (stored = { ...stored, projectionPlans: [renamedA, c] }) });

    expect(await save({ plan: renamedA, original: a })).toBe('ok');
    expect(plans.value).toEqual([renamedA, c]);
  });

  it.each([
    { kind: 'a new plan', plan: c, original: null },
    { kind: 'an edited plan', plan: renamedA, original: a },
  ])('reports a conflict when $kind is edited elsewhere after its response was lost', async ({ plan, original }) => {
    const { plans, save } = await mountPlans({ plans: [a, b] });
    const newer = { ...plan, name: 'Newer edit' };
    loseNextPatchResponse({
      onStored: () => {
        stored = {
          ...stored,
          projectionPlans: stored.projectionPlans!.map((item) => (item.id === plan.id ? newer : item)),
        };
      },
    });

    expect(await save({ plan, original })).toBe('conflict');

    expect(patchUserSettings).toHaveBeenCalledTimes(1);
    expect(plans.value).toContainEqual(newer);
    expect(stored.projectionPlans).toContainEqual(newer);
  });

  it('does not claim success when a lost response cannot be confirmed', async () => {
    const { plans, isError, save } = await mountPlans({ plans: [a] });
    loseNextPatchResponse({
      onStored: () => vi.mocked(getUserSettings).mockRejectedValueOnce(new NetworkError('offline')),
    });

    expect(await save({ plan: renamedA, original: a })).toBe('error');

    expect(plans.value).toEqual([a]);
    expect(isError.value).toBe(false);
    expect(captureException).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ error: expect.objectContaining({ message: 'Response lost' }) }),
    );
  });

  it.each(WRITES)(
    'confirms $write on retry after losing both the reply and the confirming read',
    async ({ run, result }) => {
      const composable = await mountPlans({ plans: [a, b] });
      loseNextPatchResponse({
        onStored: () => vi.mocked(getUserSettings).mockRejectedValueOnce(new NetworkError('offline')),
      });

      expect(await run(composable)).toBe('error');
      expect(await run(composable)).toBe('ok');
      expect(patchUserSettings).toHaveBeenCalledTimes(2);
      expect(vi.mocked(patchUserSettings).mock.lastCall![0]).toEqual({
        projectionPlans: result,
        expectedProjectionPlans: result,
      });
      expect(composable.plans.value).toEqual(result);
    },
  );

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

  it('returns an error when the patch fails, leaves the message to the caller, and accepts a retry', async () => {
    const { plans, save } = await mountPlans({ plans: [a] });
    const error = new Error('rejected');
    vi.mocked(patchUserSettings).mockRejectedValueOnce(error);

    expect(await save({ plan: b, original: null })).toBe('error');
    expect(stored.projectionPlans).toEqual([a]);
    expect(addErrorNotification).not.toHaveBeenCalled();
    expect(captureException).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ error }));

    expect(await save({ plan: b, original: null })).toBe('ok');
    expect(plans.value).toEqual([a, b]);
  });

  it('reports a failed first load', async () => {
    vi.mocked(getUserSettings).mockRejectedValueOnce(new Error('offline'));
    const { plans, isError } = await mountPlans({ plans: [a] });

    expect(isError.value).toBe(true);
    expect(plans.value).toEqual([]);
  });

  it('keeps the generic error and refetch for a failed patch of another setting', async () => {
    stored = { locale: 'en' };
    const { isLoading, patchAsync } = mountComposable({ use: () => useUserSettings() });
    await vi.waitFor(() => expect(isLoading.value).toBe(false));
    vi.mocked(getUserSettings).mockClear();
    vi.mocked(patchUserSettings).mockRejectedValueOnce(new Error('rejected'));

    await expect(patchAsync({ locale: 'uk' })).rejects.toThrow('rejected');

    expect(addErrorNotification).toHaveBeenCalledExactlyOnceWith('common.errors.settingsSaveFailed');
    await vi.waitFor(() => expect(getUserSettings).toHaveBeenCalledTimes(1));
  });

  it('silences the API client error only for a patch that carries plans', async () => {
    const actual = await vi.importActual<typeof import('@/api/user-settings')>('@/api/user-settings');
    const plansPatch = { projectionPlans: [], expectedProjectionPlans: [a] };

    await actual.patchUserSettings(plansPatch);
    await actual.patchUserSettings({ locale: 'uk' });

    expect(vi.mocked(api.patch).mock.calls).toEqual([
      ['/user/settings', plansPatch, { silent: true }],
      ['/user/settings', { locale: 'uk' }, { silent: false }],
    ]);
  });
});
