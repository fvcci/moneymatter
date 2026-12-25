<script setup lang="ts">
import { loadBudgetPlan, loadBudgetPlanPeriodView, loadBudgetPlanPeriods, loadBudgetPlans } from '@/api/budget-plans';
import { VUE_QUERY_CACHE_KEYS } from '@/common/const';
import { useFormatCurrency } from '@/composable/formatters';
import { captureException } from '@/lib/sentry';
import { cn } from '@/lib/utils';
import { ROUTES_NAMES } from '@/routes/constants';
import { useAccountsStore, useCategoriesStore, useCurrenciesStore } from '@/stores';
import { useQuery } from '@tanstack/vue-query';
import { storeToRefs } from 'pinia';
import { computed, watch } from 'vue';

import { compareWithBudget, isPayMonthPeriod } from './helpers';

const props = defineProps<{
  payMonthStart: Date;
  spent: number;
  /** Everything the chart leaves out, descendants included. */
  hiddenCategoryIds: string[];
  isSpentFetching: boolean;
  compact: boolean;
}>();

const { baseCurrencyDecimals, formatWholeBaseCurrency } = useFormatCurrency();
const { baseCurrency } = storeToRefs(useCurrenciesStore());
const { formattedCategories } = storeToRefs(useCategoriesStore());
const { accounts, isAccountsFetched, isAccountsError } = storeToRefs(useAccountsStore());

const plansQuery = useQuery({
  queryKey: VUE_QUERY_CACHE_KEYS.budgetPlansList,
  queryFn: loadBudgetPlans,
});
const planId = computed(() => plansQuery.data.value?.find((plan) => !plan.deletedAt)?.id);

const detailsQuery = useQuery({
  queryKey: computed(() => [...VUE_QUERY_CACHE_KEYS.budgetPlan, planId.value]),
  queryFn: () => loadBudgetPlan({ planId: planId.value! }),
  enabled: computed(() => Boolean(planId.value)),
});

const periodsQuery = useQuery({
  queryKey: computed(() => [...VUE_QUERY_CACHE_KEYS.budgetPlanPeriods, planId.value]),
  queryFn: () => loadBudgetPlanPeriods({ planId: planId.value! }),
  enabled: computed(() => Boolean(planId.value)),
});
const periodId = computed(
  () => periodsQuery.data.value?.find((period) => isPayMonthPeriod({ period, start: props.payMonthStart }))?.id,
);

const viewQuery = useQuery({
  queryKey: computed(() => [...VUE_QUERY_CACHE_KEYS.budgetPlanPeriodView, planId.value, periodId.value]),
  queryFn: () => loadBudgetPlanPeriodView({ planId: planId.value!, periodId: periodId.value! }),
  enabled: computed(() => Boolean(planId.value && periodId.value)),
});

const queries = [plansQuery, detailsQuery, periodsQuery, viewQuery];

watch(
  () => queries.map((query) => query.error.value).find(Boolean),
  (error) => {
    if (error) captureException({ error, context: { scope: 'spending-pace-widget:load-budget' } });
  },
);

const comparison = computed(() => {
  if (queries.some((query) => query.isError.value)) return null;
  const details = detailsQuery.data.value;
  const view = viewQuery.data.value;
  if (!details || !view || !isAccountsFetched.value || isAccountsError.value) return null;
  if (details.plan.currencyCode !== baseCurrency.value?.currency?.code) return null;
  return compareWithBudget({
    view,
    planAccountIds: details.accountIds,
    accounts: accounts.value ?? [],
    categories: formattedCategories.value,
    hiddenCategoryIds: props.hiddenCategoryIds,
    payMonthStart: props.payMonthStart,
    spent: props.spent,
    decimals: baseCurrencyDecimals.value,
  });
});

// The chart and the budget refetch separately after a change, so they can disagree until both are done.
const isSettling = computed(
  () => props.isSpentFetching || !isAccountsFetched.value || queries.some((query) => query.isFetching.value),
);
</script>

<template>
  <div v-if="planId" data-testid="sp-budget" class="min-w-0 text-xs">
    <div v-if="isSettling" class="bg-muted/60 h-4 w-40 max-w-full animate-pulse rounded" aria-hidden="true" />
    <router-link
      v-else-if="comparison"
      data-testid="sp-budget-comparison"
      :to="{ name: ROUTES_NAMES.budgetPlan, params: { planId } }"
      :class="
        cn('min-h-6 hover:underline', compact ? 'block truncate' : 'flex flex-wrap items-center gap-x-2 gap-y-0.5')
      "
    >
      <span
        :class="
          cn(
            'font-medium tabular-nums',
            comparison.state === 'over' && 'text-app-expense-color',
            comparison.state === 'ahead' && 'text-warning-text',
          )
        "
      >
        {{
          $t(
            comparison.left < 0
              ? 'dashboard.widgets.spendingPace.budget.over'
              : 'dashboard.widgets.spendingPace.budget.left',
            {
              amount: formatWholeBaseCurrency(Math.abs(comparison.left)),
              total: formatWholeBaseCurrency(comparison.funded),
            },
          )
        }}
      </span>
      <span v-if="!compact && comparison.expectedByToday !== null" class="text-muted-foreground tabular-nums">
        {{
          $t('dashboard.widgets.spendingPace.budget.byToday', {
            amount: formatWholeBaseCurrency(comparison.expectedByToday),
          })
        }}
      </span>
    </router-link>

    <div v-else :class="cn('text-muted-foreground flex gap-x-2 gap-y-0.5', !compact && 'flex-wrap')">
      <span :class="cn(compact && 'min-w-0 truncate')">
        {{ $t('dashboard.widgets.spendingPace.budget.notComparable') }}
      </span>
      <router-link
        data-testid="sp-budget-link"
        class="text-primary-text flex min-h-6 shrink-0 items-center font-medium hover:underline"
        :to="{ name: ROUTES_NAMES.budgetPlan, params: { planId } }"
      >
        {{ $t('dashboard.widgets.spendingPace.budget.view') }}
      </router-link>
    </div>
  </div>
</template>
