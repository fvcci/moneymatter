import { ACCOUNT_CATEGORIES, type AccountModel, type SidebarSectionsConfig } from '@bt/shared/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

import { useSidebarSectionTotals } from './use-sidebar-section-totals';

const mockActiveAccounts = ref<AccountModel[]>([]);
const mockIsAccountsError = ref(false);
const mockAccountGroups = ref<
  { id: string; bankDataProviderConnectionId?: string; accounts: AccountModel[]; childGroups: [] }[]
>([]);
const mockUserSettings = ref<{
  includeSharedAccountsInSidebarTotal?: boolean;
  sidebarSections?: Partial<SidebarSectionsConfig>;
}>({});

vi.mock('pinia', async (importOriginal) => ({
  ...(await importOriginal<typeof import('pinia')>()),
  storeToRefs: (store: Record<string, unknown>) => store,
}));

vi.mock('@/stores', () => ({
  useAccountsStore: () => ({
    activeAccounts: mockActiveAccounts,
    isAccountsFetched: ref(true),
    isAccountsError: mockIsAccountsError,
  }),
  useCurrenciesStore: () => ({ baseCurrency: ref({ currency: { code: 'USD' } }) }),
}));

vi.mock('@/composable/data-queries/user-settings', () => ({
  useUserSettings: () => ({ data: mockUserSettings, patch: vi.fn(), patchAsync: vi.fn(), isPatching: ref(false) }),
}));

vi.mock('@/composable/data-queries/account-groups', () => ({
  useAccountGroupsQuery: () => ({ data: mockAccountGroups, isLoading: ref(false) }),
}));

vi.mock('@/composable/data-queries/loans', () => ({ useLoans: () => ({ data: ref([]) }) }));

vi.mock('@/composable/data-queries/portfolio-summary', () => ({
  usePortfolioSummaries: () => ({ data: ref([]), isLoading: ref(false) }),
}));

vi.mock('@/composable/data-queries/venture/deals', () => ({ useVentureDeals: () => ({ data: ref(undefined) }) }));

vi.mock('@/composable/use-idle-enabled', () => ({ useIdleEnabled: () => ref(false) }));

const makeAccount = ({
  id,
  accountCategory,
  refCurrentBalance = 0,
  isSharedWithMe = false,
}: {
  id: string;
  accountCategory: ACCOUNT_CATEGORIES;
  refCurrentBalance?: number;
  isSharedWithMe?: boolean;
}): AccountModel =>
  ({
    id,
    accountCategory,
    currencyCode: 'USD',
    currentBalance: refCurrentBalance,
    refCurrentBalance,
    creditLimit: 0,
    refCreditLimit: 0,
    ...(isSharedWithMe ? { share: { isOwner: false } } : {}),
  }) as AccountModel;

describe('useSidebarSectionTotals', () => {
  beforeEach(() => {
    mockActiveAccounts.value = [];
    mockIsAccountsError.value = false;
    mockAccountGroups.value = [];
    mockUserSettings.value = {};
  });

  it('preserves No group and explicit folders without losing linked accounts from the total', () => {
    const linked = (id: string, bankDataProviderConnectionId = 'bank') => ({
      ...makeAccount({ id, accountCategory: ACCOUNT_CATEGORIES.general, refCurrentBalance: 10 }),
      bankDataProviderConnectionId: bankDataProviderConnectionId as AccountModel['bankDataProviderConnectionId'],
    });
    const filed = linked('filed');
    mockActiveAccounts.value = [filed, linked('checking'), linked('card'), linked('different', 'other')];
    mockAccountGroups.value = [
      { id: 'folder', accounts: [filed], childGroups: [] },
      { id: 'provider', bankDataProviderConnectionId: 'bank', accounts: [], childGroups: [] },
    ];
    const { accountGroups, accountsWithoutGroups, bankAccountsTotal } = useSidebarSectionTotals();
    expect(accountGroups.value.map((group) => group.accounts.map((a) => a.id))).toEqual([['filed'], []]);
    expect(accountsWithoutGroups.value.map((a) => a.id)).toEqual(['checking', 'card', 'different']);
    expect(bankAccountsTotal.value.total).toBe(40);
    expect(mockAccountGroups.value[1]!.accounts).toHaveLength(0);
  });

  it('keeps a linked account in its saved folder when the folder differs from the provider', () => {
    const linked = {
      ...makeAccount({ id: 'linked', accountCategory: ACCOUNT_CATEGORIES.general, refCurrentBalance: 12 }),
      bankDataProviderConnectionId: 'new' as AccountModel['bankDataProviderConnectionId'],
    };
    const manual = makeAccount({ id: 'manual', accountCategory: ACCOUNT_CATEGORIES.general, refCurrentBalance: 3 });
    mockActiveAccounts.value = [linked, manual];
    mockAccountGroups.value = [
      { id: 'newGroup', bankDataProviderConnectionId: 'new', accounts: [], childGroups: [] },
      { id: 'oldGroup', bankDataProviderConnectionId: 'old', accounts: [linked, manual], childGroups: [] },
    ];
    const { accountGroups, bankAccountsTotal } = useSidebarSectionTotals();
    expect(accountGroups.value.map((group) => group.accounts.map((a) => a.id))).toEqual([[], ['linked', 'manual']]);
    expect(bankAccountsTotal.value.total).toBe(15);
    expect(mockAccountGroups.value[1]!.accounts).toHaveLength(2);
  });

  it('lists only cash-category accounts in the Bank list', () => {
    mockActiveAccounts.value = [
      makeAccount({ id: 'checking', accountCategory: ACCOUNT_CATEGORIES.general }),
      makeAccount({ id: 'card', accountCategory: ACCOUNT_CATEGORIES.creditCard }),
      makeAccount({ id: 'flat', accountCategory: ACCOUNT_CATEGORIES.asset }),
      makeAccount({ id: 'car', accountCategory: ACCOUNT_CATEGORIES.vehicle }),
      makeAccount({ id: 'mortgage', accountCategory: ACCOUNT_CATEGORIES.loan }),
    ];

    const { accountsWithoutGroups } = useSidebarSectionTotals();

    expect(accountsWithoutGroups.value.map((account) => account.id)).toEqual(['checking', 'card']);
  });

  it('shows the bank section only when it has accounts or groups, or accounts failed to load', () => {
    const { bankVisible } = useSidebarSectionTotals();
    expect(bankVisible.value).toBe(false);

    mockActiveAccounts.value = [makeAccount({ id: 'car', accountCategory: ACCOUNT_CATEGORIES.vehicle })];
    expect(bankVisible.value).toBe(false);

    mockActiveAccounts.value = [makeAccount({ id: 'checking', accountCategory: ACCOUNT_CATEGORIES.general })];
    expect(bankVisible.value).toBe(true);

    mockActiveAccounts.value = [];
    mockAccountGroups.value = [{ id: 'group', accounts: [], childGroups: [] }];
    expect(bankVisible.value).toBe(true);

    mockAccountGroups.value = [];
    mockIsAccountsError.value = true;
    expect(bankVisible.value).toBe(true);
  });

  it('leaves opted-out shared assets and vehicles out of their totals', () => {
    mockUserSettings.value = { includeSharedAccountsInSidebarTotal: false };
    mockActiveAccounts.value = [
      makeAccount({ id: 'flat', accountCategory: ACCOUNT_CATEGORIES.asset, refCurrentBalance: 100 }),
      makeAccount({
        id: 'shared-house',
        accountCategory: ACCOUNT_CATEGORIES.asset,
        refCurrentBalance: 500,
        isSharedWithMe: true,
      }),
      makeAccount({ id: 'car', accountCategory: ACCOUNT_CATEGORIES.vehicle, refCurrentBalance: 30 }),
      makeAccount({
        id: 'shared-car',
        accountCategory: ACCOUNT_CATEGORIES.vehicle,
        refCurrentBalance: 70,
        isSharedWithMe: true,
      }),
    ];

    const { assetsTotal, carsTotal } = useSidebarSectionTotals();

    expect(assetsTotal.value.total).toBe(100);
    expect(carsTotal.value.total).toBe(30);
  });

  it.each([
    { sectionOn: true, category: ACCOUNT_CATEGORIES.asset, isVisible: true },
    { sectionOn: false, category: ACCOUNT_CATEGORIES.asset, isVisible: false },
    { sectionOn: true, category: ACCOUNT_CATEGORIES.general, isVisible: false },
  ])(
    'shows the assets section when it is on ($sectionOn) and an asset exists ($category)',
    ({ sectionOn, category, isVisible }) => {
      mockUserSettings.value = { sidebarSections: { assets: sectionOn } };
      mockActiveAccounts.value = [makeAccount({ id: 'account', accountCategory: category })];

      const { assetsVisible } = useSidebarSectionTotals();

      expect(assetsVisible.value).toBe(isVisible);
    },
  );
});
