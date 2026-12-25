import { getSpendingsByCategories } from '@/api';
import type { MetricType } from '@/common/utils/analytics-metric';
import { getPayPeriod } from '@/composable/use-period-navigation';
import type { RecordId } from '@bt/shared/types';
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { type VueWrapper, flushPromises, mount } from '@vue/test-utils';
import { endOfMonth, format } from 'date-fns';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, reactive, ref } from 'vue';
import { createI18n } from 'vue-i18n';

import { useExpensesStructureData } from './use-expenses-structure-data';

vi.mock('@/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api')>()),
  getSpendingsByCategories: vi.fn(),
}));
vi.mock('@/stores', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/stores')>()),
  useCategoriesStore: () => reactive({ categories: ref([]), categoriesMap: ref({}) }),
}));

const userSettings = ref({ payday: 1 });
vi.mock('@/composable/data-queries/user-settings', () => ({
  useUserSettings: () => ({ data: userSettings, isPending: ref(false) }),
}));

const TODAY = new Date(2026, 11, 25, 12);

const calendarMonth = ({ year, month }: { year: number; month: number }) => {
  const from = new Date(year, month - 1, 1);
  return { from, to: endOfMonth(from) };
};

const rangeKey = ({ from, to }: { from?: Date; to?: Date }) =>
  `${from && format(from, 'yyyy-MM-dd')}..${to && format(to, 'yyyy-MM-dd')}`;

const requestedRanges = () =>
  vi
    .mocked(getSpendingsByCategories)
    .mock.calls.map(([params]) => rangeKey(params ?? {}))
    .sort();

/** Answers each requested range with one category holding the given amount; an unlisted range fails. */
const mockAmounts = ({ amounts }: { amounts: Record<string, number> }) => {
  vi.mocked(getSpendingsByCategories).mockImplementation(async (params = {}) => {
    const amount = amounts[rangeKey(params)];
    if (amount === undefined) throw new Error(`No amount for ${rangeKey(params)}`);
    return { ['food' as RecordId]: { name: 'Food', color: '#111111', amount } };
  });
};

describe('useExpensesStructureData comparison', () => {
  const mounted: VueWrapper[] = [];

  const mountData = ({
    period,
    includePlanned = true,
    includeRecurring = false,
  }: {
    period: { from: Date; to: Date };
    includePlanned?: boolean;
    includeRecurring?: boolean;
  }) => {
    const selectedPeriod = ref(period);
    let data!: ReturnType<typeof useExpensesStructureData>;
    const wrapper = mount(
      defineComponent({
        setup() {
          data = useExpensesStructureData({
            selectedPeriod: () => selectedPeriod.value,
            excludedCategoryIds: ref([]),
            includePlanned: ref(includePlanned),
            includeRecurring: ref(includeRecurring),
            isScheduledConfigReady: ref(true),
            metric: ref<MetricType>('expenses'),
            drilledCategoryId: ref(null),
          });
          return () => null;
        },
      }),
      {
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
                        vsPreviousPeriod: 'vs previous period',
                        monthToDateComparison: '{current} vs {previous}',
                      },
                    },
                  },
                },
              },
            }),
          ],
        },
      },
    );
    mounted.push(wrapper);
    return { data, selectedPeriod };
  };

  beforeEach(() => {
    vi.setSystemTime(TODAY);
    userSettings.value = { payday: 1 };
    vi.mocked(getSpendingsByCategories).mockReset();
  });

  afterEach(() => {
    mounted.splice(0).forEach((wrapper) => wrapper.unmount());
    vi.useRealTimers();
  });

  it('compares elapsed days while the headline keeps the whole month', async () => {
    mockAmounts({
      amounts: {
        '2026-12-01..2026-12-31': 500,
        '2026-12-01..2026-12-25': 200,
        '2026-11-01..2026-11-25': 160,
      },
    });
    const { data } = mountData({ period: calendarMonth({ year: 2026, month: 12 }) });

    await vi.waitFor(() => expect(data.periodDiff.value).toBe(25));

    expect(data.totalAmount.value).toBe(500);
    expect(data.periodLabel.value).toBe('Dec 1 – Dec 31');
    expect(data.toDateAmount.value).toBe(200);
    expect(data.comparisonLabel.value).toBe('Dec 1 – Dec 25 vs Nov 1 – Nov 25');
    expect(requestedRanges()).toEqual(['2026-11-01..2026-11-25', '2026-12-01..2026-12-25', '2026-12-01..2026-12-31']);
  });

  it('compares elapsed days of the pay month in progress', async () => {
    userSettings.value = { payday: 10 };
    mockAmounts({
      amounts: {
        '2026-12-10..2027-01-09': 500,
        '2026-12-10..2026-12-25': 200,
        '2026-11-10..2026-11-25': 160,
      },
    });
    const { data } = mountData({ period: getPayPeriod({ date: TODAY, payday: 10 }) });

    await vi.waitFor(() => expect(data.periodDiff.value).toBe(25));

    expect(data.totalAmount.value).toBe(500);
    expect(data.periodLabel.value).toBe('Dec 10, 2026 - Jan 9, 2027');
    expect(data.toDateAmount.value).toBe(200);
    expect(data.comparisonLabel.value).toBe('Dec 10 – Dec 25 vs Nov 10 – Nov 25');
    expect(requestedRanges()).toEqual(['2026-11-10..2026-11-25', '2026-12-10..2026-12-25', '2026-12-10..2027-01-09']);
  });

  it.each([
    { includePlanned: true, includeRecurring: true, excludePlanned: undefined, recurring: true },
    { includePlanned: false, includeRecurring: false, excludePlanned: true, recurring: undefined },
  ])(
    'applies the planned ($includePlanned) and recurring ($includeRecurring) settings to every range',
    async ({ includePlanned, includeRecurring, excludePlanned, recurring }) => {
      mockAmounts({
        amounts: {
          '2026-12-01..2026-12-31': 500,
          '2026-12-01..2026-12-25': 200,
          '2026-11-01..2026-11-25': 200,
        },
      });
      const { data } = mountData({
        period: calendarMonth({ year: 2026, month: 12 }),
        includePlanned,
        includeRecurring,
      });

      await vi.waitFor(() => expect(data.periodDiff.value).toBe(0));

      const { calls } = vi.mocked(getSpendingsByCategories).mock;
      expect(calls).toHaveLength(3);
      for (const [params] of calls) {
        expect(params).toMatchObject({ excludePlanned, includeRecurring: recurring });
      }
    },
  );

  it('compares a finished month with the whole previous month and sends no month-to-date request', async () => {
    mockAmounts({ amounts: { '2026-11-01..2026-11-30': 300, '2026-10-01..2026-10-31': 400 } });
    const { data } = mountData({ period: calendarMonth({ year: 2026, month: 11 }) });

    await vi.waitFor(() => expect(data.periodDiff.value).toBe(-25));

    expect(data.periodLabel.value).toBe('November 2026');
    expect(data.toDateAmount.value).toBeNull();
    expect(data.comparisonLabel.value).toBe('vs previous period');
    expect(requestedRanges()).toEqual(['2026-10-01..2026-10-31', '2026-11-01..2026-11-30']);
  });

  it('hides the percent while a newly selected period loads', async () => {
    mockAmounts({ amounts: { '2026-11-01..2026-11-30': 300, '2026-10-01..2026-10-31': 400 } });
    const { data, selectedPeriod } = mountData({ period: calendarMonth({ year: 2026, month: 11 }) });
    await vi.waitFor(() => expect(data.periodDiff.value).toBe(-25));

    vi.mocked(getSpendingsByCategories).mockImplementation(() => new Promise(() => {}));
    selectedPeriod.value = calendarMonth({ year: 2026, month: 12 });
    await flushPromises();

    expect(requestedRanges()).toContain('2026-12-01..2026-12-25');
    expect(data.periodDiff.value).toBeNull();
  });

  it('hides the percent instead of falling back to the whole month when the month-to-date request fails', async () => {
    mockAmounts({ amounts: { '2026-12-01..2026-12-31': 500, '2026-11-01..2026-11-25': 160 } });
    const { data } = mountData({ period: calendarMonth({ year: 2026, month: 12 }) });

    await vi.waitFor(() => {
      expect(requestedRanges()).toHaveLength(3);
      expect(data.isWidgetDataFetching.value).toBe(false);
    });

    expect(data.totalAmount.value).toBe(500);
    expect(data.periodDiff.value).toBeNull();
    expect(data.toDateAmount.value).toBeNull();
  });
});
