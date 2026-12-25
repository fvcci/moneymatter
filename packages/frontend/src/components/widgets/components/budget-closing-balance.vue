<script setup lang="ts">
import { loadBudgetPeriodCashSummary, loadBudgetPlanPeriods, loadBudgetPlans } from '@/api/budget-plans';
import { VUE_QUERY_CACHE_KEYS } from '@/common/const';
import { useFormatCurrency } from '@/composable/formatters';
import { ROUTES_NAMES } from '@/routes/constants';
import { useCurrenciesStore } from '@/stores';
import { useQuery } from '@tanstack/vue-query';
import { addDays, format } from 'date-fns';
import { computed } from 'vue';

const props = defineProps<{ period: { from: Date; to: Date } }>();
const { formatBaseCurrency } = useFormatCurrency();
const currencies = useCurrenciesStore();

// Share the Budget panel's queries. Its closing cash already reserves scheduled
// bills and unspent allocations. Adding either again would count them twice.
const plans = useQuery({ queryKey: VUE_QUERY_CACHE_KEYS.budgetPlansList, queryFn: loadBudgetPlans });
const planId = computed(() => {
  const plan = plans.data.value?.find((item) => !item.deletedAt);
  return plan && plan.currencyCode === currencies.baseCurrency?.currency?.code ? plan.id : undefined;
});
const periods = useQuery({
  queryKey: computed(() => [...VUE_QUERY_CACHE_KEYS.budgetPlanPeriods, planId.value]),
  queryFn: () => loadBudgetPlanPeriods({ planId: planId.value! }),
  enabled: computed(() => Boolean(planId.value)),
});
const periodId = computed(() => {
  const current = periods.data.value?.find((period) => period.isCurrent);
  if (
    current?.startDate !== format(props.period.from, 'yyyy-MM-dd') ||
    current.endDate !== format(addDays(props.period.to, 1), 'yyyy-MM-dd')
  )
    return undefined;
  return current.id;
});
const summary = useQuery({
  queryKey: computed(() => [...VUE_QUERY_CACHE_KEYS.budgetPlanPeriodCashSummary, planId.value, periodId.value]),
  queryFn: () => loadBudgetPeriodCashSummary({ planId: planId.value!, periodId: periodId.value! }),
  enabled: computed(() => Boolean(planId.value && periodId.value)),
});
const closing = computed(() => summary.data.value?.cashForecast?.closingBalance);
</script>

<template>
  <router-link
    v-if="planId && periodId && closing != null && !summary.isError.value"
    :to="{ name: ROUTES_NAMES.budgetPlan, params: { planId } }"
    class="text-muted-foreground flex flex-wrap items-baseline justify-between gap-x-2 text-xs hover:underline"
    data-testid="budget-closing-balance"
  >
    <span>{{ $t('dashboard.widgets.common.budgetClosingBalance') }}</span>
    <strong class="text-foreground tabular-nums">{{ formatBaseCurrency(closing) }}</strong>
  </router-link>
</template>
