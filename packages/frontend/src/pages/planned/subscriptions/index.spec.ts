import InputField from '@/components/fields/input-field.vue';
import dialogs from '@/i18n/locales/chunks/en/dialogs.json';
import planned from '@/i18n/locales/chunks/en/pages/planned.json';
import { type RecordId, SUBSCRIPTION_TYPES, TRANSACTION_TYPES } from '@bt/shared/types';
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { flushPromises, shallowMount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n } from 'vue-i18n';
import { createMemoryHistory, createRouter } from 'vue-router';

import QuickAddSubscriptionDialog from './components/quick-add-subscription-dialog.vue';
import SubscriptionRow from './components/subscription-list-item.vue';
import SubscriptionTypeBadge from './components/subscription-type-badge.vue';
import SubscriptionsSummary from './components/subscriptions-summary.vue';
import Subscriptions from './index.vue';
import { buildSubscription } from './subscription-fixtures';

const { createSubscription, loadSubscriptionsSummary, state } = vi.hoisted(() => ({
  createSubscription: vi.fn(),
  loadSubscriptionsSummary: vi.fn(),
  state: { subscriptions: [] as unknown[] },
}));

vi.mock('@/routes', () => ({ ROUTES_NAMES: { plannedSubscriptionDetails: 'details' } }));
vi.mock('@/components/notification-center', () => ({
  useNotificationCenter: () => ({ addSuccessNotification: vi.fn() }),
}));
vi.mock('@/api/subscriptions', () => ({ createSubscription, loadSubscriptionsSummary }));
vi.mock('@/composable/data-queries/subscriptions', () => ({
  useInvalidateSubscriptionQueries: () => vi.fn(),
  useSubscriptionsList: () => ({ isError: { value: false }, data: { value: state.subscriptions } }),
}));
vi.mock('@/composable/data-queries/prioritized-currencies', () => ({
  usePrioritizedCurrencies: () => ({ currencies: [] }),
}));
vi.mock('@/composable/formatters', () => ({
  useFormatCurrency: () => ({
    formatBaseCurrency: (amount: number) => `$${amount}`,
    formatAmountByCurrencyCode: ({ amount }: { amount: number }) => `$${amount}`,
  }),
}));
vi.mock('@/stores', async () => {
  const { reactive, ref } = await import('vue');
  return { useCurrenciesStore: () => reactive({ baseCurrency: ref({ currencyCode: 'USD' }) }) };
});

const MIXED_SUBSCRIPTIONS = [
  buildSubscription({ id: 'gym' as RecordId, name: 'Gym' }),
  buildSubscription({ id: 'paycheck' as RecordId, name: 'Paycheck', transactionType: TRANSACTION_TYPES.income }),
  buildSubscription({ id: 'electricity' as RecordId, name: 'Electricity', type: SUBSCRIPTION_TYPES.bill }),
  buildSubscription({
    id: 'rent' as RecordId,
    name: 'Rent received',
    transactionType: TRANSACTION_TYPES.income,
    type: SUBSCRIPTION_TYPES.bill,
  }),
  buildSubscription({
    id: 'settlement' as RecordId,
    name: 'Settlement',
    transactionType: TRANSACTION_TYPES.income,
    type: SUBSCRIPTION_TYPES.installment,
  }),
];

const mountPage = async ({ query = {} }: { query?: Record<string, string> } = {}) => {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: Subscriptions },
      { path: '/:id', name: 'details', component: { render: () => null } },
    ],
  });
  await router.push({ path: '/', query });
  const wrapper = shallowMount(Subscriptions, {
    global: {
      plugins: [
        router,
        createI18n({ legacy: false, locale: 'en', messages: { en: { ...planned, ...dialogs } } }),
        [VueQueryPlugin, { queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }) }],
      ],
      stubs: {
        PillTabs: false,
        SubscriptionsSummary: false,
        SubscriptionRow: false,
        SubscriptionTypeBadge: false,
        QuickAddSubscriptionDialog: false,
        TransactionTypeToggle: false,
        Button: { template: '<button><slot /></button>' },
        DesktopOnlyTooltip: { template: '<div><slot /></div>' },
        ResponsiveDialog: { props: ['open'], template: '<div v-if="open"><slot /></div>' },
      },
    },
  });
  await flushPromises();
  return {
    router,
    wrapper,
    names: () =>
      wrapper
        .findAllComponents(SubscriptionRow)
        .map((row) => row.props('subscription').name)
        .toSorted(),
  };
};

describe('Recurring transactions', () => {
  let page: Awaited<ReturnType<typeof mountPage>>;

  beforeEach(() => {
    state.subscriptions = MIXED_SUBSCRIPTIONS;
    loadSubscriptionsSummary.mockReset().mockResolvedValue({
      estimatedMonthlyCost: 80,
      projectedYearlyCost: 960,
      expectedMonthlyIncome: 3000,
      activeCount: { expense: 2, income: 2 },
      percentOfIncome: null,
    });
    createSubscription.mockReset().mockResolvedValue({ id: 'created' });
  });

  afterEach(() => page.wrapper.unmount());

  it('lists income and expenses together and filters them by type only', async () => {
    page = await mountPage({ query: { tab: TRANSACTION_TYPES.income } });
    const { wrapper, names } = page;

    expect(wrapper.findAll('[data-value]').map((tab) => tab.attributes('data-value'))).toEqual([
      'all',
      SUBSCRIPTION_TYPES.subscription,
      SUBSCRIPTION_TYPES.bill,
      SUBSCRIPTION_TYPES.installment,
    ]);
    expect(names()).toEqual(['Electricity', 'Gym', 'Paycheck', 'Rent received', 'Settlement']);
    expect(wrapper.text()).toContain('Discover');
    const badges = Object.fromEntries(
      wrapper
        .findAllComponents(SubscriptionRow)
        .map((row) => [row.props('subscription').name, row.getComponent(SubscriptionTypeBadge).text()]),
    );
    expect(badges).toEqual({
      Gym: 'Subscription',
      Paycheck: 'Subscription',
      Electricity: 'Bill',
      'Rent received': 'Bill',
      Settlement: 'Installment',
    });

    const summary = wrapper.getComponent(SubscriptionsSummary).text();
    expect(summary).toContain('Monthly spending');
    expect(summary).toContain('~$80/mo');
    expect(summary).toContain('Expected income');
    expect(summary).toContain('~$3000/mo');
    expect(summary).toContain('across 2 active income payments');
    expect(summary).toMatch(/Active\s*4/);

    for (const [type, expected] of [
      [SUBSCRIPTION_TYPES.subscription, ['Gym', 'Paycheck']],
      [SUBSCRIPTION_TYPES.bill, ['Electricity', 'Rent received']],
      [SUBSCRIPTION_TYPES.installment, ['Settlement']],
    ] as const) {
      await wrapper.get(`[data-value="${type}"]`).trigger('click');
      await flushPromises();
      expect(names()).toEqual(expected);
      expect(wrapper.getComponent(SubscriptionsSummary).props('activeFilter')).toBe(type);
    }

    await wrapper.get('[data-value="all"]').trigger('click');
    expect(names()).toHaveLength(MIXED_SUBSCRIPTIONS.length);
  });

  it.each([
    { direction: TRANSACTION_TYPES.expense, label: 'Expense', otherLabel: 'Income' },
    { direction: TRANSACTION_TYPES.income, label: 'Income', otherLabel: 'Expense' },
  ])('creates a recurring $direction from the shared add dialog', async ({ direction, label, otherLabel }) => {
    page = await mountPage();
    const { router, wrapper } = page;

    // The narrow and wide labels both render; only CSS hides one of them.
    await wrapper
      .findAll('button')
      .find((button) => button.text().includes('Add recurring transaction'))!
      .trigger('click');
    const dialog = wrapper.getComponent(QuickAddSubscriptionDialog);
    const directionButton = ({ text }: { text: string }) =>
      dialog.findAll('button').find((button) => button.text() === text)!;
    expect(directionButton({ text: 'Expense' }).attributes('aria-pressed')).toBe('true');

    await directionButton({ text: otherLabel }).trigger('click');
    await directionButton({ text: label }).trigger('click');
    expect(directionButton({ text: label }).attributes('aria-pressed')).toBe('true');
    expect(directionButton({ text: otherLabel }).attributes('aria-pressed')).toBe('false');

    const [name, amount] = dialog.findAllComponents(InputField);
    name!.vm.$emit('update:modelValue', 'Synthetic entry');
    amount!.vm.$emit('update:modelValue', 25);
    await dialog.get('form').trigger('submit');
    await flushPromises();

    expect(createSubscription.mock.calls[0]![0]).toMatchObject({
      name: 'Synthetic entry',
      transactionType: direction,
      expectedAmount: 25,
    });
    expect(router.currentRoute.value).toMatchObject({ name: 'details', params: { id: 'created' }, query: {} });
  });

  it('shows one empty state for both directions', async () => {
    state.subscriptions = [];
    page = await mountPage();
    expect(page.wrapper.text()).toContain('No recurring transactions yet');
  });
});
