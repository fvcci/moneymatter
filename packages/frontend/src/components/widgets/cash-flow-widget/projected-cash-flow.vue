<script lang="ts" setup>
import FitAmount from '@/components/common/fit-amount.vue';
import ResponsivePopover from '@/components/common/responsive-popover.vue';
import FormattedAmountField from '@/components/fields/formatted-amount-field.vue';
import { Button } from '@/components/lib/ui/button';
import { DesktopOnlyTooltip } from '@/components/lib/ui/tooltip';
import { useScheduledConfig } from '@/components/widgets/use-include-planned-config';
import { useFormatCurrency } from '@/composable/formatters';
import { useDateLocale } from '@/composable/use-date-locale';
import { ensureChunkLoaded } from '@/i18n';
import { areAmountsHidden } from '@/js/helpers/formatters';
import { cn } from '@/lib/utils';
import { TRANSACTION_TYPES } from '@bt/shared/types';
import { ChevronRightIcon, RepeatIcon, XIcon } from '@lucide/vue';
import { computed, defineAsyncComponent, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useDashboardWidgetSize } from '../dashboard-widget-context';
import {
  type CashFlowTotals,
  type DatePeriod,
  type UpcomingCashFlow,
  computeProjectedTotals,
  computeRemainingWhatIfPay,
} from './helpers';
import { useRemainingIncomeEstimate } from './use-cash-flow-data';

const QuickAddSubscriptionDialog = defineAsyncComponent(async () => {
  const [dialog] = await Promise.all([
    import('@/pages/planned/subscriptions/components/quick-add-subscription-dialog.vue'),
    ensureChunkLoaded('pages/planned'),
  ]);
  return dialog.default;
});

const INCOME_PREFILL = { transactionType: TRANSACTION_TYPES.income };

const props = defineProps<{
  period: DatePeriod;
  posted: CashFlowTotals;
  /** Null while loading or after a failed load. */
  upcoming: UpcomingCashFlow | null;
  hasError: boolean;
  /** The previous period's days that match what is left of this one; null when there are none. */
  estimateRange: DatePeriod | null;
  excludedCategoryIds: string[];
}>();

const emit = defineEmits<{ retry: [] }>();

const { t } = useI18n();
const { format } = useDateLocale();
const { isShort } = useDashboardWidgetSize();
const { baseCurrencyDecimals, formatBaseCurrency } = useFormatCurrency();
const { includeRecurring, setIncludeRecurring, isSaving } = useScheduledConfig({ recurringDefault: true });

const isOpen = ref(false);
const isSetupOpen = ref(false);
const isSetupMounted = ref(false);

// Kept in memory only: the amount is private and applies to this one period.
const whatIf = ref<{ amount: number; postedIncomeAtEntry: number } | null>(null);
const draftAmount = ref<number | null>(null);

const clearWhatIf = () => {
  whatIf.value = null;
  draftAmount.value = null;
};

watch(() => [props.period.from.getTime(), props.period.to.getTime(), ...props.excludedCategoryIds].join(), clearWhatIf);

const hasUpcomingIncome = computed(() => (props.upcoming?.income ?? 0) > 0);
watch(areAmountsHidden, () => {
  draftAmount.value = null;
});

// The entry is the total still expected. A small scheduled deposit shouldn't hide the rest of a paycheck.
const whatIfPay = computed(() =>
  whatIf.value && props.upcoming
    ? computeRemainingWhatIfPay({
        ...whatIf.value,
        postedIncome: props.posted.income,
        scheduledIncome: props.upcoming.income,
      })
    : null,
);
watch(whatIfPay, (extra) => {
  if (extra === 0) clearWhatIf();
});

const projectedTotals = computed(() =>
  props.upcoming
    ? computeProjectedTotals({
        posted: props.posted,
        upcoming: props.upcoming,
        whatIfPay: whatIfPay.value ?? 0,
      })
    : null,
);

const projectedNet = computed(() => projectedTotals.value?.netFlow ?? null);
defineExpose({ projectedTotals, whatIfPay });

const caption = computed(() => {
  if (!props.upcoming) return '';
  if (whatIfPay.value !== null) {
    return t('dashboard.widgets.cashFlow.includesWhatIf', { amount: formatBaseCurrency(whatIfPay.value) });
  }
  if (!hasUpcomingIncome.value) return t('dashboard.widgets.cashFlow.noUpcomingIncome');
  return t('dashboard.widgets.cashFlow.upcomingSummary', {
    income: formatBaseCurrency(props.upcoming.income),
    bills: formatBaseCurrency(props.upcoming.expenses),
  });
});

const canEnterPay = computed(() => !areAmountsHidden.value && !whatIf.value);
const estimate = useRemainingIncomeEstimate({
  range: () => props.estimateRange,
  excludedCategoryIds: () => props.excludedCategoryIds,
  isEnabled: () => isOpen.value && !!props.upcoming && canEnterPay.value,
});

const applyWhatIf = ({ amount }: { amount: number | null }) => {
  if (!amount || amount <= Math.max(0, props.upcoming?.income ?? 0)) return;
  whatIf.value = { amount, postedIncomeAtEntry: props.posted.income };
  draftAmount.value = null;
};

const openSetup = async () => {
  isOpen.value = false;
  await nextTick();
  isSetupMounted.value = true;
  isSetupOpen.value = true;
};

const netColorClass = ({ amount }: { amount: number }) =>
  amount >= 0 ? 'text-app-income-color' : 'text-app-expense-color';
</script>

<template>
  <div class="min-w-0">
    <ResponsivePopover
      v-model:open="isOpen"
      :title="$t('dashboard.widgets.cashFlow.projected')"
      align="end"
      content-class="w-80"
    >
      <template #trigger>
        <Button
          variant="ghost"
          class="flex h-auto w-full flex-col items-stretch gap-0.5 p-0 text-left whitespace-normal"
          :aria-label="$t('dashboard.widgets.cashFlow.projectionDetails')"
          data-testid="cf-projection-trigger"
        >
          <span class="flex items-center gap-1">
            <FitAmount
              v-if="projectedNet !== null"
              :value="projectedNet"
              signed
              :class="
                cn(
                  'flex-1 font-bold tracking-tight',
                  isShort ? 'text-xl' : 'text-2xl',
                  netColorClass({ amount: projectedNet }),
                )
              "
              data-testid="cf-projected-net"
            />
            <span v-else-if="hasError" class="text-sm">
              {{ $t('dashboard.widgets.cashFlow.projectionError') }}
            </span>
            <span v-else :class="cn('flex items-center', isShort ? 'h-7' : 'h-8')" aria-hidden="true">
              <span class="bg-muted h-5 w-24 animate-pulse rounded" />
            </span>
            <ChevronRightIcon class="text-muted-foreground ml-auto size-4 shrink-0" />
          </span>
          <span v-if="caption" class="text-muted-foreground text-xs font-normal" data-testid="cf-projection-caption">
            <span v-if="!includeRecurring" class="block">{{ $t('dashboard.widgets.cashFlow.recurringOff') }}</span>
            {{ caption }}
          </span>
        </Button>
      </template>

      <div v-if="hasError" class="flex flex-col items-start gap-3 text-sm">
        <p>{{ $t('dashboard.widgets.cashFlow.projectionError') }}</p>
        <Button variant="outline" size="sm" data-testid="cf-projection-retry" @click="emit('retry')">
          {{ $t('dashboard.widgets.cashFlow.projectionRetry') }}
        </Button>
      </div>

      <div v-else-if="!upcoming || projectedNet === null" class="grid animate-pulse gap-2" aria-hidden="true">
        <div v-for="index in 4" :key="index" class="bg-muted h-5 rounded" />
      </div>

      <div v-else class="flex flex-col gap-4 text-sm">
        <dl class="grid grid-cols-[minmax(0,1fr)_max-content] items-center gap-x-4 gap-y-2">
          <div class="col-span-2 grid grid-cols-subgrid">
            <dt class="text-muted-foreground">{{ $t('dashboard.widgets.cashFlow.postedNet') }}</dt>
            <dd class="text-right tabular-nums">{{ formatBaseCurrency(posted.netFlow) }}</dd>
          </div>
          <div class="col-span-2 grid grid-cols-subgrid">
            <dt class="text-muted-foreground">{{ $t('dashboard.widgets.cashFlow.upcomingIncome') }}</dt>
            <dd class="text-right tabular-nums" data-testid="cf-upcoming-income">
              {{ formatBaseCurrency(upcoming.income) }}
            </dd>
          </div>
          <div v-if="whatIfPay !== null" class="col-span-2 grid grid-cols-subgrid items-center">
            <dt class="text-muted-foreground flex items-center gap-1">
              {{ $t('dashboard.widgets.cashFlow.whatIfPay') }}
              <DesktopOnlyTooltip :content="$t('dashboard.widgets.cashFlow.whatIfClear')">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  :aria-label="$t('dashboard.widgets.cashFlow.whatIfClear')"
                  data-testid="cf-what-if-clear"
                  @click="clearWhatIf"
                >
                  <XIcon class="size-4" />
                </Button>
              </DesktopOnlyTooltip>
            </dt>
            <dd class="text-right tabular-nums" data-testid="cf-what-if-amount">
              {{ formatBaseCurrency(whatIfPay) }}
            </dd>
          </div>
          <div class="col-span-2 grid grid-cols-subgrid">
            <dt class="text-muted-foreground">{{ $t('dashboard.widgets.cashFlow.upcomingBills') }}</dt>
            <dd class="text-right tabular-nums" data-testid="cf-upcoming-bills">
              {{ formatBaseCurrency(upcoming.expenses === 0 ? 0 : -upcoming.expenses) }}
            </dd>
          </div>
          <div class="border-border col-span-2 grid grid-cols-subgrid border-t pt-2 font-semibold">
            <dt>{{ $t('dashboard.widgets.cashFlow.projected') }}</dt>
            <dd :class="cn('text-right tabular-nums', netColorClass({ amount: projectedNet }))">
              {{ formatBaseCurrency(projectedNet) }}
            </dd>
          </div>
        </dl>

        <div v-if="!includeRecurring" class="flex items-center justify-between gap-3">
          <p class="text-muted-foreground">{{ $t('dashboard.widgets.cashFlow.recurringOff') }}</p>
          <Button
            variant="outline"
            size="xs"
            class="shrink-0"
            :disabled="isSaving"
            data-testid="cf-projection-include-recurring"
            @click="setIncludeRecurring({ value: true })"
          >
            {{ $t('dashboard.widgets.cashFlow.recurringInclude') }}
          </Button>
        </div>

        <form
          v-if="canEnterPay"
          class="flex flex-col gap-2"
          data-testid="cf-what-if-form"
          @submit.prevent="applyWhatIf({ amount: draftAmount })"
        >
          <div class="flex items-end gap-2">
            <div class="min-w-0 flex-1">
              <FormattedAmountField
                v-model="draftAmount"
                :decimals="baseCurrencyDecimals"
                :label="$t('dashboard.widgets.cashFlow.whatIfLabel')"
                :placeholder="$t('dashboard.widgets.cashFlow.whatIfPlaceholder')"
              />
            </div>
            <Button type="submit" :disabled="!draftAmount || draftAmount <= upcoming.income">
              {{ $t('dashboard.widgets.cashFlow.whatIfApply') }}
            </Button>
          </div>
          <p class="text-muted-foreground text-xs">{{ $t('dashboard.widgets.cashFlow.whatIfHint') }}</p>

          <div v-if="estimate && estimate.income > upcoming.income" class="flex flex-col gap-1">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              data-testid="cf-use-estimate"
              @click="applyWhatIf({ amount: estimate.income })"
            >
              {{ $t('dashboard.widgets.cashFlow.estimateUse', { amount: formatBaseCurrency(estimate.income) }) }}
            </Button>
            <p class="text-muted-foreground text-xs">
              {{
                $t('dashboard.widgets.cashFlow.estimateSource', {
                  from: format(estimate.from, 'MMM d'),
                  to: format(estimate.to, 'MMM d'),
                })
              }}
            </p>
          </div>
        </form>

        <div class="flex flex-col gap-1">
          <Button type="button" variant="outline" size="sm" data-testid="cf-set-up-income" @click="openSetup">
            <RepeatIcon class="size-4" />
            {{ $t('dashboard.widgets.cashFlow.setUpIncome') }}
          </Button>
          <p v-if="!hasUpcomingIncome" class="text-muted-foreground text-xs">
            {{ $t('dashboard.widgets.cashFlow.setUpIncomeHint') }}
          </p>
        </div>
      </div>
    </ResponsivePopover>

    <QuickAddSubscriptionDialog v-if="isSetupMounted" v-model:open="isSetupOpen" :prefill="INCOME_PREFILL" />
  </div>
</template>
