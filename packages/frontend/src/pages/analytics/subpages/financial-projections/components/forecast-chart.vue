<template>
  <div class="flex min-w-0 flex-col gap-3">
    <div
      ref="containerRef"
      class="focus-visible:ring-ring/25 relative h-80 w-full cursor-crosshair touch-pan-y rounded-md select-none focus-visible:ring-[3px] focus-visible:outline-none @4xl/forecast:h-120"
      role="slider"
      tabindex="0"
      :aria-label="$t('analytics.projections.forecast.chart.ariaLabel', { metric: metricLabel })"
      :aria-valuemin="points[0]?.year"
      :aria-valuemax="points.at(-1)?.year"
      :aria-valuenow="selectedPoint?.year"
      :aria-valuetext="selectedValueText"
      @keydown="onKeydown"
      @pointerdown="onPointerMove"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointerleave="hoveredIndex = null"
      @pointercancel="hoveredIndex = null"
    >
      <svg v-if="isMeasured" class="absolute inset-0 size-full overflow-hidden" aria-hidden="true">
        <defs>
          <clipPath :id="`${clipId}-above`">
            <rect x="0" y="0" :width="innerWidth" :height="zeroY" />
          </clipPath>
          <clipPath :id="`${clipId}-below`">
            <rect x="0" :y="zeroY" :width="innerWidth" :height="Math.max(0, innerHeight - zeroY)" />
          </clipPath>
        </defs>

        <g :transform="`translate(${margin.left},${MARGIN_TOP})`">
          <g v-for="tick in yTicks" :key="tick.value">
            <line :x2="innerWidth" :y1="tick.y" :y2="tick.y" class="stroke-border" />
            <text x="-10" :y="tick.y" dy="0.32em" text-anchor="end" class="fill-muted-foreground text-xs tabular-nums">
              {{ tick.label }}
            </text>
          </g>

          <rect
            v-for="band in unmetBands"
            :key="band.x"
            :x="band.x"
            :width="band.width"
            :height="innerHeight"
            class="fill-destructive/15"
          />

          <line v-if="hasNegative" :x2="innerWidth" :y1="zeroY" :y2="zeroY" class="stroke-muted-foreground/60" />

          <g v-for="tick in xTicks" :key="tick.year" :transform="`translate(${tick.x},${innerHeight})`">
            <line y2="5" class="stroke-border" />
            <text y="19" text-anchor="middle" class="fill-foreground text-xs">
              {{ $t('analytics.projections.forecast.chart.ageTick', { age: tick.age }) }}
            </text>
            <text y="35" text-anchor="middle" class="fill-muted-foreground text-xs tabular-nums">{{ tick.year }}</text>
          </g>

          <g v-if="retirement">
            <line
              :x1="retirement.x"
              :x2="retirement.x"
              :y2="innerHeight"
              class="stroke-muted-foreground"
              stroke-dasharray="3 4"
            />
            <text :x="retirement.x" y="-10" :text-anchor="retirement.anchor" class="fill-foreground text-xs">
              {{ $t('analytics.projections.forecast.chart.retirement') }}
            </text>
          </g>

          <path :d="areaPath" class="fill-primary/10" :clip-path="`url(#${clipId}-above)`" />
          <path v-if="hasNegative" :d="areaPath" class="fill-destructive/15" :clip-path="`url(#${clipId}-below)`" />

          <path
            v-if="baselinePoints.length > 1"
            :d="baselinePath"
            fill="none"
            stroke-width="2"
            stroke-dasharray="6 5"
            stroke-linejoin="round"
            class="stroke-muted-foreground"
          />
          <path
            v-if="points.length > 1"
            :d="planPath"
            fill="none"
            stroke-width="2.5"
            stroke-linejoin="round"
            stroke-linecap="round"
            class="stroke-primary"
          />

          <path
            v-for="marker in placedMarkers"
            :key="`${marker.year}-${marker.kind}`"
            :d="MARKER_PATH"
            :transform="marker.transform"
            stroke-width="1.5"
            :class="cn('stroke-card', marker.kind === 'income' ? 'fill-app-income-color' : 'fill-app-expense-color')"
          />

          <g v-if="activePoint">
            <line
              :x1="xScale(activePoint.year)"
              :x2="xScale(activePoint.year)"
              :y2="innerHeight"
              class="stroke-foreground/50"
            />
            <circle
              v-if="activeBaseline"
              :cx="xScale(activeBaseline.year)"
              :cy="yScale(activeBaseline.value)"
              r="4.5"
              stroke-width="2"
              class="fill-card stroke-muted-foreground"
            />
            <circle
              :cx="xScale(activePoint.year)"
              :cy="yScale(activePoint.value)"
              r="6"
              stroke-width="2"
              class="fill-primary stroke-card"
            />
          </g>
        </g>
      </svg>

      <div
        v-show="tooltip.visible"
        ref="tooltipRef"
        class="pointer-events-none absolute z-10"
        :style="{ left: `${tooltip.x}px`, top: `${tooltip.y}px` }"
        aria-hidden="true"
      >
        <ChartTooltip v-if="activePoint">
          <ChartTooltipHeader>
            {{ $t('analytics.projections.forecast.yearTitle', { age: activePoint.age, year: activePoint.year }) }}
          </ChartTooltipHeader>
          <ChartTooltipRow :label="planName" :value="formatAmount({ amount: activePoint.value })" total />
          <ChartTooltipRow
            v-if="activeBaseline && baselineName"
            :label="$t('analytics.projections.forecast.chart.baseline', { name: baselineName })"
            :value="formatAmount({ amount: activeBaseline.value })"
          />
          <ChartTooltipRow
            v-if="activePoint.shortfall > 0"
            :label="$t('analytics.projections.forecast.rows.shortfall')"
            :value="formatAmount({ amount: activePoint.shortfall })"
            value-class="text-destructive-text"
          />
          <template v-if="activeMarkers.length">
            <ChartTooltipDivider />
            <template v-for="marker in activeMarkers" :key="marker.kind">
              <ChartTooltipSection
                :label="
                  marker.kind === 'income'
                    ? $t('analytics.projections.forecast.chart.incomeStarts')
                    : $t('analytics.projections.forecast.chart.expenseStarts')
                "
              />
              <div v-for="(name, index) in marker.names" :key="index" class="max-w-56 truncate py-0.5">{{ name }}</div>
            </template>
          </template>
        </ChartTooltip>
      </div>
    </div>

    <ul class="text-muted-foreground flex flex-wrap gap-x-5 gap-y-1.5 text-sm">
      <li class="flex min-w-0 items-center gap-2">
        <span class="bg-primary h-0.75 w-5 shrink-0 rounded-full" />
        <span class="truncate">{{ planName }}</span>
      </li>
      <li v-if="baselineName" class="flex min-w-0 items-center gap-2">
        <span class="border-muted-foreground w-5 shrink-0 border-t-2 border-dashed" />
        <span class="truncate">
          {{ $t('analytics.projections.forecast.chart.baseline', { name: baselineName }) }}
        </span>
      </li>
      <li v-if="unmetBands.length" class="flex items-center gap-2">
        <span class="bg-destructive/25 size-3 shrink-0 rounded-xs" />
        {{ $t('analytics.projections.forecast.rows.shortfall') }}
      </li>
      <li v-if="markers.some((marker) => marker.kind === 'income')" class="flex items-center gap-2">
        <TriangleIcon class="text-app-income-color size-3 shrink-0 fill-current" />
        {{ $t('analytics.projections.forecast.chart.incomeStarts') }}
      </li>
      <li v-if="markers.some((marker) => marker.kind === 'expense')" class="flex items-center gap-2">
        <TriangleIcon class="text-app-expense-color size-3 shrink-0 rotate-180 fill-current" />
        {{ $t('analytics.projections.forecast.chart.expenseStarts') }}
      </li>
    </ul>
  </div>
</template>

<script setup lang="ts">
import {
  ChartTooltip,
  ChartTooltipDivider,
  ChartTooltipHeader,
  ChartTooltipRow,
  ChartTooltipSection,
} from '@/components/common/charts/chart-tooltip';
import { useChartTooltipPosition } from '@/composable/charts/use-chart-tooltip-position';
import { formatTinyUIAmount, formatUIAmount } from '@/js/helpers/formatters';
import { cn } from '@/lib/utils';
import { TriangleIcon } from '@lucide/vue';
import { useElementSize } from '@vueuse/core';
import * as d3 from 'd3';
import { computed, reactive, ref, useId } from 'vue';
import { useI18n } from 'vue-i18n';

export interface ForecastPoint {
  age: number;
  year: number;
  /** The charted metric, in the money the user picked (today's or future). */
  value: number;
  /** Spending and debt payments the plan can't cover that year; 0 when it covers them. */
  shortfall: number;
}

/** Planned income or expenses that start in a year, grouped by kind. */
export interface ForecastMarker {
  year: number;
  kind: 'income' | 'expense';
  names: string[];
}

const props = defineProps<{
  metricLabel: string;
  planName: string;
  /** `null` hides the comparison line and its legend entry. */
  baselineName: string | null;
  /** One point per consecutive year. */
  points: ForecastPoint[];
  baselinePoints: { year: number; value: number }[];
  markers: ForecastMarker[];
  /** `null` when retirement is outside the plan's years. */
  retirementYear: number | null;
  currency: string;
  formatAmount: (params: { amount: number }) => string;
}>();

const selectedIndex = defineModel<number>('selectedIndex', { required: true });
const hoveredIndex = defineModel<number | null>('hoveredIndex', { required: true });

const { t } = useI18n();

const MARGIN_TOP = 30;
const MARGIN_RIGHT = 28;
const MARGIN_BOTTOM = 44;
const Y_TICK_COUNT = 5;
const Y_LABEL_CHAR_PX = 7;
const Y_LABEL_PADDING_PX = 16;
const X_TICK_MIN_GAP_PX = 72;
const X_TICK_STEPS = [1, 2, 5, 10, 20, 50];
const RETIREMENT_LABEL_EDGE_PX = 60;
const MARKER_OFFSET_PX = 14;
const MARKER_EDGE_PX = 7;
const MARKER_AREA_PX = 90;
const PAGE_STEP_YEARS = 5;

const MARKER_PATH = d3.symbol(d3.symbolTriangle, MARKER_AREA_PX)() ?? '';

const clipId = useId();
const containerRef = ref<HTMLElement | null>(null);
const tooltipRef = ref<HTMLElement | null>(null);
const { width, height } = useElementSize(containerRef);

const tooltip = reactive({ visible: computed(() => hoveredIndex.value !== null), x: 0, y: 0 });
const { updateTooltipPosition } = useChartTooltipPosition({ containerRef, tooltipRef, tooltip });

const innerHeight = computed(() => Math.max(0, height.value - MARGIN_TOP - MARGIN_BOTTOM));

const yScale = computed(() => {
  const values = [...props.points, ...props.baselinePoints].map((point) => point.value);
  const min = Math.min(0, d3.min(values) ?? 0);
  const max = Math.max(0, d3.max(values) ?? 0);
  return d3
    .scaleLinear()
    .domain(min === max ? [0, 1] : [min, max])
    .nice(Y_TICK_COUNT)
    .range([innerHeight.value, 0]);
});

const yTicks = computed(() => {
  const values = yScale.value.ticks(Y_TICK_COUNT);
  const step = Math.abs((values[1] ?? 1) - (values[0] ?? 0));
  return values.map((value) => ({
    value,
    y: yScale.value(value),
    // Whole-unit labels would repeat on an axis that spans less than a few units (a BTC plan).
    label:
      step < 1
        ? formatUIAmount(value, { currency: props.currency })
        : formatTinyUIAmount({ amount: value, currency: props.currency }),
  }));
});

const margin = computed(() => ({
  left: Math.max(...yTicks.value.map((tick) => tick.label.length)) * Y_LABEL_CHAR_PX + Y_LABEL_PADDING_PX,
}));
const innerWidth = computed(() => Math.max(0, width.value - margin.value.left - MARGIN_RIGHT));
const isMeasured = computed(() => innerWidth.value > 0 && innerHeight.value > 0);

const yearExtent = computed(() => {
  const years = [...props.points, ...props.baselinePoints].map((point) => point.year);
  return { first: d3.min(years) ?? 0, last: d3.max(years) ?? 0 };
});

const xScale = computed(() =>
  d3.scaleLinear().domain([yearExtent.value.first, yearExtent.value.last]).range([0, innerWidth.value]),
);

const xTicks = computed(() => {
  const first = props.points[0];
  if (!first) return [];
  const { first: firstYear, last: lastYear } = yearExtent.value;
  const maxTicks = Math.max(1, Math.floor(innerWidth.value / X_TICK_MIN_GAP_PX));
  const step = X_TICK_STEPS.find((candidate) => (lastYear - firstYear) / candidate <= maxTicks) ?? X_TICK_STEPS.at(-1)!;
  return d3
    .range(firstYear, lastYear + 1)
    .map((year) => ({ year, age: first.age + year - first.year, x: xScale.value(year) }))
    .filter((tick) => tick.age % step === 0);
});

const zeroY = computed(() => yScale.value(0));
const hasNegative = computed(() => (yScale.value.domain()[0] ?? 0) < 0);

const linePath = ({ points }: { points: { year: number; value: number }[] }) =>
  d3
    .line<{ year: number; value: number }>()
    .x((point) => xScale.value(point.year))
    .y((point) => yScale.value(point.value))
    .curve(d3.curveMonotoneX)(points) ?? '';

const planPath = computed(() => linePath({ points: props.points }));
const baselinePath = computed(() => linePath({ points: props.baselinePoints }));
const areaPath = computed(
  () =>
    d3
      .area<ForecastPoint>()
      .x((point) => xScale.value(point.year))
      .y0(zeroY.value)
      .y1((point) => yScale.value(point.value))
      .curve(d3.curveMonotoneX)(props.points) ?? '',
);

/** Consecutive years with a shortfall, merged and widened by half a year on each side. */
const unmetBands = computed(() => {
  const years = yearExtent.value.last - yearExtent.value.first;
  const halfYear = innerWidth.value / Math.max(1, years) / 2;
  const runs: { from: number; to: number }[] = [];
  for (const { year, shortfall } of props.points) {
    if (shortfall <= 0) continue;
    const last = runs.at(-1);
    if (last && last.to === year - 1) last.to = year;
    else runs.push({ from: year, to: year });
  }
  return runs.map(({ from, to }) => {
    const x = Math.max(0, xScale.value(from) - halfYear);
    return { x, width: Math.min(innerWidth.value, xScale.value(to) + halfYear) - x };
  });
});

const retirement = computed(() => {
  if (props.retirementYear === null) return null;
  const x = xScale.value(props.retirementYear);
  const isAtEnd = x > innerWidth.value - RETIREMENT_LABEL_EDGE_PX;
  return { x, anchor: isAtEnd ? 'end' : x < RETIREMENT_LABEL_EDGE_PX ? 'start' : 'middle' };
});

const pointByYear = computed(() => new Map(props.points.map((point) => [point.year, point])));
const baselineByYear = computed(() => new Map(props.baselinePoints.map((point) => [point.year, point])));

/** Income points up from above the line, expenses point down from below it. */
const placedMarkers = computed(() =>
  props.markers.flatMap((marker) => {
    const point = pointByYear.value.get(marker.year);
    if (!point) return [];
    const isIncome = marker.kind === 'income';
    const y = yScale.value(point.value) + (isIncome ? -MARKER_OFFSET_PX : MARKER_OFFSET_PX);
    const clampedY = Math.min(innerHeight.value - MARKER_EDGE_PX, Math.max(MARKER_EDGE_PX, y));
    const rotation = isIncome ? '' : ' rotate(180)';
    return [{ ...marker, transform: `translate(${xScale.value(marker.year)},${clampedY})${rotation}` }];
  }),
);

const selectedPoint = computed(() => props.points[selectedIndex.value]);
const activePoint = computed(() => props.points[hoveredIndex.value ?? selectedIndex.value] ?? selectedPoint.value);
const activeBaseline = computed(() => activePoint.value && baselineByYear.value.get(activePoint.value.year));
const activeMarkers = computed(() => props.markers.filter((marker) => marker.year === activePoint.value?.year));

const selectedValueText = computed(() => {
  const point = selectedPoint.value;
  if (!point) return undefined;
  const baseline = baselineByYear.value.get(point.year);
  const sentences = [
    t('analytics.projections.forecast.chart.valueText', {
      age: point.age,
      year: point.year,
      metric: props.metricLabel,
      amount: props.formatAmount({ amount: point.value }),
    }),
  ];
  if (baseline && props.baselineName) {
    sentences.push(
      t('analytics.projections.forecast.chart.valueTextBaseline', {
        name: props.baselineName,
        amount: props.formatAmount({ amount: baseline.value }),
      }),
    );
  }
  if (point.shortfall > 0) {
    sentences.push(
      t('analytics.projections.forecast.chart.valueTextShortfall', {
        amount: props.formatAmount({ amount: point.shortfall }),
      }),
    );
  }
  return sentences.join(' ');
});

const clampIndex = ({ index }: { index: number }) => Math.min(props.points.length - 1, Math.max(0, index));

const indexAt = ({ clientX }: { clientX: number }) => {
  const first = props.points[0];
  if (!first || !containerRef.value || !isMeasured.value) return null;
  const x = clientX - containerRef.value.getBoundingClientRect().left - margin.value.left;
  return clampIndex({ index: Math.round(xScale.value.invert(x)) - first.year });
};

const onPointerMove = (event: PointerEvent) => {
  hoveredIndex.value = indexAt({ clientX: event.clientX });
  if (hoveredIndex.value !== null) updateTooltipPosition(event);
};

// Selecting on release keeps the year unchanged when a touch turns into a page scroll (pointercancel).
const onPointerUp = (event: PointerEvent) => {
  if (event.button !== 0) return;
  const index = indexAt({ clientX: event.clientX });
  if (index !== null) selectedIndex.value = index;
};

const onKeydown = (event: KeyboardEvent) => {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const targets: Partial<Record<string, number>> = {
    ArrowRight: selectedIndex.value + 1,
    ArrowUp: selectedIndex.value + 1,
    ArrowLeft: selectedIndex.value - 1,
    ArrowDown: selectedIndex.value - 1,
    PageUp: selectedIndex.value + PAGE_STEP_YEARS,
    PageDown: selectedIndex.value - PAGE_STEP_YEARS,
    Home: 0,
    End: props.points.length - 1,
  };
  const index = targets[event.key];
  if (index === undefined) return;
  event.preventDefault();
  // A pointer resting on the chart would otherwise keep its own year on display.
  hoveredIndex.value = null;
  selectedIndex.value = clampIndex({ index });
};
</script>
