import { getCashFlow } from '@/api/stats';
import { VUE_QUERY_CACHE_KEYS } from '@/common/const';
import { useUserSettings } from '@/composable/data-queries/user-settings';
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
  computeRecordedComparison,
  computeSavingsRate,
  computeUpcoming,
  getCashFlowRanges,
  getRemainingEstimateRange,
  sliceCashFlowTotals,
} from './helpers';

const ZERO_TOTALS: CashFlowTotals = { income: 0, expenses: 0, netFlow: 0, savingsRate: 0 };

/** History supplies the trend and the aligned totals. Custom ranges need their own exact reports. */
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

  const now = useNow({ interval: 60_000 });
  const ranges = computed(() =>
    getCashFlowRanges({ period: selectedPeriod(), payday: payday.value, today: now.value }),
  );
  const isFullMonth = computed(() => ranges.value.aligned);
  const prevPeriod = computed(() => ranges.value.previous);
  const trendPeriods = computed(() => ranges.value.windows);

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
      ranges.value.granularity,
    ]),
    queryFn: () =>
      getCashFlow({
        from: trendPeriods.value[0].from,
        to: selectedPeriod().to,
        granularity: ranges.value.granularity,
        alignToPayday: ranges.value.alignToPayday,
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

  const { data: trailingData, isFetching: isTrailingFetching } = useQuery({
    queryKey: computed(() => [
      ...VUE_QUERY_CACHE_KEYS.widgetCashFlowPrev,
      'trailing-savings',
      ranges.value.trailing.from.toISOString(),
      excludedKey.value,
    ]),
    queryFn: () =>
      getCashFlow({
        ...ranges.value.trailing,
        granularity: 'monthly',
        excludedCategoryIds: excludedParam.value,
        excludePlanned: true,
      }),
    staleTime: Infinity,
    enabled: computed(() => isReady.value && ranges.value.needsTrailingQuery),
  });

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

  const comparison = computed(() =>
    computeRecordedComparison({
      ranges: ranges.value,
      periods: unionPeriods.value,
      posted: currentTotals.value,
      previousNetFlow: prevNetFlow.value,
    }),
  );
  const trailingSavingsRate = computed(() => {
    const totals = ranges.value.needsTrailingQuery
      ? trailingData.value?.totals
      : sliceCashFlowTotals({ periods: unionPeriods.value, ...ranges.value.trailing });
    return totals && computeSavingsRate(totals);
  });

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

  // Keep the last complete pair visible during a refresh of this same forecast.
  const projectionPair = computed<{ key: string; posted: CashFlowTotals; upcoming: UpcomingCashFlow } | null>(
    (previous) => {
      if (!isReady.value || !canProject.value || !hasCurrentData.value) return null;
      const key = JSON.stringify([
        periodQueryKey.value,
        excludedKey.value,
        payday.value,
        includePlanned.value,
        includeRecurring.value,
        format(now.value, 'yyyy-MM-dd'),
      ]);
      if (isUpcomingFetching.value) return previous?.key === key ? previous : null;
      return upcoming.value ? { key, posted: currentTotals.value, upcoming: upcoming.value } : null;
    },
  );

  // True once loading has stopped without a result, after a failure or while offline. Recorded totals
  // must be there to fall back to, since they read as zero until they load.
  const isUpcomingUnavailable = computed(
    () =>
      isReady.value && canProject.value && hasCurrentData.value && !isUpcomingFetching.value && upcoming.value === null,
  );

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
    () =>
      isUnionFetching.value ||
      isCurrentFetching.value ||
      isPrevFetching.value ||
      isTrailingFetching.value ||
      isScheduledFetching.value,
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
    comparison,
    usesElapsedDays: computed(() => ranges.value.granularity === 'daily'),
    trailingSavingsRate,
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
    projectionPair,
    isUpcomingError,
    isUpcomingUnavailable,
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
