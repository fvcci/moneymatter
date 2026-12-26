import DateField from '@/components/fields/date-field.vue';
import InputField from '@/components/fields/input-field.vue';
import planned from '@/i18n/locales/chunks/en/pages/planned.json';
import { SUBSCRIPTION_TYPES, TRANSACTION_TYPES } from '@bt/shared/types';
import { VueQueryPlugin } from '@tanstack/vue-query';
import { flushPromises, shallowMount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n } from 'vue-i18n';

import QuickAddSubscriptionDialog from './quick-add-subscription-dialog.vue';

const { createSubscription } = vi.hoisted(() => ({ createSubscription: vi.fn() }));

vi.mock('@/routes', () => ({ ROUTES_NAMES: { plannedSubscriptionDetails: 'details' } }));
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/api/subscriptions', () => ({ createSubscription }));
vi.mock('@/composable/data-queries/subscriptions', () => ({ useInvalidateSubscriptionQueries: () => vi.fn() }));
vi.mock('@/components/notification-center', () => ({
  useNotificationCenter: () => ({ addSuccessNotification: vi.fn() }),
}));
vi.mock('@/composable/data-queries/prioritized-currencies', () => ({
  usePrioritizedCurrencies: () => ({ currencies: [] }),
}));
vi.mock('@/composable/formatters', () => ({
  useFormatCurrency: () => ({ formatAmountByCurrencyCode: ({ amount }: { amount: number }) => `$${amount}` }),
}));
vi.mock('@/stores', async () => {
  const { reactive, ref } = await import('vue');
  return { useCurrenciesStore: () => reactive({ baseCurrency: ref({ currencyCode: 'USD' }) }) };
});

// The Cash Flow widget opens the dialog with this same prefill.
const mountIncomeDialog = () => {
  const wrapper = shallowMount(QuickAddSubscriptionDialog, {
    props: { open: true, prefill: { transactionType: TRANSACTION_TYPES.income } },
    global: {
      plugins: [createI18n({ legacy: false, locale: 'en', messages: { en: planned } }), VueQueryPlugin],
      stubs: { ResponsiveDialog: { template: '<div><slot /></div>' } },
    },
  });
  const field = ({ label }: { label: string }) =>
    wrapper.findAllComponents(InputField).find((input) => input.props('label') === label)!;
  return {
    wrapper,
    field,
    pickType: ({ label }: { label: string }) =>
      wrapper
        .findAll('button')
        .find((button) => button.text() === label)!
        .trigger('click'),
    submit: async () => {
      await wrapper.get('form').trigger('submit');
      await flushPromises();
    },
  };
};

describe('QuickAddSubscriptionDialog opened for income', () => {
  beforeEach(() => createSubscription.mockReset().mockResolvedValue({ id: 'created' }));

  it('starts on the subscription type and requires its amount', async () => {
    const { wrapper, field, submit } = mountIncomeDialog();
    expect(wrapper.get('[aria-pressed="true"]').text()).toBe('Subscription');
    expect(wrapper.getComponent(DateField).props('label')).toBe('Next expected deposit');

    field({ label: 'Name' }).vm.$emit('update:modelValue', 'Paycheck');
    await submit();
    expect(createSubscription).not.toHaveBeenCalled();
    expect(field({ label: 'Expected amount' }).props('errorMessage')).toBeTruthy();

    field({ label: 'Expected amount' }).vm.$emit('update:modelValue', 2200);
    await submit();
    expect(createSubscription.mock.calls[0]![0]).toMatchObject({
      transactionType: TRANSACTION_TYPES.income,
      type: SUBSCRIPTION_TYPES.subscription,
      expectedAmount: 2200,
    });
  });

  it('submits a bill with or without an amount as a bill', async () => {
    const { field, pickType, submit } = mountIncomeDialog();
    await pickType({ label: 'Bill' });
    field({ label: 'Name' }).vm.$emit('update:modelValue', 'Rent received');
    await submit();
    field({ label: 'Expected amount' }).vm.$emit('update:modelValue', 900);
    await submit();

    const [variable, fixed] = createSubscription.mock.calls.map(([payload]) => payload);
    expect(variable).toMatchObject({ transactionType: TRANSACTION_TYPES.income, type: SUBSCRIPTION_TYPES.bill });
    expect(variable).not.toHaveProperty('expectedAmount');
    expect(fixed).toMatchObject({ type: SUBSCRIPTION_TYPES.bill, expectedAmount: 900 });
  });

  it('requires a schedule and a payment count for an installment', async () => {
    const { wrapper, field, pickType, submit } = mountIncomeDialog();
    await pickType({ label: 'Installment' });
    field({ label: 'Name' }).vm.$emit('update:modelValue', 'Settlement');
    await submit();
    expect(createSubscription).not.toHaveBeenCalled();
    expect(wrapper.getComponent(DateField).props('errorMessage')).toBeTruthy();
    expect(field({ label: 'Number of payments' }).props('errorMessage')).toBeTruthy();

    wrapper.getComponent(DateField).vm.$emit('update:modelValue', new Date(2025, 6, 1));
    field({ label: 'Number of payments' }).vm.$emit('update:modelValue', 3);
    await submit();
    expect(createSubscription.mock.calls[0]![0]).toMatchObject({
      transactionType: TRANSACTION_TYPES.income,
      type: SUBSCRIPTION_TYPES.installment,
      dueDate: '2025-07-01',
      maxOccurrences: 3,
    });
  });
});
