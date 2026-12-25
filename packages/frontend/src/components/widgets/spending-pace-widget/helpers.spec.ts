import { getCashFlow } from '@/api/stats';
import { loadTransactions } from '@/api/transactions';
import { ChartTooltipRow } from '@/components/common/charts/chart-tooltip';
import { type RecordId, TRANSACTION_TRANSFER_NATURE } from '@bt/shared/types';
import { createTestingPinia } from '@pinia/testing';
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { buildSystemExpenseTransaction, buildSystemIncomeTransaction } from '@tests/mocks';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { computed, reactive, ref } from 'vue';
import { createI18n } from 'vue-i18n';

import {
  comparisonCumulative,
  computeSpendingPace,
  formatPacePercent,
  getPayMonth,
  parseCompareMode,
  parseSpikePercent,
  spikeContributorsCount,
  spikeDays,
  splitDailyExpenses,
  toneOf,
  upcomingPlannedExpenses,
} from './helpers';
import SpendingPace from './index.vue';

const month = ({ length, perDay, firstDay = perDay }: { length: number; perDay: number; firstDay?: number }) =>
  Array.from({ length }, (_, i) => (i === 0 ? firstDay : perDay));

describe('computeSpendingPace', () => {
  it('follows the comparison shape so rent on day 1 does not inflate the forecast', () => {
    const rentMonth = month({ length: 30, perDay: 10, firstDay: 1_000 });
    const result = computeSpendingPace({
      currentMonth: month({ length: 15, perDay: 10, firstDay: 1_000 }),
      comparisonMonths: [rentMonth],
      daysInMonth: 30,
    });

    expect(result.spent).toBe(1_140);
    expect(result.comparison!.byToday).toBe(1_140);
    expect(result.comparison!.total).toBe(1_290);
    expect(result.comparison!.forecast).toBe(1_290);
    expect(result.comparison!.diffPercent).toBe(0);
    expect(result.comparison!.tone).toBe('neutral');
    expect(result.comparison!.forecastCumulative.slice(0, 14)).toEqual(Array(14).fill(null));
    expect(result.comparison!.forecastCumulative[14]).toBe(1_140);
  });

  it('repeats the last day of a shorter comparison month', () => {
    const result = computeSpendingPace({
      currentMonth: month({ length: 10, perDay: 20 }),
      comparisonMonths: [month({ length: 30, perDay: 10 })],
      daysInMonth: 31,
    });

    expect(result.comparison!.cumulative).toHaveLength(31);
    expect(result.comparison!.cumulative[29]).toBe(300);
    expect(result.comparison!.cumulative[30]).toBe(300);
    expect(result.comparison!.forecast).toBe(200 + 300 - 100);
    expect(result.comparison!.tone).toBe('over');
  });

  it('averages months of different lengths day by day', () => {
    expect(
      comparisonCumulative({
        months: [month({ length: 28, perDay: 10 }), month({ length: 31, perDay: 20 })],
        daysInMonth: 31,
      })!.slice(27),
    ).toEqual([(280 + 560) / 2, (280 + 580) / 2, (280 + 600) / 2, (280 + 620) / 2]);
  });

  it('leaves nothing to forecast on the last day', () => {
    const result = computeSpendingPace({
      currentMonth: month({ length: 31, perDay: 5 }),
      comparisonMonths: [month({ length: 31, perDay: 10 })],
      daysInMonth: 31,
    });

    expect(result.comparison!.forecast).toBe(result.spent);
    expect(result.comparison!.forecastCumulative.filter((value) => value !== null)).toEqual([155]);
    expect(result.comparison!.diffPercent).toBe(-50);
    expect(result.comparison!.tone).toBe('under');
  });

  it('returns no comparison without full months', () => {
    const result = computeSpendingPace({
      currentMonth: [5, 5],
      comparisonMonths: [],
      daysInMonth: 31,
    });

    expect(result).toEqual({ spentCumulative: [5, 10], spent: 10, comparison: null });
  });

  it('hides the percent when the comparison spent nothing', () => {
    const result = computeSpendingPace({
      currentMonth: [5],
      comparisonMonths: [month({ length: 30, perDay: 0 })],
      daysInMonth: 30,
    });

    expect(result.comparison!.diffPercent).toBeNull();
    expect(result.comparison!.tone).toBe('neutral');
  });

  it('adds pending plans to the forecast from their day on, keeping today at the actual spend', () => {
    const plannedExpenses = Array<number>(10).fill(0);
    plannedExpenses[4] = 30;
    plannedExpenses[7] = 50;
    plannedExpenses[9] = 20;
    const result = computeSpendingPace({
      currentMonth: month({ length: 5, perDay: 10 }),
      comparisonMonths: [month({ length: 10, perDay: 10 })],
      daysInMonth: 10,
      plannedExpenses,
    });

    expect(result.spent).toBe(50);
    expect(result.comparison!.total).toBe(100);
    expect(result.comparison!.forecastCumulative).toEqual([null, null, null, null, 50, 90, 100, 160, 170, 200]);
    expect(result.comparison!.forecast).toBe(200);
    expect(result.comparison!.diffPercent).toBe(100);
    expect(result.comparison!.tone).toBe('over');
  });

  it('compares actual spend on the last day of the month, leaving plans dated today out', () => {
    const result = computeSpendingPace({
      currentMonth: month({ length: 3, perDay: 10 }),
      comparisonMonths: [month({ length: 3, perDay: 10 })],
      daysInMonth: 3,
      plannedExpenses: [0, 0, 25],
    });

    expect(result.comparison!.forecastCumulative).toEqual([null, null, 30]);
    expect(result.comparison!.forecast).toBe(30);
    expect(result.comparison!.diffPercent).toBe(0);
  });

  it('ignores plans without a comparison to forecast from', () => {
    const result = computeSpendingPace({
      currentMonth: [5],
      comparisonMonths: [],
      daysInMonth: 2,
      plannedExpenses: [0, 25],
    });

    expect(result).toEqual({ spentCumulative: [5], spent: 5, comparison: null });
  });
});

describe('upcomingPlannedExpenses', () => {
  const now = new Date(2026, 9, 3);
  const day = ({ date, expenses }: { date: string; expenses: number }) => ({
    periodStart: date,
    income: 0,
    expenses,
  });

  it('returns what planned rows add per day and ignores days before today', () => {
    const result = upcomingPlannedExpenses({
      actualPeriods: [
        day({ date: '2026-10-02', expenses: 5 }),
        day({ date: '2026-10-03', expenses: 7 }),
        day({ date: '2026-10-20', expenses: 99 }),
      ],
      withPlannedPeriods: [
        day({ date: '2026-10-02', expenses: 500 }),
        day({ date: '2026-10-03', expenses: 27 }),
        day({ date: '2026-10-20', expenses: 99 }),
        day({ date: '2026-10-25', expenses: 40 }),
      ],
      now,
    });

    expect(result).toHaveLength(31);
    expect(result[1]).toBe(0);
    expect(result[2]).toBe(20);
    expect(result[19]).toBe(0);
    expect(result[24]).toBe(40);
    expect(result.reduce((sum, value) => sum + value, 0)).toBe(60);
  });

  it('follows the pay month when a payday is set', () => {
    const result = upcomingPlannedExpenses({
      actualPeriods: [],
      withPlannedPeriods: [day({ date: '2026-11-01', expenses: 15 })],
      now: new Date(2026, 9, 28),
      payday: 22,
    });

    expect(result).toHaveLength(31);
    expect(result[10]).toBe(15);
  });
});

describe('splitDailyExpenses', () => {
  const now = new Date(2026, 9, 3);
  const day = ({ date, expenses, income = 0 }: { date: string; expenses: number; income?: number }) => ({
    periodStart: date,
    income,
    expenses,
  });

  it('drops leading months without cash flow and averages what exists', () => {
    const { currentMonth, fullMonths } = splitDailyExpenses({
      periods: [
        day({ date: '2026-07-15', expenses: 0 }),
        day({ date: '2026-08-31', expenses: 0, income: 100 }),
        day({ date: '2026-09-02', expenses: 40 }),
        day({ date: '2026-10-01', expenses: 7 }),
        day({ date: '2026-10-03', expenses: 3 }),
        day({ date: '2026-10-20', expenses: 99 }),
      ],
      now,
    });

    expect(currentMonth).toEqual([7, 0, 3]);
    expect(fullMonths).toHaveLength(2);
    expect(fullMonths[0]).toHaveLength(31);
    expect(fullMonths[1]).toHaveLength(30);
    expect(fullMonths[1]![1]).toBe(40);

    const pace = computeSpendingPace({ currentMonth, comparisonMonths: fullMonths, daysInMonth: 31 });
    expect(pace.comparison!.monthsCount).toBe(2);
    expect(pace.comparison!.total).toBe(20);
  });

  it('returns no full months when history starts this month', () => {
    const { fullMonths } = splitDailyExpenses({
      periods: [day({ date: '2026-10-01', expenses: 7 })],
      now,
    });

    expect(fullMonths).toEqual([]);
  });

  it('splits by pay months when a payday is set', () => {
    const payNow = new Date(2026, 9, 28);
    const { currentMonth, fullMonths } = splitDailyExpenses({
      periods: [
        day({ date: '2026-07-22', expenses: 0, income: 100 }),
        day({ date: '2026-09-21', expenses: 5 }),
        day({ date: '2026-09-22', expenses: 40 }),
        day({ date: '2026-10-22', expenses: 7 }),
        day({ date: '2026-10-28', expenses: 3 }),
      ],
      now: payNow,
      payday: 22,
    });

    expect(currentMonth).toEqual([7, 0, 0, 0, 0, 0, 3]);
    expect(fullMonths.map((days) => days.length)).toEqual([31, 31, 30]);
    expect(fullMonths[1]![30]).toBe(5);
    expect(fullMonths[2]![0]).toBe(40);

    const { start, daysInMonth, todayIndex, daysLeft } = getPayMonth({ now: payNow, payday: 22 });
    expect([start, daysInMonth, todayIndex, daysLeft]).toEqual([new Date(2026, 9, 22), 31, 6, 24]);
  });

  it.each([
    {
      name: 'before the payday, across the year end',
      now: new Date(2027, 0, 10),
      payday: 22,
      expected: [new Date(2026, 11, 22), 31, 19, 11],
    },
    {
      name: 'a pay month starting in February',
      now: new Date(2027, 2, 5),
      payday: 28,
      expected: [new Date(2027, 1, 28), 28, 5, 22],
    },
  ])('finds the pay month $name', ({ now: payNow, payday, expected }) => {
    const { start, daysInMonth, todayIndex, daysLeft } = getPayMonth({ now: payNow, payday });
    expect([start, daysInMonth, todayIndex, daysLeft]).toEqual(expected);
  });
});

describe('formatPacePercent', () => {
  it('signs positives and rounds', () => {
    expect(formatPacePercent({ percent: 12.4 })).toBe('+12%');
    expect(formatPacePercent({ percent: -7.6 })).toBe('-8%');
    expect(formatPacePercent({ percent: -0.2 })).toBe('0%');
  });
});

describe('toneOf', () => {
  it.each([
    { diffPercent: 5, tone: 'neutral' },
    { diffPercent: -5, tone: 'neutral' },
    { diffPercent: 5.01, tone: 'over' },
    { diffPercent: -5.01, tone: 'under' },
  ])('$diffPercent% → $tone', ({ diffPercent, tone }) => {
    expect(toneOf({ diffPercent })).toBe(tone);
  });
});

describe('parseCompareMode', () => {
  it('keeps known modes and falls back to avg', () => {
    expect(parseCompareMode({ value: 'last' })).toBe('last');
    expect(parseCompareMode({ value: 'avg' })).toBe('avg');
    expect(parseCompareMode({ value: undefined })).toBe('avg');
    expect(parseCompareMode({ value: 'weekly' })).toBe('avg');
  });
});

describe('spikeDays', () => {
  const values = month({ length: 30, perDay: 10, firstDay: 1_000 });

  it('returns the days carrying at least the given share of the month', () => {
    expect(spikeDays({ values, percent: 10 })).toEqual([0]);
  });

  it('flags every day once the threshold drops below a regular day', () => {
    expect(spikeDays({ values, percent: 0.5 })).toHaveLength(30);
  });

  it('returns nothing for an all-zero month', () => {
    expect(spikeDays({ values: month({ length: 30, perDay: 0 }), percent: 10 })).toEqual([]);
  });
});

describe('parseSpikePercent', () => {
  it('reads a stored percent', () => {
    expect(parseSpikePercent({ value: '20' })).toBe(20);
  });

  it.each([undefined, null, 'abc', '0', '-5', '150', '2.5'])('falls back to the default for %s', (value) => {
    expect(parseSpikePercent({ value })).toBe(10);
  });
});

describe('spikeContributorsCount', () => {
  it('drops small purchases once the bigger ones explain the day', () => {
    expect(spikeContributorsCount({ amounts: [202, 53, 16], dayTotal: 292 })).toBe(2);
  });

  it('keeps a single purchase that carries the day', () => {
    expect(spikeContributorsCount({ amounts: [1_600, 40, 10], dayTotal: 1_650 })).toBe(1);
  });

  it('keeps every amount when they never reach the coverage', () => {
    expect(spikeContributorsCount({ amounts: [50, 40, 30], dayTotal: 500 })).toBe(3);
  });
});

vi.mock('@/api/stats', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/stats')>()),
  getCashFlow: vi.fn(),
}));
vi.mock('@/api/budget-plans', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/budget-plans')>()),
  loadBudgetPlans: async () => [],
}));
vi.mock('@/api/transactions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/transactions')>()),
  loadTransactions: vi.fn(),
}));
vi.mock('@vueuse/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@vueuse/core')>()),
  useElementSize: () => ({ width: ref(300), height: ref(100) }),
}));
vi.mock('@/composable/data-queries/payees', () => ({ usePayeeLookup: () => ({ byId: ref(new Map()) }) }));
const settingsPending = ref(false);
const settingsError = ref(false);
const settings = ref<{ savingsCategoryIds?: string[] } | undefined>({});
const refetchSettings = vi.fn();
const childUnderGroup = ref(true);
const child = { id: 'child', name: 'Child' };
vi.mock('@/composable/data-queries/user-settings', () => ({
  useUserSettings: () => ({
    data: settings,
    isPending: settingsPending,
    isError: settingsError,
    refetch: refetchSettings,
  }),
}));
vi.mock('@/stores', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/stores')>()),
  useRootStore: () => ({ isAppInitialized: ref(true) }),
  useCategoriesStore: () =>
    reactive({
      formattedCategories: computed(() => [
        { id: 'group', name: 'Group', subCategories: childUnderGroup.value ? [child] : [] },
        { id: 'other', name: 'Other', subCategories: childUnderGroup.value ? [] : [child] },
      ]),
      categoriesMap: ref({ group: { id: 'group', name: 'Group' }, child, other: { id: 'other', name: 'Other' } }),
    }),
}));

describe('Spending Pace category exclusions', () => {
  const totals = { income: 0, expenses: 0, netFlow: 0, savingsRate: 0 };
  const mountWidget = (excludedCategoryIds: string[] = []) => {
    const widget = ref({
      id: 'pace',
      widgetId: 'spending-pace',
      config: { compare: 'last', includePlanned: true, spikePercent: 15, excludedCategoryIds },
    });
    const save = vi.fn(async ({ config }) => {
      Object.assign(widget.value.config, config);
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = mount(SpendingPace, {
      global: {
        provide: { 'dashboard-widget-config': widget, 'dashboard-save-widget-config': save },
        plugins: [
          createTestingPinia({ createSpy: vi.fn }),
          [VueQueryPlugin, { queryClient }],
          createI18n({ legacy: false, locale: 'en', missingWarn: false, fallbackWarn: false }),
        ],
        stubs: {
          teleport: true,
          RouterLink: true,
          WidgetSettingsPopover: { template: '<div><slot /></div>' },
          ResponsiveDialog: { props: ['open'], template: '<div v-if="open"><slot /><slot name="footer" /></div>' },
          ScrollArea: { template: '<div><slot /></div>' },
          DesktopOnlyTooltip: { template: '<span><slot /></span>' },
          CategoryCircle: true,
          SlidingPanels: { template: '<div><slot name="main" /><slot name="spikes" /></div>' },
          InputField: true,
          ResponsiveTooltip: { template: '<span><slot /></span>' },
        },
      },
    });
    return { wrapper, widget, save };
  };

  const mockSpikeDay = (expenses: number) => {
    vi.setSystemTime(new Date(2026, 2, 5));
    vi.mocked(getCashFlow).mockResolvedValue({
      periods: [{ periodStart: '2026-02-16', periodEnd: '2026-02-16', expenses, netFlow: -expenses, income: 0 }],
      totals,
    });
  };

  const hoverSpike = async (wrapper: ReturnType<typeof mountWidget>['wrapper']) => {
    await flushPromises();
    const plot = wrapper.get('.touch-pan-y');
    vi.spyOn(plot.element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 100));
    plot.element.dispatchEvent(new PointerEvent('pointermove', { clientX: 150 }));
    await flushPromises();
  };

  const splitPurchase = ({
    categoryId,
    amount,
    splitCategoryId,
    splitAmount,
  }: {
    categoryId: string;
    amount: number;
    splitCategoryId: string;
    splitAmount: number;
  }) => {
    const transaction = buildSystemExpenseTransaction({
      categoryId: categoryId as RecordId,
      amount,
      refAmount: amount,
      note: 'Mixed purchase',
    });
    transaction.splits = [
      {
        id: 'split' as RecordId,
        transactionId: transaction.id,
        userId: transaction.userId,
        categoryId: splitCategoryId as RecordId,
        amount: splitAmount,
        refAmount: splitAmount,
        note: null,
      },
    ];
    return transaction;
  };

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.resetAllMocks();
    settingsPending.value = false;
    settingsError.value = false;
    settings.value = {};
    childUnderGroup.value = true;
  });

  it('saves just the group, shows its children on reopen and allows clearing an empty chart', async () => {
    vi.mocked(getCashFlow).mockResolvedValue({ periods: [], totals });
    const { wrapper, save } = mountWidget();
    await flushPromises();
    expect(wrapper.find('[data-testid="sp-excluded-badge"]').exists()).toBe(false);
    await wrapper.get('[data-testid="sp-exclude-categories-btn"]').trigger('click');
    await wrapper.get('[data-testid="ec-row-group"]').trigger('click');
    await wrapper.get('[data-testid="ec-save-btn"]').trigger('click');
    await flushPromises();
    expect(save).toHaveBeenCalledWith({ id: 'pace', config: { excludedCategoryIds: ['group'] } });
    expect(wrapper.get('[data-testid="sp-excluded-badge"]').text()).toBe('2');
    expect(wrapper.get('[data-testid="sp-excluded-badge"]').attributes('aria-label')).toContain('Child');
    await wrapper.get('[data-testid="sp-exclude-categories-btn"]').trigger('click');
    expect(wrapper.get('[data-testid="ec-chips"]').text()).toContain('Child');
    await wrapper.get('[data-testid="ec-clear-all"]').trigger('click');
    await wrapper.get('[data-testid="ec-save-btn"]').trigger('click');
    expect(save).toHaveBeenLastCalledWith({ id: 'pace', config: { excludedCategoryIds: [] } });
    await wrapper.get('[data-testid="sp-include-planned-switch"]').trigger('click');
    expect(save).toHaveBeenLastCalledWith({ id: 'pace', config: { includePlanned: false } });
    expect(wrapper.text()).toContain('dashboard.widgets.spendingPace.settings.spikes.title');
    wrapper.unmount();
  });

  it('shows the saved selection immediately when a child is unchecked', async () => {
    vi.mocked(getCashFlow).mockResolvedValue({ periods: [], totals });
    const { wrapper, save } = mountWidget(['group', 'other']);
    await flushPromises();
    await wrapper.get('[data-testid="sp-exclude-categories-btn"]').trigger('click');
    await wrapper.get('[data-testid="ec-row-child"]').trigger('click');
    expect(wrapper.get('[data-testid="ec-chips"]').text()).toBe('Other');
    await wrapper.get('[data-testid="ec-save-btn"]').trigger('click');
    expect(save).toHaveBeenCalledWith({ id: 'pace', config: { excludedCategoryIds: ['other'] } });
    wrapper.unmount();
  });

  it('keeps an individually excluded child after it moves to a different group', async () => {
    vi.mocked(getCashFlow).mockResolvedValue({ periods: [], totals });
    const { wrapper, save } = mountWidget();
    await flushPromises();
    await wrapper.get('[data-testid="sp-exclude-categories-btn"]').trigger('click');
    await wrapper.get('[data-testid="ec-row-child"]').trigger('click');
    await wrapper.get('[data-testid="ec-save-btn"]').trigger('click');
    await flushPromises();
    expect(save).toHaveBeenCalledWith({ id: 'pace', config: { excludedCategoryIds: ['child'] } });
    childUnderGroup.value = false;
    await wrapper.get('[data-testid="sp-exclude-categories-btn"]').trigger('click');
    expect(wrapper.get('[data-testid="ec-chips"]').text()).toBe('Child');
    expect(getCashFlow).toHaveBeenLastCalledWith(expect.objectContaining({ excludedCategoryIds: ['child'] }));
    wrapper.unmount();
  });

  it('ignores late results after switching to a saved filter', async () => {
    vi.setSystemTime(new Date(2026, 2, 5));
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof getCashFlow>>>();
    vi.mocked(getCashFlow).mockImplementation(({ excludedCategoryIds }) =>
      excludedCategoryIds ? Promise.resolve({ periods: [], totals }) : pending.promise,
    );
    const { wrapper, widget } = mountWidget();
    await flushPromises();
    expect(getCashFlow).toHaveBeenCalledTimes(2);
    widget.value.config.excludedCategoryIds = ['group'];
    await flushPromises();
    expect(wrapper.text()).toContain('dashboard.widgets.emptyState');
    pending.resolve({
      periods: [{ periodStart: '2026-03-01', periodEnd: '2026-03-01', expenses: 10, netFlow: -10, income: 0 }],
      totals,
    });
    await flushPromises();
    expect(wrapper.text()).toContain('dashboard.widgets.emptyState');
    widget.value.config.excludedCategoryIds = [];
    await flushPromises();
    expect(wrapper.find('.touch-pan-y').exists()).toBe(true);
    expect(getCashFlow).toHaveBeenCalledTimes(4);
    wrapper.unmount();
  });

  it('waits for settings and scopes daily history, plans and the same spike date to each selection', async () => {
    mockSpikeDay(10);
    settingsPending.value = true;
    vi.mocked(loadTransactions).mockResolvedValue([
      splitPurchase({ categoryId: 'other', amount: 90, splitCategoryId: 'child', splitAmount: 80 }),
    ]);
    const { wrapper, widget } = mountWidget();
    await flushPromises();
    expect(getCashFlow).not.toHaveBeenCalled();
    widget.value.config.excludedCategoryIds = ['group'];
    settingsPending.value = false;
    await hoverSpike(wrapper);

    for (const excludedCategoryIds of [['group'], ['child'], undefined]) {
      if (!excludedCategoryIds) mockSpikeDay(90);
      widget.value.config.excludedCategoryIds = excludedCategoryIds ?? [];
      await flushPromises();
      const range = {
        from: new Date(2025, 11, 1),
        to: new Date(2026, 2, 31, 23, 59, 59, 999),
        granularity: 'daily',
        excludedCategoryIds,
      };
      expect(getCashFlow).toHaveBeenCalledWith(expect.objectContaining({ ...range, excludePlanned: true }));
      expect(getCashFlow).toHaveBeenCalledWith(range);
      expect(loadTransactions).toHaveBeenCalledWith(
        expect.objectContaining({
          from: new Date(2026, 1, 16).toISOString(),
          isPlanned: false,
          offset: 0,
        }),
      );
      const [request] = vi.mocked(loadTransactions).mock.calls[0]!;
      expect(request).not.toHaveProperty('excludedCategoryIds');
      expect(request.statsOnly).toBe(true);
      expect(request).not.toHaveProperty('excludeTransfer');
      const purchase = wrapper
        .findAllComponents(ChartTooltipRow)
        .find((row) => row.props('label') === 'Mixed purchase');
      expect(purchase?.props('value')).toContain(excludedCategoryIds ? '10' : '90');
      vi.mocked(getCashFlow).mockClear();
      vi.mocked(loadTransactions).mockClear();
    }
    wrapper.unmount();
  });

  it('shows a settings failure and retries settings before requesting either series', async () => {
    settings.value = undefined;
    settingsError.value = true;
    vi.mocked(getCashFlow).mockResolvedValue({ periods: [], totals });
    const { wrapper, widget } = mountWidget();
    await flushPromises();
    expect(wrapper.text()).toContain('dashboard.widgets.spendingPace.loadFailed');
    expect(getCashFlow).not.toHaveBeenCalled();
    expect(loadTransactions).not.toHaveBeenCalled();
    await wrapper.get('button').trigger('click');
    expect(refetchSettings).toHaveBeenCalledTimes(1);
    expect(getCashFlow).not.toHaveBeenCalled();

    widget.value.config.excludedCategoryIds = ['group'];
    settings.value = {};
    settingsError.value = false;
    await flushPromises();
    expect(getCashFlow).toHaveBeenCalledTimes(2);
    for (const [params] of vi.mocked(getCashFlow).mock.calls) {
      expect(params.excludedCategoryIds).toEqual(['group']);
    }
    expect(wrapper.text()).toContain('dashboard.widgets.emptyState');
    wrapper.unmount();
  });

  it('restores a child moved out of a group saved in the menu until its new parent becomes savings', async () => {
    mockSpikeDay(100);
    vi.mocked(loadTransactions).mockResolvedValue([
      buildSystemExpenseTransaction({
        categoryId: 'child' as RecordId,
        amount: 90,
        refAmount: 90,
        note: 'Moved expense',
      }),
      buildSystemExpenseTransaction({ amount: 10, refAmount: 10, note: 'Visible expense' }),
    ]);
    const { wrapper, save } = mountWidget();
    await flushPromises();
    mockSpikeDay(10);
    await wrapper.get('[data-testid="sp-exclude-categories-btn"]').trigger('click');
    await wrapper.get('[data-testid="ec-row-group"]').trigger('click');
    await wrapper.get('[data-testid="ec-save-btn"]').trigger('click');
    expect(save).toHaveBeenCalledWith({ id: 'pace', config: { excludedCategoryIds: ['group'] } });
    await hoverSpike(wrapper);
    expect(wrapper.text()).not.toContain('Moved expense');
    expect(wrapper.text()).toContain('Visible expense');

    mockSpikeDay(100);
    childUnderGroup.value = false;
    await flushPromises();
    expect(getCashFlow).toHaveBeenCalledTimes(6);
    expect(getCashFlow).toHaveBeenLastCalledWith(expect.objectContaining({ excludedCategoryIds: ['group'] }));
    expect(loadTransactions).toHaveBeenCalledTimes(2);
    expect(wrapper.text()).toContain('Moved expense');

    mockSpikeDay(10);
    settings.value = { savingsCategoryIds: ['other'] };
    await flushPromises();
    expect(getCashFlow).toHaveBeenCalledTimes(8);
    expect(loadTransactions).toHaveBeenCalledTimes(3);
    expect(wrapper.text()).not.toContain('Moved expense');
    expect(wrapper.text()).toContain('Visible expense');
    expect(wrapper.get('[data-testid="sp-excluded-badge"]').text()).toBe('Group');
    wrapper.unmount();
  });

  it('requests statistics rows to skip hidden accounts and balance adjustments while keeping loan payments', async () => {
    mockSpikeDay(60);
    const loan = buildSystemExpenseTransaction({
      amount: 60,
      refAmount: 60,
      transferNature: TRANSACTION_TRANSFER_NATURE.transfer_to_loan,
      note: 'Loan payment',
    });
    const hidden = buildSystemExpenseTransaction({ amount: 90, refAmount: 90, note: 'Hidden account' });
    const adjustment = buildSystemExpenseTransaction({ amount: 80, refAmount: 80, note: 'Balance adjustment' });
    vi.mocked(loadTransactions).mockImplementation(async ({ statsOnly, excludeTransfer }) => [
      ...(statsOnly ? [] : [hidden, adjustment]),
      ...(excludeTransfer ? [] : [loan]),
    ]);
    const { wrapper } = mountWidget();
    await hoverSpike(wrapper);
    expect(loadTransactions).toHaveBeenCalledWith(expect.objectContaining({ statsOnly: true, isPlanned: false }));
    expect(wrapper.text()).toContain('Loan payment');
    expect(wrapper.text()).not.toContain('Hidden account');
    expect(wrapper.text()).not.toContain('Balance adjustment');
    wrapper.unmount();
  });

  it.each([
    {
      reason: 'loan principal',
      flags: { countPrincipalAsSpending: false, transferNature: TRANSACTION_TRANSFER_NATURE.transfer_to_loan },
    },
    { reason: 'a refund', flags: { refundLinked: true } },
  ])('keeps the chart but hides a gross breakdown that disagrees with cash flow after $reason', async ({ flags }) => {
    mockSpikeDay(30);
    vi.mocked(loadTransactions).mockResolvedValue([
      buildSystemExpenseTransaction({ amount: 100, refAmount: 100, note: 'Gross charge', ...flags }),
    ]);
    const { wrapper } = mountWidget();
    await hoverSpike(wrapper);
    expect(loadTransactions).toHaveBeenCalledTimes(1);
    expect(wrapper.text()).not.toContain('Gross charge');
    expect(wrapper.text()).not.toContain('dashboard.widgets.spendingPace.tooltip.spikeFrom');
    expect(wrapper.findAllComponents(ChartTooltipRow).some((row) => row.props('value')?.includes('30'))).toBe(true);
    wrapper.unmount();
  });

  it.each([
    { reason: 'a refund link', flags: { refundLinked: true } },
    { reason: 'a refunded amount', flags: { refundedAmount: 70 } },
  ])('hides the breakdown with refund evidence from $reason even when gross spending matches', async ({ flags }) => {
    // A 70 refund and 70 in uncategorized spending leave the daily total equal to the gross purchase.
    mockSpikeDay(100);
    vi.mocked(loadTransactions).mockResolvedValue([
      buildSystemExpenseTransaction({ amount: 100, refAmount: 100, note: 'Gross purchase', ...flags }),
    ]);
    const { wrapper } = mountWidget();
    await hoverSpike(wrapper);
    expect(wrapper.text()).not.toContain('Gross purchase');
    expect(wrapper.text()).not.toContain('dashboard.widgets.spendingPace.tooltip.spikeFrom');
    expect(wrapper.findAllComponents(ChartTooltipRow).some((row) => row.props('value')?.includes('100'))).toBe(true);
    expect(loadTransactions).toHaveBeenCalledWith(expect.objectContaining({ includeRefundedAmount: true }));
    wrapper.unmount();
  });

  it('detects a refund posted on the spike day for an older purchase', async () => {
    mockSpikeDay(100);
    const purchase = buildSystemExpenseTransaction({ amount: 100, refAmount: 100, note: 'Current purchase' });
    const refund = buildSystemIncomeTransaction({ amount: 70, refAmount: 70, refundLinked: true });
    vi.mocked(loadTransactions).mockImplementation(async ({ transactionType }) =>
      [purchase, refund].filter((row) => !transactionType || row.transactionType === transactionType),
    );
    const { wrapper } = mountWidget();
    await hoverSpike(wrapper);
    expect(loadTransactions).toHaveBeenCalledTimes(1);
    expect(wrapper.text()).not.toContain('dashboard.widgets.spendingPace.tooltip.spikeFrom');
    expect(wrapper.findAllComponents(ChartTooltipRow).some((row) => row.props('value')?.includes('100'))).toBe(true);
    wrapper.unmount();
  });

  it('ignores ordinary income and keeps a purchase with zero refunded amount', async () => {
    mockSpikeDay(100);
    vi.mocked(loadTransactions).mockResolvedValue([
      buildSystemIncomeTransaction({ amount: 200, refAmount: 200, note: 'Ordinary income' }),
      buildSystemExpenseTransaction({ amount: 100, refAmount: 100, refundedAmount: 0, note: 'Current purchase' }),
    ]);
    const { wrapper } = mountWidget();
    await hoverSpike(wrapper);
    expect(wrapper.text()).toContain('Current purchase');
    expect(wrapper.text()).not.toContain('Ordinary income');
    wrapper.unmount();
  });

  it('hides the breakdown when omitted principal and uncategorized spending cancel out', async () => {
    // Cash flow counts 30 in interest and 70 in uncategorized spending. The list only returns the gross loan payment.
    mockSpikeDay(100);
    vi.mocked(loadTransactions).mockResolvedValue([
      buildSystemExpenseTransaction({
        amount: 100,
        refAmount: 100,
        countPrincipalAsSpending: false,
        transferNature: TRANSACTION_TRANSFER_NATURE.transfer_to_loan,
        note: 'Gross loan payment',
      }),
    ]);
    const { wrapper } = mountWidget();
    await hoverSpike(wrapper);
    expect(loadTransactions).toHaveBeenCalledTimes(1);
    expect(wrapper.text()).not.toContain('Gross loan payment');
    expect(wrapper.text()).not.toContain('dashboard.widgets.spendingPace.tooltip.spikeFrom');
    expect(wrapper.findAllComponents(ChartTooltipRow).some((row) => row.props('value')?.includes('100'))).toBe(true);
    wrapper.unmount();
  });

  it('keeps the breakdown when the entire loan payment is in an excluded category', async () => {
    mockSpikeDay(40);
    vi.mocked(loadTransactions).mockResolvedValue([
      buildSystemExpenseTransaction({
        categoryId: 'child' as RecordId,
        amount: 100,
        refAmount: 100,
        countPrincipalAsSpending: false,
        transferNature: TRANSACTION_TRANSFER_NATURE.transfer_to_loan,
      }),
      buildSystemExpenseTransaction({ amount: 40, refAmount: 40, note: 'Visible expense' }),
    ]);
    const { wrapper } = mountWidget(['group']);
    await hoverSpike(wrapper);
    expect(wrapper.text()).toContain('Visible expense');
    wrapper.unmount();
  });

  it('ranks visible shares across pages and uses the visible split label when the main category is savings', async () => {
    mockSpikeDay(154);
    settings.value = { savingsCategoryIds: ['group'] };
    const hidden = buildSystemExpenseTransaction({
      categoryId: 'child' as RecordId,
      amount: 40,
      refAmount: 40,
      note: 'Savings only',
    });
    const first = [
      splitPurchase({ categoryId: 'child', amount: 400, splitCategoryId: 'other', splitAmount: 38 }),
      splitPurchase({ categoryId: 'other', amount: 300, splitCategoryId: 'child', splitAmount: 263 }),
      hidden,
      buildSystemExpenseTransaction({ amount: 40, refAmount: 40, note: 'Fourth purchase' }),
    ];
    const later = buildSystemExpenseTransaction({ amount: 39, refAmount: 39, note: 'Next page' });
    vi.mocked(loadTransactions)
      .mockImplementationOnce(async ({ limit }) => [
        ...first,
        ...Array.from({ length: limit! - first.length }, () => hidden),
      ])
      .mockResolvedValueOnce([later]);
    const { wrapper } = mountWidget();
    await hoverSpike(wrapper);

    const calls = vi.mocked(loadTransactions).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[1]![0].offset).toBe(calls[0]![0].limit);
    const rows = wrapper.findAllComponents(ChartTooltipRow).filter((row) => row.props('valueClass'));
    expect(rows.map((row) => row.props('label'))).toEqual(['Fourth purchase', 'Next page', 'Other']);
    expect(rows.map((row) => row.props('value'))).toEqual([
      expect.stringContaining('40'),
      expect.stringContaining('39'),
      expect.stringContaining('38'),
    ]);
    wrapper.unmount();
  });
});
