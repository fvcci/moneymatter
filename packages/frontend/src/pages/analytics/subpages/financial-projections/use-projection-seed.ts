import { getNetWorthHistory } from '@/api/stats';
import { QUERY_CACHE_STALE_TIME, VUE_QUERY_CACHE_KEYS } from '@/common/const';
import { useUserSettings } from '@/composable/data-queries/user-settings';
import { FIRE_SEED_MIN_MONTHS, getFireSeedPeriods } from '@/composable/fire/derive-fire-seed';
import { ageAt } from '@/composable/fire/fire-math';
import { useFireSeedCashFlow } from '@/composable/fire/use-fire-seed-cash-flow';
import { getCurrencyDecimals, roundToDecimals } from '@/js/helpers/currency-decimals';
import { useAccountsStore, useCurrenciesStore } from '@/stores';
import {
  ACCOUNT_CATEGORIES,
  type CashFlowPeriodData,
  type GetNetWorthHistoryResponse,
  type NetWorthHistoryPoint,
  type ProjectionPlan,
} from '@bt/shared/types';
import { useQuery } from '@tanstack/vue-query';
import { format, getYear, startOfMonth } from 'date-fns';
import { sum } from 'lodash-es';
import { storeToRefs } from 'pinia';
import { computed } from 'vue';

const MIN_AGE = 18;
const DEFAULT_AGE = 35;
const DEFAULT_RETIRE_AGE = 65;
const DEFAULT_END_AGE = 90;

/** Rates are percentage points. */
const DEFAULT_RATES = {
  returnRate: 6,
  inflation: 2,
  volatility: 15,
  raiseRate: 0,
} as const satisfies Partial<ProjectionPlan>;

/**
 * Splits a snapshot so that `cash + investments + property - debt` equals its net worth.
 * `property` holds everything that can't pay for spending: real assets, vehicles and ventures.
 */
const toOpeningBalances = ({ point }: { point: NetWorthHistoryPoint | undefined }) => {
  if (!point) return { cash: 0, investments: 0, property: 0, debt: 0 };

  const { assets, liabilities } = point;
  // An overpaid loan reads positive: money the lender holds, so it isn't spendable cash.
  const illiquid = [assets.realAssets, assets.vehicles, assets.ventures, Math.max(0, liabilities.loan)];
  // An asset kind can also read negative, e.g. a portfolio with overdrawn cash.
  const owed = [...Object.values(liabilities), ...Object.values(assets)].filter((value) => value < 0);

  return {
    cash: Math.max(0, assets.cash),
    investments: Math.max(0, assets.investments),
    property: sum(illiquid.filter((value) => value > 0)),
    debt: Math.abs(sum(owed)),
  };
};

const toAges = ({ birthYear, now }: { birthYear: number | null | undefined; now: Date }) => {
  const known = typeof birthYear === 'number' ? Math.floor(ageAt({ birthYear, date: now })) : null;
  const age = known !== null && known >= MIN_AGE && known < DEFAULT_END_AGE ? known : DEFAULT_AGE;
  return { age, retireAge: Math.max(DEFAULT_RETIRE_AGE, age), endAge: DEFAULT_END_AGE };
};

/** Amounts are base-currency decimals. `id` and `name` stay blank for the caller to assign. */
export const buildProjectionSeed = ({
  history,
  periods,
  currency,
  birthYear,
  now,
}: {
  history: GetNetWorthHistoryResponse | undefined;
  periods: CashFlowPeriodData[];
  currency: string;
  birthYear?: number | null;
  now: Date;
}): { seed: ProjectionPlan; monthsUsed: number; incomplete: boolean } => {
  const point = history?.points.at(-1);
  const used = getFireSeedPeriods({ periods, now });
  const monthsUsed = used.length;

  const decimals = getCurrencyDecimals({ code: currency });
  const round = ({ value }: { value: number }) => roundToDecimals({ value, decimals });
  // Refunds of older purchases can push a side below zero.
  const annualize = ({ values }: { values: number[] }) =>
    monthsUsed === 0 ? 0 : round({ value: Math.max(0, (sum(values) / monthsUsed) * 12) });

  const balances = toOpeningBalances({ point });
  const spending = annualize({ values: used.map((p) => p.expenses) });
  const hasLoanDebt = (point?.liabilities[ACCOUNT_CATEGORIES.loan] ?? 0) < 0;

  return {
    seed: {
      id: '',
      name: '',
      currency,
      startYear: getYear(now),
      ...toAges({ birthYear, now }),
      cash: round({ value: balances.cash }),
      investments: round({ value: balances.investments }),
      property: round({ value: balances.property }),
      debt: round({ value: balances.debt }),
      // Spending already contains the loan payments the user counts as expenses, so a payment here would repeat them.
      debtRate: 0,
      debtPayment: 0,
      income: annualize({ values: used.map((p) => p.income) }),
      spending,
      retirementSpending: spending,
      retirementIncome: 0,
      ...DEFAULT_RATES,
      reserve: 0,
      flows: [],
    },
    monthsUsed,
    // Neither source has loan terms, and principal can be left out of expenses, so loan debt needs a review.
    incomplete: !point || Boolean(history?.degraded) || monthsUsed < FIRE_SEED_MIN_MONTHS || hasLoanDebt,
  };
};

/** Starting values for a new projection plan, from the current net worth and the last full months of cash flow. */
export const useProjectionSeed = () => {
  const now = new Date();
  const historyFrom = startOfMonth(now);

  const accountsStore = useAccountsStore();
  const { isAccountsFetched, isAccountsError } = storeToRefs(accountsStore);
  const { baseCurrency } = storeToRefs(useCurrenciesStore());
  const { data: userSettings, isLoading: isSettingsLoading } = useUserSettings();
  const { query: cashFlowQuery } = useFireSeedCashFlow({ now });

  // Same key and request as the FIRE plan without history, so both share one cached snapshot.
  const historyQuery = useQuery({
    queryKey: [
      ...VUE_QUERY_CACHE_KEYS.fireNetWorthHistory,
      format(historyFrom, 'yyyy-MM-dd'),
      format(now, 'yyyy-MM-dd'),
    ],
    queryFn: () => getNetWorthHistory({ from: historyFrom, to: now, granularity: 'monthly' }),
    staleTime: QUERY_CACHE_STALE_TIME.ANALYTICS,
  });

  const result = computed(() =>
    buildProjectionSeed({
      history: historyQuery.data.value,
      periods: cashFlowQuery.data.value?.periods ?? [],
      currency: baseCurrency.value?.currencyCode ?? '',
      birthYear: userSettings.value?.fire?.birthYear,
      now,
    }),
  );

  const failedQueries = computed(() =>
    [{ isError: isAccountsError, refetch: accountsStore.refetchAccounts }, historyQuery, cashFlowQuery].filter(
      (q) => q.isError.value,
    ),
  );

  return {
    seed: computed(() => result.value.seed),
    monthsUsed: computed(() => result.value.monthsUsed),
    incomplete: computed(() => result.value.incomplete),
    // Settings only prefill the age, so their failure falls back to the default instead of raising `isError`.
    isLoading: computed(
      () =>
        !isAccountsFetched.value ||
        historyQuery.isLoading.value ||
        cashFlowQuery.isLoading.value ||
        isSettingsLoading.value,
    ),
    isError: computed(() => failedQueries.value.length > 0),
    refetch: () => failedQueries.value.forEach((q) => q.refetch()),
  };
};
