import { getPayPeriod } from '@/composable/use-period-navigation';
import { endOfDay, endOfMonth, format } from 'date-fns';

import { formatDayRange, getPeriodComparison } from './comparison-period';

const calendarMonth = ({ year, month }: { year: number; month: number }) => {
  const from = new Date(year, month - 1, 1);
  return { from, to: endOfMonth(from) };
};

const toDays = ({ from, to }: { from: Date; to: Date }) => [format(from, 'yyyy-MM-dd'), format(to, 'yyyy-MM-dd')];

describe('getPeriodComparison', () => {
  it.each([
    {
      name: 'mid-month',
      now: new Date(2026, 11, 25, 15, 30),
      current: ['2026-12-01', '2026-12-25'],
      previous: ['2026-11-01', '2026-11-25'],
    },
    {
      name: 'the first day',
      now: new Date(2026, 11, 1, 0, 0),
      current: ['2026-12-01', '2026-12-01'],
      previous: ['2026-11-01', '2026-11-01'],
    },
    {
      name: 'January against December of the previous year',
      now: new Date(2027, 0, 5),
      current: ['2027-01-01', '2027-01-05'],
      previous: ['2026-12-01', '2026-12-05'],
    },
    {
      name: 'day 31 against a 30-day month',
      now: new Date(2026, 11, 31, 23, 59),
      current: ['2026-12-01', '2026-12-31'],
      previous: ['2026-11-01', '2026-11-30'],
    },
    {
      name: 'day 30 against a 28-day February',
      now: new Date(2026, 2, 30),
      current: ['2026-03-01', '2026-03-30'],
      previous: ['2026-02-01', '2026-02-28'],
    },
    {
      name: 'day 30 against a leap February',
      now: new Date(2028, 2, 30),
      current: ['2028-03-01', '2028-03-30'],
      previous: ['2028-02-01', '2028-02-29'],
    },
    {
      name: 'the last day of a 30-day month against 30 days of a 31-day month',
      now: new Date(2026, 3, 30),
      current: ['2026-04-01', '2026-04-30'],
      previous: ['2026-03-01', '2026-03-30'],
    },
    {
      name: 'the last day of February against 28 days of January',
      now: new Date(2026, 1, 28),
      current: ['2026-02-01', '2026-02-28'],
      previous: ['2026-01-01', '2026-01-28'],
    },
  ])('compares the same elapsed days for the month in progress: $name', ({ now, current, previous }) => {
    const period = calendarMonth({ year: now.getFullYear(), month: now.getMonth() + 1 });
    const comparison = getPeriodComparison({ period, now, payday: 1 });

    expect(comparison.isMonthToDate).toBe(true);
    expect(toDays(comparison.current)).toEqual(current);
    expect(toDays(comparison.previous)).toEqual(previous);
    // A pay period elsewhere in the month does not change how the calendar month compares.
    expect(getPeriodComparison({ period, now, payday: 10 })).toEqual(comparison);
  });

  it.each([
    {
      name: 'mid-period',
      payday: 10,
      now: new Date(2026, 11, 25, 15, 30),
      current: ['2026-12-10', '2026-12-25'],
      previous: ['2026-11-10', '2026-11-25'],
    },
    {
      name: 'on payday',
      payday: 10,
      now: new Date(2026, 11, 10, 0, 0),
      current: ['2026-12-10', '2026-12-10'],
      previous: ['2026-11-10', '2026-11-10'],
    },
    {
      name: 'after the year turns, counting days rather than matching the date',
      payday: 10,
      now: new Date(2027, 0, 5),
      current: ['2026-12-10', '2027-01-05'],
      previous: ['2026-11-10', '2026-12-06'],
    },
    {
      name: 'the last day against a shorter pay month',
      payday: 10,
      now: new Date(2026, 3, 9, 23, 59),
      current: ['2026-03-10', '2026-04-09'],
      previous: ['2026-02-10', '2026-03-09'],
    },
    {
      name: 'the last day against a longer pay month',
      payday: 28,
      now: new Date(2026, 2, 27),
      current: ['2026-02-28', '2026-03-27'],
      previous: ['2026-01-28', '2026-02-24'],
    },
  ])('compares the same number of elapsed days for the pay month in progress: $name', (testCase) => {
    const { payday, now, current, previous } = testCase;
    const comparison = getPeriodComparison({ period: getPayPeriod({ date: now, payday }), now, payday });

    expect(comparison.isMonthToDate).toBe(true);
    expect(toDays(comparison.current)).toEqual(current);
    expect(toDays(comparison.previous)).toEqual(previous);
  });

  it('keeps the same bounds all day, so the query keys built from them stay stable', () => {
    const period = calendarMonth({ year: 2026, month: 12 });

    expect(getPeriodComparison({ period, now: new Date(2026, 11, 25, 0, 1), payday: 1 })).toEqual(
      getPeriodComparison({ period, now: new Date(2026, 11, 25, 23, 58), payday: 1 }),
    );
  });

  it.each([
    { name: 'a finished month', month: 11, previous: ['2026-10-01', '2026-10-31'] },
    { name: 'a finished month after a shorter one', month: 3, previous: ['2026-02-01', '2026-02-28'] },
  ])('compares $name with the whole previous month', ({ month, previous }) => {
    const period = calendarMonth({ year: 2026, month });
    const comparison = getPeriodComparison({ period, now: new Date(2026, 11, 25), payday: 1 });

    expect(comparison.isMonthToDate).toBe(false);
    expect(comparison.current).toEqual(period);
    expect(toDays(comparison.previous)).toEqual(previous);
  });

  it('does not treat the same month of another year as the month in progress', () => {
    const comparison = getPeriodComparison({
      period: calendarMonth({ year: 2025, month: 12 }),
      now: new Date(2026, 11, 25),
      payday: 1,
    });

    expect(comparison.isMonthToDate).toBe(false);
    expect(toDays(comparison.previous)).toEqual(['2025-11-01', '2025-11-30']);
  });

  it.each([
    {
      name: 'part of the current month',
      from: new Date(2026, 11, 1),
      to: new Date(2026, 11, 10),
      previous: ['2026-11-21', '2026-11-30'],
    },
    {
      name: 'a finished pay month',
      from: new Date(2026, 10, 10),
      to: new Date(2026, 11, 9),
      previous: ['2026-10-11', '2026-11-09'],
    },
    {
      name: 'a month-long range that starts on another day than payday',
      from: new Date(2026, 11, 15),
      to: new Date(2027, 0, 14),
      previous: ['2026-11-14', '2026-12-14'],
    },
    {
      name: 'several whole months',
      from: new Date(2026, 10, 1),
      to: new Date(2026, 11, 31),
      previous: ['2026-09-01', '2026-10-31'],
    },
  ])('compares a custom range with the same number of days before it: $name', ({ from, to, previous }) => {
    const period = { from, to: endOfDay(to) };
    const comparison = getPeriodComparison({ period, now: new Date(2026, 11, 25), payday: 10 });

    expect(comparison.isMonthToDate).toBe(false);
    expect(comparison.current).toEqual(period);
    expect(toDays(comparison.previous)).toEqual(previous);
  });
});

describe('formatDayRange', () => {
  it('shows both ends of a range', () => {
    expect(formatDayRange({ period: { from: new Date(2026, 1, 1), to: endOfDay(new Date(2026, 1, 28)) } })).toBe(
      'Feb 1 – Feb 28',
    );
  });

  it('shows a single day once', () => {
    expect(formatDayRange({ period: { from: new Date(2026, 11, 1), to: endOfDay(new Date(2026, 11, 1)) } })).toBe(
      'Dec 1',
    );
  });
});
