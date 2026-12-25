<template>
  <div class="@container/projections">
    <Teleport defer :to="`#${ANALYTICS_HEADER_ACTIONS_ID}`">
      <Button size="sm" variant="outline" :disabled="!draft || isSaving || isSeedPending" @click="createPlan">
        <PlusIcon class="size-4" />
        {{ $t('analytics.projections.actions.new') }}
      </Button>
    </Teleport>

    <div v-if="draft" class="flex min-w-0 flex-col gap-4">
      <section class="border-border bg-card flex flex-col gap-3 rounded-lg border p-4">
        <div
          :class="
            cn(
              'grid grid-cols-1 items-end gap-3 @lg/projections:grid-cols-2 @3xl/projections:flex',
              nameError && 'pb-5',
            )
          "
        >
          <SelectField
            v-if="plans.length > 0"
            class="min-w-0 @3xl/projections:w-48 @3xl/projections:shrink-0"
            :model-value="original"
            :values="plans"
            label-key="name"
            value-key="id"
            :label="$t('analytics.projections.plan.label')"
            :trigger-aria-label="$t('analytics.projections.plan.label')"
            :placeholder="$t('analytics.projections.plan.unsaved')"
            :disabled="isSaving"
            @update:model-value="selectPlan({ plan: $event })"
          />
          <InputField
            v-model="draft.name"
            class="min-w-0 @3xl/projections:flex-1"
            :label="$t('analytics.projections.name.label')"
            :placeholder="$t('analytics.projections.name.placeholder')"
            :maxlength="PROJECTION_NAME_MAX_LENGTH"
            :error-message="nameError"
            error-placement="absolute"
          />
          <SelectField
            v-if="otherPlans.length > 0"
            class="min-w-0 @3xl/projections:w-48 @3xl/projections:shrink-0"
            :model-value="selectedCompareOption"
            :values="compareOptions"
            :option-disabled="(option) => option.disabled"
            :label="$t('analytics.projections.compare.label')"
            :trigger-aria-label="$t('analytics.projections.compare.label')"
            :placeholder="$t('analytics.projections.compare.placeholder')"
            @update:model-value="compareId = $event?.value ?? COMPARE_WITH_ORIGINAL"
          >
            <template #label-after>
              <HintIcon :content="$t('analytics.projections.compare.hint')" size="sm" />
            </template>
          </SelectField>

          <div class="flex items-center justify-end gap-2 @3xl/projections:shrink-0">
            <Button
              variant="outline"
              :disabled="isSaving || !(isDirty || isOutdated)"
              @click="confirmDiscard({ action: revert })"
            >
              <Undo2Icon class="size-4" />
              {{ $t('analytics.projections.actions.revert') }}
            </Button>
            <Button :disabled="isSaving || !isValid || !(isDirty || isNew)" @click="save">
              <Loader2Icon v-if="isSaving" class="size-4 animate-spin" />
              <SaveIcon v-else class="size-4" />
              {{ $t('common.actions.save') }}
            </Button>
            <!-- Keep the tooltip outside DropdownMenu: between the menu and its trigger it takes the menu's anchor. -->
            <DesktopOnlyTooltip v-if="!isNew" :content="$t('analytics.projections.actions.more')">
              <span class="inline-flex">
                <DropdownMenu>
                  <DropdownMenuTrigger as-child>
                    <Button
                      variant="outline"
                      size="icon"
                      :disabled="isSaving"
                      :aria-label="$t('analytics.projections.actions.more')"
                    >
                      <EllipsisIcon class="size-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" class="min-w-48">
                    <DropdownMenuItem :disabled="!isValid" @select="saveAsNew">
                      <CopyPlusIcon class="size-4" />
                      {{ $t('analytics.projections.actions.saveAsNew') }}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem class="text-destructive-text" @select="isDeleteOpen = true">
                      <Trash2Icon class="size-4" />
                      {{ $t('analytics.projections.actions.delete') }}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </span>
            </DesktopOnlyTooltip>
          </div>
        </div>

        <div class="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
          <span class="flex items-center gap-1.5">
            {{
              $t('analytics.projections.snapshot', { currency: draft.currency, year: forecastPlan?.startYear ?? '' })
            }}
            <HintIcon :content="$t('analytics.projections.snapshotHint')" size="sm" />
          </span>
          <template v-if="isNew">
            <span v-if="monthsUsed > 0">{{ $t('analytics.projections.seed.monthsUsed', monthsUsed) }}</span>
            <span v-else>{{ $t('analytics.projections.seed.noMonths') }}</span>
          </template>
        </div>
      </section>

      <Callout v-if="isOutdated" variant="warning">{{ $t('analytics.projections.notices.outdated') }}</Callout>
      <Callout v-if="isNew && incomplete" variant="warning">
        {{ $t('analytics.projections.notices.incomplete') }}
      </Callout>
      <Callout v-if="hasOtherCurrency" variant="warning">
        {{
          $t('analytics.projections.notices.otherCurrency', {
            planCurrency: draft.currency,
            baseCurrency: baseCurrency?.currencyCode,
          })
        }}
      </Callout>

      <div class="relative">
        <div
          v-if="forecastPlan"
          :class="cn('transition-opacity', planErrorKey && 'opacity-40')"
          :inert="!!planErrorKey"
        >
          <Forecast :plan="forecastPlan" :baseline="baseline" />
        </div>
        <div
          v-if="planErrorKey"
          role="alert"
          :class="cn('bg-card rounded-lg', forecastPlan && 'absolute inset-x-4 top-4 z-10')"
        >
          <Callout variant="warning" :title="$t('analytics.projections.notices.invalid')">{{
            $t(planErrorKey)
          }}</Callout>
        </div>
      </div>

      <section class="border-border bg-card flex flex-col gap-3 rounded-lg border p-4">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="min-w-0 flex-1 basis-64">
            <h2 class="flex items-center gap-1.5 font-medium">
              {{ $t('analytics.projections.stressTest.title') }}
              <HintIcon :content="$t('analytics.projections.stressTest.hint')" size="sm" />
            </h2>
            <p class="text-sm" aria-live="polite">
              <template v-if="stressResult">
                {{
                  $t('analytics.projections.stressTest.result', {
                    successes: stressResult.successes,
                    trials: stressResult.trials,
                    rate: stressResult.rate,
                  })
                }}
              </template>
              <span v-else class="text-muted-foreground">{{ $t('analytics.projections.stressTest.description') }}</span>
            </p>
          </div>
          <Button variant="outline" :disabled="!!planErrorKey || !!stressResult" @click="runStressTest">
            <DicesIcon class="size-4" />
            {{ $t('analytics.projections.stressTest.run') }}
          </Button>
        </div>
        <Callout v-if="hasYearWithoutSpending" variant="warning">
          {{ $t('analytics.projections.stressTest.noSpending') }}
        </Callout>
      </section>

      <PlanInputs v-model="draft" />
    </div>

    <Callout v-else-if="hasLoadError" variant="warning">
      {{ $t('analytics.projections.loadFailed') }}
      <Button variant="link" size="sm" class="h-auto p-0" @click="retry">{{ $t('common.actions.retry') }}</Button>
    </Callout>

    <div
      v-else
      class="flex animate-pulse flex-col gap-4"
      aria-busy="true"
      :aria-label="$t('analytics.projections.loading')"
    >
      <div class="bg-muted h-28 rounded-lg" />
      <div class="bg-muted h-96 rounded-lg" />
      <div class="bg-muted h-20 rounded-lg" />
      <div class="bg-muted h-48 rounded-lg" />
    </div>

    <ResponsiveAlertDialog
      v-model:open="isDiscardOpen"
      :cancel-label="$t('analytics.projections.discard.keep')"
      :confirm-label="$t('analytics.projections.discard.confirm')"
      confirm-variant="destructive"
      @confirm="discardAndContinue"
    >
      <template #title>{{ $t('analytics.projections.discard.title') }}</template>
      <template #description>{{ $t('analytics.projections.discard.description') }}</template>
    </ResponsiveAlertDialog>

    <ResponsiveAlertDialog
      v-model:open="isDeleteOpen"
      :confirm-label="$t('analytics.projections.actions.delete')"
      confirm-variant="destructive"
      @confirm="deletePlan"
    >
      <template #title>{{ $t('analytics.projections.delete.title', { name: original?.name }) }}</template>
      <template #description>
        {{
          isDirty
            ? $t('analytics.projections.delete.descriptionUnsaved')
            : $t('analytics.projections.delete.description')
        }}
      </template>
    </ResponsiveAlertDialog>
  </div>
</template>

<script setup lang="ts">
import { randomId } from '@/common/utils/random-id';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/common/dropdown-menu';
import HintIcon from '@/components/common/hint-icon.vue';
import ResponsiveAlertDialog from '@/components/common/responsive-alert-dialog.vue';
import InputField from '@/components/fields/input-field.vue';
import SelectField from '@/components/fields/select-field.vue';
import { Button } from '@/components/lib/ui/button';
import { Callout } from '@/components/lib/ui/callout';
import { DesktopOnlyTooltip } from '@/components/lib/ui/tooltip';
import { NotificationType, useNotificationCenter } from '@/components/notification-center';
import { NetworkError } from '@/js/errors';
import { cn } from '@/lib/utils';
import { ANALYTICS_HEADER_ACTIONS_ID } from '@/pages/analytics/utils';
import { ROUTES_NAMES } from '@/routes/constants';
import { useCurrenciesStore } from '@/stores';
import { MAX_PROJECTION_PLANS, PROJECTION_NAME_MAX_LENGTH, type ProjectionPlan } from '@bt/shared/types';
import {
  CopyPlusIcon,
  DicesIcon,
  EllipsisIcon,
  Loader2Icon,
  PlusIcon,
  SaveIcon,
  Trash2Icon,
  Undo2Icon,
} from '@lucide/vue';
import { useEventListener } from '@vueuse/core';
import { cloneDeep, isEqual, omit } from 'lodash-es';
import { storeToRefs } from 'pinia';
import { computed, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router';

import Forecast from './components/forecast.vue';
import PlanInputs from './components/plan-inputs.vue';
import { project, stressTest } from './projection';
import { useProjectionPlans } from './use-projection-plans';
import { useProjectionSeed } from './use-projection-seed';
import { validatePlan } from './validate-plan';

const COMPARE_WITH_ORIGINAL = 'original';

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const { addNotification, removeNotification } = useNotificationCenter();
const PLAN_NOTIFICATION_ID = 'projection-plan';
const notifyPlanError = (text: string) =>
  addNotification({ id: PLAN_NOTIFICATION_ID, type: NotificationType.error, text });
const { baseCurrency } = storeToRefs(useCurrenciesStore());

const {
  plans,
  isLoading: isPlansLoading,
  isError: isPlansError,
  failureReason: plansFailureReason,
  isSaving,
  refetch: refetchPlans,
  save: persistPlan,
  remove: removePlan,
} = useProjectionPlans();
const {
  seed,
  monthsUsed: seedMonthsUsed,
  incomplete: isSeedIncomplete,
  isLoading: isSeedLoading,
  isError: isSeedError,
  refetch: refetchSeed,
} = useProjectionSeed();

// The base currency can arrive after the balances, and a plan can't change its currency later.
const isSeedPending = computed(() => !isSeedError.value && (isSeedLoading.value || !seed.value.currency));
const isSeedReady = computed(() => !isSeedError.value && !isSeedPending.value);

/** The edited copy. */
const draft = ref<ProjectionPlan | null>(null);
/** What `draft` started from: the saved plan, or the seeded values of a new one. */
const base = shallowRef<ProjectionPlan | null>(null);
const isNew = ref(false);
// The notices describe the values the draft was seeded with, so a later refetch must not change them.
const monthsUsed = ref(0);
const incomplete = ref(false);

const original = computed(() => (isNew.value ? null : base.value));
const isDirty = computed(() => !isEqual(draft.value, base.value));

const findStored = ({ id }: { id: string | undefined }) => plans.value.find((plan) => plan.id === id);

/** The saved plan was changed or deleted elsewhere. An unedited draft follows a change by itself. */
const isOutdated = computed(
  () => !isSaving.value && original.value !== null && !isEqual(findStored({ id: original.value.id }), original.value),
);

const setPlanQuery = ({ id }: { id: string | undefined }) => {
  // A save can finish after the user left the page.
  if (route.name !== ROUTES_NAMES.analyticsFinancialProjections || route.query.plan === id) return;
  router.replace({ query: { ...omit(route.query, 'plan'), ...(id && { plan: id }) } });
};

const openPlan = ({ plan }: { plan: ProjectionPlan }) => {
  base.value = cloneDeep(plan);
  draft.value = cloneDeep(plan);
  isNew.value = false;
  setPlanQuery({ id: plan.id });
};

const uniqueName = ({ name }: { name: string }): string => {
  const taken = new Set(plans.value.map((plan) => plan.name.trim().toLowerCase()));
  if (!taken.has(name.toLowerCase())) return name;

  const stem = name.replace(/ \(\d+\)$/, '');
  for (let copy = 2; ; copy++) {
    const suffix = ` (${copy})`;
    const candidate = `${stem.slice(0, PROJECTION_NAME_MAX_LENGTH - suffix.length).trimEnd()}${suffix}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
};

const openSeed = ({ id, name }: Pick<ProjectionPlan, 'id' | 'name'>) => {
  base.value = { ...cloneDeep(seed.value), id, name };
  draft.value = cloneDeep(base.value);
  isNew.value = true;
  monthsUsed.value = seedMonthsUsed.value;
  incomplete.value = isSeedIncomplete.value;
  setPlanQuery({ id: undefined });
};

const openNewPlan = () =>
  openSeed({ id: randomId(), name: uniqueName({ name: t('analytics.projections.name.default') }) });

/** Without a saved plan or a seed the page falls back to its loading or error state. */
const openDefault = ({ preferredId, excludedId }: { preferredId?: string; excludedId?: string } = {}) => {
  const available = plans.value.filter((plan) => plan.id !== excludedId);
  const plan = available.find(({ id }) => id === preferredId) ?? available[0];

  if (plan) return openPlan({ plan });
  if (isSeedReady.value) return openNewPlan();
  draft.value = null;
  base.value = null;
  isNew.value = false;
};

const withoutIdentity = ({ plan }: { plan: ProjectionPlan }) => omit(plan, ['id', 'name']);

/** Fetched data opens the first plan and refreshes an unedited one. It never touches edits. */
const syncWithFetched = () => {
  if (isSaving.value) return;

  if (!draft.value || !base.value) {
    if (isPlansLoading.value || isPlansError.value) return;
    openDefault({ preferredId: String(route.query.plan ?? '') });
    return;
  }

  const stored = findStored({ id: draft.value.id });
  if (isNew.value && stored) {
    // The save went through although its response was lost.
    base.value = cloneDeep(stored);
    isNew.value = false;
    setPlanQuery({ id: stored.id });
    return;
  }
  if (isDirty.value) return;

  if (stored && !isEqual(stored, base.value)) openPlan({ plan: stored });
  if (
    isNew.value &&
    isSeedReady.value &&
    !isEqual(withoutIdentity({ plan: seed.value }), withoutIdentity({ plan: base.value }))
  ) {
    openSeed({ id: base.value.id, name: base.value.name });
  }
};
watch([plans, isPlansLoading, isPlansError, isSaving, seed, isSeedReady], syncWithFetched, { immediate: true });

const hasLoadError = computed(() => isPlansError.value || (isSeedError.value && !isPlansLoading.value));
const retry = () => {
  if (isPlansError.value) refetchPlans();
  if (isSeedError.value) refetchSeed();
};

const nameError = computed(() =>
  draft.value?.name.trim() ? undefined : t('analytics.projections.inputs.errors.planName'),
);
// The name field reports its own error, and a blank name doesn't affect the numbers.
const planErrorKey = computed(() =>
  draft.value && base.value ? validatePlan({ plan: { ...draft.value, name: base.value.name } }) : null,
);
const isValid = computed(() => !nameError.value && !planErrorKey.value);

const hasOtherCurrency = computed(
  () => !!draft.value && !!baseCurrency.value && draft.value.currency !== baseCurrency.value.currencyCode,
);

/** The draft, or its last valid version while a field is being retyped, so the page keeps its height. */
const forecastPlan = computed<ProjectionPlan | null>((previous) => {
  if (!draft.value) return null;
  if (!planErrorKey.value) return cloneDeep(draft.value);
  return previous?.id === draft.value.id ? previous : null;
});

const compareId = ref(COMPARE_WITH_ORIGINAL);
const otherPlans = computed(() => plans.value.filter((plan) => plan.id !== draft.value?.id));

const isComparable = ({ plan }: { plan: ProjectionPlan }) =>
  plan.startYear === forecastPlan.value?.startYear &&
  plan.currency === forecastPlan.value.currency &&
  validatePlan({ plan }) === null;

const compareOptions = computed(() => [
  { value: COMPARE_WITH_ORIGINAL, label: t('analytics.projections.compare.original'), disabled: false },
  ...otherPlans.value.map((plan) => ({ value: plan.id, label: plan.name, disabled: !isComparable({ plan }) })),
]);
const selectedCompareOption = computed(
  () =>
    compareOptions.value.find(({ value, disabled }) => value === compareId.value && !disabled) ??
    compareOptions.value[0]!,
);

const baseline = computed<ProjectionPlan | null>(() => {
  const compared = otherPlans.value.find(({ id }) => id === selectedCompareOption.value.value);
  if (compared) return compared;
  if (!forecastPlan.value || !base.value || !isComparable({ plan: base.value })) return null;

  const hasChanges = !isEqual(withoutIdentity({ plan: forecastPlan.value }), withoutIdentity({ plan: base.value }));
  // Both would carry the plan's own name in the chart otherwise.
  return hasChanges ? { ...base.value, name: t('analytics.projections.compare.original') } : null;
});

const forecastInputs = computed(
  () => forecastPlan.value && JSON.stringify(withoutIdentity({ plan: forecastPlan.value })),
);
const lastStressRun = shallowRef<{ inputs: string; successes: number; trials: number; rate: string } | null>(null);
/** Belongs to the exact numbers on screen; any edit hides it. */
const stressResult = computed(() =>
  !planErrorKey.value && lastStressRun.value?.inputs === forecastInputs.value ? lastStressRun.value : null,
);
const runStressTest = () => {
  if (!forecastPlan.value || !forecastInputs.value) return;
  const { successRate, trials } = stressTest({ plan: forecastPlan.value });
  lastStressRun.value = {
    inputs: forecastInputs.value,
    successes: Math.round((successRate / 100) * trials),
    trials,
    rate: `${Number(successRate.toFixed(1))}%`,
  };
};
// A year without spending needs little or no money, so it inflates the success rate.
const hasYearWithoutSpending = computed(
  () => !!forecastPlan.value && project({ plan: forecastPlan.value }).some((year) => year.spending === 0),
);

const isDiscardOpen = ref(false);
let pendingAction: (() => void) | null = null;

const confirmDiscard = ({ action }: { action: () => void }) => {
  if (!isDirty.value) {
    action();
    return;
  }
  pendingAction = action;
  isDiscardOpen.value = true;
};
const discardAndContinue = () => {
  const action = pendingAction;
  pendingAction = null;
  isDiscardOpen.value = false;
  draft.value = cloneDeep(base.value);
  action?.();
};

const selectPlan = ({ plan }: { plan: ProjectionPlan | null }) => {
  if (!plan || plan.id === original.value?.id) return;
  confirmDiscard({ action: () => openPlan({ plan }) });
};

const createPlan = () => {
  if (isSeedError.value) {
    refetchSeed();
    notifyPlanError(t('analytics.projections.errors.seed'));
    return;
  }
  confirmDiscard({ action: openNewPlan });
};

const revert = () => {
  if (isNew.value) {
    draft.value = cloneDeep(base.value);
    return;
  }
  const stored = findStored({ id: base.value?.id });
  if (stored) openPlan({ plan: stored });
  else openDefault();
};

const reportFailure = ({ result }: { result: 'conflict' | 'limit' | 'error' }) => {
  if (result === 'conflict') notifyPlanError(t('analytics.projections.errors.conflict'));
  else if (result === 'limit') {
    notifyPlanError(t('analytics.projections.errors.limit', { max: MAX_PROJECTION_PLANS }));
  } else notifyPlanError(t('common.errors.settingsSaveFailed'));
};

// Reuse a copy's identity if both its save reply and its confirmation were lost.
let unconfirmedCopy: { source: ProjectionPlan; id: string; name: string } | null = null;

const submit = async ({ id, name, expected }: { id: string; name: string; expected: ProjectionPlan | null }) => {
  if (!draft.value || !isValid.value || isSaving.value) return;

  const submitted = cloneDeep(draft.value);
  // Trimmed like the server does, so the saved copy equals the next `original`.
  const plan: ProjectionPlan = {
    ...submitted,
    id,
    name: name.trim(),
    flows: submitted.flows.map((flow) => ({ ...flow, name: flow.name.trim() })),
  };

  const result = await persistPlan({ plan, original: expected });
  if (result !== 'ok') {
    if (id !== submitted.id) {
      // A concurrent change to a different plan can reject confirmation of a copy that already exists.
      const stored = findStored({ id });
      unconfirmedCopy = stored && !isEqual(stored, plan) ? null : { source: submitted, id, name };
    }
    reportFailure({ result });
    return;
  }

  unconfirmedCopy = null;
  const hasNewerEdits = !isEqual(draft.value, submitted);
  const hasNewerName = draft.value.name !== submitted.name;
  base.value = plan;
  isNew.value = false;
  draft.value = hasNewerEdits
    ? { ...draft.value, id: plan.id, name: hasNewerName ? draft.value.name : plan.name }
    : cloneDeep(plan);
  setPlanQuery({ id: plan.id });
  addNotification({ id: PLAN_NOTIFICATION_ID, type: NotificationType.success, text: t('analytics.projections.saved') });
};

const save = () => {
  if (!draft.value) return;
  submit({ id: draft.value.id, name: draft.value.name, expected: original.value });
};

const saveAsNew = () => {
  if (!draft.value) return;
  const copyToRetry = unconfirmedCopy && isEqual(unconfirmedCopy.source, draft.value) ? unconfirmedCopy : null;
  submit({
    id: copyToRetry?.id ?? randomId(),
    name:
      copyToRetry && findStored({ id: copyToRetry.id })
        ? copyToRetry.name
        : uniqueName({ name: draft.value.name.trim() }),
    expected: null,
  });
};

const isDeleteOpen = ref(false);
// On phones a recent notification can cover the bottom sheet's actions.
watch([isDiscardOpen, isDeleteOpen], ([discard, remove]) => {
  if (!discard && !remove) return;
  removeNotification(PLAN_NOTIFICATION_ID);
  if (plansFailureReason.value instanceof NetworkError) removeNotification('api-fetching-error');
});

// A successful automatic retry clears the query error before the network warning expires.
watch(plansFailureReason, (current, previous) => {
  if (!current && previous instanceof NetworkError) removeNotification('api-fetching-error');
});

const deletePlan = async () => {
  isDeleteOpen.value = false;
  if (!original.value || isSaving.value) return;

  const removed = original.value;
  const result = await removePlan({ original: removed });
  if (result !== 'ok') {
    reportFailure({ result });
    return;
  }
  openDefault({ excludedId: removed.id });
  addNotification({
    id: PLAN_NOTIFICATION_ID,
    type: NotificationType.success,
    text: t('analytics.projections.deleted'),
  });
};

onBeforeRouteLeave((to) => {
  if (!isDirty.value) return true;
  confirmDiscard({ action: () => router.push(to.fullPath) });
  return false;
});
useEventListener(window, 'beforeunload', (event) => {
  if (isDirty.value) event.preventDefault();
});
</script>
