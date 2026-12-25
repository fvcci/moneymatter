import { localDayStart, toDayKey } from '@/common/utils/date';
import { userSettingsQueryOptions } from '@/composable/data-queries/user-settings';
import { useQuery } from '@tanstack/vue-query';
import { useNow } from '@vueuse/core';
import { computed } from 'vue';

/** Match the budget API's saved timezone, even when travelling. Budget dates are calendar days. */
export function useBudgetToday() {
  const { data: settings } = useQuery(userSettingsQueryOptions);
  const now = useNow({ interval: 60_000 });
  const formatter = computed(() => {
    const timeZone = settings.value?.timezone;
    if (!timeZone) return null;
    try {
      return new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    } catch {
      // A device with an older timezone database may not know this zone yet.
      return null;
    }
  });
  const day = computed(() => formatter.value?.format(now.value) ?? toDayKey({ date: now.value }));
  return computed(() => localDayStart({ day: day.value }));
}
