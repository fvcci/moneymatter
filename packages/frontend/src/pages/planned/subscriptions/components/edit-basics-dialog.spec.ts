import type { SubscriptionDetail } from '@/api/subscriptions';
import InputField from '@/components/fields/input-field.vue';
import planned from '@/i18n/locales/chunks/en/pages/planned.json';
import { SUBSCRIPTION_TYPES, TRANSACTION_TYPES } from '@bt/shared/types';
import { VueQueryPlugin } from '@tanstack/vue-query';
import { flushPromises, shallowMount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n } from 'vue-i18n';

import { buildSubscription } from '../subscription-fixtures';
import EditBasicsDialog from './edit-basics-dialog.vue';

const { updateSubscription } = vi.hoisted(() => ({ updateSubscription: vi.fn() }));

vi.mock('@/api/subscriptions', () => ({ updateSubscription }));
vi.mock('@/composable/data-queries/subscriptions', () => ({
  useInvalidateSubscriptionQueries: () => vi.fn(),
  useResetSubscriptionLogo: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock('@/components/notification-center', () => ({
  useNotificationCenter: () => ({ addSuccessNotification: vi.fn() }),
}));
vi.mock('@/composable/data-queries/prioritized-currencies', () => ({
  usePrioritizedCurrencies: () => ({ currencies: [] }),
}));
vi.mock('@/composable/formatters', () => ({
  useFormatCurrency: () => ({ formatAmountByCurrencyCode: ({ amount }: { amount: number }) => `$${amount}` }),
}));

const mountDialog = (overrides: Parameters<typeof buildSubscription>[0]) => {
  const wrapper = shallowMount(EditBasicsDialog, {
    props: {
      open: true,
      subscription: buildSubscription({
        name: 'Paycheck',
        transactionType: TRANSACTION_TYPES.income,
        ...overrides,
      }) as unknown as SubscriptionDetail,
    },
    global: {
      plugins: [createI18n({ legacy: false, locale: 'en', messages: { en: planned } }), VueQueryPlugin],
      stubs: { ResponsiveDialog: { template: '<div><slot /></div>' } },
    },
  });
  return {
    typeField: () => wrapper.getComponent({ name: 'select-field' }),
    amountField: () =>
      wrapper.findAllComponents(InputField).find((input) => input.props('label') === 'Expected amount')!,
    submit: async () => {
      await wrapper.get('form').trigger('submit');
      await flushPromises();
    },
    lastPayload: () => updateSubscription.mock.lastCall?.[0].payload,
  };
};

describe('EditBasicsDialog for income', () => {
  beforeEach(() => updateSubscription.mockReset().mockResolvedValue({}));

  it.each(Object.values(SUBSCRIPTION_TYPES))('shows and keeps a stored %s type', async (type) => {
    const { typeField, submit, lastPayload } = mountDialog({ type, dueDate: '2025-07-01', maxOccurrences: 3 });
    expect(typeField().props('modelValue')).toMatchObject({ value: type });
    await submit();
    expect(lastPayload()).toMatchObject({ type, expectedAmount: 9.99 });
  });

  it('requires an amount for a subscription and allows a variable bill', async () => {
    const { typeField, amountField, submit, lastPayload } = mountDialog({ expectedAmount: null });
    await submit();
    expect(updateSubscription).not.toHaveBeenCalled();
    expect(amountField().props('errorMessage')).toBeTruthy();

    typeField().vm.$emit('update:modelValue', { value: SUBSCRIPTION_TYPES.bill });
    await submit();
    expect(lastPayload()).toMatchObject({
      type: SUBSCRIPTION_TYPES.bill,
      expectedAmount: null,
      expectedCurrencyCode: null,
    });
  });
});
