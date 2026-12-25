import { RecordId, TRANSACTION_TYPES } from '@bt/shared/types';
import { BudgetPlanScheduled, BudgetPlanScheduledItem } from '@bt/shared/types';
import { getCurrencyDecimals } from '@common/lib/currency-precision';
import { Money, minorUnitsToApiDecimal } from '@common/types/money';
import { toUtcDateString, toZonedDateString } from '@common/utils/date';
import { t } from '@i18n/index';
import { NotFoundError } from '@js/errors';
import Accounts from '@models/accounts.model';
import BudgetPlanAccounts from '@models/budget-plan-accounts.model';
import BudgetPlans from '@models/budget-plans.model';
import Payees from '@models/payees.model';
import TransactionSplits from '@models/transaction-splits.model';
import { findTransactions } from '@models/transactions-query';
import type Transactions from '@models/transactions.model';
import { convertOccurrences, getRecurringOccurrences } from '@services/subscriptions/recurring-occurrences';
import { Op } from 'sequelize';

import { addUtcDays, utcInstant } from './date-ranges';
import { findPlan } from './find-plan';
import { ensurePeriods } from './periods/ensure-periods';
import { loadLineOwnerResolver } from './validate-line-categories';

const EMPTY: BudgetPlanScheduled = {
  items: [],
  outflows: { total: 0, count: 0 },
  inflows: { total: 0, count: 0 },
  nextDate: null,
};

const signed = ({ amount, type }: { amount: Money; type: TRANSACTION_TYPES }): Money =>
  type === TRANSACTION_TYPES.expense ? amount.negate() : amount;

const totals = ({ items }: { items: BudgetPlanScheduledItem[] }) =>
  items.reduce((sum, item) => ({ total: sum.total.add(Money.fromDecimal(item.amount)), count: sum.count + 1 }), {
    total: Money.zero(),
    count: 0,
  });

interface Outflow {
  categoryId: string | null;
  /** Positive, in the plan currency. */
  amount: Money;
}

/** A planned expense by category, divided as `getPlanActivity` divides a real one: splits, then a positive remainder. */
const plannedOutflows = ({ tx }: { tx: Transactions }): Outflow[] => {
  if (tx.transactionType !== TRANSACTION_TYPES.expense || tx.excludeFromStats) return [];
  const splits = tx.splits.map(({ categoryId, refAmount }) => ({ categoryId, amount: refAmount }));
  const remainder = tx.refAmount.subtract(Money.sum(splits.map(({ amount }) => amount)));
  return remainder.isPositive() ? [...splits, { categoryId: tx.categoryId, amount: remainder }] : splits;
};

const sumOutflowsByLine = ({
  outflows,
  lineOf,
  decimals,
}: {
  outflows: Outflow[];
  lineOf: (categoryId: string | null) => string | null;
  decimals: number;
}): NonNullable<BudgetPlanScheduled['outflowsByLine']> => {
  const byLine = new Map<string | null, number>();
  for (const { categoryId, amount } of outflows) {
    const lineId = lineOf(categoryId);
    byLine.set(lineId, (byLine.get(lineId) ?? 0) - amount.toMinorUnits({ decimals }));
  }
  return [...byLine]
    .filter(([, value]) => value !== 0)
    .map(([lineId, value]) => ({ lineId, amount: minorUnitsToApiDecimal({ value, decimals }) }));
};

export const planAccountIds = async ({ plan }: { plan: BudgetPlans }): Promise<string[]> =>
  (
    await BudgetPlanAccounts.findAll({
      where: { planId: plan.id },
      attributes: ['accountId'],
      include: [{ model: Accounts, attributes: [], where: { userId: plan.userId, excludeFromStats: false } }],
    })
  ).map((row) => row.accountId);

export const planSubscriptionsWhere = ({ plan, accountIds }: { plan: BudgetPlans; accountIds: string[] }) => ({
  userId: plan.userId,
  isActive: true,
  expectedAmount: { [Op.ne]: null },
  [Op.or]: [{ accountId: { [Op.in]: accountIds } }, { accountId: null, categoryId: { [Op.ne]: null } }],
});

/**
 * Subscription occurrences and planned transactions dated in the period, from
 * today on. A subscription counts when it is paid from an attached account, or
 * has no account and its category falls under a plan line. `outflowsByLine` also
 * counts the period's pending planned transactions dated before today.
 */
export const getScheduled = async ({
  userId,
  planId,
  periodId,
  timezone,
}: {
  userId: number;
  planId: RecordId;
  periodId: RecordId;
  timezone: string;
}): Promise<BudgetPlanScheduled> => {
  const plan = await findPlan({ planId, userId });

  const today = toZonedDateString({ date: new Date(), timezone });
  const period = (await ensurePeriods({ plan, today })).find((entry) => entry.id === periodId);
  if (!period) throw new NotFoundError({ message: t({ key: 'budgetPlans.periodNotFound' }) });

  const start = toUtcDateString(period.startDate);
  const until = toUtcDateString(period.endDate);
  if (until <= today) return EMPTY;
  const from = start > today ? start : today;

  const [accountIds, { ownerOf: lineOf }, decimals] = await Promise.all([
    planAccountIds({ plan }),
    loadLineOwnerResolver({ plan, start }),
    getCurrencyDecimals({ userId: plan.userId, code: plan.currencyCode }),
  ]);

  const plannedNearby = await findTransactions({
    planned: 'only',
    access: { creator: plan.userId },
    balanceAdjustments: 'exclude',
    transfers: 'exclude',
    completeness: 'all',
    where: {
      accountId: { [Op.in]: accountIds },
      // A day of padding each side covers any zone offset; the local date below decides.
      time: {
        [Op.gte]: utcInstant({ date: addUtcDays({ date: start, days: -1 }) }),
        [Op.lt]: utcInstant({ date: addUtcDays({ date: until, days: 1 }) }),
      },
    },
    include: [
      { model: Payees, attributes: ['name'] },
      { model: TransactionSplits, as: 'splits', attributes: ['id', 'categoryId', 'refAmount'] },
    ],
  });

  const plannedInPeriod = plannedNearby
    .map((tx) => ({ tx, date: toZonedDateString({ date: tx.time, timezone }) }))
    .filter(({ date }) => date >= start && date < until);
  const planned = plannedInPeriod.filter(({ date }) => date >= from);

  const attachedAccountIds = new Set(accountIds);
  const occurrencesNotCoveredBy = async ({ rows }: { rows: typeof plannedInPeriod }) => {
    const occurrences = await getRecurringOccurrences({
      userId: plan.userId,
      from,
      to: addUtcDays({ date: until, days: -1 }),
      timezone,
      coveringPlannedIds: rows.map(({ tx }) => tx.id),
    });
    return convertOccurrences({
      userId: plan.userId,
      occurrences: occurrences.filter(({ accountId, categoryId }) =>
        accountId === null ? lineOf(categoryId) !== null : attachedAccountIds.has(accountId),
      ),
      timezone,
      quoteCode: plan.currencyCode,
    });
  };

  const listedOccurrences = await occurrencesNotCoveredBy({ rows: planned });
  // A plan dated before today is not listed, so only the per-line sums let it stand in for its occurrence.
  const unplannedOccurrences =
    plannedInPeriod.length === planned.length
      ? listedOccurrences
      : await occurrencesNotCoveredBy({ rows: plannedInPeriod });

  const subscriptionItems = listedOccurrences.map(
    (occurrence): BudgetPlanScheduledItem => ({
      source: 'subscription',
      id: occurrence.subscriptionId,
      name: occurrence.name,
      date: occurrence.date,
      amount: signed({ amount: occurrence.refAmount, type: occurrence.transactionType }).toNumber(),
      currencyCode: occurrence.currencyCode,
      nativeAmount: signed({ amount: occurrence.amount, type: occurrence.transactionType }).toNumber(),
      categoryId: occurrence.categoryId,
      lineId: lineOf(occurrence.categoryId),
      accountId: occurrence.accountId,
    }),
  );

  const plannedItems = planned.map(
    ({ tx, date }): BudgetPlanScheduledItem => ({
      source: 'planned',
      id: tx.id,
      name: tx.payee?.name || tx.note || '',
      date,
      amount: signed({ amount: tx.refAmount, type: tx.transactionType }).toNumber(),
      currencyCode: tx.currencyCode,
      nativeAmount: signed({ amount: tx.amount, type: tx.transactionType }).toNumber(),
      categoryId: tx.categoryId,
      lineId: lineOf(tx.categoryId),
      accountId: tx.accountId,
    }),
  );

  const items = [...subscriptionItems, ...plannedItems].toSorted(
    (a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id),
  );
  const outflows = totals({ items: items.filter((item) => item.amount < 0) });
  const inflows = totals({ items: items.filter((item) => item.amount >= 0) });

  return {
    items,
    outflows: { total: outflows.total.toNumber(), count: outflows.count },
    inflows: { total: inflows.total.toNumber(), count: inflows.count },
    nextDate: items[0]?.date ?? null,
    outflowsByLine: sumOutflowsByLine({
      outflows: [
        ...plannedInPeriod.flatMap(({ tx }) => plannedOutflows({ tx })),
        ...unplannedOccurrences
          .filter(({ transactionType }) => transactionType === TRANSACTION_TYPES.expense)
          .map(({ categoryId, refAmount }) => ({ categoryId, amount: refAmount })),
      ],
      lineOf,
      decimals,
    }),
  };
};
