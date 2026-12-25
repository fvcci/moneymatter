import { type UserSettingsSchema, getUserSettings, patchUserSettings } from '@/api/user-settings';
import { VUE_QUERY_CACHE_KEYS } from '@/common/const';
import { NotificationType } from '@/components/notification-center';
import { ApiErrorResponseError, NetworkError } from '@/js/errors';
import { areAmountsHidden } from '@/js/helpers/formatters';
import { ANALYTICS_HEADER_ACTIONS_ID } from '@/pages/analytics/utils';
import { ROUTES_NAMES } from '@/routes/constants';
import { API_ERROR_CODES, type ProjectionPlan } from '@bt/shared/types';
import { createTestingPinia } from '@pinia/testing';
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import * as dataMocks from '@tests/mocks';
import { DOMWrapper, type VueWrapper, enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { isEqual } from 'lodash-es';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, nextTick } from 'vue';
import { createI18n } from 'vue-i18n';
import { RouterView, createMemoryHistory, createRouter } from 'vue-router';

import FinancialProjections from './index.vue';

const { addNotification, addErrorNotification, removeNotification } = vi.hoisted(() => ({
  addNotification: vi.fn(),
  addErrorNotification: vi.fn(),
  removeNotification: vi.fn(),
}));

// No `importOriginal`: the real module imports the stores, which read this mock before it is ready.
vi.mock('@/api/user-settings', () => ({
  getUserSettings: vi.fn(),
  updateUserSettings: vi.fn(),
  patchUserSettings: vi.fn(),
}));
vi.mock('@/api/stats', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/stats')>()),
  getNetWorthHistory: vi.fn().mockResolvedValue({ points: [] }),
}));
vi.mock('@/components/notification-center', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/notification-center')>()),
  useNotificationCenter: () => ({ addNotification, addErrorNotification, removeNotification }),
}));

// jsdom ships neither; tooltips read hover capability and reka-ui primitives observe sizes.
vi.stubGlobal('matchMedia', (query: string) => ({
  matches: false,
  media: query,
  addEventListener: () => {},
  removeEventListener: () => {},
}));
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

enableAutoUnmount(afterEach);

/** One working year, then retirement. Without returns or inflation, extra income adds the same amount to net worth. */
const PLAN: ProjectionPlan = {
  id: 'plan',
  name: 'Early retirement',
  currency: dataMocks.USER_BASE_CURRENCY_CODE,
  startYear: 2030,
  age: 40,
  retireAge: 41,
  endAge: 42,
  // Cash covers every year, so no market outcome can fail the stress test.
  cash: 1_000_000,
  investments: 0,
  property: 0,
  debt: 0,
  debtRate: 0,
  debtPayment: 0,
  income: 60_000,
  spending: 40_000,
  retirementSpending: 30_000,
  retirementIncome: 10_000,
  returnRate: 0,
  inflation: 0,
  volatility: 10,
  raiseRate: 0,
  reserve: 0,
  flows: [],
};

const NAME = 'analytics.projections.name.label';
const INCOME = 'analytics.projections.inputs.fields.income.label';
const SAVE = 'common.actions.save';
const RUN_STRESS_TEST = 'analytics.projections.stressTest.run';

// Only interpolated messages need real text; the rest render as their keys.
const i18n = createI18n({
  legacy: false,
  locale: 'en',
  missingWarn: false,
  fallbackWarn: false,
  messages: {
    en: {
      analytics: {
        projections: {
          compare: { original: 'Original' },
          forecast: {
            delta: { versus: '{amount} vs {name}' },
            yearTitle: 'Age {age}, {year}',
            chart: { valueText: '{age} {year} {metric} {amount}' },
          },
          stressTest: { result: '{successes} of {trials} trials, {rate}' },
        },
      },
    },
  },
});

/** What the server holds. Assigning to it stands for a change made in another tab. */
let stored: UserSettingsSchema;

/** Like the server: plans are written only when the patch names the stored ones as expected. */
const applyPatch = ({ patch }: { patch: Parameters<typeof patchUserSettings>[0] }): UserSettingsSchema => {
  const { expectedProjectionPlans, ...changes } = structuredClone(patch);
  if (changes.projectionPlans && !isEqual(expectedProjectionPlans, stored.projectionPlans ?? [])) {
    throw new ApiErrorResponseError('Projection plans changed', { code: API_ERROR_CODES.conflict });
  }
  stored = { ...stored, ...(changes as UserSettingsSchema) };
  return structuredClone(stored);
};

const field = ({ wrapper, label }: { wrapper: VueWrapper; label: string }) =>
  wrapper
    .findAll('label')
    .find((candidate) => candidate.text().startsWith(label))!
    .get<HTMLInputElement>('input');

const button = ({ wrapper, text }: { wrapper: VueWrapper; text: string }) =>
  wrapper.findAll<HTMLButtonElement>('button').find((candidate) => candidate.text() === text)!;

const isDisabled = ({ wrapper, text }: { wrapper: VueWrapper; text: string }) =>
  button({ wrapper, text }).element.disabled;

/** The selected year beside the chart. Amounts are parsed, so currency formatting stays out of the assertions. */
const yearDetails = ({ wrapper }: { wrapper: VueWrapper }) => {
  const forecast = wrapper.get('section[aria-label="analytics.projections.forecast.title"]');
  const amountAfter = ({ tag, label }: { tag: string; label: string }) => {
    const { element } = forecast.findAll(tag).find((candidate) => candidate.text() === label)!;
    return Number(new DOMWrapper(element.nextElementSibling).text().replace(/[^\d-]/g, ''));
  };

  return {
    title: forecast.get('h3').text(),
    netWorth: amountAfter({ tag: 'p', label: 'analytics.projections.forecast.metric.netWorth' }),
    cashFlow: amountAfter({ tag: 'dt', label: 'analytics.projections.forecast.metric.cashFlow' }),
  };
};

/** What `PLAN` amounts to each year: 20,000 saved while working, then 20,000 withdrawn a year. */
const WORKING_YEAR = { title: 'Age 40, 2030', netWorth: 1_020_000, cashFlow: 20_000 };
const RETIREMENT_YEAR = { title: 'Age 41, 2031', netWorth: 1_000_000, cashFlow: -20_000 };
const LAST_YEAR = { title: 'Age 42, 2032', netWorth: 980_000, cashFlow: -20_000 };

const mountPage = async ({ retries = 0 } = {}) => {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', name: ROUTES_NAMES.analyticsFinancialProjections, component: FinancialProjections }],
  });
  await router.push('/');

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: retries, retryDelay: 0 } } });
  queryClient.setQueryData(VUE_QUERY_CACHE_KEYS.allAccounts, []);

  // RouterView gives the page its leave guard; the header element is its teleport target.
  const wrapper = mount(
    defineComponent({ render: () => h('div', [h('div', { id: ANALYTICS_HEADER_ACTIONS_ID }), h(RouterView)]) }),
    {
      attachTo: document.body,
      global: {
        plugins: [
          createTestingPinia({
            createSpy: vi.fn,
            initialState: {
              user: { user: dataMocks.USER },
              currencies: {
                currencies: dataMocks.USER_CURRENCIES,
                systemCurrencies: dataMocks.SYSTEM_CURRENCIES,
                baseCurrency: dataMocks.USER_BASE_CURRENCY,
              },
            },
          }),
          [VueQueryPlugin, { queryClient }],
          router,
          i18n,
        ],
      },
    },
  );
  await vi.waitFor(() => expect(field({ wrapper, label: NAME }).element.value).toBe(PLAN.name));

  return { wrapper, router };
};

const saveCopy = async ({ wrapper }: { wrapper: VueWrapper }) => {
  await wrapper.get('button[aria-label="analytics.projections.actions.more"]').trigger('click');
  await flushPromises();
  // The menu is portaled to the body, outside the wrapper.
  const copyItem = new DOMWrapper(document.body)
    .findAll('[role="menuitem"]')
    .find((item) => item.text() === 'analytics.projections.actions.saveAsNew')!;
  await copyItem.trigger('click');
};

describe('financial projections page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stored = { locale: 'en', projectionPlans: [PLAN] };
    vi.mocked(getUserSettings).mockImplementation(async () => structuredClone(stored));
    vi.mocked(patchUserSettings).mockImplementation(async (patch) => applyPatch({ patch }));
  });

  it('compares an edited plan with the saved original and leaves the saved data alone', async () => {
    const { wrapper } = await mountPage();
    expect(wrapper.text()).not.toContain('vs Original');
    expect(isDisabled({ wrapper, text: SAVE })).toBe(true);

    await field({ wrapper, label: INCOME }).setValue('70000');

    expect(wrapper.text()).toMatch(/\+\D*10\D000\D*\s+vs Original/);
    expect(isDisabled({ wrapper, text: SAVE })).toBe(false);

    // Typing the saved value back matches the original again, so the edit never reached it.
    await field({ wrapper, label: INCOME }).setValue('60000');

    expect(wrapper.text()).not.toContain('vs Original');
    expect(isDisabled({ wrapper, text: SAVE })).toBe(true);
    expect(patchUserSettings).not.toHaveBeenCalled();
    expect(stored.projectionPlans).toEqual([PLAN]);
  });

  it('steps the year details across retirement with the buttons and stops at the first and last year', async () => {
    const { wrapper } = await mountPage();
    const previous = wrapper.get<HTMLButtonElement>('button[aria-label="analytics.projections.forecast.previousYear"]');
    const next = wrapper.get<HTMLButtonElement>('button[aria-label="analytics.projections.forecast.nextYear"]');
    expect(yearDetails({ wrapper })).toEqual(RETIREMENT_YEAR);

    await previous.trigger('click');
    expect(yearDetails({ wrapper })).toEqual(WORKING_YEAR);
    expect(previous.element.disabled).toBe(true);

    await next.trigger('click');
    expect(yearDetails({ wrapper })).toEqual(RETIREMENT_YEAR);
    expect(previous.element.disabled).toBe(false);
    expect(next.element.disabled).toBe(false);

    await next.trigger('click');
    expect(yearDetails({ wrapper })).toEqual(LAST_YEAR);
    expect(next.element.disabled).toBe(true);
  });

  it('clears the previous year announcement when the user hides amounts', async () => {
    const { wrapper } = await mountPage();
    const live = wrapper.get('section[aria-label="analytics.projections.forecast.title"] [aria-live="polite"]');
    await wrapper.get('button[aria-label="analytics.projections.forecast.previousYear"]').trigger('click');
    expect(live.text()).toMatch(/1\D020\D000/);

    try {
      areAmountsHidden.value = true;
      await nextTick();
      expect(live.text()).toBe('');
      expect(wrapper.get('[role="slider"]').attributes('aria-valuetext')).not.toMatch(/1\D020\D000/);
    } finally {
      areAmountsHidden.value = false;
    }
  });

  it('moves the year details with the chart keys and stays inside the plan', async () => {
    const { wrapper } = await mountPage();
    const chart = wrapper.get('[role="slider"]');

    // Each key continues from the year the previous one selected.
    for (const [key, expected, year] of [
      ['ArrowLeft', WORKING_YEAR, '2030'],
      ['ArrowLeft', WORKING_YEAR, '2030'],
      ['ArrowRight', RETIREMENT_YEAR, '2031'],
      ['End', LAST_YEAR, '2032'],
      ['ArrowRight', LAST_YEAR, '2032'],
      ['Home', WORKING_YEAR, '2030'],
    ] as const) {
      await chart.trigger('keydown', { key });
      expect(yearDetails({ wrapper }), key).toEqual(expected);
      expect(chart.attributes('aria-valuenow'), key).toBe(year);
    }
  });

  it('moves the forecast to a new start year without replacing balances or comparing different years', async () => {
    const { wrapper } = await mountPage();
    const timeline = wrapper
      .findAll('button')
      .find((item) => item.text().includes('analytics.projections.inputs.sections.timeline.title'))!;
    await timeline.trigger('click');
    const year = field({ wrapper, label: 'analytics.projections.inputs.fields.startYear.label' });

    await year.setValue('');
    expect(isDisabled({ wrapper, text: SAVE })).toBe(true);
    expect(wrapper.text()).not.toContain('NaN');

    await year.setValue('2031');
    expect(yearDetails({ wrapper })).toEqual({ ...RETIREMENT_YEAR, title: 'Age 41, 2032' });
    expect(wrapper.text()).not.toContain('vs Original');

    await button({ wrapper, text: SAVE }).trigger('click');
    await vi.waitFor(() => expect(stored.projectionPlans).toEqual([{ ...PLAN, startYear: 2031 }]));
  });

  it('disables saving while an amount or the name is blank', async () => {
    const { wrapper } = await mountPage();

    await field({ wrapper, label: INCOME }).setValue('');
    expect(wrapper.text()).toContain('analytics.projections.notices.invalid');
    expect(isDisabled({ wrapper, text: SAVE })).toBe(true);
    expect(isDisabled({ wrapper, text: RUN_STRESS_TEST })).toBe(true);

    await field({ wrapper, label: INCOME }).setValue('70000');
    expect(wrapper.text()).not.toContain('analytics.projections.notices.invalid');
    expect(isDisabled({ wrapper, text: SAVE })).toBe(false);

    await field({ wrapper, label: NAME }).setValue('   ');
    expect(wrapper.text()).toContain('analytics.projections.inputs.errors.planName');
    expect(isDisabled({ wrapper, text: SAVE })).toBe(true);
  });

  it('keeps a stress test result through a rename and drops it when a number changes', async () => {
    const { wrapper } = await mountPage();

    await button({ wrapper, text: RUN_STRESS_TEST }).trigger('click');
    expect(wrapper.text()).toMatch(/(\d+) of \1 trials, 100%/);
    expect(isDisabled({ wrapper, text: RUN_STRESS_TEST })).toBe(true);

    await field({ wrapper, label: NAME }).setValue('Renamed');
    expect(wrapper.text()).toContain('trials, 100%');

    await field({ wrapper, label: INCOME }).setValue('70000');
    expect(wrapper.text()).not.toContain('trials, 100%');
    expect(isDisabled({ wrapper, text: RUN_STRESS_TEST })).toBe(false);
  });

  it('saves edits over the plan and makes the saved version the new original', async () => {
    const { wrapper } = await mountPage();
    await field({ wrapper, label: NAME }).setValue('  Renamed  ');
    await field({ wrapper, label: INCOME }).setValue('70000');

    await button({ wrapper, text: SAVE }).trigger('click');
    await vi.waitFor(() =>
      expect(addNotification).toHaveBeenCalledExactlyOnceWith({
        id: 'projection-plan',
        type: NotificationType.success,
        text: 'analytics.projections.saved',
      }),
    );
    await flushPromises();

    expect(stored.projectionPlans).toEqual([{ ...PLAN, name: 'Renamed', income: 70_000 }]);
    expect(field({ wrapper, label: NAME }).element.value).toBe('Renamed');
    expect(wrapper.text()).not.toContain('vs Original');
    expect(isDisabled({ wrapper, text: SAVE })).toBe(true);
  });

  it.each(['normal', 'offline', 'offline then conflict'])(
    'saves a single copy and keeps the original: %s',
    async (scenario) => {
      const { wrapper, router } = await mountPage();
      await field({ wrapper, label: INCOME }).setValue('70000');

      if (scenario !== 'normal') {
        vi.mocked(patchUserSettings).mockImplementationOnce(async (patch) => {
          applyPatch({ patch });
          vi.mocked(getUserSettings).mockRejectedValueOnce(new NetworkError('offline'));
          throw new NetworkError('Response lost');
        });
        await saveCopy({ wrapper });
        await vi.waitFor(() =>
          expect(addNotification).toHaveBeenCalledWith(expect.objectContaining({ type: NotificationType.error })),
        );
        await flushPromises();
        expect(stored.projectionPlans).toHaveLength(2);
      }
      if (scenario === 'offline then conflict') {
        vi.mocked(patchUserSettings).mockRejectedValueOnce(
          new ApiErrorResponseError('Plans changed', { code: API_ERROR_CODES.conflict }),
        );
        await saveCopy({ wrapper });
        await vi.waitFor(() =>
          expect(addNotification).toHaveBeenCalledWith(
            expect.objectContaining({ text: 'analytics.projections.errors.conflict' }),
          ),
        );
        await flushPromises();
      }
      await saveCopy({ wrapper });
      await vi.waitFor(() =>
        expect(addNotification).toHaveBeenCalledWith(expect.objectContaining({ type: NotificationType.success })),
      );
      await flushPromises();

      const [original, copy] = stored.projectionPlans!;
      expect(stored.projectionPlans).toHaveLength(2);
      expect(original).toEqual(PLAN);
      expect(copy).toEqual({ ...PLAN, id: expect.any(String), name: 'Early retirement (2)', income: 70_000 });
      expect(copy!.id).not.toBe(PLAN.id);
      expect(field({ wrapper, label: NAME }).element.value).toBe('Early retirement (2)');
      expect(router.currentRoute.value.query.plan).toBe(copy!.id);
    },
  );

  it('chooses the next free copy name after another device takes the first one', async () => {
    const { wrapper } = await mountPage();
    vi.mocked(getUserSettings).mockImplementationOnce(async () => {
      const fetched = structuredClone(stored);
      stored = { ...stored, projectionPlans: [PLAN, { ...PLAN, id: 'other', name: 'Early retirement (2)' }] };
      return fetched;
    });
    await saveCopy({ wrapper });
    await vi.waitFor(() =>
      expect(addNotification).toHaveBeenCalledWith(
        expect.objectContaining({ text: 'analytics.projections.errors.conflict' }),
      ),
    );
    await flushPromises();
    await saveCopy({ wrapper });
    await vi.waitFor(() =>
      expect(stored.projectionPlans?.map(({ name }) => name)).toEqual([
        'Early retirement',
        'Early retirement (2)',
        'Early retirement (3)',
      ]),
    );
  });

  it('refuses to overwrite a plan changed in another tab and keeps the unsaved edits', async () => {
    const { wrapper } = await mountPage();
    const changedElsewhere = { ...PLAN, spending: 50_000 };
    stored = { ...stored, projectionPlans: [changedElsewhere] };

    await field({ wrapper, label: NAME }).setValue('My edit');
    await button({ wrapper, text: SAVE }).trigger('click');
    await vi.waitFor(() =>
      expect(addNotification).toHaveBeenCalledExactlyOnceWith({
        id: 'projection-plan',
        type: NotificationType.error,
        text: 'analytics.projections.errors.conflict',
      }),
    );
    await flushPromises();

    expect(patchUserSettings).not.toHaveBeenCalled();
    expect(stored.projectionPlans).toEqual([changedElsewhere]);
    expect(wrapper.text()).toContain('analytics.projections.notices.outdated');
    expect(field({ wrapper, label: NAME }).element.value).toBe('My edit');

    expect(addErrorNotification).not.toHaveBeenCalled();
    await button({ wrapper, text: 'analytics.projections.actions.revert' }).trigger('click');
    expect(removeNotification).toHaveBeenCalledWith('projection-plan');
    expect(removeNotification).not.toHaveBeenCalledWith('api-fetching-error');
  });

  it('clears the network warning after the settings read succeeds on retry', async () => {
    const { wrapper } = await mountPage({ retries: 1 });
    await field({ wrapper, label: NAME }).setValue('My edit');
    vi.mocked(getUserSettings).mockRejectedValueOnce(new NetworkError('offline'));
    await button({ wrapper, text: SAVE }).trigger('click');
    await vi.waitFor(() => expect(stored.projectionPlans?.[0]?.name).toBe('My edit'));
    expect(removeNotification).toHaveBeenCalledWith('api-fetching-error');
  });

  it('clears a settings network warning when the discard prompt opens', async () => {
    const { wrapper } = await mountPage();
    await field({ wrapper, label: NAME }).setValue('My edit');
    vi.mocked(getUserSettings).mockRejectedValueOnce(new NetworkError('offline'));
    await button({ wrapper, text: SAVE }).trigger('click');
    await vi.waitFor(() =>
      expect(addNotification).toHaveBeenCalledWith(
        expect.objectContaining({ text: 'common.errors.settingsSaveFailed' }),
      ),
    );
    await button({ wrapper, text: 'analytics.projections.actions.revert' }).trigger('click');
    expect(removeNotification).toHaveBeenCalledWith('api-fetching-error');
  });

  it('shows only the conflict notice when another device saves right before the patch, and keeps the edits', async () => {
    const { wrapper } = await mountPage();
    const changedElsewhere = { ...PLAN, spending: 50_000 };
    await field({ wrapper, label: NAME }).setValue('My edit');
    vi.mocked(getUserSettings).mockImplementationOnce(async () => {
      const fetched = structuredClone(stored);
      stored = { ...stored, projectionPlans: [changedElsewhere] };
      return fetched;
    });

    await button({ wrapper, text: SAVE }).trigger('click');
    await vi.waitFor(() =>
      expect(addNotification).toHaveBeenCalledWith(expect.objectContaining({ type: NotificationType.error })),
    );
    await flushPromises();

    expect(addNotification).toHaveBeenCalledExactlyOnceWith({
      id: 'projection-plan',
      type: NotificationType.error,
      text: 'analytics.projections.errors.conflict',
    });
    expect(patchUserSettings).toHaveBeenCalledTimes(1);
    expect(stored.projectionPlans).toEqual([changedElsewhere]);
    expect(wrapper.text()).toContain('analytics.projections.notices.outdated');
    expect(field({ wrapper, label: NAME }).element.value).toBe('My edit');
  });

  it('reports a save whose response was lost as saved, without an error', async () => {
    const { wrapper } = await mountPage();
    await field({ wrapper, label: INCOME }).setValue('70000');
    vi.mocked(patchUserSettings).mockImplementationOnce(async (patch) => {
      applyPatch({ patch });
      throw new NetworkError('Response lost');
    });

    await button({ wrapper, text: SAVE }).trigger('click');
    await vi.waitFor(() =>
      expect(addNotification).toHaveBeenCalledExactlyOnceWith({
        id: 'projection-plan',
        type: NotificationType.success,
        text: 'analytics.projections.saved',
      }),
    );
    await flushPromises();

    expect(addErrorNotification).not.toHaveBeenCalled();
    expect(stored.projectionPlans).toEqual([{ ...PLAN, income: 70_000 }]);
    expect(isDisabled({ wrapper, text: SAVE })).toBe(true);
  });
});
