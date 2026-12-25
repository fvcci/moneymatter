import type { FormattedCategory } from '@/common/types';
import { flattenCategories } from '@/components/common/combobox-categories.helpers';
import { trimAmountNoise } from '@/js/helpers/currency-decimals';
import { aggregatePace, paceStateOf, periodSpend } from '@/pages/budget/helpers';
import {
  ACCOUNT_STATUSES,
  type AccountModel,
  BUDGET_PLAN_ATTACHABLE_ACCOUNT_CATEGORIES,
  type BudgetPlanPeriod,
  type BudgetPlanPeriodViewLine,
} from '@bt/shared/types';
import { addMonths, format } from 'date-fns';

import { isAnnualLine } from '../budget-widget-summary';

export * from '@bt/shared/dashboard/spending-pace';

export const formatPacePercent = ({ percent }: { percent: number }): string => {
  const rounded = Math.round(percent);
  return `${rounded > 0 ? '+' : ''}${rounded}%`;
};

type BudgetScopeLine = Pick<
  BudgetPlanPeriodViewLine,
  | 'lineId'
  | 'categoryIds'
  | 'assigned'
  | 'autoAssigned'
  | 'carriedIn'
  | 'activity'
  | 'available'
  | 'pace'
  | 'goal'
  | 'carryPolicy'
>;

/** Whether a budget period covers exactly the pay month starting on `start`. */
export const isPayMonthPeriod = ({
  period,
  start,
}: {
  period: Pick<BudgetPlanPeriod, 'startDate' | 'endDate'>;
  start: Date;
}): boolean =>
  period.startDate === format(start, 'yyyy-MM-dd') && period.endDate === format(addMonths(start, 1), 'yyyy-MM-dd');

/**
 * The lines whose categories the chart shows; lines it hides entirely are left out.
 * `null` when a line is only partly shown, since its amount can't be divided between its categories.
 */
export const budgetLinesInScope = <T extends Pick<BudgetScopeLine, 'lineId' | 'categoryIds'>>({
  lines,
  categories,
  hiddenCategoryIds,
}: {
  lines: T[];
  categories: FormattedCategory[];
  hiddenCategoryIds: string[];
}): T[] | null => {
  const holders = new Map(lines.flatMap((line) => line.categoryIds.map((id) => [id, line.lineId] as const)));
  const owners = new Map(holders);
  // Parents come first, so the nearest ancestor's line wins, as in the budget's own totals.
  for (const { id, descendantIds } of flattenCategories({ categories })) {
    const lineId = holders.get(id);
    if (lineId !== undefined) for (const ownedId of [id, ...descendantIds]) owners.set(ownedId, lineId);
  }

  const hidden = new Set(hiddenCategoryIds);
  const shownLineIds = new Set<string>();
  const hiddenLineIds = new Set<string>();
  for (const [categoryId, lineId] of owners) (hidden.has(categoryId) ? hiddenLineIds : shownLineIds).add(lineId);

  if ([...shownLineIds].some((lineId) => hiddenLineIds.has(lineId))) return null;
  return lines.filter((line) => shownLineIds.has(line.lineId));
};

/**
 * The budget for exactly the spending the chart shows, or `null` when the two can't be proven to match.
 * Dates, accounts and categories are compared first. The spent totals must then agree too: that catches
 * spending no line holds, uncategorized spending, and accounts a budget can't include.
 */
export const compareWithBudget = ({
  view,
  planAccountIds,
  accounts,
  categories,
  hiddenCategoryIds,
  payMonthStart,
  spent,
  decimals,
}: {
  view: { period: Pick<BudgetPlanPeriod, 'startDate' | 'endDate'>; lines: BudgetScopeLine[] };
  planAccountIds: string[];
  accounts: Pick<AccountModel, 'id' | 'status' | 'accountCategory' | 'excludeFromStats'>[];
  categories: FormattedCategory[];
  hiddenCategoryIds: string[];
  payMonthStart: Date;
  spent: number;
  decimals: number;
}) => {
  if (!isPayMonthPeriod({ period: view.period, start: payMonthStart })) return null;

  const inPlan = new Set<string>(planAccountIds);
  const chartAccounts = accounts.filter(
    (account) =>
      account.status === ACCOUNT_STATUSES.active &&
      !account.excludeFromStats &&
      BUDGET_PLAN_ATTACHABLE_ACCOUNT_CATEGORIES.includes(account.accountCategory),
  );
  if (!chartAccounts.length || chartAccounts.some((account) => !inPlan.has(account.id))) return null;

  const visible = budgetLinesInScope({ lines: view.lines, categories, hiddenCategoryIds });
  // A carried annual balance isn't an everyday allowance. If the chart includes its spending,
  // the comparison is unavailable even when refunds elsewhere would cancel that spending.
  if (visible?.some((line) => isAnnualLine(line) && line.activity !== 0)) return null;
  const lines = visible?.filter((line) => !isAnnualLine(line));
  if (!lines?.length) return null;

  const sum = ({ of }: { of: (line: BudgetScopeLine) => number }) =>
    trimAmountNoise({ value: lines.reduce((total, line) => total + of(line), 0), decimals });
  const activity = sum({ of: (line) => line.activity });
  const left = sum({ of: (line) => line.available });
  if (activity > 0 || trimAmountNoise({ value: spent + activity, decimals }) !== 0) return null;

  const spend = periodSpend({ header: { totalActivity: activity, totalAvailable: left } });
  const funded = trimAmountNoise({ value: spend.funded, decimals });
  if (funded <= 0) return null;

  // The pace is a share of funded money. A line funded without a pace, or a deficit carried in,
  // would make it a share of something other than `funded`.
  const hasFullPace = lines.every(
    (line) =>
      line.carriedIn >= 0 &&
      line.assigned >= 0 &&
      (line.pace !== null || line.carriedIn + line.assigned + line.autoAssigned === 0),
  );
  const expectedPercent = hasFullPace ? (aggregatePace({ lines })?.expectedPercent ?? null) : null;

  return {
    left,
    funded,
    expectedByToday: expectedPercent === null ? null : (expectedPercent / 100) * funded,
    state: paceStateOf({ spentPercent: spend.percent, expectedPercent, available: left }),
  };
};
