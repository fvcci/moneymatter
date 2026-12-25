import { useUserSettings } from '@/composable/data-queries/user-settings';
import { captureException } from '@/lib/sentry';
import { MAX_PROJECTION_PLANS, type ProjectionPlan } from '@bt/shared/types';
import { useMutation } from '@tanstack/vue-query';
import { cloneDeep, isEqual } from 'lodash-es';
import { computed } from 'vue';

type RefusedChange = 'conflict' | 'limit';
type ProjectionPlanResult = 'ok' | 'error' | RefusedChange;

/** Applies one change to the server's current plans, or says why it can't. */
type PlansChange = (params: { latest: ProjectionPlan[] }) => ProjectionPlan[] | RefusedChange;

/**
 * Saved projection plans. They are stored as one array that a settings patch replaces whole, so
 * every change is rebuilt from freshly fetched settings to keep plans saved in other tabs.
 *
 * `original` is the saved plan a draft started from (`null` for a new plan). When the server's copy
 * no longer matches it, the result is `conflict` and `plans` already holds the server's version.
 * After `ok`, take the next `original` from `plans`: the server trims names, so the saved plan can
 * differ from the submitted draft.
 */
export const useProjectionPlans = () => {
  const { data, isLoading, isLoadingError, refetch, patchAsync } = useUserSettings();

  const plans = computed<ProjectionPlan[]>(() => data.value?.projectionPlans ?? []);

  const { mutateAsync, isPending: isSaving } = useMutation({
    // Mutations in one scope run one at a time, so a queued change sees the previous one's result.
    scope: { id: 'projection-plans' },
    mutationFn: async ({ change }: { change: PlansChange }): Promise<ProjectionPlanResult> => {
      const { data: latestSettings } = await refetch({ throwOnError: true });
      // Falling back to an empty list here would overwrite every saved plan.
      if (!latestSettings) throw new Error('User settings are missing after a refetch');

      const next = change({ latest: latestSettings.projectionPlans ?? [] });
      if (typeof next === 'string') return next;

      await patchAsync({ projectionPlans: next });
      return 'ok';
    },
  });

  const applyChange = async ({ change }: { change: PlansChange }): Promise<ProjectionPlanResult> => {
    try {
      return await mutateAsync({ change });
    } catch (error) {
      captureException({ error, context: { scope: 'projection-plans:apply-change' } });
      return 'error';
    }
  };

  const save = ({
    plan,
    original,
  }: {
    plan: ProjectionPlan;
    original: ProjectionPlan | null;
  }): Promise<ProjectionPlanResult> => {
    // The caller's draft stays editable while the latest settings load.
    const planToSave = cloneDeep(plan);
    const expected = cloneDeep(original);

    return applyChange({
      change: ({ latest }) => {
        const stored = latest.find(({ id }) => id === planToSave.id);

        if (!expected) {
          if (stored) return 'conflict';
          if (latest.length >= MAX_PROJECTION_PLANS) return 'limit';
          return [...latest, planToSave];
        }

        if (!isEqual(stored, expected)) return 'conflict';
        return latest.map((item) => (item.id === planToSave.id ? planToSave : item));
      },
    });
  };

  const remove = ({ original }: { original: ProjectionPlan }): Promise<ProjectionPlanResult> => {
    const expected = cloneDeep(original);

    return applyChange({
      change: ({ latest }) => {
        const stored = latest.find(({ id }) => id === expected.id);

        if (!isEqual(stored, expected)) return 'conflict';
        return latest.filter(({ id }) => id !== expected.id);
      },
    });
  };

  return {
    plans,
    isLoading,
    // Only a failed first load. A failed refetch keeps the loaded plans, and `save` reports it as `error`.
    isError: isLoadingError,
    isSaving,
    refetch,
    save,
    remove,
  };
};
