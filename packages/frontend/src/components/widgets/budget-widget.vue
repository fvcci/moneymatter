<script lang="ts" setup>
import {
  loadBudgetPlanPeriodView,
  loadBudgetPlanPeriods,
  loadBudgetPlanScheduled,
  loadBudgetPlans,
} from '@/api/budget-plans';
import type { DashboardWidgetConfig } from '@/api/user-settings';
import { VUE_QUERY_CACHE_KEYS } from '@/common/const';
import SlidingPanels from '@/components/common/sliding-panels.vue';
import { Button, buttonVariants } from '@/components/lib/ui/button';
import WidgetSettingsPopover from '@/components/widgets/components/widget-settings-popover.vue';
import { ScrollArea } from '@/components/lib/ui/scroll-area';
import { DesktopOnlyTooltip } from '@/components/lib/ui/tooltip';
import { useNotificationCenter } from '@/components/notification-center';
import { useFormatCurrency } from '@/composable/formatters';
import { useDateLocale } from '@/composable/use-date-locale';
import { cn } from '@/lib/utils';
import BudgetLineBars from '@/pages/budget/components/budget-line-bars.vue';
import BudgetLineSpentText from '@/pages/budget/components/budget-line-spent-text.vue';
import { useGridDisplayOptions } from '@/pages/budget/composables/use-grid-display-options';
import {
  aggregatePace,
  availablePillClass,
  formatPeriodShortLabel,
  goalStatusDisplay,
  groupLines,
  linePaceOf,
  paceStateOf,
  periodProgress,
} from '@/pages/budget/helpers';
import { ROUTES_NAMES } from '@/routes/constants';
import { useRootStore } from '@/stores';
import { ArrowLeftIcon, ArrowUpRightIcon, CheckIcon, ChevronRightIcon, WalletIcon } from '@lucide/vue';
import { useQuery } from '@tanstack/vue-query';
import { createReusableTemplate, useElementVisibility, useScroll } from '@vueuse/core';
import { storeToRefs } from 'pinia';
import { type Ref, computed, inject, ref, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { type BudgetWidgetAnnualLine, type BudgetWidgetLine, summarizeBudget } from './budget-widget-summary';
import {
  CATEGORY_SORT_LABELS,
  CATEGORY_SORT_OPTIONS,
  sortCategoryRows,
} from './category-spending-tracker/sort-category-rows';
import ErrorState from './components/error-state.vue';
import WidgetWrapper from './components/widget-wrapper.vue';
import BudgetSkeleton from './skeletons/budget-skeleton.vue';
import { useDashboardWidgetSize } from './dashboard-widget-context';

const { t } = useI18n();
const { isAppInitialized } = storeToRefs(useRootStore());
const { formatBaseCurrency, formatShortBaseCurrency, baseCurrencyDecimals } = useFormatCurrency();
const { formatDay, locale } = useDateLocale();
const { rowBars } = useGridDisplayOptions();
const { addErrorNotification } = useNotificationCenter();
const { isShort } = useDashboardWidgetSize();

const widgetConfigRef = inject<Ref<DashboardWidgetConfig> | null>('dashboard-widget-config', null);
const saveWidgetConfig =
  inject<(params: { id: string; config: Record<string, unknown> }) => Promise<void>>('dashboard-save-widget-config');

const [DefineRing, Ring] = createReusableTemplate<{ strokeWidth: number; showTick?: boolean }>();
// Don't forward the raw amounts to DOM attributes when the displayed values are masked.
const [DefineAmount, Amount] = createReusableTemplate<{ label: string; amount: number }>({ inheritAttrs: false });
const [DefineLine, Line] = createReusableTemplate<{ row: BudgetWidgetLine }>({ inheritAttrs: false });

const plansQuery = useQuery({
  queryKey: VUE_QUERY_CACHE_KEYS.budgetPlansList,
  queryFn: loadBudgetPlans,
  enabled: isAppInitialized,
});

const planId = computed(() => plansQuery.data.value?.find((plan) => !plan.deletedAt)?.id);

const periodsQuery = useQuery({
  queryKey: computed(() => [...VUE_QUERY_CACHE_KEYS.budgetPlanPeriods, planId.value]),
  queryFn: () => loadBudgetPlanPeriods({ planId: planId.value! }),
  enabled: computed(() => Boolean(planId.value)),
});

const periodId = computed(() => {
  const list = periodsQuery.data.value ?? [];
  return list.find((period) => period.isCurrent)?.id ?? list[0]?.id;
});

const viewQuery = useQuery({
  queryKey: computed(() => [...VUE_QUERY_CACHE_KEYS.budgetPlanPeriodView, planId.value, periodId.value]),
  queryFn: () => loadBudgetPlanPeriodView({ planId: planId.value!, periodId: periodId.value! }),
  enabled: computed(() => Boolean(planId.value && periodId.value)),
});

const scheduledQuery = useQuery({
  queryKey: computed(() => [...VUE_QUERY_CACHE_KEYS.budgetPlanScheduled, planId.value, periodId.value]),
  queryFn: () => loadBudgetPlanScheduled({ planId: planId.value!, periodId: periodId.value! }),
  enabled: computed(() => Boolean(planId.value && periodId.value)),
});

const queries = [plansQuery, periodsQuery, viewQuery];

const isFetching = computed(() => [...queries, scheduledQuery].some((query) => query.isFetching.value));
const hasNoPlan = computed(() => plansQuery.isSuccess.value && !planId.value);
const hasNoPeriod = computed(() => periodsQuery.isSuccess.value && !periodId.value);
const isError = computed(() => hasNoPeriod.value || queries.some((query) => query.isError.value));
// The plan list is refetched every time: a plan deleted elsewhere fails the other two while the list still looks fine.
const retry = () => {
  for (const query of [...queries, scheduledQuery]) {
    if (query === plansQuery || query.isError.value) void query.refetch();
  }
};

// Keep the last complete set while a payment moves from scheduled bills to activity.
const inputs = computed(() => ({
  planId: planId.value,
  view: viewQuery.data.value,
  periods: periodsQuery.data.value ?? [],
  scheduled: scheduledQuery.isSuccess.value ? (scheduledQuery.data.value ?? null) : null,
}));
const snapshot = computed<typeof inputs.value | null>((previous) => {
  if (isError.value || !planId.value || !periodId.value || !viewQuery.data.value) return null;
  if (isFetching.value || scheduledQuery.isPending.value) {
    if (previous?.planId === planId.value && previous.view?.period.id === periodId.value) return previous;
    // On return to the dashboard the complete pair can already be in the query cache.
    return scheduledQuery.isSuccess.value && viewQuery.isSuccess.value ? inputs.value : null;
  }
  return inputs.value;
});
const view = computed(() => snapshot.value?.view);
const areBillsKnown = computed(() => !!snapshot.value?.scheduled);
const summary = computed(() =>
  snapshot.value && view.value
    ? summarizeBudget({
        view: view.value,
        periods: snapshot.value.periods,
        scheduled: snapshot.value.scheduled,
        decimals: baseCurrencyDecimals.value,
      })
    : null,
);
const everyday = computed(() => summary.value?.everyday);

const RING_RADIUS = 15;
const HEADLINE_RING_STROKE = 3;
const HEADER_RING_STROKE = 6;

const spentPercent = computed(() => everyday.value?.spentPercent ?? 0);
const committedPercent = computed(() => everyday.value?.committedPercent ?? 0);
const remaining = computed(() => everyday.value?.remaining ?? 0);
const isOver = computed(() => remaining.value < 0);
const planPace = computed(() => aggregatePace({ lines: (everyday.value?.rows ?? []).map((row) => row.line) }));
const isAhead = computed(
  () =>
    paceStateOf({
      spentPercent: spentPercent.value,
      expectedPercent: planPace.value?.expectedPercent ?? null,
      available: remaining.value,
    }) === 'ahead',
);

const RING_CENTER = 18;
const TICK_OVERHANG = 1;
const TICK_STROKE = 0.6;
const ringTick = computed(() => {
  if (!planPace.value) return null;
  const angle = (planPace.value.expectedPercent / 100) * 2 * Math.PI;
  const point = ({ radius }: { radius: number }) => ({
    x: RING_CENTER + radius * Math.cos(angle),
    y: RING_CENTER + radius * Math.sin(angle),
  });
  const reach = HEADLINE_RING_STROKE / 2 + TICK_OVERHANG;
  const from = point({ radius: RING_RADIUS - reach });
  const to = point({ radius: RING_RADIUS + reach });
  return { x1: from.x, y1: from.y, x2: to.x, y2: to.y };
});

const headerHeadline = computed(() =>
  t(isOver.value ? 'dashboard.widgets.budget.headerOver' : 'dashboard.widgets.budget.headerLeft', {
    amount: formatBaseCurrency(Math.abs(remaining.value)),
  }),
);

const headlineLabel = computed(() => {
  if (areBillsKnown.value) {
    return t(isOver.value ? 'dashboard.widgets.budget.overAfterBills' : 'dashboard.widgets.budget.leftAfterBills');
  }
  return t(isOver.value ? 'dashboard.widgets.budget.overBeforeBills' : 'dashboard.widgets.budget.leftBeforeBills');
});

const fundedLabel = ({ funded }: { funded: NonNullable<BudgetWidgetAnnualLine['funded']> }) =>
  funded.since
    ? t('dashboard.widgets.budget.annual.fundedSince', { date: formatDay({ day: funded.since }) })
    : t('dashboard.widgets.budget.annual.funded');

const periodLabel = computed(() =>
  view.value ? formatPeriodShortLabel({ ...view.value.period, locale: locale.value }) : '',
);
const daysLeft = computed(() => (view.value ? periodProgress(view.value.period).daysLeft : 0));

const SORT_OPTIONS = [...CATEGORY_SORT_OPTIONS, 'overspent'] as const;
type BudgetSort = (typeof SORT_OPTIONS)[number];
const SORT_LABELS: Record<BudgetSort, string> = {
  ...CATEGORY_SORT_LABELS,
  overspent: 'dashboard.widgets.budget.sort.overspent',
};

const sortBy = computed<BudgetSort>(
  () => SORT_OPTIONS.find((option) => option === widgetConfigRef?.value?.config?.sortBy) ?? 'custom',
);

const everydayRows = computed(() => {
  const rowById = new Map((everyday.value?.rows ?? []).map((row) => [row.line.lineId, row]));
  const { ungrouped, groups } = groupLines({
    lines: [...rowById.values()].map((row) => row.line),
    groups: view.value?.groups ?? [],
  });
  const rows = [...ungrouped, ...groups.flatMap((section) => section.lines)].map((line) => rowById.get(line.lineId)!);
  if (sortBy.value === 'overspent') return rows.sort((a, b) => a.remaining - b.remaining);
  return sortCategoryRows({ rows, sortBy: sortBy.value, getAmount: (row) => row.line.activity });
});

const isSettingsOpen = ref(false);
const settingsView = ref<'main' | 'sort'>('main');

watch(isSettingsOpen, (open) => {
  if (open) settingsView.value = 'main';
});

const setSortBy = async ({ value }: { value: BudgetSort }) => {
  settingsView.value = 'main';
  if (!saveWidgetConfig || !widgetConfigRef?.value) return;

  try {
    await saveWidgetConfig({ id: widgetConfigRef.value.id, config: { sortBy: value } });
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error(error);
    addErrorNotification(t('errors.api.unexpectedError'));
  }
};

const goalDisplays = computed(
  () =>
    new Map(
      (view.value?.lines ?? []).flatMap((line) =>
        line.goal ? [[line.lineId, goalStatusDisplay({ goal: line.goal })] as const] : [],
      ),
    ),
);

const scrollAreaRef = useTemplateRef<InstanceType<typeof ScrollArea>>('scrollAreaRef');
const scrollRef = computed<HTMLElement | null>(() => scrollAreaRef.value?.viewportRef?.viewportElement ?? null);
const headlineRef = useTemplateRef<HTMLElement>('headlineRef');
const { arrivedState, measure } = useScroll(scrollRef);
// useScroll measures on mount and on scroll only, and the scroll area mounts after the data arrives.
watch([scrollRef, summary], () => measure(), { flush: 'post' });
const isHeadlineVisible = useElementVisibility(headlineRef, {
  scrollTarget: scrollRef,
  initialValue: true,
});
const showHeaderHeadline = computed(() => !!headlineRef.value && !isHeadlineVisible.value);
</script>

<template>
  <DefineRing v-slot="{ strokeWidth, showTick }">
    <svg viewBox="0 0 36 36" class="size-full -rotate-90" aria-hidden="true">
      <circle
        :cx="RING_CENTER"
        :cy="RING_CENTER"
        :r="RING_RADIUS"
        fill="none"
        class="stroke-foreground/10"
        :stroke-width="strokeWidth"
      />
      <circle
        v-if="committedPercent > spentPercent"
        :cx="RING_CENTER"
        :cy="RING_CENTER"
        :r="RING_RADIUS"
        fill="none"
        path-length="100"
        stroke-linecap="round"
        class="stroke-foreground/30 transition-[stroke-dasharray] duration-500"
        :stroke-width="strokeWidth"
        :stroke-dasharray="`${committedPercent} 100`"
      />
      <circle
        v-if="spentPercent > 0"
        :cx="RING_CENTER"
        :cy="RING_CENTER"
        :r="RING_RADIUS"
        fill="none"
        path-length="100"
        stroke-linecap="round"
        :class="
          cn(
            'transition-[stroke-dasharray] duration-500',
            isOver ? 'stroke-app-expense-color' : isAhead ? 'stroke-warning-text' : 'stroke-success-text',
          )
        "
        :stroke-width="strokeWidth"
        :stroke-dasharray="`${spentPercent} 100`"
      />
      <line
        v-if="showTick && ringTick"
        v-bind="ringTick"
        class="stroke-foreground"
        :stroke-width="TICK_STROKE"
        stroke-linecap="round"
      />
    </svg>
  </DefineRing>

  <DefineAmount v-slot="{ label, amount }">
    <div class="flex items-baseline justify-between gap-3">
      <dt class="text-muted-foreground min-w-0">{{ label }}</dt>
      <dd :class="cn('shrink-0 tabular-nums', amount < 0 && 'text-app-expense-color')">
        {{ formatBaseCurrency(amount) }}
      </dd>
    </div>
  </DefineAmount>

  <DefineLine v-slot="{ row: { line, bills, remaining: lineRemaining } }">
    <div class="py-2">
      <span class="flex min-w-0 items-center justify-between gap-3">
        <span class="min-w-0 truncate text-sm font-semibold">{{ line.name }}</span>
        <span
          :class="
            cn(
              'shrink-0',
              availablePillClass({
                amount: lineRemaining,
                underfunded: lineRemaining >= 0 && goalDisplays.get(line.lineId)?.kind === 'underfunded',
                ahead: linePaceOf({ line }).state === 'ahead',
              }),
            )
          "
        >
          {{ formatShortBaseCurrency({ amount: lineRemaining }) }}
        </span>
      </span>
      <BudgetLineBars :line="line" :goal="goalDisplays.get(line.lineId)" :mode="rowBars" />
      <BudgetLineSpentText :line="line" class="mt-1 block truncate text-xs leading-4" />
      <span v-if="bills > 0" class="text-muted-foreground block truncate text-xs leading-4 tabular-nums">
        {{ $t('dashboard.widgets.budget.lineBills', { amount: formatShortBaseCurrency({ amount: bills }) }) }}
      </span>
    </div>
  </DefineLine>

  <WidgetWrapper class="max-md:max-h-96" :is-fetching="isFetching" data-testid="widget-budget">
    <template #title>{{ $t('dashboard.widgets.registry.budget.name') }}</template>
    <template #action>
      <span
        v-if="summary"
        :aria-hidden="!showHeaderHeadline"
        :class="
          cn(
            'mr-1 flex items-center gap-1.5 text-sm font-semibold tabular-nums transition-opacity',
            showHeaderHeadline ? 'opacity-100' : 'pointer-events-none opacity-0',
          )
        "
      >
        <span class="size-4 shrink-0"><Ring :stroke-width="HEADER_RING_STROKE" /></span>
        {{ headerHeadline }}
      </span>

      <WidgetSettingsPopover
        v-if="widgetConfigRef && view"
        v-model:open="isSettingsOpen"
        test-id="budget-widget-settings-btn"
      >
        <SlidingPanels v-model="settingsView" :panels="['main', 'sort']">
          <template #main>
            <header class="border-b px-3 py-2 text-sm font-medium">{{ $t('common.actions.settings') }}</header>
            <div class="flex flex-col p-2">
              <button
                type="button"
                data-testid="budget-widget-settings-sort"
                class="hover:bg-hover flex items-center justify-between gap-2 rounded-md px-2 py-2 text-left transition-colors"
                @click="settingsView = 'sort'"
              >
                <span class="flex flex-col">
                  <span class="text-sm font-medium">{{ $t('dashboard.widgets.categoryTracker.sort.title') }}</span>
                  <span class="text-muted-foreground text-xs">{{ $t(SORT_LABELS[sortBy]) }}</span>
                </span>
                <ChevronRightIcon class="text-muted-foreground size-4" />
              </button>
            </div>
          </template>

          <template #sort>
            <header class="flex items-center gap-2 border-b px-2 py-2">
              <DesktopOnlyTooltip :content="$t('common.actions.back')">
                <Button
                  size="icon-sm"
                  variant="ghost"
                  type="button"
                  :aria-label="$t('common.actions.back')"
                  @click="settingsView = 'main'"
                >
                  <ArrowLeftIcon class="size-4" />
                </Button>
              </DesktopOnlyTooltip>
              <span class="text-sm font-medium">{{ $t('dashboard.widgets.categoryTracker.sort.title') }}</span>
            </header>
            <div class="flex flex-col p-2">
              <button
                v-for="option in SORT_OPTIONS"
                :key="option"
                type="button"
                :data-testid="`budget-widget-sort-${option}`"
                class="hover:bg-hover flex items-center justify-between gap-2 rounded-md px-2 py-2 text-left transition-colors"
                @click="setSortBy({ value: option })"
              >
                <span class="text-sm">{{ $t(SORT_LABELS[option]) }}</span>
                <CheckIcon v-if="sortBy === option" class="text-primary-text size-4" />
              </button>
            </div>
          </template>
        </SlidingPanels>
      </WidgetSettingsPopover>

      <DesktopOnlyTooltip :content="$t('common.actions.viewAll')">
        <span class="inline-flex">
          <router-link
            :class="buttonVariants({ variant: 'ghost', size: 'icon-sm', class: 'text-muted-foreground' })"
            :to="{ name: ROUTES_NAMES.budget }"
            :aria-label="$t('common.actions.viewAll')"
          >
            <ArrowUpRightIcon class="size-4" />
          </router-link>
        </span>
      </DesktopOnlyTooltip>
    </template>

    <ErrorState v-if="isError" :message="$t('errors.api.unexpectedError')" @retry="retry" />

    <div
      v-else-if="hasNoPlan"
      :class="cn('flex flex-col items-center justify-center gap-3 text-center', !isShort && 'min-h-[220px]')"
    >
      <WalletIcon class="text-muted-foreground size-10" />
      <p class="text-muted-foreground text-sm">{{ $t('dashboard.widgets.budget.empty') }}</p>
      <router-link :class="buttonVariants({ variant: 'outline', size: 'sm' })" :to="{ name: ROUTES_NAMES.budget }">
        {{ $t('dashboard.widgets.budget.create') }}
      </router-link>
    </div>

    <BudgetSkeleton v-else-if="!summary" />

    <ScrollArea
      v-else
      ref="scrollAreaRef"
      :class="
        cn(
          '-mx-2 min-h-0 flex-1',
          !arrivedState.bottom && '[mask-image:linear-gradient(to_bottom,black_calc(100%-1.75rem),transparent)]',
        )
      "
      viewport-class="@container/budget px-2 md:overscroll-contain-if-scrollable"
    >
      <div ref="headlineRef" class="flex items-center gap-4 pb-3 @xs/budget:gap-5">
        <div
          class="relative size-20 shrink-0 @xs/budget:size-28"
          role="img"
          :aria-label="$t('dashboard.widgets.budget.ringLabel', { percent: Math.round(spentPercent) })"
        >
          <Ring :stroke-width="HEADLINE_RING_STROKE" :show-tick="true" />
          <div class="absolute inset-0 flex flex-col items-center justify-center">
            <span class="text-lg leading-tight font-bold tabular-nums @xs/budget:text-2xl"
              >{{ Math.round(spentPercent) }}%</span
            >
            <span class="text-muted-foreground text-xs">{{ $t('dashboard.widgets.budget.spent') }}</span>
          </div>
        </div>
        <div class="min-w-0">
          <p v-if="summary.isSplit" class="text-sm font-medium">{{ $t('dashboard.widgets.budget.everyday') }}</p>
          <p
            :class="
              cn(
                'text-2xl leading-tight font-bold tracking-tight wrap-anywhere tabular-nums @xs/budget:text-3xl',
                isOver && 'text-app-expense-color',
                isAhead && 'text-warning-text',
              )
            "
          >
            {{ formatBaseCurrency(Math.abs(remaining)) }}
          </p>
          <p class="text-muted-foreground text-sm">{{ headlineLabel }}</p>
          <p class="text-muted-foreground mt-0.5 text-xs">
            {{ periodLabel }} ·
            {{
              daysLeft > 0
                ? $t('dashboard.widgets.budget.daysLeft', { count: daysLeft }, daysLeft)
                : $t('dashboard.widgets.budget.lastDay')
            }}
          </p>
        </div>
      </div>

      <dl class="grid gap-1 text-sm">
        <Amount :label="$t('dashboard.widgets.budget.limit')" :amount="summary.everyday.limit" />
        <Amount :label="$t('dashboard.widgets.budget.spending')" :amount="summary.everyday.spent" />
        <Amount
          v-if="areBillsKnown"
          :label="$t('dashboard.widgets.budget.upcomingBills')"
          :amount="summary.everyday.bills"
        />
      </dl>

      <div v-if="!areBillsKnown" class="mt-2 flex items-center justify-between gap-3">
        <p class="text-warning-text min-w-0 text-sm">{{ $t('dashboard.widgets.budget.billsUnavailable') }}</p>
        <Button variant="outline" size="xs" class="shrink-0" @click="retry">{{ $t('common.actions.retry') }}</Button>
      </div>
      <p v-if="summary.outsideBills > 0" class="text-muted-foreground mt-2 text-sm">
        {{ $t('dashboard.widgets.budget.outsideBills', { amount: formatBaseCurrency(summary.outsideBills) }) }}
      </p>
      <p v-if="summary.everyday.overCount > 0" class="text-app-expense-color mt-2 text-sm">
        {{
          $t('dashboard.widgets.budget.linesOver', { count: summary.everyday.overCount }, summary.everyday.overCount)
        }}
      </p>

      <section v-if="summary.annual.length" class="mt-4">
        <h4 class="text-sm font-medium">{{ $t('dashboard.widgets.budget.annual.title') }}</h4>
        <div v-for="goal in summary.annual" :key="goal.line.lineId" class="py-2">
          <div class="flex min-w-0 items-center justify-between gap-3">
            <span class="min-w-0 truncate text-sm font-semibold">{{ goal.line.name }}</span>
            <span :class="cn('shrink-0', availablePillClass({ amount: goal.remaining }))">
              {{
                $t('dashboard.widgets.budget.annual.available', {
                  amount: formatShortBaseCurrency({ amount: goal.remaining }),
                })
              }}
            </span>
          </div>
          <dl class="mt-1 grid gap-1 text-sm">
            <Amount :label="$t('dashboard.widgets.budget.annual.target')" :amount="goal.target" />
            <Amount v-if="goal.funded" :label="fundedLabel({ funded: goal.funded })" :amount="goal.funded.amount" />
            <Amount :label="$t('dashboard.widgets.budget.annual.assigned')" :amount="goal.assigned" />
            <Amount v-if="goal.bills > 0" :label="$t('dashboard.widgets.budget.upcomingBills')" :amount="goal.bills" />
            <Amount
              v-if="goal.annualRemaining"
              :label="
                $t('dashboard.widgets.budget.annual.remaining', {
                  date: formatDay({ day: goal.annualRemaining.until }),
                })
              "
              :amount="goal.annualRemaining.amount"
            />
          </dl>
          <router-link
            v-if="!goal.annualRemaining"
            :class="buttonVariants({ variant: 'link', size: 'sm', class: 'px-0' })"
            :to="{ name: ROUTES_NAMES.plannedTrackers }"
          >
            {{ $t('dashboard.widgets.budget.annual.viewTrackers') }}
          </router-link>
        </div>
        <dl class="border-border/60 border-t pt-2 text-sm">
          <Amount :label="$t('dashboard.widgets.budget.total')" :amount="summary.totalRemaining" />
        </dl>
      </section>

      <div v-if="!isShort" class="divide-border/60 mt-2 divide-y">
        <Line v-for="row in everydayRows" :key="row.line.lineId" :row="row" />
      </div>
    </ScrollArea>
  </WidgetWrapper>
</template>
