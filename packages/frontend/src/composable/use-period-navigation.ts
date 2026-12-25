import { type Period, getNextPeriod, getPrevPeriod, isFullMonthPeriod } from '@bt/shared/dashboard/pay-period';
import { differenceInDays } from 'date-fns';
import { type MaybeRefOrGetter, computed, toValue } from 'vue';

export * from '@bt/shared/dashboard/pay-period';

export const usePeriodNavigation = ({
  period,
  payday = 1,
}: {
  period: MaybeRefOrGetter<Period>;
  payday?: MaybeRefOrGetter<number>;
}) => {
  const isFullMonth = computed(() => isFullMonthPeriod({ period: toValue(period), payday: toValue(payday) }));

  const durationDays = computed(() => {
    const p = toValue(period);
    return differenceInDays(p.to, p.from) + 1;
  });

  const prevPeriod = computed(() => getPrevPeriod({ period: toValue(period), payday: toValue(payday) }));
  const nextPeriod = computed(() => getNextPeriod({ period: toValue(period), payday: toValue(payday) }));

  return {
    isFullMonth,
    durationDays,
    prevPeriod,
    nextPeriod,
  };
};
