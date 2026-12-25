import {
  ACCOUNT_CATEGORIES,
  ACCOUNT_STATUSES,
  type AccountModel,
  type RecordId,
  type PlannedSummaryEntry,
  SORT_DIRECTIONS,
  TRANSACTION_TYPES,
  type TransactionModel,
} from '@bt/shared/types';
import { flushPromises, shallowMount } from '@vue/test-utils';
import { addDays, format, startOfDay } from 'date-fns';
import { type Ref, ref } from 'vue';

const plannedEntries = ref<PlannedSummaryEntry[]>([]);
const storeAccounts = ref<AccountModel[]>([]);

vi.mock('@/api/transactions', () => ({ loadPlannedSummary: vi.fn(), loadTransactions: vi.fn() }));
vi.mock('@/composable/use-date-locale', () => ({ useDateLocale: () => ({ format: () => '' }) }));
vi.mock('@/stores/user', () => ({ useUserStore: () => ({ isUserExists: ref(true) }) }));
vi.mock('pinia', async (importOriginal) => ({
  ...(await importOriginal<typeof import('pinia')>()),
  storeToRefs: (store: unknown) => store,
}));
vi.mock('@/stores', () => ({
  useAccountsStore: () => ({ accounts: storeAccounts }),
  useCurrenciesStore: () => ({ baseCurrency: ref(undefined) }),
}));
vi.mock('@/composable', () => ({
  useFormatCurrency: () => ({ formatBaseCurrency: String, getCurrencySymbol: () => '$' }),
}));
vi.mock('@/api/subscriptions', () => ({ loadSubscriptionOccurrences: vi.fn() }));
vi.mock('@/services/stats', () => ({ loadCombinedBalanceTrendData: vi.fn() }));
vi.mock('@/components/widgets/use-include-planned-config', () => ({
  useScheduledConfig: () => ({ includePlanned: ref(true), includeRecurring: ref(true), isReady: ref(true) }),
}));
vi.mock('vue-i18n', async (importOriginal) => ({
  ...(await importOriginal<typeof import('vue-i18n')>()),
  useI18n: () => ({ t: (key: string) => key }),
}));
vi.mock('vue-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('vue-router')>()),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock('@/composable/data-queries/user-settings', () => ({ useUserSettings: vi.fn() }));
vi.mock('@tanstack/vue-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/vue-query')>()),
  useQuery: vi.fn(() => ({
    data: plannedEntries,
    isFetching: ref(false),
    isFetched: ref(true),
    isError: ref(false),
    refetch: vi.fn(),
  })),
}));

import { loadSubscriptionOccurrences } from '@/api/subscriptions';
import { loadTransactions } from '@/api/transactions';
import { type BalanceProjection } from '@/components/widgets/balance-trend-projection';
import BalanceTrend from '@/components/widgets/balance-trend.vue';
import { useUserSettings } from '@/composable/data-queries/user-settings';
import { loadCombinedBalanceTrendData } from '@/services/stats';
import { QueryClient, VueQueryPlugin, useQuery } from '@tanstack/vue-query';

import {
  aggregatePlannedSummary,
  selectProjectedTotalAccounts,
  useAccountProjectedBalance,
} from './use-projected-balance';

const id = (value: string) => value as RecordId;

const buildEntry = (overrides: Partial<PlannedSummaryEntry> = {}): PlannedSummaryEntry => ({
  accountId: id('acc-1'),
  currencyCode: 'USD',
  plannedDelta: 0,
  refPlannedDelta: 0,
  count: 0,
  latestTime: '2026-11-12T00:00:00.000Z',
  ...overrides,
});

const buildAccount = (overrides: Partial<AccountModel> = {}): AccountModel =>
  ({
    id: id('acc-1'),
    currencyCode: 'USD',
    currentBalance: 5000,
    refCurrentBalance: 5000,
    creditLimit: 0,
    refCreditLimit: 0,
    status: ACCOUNT_STATUSES.active,
    accountCategory: ACCOUNT_CATEGORIES.general,
    share: { isOwner: true } as AccountModel['share'],
    ...overrides,
  }) as AccountModel;

const setupAccount = ({
  account,
  entries,
  includeCreditLimitInStats = false,
}: {
  account: Ref<AccountModel>;
  entries: PlannedSummaryEntry[];
  includeCreditLimitInStats?: boolean;
}) => {
  plannedEntries.value = entries;
  vi.mocked(useUserSettings).mockReturnValue({
    data: ref({ includeCreditLimitInStats }),
  } as ReturnType<typeof useUserSettings>);

  return useAccountProjectedBalance({ account });
};

describe('useAccountProjectedBalance', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    plannedEntries.value = [];
  });

  it('adds the planned delta to the balance the header already shows', () => {
    const account = ref(buildAccount({ currentBalance: 4000, refCurrentBalance: 4000 }));
    const { projectedBalance, plannedCount, latestPlannedTime, hasPendingPlans } = setupAccount({
      account,
      entries: [buildEntry({ plannedDelta: -100, refPlannedDelta: -100, count: 5 })],
    });

    expect(projectedBalance.value).toBe(3900);
    expect(plannedCount.value).toBe(5);
    expect(latestPlannedTime.value).toBe('2026-11-12T00:00:00.000Z');
    expect(hasPendingPlans.value).toBe(true);
  });

  it('offsets the projected balance from the credit-limit-adjusted balance, not the raw one', () => {
    const account = ref(
      buildAccount({ currentBalance: 5000, refCurrentBalance: 5000, creditLimit: 3000, refCreditLimit: 3000 }),
    );
    const { displayBalance, projectedBalance } = setupAccount({
      account,
      entries: [buildEntry({ plannedDelta: -400, refPlannedDelta: -400, count: 2 })],
      includeCreditLimitInStats: true,
    });

    expect(displayBalance.value).toBe(2000);
    // The gap between the two numbers is the delta alone — the credit limit is applied once.
    expect(projectedBalance.value - displayBalance.value).toBe(-400);
    expect(projectedBalance.value).toBe(1600);
  });

  it('reports no pending plans when the account has no summary row', () => {
    const account = ref(buildAccount({ id: id('acc-2') }));
    const { projectedBalance, plannedCount, hasPendingPlans, latestPlannedTime } = setupAccount({
      account,
      entries: [buildEntry({ accountId: id('acc-1'), plannedDelta: -100, count: 3 })],
    });

    expect(hasPendingPlans.value).toBe(false);
    expect(plannedCount.value).toBe(0);
    expect(latestPlannedTime.value).toBeNull();
    expect(projectedBalance.value).toBe(5000);
  });
});

describe('aggregatePlannedSummary', () => {
  it('returns an empty aggregate when nothing is in scope', () => {
    expect(aggregatePlannedSummary({ entries: [], accountIds: [] })).toEqual({
      refPlannedDelta: 0,
      count: 0,
      latestTime: null,
    });
  });

  it('ignores rows for accounts outside the given scope', () => {
    const entries = [
      buildEntry({
        accountId: id('in-scope'),
        refPlannedDelta: -250,
        count: 3,
        latestTime: '2026-11-12T00:00:00.000Z',
      }),
      buildEntry({
        accountId: id('archived'),
        refPlannedDelta: -9000,
        count: 40,
        latestTime: '2027-01-01T00:00:00.000Z',
      }),
    ];

    const result = aggregatePlannedSummary({ entries, accountIds: [id('in-scope')] });

    expect(result.refPlannedDelta).toBe(-250);
    expect(result.count).toBe(3);
    expect(result.latestTime).toBe('2026-11-12T00:00:00.000Z');
  });

  it('sums scoped rows and keeps the furthest-out plan date', () => {
    const entries = [
      buildEntry({ accountId: id('a'), refPlannedDelta: -100, count: 2, latestTime: '2026-11-12T00:00:00.000Z' }),
      buildEntry({ accountId: id('b'), refPlannedDelta: 400, count: 1, latestTime: '2027-03-05T00:00:00.000Z' }),
      buildEntry({ accountId: id('c'), refPlannedDelta: -50, count: 4, latestTime: '2026-09-01T00:00:00.000Z' }),
    ];

    const result = aggregatePlannedSummary({ entries, accountIds: [id('a'), id('b'), id('c')] });

    expect(result.refPlannedDelta).toBe(250);
    expect(result.count).toBe(7);
    expect(result.latestTime).toBe('2027-03-05T00:00:00.000Z');
  });
});

describe('selectProjectedTotalAccounts', () => {
  it('keeps active cash accounts and drops archived and non-cash ones', () => {
    const kept = buildAccount({ id: id('kept') });
    const accounts = [
      kept,
      buildAccount({ id: id('archived'), status: ACCOUNT_STATUSES.archived }),
      buildAccount({ id: id('vehicle'), accountCategory: ACCOUNT_CATEGORIES.vehicle }),
      buildAccount({ id: id('loan'), accountCategory: ACCOUNT_CATEGORIES.loan }),
      buildAccount({ id: id('house'), accountCategory: ACCOUNT_CATEGORIES.asset }),
    ];

    expect(selectProjectedTotalAccounts({ accounts }).map((account) => account.id)).toEqual([id('kept')]);
  });

  it('keeps shared-in accounts, matching the Accounts page overview', () => {
    const accounts = [
      buildAccount({ id: id('owned') }),
      buildAccount({ id: id('shared'), share: { isOwner: false } as AccountModel['share'] }),
    ];

    expect(selectProjectedTotalAccounts({ accounts }).map((account) => account.id)).toEqual([
      id('owned'),
      id('shared'),
    ]);
  });

  it('drops accounts excluded from stats only when asked for the stats scope', () => {
    const accounts = [
      buildAccount({ id: id('included'), excludeFromStats: false }),
      buildAccount({ id: id('excluded'), excludeFromStats: true }),
    ];

    expect(selectProjectedTotalAccounts({ accounts }).map((account) => account.id)).toEqual([
      id('included'),
      id('excluded'),
    ]);
    expect(selectProjectedTotalAccounts({ accounts, statsOnly: true }).map((account) => account.id)).toEqual([
      id('included'),
    ]);
  });
});

describe('balance trend pending plans', () => {
  const included = buildAccount({ id: id('included'), excludeFromStats: false });
  const excluded = buildAccount({ id: id('excluded'), excludeFromStats: true });
  const today = startOfDay(new Date());

  const plan = ({ accountId, refAmount }: { accountId: RecordId; refAmount: number }) =>
    ({
      accountId,
      refAmount,
      time: addDays(today, 1),
      transactionType: TRANSACTION_TYPES.expense,
      note: '',
    }) as TransactionModel;

  const mountTrend = async ({ accounts }: { accounts: AccountModel[] }) => {
    storeAccounts.value = accounts;
    const wrapper = shallowMount(BalanceTrend, {
      props: { selectedPeriod: { from: today, to: addDays(today, 5) } },
      global: {
        plugins: [
          [VueQueryPlugin, { queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }) }],
        ],
        mocks: { $t: (key: string) => key },
        stubs: { 'i18n-t': true },
      },
    });
    await flushPromises();
    const projection = () => (wrapper.vm as unknown as { projection: BalanceProjection | null }).projection;
    return { wrapper, projection };
  };

  beforeEach(async () => {
    const actual = await vi.importActual<typeof import('@tanstack/vue-query')>('@tanstack/vue-query');
    vi.mocked(useQuery).mockImplementation(actual.useQuery as typeof useQuery);
    vi.mocked(loadTransactions).mockReset().mockResolvedValue([]);
    vi.mocked(loadCombinedBalanceTrendData).mockResolvedValue([
      {
        date: format(today, 'yyyy-MM-dd'),
        cashBalance: 100,
        realAssetsBalance: 0,
        portfoliosBalance: 0,
        venturesBalance: 0,
        vehiclesBalance: 0,
        loansBalance: 0,
        totalBalance: 100,
      },
    ]);
    vi.mocked(loadSubscriptionOccurrences).mockResolvedValue([
      {
        subscriptionId: id('rent'),
        name: 'Rent',
        date: format(addDays(today, 2), 'yyyy-MM-dd'),
        dueDate: format(addDays(today, 2), 'yyyy-MM-dd'),
        transactionType: TRANSACTION_TYPES.expense,
        accountId: null,
        categoryId: null,
        amount: 5,
        currencyCode: 'USD',
        refAmount: 5,
      },
    ]);
  });

  it('requests the capped plans of eligible accounts only', async () => {
    vi.mocked(loadTransactions).mockResolvedValue([plan({ accountId: included.id, refAmount: 10 })]);
    const { wrapper, projection } = await mountTrend({ accounts: [excluded, included] });

    expect(loadTransactions).toHaveBeenCalledTimes(1);
    expect(loadTransactions).toHaveBeenCalledWith(
      expect.objectContaining({
        isPlanned: true,
        accountIds: [included.id],
        limit: 30,
        order: SORT_DIRECTIONS.asc,
      }),
    );
    expect(projection()?.projectedValue).toBe(85);
    wrapper.unmount();
  });

  it('skips the plans query without eligible accounts and keeps accountless recurring payments', async () => {
    const { wrapper, projection } = await mountTrend({ accounts: [excluded] });

    expect(loadTransactions).not.toHaveBeenCalled();
    expect(projection()?.projectedValue).toBe(95);
    wrapper.unmount();
  });

  it('reloads plans when eligibility changes and never projects the previous set', async () => {
    vi.mocked(loadTransactions).mockResolvedValueOnce([plan({ accountId: included.id, refAmount: 10 })]);
    const { wrapper, projection } = await mountTrend({ accounts: [included, excluded] });
    expect(projection()?.projectedValue).toBe(85);

    let resolvePlans!: (plans: TransactionModel[]) => void;
    vi.mocked(loadTransactions).mockReturnValueOnce(new Promise((resolve) => (resolvePlans = resolve)));
    storeAccounts.value = [included, { ...excluded, excludeFromStats: false }];
    await flushPromises();

    expect(loadTransactions).toHaveBeenLastCalledWith(
      expect.objectContaining({ accountIds: expect.arrayContaining([included.id, excluded.id]) }),
    );
    expect(projection()?.projectedValue).toBe(95);

    resolvePlans([plan({ accountId: included.id, refAmount: 10 }), plan({ accountId: excluded.id, refAmount: 20 })]);
    await flushPromises();
    expect(projection()?.projectedValue).toBe(65);

    storeAccounts.value = [excluded];
    await flushPromises();
    expect(loadTransactions).toHaveBeenCalledTimes(2);
    expect(projection()?.projectedValue).toBe(95);
    wrapper.unmount();
  });
});
