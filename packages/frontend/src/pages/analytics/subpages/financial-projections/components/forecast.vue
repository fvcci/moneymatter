<template>
  <section
    v-if="activeRow"
    class="border-border bg-card @container/forecast flex flex-col gap-4 rounded-lg border p-4"
    :aria-label="$t('analytics.projections.forecast.title')"
  >
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div role="group" class="flex max-w-full min-w-0" :aria-label="$t('analytics.projections.forecast.metric.label')">
        <PillTabs
          :items="metricItems"
          :model-value="metric"
          @update:model-value="(value) => (metric = value as Metric)"
        />
      </div>
      <div class="flex max-w-full min-w-0 items-center gap-2">
        <div role="group" class="flex min-w-0" :aria-label="$t('analytics.projections.forecast.money.label')">
          <PillTabs
            :items="moneyItems"
            :model-value="money"
            @update:model-value="(value) => (money = value as Money)"
          />
        </div>
        <HintIcon :content="$t('analytics.projections.forecast.money.hint')" />
      </div>
    </div>

    <Callout v-if="firstUnmetRow" variant="destructive" role="status">
      <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <span>
          {{
            $t('analytics.projections.forecast.firstUnmet', {
              age: firstUnmetRow.age,
              year: firstUnmetRow.year,
              amount: formatAmount({ amount: toMoney({ amount: firstUnmetRow.shortfall, row: firstUnmetRow }) }),
            })
          }}
        </span>
        <Button
          variant="link"
          size="sm"
          class="text-destructive-text h-auto p-0"
          @click="selectAge({ age: firstUnmetRow.age })"
        >
          {{ $t('analytics.projections.forecast.viewYear') }}
        </Button>
      </div>
    </Callout>

    <div class="grid grid-cols-1 gap-6 @4xl/forecast:grid-cols-[minmax(0,1fr)_19rem] @4xl/forecast:items-start">
      <ForecastChart
        v-model:selected-index="selectedIndex"
        v-model:hovered-index="hoveredIndex"
        :metric-label="metricLabel"
        :plan-name="plan.name"
        :baseline-name="baseline?.name ?? null"
        :points="points"
        :baseline-points="baselinePoints"
        :markers="markers"
        :retirement-year="retirementYear"
        :currency="plan.currency"
        :format-amount="formatAmount"
      />

      <div class="flex min-w-0 flex-col gap-4">
        <div>
          <div class="flex items-center justify-between gap-2">
            <h3 class="font-medium tabular-nums">
              {{ $t('analytics.projections.forecast.yearTitle', { age: activeRow.age, year: activeRow.year }) }}
            </h3>
            <div class="-mr-1 flex shrink-0">
              <DesktopOnlyTooltip :content="$t('analytics.projections.forecast.previousYear')">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  :disabled="selectedIndex === 0"
                  :aria-label="$t('analytics.projections.forecast.previousYear')"
                  @click="stepYear({ by: -1 })"
                >
                  <ChevronLeftIcon class="size-4" />
                </Button>
              </DesktopOnlyTooltip>
              <DesktopOnlyTooltip :content="$t('analytics.projections.forecast.nextYear')">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  :disabled="selectedIndex === rows.length - 1"
                  :aria-label="$t('analytics.projections.forecast.nextYear')"
                  @click="stepYear({ by: 1 })"
                >
                  <ChevronRightIcon class="size-4" />
                </Button>
              </DesktopOnlyTooltip>
            </div>
          </div>
          <p class="sr-only" aria-live="polite">{{ stepAnnouncement }}</p>

          <p class="text-muted-foreground mt-2 text-sm">{{ metricLabel }}</p>
          <p class="text-3xl font-semibold tracking-tight wrap-anywhere">
            {{ formatAmount({ amount: metricValue({ row: activeRow }) }) }}
          </p>
          <template v-if="baseline">
            <p v-if="delta === null" class="text-muted-foreground mt-1 text-sm">
              {{
                $t('analytics.projections.forecast.delta.unavailable', { name: baseline.name, year: activeRow.year })
              }}
            </p>
            <p v-else-if="delta === 0" class="text-muted-foreground mt-1 text-sm">
              {{ $t('analytics.projections.forecast.delta.same', { name: baseline.name }) }}
            </p>
            <i18n-t
              v-else
              keypath="analytics.projections.forecast.delta.versus"
              tag="p"
              class="text-muted-foreground mt-1 text-sm wrap-anywhere"
            >
              <template #amount>
                <span
                  :class="cn('font-medium tabular-nums', delta > 0 ? 'text-success-text' : 'text-destructive-text')"
                >
                  {{ formatSignedAmount({ amount: delta }) }}
                </span>
              </template>
              <template #name>{{ baseline.name }}</template>
            </i18n-t>
          </template>
        </div>

        <dl v-for="group in summaryGroups" :key="group.key" class="text-sm">
          <div
            v-for="item in group.items"
            :key="item.key"
            :class="
              cn('flex items-baseline justify-between gap-4 py-1', item.total && 'border-border mt-1 border-t pt-2')
            "
          >
            <dt :class="cn('min-w-0', item.total ? 'font-medium' : 'text-muted-foreground')">{{ item.label }}</dt>
            <dd
              :class="
                cn(
                  'shrink-0 text-right tabular-nums',
                  item.total && 'font-semibold',
                  item.key === 'shortfall' && item.amount > 0 && 'text-destructive-text font-medium',
                )
              "
            >
              {{ formatAmount({ amount: item.amount }) }}
            </dd>
          </div>
        </dl>

        <div v-if="maxActiveFlows > 0" class="text-sm">
          <h4 class="font-medium">{{ $t('analytics.projections.forecast.plannedThisYear') }}</h4>
          <!-- Sized for the busiest year, so moving across years doesn't shift the page. -->
          <ul class="mt-1" :style="{ minHeight: `${Math.min(maxActiveFlows, MAX_VISIBLE_FLOWS) * FLOW_ROW_REM}rem` }">
            <li v-for="flow in visibleFlows" :key="flow.id" class="flex h-7 items-center gap-2">
              <component
                :is="flow.kind === 'income' ? ArrowDownLeftIcon : ArrowUpRightIcon"
                role="img"
                :aria-label="
                  flow.kind === 'income'
                    ? $t('analytics.projections.forecast.flow.income')
                    : $t('analytics.projections.forecast.flow.expense')
                "
                :class="
                  cn('size-4 shrink-0', flow.kind === 'income' ? 'text-app-income-color' : 'text-app-expense-color')
                "
              />
              <span class="min-w-0 flex-1 truncate">{{ flow.name }}</span>
              <span class="shrink-0 tabular-nums">
                {{ formatAmount({ amount: toMoney({ amount: flow.amount, row: activeRow }) }) }}
              </span>
            </li>
            <li v-if="activeFlows.length === 0" class="text-muted-foreground flex h-7 items-center">
              {{ $t('analytics.projections.forecast.nothingPlanned') }}
            </li>
          </ul>
          <Button
            v-if="maxActiveFlows > MAX_VISIBLE_FLOWS"
            variant="link"
            size="sm"
            :class="cn('h-auto p-0', activeFlows.length <= MAX_VISIBLE_FLOWS && 'invisible')"
            :aria-expanded="areAllFlowsShown"
            @click="areAllFlowsShown = !areAllFlowsShown"
          >
            {{
              areAllFlowsShown
                ? $t('analytics.projections.forecast.showFewer')
                : $t('analytics.projections.forecast.showAll', { count: activeFlows.length })
            }}
          </Button>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import HintIcon from '@/components/common/hint-icon.vue';
import { Button } from '@/components/lib/ui/button';
import { Callout } from '@/components/lib/ui/callout';
import { type PillTabItem, PillTabs } from '@/components/lib/ui/pill-tabs';
import { DesktopOnlyTooltip } from '@/components/lib/ui/tooltip';
import { getSmallestCurrencyUnit, resolveCurrencyDisplay } from '@/js/helpers/currency-decimals';
import { formatUIAmount, maskAmountText } from '@/js/helpers/formatters';
import { cn } from '@/lib/utils';
import type { ProjectionPlan } from '@bt/shared/types';
import { ArrowDownLeftIcon, ArrowUpRightIcon, ChevronLeftIcon, ChevronRightIcon } from '@lucide/vue';
import { useSessionStorage } from '@vueuse/core';
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { createEnumSerializer } from '../../../utils';
import { type ProjectionYear, isFlowActive, project } from '../projection';
import ForecastChart, { type ForecastMarker } from './forecast-chart.vue';

const props = defineProps<{
  plan: ProjectionPlan;
  /** Plan to compare with; shares the plan's currency and start year. */
  baseline: ProjectionPlan | null;
}>();

const { t } = useI18n();

const METRICS = ['netWorth', 'liquid', 'cashFlow'] as const;
type Metric = (typeof METRICS)[number];
const MONEY = ['today', 'future'] as const;
type Money = (typeof MONEY)[number];

/** Matches the `h-7` rows of the planned list. */
const FLOW_ROW_REM = 1.75;
const MAX_VISIBLE_FLOWS = 5;

const metric = useSessionStorage<Metric>('projections-forecast-metric', 'netWorth', {
  serializer: createEnumSerializer({ values: METRICS, fallback: 'netWorth' }),
});
const money = useSessionStorage<Money>('projections-forecast-money', 'today', {
  serializer: createEnumSerializer({ values: MONEY, fallback: 'today' }),
});

const metricItems = computed<PillTabItem[]>(() => [
  { value: 'netWorth', label: t('analytics.projections.forecast.metric.netWorth') },
  { value: 'liquid', label: t('analytics.projections.forecast.metric.liquid') },
  { value: 'cashFlow', label: t('analytics.projections.forecast.metric.cashFlow') },
]);
const moneyItems = computed<PillTabItem[]>(() => [
  { value: 'today', label: t('analytics.projections.forecast.money.today') },
  { value: 'future', label: t('analytics.projections.forecast.money.future') },
]);
const metricLabel = computed(() => metricItems.value.find((item) => item.value === metric.value)?.label ?? '');

const rows = computed(() => project({ plan: props.plan }));
const baselineRows = computed(() => (props.baseline ? project({ plan: props.baseline }) : []));

const toMoney = ({ amount, row }: { amount: number; row: ProjectionYear }) =>
  money.value === 'future' ? amount * row.factor : amount;

const metricValue = ({ row }: { row: ProjectionYear }) => {
  const amounts: Record<Metric, number> = {
    netWorth: row.netWorth,
    liquid: row.cash + row.investments,
    cashFlow: row.netFlow,
  };
  return toMoney({ amount: amounts[metric.value], row });
};

/** Below half a minor unit an amount is floating-point residue, not money. */
const smallestAmount = computed(() => getSmallestCurrencyUnit({ code: props.plan.currency }) / 2);

const points = computed(() =>
  rows.value.map((row) => ({
    age: row.age,
    year: row.year,
    value: metricValue({ row }),
    shortfall: toMoney({ amount: row.shortfall, row }),
  })),
);
const baselinePoints = computed(() =>
  baselineRows.value.map((row) => ({ year: row.year, value: metricValue({ row }) })),
);

/** `null` until the user picks a year, so the selection follows edits to the retirement age. */
const pickedAge = ref<number | null>(null);
const hoveredIndex = ref<number | null>(null);
const stepAnnouncement = ref('');

watch(
  () => props.plan.id,
  () => {
    pickedAge.value = null;
    hoveredIndex.value = null;
    stepAnnouncement.value = '';
  },
);

const selectedIndex = computed({
  get: () => {
    const age = pickedAge.value ?? props.plan.retireAge;
    return Math.max(0, Math.min(rows.value.length - 1, age - props.plan.age));
  },
  set: (index) => {
    pickedAge.value = rows.value[index]?.age ?? null;
  },
});

const activeRow = computed(
  () => rows.value[hoveredIndex.value ?? selectedIndex.value] ?? rows.value[selectedIndex.value],
);
const firstUnmetRow = computed(() => rows.value.find((row) => row.shortfall > 0));

const selectAge = ({ age }: { age: number }) => {
  hoveredIndex.value = null;
  pickedAge.value = age;
};

// Keep small shortfalls visible when the summary rounds larger amounts to whole units.
const formatAmount = ({ amount }: { amount: number }) => {
  const { currency } = props.plan;
  return Math.abs(amount) < 1 || resolveCurrencyDisplay({ code: currency }).isCustom
    ? formatUIAmount(amount, { currency })
    : formatUIAmount(Math.round(amount), { currency, fractionDigits: 0 });
};
const formatSignedAmount = ({ amount }: { amount: number }) =>
  amount > 0 ? maskAmountText({ text: `+${formatAmount({ amount })}` }) : formatAmount({ amount });

const stepYear = ({ by }: { by: number }) => {
  const row = rows.value[selectedIndex.value + by];
  if (!row) return;
  selectAge({ age: row.age });
  stepAnnouncement.value = t('analytics.projections.forecast.chart.valueText', {
    age: row.age,
    year: row.year,
    metric: metricLabel.value,
    amount: formatAmount({ amount: metricValue({ row }) }),
  });
};

/** Against the baseline's same calendar year: `null` when it doesn't reach it, 0 when equal. */
const delta = computed(() => {
  const row = activeRow.value;
  const baselineRow = row && baselineRows.value.find(({ year }) => year === row.year);
  if (!row || !baselineRow) return null;
  const difference = metricValue({ row }) - metricValue({ row: baselineRow });
  return Math.abs(difference) < smallestAmount.value ? 0 : difference;
});

interface SummaryItem {
  key: string;
  label: string;
  amount: number;
  total?: boolean;
}

/**
 * Debt service due but not paid. `netFlow` counts the amount due and `debtPayment` the amount paid, so the cash flow
 * adds up only with this row.
 */
const missedDebtPayment = ({ row }: { row: ProjectionYear }) =>
  row.income - row.spending - row.debtPayment - row.netFlow;

/** Fields that hold money in at least one year; the others are left out of the summary for every year. */
const usedFields = computed(() => {
  const fields = [
    'cash',
    'investments',
    'property',
    'debt',
    'debtPayment',
    'interest',
    'growth',
    'saved',
    'withdrawn',
    'shortfall',
  ] as const;
  const used = new Set<string>(
    fields.filter((field) => rows.value.some((row) => Math.abs(row[field]) >= smallestAmount.value)),
  );
  if (rows.value.some((row) => missedDebtPayment({ row }) >= smallestAmount.value)) used.add('missedDebtPayment');
  return used;
});

const summaryGroups = computed(() => {
  const row = activeRow.value;
  if (!row) return [];
  const pick = (items: SummaryItem[]) =>
    items
      .filter(
        (item) => item.total || usedFields.value.has(item.key) || item.key === 'income' || item.key === 'spending',
      )
      .map((item) => ({ ...item, amount: toMoney({ amount: item.amount, row }) }));

  return [
    {
      key: 'balance',
      items: pick([
        { key: 'cash', label: t('analytics.projections.forecast.rows.cash'), amount: row.cash },
        { key: 'investments', label: t('analytics.projections.forecast.rows.investments'), amount: row.investments },
        { key: 'property', label: t('analytics.projections.forecast.rows.property'), amount: row.property },
        { key: 'debt', label: t('analytics.projections.forecast.rows.debt'), amount: -row.debt },
        {
          key: 'netWorth',
          label: t('analytics.projections.forecast.metric.netWorth'),
          amount: row.netWorth,
          total: true,
        },
      ]),
    },
    {
      key: 'cashFlow',
      items: pick([
        { key: 'income', label: t('analytics.projections.forecast.rows.income'), amount: row.income },
        { key: 'spending', label: t('analytics.projections.forecast.rows.spending'), amount: -row.spending },
        { key: 'debtPayment', label: t('analytics.projections.forecast.rows.debtPayment'), amount: -row.debtPayment },
        {
          key: 'missedDebtPayment',
          label: t('analytics.projections.forecast.rows.missedDebtPayment'),
          amount: -missedDebtPayment({ row }),
        },
        {
          key: 'netFlow',
          label: t('analytics.projections.forecast.metric.cashFlow'),
          amount: row.netFlow,
          total: true,
        },
      ]),
    },
    {
      key: 'changes',
      items: pick([
        { key: 'saved', label: t('analytics.projections.forecast.rows.saved'), amount: row.saved },
        { key: 'withdrawn', label: t('analytics.projections.forecast.rows.withdrawn'), amount: row.withdrawn },
        { key: 'shortfall', label: t('analytics.projections.forecast.rows.shortfall'), amount: row.shortfall },
        { key: 'growth', label: t('analytics.projections.forecast.rows.growth'), amount: row.growth },
        { key: 'interest', label: t('analytics.projections.forecast.rows.interest'), amount: -row.interest },
      ]),
    },
  ].filter((group) => group.items.length > 0);
});

const retirementYear = computed(() => {
  const { age, retireAge, endAge, startYear } = props.plan;
  return retireAge >= age && retireAge <= endAge ? startYear + retireAge - age : null;
});

const resolveFlowAge = ({ value }: { value: number | 'retirement' }) =>
  value === 'retirement' ? props.plan.retireAge : value;

const markers = computed<ForecastMarker[]>(() => {
  const byStart = new Map<string, ForecastMarker>();
  for (const flow of props.plan.flows) {
    const age = resolveFlowAge({ value: flow.start });
    // Flows already running when the plan begins have no start to mark.
    if (
      age < props.plan.age ||
      age > props.plan.endAge ||
      !isFlowActive({ flow, age, retireAge: props.plan.retireAge })
    )
      continue;
    const year = props.plan.startYear + age - props.plan.age;
    const key = `${year}-${flow.kind}`;
    const marker = byStart.get(key) ?? { year, kind: flow.kind, names: [] };
    marker.names.push(flow.name);
    byStart.set(key, marker);
  }
  return [...byStart.values()];
});

const flowsAt = ({ age }: { age: number }) =>
  props.plan.flows.filter((flow) => isFlowActive({ flow, age, retireAge: props.plan.retireAge }));
const activeFlows = computed(() => (activeRow.value ? flowsAt({ age: activeRow.value.age }) : []));
const areAllFlowsShown = ref(false);
const visibleFlows = computed(() =>
  areAllFlowsShown.value ? activeFlows.value : activeFlows.value.slice(0, MAX_VISIBLE_FLOWS),
);
const maxActiveFlows = computed(() => Math.max(0, ...rows.value.map((row) => flowsAt({ age: row.age }).length)));
</script>
