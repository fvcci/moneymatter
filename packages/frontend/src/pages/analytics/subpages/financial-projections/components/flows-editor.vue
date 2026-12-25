<template>
  <div class="@container/flows">
    <div v-if="plan.flows.length === 0" class="flex flex-col items-center py-4 text-center">
      <div class="bg-muted mb-3 flex size-12 items-center justify-center rounded-full">
        <CalendarPlusIcon class="text-muted-foreground size-6" />
      </div>
      <h3 class="mb-1 font-semibold">{{ $t('analytics.projections.inputs.events.emptyTitle') }}</h3>
      <p class="text-muted-foreground text-sm">{{ $t('analytics.projections.inputs.events.emptyDescription') }}</p>
    </div>

    <ul v-else class="divide-border divide-y">
      <li v-for="(row, index) in rows" :key="row.flow.id">
        <Collapsible :open="openId === row.flow.id" @update:open="setOpen({ id: row.flow.id, open: $event })">
          <CollapsibleTrigger
            class="hover:bg-hover focus-visible:ring-ring/25 flex w-full items-center gap-3 rounded-md px-2 py-2.5 text-start transition-colors focus-visible:ring-[3px] focus-visible:outline-hidden"
          >
            <span class="min-w-0 flex-1">
              <span class="block truncate text-sm font-medium">
                {{ row.flow.name.trim() || $t('analytics.projections.inputs.events.unnamed') }}
              </span>
              <span :class="cn('block text-xs', row.error ? 'text-destructive-text' : 'text-muted-foreground')">
                {{ row.error ?? row.timing }}
              </span>
            </span>
            <span
              v-if="row.amount"
              :class="
                cn(
                  'shrink-0 text-sm tabular-nums',
                  row.flow.kind === 'income' ? 'text-app-income-color' : 'text-app-expense-color',
                )
              "
            >
              {{ row.amount }}
            </span>
            <ChevronDownIcon
              :class="
                cn('text-muted-foreground size-4 shrink-0 transition-transform', openId === row.flow.id && 'rotate-180')
              "
            />
          </CollapsibleTrigger>

          <CollapsibleContent>
            <div class="flex flex-col gap-4 px-2 pt-2 pb-4">
              <div :class="FIELD_GRID_CLASS">
                <InputField
                  :model-value="row.flow.name"
                  :autofocus="addedId === row.flow.id"
                  :label="$t('analytics.projections.inputs.events.name')"
                  :placeholder="$t('analytics.projections.inputs.events.namePlaceholder')"
                  :error-message="fieldError({ index, field: 'name' })"
                  @update:model-value="updateFlow({ index, patch: { name: String($event ?? '') } })"
                />
                <SelectField
                  :model-value="kindOptions.find(({ value }) => value === row.flow.kind) ?? null"
                  :values="kindOptions"
                  :label="$t('analytics.projections.inputs.events.kind')"
                  :trigger-aria-label="$t('analytics.projections.inputs.events.kind')"
                  :placeholder="$t('analytics.projections.inputs.events.kindPlaceholder')"
                  @update:model-value="$event && updateFlow({ index, patch: { kind: $event.value } })"
                />
                <FormattedAmountField
                  :model-value="isMasked({ flow: row.flow }) ? null : toFieldValue({ value: row.flow.amount })"
                  :label="$t('analytics.projections.inputs.events.amount')"
                  :placeholder="
                    isMasked({ flow: row.flow })
                      ? maskAmountText({ text: '' })
                      : $t('analytics.projections.inputs.placeholders.amount')
                  "
                  :decimals="currencyDecimals"
                  :error-message="fieldError({ index, field: 'amount' })"
                  @focusin="focusedAmountId = row.flow.id"
                  @focusout="focusedAmountId = null"
                  @update:model-value="updateFlow({ index, patch: { amount: $event ?? NaN } })"
                >
                  <template #label-right>
                    <span class="flex shrink-0 items-center gap-1.5">
                      {{
                        row.flow.end === null
                          ? plan.currency
                          : $t('analytics.projections.inputs.units.perYear', { currency: plan.currency })
                      }}
                      <HintIcon size="sm" :content="$t('analytics.projections.inputs.events.amountHint')" />
                    </span>
                  </template>
                </FormattedAmountField>
              </div>

              <div :class="FIELD_GRID_CLASS">
                <SelectField
                  :model-value="startOptions.find(({ value }) => value === toTiming({ age: row.flow.start })) ?? null"
                  :values="startOptions"
                  :label="$t('analytics.projections.inputs.events.starts')"
                  :trigger-aria-label="$t('analytics.projections.inputs.events.starts')"
                  :placeholder="$t('analytics.projections.inputs.events.startsPlaceholder')"
                  @update:model-value="$event && setStart({ index, timing: $event.value })"
                />
                <InputField
                  v-if="typeof row.flow.start === 'number'"
                  :model-value="toFieldValue({ value: row.flow.start })"
                  type="number"
                  only-positive
                  :decimals="0"
                  :label="$t('analytics.projections.inputs.events.startAge')"
                  :placeholder="$t('analytics.projections.inputs.placeholders.age')"
                  :error-message="fieldError({ index, field: 'start' })"
                  @update:model-value="updateFlow({ index, patch: { start: toAge({ value: $event }) } })"
                >
                  <template #label-right>{{ yearAtAge({ age: row.flow.start }) }}</template>
                </InputField>
                <SelectField
                  :model-value="endOptions.find(({ value }) => value === toTiming({ age: row.flow.end })) ?? null"
                  :values="endOptions"
                  :label="$t('analytics.projections.inputs.events.ends')"
                  :trigger-aria-label="$t('analytics.projections.inputs.events.ends')"
                  :placeholder="$t('analytics.projections.inputs.events.endsPlaceholder')"
                  :error-message="row.flow.end === 'retirement' ? fieldError({ index, field: 'end' }) : undefined"
                  @update:model-value="$event && setEnd({ index, timing: $event.value })"
                >
                  <template #label-right>
                    <HintIcon size="sm" :content="$t('analytics.projections.inputs.events.endsHint')" />
                  </template>
                </SelectField>
                <InputField
                  v-if="typeof row.flow.end === 'number'"
                  :model-value="toFieldValue({ value: row.flow.end })"
                  type="number"
                  only-positive
                  :decimals="0"
                  :label="$t('analytics.projections.inputs.events.endAge')"
                  :placeholder="$t('analytics.projections.inputs.placeholders.age')"
                  :error-message="fieldError({ index, field: 'end' })"
                  @update:model-value="updateFlow({ index, patch: { end: toAge({ value: $event }) } })"
                >
                  <template #label-right>{{ yearAtAge({ age: row.flow.end }) }}</template>
                </InputField>
              </div>

              <Button class="self-start" variant="soft-destructive" size="sm" @click="removeFlow({ index })">
                <Trash2Icon class="size-4" />
                {{ $t('analytics.projections.inputs.events.remove') }}
              </Button>
            </div>
          </CollapsibleContent>
        </Collapsible>
      </li>
    </ul>

    <div :class="cn('mt-3 flex flex-wrap items-center gap-3', plan.flows.length === 0 && 'justify-center')">
      <Button
        ref="addButton"
        variant="outline"
        size="sm"
        :disabled="plan.flows.length >= MAX_PROJECTION_FLOWS"
        @click="addFlow"
      >
        <PlusIcon class="size-4" />
        {{ $t('analytics.projections.inputs.events.add') }}
      </Button>
      <p v-if="plan.flows.length > MAX_PROJECTION_FLOWS" class="text-destructive-text text-sm">
        {{ $t('analytics.projections.inputs.errors.tooManyEvents') }}
      </p>
      <p v-else-if="plan.flows.length === MAX_PROJECTION_FLOWS" class="text-muted-foreground text-sm">
        {{ $t('analytics.projections.inputs.events.limitReached', { count: MAX_PROJECTION_FLOWS }) }}
      </p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { randomId } from '@/common/utils/random-id';
import HintIcon from '@/components/common/hint-icon.vue';
import FormattedAmountField from '@/components/fields/formatted-amount-field.vue';
import InputField from '@/components/fields/input-field.vue';
import SelectField from '@/components/fields/select-field.vue';
import { Button } from '@/components/lib/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/lib/ui/collapsible';
import { useFormatCurrency } from '@/composable';
import { getCurrencyDecimals } from '@/js/helpers/currency-decimals';
import { areAmountsHidden, maskAmountText } from '@/js/helpers/formatters';
import { cn } from '@/lib/utils';
import { MAX_PROJECTION_FLOWS, type ProjectionFlow, type ProjectionPlan } from '@bt/shared/types';
import { CalendarPlusIcon, ChevronDownIcon, PlusIcon, Trash2Icon } from '@lucide/vue';
import { type ComponentPublicInstance, computed, nextTick, ref, useTemplateRef } from 'vue';
import { useI18n } from 'vue-i18n';

import type { FlowErrors } from '../validate-plan';

type Timing = 'age' | 'retirement' | 'once';

const FIELD_GRID_CLASS = 'grid grid-cols-1 items-start gap-4 @md/flows:grid-cols-2 @3xl/flows:grid-cols-4';

const plan = defineModel<ProjectionPlan>({ required: true });

/** Errors per event, in the order of `plan.flows`. */
const props = defineProps<{ errors: FlowErrors[] }>();

const { t } = useI18n();
const { formatWholeOrCompactAmount } = useFormatCurrency();

const openId = ref<string | null>(null);
/** The event added last, whose name takes focus when its editor opens. */
const addedId = ref<string | null>(null);
const focusedAmountId = ref<string | null>(null);
const addButton = useTemplateRef<ComponentPublicInstance>('addButton');

const currencyDecimals = computed(() => getCurrencyDecimals({ code: plan.value.currency }));

const kindOptions = computed<{ value: ProjectionFlow['kind']; label: string }[]>(() => [
  { value: 'expense', label: t('analytics.projections.inputs.events.expense') },
  { value: 'income', label: t('analytics.projections.inputs.events.income') },
]);
const startOptions = computed<{ value: Exclude<Timing, 'once'>; label: string }[]>(() => [
  { value: 'age', label: t('analytics.projections.inputs.events.startAtAge') },
  { value: 'retirement', label: t('analytics.projections.inputs.events.startAtRetirement') },
]);
const endOptions = computed<{ value: Timing; label: string }[]>(() => [
  { value: 'once', label: t('analytics.projections.inputs.events.endOnce') },
  { value: 'age', label: t('analytics.projections.inputs.events.endAtAge') },
  { value: 'retirement', label: t('analytics.projections.inputs.events.endAtRetirement') },
]);

const toFieldValue = ({ value }: { value: number }): number | null => (Number.isFinite(value) ? value : null);

// A cleared age is NaN, so the event stays invalid until a number is entered.
const toAge = ({ value }: { value: string | number | null }): number =>
  value === null || value === '' ? NaN : Number(value);

const toTiming = ({ age }: { age: ProjectionFlow['end'] }): Timing => {
  if (age === null) return 'once';
  return age === 'retirement' ? 'retirement' : 'age';
};

const resolveAge = ({ age }: { age: number | 'retirement' }): number =>
  age === 'retirement' ? plan.value.retireAge : age;

const yearAtAge = ({ age }: { age: number }): string => {
  const year = plan.value.startYear + age - plan.value.age;
  return Number.isInteger(year) ? String(year) : '';
};

/** Hidden amounts show only in the field being edited. */
const isMasked = ({ flow }: { flow: ProjectionFlow }): boolean =>
  areAmountsHidden.value && focusedAmountId.value !== flow.id && Number.isFinite(flow.amount);

const fieldError = ({ index, field }: { index: number; field: keyof ProjectionFlow }): string | undefined => {
  const error = props.errors[index]?.[field];
  return error && t(error);
};

const formatFlowAmount = ({ flow }: { flow: ProjectionFlow }): string | null => {
  if (!Number.isFinite(flow.amount)) return null;
  const formatted = formatWholeOrCompactAmount({ amount: flow.amount, currencyCode: plan.value.currency });
  const amount = maskAmountText({ text: `${flow.kind === 'income' ? '+' : '−'}${formatted}` });
  return flow.end === null ? amount : t('analytics.projections.inputs.events.amountPerYear', { amount });
};

const formatTiming = ({ flow }: { flow: ProjectionFlow }): string => {
  const start = resolveAge({ age: flow.start });
  return flow.end === null
    ? t('analytics.projections.inputs.events.timingOnce', { age: start })
    : t('analytics.projections.inputs.events.timingRange', { start, end: resolveAge({ age: flow.end }) });
};

const rows = computed(() =>
  plan.value.flows.map((flow, index) => {
    const flowErrors = props.errors[index] ?? {};
    // An open editor shows errors next to their fields; the id has no field.
    const error = openId.value === flow.id ? flowErrors.id : Object.values(flowErrors)[0];
    return {
      flow,
      amount: formatFlowAmount({ flow }),
      timing: Object.keys(flowErrors).length > 0 ? null : formatTiming({ flow }),
      error: error ? t(error) : null,
    };
  }),
);

const setOpen = ({ id, open }: { id: string; open: boolean }) => {
  addedId.value = null;
  openId.value = open ? id : null;
};

const updateFlow = ({ index, patch }: { index: number; patch: Partial<ProjectionFlow> }) => {
  plan.value = {
    ...plan.value,
    flows: plan.value.flows.map((flow, position) => (position === index ? { ...flow, ...patch } : flow)),
  };
};

const setStart = ({ index, timing }: { index: number; timing: Exclude<Timing, 'once'> }) => {
  updateFlow({ index, patch: { start: timing === 'age' ? plan.value.age : timing } });
};

const setEnd = ({ index, timing }: { index: number; timing: Timing }) => {
  const endByTiming = { once: null, retirement: 'retirement', age: plan.value.endAge } as const;
  updateFlow({ index, patch: { end: endByTiming[timing] } });
};

const addFlow = () => {
  const id = randomId();
  plan.value = {
    ...plan.value,
    flows: [
      ...plan.value.flows,
      {
        id,
        name: t('analytics.projections.inputs.events.defaultName'),
        kind: 'expense',
        amount: 0,
        start: plan.value.age,
        end: null,
      },
    ],
  };
  addedId.value = id;
  openId.value = id;
};

const removeFlow = async ({ index }: { index: number }) => {
  plan.value = { ...plan.value, flows: plan.value.flows.filter((_, position) => position !== index) };
  openId.value = null;
  // The focused button is gone with its row; without this, keyboard users restart from the top of the page.
  await nextTick();
  (addButton.value?.$el as HTMLElement | undefined)?.focus();
};
</script>
