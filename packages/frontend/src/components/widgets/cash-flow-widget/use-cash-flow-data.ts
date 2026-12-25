import { getCashFlow } from '@/api/stats';
import { VUE_QUERY_CACHE_KEYS } from '@/common/const';
import { useUserSettings } from '@/composable/data-queries/user-settings';
import { getPrevPeriod, isFullMonthPeriod, isMonthAligned } from '@/composable/use-period-navigation';
import { useRootStore } from '@/stores';
import { useQuery } from '@tanstack/vue-query';
import { useNow } from '@vueuse/core';
import { endOfDay, format } from 'date-fns';
import { storeToRefs } from 'pinia';
import { type MaybeRefOrGetter, type Ref, computed, toValue } from 'vue';

import {
  type CashFlowTotals,
  type DatePeriod,
  type UpcomingCashFlow,
  computeTrendPeriods,
  computeUpcoming,
  getRemainingEstimateRange,
  sliceCashFlowTotals,
} from './helpers';

const ZERO_TOTALS: CashFlowTotals = { income: 0, expenses: 0, netFlow: 0, savingsRate: 0 };

/**
 * Owns all cash-flow data loading for the widget.
 *
 * The widget renders three things over three date ranges: the current period,
 * the previous period (for the "vs previous" badge) and the previous few periods
 * (for the trend bars). When the selected period is a whole calendar month those
 * ranges are month-aligned, so a single monthly call over the widest span
 * (`unionRange`) contains every month they need and the current/previous months
 * are sliced from it. Non-month-aligned (custom) ranges can't be reconstructed
 * from monthly buckets, so the current and previous periods fall back to their
 * own exact calls there.
 *
 * All of those count posted money only. For a period that has not ended, one more
 * call over the selected period adds the scheduled sources the user counts, and
 * `upcoming` is its difference from the posted totals.
 */
export function useCashFlowData({
  selectedPeriod,
  excludedCategoryIds,
  includePlanned,
  includeRecurring,
}: {
  selectedPeriod: () => { from: Date; to: Date };
  excludedCategoryIds: Ref<string[]>;
  includePlanned: Ref<boolean>;
  includeRecurring: Ref<boolean>;
}) {
  const { isAppInitialized } = storeToRefs(useRootStore());

  const periodQueryKey = computed(() => `${selectedPeriod().from.toISOString()}-${selectedPeriod().to.toISOString()}`);
  const excludedKey = computed(() => excludedCategoryIds.value.join(','));
  const excludedParam = computed(() => (excludedCategoryIds.value.length > 0 ? excludedCategoryIds.value : undefined));

  const { data: userSettings, isPending: isSettingsPending } = useUserSettings();
  const payday = computed(() => userSettings.value?.payday ?? 1);
  const isReady = computed(() => isAppInitialized.value && !isSettingsPending.value);

  const isFullMonth = computed(() => isMonthAligned({ period: selectedPeriod(), payday: payday.value }));
  // A calendar month keeps calendar buckets even when a payday is set.
  const alignToPayday = computed(() => isFullMonthPeriod({ period: selectedPeriod(), payday: payday.value }));
  const prevPeriod = computed(() => getPrevPeriod({ period: selectedPeriod(), payday: payday.value }));
  const trendPeriods = computed(() => computeTrendPeriods({ ...selectedPeriod(), payday: payday.value }));

  const trendRange = computed(() => {
    const past = trendPeriods.value.filter((p) => !p.isCurrent);
    return { from: past[0]!.from, to: past[past.length - 1]!.to };
  });

  // Widest span the widget needs: the start of the trend range through the end
  // of the current period. In the month-aligned case this single monthly call
  // covers the current month, the previous month and every trend month.
  const unionRange = computed(() => ({ from: trendRange.value.from, to: selectedPeriod().to }));

  const {
    data: unionData,
    isFetching: isUnionFetching,
    isError: isUnionError,
    refetch: refetchUnion,
  } = useQuery({
    queryKey: computed(() => [
      ...VUE_QUERY_CACHE_KEYS.widgetCashFlowTrend,
      periodQueryKey.value,
      excludedKey.value,
      payday.value,
    ]),
    queryFn: () =>
      getCashFlow({
        from: unionRange.value.from,
        to: unionRange.value.to,
        granularity: 'monthly',
        alignToPayday: alignToPayday.value,
        excludedCategoryIds: excludedParam.value,
        excludePlanned: true,
      }),
    staleTime: Infinity,
    enabled: isReady,
  });

  const useExactRanges = computed(() => isReady.value && !isFullMonth.value);

  const {
    data: currentExactData,
    isFetching: isCurrentFetching,
    isError: isCurrentError,
    refetch: refetchCurrent,
  } = useQuery({
    queryKey: computed(() => [...VUE_QUERY_CACHE_KEYS.widgetCashFlow, periodQueryKey.value, excludedKey.value]),
    queryFn: () =>
      getCashFlow({
        from: selectedPeriod().from,
        to: selectedPeriod().to,
        granularity: 'monthly',
        excludedCategoryIds: excludedParam.value,
        excludePlanned: true,
      }),
    staleTime: Infinity,
    enabled: useExactRanges,
  });

  const { data: prevExactData, isFetching: isPrevFetching } = useQuery({
    queryKey: computed(() => [...VUE_QUERY_CACHE_KEYS.widgetCashFlowPrev, periodQueryKey.value, excludedKey.value]),
    queryFn: () =>
      getCashFlow({
        from: prevPeriod.value.from,
        to: prevPeriod.value.to,
        granularity: 'monthly',
        excludedCategoryIds: excludedParam.value,
        excludePlanned: true,
      }),
    staleTime: Infinity,
    enabled: useExactRanges,
  });

  const now = useNow({ interval: 60_000 });
  const canProject = computed(() => now.value <= endOfDay(selectedPeriod().to));
  const hasScheduledSources = computed(() => includePlanned.value || includeRecurring.value);
  const needsScheduled = computed(() => isReady.value && canProject.value && hasScheduledSources.value);

  // No placeholder data: another period's totals must never be compared with this period's.
  const {
    data: withScheduledData,
    isFetching: isScheduledFetching,
    isError: isScheduledError,
    refetch: refetchScheduled,
  } = useQuery({
    queryKey: computed(() => [
      ...VUE_QUERY_CACHE_KEYS.widgetCashFlow,
      'with-scheduled',
      format(now.value, 'yyyy-MM-dd'),
      periodQueryKey.value,
      excludedKey.value,
      { planned: includePlanned.value, recurring: includeRecurring.value },
    ]),
    queryFn: () =>
      getCashFlow({
        from: selectedPeriod().from,
        to: selectedPeriod().to,
        granularity: 'monthly',
        excludedCategoryIds: excludedParam.value,
        excludePlanned: !includePlanned.value || undefined,
        includeRecurring: includeRecurring.value || undefined,
      }),
    staleTime: Infinity,
    enabled: needsScheduled,
  });

  const hasCurrentData = computed(() => (isFullMonth.value ? !!unionData.value : !!currentExactData.value));
  const hasPrevData = computed(() => (isFullMonth.value ? !!unionData.value : !!prevExactData.value));

  const currentTotals = computed<CashFlowTotals>(() => {
    if (isFullMonth.value) {
      if (!unionData.value) return ZERO_TOTALS;
      return sliceCashFlowTotals({
        periods: unionData.value.periods,
        from: selectedPeriod().from,
        to: selectedPeriod().to,
      });
    }
    return currentExactData.value?.totals ?? ZERO_TOTALS;
  });

  const prevNetFlow = computed(() => {
    if (isFullMonth.value) {
      if (!unionData.value) return 0;
      return sliceCashFlowTotals({
        periods: unionData.value.periods,
        from: prevPeriod.value.from,
        to: prevPeriod.value.to,
      }).netFlow;
    }
    return prevExactData.value?.totals.netFlow ?? 0;
  });

  const unionPeriods = computed(() => unionData.value?.periods ?? []);

  const isPostedFetching = computed(() => (isFullMonth.value ? isUnionFetching.value : isCurrentFetching.value));
  const isPostedError = computed(() => (isFullMonth.value ? isUnionError.value : isCurrentError.value));

  const isUpcomingFetching = computed(() => isPostedFetching.value || isScheduledFetching.value);
  const isUpcomingError = computed(
    () => !isUpcomingFetching.value && (isPostedError.value || (needsScheduled.value && isScheduledError.value)),
  );

  // Both totals must come from the same refresh: a payment that has reached only one of them would
  // be counted twice or not at all.
  const upcoming = computed<UpcomingCashFlow | null>(() => {
    if (!canProject.value || !hasCurrentData.value || isUpcomingFetching.value || isUpcomingError.value) return null;
    if (!hasScheduledSources.value) return { income: 0, expenses: 0 };
    if (!withScheduledData.value) return null;
    return computeUpcoming({ posted: currentTotals.value, withScheduled: withScheduledData.value.totals });
  });

  const retryUpcoming = async () => {
    await Promise.all([
      isFullMonth.value ? refetchUnion() : refetchCurrent(),
      ...(needsScheduled.value ? [refetchScheduled()] : []),
    ]);
  };

  const estimateRange = computed(() =>
    getRemainingEstimateRange({
      period: selectedPeriod(),
      prevPeriod: prevPeriod.value,
      isMonthAligned: isFullMonth.value,
      now: now.value,
    }),
  );

  const isFetching = computed(
    () => isUnionFetching.value || isCurrentFetching.value || isPrevFetching.value || isScheduledFetching.value,
  );
  const isInitialLoading = computed(() => (isFetching.value || !isReady.value) && !hasCurrentData.value);
  const isCurrentEmpty = computed(
    () => hasCurrentData.value && currentTotals.value.income === 0 && currentTotals.value.expenses === 0,
  );
  // Even without transactions the user can preview income for a period that hasn't ended.
  const isEmpty = computed(
    () =>
      !canProject.value && isCurrentEmpty.value && unionPeriods.value.every((p) => p.income === 0 && p.expenses === 0),
  );

  return {
    currentTotals,
    prevNetFlow,
    trendPeriods,
    unionPeriods,
    hasCurrentData,
    hasPrevData,
    isFetching,
    isInitialLoading,
    isPostedError,
    isCurrentEmpty,
    isEmpty,
    canProject,
    upcoming,
    isUpcomingError,
    retryUpcoming,
    estimateRange,
  };
}

/** Income posted in `range`, offered as a starting point for pay the user has not scheduled. */
export function useRemainingIncomeEstimate({
  range,
  excludedCategoryIds,
  isEnabled,
}: {
  range: MaybeRefOrGetter<DatePeriod | null>;
  excludedCategoryIds: MaybeRefOrGetter<string[]>;
  isEnabled: MaybeRefOrGetter<boolean>;
}) {
  const { data, isFetching } = useQuery({
    queryKey: computed(() => {
      const days = toValue(range);
      return [
        ...VUE_QUERY_CACHE_KEYS.widgetCashFlowPrev,
        'remaining-income',
        days?.from.toISOString(),
        days?.to.toISOString(),
        toValue(excludedCategoryIds).join(','),
      ];
    }),
    queryFn: () => {
      const { from, to } = toValue(range)!;
      const excluded = toValue(excludedCategoryIds);
      return getCashFlow({
        from,
        to,
        granularity: 'monthly',
        excludedCategoryIds: excluded.length > 0 ? excluded : undefined,
        excludePlanned: true,
      });
    },
    staleTime: Infinity,
    enabled: computed(() => toValue(isEnabled) && toValue(range) !== null),
  });

  return computed(() => {
    const days = toValue(range);
    const income = data.value?.totals.income ?? 0;
    return days && !isFetching.value && income > 0 ? { ...days, income } : null;
  });
}
