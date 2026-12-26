import FitAmount from '@/components/common/fit-amount.vue';
import ResponsivePopover from '@/components/common/responsive-popover.vue';
import { ensureChunkLoaded } from '@/i18n';
import { areAmountsHidden, maskAmountText } from '@/js/helpers/formatters';
import QuickAddSubscriptionDialog from '@/pages/planned/subscriptions/components/quick-add-subscription-dialog.vue';
import { type VueWrapper, mount } from '@vue/test-utils';
import { parseISO } from 'date-fns';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, ref } from 'vue';
import { createI18n } from 'vue-i18n';

import CashFlowWidget from './index.vue';
import ProjectedCashFlow from './projected-cash-flow.vue';

const { setIncludeRecurring, state } = vi.hoisted(() => ({
  setIncludeRecurring: vi.fn(),
  state: { includeRecurring: true, estimate: null as { from: Date; to: Date; income: number } | null },
}));

vi.mock('@/composable/formatters', () => ({
  useFormatCurrency: () => ({
    baseCurrencyDecimals: 2,
    formatBaseCurrency: (amount: number) => maskAmountText({ text: `$${amount}` }),
    formatCompactBaseCurrency: ({ amount }: { amount: number }) => maskAmountText({ text: `$${amount}` }),
  }),
}));
vi.mock('@/components/common/category-exclusions/use-category-exclusions-config', async () => {
  const { ref } = await import('vue');
  return { useCategoryExclusionsConfig: () => ({ excludedCategoryIds: ref([]) }) };
});
vi.mock('@/components/widgets/use-include-planned-config', () => ({
  useWidgetConfigFlag: () => ({ isOn: true }),
  useScheduledConfig: () => ({
    includePlanned: ref(false),
    includeRecurring: ref(state.includeRecurring),
    setIncludeRecurring,
    isSaving: false,
  }),
}));
vi.mock('@/i18n', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/i18n')>()),
  ensureChunkLoaded: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('./use-cash-flow-data', async () => {
  const { computed, ref } = await import('vue');
  return {
    useCashFlowData: () => ({
      currentTotals: ref(totals({ income: 100, expenses: 150 })),
      prevNetFlow: ref(50),
      comparison: ref({ current: { ...JULY, netFlow: -50 }, previous: { ...JULY, netFlow: 50 } }),
      usesElapsedDays: ref(false),
      trailingSavingsRate: ref(30),
      trendPeriods: ref([{ ...JULY, isCurrent: true }]),
      unionPeriods: ref([]),
      hasCurrentData: ref(true),
      hasPrevData: ref(true),
      canProject: ref(true),
      upcoming: ref({ income: 200, expenses: 50 }),
      isUpcomingError: ref(false),
      isUpcomingUnavailable: ref(false),
      estimateRange: ref(null),
    }),
    useRemainingIncomeEstimate: ({ isEnabled }: { isEnabled: () => boolean }) =>
      computed(() => (isEnabled() ? state.estimate : null)),
  };
});
vi.mock('@/pages/planned/subscriptions/components/quick-add-subscription-dialog.vue', () => ({
  __esModule: true,
  default: { props: ['open', 'prefill'], render: () => null },
}));
vi.mock('@/components/lib/ui/tooltip', async (importOriginal) => {
  const { defineComponent } = await import('vue');
  return {
    ...(await importOriginal<typeof import('@/components/lib/ui/tooltip')>()),
    DesktopOnlyTooltip: defineComponent({
      setup:
        (_, { slots }) =>
        () =>
          slots.default?.(),
    }),
  };
});
// Renders the trigger and the content inline, so both can be read without a real popover.
vi.mock('@/components/common/responsive-popover.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      props: { open: Boolean, title: { type: String, required: true } },
      emits: ['update:open'],
      setup:
        (_, { slots }) =>
        () =>
          h('div', [slots.trigger?.(), slots.default?.()]),
    }),
  };
});

const i18n = createI18n({
  legacy: false,
  locale: 'en',
  missingWarn: false,
  fallbackWarn: false,
  messages: {
    en: {
      dashboard: {
        widgets: {
          cashFlow: {
            includesWhatIf: 'what-if {amount}',
            noUpcomingIncome: 'no upcoming income',
            recurringOff: 'Recurring transactions are off.',
            upcomingSummary: '{income} in, {bills} out',
            estimateUse: 'use {amount}',
            estimateSource: '{from} to {to}',
          },
        },
      },
    },
  },
});

const totals = ({ income, expenses }: { income: number; expenses: number }) => ({
  income,
  expenses,
  netFlow: income - expenses,
  savingsRate: 0,
});

const JULY = { from: parseISO('2026-07-01'), to: parseISO('2026-07-31') };

let wrapper: VueWrapper;
const mountProjection = (props: Partial<InstanceType<typeof ProjectedCashFlow>['$props']> = {}) => {
  wrapper = mount(ProjectedCashFlow, {
    props: {
      period: JULY,
      posted: totals({ income: 100, expenses: 700 }),
      upcoming: { income: 0, expenses: 50 },
      hasError: false,
      estimateRange: null,
      excludedCategoryIds: [],
      ...props,
    },
    global: { plugins: [i18n] },
  });
};

const byId = (id: string) => wrapper.find(`[data-testid="${id}"]`);
/** FitAmount also renders hidden measuring copies, so read the figure it is given. */
const projectedNet = () => wrapper.findComponent(FitAmount).props('value');
const enterPay = async ({ amount }: { amount: string }) => {
  await byId('cf-what-if-form').find('input').setValue(amount);
  await byId('cf-what-if-form').trigger('submit');
};

beforeEach(() => {
  state.includeRecurring = true;
  state.estimate = null;
  setIncludeRecurring.mockReset();
});

afterEach(() => {
  wrapper.unmount();
  areAmountsHidden.value = false;
});

it('switches the whole widget, including the trend and extra pay, without changing historical savings', async () => {
  wrapper = mount(CashFlowWidget, {
    props: { selectedPeriod: JULY },
    global: {
      plugins: [i18n],
      stubs: {
        WidgetWrapper: { template: '<div><slot /></div>' },
        BudgetClosingBalance: { template: '<span data-testid="budget-scenario" />' },
        ResponsiveTooltip: { template: '<div><slot /><slot name="content" /></div>' },
      },
    },
  });
  await wrapper.get('[data-value="recorded"]').trigger('click');
  expect(byId('cf-income').text()).toContain('$100');
  expect(byId('cf-expenses').text()).toContain('$150');
  expect(byId('cf-savings-rate').text()).toBe('-50%');
  expect(byId('cf-trend-net').text()).toBe('$-50');
  await wrapper.get('[data-value="projected"]').trigger('click');
  expect(byId('cf-income').text()).toContain('$300');
  expect(byId('budget-scenario').exists()).toBe(true);
  expect(byId('cf-expenses').text()).toContain('$200');
  expect(byId('cf-savings-rate').text()).toBe('33%');
  expect(byId('cf-trend-net').text()).toBe('$100');
  await enterPay({ amount: '300' });
  expect(byId('cf-income').text()).toContain('$400');
  expect(byId('budget-scenario').exists()).toBe(false);
  expect(byId('cf-savings-rate').text()).toBe('50%');
  expect(byId('cf-trend-net').text()).toBe('$200');
  expect(byId('cf-trailing-savings').text()).toBe('30%');
  await wrapper.get('[data-value="recorded"]').trigger('click');
  expect(byId('cf-trend-net').text()).toBe('$-50');
  expect(byId('cf-trailing-savings').text()).toBe('30%');
});

describe('ProjectedCashFlow', () => {
  it('adds only the extra income above scheduled income', async () => {
    mountProjection({ upcoming: { income: 800, expenses: 50 } });

    expect(projectedNet()).toBe(150);
    expect(byId('cf-projection-caption').text()).toBe('$800 in, $50 out');
    expect(byId('cf-upcoming-bills').text()).toBe('$-50');
    await enterPay({ amount: '1000' });
    expect(byId('cf-what-if-amount').text()).toBe('$200');
    expect(projectedNet()).toBe(350);
  });

  it('labels an entered amount as a what-if and shrinks it as income posts', async () => {
    mountProjection();
    expect(projectedNet()).toBe(-650);
    expect(byId('cf-projection-caption').text()).toBe('no upcoming income');

    await enterPay({ amount: '500' });
    expect(projectedNet()).toBe(-150);
    expect(byId('cf-projection-caption').text()).toBe('what-if $500');
    expect(byId('cf-upcoming-income').text()).toBe('$0');

    await wrapper.setProps({ posted: totals({ income: 300, expenses: 700 }) });
    expect(byId('cf-what-if-amount').text()).toBe('$300');
    expect(projectedNet()).toBe(-150);

    await byId('cf-what-if-clear').trigger('click');
    expect(projectedNet()).toBe(-450);
  });

  it('reduces a preview as income is scheduled and forgets it when covered or the period changes', async () => {
    mountProjection();
    await enterPay({ amount: '500' });

    await wrapper.setProps({ upcoming: { income: 400, expenses: 50 } });
    expect(projectedNet()).toBe(-150);
    expect(byId('cf-what-if-amount').text()).toBe('$100');
    await wrapper.setProps({ upcoming: { income: 500, expenses: 50 } });
    expect(projectedNet()).toBe(-150);
    expect(byId('cf-what-if-amount').exists()).toBe(false);

    await wrapper.setProps({ upcoming: { income: 0, expenses: 50 } });
    expect(byId('cf-what-if-form').exists()).toBe(true);
    expect(projectedNet()).toBe(-650);
    await enterPay({ amount: '500' });
    await wrapper.setProps({
      upcoming: { income: 0, expenses: 50 },
      period: { from: parseISO('2026-08-01'), to: parseISO('2026-08-31') },
    });
    expect(projectedNet()).toBe(-650);
  });

  it('applies the previous period estimate only when picked', async () => {
    state.estimate = { from: parseISO('2026-06-15'), to: parseISO('2026-06-30'), income: 420 };
    mountProjection();
    wrapper.findComponent(ResponsivePopover).vm.$emit('update:open', true);
    await nextTick();

    expect(projectedNet()).toBe(-650);
    expect(byId('cf-what-if-form').text()).toContain('Jun 15 to Jun 30');
    await byId('cf-use-estimate').trigger('click');
    expect(projectedNet()).toBe(-230);
  });

  it('masks every amount and writes none of them to storage', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    mountProjection();
    await enterPay({ amount: '500' });
    expect(setItem.mock.calls.some((args) => args.join().includes('500'))).toBe(false);
    setItem.mockRestore();

    areAmountsHidden.value = true;
    await nextTick();
    expect(wrapper.text()).toContain('••••');
    expect(wrapper.text()).not.toMatch(/\d/);
  });

  it('clears an unfinished pay entry when amounts are hidden', async () => {
    mountProjection();
    await byId('cf-what-if-form').find('input').setValue('537');
    areAmountsHidden.value = true;
    await nextTick();
    expect(wrapper.find('input').exists()).toBe(false);
    areAmountsHidden.value = false;
    await nextTick();
    expect(wrapper.get('input').element.value).toBe('');
  });

  it('opens the recurring payment dialog set to income', async () => {
    mountProjection();
    await byId('cf-set-up-income').trigger('click');

    await vi.waitFor(() =>
      expect(wrapper.findComponent(QuickAddSubscriptionDialog).props()).toMatchObject({
        open: true,
        prefill: { transactionType: 'income' },
      }),
    );
    expect(ensureChunkLoaded).toHaveBeenCalledWith('pages/planned');
  });

  it('says when recurring payments are off and turns them on', async () => {
    state.includeRecurring = false;
    mountProjection();
    expect(byId('cf-projection-caption').text()).toContain('Recurring transactions are off.');
    await byId('cf-projection-include-recurring').trigger('click');
    expect(setIncludeRecurring).toHaveBeenCalledWith({ value: true });
  });

  it('shows no figure while loading, and offers a retry after a failure', async () => {
    mountProjection({ upcoming: null });
    expect(byId('cf-projected-net').exists()).toBe(false);

    await wrapper.setProps({ hasError: true });
    await byId('cf-projection-retry').trigger('click');
    expect(wrapper.emitted('retry')).toHaveLength(1);
  });
});
