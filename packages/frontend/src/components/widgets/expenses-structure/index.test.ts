import { getSpendingsByCategories } from '@/api';
import { areAmountsHidden } from '@/js/helpers/formatters';
import type { RecordId } from '@bt/shared/types';
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { type VueWrapper, mount } from '@vue/test-utils';
import { endOfMonth, isSameDay } from 'date-fns';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reactive, ref } from 'vue';
import { createI18n } from 'vue-i18n';

import ExpensesStructureWidget from './index.vue';

vi.mock('@/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api')>()),
  getSpendingsByCategories: vi.fn(),
}));
vi.mock('@/routes', async () => ({ ROUTES_NAMES: (await import('@/routes/constants')).ROUTES_NAMES }));
vi.mock('@/stores', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/stores')>()),
  useCategoriesStore: () => reactive({ categories: ref([]), categoriesMap: ref({}) }),
  useCurrenciesStore: () => reactive({ baseCurrency: ref({ currency: { code: 'USD' } }) }),
}));
vi.mock('@/composable/data-queries/user-settings', () => ({
  useUserSettings: () => ({ data: ref({ payday: 1 }), isPending: ref(false) }),
}));

const TODAY = new Date(2026, 11, 25, 12);
const DECEMBER = { from: new Date(2026, 11, 1), to: endOfMonth(new Date(2026, 11, 1)) };

const WHOLE_MONTH_AMOUNT = 500;
const TO_DATE_AMOUNT = 200;
const PREVIOUS_AMOUNT = 160;

const amountFor = ({ from, to }: { from?: Date; to?: Date }) => {
  if (from && !isSameDay(from, DECEMBER.from)) return PREVIOUS_AMOUNT;
  return to && isSameDay(to, DECEMBER.to) ? WHOLE_MONTH_AMOUNT : TO_DATE_AMOUNT;
};

describe('ExpensesStructureWidget headline', () => {
  let wrapper: VueWrapper;

  const mountWidget = async ({ config = {} }: { config?: Record<string, unknown> } = {}) => {
    wrapper = mount(ExpensesStructureWidget, {
      props: { selectedPeriod: DECEMBER },
      global: {
        plugins: [
          [VueQueryPlugin, { queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }) }],
          createI18n({
            legacy: false,
            locale: 'en',
            messages: {
              en: {
                dashboard: {
                  widgets: {
                    expensesStructure: {
                      title: 'Expenses',
                      incomeTitle: 'Income',
                      metric: { expenses: 'Expenses', income: 'Income' },
                      seeTransactions: 'See transactions',
                      openInAnalytics: 'Open in analytics',
                      includesScheduled: 'Includes scheduled transactions',
                      monthToDateComparison: '{current} vs {previous}',
                    },
                  },
                },
              },
            },
          }),
        ],
        provide: {
          'dashboard-widget-config': ref({ widgetId: 'expenses-structure', id: 'expenses-structure', config }),
          'dashboard-save-widget-config': vi.fn(),
        },
        stubs: { DonutChart: true, ExcludeCategoriesMenu: true, DesktopOnlyTooltip: true },
      },
    });
    await vi.waitFor(() => expect(wrapper.find('[data-testid="es-comparison-label"]').exists()).toBe(true));
  };

  const text = (testId: string) => wrapper.get(`[data-testid="${testId}"]`).text();

  beforeEach(() => {
    vi.setSystemTime(TODAY);
    vi.mocked(getSpendingsByCategories).mockImplementation(async (params = {}) => ({
      ['food' as RecordId]: { name: 'Food', color: '#111111', amount: amountFor(params) },
    }));
  });

  afterEach(() => {
    wrapper.unmount();
    areAmountsHidden.value = false;
    vi.useRealTimers();
  });

  it('names the whole month for the headline and the elapsed days for the percent', async () => {
    await mountWidget();

    expect(text('es-period-label')).toBe('Dec 1 – Dec 31');
    expect(text('es-includes-scheduled')).toBe('Includes scheduled transactions');
    expect(text('es-to-date-amount')).toContain(String(TO_DATE_AMOUNT));
    expect(text('es-comparison-label')).toBe('Dec 1 – Dec 25 vs Nov 1 – Nov 25');
    expect(wrapper.text()).toContain('+25%');
  });

  it.each([
    { includePlanned: true, includeRecurring: false, isShown: true },
    { includePlanned: false, includeRecurring: true, isShown: true },
    { includePlanned: false, includeRecurring: false, isShown: false },
  ])(
    'shows the scheduled note ($isShown) with planned $includePlanned and recurring $includeRecurring',
    async ({ isShown, ...config }) => {
      await mountWidget({ config });

      expect(wrapper.find('[data-testid="es-includes-scheduled"]').exists()).toBe(isShown);
    },
  );

  it('masks the month-to-date amount while amounts are hidden', async () => {
    areAmountsHidden.value = true;
    await mountWidget();

    expect(text('es-to-date-amount')).toBe('••••');
    expect(wrapper.text()).not.toMatch(/200|500/);
  });
});
