import { loadBudgetPlan, loadBudgetPlanPeriodView, loadBudgetPlanPeriods, loadBudgetPlans } from '@/api/budget-plans';
import type { FormattedCategory } from '@/common/types';
import { areAmountsHidden } from '@/js/helpers/formatters';
import {
  ACCOUNT_CATEGORIES,
  ACCOUNT_STATUSES,
  type AccountModel,
  type BudgetPlanDetails,
  type BudgetPlanModel,
  type BudgetPlanPeriodView,
} from '@bt/shared/types';
import { createTestingPinia } from '@pinia/testing';
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { RouterLinkStub, flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reactive, ref } from 'vue';
import { createI18n } from 'vue-i18n';

import BudgetReference from './budget-reference.vue';
import { budgetLinesInScope, compareWithBudget, isPayMonthPeriod } from './helpers';

const category = ({ id, children = [] }: { id: string; children?: FormattedCategory[] }) =>
  ({ id, name: id, subCategories: children }) as unknown as FormattedCategory;

const categories = [
  category({ id: 'food', children: [category({ id: 'groceries' }), category({ id: 'coffee' })] }),
  category({ id: 'transport' }),
  category({ id: 'vacation', children: [category({ id: 'flights' })] }),
];

type Line = Parameters<typeof compareWithBudget>[0]['view']['lines'][number];

const budgetLine = ({
  lineId,
  categoryIds = [lineId],
  assigned,
  spent = 0,
  carriedIn = 0,
  autoAssigned = 0,
  pace = { basis: 'even', expectedPercent: 50 },
}: {
  lineId: string;
  categoryIds?: string[];
  assigned: number;
  spent?: number;
  carriedIn?: number;
  autoAssigned?: number;
  pace?: Line['pace'];
}): Line => ({
  lineId,
  carryPolicy: 'none',
  goal: null,
  categoryIds,
  assigned,
  autoAssigned,
  carriedIn,
  activity: -spent,
  available: carriedIn + assigned + autoAssigned - spent,
  pace,
});

const account = ({ id, ...overrides }: { id: string } & Partial<Omit<AccountModel, 'id'>>) =>
  ({
    id,
    status: ACCOUNT_STATUSES.active,
    accountCategory: ACCOUNT_CATEGORIES.currentAccount,
    excludeFromStats: false,
    ...overrides,
  }) as AccountModel;

const payMonthStart = new Date(2026, 2, 1);
const march = { startDate: '2026-03-01', endDate: '2026-04-01' };
const everydayLines = [
  budgetLine({ lineId: 'food', assigned: 400, spent: 150.1 }),
  budgetLine({ lineId: 'transport', assigned: 100, spent: 50.2 }),
];
const vacationLine = budgetLine({ lineId: 'vacation', assigned: 200, carriedIn: 1_000, spent: 900 });

type CompareParams = Parameters<typeof compareWithBudget>[0];

const compare = ({ lines = everydayLines, ...overrides }: Partial<CompareParams> & { lines?: Line[] } = {}) =>
  compareWithBudget({
    view: { period: march, lines },
    planAccountIds: ['checking'],
    accounts: [account({ id: 'checking' })],
    categories,
    hiddenCategoryIds: [],
    payMonthStart,
    spent: 200.3,
    decimals: 2,
    ...overrides,
  });

describe('isPayMonthPeriod', () => {
  it.each([
    { name: 'the calendar month', period: march, start: payMonthStart, expected: true },
    {
      name: 'a payday month across the year end',
      period: { startDate: '2026-12-15', endDate: '2027-01-15' },
      start: new Date(2026, 11, 15),
      expected: true,
    },
    { name: 'a different payday', period: march, start: new Date(2026, 2, 15), expected: false },
    {
      name: 'a half month',
      period: { startDate: '2026-03-01', endDate: '2026-03-16' },
      start: payMonthStart,
      expected: false,
    },
  ])('checks both ends against $name', ({ period, start, expected }) => {
    expect(isPayMonthPeriod({ period, start })).toBe(expected);
  });
});

describe('budgetLinesInScope', () => {
  const idsInScope = ({ lines, hidden }: { lines: Line[]; hidden: string[] }) =>
    budgetLinesInScope({ lines, categories, hiddenCategoryIds: hidden })?.map((line) => line.lineId) ?? null;

  it('drops a line the chart hides with its whole subtree', () => {
    expect(idsInScope({ lines: [...everydayLines, vacationLine], hidden: ['vacation', 'flights'] })).toEqual([
      'food',
      'transport',
    ]);
  });

  it('refuses a line with only a subcategory hidden', () => {
    expect(idsInScope({ lines: everydayLines, hidden: ['coffee'] })).toBeNull();
  });

  it('gives a nested category to its nearest line', () => {
    const lines = [...everydayLines, budgetLine({ lineId: 'coffee', assigned: 20 })];
    expect(idsInScope({ lines, hidden: ['coffee'] })).toEqual(['food', 'transport']);
  });
});

describe('compareWithBudget', () => {
  it('sums the shown lines and their pace', () => {
    expect(compare()).toEqual({ left: 299.7, funded: 500, expectedByToday: 250, state: 'ok' });
  });

  it('leaves a hidden annual fund out of every figure', () => {
    expect(compare({ lines: [...everydayLines, vacationLine], hiddenCategoryIds: ['vacation', 'flights'] })).toEqual(
      compare(),
    );
  });

  it('never treats a visible annual balance as an everyday spending allowance', () => {
    const annual: Line = {
      ...budgetLine({ lineId: 'vacation', assigned: 100, carriedIn: 1000 }),
      carryPolicy: 'signed',
      goal: { frequency: 'yearly' } as Line['goal'],
    };
    expect(compare({ lines: [...everydayLines, annual] })?.funded).toBe(500);
    const afterTrip = { ...annual, activity: -900, available: 200 };
    expect(compare({ lines: [...everydayLines, afterTrip], spent: 1100.3 })).toBeNull();
  });

  it('reports overspending and spending ahead of the pace', () => {
    expect(compare({ lines: [budgetLine({ lineId: 'food', assigned: 150, spent: 200 })], spent: 200 })).toMatchObject({
      left: -50,
      funded: 150,
      state: 'over',
    });
    expect(compare({ lines: [budgetLine({ lineId: 'food', assigned: 250, spent: 200 })], spent: 200 })).toMatchObject({
      left: 50,
      expectedByToday: 125,
      state: 'ahead',
    });
  });

  it.each([
    {
      name: 'a funded line has no pace',
      line: budgetLine({ lineId: 'food', assigned: 300, spent: 200, pace: null }),
      expected: { left: 100, funded: 300 },
    },
    {
      name: 'a deficit was carried in',
      line: budgetLine({ lineId: 'food', assigned: 300, carriedIn: -50, spent: 200 }),
      expected: { left: 50, funded: 250 },
    },
    {
      name: 'overspending was covered automatically',
      line: budgetLine({ lineId: 'food', assigned: 150, autoAssigned: 50, spent: 200, pace: null }),
      expected: { left: 0, funded: 200 },
    },
  ])('keeps the amounts but not the pace when $name', ({ line, expected }) => {
    expect(compare({ lines: [line], spent: 200 })).toEqual({ ...expected, expectedByToday: null, state: null });
  });

  it.each<{ name: string; overrides: Parameters<typeof compare>[0] }>([
    { name: 'the pay month differs', overrides: { payMonthStart: new Date(2026, 2, 15) } },
    { name: 'the chart has spending the lines do not', overrides: { spent: 200.31 } },
    { name: 'a line is partly hidden', overrides: { hiddenCategoryIds: ['coffee'] } },
    {
      name: 'the chart shows the annual fund but its spending is not there',
      overrides: { lines: [...everydayLines, vacationLine] },
    },
    { name: 'every line is hidden', overrides: { hiddenCategoryIds: ['food', 'groceries', 'coffee', 'transport'] } },
    { name: 'the plan has no lines', overrides: { lines: [], spent: 0 } },
    { name: 'nothing is assigned', overrides: { lines: [budgetLine({ lineId: 'food', assigned: 0 })], spent: 0 } },
    {
      name: 'refunds exceed spending',
      overrides: { lines: [budgetLine({ lineId: 'food', assigned: 100, spent: -20 })], spent: -20 },
    },
    {
      name: 'an account is outside the plan',
      overrides: { accounts: [account({ id: 'checking' }), account({ id: 'card' })] },
    },
    { name: 'there are no accounts to check', overrides: { accounts: [] } },
  ])('returns null when $name', ({ overrides }) => {
    expect(compare(overrides)).toBeNull();
  });

  it('ignores accounts the chart skips, archived ones and ones a budget cannot hold', () => {
    const accounts = [
      account({ id: 'checking' }),
      account({ id: 'untracked', excludeFromStats: true }),
      account({ id: 'old', status: ACCOUNT_STATUSES.archived }),
      account({ id: 'loan', accountCategory: ACCOUNT_CATEGORIES.loan }),
    ];
    expect(compare({ accounts })).toEqual(compare());
  });
});

vi.mock('@/api/budget-plans', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/budget-plans')>()),
  loadBudgetPlans: vi.fn(),
  loadBudgetPlan: vi.fn(),
  loadBudgetPlanPeriods: vi.fn(),
  loadBudgetPlanPeriodView: vi.fn(),
}));
vi.mock('@/lib/sentry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/sentry')>()),
  captureException: vi.fn(),
}));
const storeAccounts = ref<AccountModel[]>([]);
vi.mock('@/stores', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/stores')>()),
  useAccountsStore: () =>
    reactive({ accounts: storeAccounts, isAccountsFetched: ref(true), isAccountsError: ref(false) }),
  useCategoriesStore: () => reactive({ formattedCategories: ref(categories) }),
  useCurrenciesStore: () => reactive({ baseCurrency: ref({ currency: { code: 'USD' } }) }),
}));

describe('BudgetReference', () => {
  const plan = { id: 'plan', currencyCode: 'USD', deletedAt: null } as unknown as BudgetPlanModel;
  const period = { id: 'march', ...march, isCurrent: true, carryReset: false, note: null };

  const mountReference = async (props: Partial<InstanceType<typeof BudgetReference>['$props']> = {}) => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = mount(BudgetReference, {
      props: {
        payMonthStart,
        spent: 200.3,
        hiddenCategoryIds: ['vacation', 'flights'],
        isSpentFetching: false,
        compact: false,
        ...props,
      },
      global: {
        plugins: [
          createTestingPinia({ createSpy: vi.fn }),
          [VueQueryPlugin, { queryClient }],
          createI18n({
            legacy: false,
            locale: 'en',
            messages: {
              en: {
                dashboard: {
                  widgets: {
                    spendingPace: {
                      budget: {
                        left: '{amount} left of {total}',
                        over: '{amount} over {total}',
                        byToday: 'pace {amount}',
                        notComparable: 'not comparable',
                        view: 'view budget',
                      },
                    },
                  },
                },
              },
            },
          }),
        ],
        stubs: { RouterLink: RouterLinkStub },
      },
    });
    await flushPromises();
    return wrapper;
  };

  beforeEach(() => {
    storeAccounts.value = [account({ id: 'checking' })];
    vi.mocked(loadBudgetPlans).mockResolvedValue([plan]);
    vi.mocked(loadBudgetPlan).mockResolvedValue({
      plan,
      accountIds: ['checking'],
      lines: [],
    } satisfies BudgetPlanDetails);
    vi.mocked(loadBudgetPlanPeriods).mockResolvedValue([period]);
    vi.mocked(loadBudgetPlanPeriodView).mockResolvedValue({
      period,
      lines: [...everydayLines, vacationLine],
    } as unknown as BudgetPlanPeriodView);
  });

  afterEach(() => {
    areAmountsHidden.value = false;
    vi.resetAllMocks();
  });

  it('shows the everyday budget and links to the plan', async () => {
    const wrapper = await mountReference();
    const text = wrapper.get('[data-testid="sp-budget-comparison"]').text();
    expect(text).toContain('$300 left of $500');
    expect(text).toContain('pace $250');
    expect(wrapper.getComponent(RouterLinkStub).props('to')).toMatchObject({ params: { planId: 'plan' } });
    wrapper.unmount();
  });

  it('keeps only the amount left in the short layout', async () => {
    const wrapper = await mountReference({ compact: true });
    expect(wrapper.text()).toContain('$300 left of $500');
    expect(wrapper.text()).not.toContain('pace');
    wrapper.unmount();
  });

  it('masks every amount while amounts are hidden', async () => {
    areAmountsHidden.value = true;
    const wrapper = await mountReference();
    expect(wrapper.text()).toContain('•••• left of ••••');
    expect(wrapper.text()).not.toMatch(/\d/);
    wrapper.unmount();
  });

  it.each([
    { name: 'the totals differ', arrange: () => {}, props: { spent: 250 } },
    { name: 'no budget period matches', arrange: () => {}, props: { payMonthStart: new Date(2026, 2, 15) } },
    {
      name: 'the plan is in another currency',
      arrange: () =>
        vi
          .mocked(loadBudgetPlan)
          .mockResolvedValue({ plan: { ...plan, currencyCode: 'EUR' }, accountIds: ['checking'], lines: [] }),
      props: {},
    },
    {
      name: 'the budget fails to load',
      arrange: () => vi.mocked(loadBudgetPlanPeriodView).mockRejectedValue(new Error('offline')),
      props: {},
    },
  ])('shows a link without figures when $name', async ({ arrange, props }) => {
    arrange();
    const wrapper = await mountReference(props);
    expect(wrapper.get('[data-testid="sp-budget-link"]').text()).toBe('view budget');
    expect(wrapper.text()).not.toMatch(/\d/);
    wrapper.unmount();
  });

  it('waits for the chart to refetch before calling the budget not comparable', async () => {
    const wrapper = await mountReference({ spent: 250, isSpentFetching: true });
    expect(wrapper.find('[data-testid="sp-budget"]').text()).toBe('');
    await wrapper.setProps({ isSpentFetching: false });
    expect(wrapper.find('[data-testid="sp-budget-link"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it('withholds matching cached figures until spending has refreshed', async () => {
    const wrapper = await mountReference({ isSpentFetching: true });
    expect(wrapper.find('[data-testid="sp-budget-comparison"]').exists()).toBe(false);
    await wrapper.setProps({ isSpentFetching: false });
    expect(wrapper.get('[data-testid="sp-budget-comparison"]').text()).toContain('$300 left of $500');
    wrapper.unmount();
  });

  it('renders nothing without an active plan', async () => {
    vi.mocked(loadBudgetPlans).mockResolvedValue([{ ...plan, deletedAt: '2026-03-01T00:00:00.000Z' }]);
    const wrapper = await mountReference();
    expect(wrapper.find('[data-testid="sp-budget"]').exists()).toBe(false);
    expect(loadBudgetPlanPeriods).not.toHaveBeenCalled();
    wrapper.unmount();
  });
});
