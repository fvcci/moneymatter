import { getCashFlow } from '@/api/stats';
import type { GetCashFlowResponse } from '@bt/shared/types';
import { QueryClient, VueQueryPlugin, onlineManager } from '@tanstack/vue-query';
import { type VueWrapper, mount } from '@vue/test-utils';
import { endOfDay, parseISO } from 'date-fns';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import { createI18n } from 'vue-i18n';

import CashFlowWidget from './index.vue';

vi.mock('@/api/stats', () => ({ getCashFlow: vi.fn() }));
vi.mock('@/composable/formatters', () => ({
  useFormatCurrency: () => ({
    baseCurrencyDecimals: 2,
    formatBaseCurrency: (amount: number) => `$${amount}`,
    formatCompactBaseCurrency: ({ amount }: { amount: number }) => `$${amount}`,
  }),
}));
vi.mock('@/composable/data-queries/user-settings', async () => {
  const { ref } = await import('vue');
  return { useUserSettings: () => ({ data: ref({ payday: 1 }), isPending: ref(false) }) };
});
vi.mock('@/stores', async () => {
  const { ref } = await import('vue');
  return { useRootStore: () => ({ isAppInitialized: ref(true) }) };
});
vi.mock('pinia', async (importOriginal) => ({
  ...(await importOriginal<typeof import('pinia')>()),
  storeToRefs: (store: unknown) => store,
}));
vi.mock('@/components/common/category-exclusions/use-category-exclusions-config', async () => {
  const { ref } = await import('vue');
  return { useCategoryExclusionsConfig: () => ({ excludedCategoryIds: ref([]) }) };
});
vi.mock('@/components/notification-center', () => ({
  useNotificationCenter: () => ({ addErrorNotification: vi.fn() }),
}));

type Totals = { income: number; expenses: number };
type Params = Parameters<typeof getCashFlow>[0];

const POSTED = { income: 100, expenses: 700 };
const WITH_SCHEDULED = { income: 1100, expenses: 800 };

const JUNE = { from: parseISO('2026-06-01'), to: endOfDay(parseISO('2026-06-30')) };
const JULY = { from: parseISO('2026-07-01'), to: endOfDay(parseISO('2026-07-31')) };
const AUGUST = { from: parseISO('2026-08-01'), to: endOfDay(parseISO('2026-08-31')) };

const isScheduledCall = ({ excludePlanned, includeRecurring }: Params) => !excludePlanned || !!includeRecurring;
const response = ({ income, expenses }: Totals): GetCashFlowResponse => {
  const totals = { income, expenses, netFlow: income - expenses };
  const periods = ['2026-06-10', '2026-07-10', '2026-08-10'].map((day) => ({
    periodStart: day,
    periodEnd: day,
    ...totals,
  }));
  return { periods, totals: { ...totals, savingsRate: 0 } };
};
const mockCashFlow = ({ scheduled }: { scheduled: () => Promise<Totals> }) =>
  vi
    .mocked(getCashFlow)
    .mockImplementation(async (params) => response(isScheduledCall(params) ? await scheduled() : POSTED));

const i18n = createI18n({ legacy: false, locale: 'en', missingWarn: false, fallbackWarn: false, messages: { en: {} } });

let wrapper: VueWrapper;
let queryClient: QueryClient;

const mountWidget = async ({
  period = JULY,
  config = { includePlanned: false, includeRecurring: true },
}: { period?: typeof JULY; config?: { includePlanned?: boolean; includeRecurring?: boolean } } = {}) => {
  wrapper = mount(CashFlowWidget, {
    props: { selectedPeriod: period },
    global: {
      plugins: [i18n, [VueQueryPlugin, { queryClient }]],
      provide: {
        'dashboard-widget-config': ref({ id: 'cash-flow', widgetId: 'cash-flow', config }),
        'dashboard-save-widget-config': vi.fn(),
      },
      stubs: {
        WidgetWrapper: { template: '<div><slot /></div>' },
        BudgetClosingBalance: true,
        ResponsiveTooltip: { template: '<div><slot /></div>' },
      },
    },
  });
};

const byId = (id: string) => wrapper.find(`[data-testid="${id}"]`);
const tab = (value: 'recorded' | 'projected') => wrapper.find(`[data-value="${value}"]`);
const selectedTab = () => wrapper.find('[data-value][aria-pressed="true"]').attributes('data-value');
const shownIncome = () => (byId('cf-income').exists() ? byId('cf-income').text() : null);
const expectShown = ({ mode, income }: { mode: 'recorded' | 'projected'; income: string }) =>
  vi.waitFor(() => {
    expect(shownIncome()).toContain(income);
    expect(selectedTab()).toBe(mode);
  });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: parseISO('2026-07-14T12:00:00') });
  vi.resetAllMocks();
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mockCashFlow({ scheduled: async () => WITH_SCHEDULED });
});

afterEach(() => {
  wrapper.unmount();
  queryClient.clear();
  onlineManager.setOnline(true);
  vi.useRealTimers();
});

describe('CashFlowWidget mode', () => {
  it('opens on Recorded with both sources off and still allows a manual projection', async () => {
    await mountWidget({ config: { includePlanned: false, includeRecurring: false } });
    await expectShown({ mode: 'recorded', income: '$100' });
    await tab('projected').trigger('click');
    await expectShown({ mode: 'projected', income: '$100' });
    expect(vi.mocked(getCashFlow).mock.calls.some(([params]) => isScheduledCall(params))).toBe(false);
  });

  it('uses the standard planned-only defaults for an unconfigured widget', async () => {
    await mountWidget({ config: {} });
    await expectShown({ mode: 'projected', income: '$1100' });
    expect(vi.mocked(getCashFlow).mock.calls.some(([params]) => params.includeRecurring)).toBe(false);
  });

  it('opens on Projected without showing recorded figures while the projection loads', async () => {
    let finishScheduled!: () => void;
    mockCashFlow({
      scheduled: () => new Promise((resolve) => (finishScheduled = () => resolve(WITH_SCHEDULED))),
    });
    await mountWidget();

    await vi.waitFor(() => expect(tab('projected').exists()).toBe(true));
    expect(selectedTab()).toBe('projected');
    expect(shownIncome()).toBeNull();
    expect(byId('cf-posted-net').exists()).toBe(false);
    expect(byId('cf-projected-net').exists()).toBe(false);

    finishScheduled();
    await expectShown({ mode: 'projected', income: '$1100' });
  });

  it('keeps the complete forecast until both parts of a refresh arrive', async () => {
    await mountWidget();
    await expectShown({ mode: 'projected', income: '$1100' });
    let finishScheduled: (() => void) | undefined;
    vi.mocked(getCashFlow).mockImplementation(async (params) =>
      isScheduledCall(params)
        ? new Promise((resolve) => (finishScheduled = () => resolve(response({ ...WITH_SCHEDULED, income: 1400 }))))
        : response({ ...POSTED, income: 300 }),
    );
    void queryClient.invalidateQueries();
    await vi.waitFor(() => expect(finishScheduled).toBeTypeOf('function'));
    await expectShown({ mode: 'projected', income: '$1100' });
    finishScheduled!();
    await expectShown({ mode: 'projected', income: '$1400' });
  });

  it('keeps an explicit choice across refreshes but opens a fresh widget on Projected', async () => {
    await mountWidget();
    await expectShown({ mode: 'projected', income: '$1100' });
    await tab('recorded').trigger('click');
    await expectShown({ mode: 'recorded', income: '$100' });

    await wrapper.setProps({ selectedPeriod: AUGUST });
    await expectShown({ mode: 'recorded', income: '$100' });
    await queryClient.invalidateQueries();
    await expectShown({ mode: 'recorded', income: '$100' });

    wrapper.unmount();
    await mountWidget();
    await expectShown({ mode: 'projected', income: '$1100' });
  });

  it('shows recorded figures without tabs for a past period, then Projected for the current one', async () => {
    await mountWidget({ period: JUNE });
    await vi.waitFor(() => expect(shownIncome()).toContain('$100'));
    expect(byId('cf-posted-net').exists()).toBe(true);
    expect(tab('projected').exists()).toBe(false);

    await wrapper.setProps({ selectedPeriod: JULY });
    await expectShown({ mode: 'projected', income: '$1100' });
  });

  it('falls back to Recorded when the projection fails and stays there until a refresh succeeds', async () => {
    mockCashFlow({ scheduled: () => Promise.reject(new Error('unavailable')) });
    await mountWidget();
    await expectShown({ mode: 'recorded', income: '$100' });

    let finishScheduled: (() => void) | undefined;
    mockCashFlow({
      scheduled: () => new Promise((resolve) => (finishScheduled = () => resolve(WITH_SCHEDULED))),
    });
    void queryClient.invalidateQueries();
    await vi.waitFor(() => expect(finishScheduled).toBeTypeOf('function'));
    await expectShown({ mode: 'recorded', income: '$100' });

    finishScheduled!();
    await expectShown({ mode: 'projected', income: '$1100' });
  });

  it('shows the projection error when the user picks Projected after a failure', async () => {
    mockCashFlow({ scheduled: () => Promise.reject(new Error('unavailable')) });
    await mountWidget();
    await expectShown({ mode: 'recorded', income: '$100' });

    await tab('projected').trigger('click');
    expect(selectedTab()).toBe('projected');
    expect(byId('cf-projection-trigger').text()).toContain('projectionError');
    expect(shownIncome()).toBeNull();
  });

  it('falls back to Recorded when being offline pauses the projection request', async () => {
    await mountWidget();
    await expectShown({ mode: 'projected', income: '$1100' });
    wrapper.unmount();
    queryClient.removeQueries({ predicate: ({ queryKey }) => queryKey.includes('with-scheduled') });

    onlineManager.setOnline(false);
    await mountWidget();
    await expectShown({ mode: 'recorded', income: '$100' });
  });

  it('does not show zero recorded figures when the first load is offline', async () => {
    onlineManager.setOnline(false);
    await mountWidget();

    await vi.waitFor(() => expect(tab('projected').exists()).toBe(true));
    expect(selectedTab()).toBe('projected');
    expect(shownIncome()).toBeNull();
    expect(byId('cf-posted-net').exists()).toBe(false);
  });
});
