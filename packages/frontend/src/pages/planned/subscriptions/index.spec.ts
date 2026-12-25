import { PillTabs } from '@/components/lib/ui/pill-tabs';
import planned from '@/i18n/locales/chunks/en/pages/planned.json';
import { SUBSCRIPTION_TYPES, TRANSACTION_TYPES, type RecordId } from '@bt/shared/types';
import { flushPromises, shallowMount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { createI18n } from 'vue-i18n';
import { createMemoryHistory, createRouter } from 'vue-router';

import QuickAddSubscriptionDialog from './components/quick-add-subscription-dialog.vue';
import SubscriptionRow from './components/subscription-list-item.vue';
import SubscriptionsSummary from './components/subscriptions-summary.vue';
import Subscriptions from './index.vue';
import { buildSubscription } from './subscription-fixtures';

vi.mock('@/routes', () => ({ ROUTES_NAMES: { plannedSubscriptionDetails: 'details' } }));
vi.mock('@/components/notification-center', () => ({ useNotificationCenter: () => ({}) }));
vi.mock('@/api/subscriptions', () => ({}));
vi.mock('@/composable/data-queries/subscriptions', () => ({
  useInvalidateSubscriptionQueries: () => vi.fn(),
  useSubscriptionsList: () => ({
    isError: { value: false },
    data: {
      value: [
        buildSubscription({ name: 'Gym' }),
        buildSubscription({ id: 'electricity' as RecordId, name: 'Electricity', type: SUBSCRIPTION_TYPES.bill }),
        ...Object.values(SUBSCRIPTION_TYPES).map((type) =>
          buildSubscription({
            id: type as RecordId,
            name: 'Paycheck',
            transactionType: TRANSACTION_TYPES.income,
            type,
          }),
        ),
      ],
    },
  }),
}));

describe('Recurring transactions', () => {
  it('keeps expense filters and discovery out of income and seeds the selected direction', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/', component: Subscriptions }],
    });
    await router.push({ path: '/', query: { type: SUBSCRIPTION_TYPES.bill } });
    const wrapper = shallowMount(Subscriptions, {
      global: {
        plugins: [router, createI18n({ legacy: false, locale: 'en', messages: { en: planned } })],
        stubs: {
          PillTabs: false,
          Button: { template: '<button><slot /></button>' },
          DesktopOnlyTooltip: { props: ['content'], template: '<slot />' },
        },
      },
    });
    try {
      const names = () => wrapper.findAllComponents(SubscriptionRow).map((row) => row.props('subscription').name);
      expect(names()).toEqual(['Electricity']);
      expect(wrapper.text()).toContain('Discover');
      expect(wrapper.getComponent(QuickAddSubscriptionDialog).props('prefill')?.transactionType).toBe('expense');

      await wrapper.get('[data-value="income"]').trigger('click');
      await flushPromises();
      expect(router.currentRoute.value.query.tab).toBe('income');
      expect(names()).toEqual(['Paycheck', 'Paycheck', 'Paycheck']);
      expect(wrapper.findAllComponents(PillTabs)).toHaveLength(1);
      expect(wrapper.text()).not.toContain('Discover');
      expect(wrapper.getComponent(SubscriptionsSummary).props()).toMatchObject({
        transactionType: 'income',
        activeFilter: 'all',
      });
      await wrapper
        .findAll('button')
        .find((btn) => btn.text() === 'Add income')!
        .trigger('click');
      expect(wrapper.getComponent(QuickAddSubscriptionDialog).props()).toMatchObject({
        open: true,
        prefill: { transactionType: 'income' },
      });
      await wrapper.get('[data-value="expense"]').trigger('click');
      await flushPromises();
      expect(names()).toEqual(['Gym', 'Electricity']);
    } finally {
      wrapper.unmount();
    }
  });
});
