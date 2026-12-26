import { roundToDecimals, trimAmountNoise } from '@/js/helpers/currency-decimals';
import { periodProgress, periodSpend } from '@/pages/budget/helpers';
import type {
  BudgetPlanPeriod,
  BudgetPlanPeriodView,
  BudgetPlanPeriodViewLine,
  BudgetPlanPeriodViewLineGoal,
  BudgetPlanScheduled,
} from '@bt/shared/types';
import { addDays, format, parseISO, subYears } from 'date-fns';

const DAY_FORMAT = 'yyyy-MM-dd';
type PeriodDates = Pick<BudgetPlanPeriod, 'startDate' | 'endDate'>;

export interface BudgetWidgetLine {
  line: BudgetPlanPeriodViewLine;
  /** Unpaid scheduled bills in this period; positive. */
  bills: number;
  /** What the line has left once those bills are paid. */
  remaining: number;
}

export interface BudgetWidgetAnnualLine extends BudgetWidgetLine {
  assigned: number;
  target: number;
  /** `since` is set when the goal started mid-cycle, so `amount` misses earlier contributions. `null` when the goal counts a balance. */
  funded: { amount: number; since: string | null } | null;
  /** What can still be spent up to `until` once the rest of the target is assigned; `null` when the goal can't tell. */
  annualRemaining: { amount: number; until: string } | null;
}

/** What is left after `day` when everyday spending follows the pace exactly. */
interface EverydayPaceDay {
  day: string;
  remaining: number;
}

/**
 * `needsBills`: some upcoming bills are unknown, so a daily amount would spend them.
 * `spent`: nothing is left to spread up to `lastDay`.
 */
type EverydayPace =
  | { status: 'needsBills' }
  | { status: 'spent'; lastDay: string }
  | { status: 'ready'; lastDay: string; dailyAmount: number; days: EverydayPaceDay[] };

/** A line that saves toward a yearly amount and keeps its balance between periods. */
export const isAnnualLine = ({ goal, carryPolicy }: Pick<BudgetPlanPeriodViewLine, 'goal' | 'carryPolicy'>) => {
  if (!goal || carryPolicy === 'none') return false;
  if (goal.frequency === 'yearly') return true;
  if (goal.frequency !== 'by_date') return false;
  return goal.repeatUnit === 'years' ? goal.repeatEvery === 1 : goal.repeatUnit === 'months' && goal.repeatEvery === 12;
};

const annualFunding = ({
  goal,
  periods,
  row,
  periodEnd,
  decimals,
  now,
}: {
  goal: BudgetPlanPeriodViewLineGoal;
  periods: PeriodDates[];
  row: BudgetWidgetLine;
  periodEnd: string;
  decimals: number;
  now: Date;
}): Pick<BudgetWidgetAnnualLine, 'funded' | 'annualRemaining'> => {
  // Other behaviors measure progress as the balance, which says nothing about contributions.
  if (goal.behavior !== 'budget_another' || !goal.dueDate) return { funded: null, annualRemaining: null };

  // The backend starts a new funding cycle at the first period boundary after the previous due date.
  const previousDue = subYears(parseISO(goal.dueDate), 1);
  const previousDay = format(previousDue, DAY_FORMAT);
  const cycleStart =
    periods.find(({ startDate, endDate }) => startDate <= previousDay && previousDay < endDate)?.endDate ??
    format(addDays(previousDue, 1), DAY_FORMAT);
  const coversCycle = goal.startPeriodStart <= cycleStart;
  const canProject = coversCycle && goal.stopAtBalance === null && goal.dueDate >= format(now, DAY_FORMAT);
  // Cover triggered by an unpaid bill counts toward the target once the bill posts.
  const { remaining, bills, line } = row;
  const extraCover = Math.max(0, remaining - (line.available - bills));
  const unfunded = Math.max(0, goal.target - goal.progress - extraCover);
  const balance = line.carryPolicy === 'floor' && periodEnd <= goal.dueDate ? Math.max(0, remaining) : remaining;

  return {
    funded: { amount: goal.progress, since: coversCycle ? null : goal.startPeriodStart },
    annualRemaining: canProject
      ? { amount: trimAmountNoise({ value: balance + unfunded, decimals }), until: goal.dueDate }
      : null,
  };
};

/**
 * Splits a plan into everyday lines and annual goals, each with its unpaid bills taken off once.
 * `scheduled` holds only what no transaction has paid yet, so a bill moves from `bills` to `spent` when it posts.
 * A plan with no annual goal, or with nothing else, stays in one `everyday` group. `annual` lists the goals either way.
 */
export const summarizeBudget = ({
  view,
  periods,
  scheduled,
  decimals,
  now = new Date(),
}: {
  view: Pick<BudgetPlanPeriodView, 'lines' | 'period'>;
  periods: PeriodDates[];
  /** `null` when the bills are unknown; nothing is taken off then. */
  scheduled: Pick<BudgetPlanScheduled, 'items' | 'outflowsByLine'> | null;
  decimals: number;
  now?: Date;
}) => {
  // Adding 0 turns the -0 a trimmed negative leaves into 0, which would print a minus sign.
  const sum = ({ values }: { values: number[] }) =>
    trimAmountNoise({ value: values.reduce((total, value) => total + value, 0), decimals }) + 0;

  const lineIds = new Set(view.lines.map((line) => line.lineId));
  const billsByLine = new Map<string, number>();
  let outsideBills = 0;
  for (const { amount, lineId } of scheduled?.outflowsByLine ?? scheduled?.items ?? []) {
    if (amount >= 0) continue;
    if (lineId !== null && lineIds.has(lineId)) billsByLine.set(lineId, (billsByLine.get(lineId) ?? 0) - amount);
    else outsideBills -= amount;
  }

  const rows = view.lines.map((line): BudgetWidgetLine => {
    const bills = sum({ values: [billsByLine.get(line.lineId) ?? 0] });
    const uncovered = sum({ values: [line.available, -bills] });
    // Paying the bill raises the automatic cover, which stops the line at 0.
    const remaining = line.autoCover && view.period.isCurrent ? Math.max(0, uncovered) : uncovered;
    return { line, bills, remaining };
  });

  const annualRows = rows.filter(({ line }) => isAnnualLine(line));
  const isSplit = annualRows.length > 0 && annualRows.length < rows.length;
  const everydayRows = isSplit ? rows.filter(({ line }) => !isAnnualLine(line)) : rows;

  const bills = sum({ values: everydayRows.map((row) => row.bills) });
  const remaining = sum({ values: everydayRows.map((row) => row.remaining) });
  const totalActivity = sum({ values: everydayRows.map((row) => row.line.activity) });
  const spent = Math.max(0, -totalActivity);
  const spend = periodSpend({ header: { totalActivity, totalAvailable: remaining + bills } });

  return {
    isSplit,
    everyday: {
      rows: everydayRows,
      limit: sum({ values: [spend.funded] }),
      spent,
      bills,
      remaining,
      spentPercent: spend.percent,
      committedPercent: periodSpend({ header: { totalActivity: -(spent + bills), totalAvailable: remaining } }).percent,
      overCount: everydayRows.filter((row) => row.remaining < 0).length,
    },
    annual: annualRows.flatMap((row): BudgetWidgetAnnualLine[] => {
      const { goal } = row.line;
      if (!goal) return [];
      return [
        {
          ...row,
          assigned: sum({ values: [row.line.assigned, row.line.autoAssigned] }),
          target: goal.target,
          ...annualFunding({ goal, periods, row, periodEnd: view.period.endDate, decimals, now }),
        },
      ];
    }),
    annualOverCount: annualRows.filter((row) => row.remaining < 0).length,
    totalRemaining: sum({ values: rows.map((row) => row.remaining) }),
    /** Bills no budget line holds: paying them won't change any line, so they stay out of `remaining`. */
    outsideBills: sum({ values: [outsideBills] }),
  };
};

/**
 * Days from `today` through the period's last day, both counted: 1 on the last day, 0 once the period is over.
 * A period that has not started counts its own days only.
 */
export const periodDaysLeft = ({ period, today }: { period: PeriodDates; today: string }) => {
  const firstDay = today > period.startDate ? today : period.startDate;
  return { firstDay, count: periodProgress({ ...period, now: parseISO(today) }).daysLeft };
};

/**
 * Spreads what the everyday lines have left evenly over the days `periodDaysLeft` counts.
 * `everyday.remaining` already has the unpaid bills taken off, so only reserved goal balances still need to come out.
 * `null` when no everyday line exists (a plan of annual goals only) or the period is over.
 */
export const everydayPace = ({
  everyday,
  scheduled,
  period,
  decimals,
  today,
}: {
  everyday: { rows: BudgetWidgetLine[]; remaining: number };
  scheduled: Pick<BudgetPlanScheduled, 'outflowsByLine'> | null;
  period: PeriodDates;
  decimals: number;
  /** Local calendar day, `yyyy-MM-dd`. */
  today: string;
}): EverydayPace | null => {
  if (everyday.rows.every(({ line }) => isAnnualLine(line))) return null;

  const { firstDay, count } = periodDaysLeft({ period, today });
  if (count <= 0) return null;

  // Without the per-line sums, split bills and planned payments dated before today are missing.
  if (!scheduled?.outflowsByLine) return { status: 'needsBills' };

  // Preserve overspending, but don't make accumulated goal balances available for daily purchases.
  const reserved = everyday.rows.reduce(
    (sum, { line: { goal }, remaining }) =>
      goal?.frequency === 'open_ended' || goal?.frequency === 'by_date' || goal?.frequency === 'yearly'
        ? sum + Math.max(0, remaining)
        : sum,
    0,
  );
  const remaining = trimAmountNoise({ value: everyday.remaining - reserved, decimals });
  const dayAt = ({ index }: { index: number }) => format(addDays(parseISO(firstDay), index), DAY_FORMAT);
  const lastDay = dayAt({ index: count - 1 });
  if (remaining <= 0) return { status: 'spent', lastDay };

  // One rounding for the daily amount and the day-end amounts, so they agree on screen.
  const shareOf = ({ days }: { days: number }) => roundToDecimals({ value: (remaining * days) / count, decimals });

  return {
    status: 'ready',
    lastDay,
    dailyAmount: shareOf({ days: 1 }),
    days: Array.from({ length: count }, (_, index) => ({
      day: dayAt({ index }),
      remaining: shareOf({ days: count - 1 - index }),
    })),
  };
};
