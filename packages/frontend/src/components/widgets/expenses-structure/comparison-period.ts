import { type Period, getPayPeriod } from '@/composable/use-period-navigation';
import {
  addDays,
  differenceInCalendarDays,
  differenceInDays,
  endOfDay,
  endOfMonth,
  format as formatWithDefaultLocale,
  isSameDay,
  isSameMonth,
  min,
  startOfMonth,
  subDays,
  subMonths,
} from 'date-fns';

interface PeriodComparison {
  current: Period;
  previous: Period;
  /** True when both sides cover only the days elapsed so far instead of the whole selection. */
  isMonthToDate: boolean;
}

const CALENDAR_PAYDAY = 1;

/** Whether the period is exactly the calendar month or the pay month containing `now`. */
const isMonthInProgress = ({ period, now, payday }: { period: Period; now: Date; payday: number }): boolean =>
  [CALENDAR_PAYDAY, payday].some((startDay) => {
    const current = getPayPeriod({ date: now, payday: startDay });
    return isSameDay(period.from, current.from) && isSameDay(period.to, current.to);
  });

/**
 * The two date ranges the change badge compares.
 *
 * The calendar or pay month in progress compares its elapsed days with as many days from the start
 * of the previous one, which stops at its own last day when it is shorter.
 * A finished or future calendar month compares with the whole previous month, and any other range
 * with the same number of days right before it.
 */
export const getPeriodComparison = ({
  period,
  now,
  payday,
}: {
  period: Period;
  now: Date;
  payday: number;
}): PeriodComparison => {
  const { from, to } = period;

  if (isMonthInProgress({ period, now, payday })) {
    const previousFrom = subMonths(from, 1);
    const sameElapsedDay = addDays(previousFrom, differenceInCalendarDays(now, from));
    return {
      current: { from, to: endOfDay(now) },
      previous: { from: previousFrom, to: endOfDay(min([sameElapsedDay, subDays(from, 1)])) },
      isMonthToDate: true,
    };
  }

  const isFullMonth = isSameMonth(from, to) && from.getDate() === 1 && to.getDate() === endOfMonth(to).getDate();
  if (isFullMonth) {
    const previousFrom = startOfMonth(subMonths(from, 1));
    return { current: period, previous: { from: previousFrom, to: endOfMonth(previousFrom) }, isMonthToDate: false };
  }

  const durationInDays = differenceInDays(to, from) + 1;
  return {
    current: period,
    previous: { from: subDays(from, durationInDays), to: subDays(from, 1) },
    isMonthToDate: false,
  };
};

export const formatDayRange = ({
  period: { from, to },
  format = formatWithDefaultLocale,
}: {
  period: Period;
  format?: (date: Date, pattern: string) => string;
}): string => {
  const start = format(from, 'MMM d');
  return isSameDay(from, to) ? start : `${start} – ${format(to, 'MMM d')}`;
};
