<template>
  <div class="@container/plan-inputs flex flex-col gap-3">
    <CollapsibleSection
      v-for="section in sections"
      :key="section.key"
      v-model:open="openSections[section.key]"
      :title="section.title"
    >
      <template #icon><component :is="section.icon" /></template>
      <template #description>
        <span v-if="section.hasError" class="text-destructive-text">
          {{ $t('analytics.projections.inputs.sectionError') }}
        </span>
        <template v-else>{{ section.summary }}</template>
      </template>

      <FlowsEditor v-if="section.key === 'events'" v-model="plan" :errors="errors.flows" />
      <div v-else class="flex flex-col gap-6">
        <div
          v-for="(group, groupIndex) in section.groups"
          :key="groupIndex"
          class="grid grid-cols-1 gap-4 @md/plan-inputs:grid-cols-2 @3xl/plan-inputs:grid-cols-4"
          :class="
            section.hasError ? 'items-start @md/plan-inputs:[&_.field-label>div:first-child]:min-h-[2lh]' : 'items-end'
          "
        >
          <template v-for="field in group" :key="field.key">
            <FormattedAmountField
              v-if="field.kind === 'money'"
              :model-value="isMasked({ key: field.key }) ? null : toFieldValue({ key: field.key })"
              :label="field.label"
              :placeholder="isMasked({ key: field.key }) ? maskAmountText({ text: '' }) : field.placeholder"
              :decimals="currencyDecimals"
              :error-message="errorText({ key: field.key })"
              @focusin="focusedKey = field.key"
              @focusout="focusedKey = null"
              @update:model-value="setNumber({ key: field.key, value: $event })"
            >
              <template #label-right>
                <span class="flex shrink-0 items-center gap-1.5">
                  {{ field.unit }}
                  <HintIcon v-if="field.hint" size="sm" :content="field.hint" />
                </span>
              </template>
            </FormattedAmountField>
            <InputField
              v-else
              :model-value="toFieldValue({ key: field.key })"
              type="number"
              :decimals="field.kind === 'percent' ? undefined : 0"
              :only-positive="!field.allowNegative"
              :label="field.label"
              :placeholder="field.placeholder"
              :error-message="errorText({ key: field.key })"
              @update:model-value="setNumber({ key: field.key, value: $event })"
            >
              <template #label-right>
                <span class="flex shrink-0 items-center gap-1.5">
                  {{ field.unit }}
                  <HintIcon v-if="field.hint" size="sm" :content="field.hint" />
                </span>
              </template>
              <template v-if="field.kind === 'percent'" #iconTrailing>
                <PercentIcon class="text-muted-foreground size-4" />
              </template>
            </InputField>
          </template>
        </div>
      </div>
    </CollapsibleSection>
  </div>
</template>

<script setup lang="ts">
import CollapsibleSection from '@/components/common/collapsible-section.vue';
import HintIcon from '@/components/common/hint-icon.vue';
import FormattedAmountField from '@/components/fields/formatted-amount-field.vue';
import InputField from '@/components/fields/input-field.vue';
import { useFormatCurrency } from '@/composable';
import { getCurrencyDecimals } from '@/js/helpers/currency-decimals';
import { areAmountsHidden, maskAmountText } from '@/js/helpers/formatters';
import type { ProjectionPlan } from '@bt/shared/types';
import {
  ArrowLeftRightIcon,
  CalendarPlusIcon,
  CalendarRangeIcon,
  PercentIcon,
  TrendingUpIcon,
  WalletIcon,
} from '@lucide/vue';
import { type Component, computed, reactive, ref } from 'vue';
import { useI18n } from 'vue-i18n';

import { yearLabelAtAge } from '../projection';
import { getPlanErrors } from '../validate-plan';
import FlowsEditor from './flows-editor.vue';

type SectionKey = 'timeline' | 'cashFlow' | 'balances' | 'assumptions' | 'events';
type NumberKey = {
  [Key in keyof ProjectionPlan]: ProjectionPlan[Key] extends number ? Key : never;
}[keyof ProjectionPlan];

interface PlanField {
  key: NumberKey;
  kind: 'money' | 'percent' | 'age' | 'year';
  label: string;
  placeholder: string;
  unit?: string;
  hint?: string;
  allowNegative?: boolean;
}

interface PlanSection {
  key: SectionKey;
  title: string;
  icon: Component;
  summary: string;
  groups: PlanField[][];
  hasError: boolean;
}

const plan = defineModel<ProjectionPlan>({ required: true });

const { t } = useI18n();
const { formatWholeOrCompactAmount } = useFormatCurrency();

const openSections = reactive<Record<SectionKey, boolean>>({
  timeline: false,
  cashFlow: true,
  balances: false,
  assumptions: false,
  events: false,
});
const focusedKey = ref<NumberKey | null>(null);

const errors = computed(() => getPlanErrors({ plan: plan.value }));
const currencyDecimals = computed(() => getCurrencyDecimals({ code: plan.value.currency }));

const errorText = ({ key }: { key: NumberKey }): string | undefined => {
  const error = errors.value.fields[key];
  return error && t(error);
};

const toFieldValue = ({ key }: { key: NumberKey }): number | null =>
  Number.isFinite(plan.value[key]) ? plan.value[key] : null;

/** Hidden amounts show only in the field being edited. */
const isMasked = ({ key }: { key: NumberKey }): boolean =>
  areAmountsHidden.value && focusedKey.value !== key && toFieldValue({ key }) !== null;

// A cleared field is NaN, not 0: the plan stays invalid until a number is entered.
const setNumber = ({ key, value }: { key: NumberKey; value: string | number | null }) => {
  plan.value = { ...plan.value, [key]: value === null || value === '' ? NaN : Number(value) };
};

const formatAmount = ({ amount }: { amount: number }): string =>
  formatWholeOrCompactAmount({ amount, currencyCode: plan.value.currency });

const sections = computed<PlanSection[]>(() => {
  const { currency, startYear, age, retireAge, endAge, cash, investments, property, debt, flows } = plan.value;
  const { fields: fieldErrors, flows: flowErrors } = errors.value;
  const perYear = t('analytics.projections.inputs.units.perYear', { currency });
  const amountPlaceholder = t('analytics.projections.inputs.placeholders.amount');
  const agePlaceholder = t('analytics.projections.inputs.placeholders.age');
  const ratePlaceholder = t('analytics.projections.inputs.placeholders.rate');

  const content: Omit<PlanSection, 'hasError'>[] = [
    {
      key: 'cashFlow',
      title: t('analytics.projections.inputs.sections.cashFlow.title'),
      icon: ArrowLeftRightIcon,
      summary: t('analytics.projections.inputs.sections.cashFlow.summary', {
        income: formatAmount({ amount: plan.value.income }),
        spending: formatAmount({ amount: plan.value.spending }),
      }),
      groups: [
        [
          {
            key: 'income',
            kind: 'money',
            label: t('analytics.projections.inputs.fields.income.label'),
            placeholder: amountPlaceholder,
            unit: perYear,
            hint: t('analytics.projections.inputs.fields.income.hint'),
          },
          {
            key: 'raiseRate',
            kind: 'percent',
            label: t('analytics.projections.inputs.fields.raiseRate.label'),
            placeholder: ratePlaceholder,
            hint: t('analytics.projections.inputs.fields.raiseRate.hint'),
            allowNegative: true,
          },
          {
            key: 'spending',
            kind: 'money',
            label: t('analytics.projections.inputs.fields.spending.label'),
            placeholder: amountPlaceholder,
            unit: perYear,
            hint: t('analytics.projections.inputs.fields.spending.hint'),
          },
        ],
        [
          {
            key: 'retirementIncome',
            kind: 'money',
            label: t('analytics.projections.inputs.fields.retirementIncome.label'),
            placeholder: amountPlaceholder,
            unit: perYear,
            hint: t('analytics.projections.inputs.fields.retirementIncome.hint'),
          },
          {
            key: 'retirementSpending',
            kind: 'money',
            label: t('analytics.projections.inputs.fields.retirementSpending.label'),
            placeholder: amountPlaceholder,
            unit: perYear,
            hint: t('analytics.projections.inputs.fields.retirementSpending.hint'),
          },
        ],
      ],
    },
    {
      key: 'timeline',
      title: t('analytics.projections.inputs.sections.timeline.title'),
      icon: CalendarRangeIcon,
      summary: t('analytics.projections.inputs.sections.timeline.summary', { retireAge, endAge }),
      groups: [
        [
          {
            key: 'startYear',
            kind: 'year',
            label: t('analytics.projections.inputs.fields.startYear.label'),
            placeholder: t('analytics.projections.inputs.placeholders.year'),
            hint: t('analytics.projections.inputs.fields.startYear.hint'),
          },
          {
            key: 'age',
            kind: 'age',
            label: t('analytics.projections.inputs.fields.age.label'),
            placeholder: agePlaceholder,
            unit: Number.isInteger(startYear) ? String(startYear) : '',
            hint: t('analytics.projections.inputs.fields.age.hint'),
          },
          {
            key: 'retireAge',
            kind: 'age',
            label: t('analytics.projections.inputs.fields.retireAge.label'),
            placeholder: agePlaceholder,
            unit: yearLabelAtAge({ plan: plan.value, age: retireAge }),
            hint: t('analytics.projections.inputs.fields.retireAge.hint'),
          },
          {
            key: 'endAge',
            kind: 'age',
            label: t('analytics.projections.inputs.fields.endAge.label'),
            placeholder: agePlaceholder,
            unit: yearLabelAtAge({ plan: plan.value, age: endAge }),
            hint: t('analytics.projections.inputs.fields.endAge.hint'),
          },
        ],
      ],
    },
    {
      key: 'balances',
      title: t('analytics.projections.inputs.sections.balances.title'),
      icon: WalletIcon,
      summary: t('analytics.projections.inputs.sections.balances.summary', {
        netWorth: formatAmount({ amount: cash + investments + property - debt }),
      }),
      groups: [
        [
          {
            key: 'cash',
            kind: 'money',
            label: t('analytics.projections.inputs.fields.cash.label'),
            placeholder: amountPlaceholder,
            unit: currency,
          },
          {
            key: 'reserve',
            kind: 'money',
            label: t('analytics.projections.inputs.fields.reserve.label'),
            placeholder: amountPlaceholder,
            unit: currency,
            hint: t('analytics.projections.inputs.fields.reserve.hint'),
          },
          {
            key: 'investments',
            kind: 'money',
            label: t('analytics.projections.inputs.fields.investments.label'),
            placeholder: amountPlaceholder,
            unit: currency,
          },
          {
            key: 'property',
            kind: 'money',
            label: t('analytics.projections.inputs.fields.property.label'),
            placeholder: amountPlaceholder,
            unit: currency,
            hint: t('analytics.projections.inputs.fields.property.hint'),
          },
        ],
        [
          {
            key: 'debt',
            kind: 'money',
            label: t('analytics.projections.inputs.fields.debt.label'),
            placeholder: amountPlaceholder,
            unit: currency,
          },
          {
            key: 'debtRate',
            kind: 'percent',
            label: t('analytics.projections.inputs.fields.debtRate.label'),
            placeholder: ratePlaceholder,
            hint: t('analytics.projections.inputs.fields.debtRate.hint'),
          },
          {
            key: 'debtPayment',
            kind: 'money',
            label: t('analytics.projections.inputs.fields.debtPayment.label'),
            placeholder: amountPlaceholder,
            unit: perYear,
            hint: t('analytics.projections.inputs.fields.debtPayment.hint'),
          },
        ],
      ],
    },
    {
      key: 'assumptions',
      title: t('analytics.projections.inputs.sections.assumptions.title'),
      icon: TrendingUpIcon,
      summary: t('analytics.projections.inputs.sections.assumptions.summary', {
        returnRate: plan.value.returnRate,
        inflation: plan.value.inflation,
      }),
      groups: [
        [
          {
            key: 'returnRate',
            kind: 'percent',
            label: t('analytics.projections.inputs.fields.returnRate.label'),
            placeholder: ratePlaceholder,
            hint: t('analytics.projections.inputs.fields.returnRate.hint'),
            allowNegative: true,
          },
          {
            key: 'inflation',
            kind: 'percent',
            label: t('analytics.projections.inputs.fields.inflation.label'),
            placeholder: ratePlaceholder,
            hint: t('analytics.projections.inputs.fields.inflation.hint'),
          },
          {
            key: 'volatility',
            kind: 'percent',
            label: t('analytics.projections.inputs.fields.volatility.label'),
            placeholder: ratePlaceholder,
            hint: t('analytics.projections.inputs.fields.volatility.hint'),
          },
        ],
      ],
    },
    {
      key: 'events',
      title: t('analytics.projections.inputs.sections.events.title'),
      icon: CalendarPlusIcon,
      summary: t('analytics.projections.inputs.sections.events.summary', { count: flows.length }, flows.length),
      groups: [],
    },
  ];

  return content.map((section) => ({
    ...section,
    hasError:
      section.key === 'events'
        ? Boolean(fieldErrors.flows) || flowErrors.some((flow) => Object.keys(flow).length > 0)
        : section.groups.flat().some(({ key }) => fieldErrors[key]),
  }));
});
</script>
