import { useUserSettings } from '@/composable/data-queries/user-settings';
import { isApiErrorWithCode } from '@/js/errors';
import { captureException } from '@/lib/sentry';
import { API_ERROR_CODES, MAX_PROJECTION_PLANS, type ProjectionPlan } from '@bt/shared/types';
import { useMutation } from '@tanstack/vue-query';
import { cloneDeep, isEqual } from 'lodash-es';
import { computed } from 'vue';

type RefusedChange = 'conflict' | 'limit';
type ProjectionPlanResult = 'ok' | 'error' | RefusedChange;

interface PlansChange {
  /** Applies the change to the server's current plans, or says why it can't. */
  apply: (params: { latest: ProjectionPlan[] }) => ProjectionPlan[] | RefusedChange;
  /** Whether the server's plans already hold the change. */
  isApplied: (params: { latest: ProjectionPlan[] }) => boolean;
}

/**
 * Saved projection plans. They are stored as one array that a settings patch replaces whole, so
 * every change is rebuilt from freshly fetched settings to keep plans saved in other tabs. The patch
 * also carries that fetched list, and the server refuses it when any plan changed in between.
 *
 * `original` is the saved plan a draft started from (`null` for a new plan). When the server's copy
 * no longer matches it, or the server refuses the patch, the result is `conflict` and `plans` is
 * refetched to show the server's version.
 *
 * Submit plans with trimmed names, like the server stores them: when a patch fails, the change counts
 * as saved only if the stored plan equals the submitted one.
 */
export const useProjectionPlans = () => {
  const { data, isLoading, isLoadingError, isRefetchError, refetch, patchAsync } = useUserSettings();

  const plans = computed<ProjectionPlan[]>(() => data.value?.projectionPlans ?? []);

  const fetchLatest = async (): Promise<ProjectionPlan[]> => {
    const { data: latestSettings } = await refetch({ throwOnError: true });
    // Falling back to an empty list here would overwrite every saved plan.
    if (!latestSettings) throw new Error('User settings are missing after a refetch');
    return latestSettings.projectionPlans ?? [];
  };

  // A settings read may be cached. A matching list still needs the server's locked comparison.
  const confirmPlans = async ({ latest }: { latest: ProjectionPlan[] }): Promise<ProjectionPlanResult> => {
    try {
      await patchAsync({ projectionPlans: latest, expectedProjectionPlans: latest });
      return 'ok';
    } catch (error) {
      if (!isApiErrorWithCode(error, API_ERROR_CODES.conflict)) throw error;
      await fetchLatest().catch(() => null);
      return 'conflict';
    }
  };

  /** A response can be lost after the server stored the change. Never reapply the edit blindly. */
  const resolveFailedPatch = async ({
    error,
    change,
  }: {
    error: unknown;
    change: PlansChange;
  }): Promise<ProjectionPlanResult> => {
    const latest = await fetchLatest().catch(() => null);

    if (isApiErrorWithCode(error, API_ERROR_CODES.conflict)) return 'conflict';
    if (!latest) throw error;
    if (change.isApplied({ latest })) return confirmPlans({ latest });

    const next = change.apply({ latest });
    if (typeof next === 'string') return next;
    throw error;
  };

  const { mutateAsync, isPending: isSaving } = useMutation({
    // Mutations in one scope run one at a time, so a queued change sees the previous one's result.
    scope: { id: 'projection-plans' },
    mutationFn: async ({ change }: { change: PlansChange }): Promise<ProjectionPlanResult> => {
      const latest = await fetchLatest();
      // On retry, both the original reply and the read that tried to confirm it may have been lost.
      if (change.isApplied({ latest })) return confirmPlans({ latest });
      const next = change.apply({ latest });
      if (typeof next === 'string') return next;

      try {
        await patchAsync({ projectionPlans: next, expectedProjectionPlans: latest });
        return 'ok';
      } catch (error) {
        return resolveFailedPatch({ error, change });
      }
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
      change: {
        apply: ({ latest }) => {
          const stored = latest.find(({ id }) => id === planToSave.id);

          if (!expected) {
            if (stored) return 'conflict';
            if (latest.length >= MAX_PROJECTION_PLANS) return 'limit';
            return [...latest, planToSave];
          }

          if (!isEqual(stored, expected)) return 'conflict';
          return latest.map((item) => (item.id === planToSave.id ? planToSave : item));
        },
        isApplied: ({ latest }) =>
          isEqual(
            latest.find(({ id }) => id === planToSave.id),
            planToSave,
          ),
      },
    });
  };

  const remove = ({ original }: { original: ProjectionPlan }): Promise<ProjectionPlanResult> => {
    const expected = cloneDeep(original);

    return applyChange({
      change: {
        apply: ({ latest }) => {
          const stored = latest.find(({ id }) => id === expected.id);

          if (!isEqual(stored, expected)) return 'conflict';
          return latest.filter(({ id }) => id !== expected.id);
        },
        isApplied: ({ latest }) => !latest.some(({ id }) => id === expected.id),
      },
    });
  };

  return {
    plans,
    isLoading,
    // Only a failed first load. A failed refetch keeps the loaded plans, and `save` reports it as `error`.
    isError: isLoadingError,
    isRefetchError,
    isSaving,
    refetch,
    save,
    remove,
  };
};
