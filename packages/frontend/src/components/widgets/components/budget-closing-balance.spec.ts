import { loadBudgetPeriodCashSummary } from '@/api/budget-plans';
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { RouterLinkStub, flushPromises, mount } from '@vue/test-utils';
import { parseISO } from 'date-fns';
import { expect, it, vi } from 'vitest';

import BudgetClosingBalance from './budget-closing-balance.vue';

vi.mock('@/api/budget-plans', () => ({
  loadBudgetPlans: async () => [{ id: 'plan', currencyCode: 'USD' }],
  loadBudgetPlanPeriods: async () => [
    { id: 'current', startDate: '2026-04-01', endDate: '2026-05-01', isCurrent: true },
  ],
  loadBudgetPeriodCashSummary: vi.fn(async () => ({ cashForecast: { closingBalance: 450 } })),
}));
vi.mock('@/stores', () => ({ useCurrenciesStore: () => ({ baseCurrency: { currency: { code: 'USD' } } }) }));
vi.mock('@/composable/formatters', () => ({
  useFormatCurrency: () => ({ formatBaseCurrency: (n: number) => '$' + n }),
}));

it('shows only the matching period’s plan balance and removes it on a range change', async () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const period = { from: parseISO('2026-04-01'), to: parseISO('2026-04-30') };
  const wrapper = mount(BudgetClosingBalance, {
    props: { period },
    global: {
      plugins: [[VueQueryPlugin, { queryClient }]],
      mocks: { $t: (key: string) => key },
      stubs: { RouterLink: RouterLinkStub },
    },
  });
  await vi.waitFor(() => expect(wrapper.text()).toContain('$450'));
  expect(loadBudgetPeriodCashSummary).toHaveBeenCalledWith({ planId: 'plan', periodId: 'current' });
  await wrapper.setProps({ period: { ...period, to: parseISO('2026-04-29') } });
  await flushPromises();
  expect(wrapper.text()).toBe('');
  wrapper.unmount();
  queryClient.clear();
});
