import { getSpendingsByCategories } from '@/api';
import { VUE_QUERY_CACHE_KEYS } from '@/common/const';
import { type MetricType, metricTransactionType } from '@/common/utils/analytics-metric';
import { getLevelCategoryIds } from '@/common/utils/category-tree';
import { useUserSettings } from '@/composable/data-queries/user-settings';
import { useAnimatedNumber } from '@/composable/use-animated-number';
import { useDateLocale } from '@/composable/use-date-locale';
import { calculatePercentageDifference } from '@/js/helpers';
import { useCategoriesStore } from '@/stores';
import { keepPreviousData, useQuery } from '@tanstack/vue-query';
import { useNow } from '@vueuse/core';
import { format, isSameMonth } from 'date-fns';
import { storeToRefs } from 'pinia';
import { type Ref, computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { formatDayRange, getPeriodComparison } from './comparison-period';
import { buildLevelSlices, getLevelTotal } from './drill-down';

const NOW_REFRESH_MS = 60_000;

const toPeriodKey = ({ from, to }: { from: Date; to: Date }) => `${from.getTime()}-${to.getTime()}`;

export function useExpensesStructureData({
  selectedPeriod,
  excludedCategoryIds,
  includePlanned,
  includeRecurring,
  isScheduledConfigReady,
  metric,
  drilledCategoryId,
}: {
  selectedPeriod: () => { from: Date; to: Date };
  excludedCategoryIds: Ref<string[]>;
  includePlanned: Ref<boolean>;
  includeRecurring: Ref<boolean>;
  isScheduledConfigReady: Ref<boolean>;
  metric: Ref<MetricType>;
  drilledCategoryId: Ref<string | null>;
}) {
  const { t } = useI18n();
  const { format: formatLocal } = useDateLocale();
  const { categories, categoriesMap } = storeToRefs(useCategoriesStore());
  const { data: userSettings } = useUserSettings();
  const payday = computed(() => userSettings.value?.payday ?? 1);
  const now = useNow({ interval: NOW_REFRESH_MS });

  const periodQueryKey = computed(() => toPeriodKey(selectedPeriod()));

  const hasExcludedStats = computed(() => excludedCategoryIds.value.length > 0);

  const periodLabel = computed(() => {
    const from = selectedPeriod().from;
    const to = selectedPeriod().to;

    // The headline covers the whole selection, so the current month names both ends instead of today.
    if (isSameMonth(now.value, to) && isSameMonth(from, to)) {
      return formatDayRange({ period: { from, to }, format: formatLocal });
    }

    if (isSameMonth(from, to)) {
      return format(to, 'MMMM yyyy');
    }

    const isFromMonthStart = from.getDate() === 1;
    const endOfToMonth = new Date(to.getFullYear(), to.getMonth() + 1, 0);
    const isToMonthEnd = to.getDate() === endOfToMonth.getDate();

    if (isFromMonthStart && isToMonthEnd) {
      return `${format(from, 'MMM yyyy')} - ${format(to, 'MMM yyyy')}`;
    }

    return `${format(from, 'MMM d, yyyy')} - ${format(to, 'MMM d, yyyy')}`;
  });

  const includesScheduled = computed(() => includePlanned.value || includeRecurring.value);

  const excludedKey = computed(
    () => `${excludedCategoryIds.value.join(',')}:planned-${includePlanned.value}:recurring-${includeRecurring.value}`,
  );
  const excludePlannedParam = computed(() => !includePlanned.value || undefined);
  // `undefined` at the root keeps the stats endpoint's default roll-up to root categories.
  const levelCategoryIds = computed(() =>
    drilledCategoryId.value
      ? getLevelCategoryIds({
          scopeId: drilledCategoryId.value,
          categories: categories.value,
          excludedIds: excludedCategoryIds.value,
        })
      : undefined,
  );
  const levelKey = computed(() => `${metric.value}:${levelCategoryIds.value?.join(',') ?? 'root'}`);

  const fetchSpendings = ({ from, to }: { from: Date; to: Date }) =>
    getSpendingsByCategories({
      from,
      to,
      type: metricTransactionType({ metric: metric.value }),
      categoryIds: levelCategoryIds.value,
      excludedCategoryIds: excludedCategoryIds.value.length > 0 ? excludedCategoryIds.value : undefined,
      excludePlanned: excludePlannedParam.value,
      includeRecurring: includeRecurring.value || undefined,
    });

  const {
    data: spendingsByCategories,
    isFetching: isSpendingsByCategoriesFetching,
    isError,
    isPlaceholderData,
    refetch: refetchCurrent,
  } = useQuery({
    queryKey: [...VUE_QUERY_CACHE_KEYS.widgetExpensesStructureTotal, periodQueryKey, excludedKey, levelKey],
    queryFn: () => fetchSpendings(selectedPeriod()),
    staleTime: Infinity,
    placeholderData: keepPreviousData,
    enabled: isScheduledConfigReady,
  });

  const comparison = computed(() =>
    getPeriodComparison({ period: selectedPeriod(), now: now.value, payday: payday.value }),
  );
  const isMonthToDate = computed(() => comparison.value.isMonthToDate);
  const toDatePeriodKey = computed(() => toPeriodKey(comparison.value.current));
  const prevPeriodKey = computed(() => toPeriodKey(comparison.value.previous));

  // The headline total covers the whole month, including planned and recurring amounts still ahead,
  // so the elapsed days need a total of their own.
  const {
    data: toDateSpendings,
    isFetching: isToDateFetching,
    isError: isToDateError,
    refetch: refetchToDate,
  } = useQuery({
    queryKey: [...VUE_QUERY_CACHE_KEYS.widgetExpensesStructureTotal, toDatePeriodKey, excludedKey, levelKey],
    queryFn: () => fetchSpendings(comparison.value.current),
    staleTime: Infinity,
    enabled: computed(() => isScheduledConfigReady.value && isMonthToDate.value),
  });

  const {
    data: prevSpendingsByCategories,
    isFetching: isPrevSpendingsFetching,
    isError: isPrevError,
    isPlaceholderData: isPrevPlaceholderData,
    refetch: refetchPrev,
  } = useQuery({
    queryKey: [...VUE_QUERY_CACHE_KEYS.widgetExpensesStructurePrevTotal, prevPeriodKey, excludedKey, levelKey],
    queryFn: () => fetchSpendings(comparison.value.previous),
    staleTime: Infinity,
    placeholderData: keepPreviousData,
    enabled: isScheduledConfigReady,
  });

  const isWidgetDataFetching = computed(
    () =>
      isSpendingsByCategoriesFetching.value ||
      isToDateFetching.value ||
      isPrevSpendingsFetching.value ||
      !isScheduledConfigReady.value,
  );

  // Placeholder rows belong to the previous level, so slices keep that level's drill until fresh data lands.
  const dataDrillId = ref(drilledCategoryId.value);
  watch([spendingsByCategories, isPlaceholderData], () => {
    if (!isPlaceholderData.value) dataDrillId.value = drilledCategoryId.value;
  });

  const chartData = computed(() =>
    buildLevelSlices({
      spendings: spendingsByCategories.value ?? {},
      drilledCategoryId: dataDrillId.value,
      categoriesMap: categoriesMap.value,
      excludedCategoryIds: excludedCategoryIds.value,
    }),
  );

  const totalAmount = computed(() =>
    getLevelTotal({ spendings: spendingsByCategories.value ?? {}, excludedCategoryIds: excludedCategoryIds.value }),
  );

  const { displayValue: animatedTotal } = useAnimatedNumber({
    value: totalAmount,
  });

  const comparedTotal = computed<number | null>(() => {
    if (!isMonthToDate.value) return totalAmount.value;
    if (isToDateError.value || !toDateSpendings.value) return null;
    return getLevelTotal({ spendings: toDateSpendings.value, excludedCategoryIds: excludedCategoryIds.value });
  });

  const periodDiff = computed<number | null>(() => {
    // Placeholder rows belong to another period or level, so a percent built on them matches neither side.
    if (isPlaceholderData.value || isPrevPlaceholderData.value) return null;
    if (isPrevError.value || !prevSpendingsByCategories.value || comparedTotal.value === null) return null;
    const prevTotal = getLevelTotal({
      spendings: prevSpendingsByCategories.value,
      excludedCategoryIds: excludedCategoryIds.value,
    });
    return Number(Number(calculatePercentageDifference(comparedTotal.value, prevTotal)).toFixed(2));
  });

  /** The elapsed days' own total, which the percent is built on; null when the headline is what gets compared. */
  const toDateAmount = computed(() => (isMonthToDate.value && periodDiff.value !== null ? comparedTotal.value : null));

  const comparisonLabel = computed(() =>
    isMonthToDate.value
      ? t('dashboard.widgets.expensesStructure.monthToDateComparison', {
          current: formatDayRange({ period: comparison.value.current, format: formatLocal }),
          previous: formatDayRange({ period: comparison.value.previous, format: formatLocal }),
        })
      : t('dashboard.widgets.expensesStructure.vsPreviousPeriod'),
  );

  const isDataEmpty = computed(() => chartData.value.length === 0);
  const hasData = computed(() => spendingsByCategories.value !== undefined);
  const showError = computed(() => isError.value && !hasData.value);

  // `refetch` ignores `enabled`, so the month-to-date request is skipped here when nothing reads it.
  const refetch = () =>
    Promise.all([refetchCurrent(), refetchPrev(), ...(isMonthToDate.value ? [refetchToDate()] : [])]);

  return {
    hasExcludedStats,
    periodLabel,
    includesScheduled,
    isWidgetDataFetching,
    animatedTotal,
    periodDiff,
    toDateAmount,
    comparisonLabel,
    showError,
    refetch,
    chartData,
    isDataEmpty,
    hasData,
    isPlaceholderData,
    totalAmount,
  };
}
