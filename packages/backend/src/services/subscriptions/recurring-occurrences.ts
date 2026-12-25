import {
  MAX_SUBSCRIPTION_OCCURRENCES_RANGE_DAYS,
  PLANNED_MATCH_WINDOW_DAYS,
  SUBSCRIPTION_LINK_STATUS,
  SUBSCRIPTION_PERIOD_STATUSES,
  TRANSACTION_TYPES,
} from '@bt/shared/types';
import type { RecordId, SubscriptionOccurrence } from '@bt/shared/types';
import { Money } from '@common/types/money';
import { toZonedDateString } from '@common/utils/date';
import { t } from '@i18n/index';
import { ExchangeRateUnavailableError, ValidationError } from '@js/errors';
import { logger } from '@js/utils/logger';
import SubscriptionPeriods from '@models/subscription-periods.model';
import SubscriptionTransactions from '@models/subscription-transactions.model';
import Subscriptions from '@models/subscriptions.model';
import Tags from '@models/tags.model';
import { findTransactions } from '@models/transactions-query';
import { addUtcDays, utcInstant } from '@services/budget-plans/date-ranges';
import { calculateRefAmount } from '@services/calculate-ref-amount.service';
import { subDays } from 'date-fns';
import { literal, Op } from 'sequelize';

import { OPEN_STATUSES } from './ensure-next-period';
import { paymentDatesInRange, scheduleInclude } from './get-upcoming-payments';
import { matchToleranceDays, pickNearestOpenPeriod } from './period-match-window';

interface RecurringOccurrence {
  subscriptionId: RecordId;
  name: string;
  /** `yyyy-MM-dd`, a calendar day in the user's timezone. */
  date: string;
  /** The schedule's day for this payment: `date`, unless an overdue one moved to today. */
  dueDate: string;
  transactionType: TRANSACTION_TYPES;
  accountId: RecordId | null;
  categoryId: RecordId | null;
  payeeId: RecordId | null;
  tagIds: string[];
  /** Positive, in `currencyCode`. */
  amount: Money;
  currencyCode: string;
}

const EARLIEST_DAY = '1900-01-01';

const consumedPeriodCounts = async ({ subscriptions }: { subscriptions: Subscriptions[] }) => {
  const capped = subscriptions.filter((sub) => sub.maxOccurrences !== null).map((sub) => sub.id);
  if (!capped.length) return new Map<string, number>();
  const rows = await SubscriptionPeriods.count({
    where: {
      subscriptionId: { [Op.in]: capped },
      status: { [Op.in]: [SUBSCRIPTION_PERIOD_STATUSES.paid, SUBSCRIPTION_PERIOD_STATUSES.skipped] },
    },
    group: ['subscriptionId'],
  });
  return new Map(rows.map((row) => [row.subscriptionId as string, Number(row.count)]));
};

/**
 * Open periods and the latest period of any status, per scheduled subscription, oldest first.
 * Undoing an earlier payment leaves it open next to later paid, skipped and open periods.
 */
const openAndLatestPeriods = async ({ subscriptions }: { subscriptions: Subscriptions[] }) => {
  const scheduled = subscriptions.filter((sub) => sub.periods?.length).map((sub) => sub.id);
  if (!scheduled.length) return new Map<string, SubscriptionPeriods[]>();
  const periods = await SubscriptionPeriods.findAll({
    attributes: ['subscriptionId', 'dueDate', 'nominalDueDate', 'status'],
    where: {
      subscriptionId: { [Op.in]: scheduled },
      [Op.or]: [
        { status: { [Op.in]: OPEN_STATUSES } },
        {
          dueDate: {
            [Op.eq]: literal(
              '(SELECT MAX(latest."dueDate") FROM "SubscriptionPeriods" latest WHERE latest."subscriptionId" = "SubscriptionPeriods"."subscriptionId")',
            ),
          },
        },
      ],
    },
    order: [['dueDate', 'ASC']],
  });
  return Map.groupBy(periods, (period) => period.subscriptionId as string);
};

/** Local days of the given pending planned rows, per subscription they are linked to. */
const linkedPlannedDays = async ({
  userId,
  subscriptions,
  plannedIds,
  timezone,
}: {
  userId: number;
  subscriptions: Subscriptions[];
  plannedIds: RecordId[];
  timezone: string;
}) => {
  const links = await SubscriptionTransactions.findAll({
    where: {
      subscriptionId: { [Op.in]: subscriptions.map((sub) => sub.id) },
      transactionId: { [Op.in]: plannedIds },
      status: SUBSCRIPTION_LINK_STATUS.active,
    },
    attributes: ['subscriptionId', 'transactionId'],
  });
  const planned = links.length
    ? await findTransactions({
        planned: 'only',
        access: { creator: userId },
        balanceAdjustments: 'exclude',
        transfers: 'exclude',
        completeness: 'all',
        where: { id: { [Op.in]: links.map((link) => link.transactionId) } },
        attributes: ['id', 'time'],
      })
    : [];
  const dayById = new Map(planned.map((tx) => [tx.id, toZonedDateString({ date: tx.time, timezone })]));

  const daysBySubscription = new Map<string, string[]>();
  for (const link of links) {
    const day = dayById.get(link.transactionId);
    if (!day) continue;
    daysBySubscription.set(link.subscriptionId, [...(daysBySubscription.get(link.subscriptionId) ?? []), day]);
  }
  return daysBySubscription;
};

const isOpen = (period: SubscriptionPeriods) => OPEN_STATUSES.some((status) => status === period.status);

/**
 * The schedule's due dates before `until`, from the next payment on, up to its occurrence cap.
 * Like `ensureNextPeriodExists`, the schedule goes on from the latest period, so a date paid or
 * skipped after a reopened one doesn't come back.
 */
const openDueDates = ({
  subscription,
  periods,
  until,
  consumed,
}: {
  subscription: Subscriptions;
  /** From `openAndLatestPeriods`; empty without an open period. */
  periods: SubscriptionPeriods[];
  until: string;
  consumed: number;
}) => {
  const { endDate } = subscription;
  const latest = periods.at(-1);
  let dates: string[];
  if (!latest || periods.length === 1) {
    dates = paymentDatesInRange({ subscription, from: EARLIEST_DAY, until });
  } else {
    const fromLatest = paymentDatesInRange({
      subscription: { ...(subscription.toJSON() as Subscriptions), periods: [latest] },
      from: EARLIEST_DAY,
      until,
    });
    dates = [
      ...periods
        .filter((period) => period !== latest && isOpen(period))
        .map(({ dueDate }) => dueDate)
        .filter((dueDate) => dueDate < until && (!endDate || dueDate <= endDate)),
      ...(isOpen(latest) ? fromLatest : fromLatest.slice(1)),
    ];
  }
  return subscription.maxOccurrences === null
    ? dates
    : dates.slice(0, Math.max(0, subscription.maxOccurrences - consumed));
};

/**
 * Due dates, per subscription, that a linked real payment already covers. Linking by hand leaves
 * the period open, so each payment that settled no period covers its nearest due date within
 * tolerance of its local day. Paid and skipped periods compete for it too: a payment nearest to
 * one covers nothing here.
 */
const dueDatesCoveredByPayments = async ({
  schedules,
  timezone,
}: {
  schedules: { subscription: Subscriptions; dueDates: string[] }[];
  timezone: string;
}) => {
  const candidates = schedules.flatMap(({ subscription, dueDates }) => {
    const first = dueDates[0];
    // With no open period, the first date is already estimated from these payments.
    if (!first || !subscription.periods?.length) return [];
    const tolerance = matchToleranceDays(subscription);
    const from = addUtcDays({ date: first, days: -tolerance });
    const payments = subscription.transactions
      .map(({ id, time }) => ({ id, day: toZonedDateString({ date: time, timezone }) }))
      .filter(({ day }) => day >= from);
    if (!payments.length) return [];
    return [{ subscription, dueDates, payments, neighborsFrom: addUtcDays({ date: from, days: -tolerance }) }];
  });
  if (!candidates.length) return new Map<string, Set<string>>();

  const periods = await SubscriptionPeriods.findAll({
    attributes: ['subscriptionId', 'dueDate', 'transactionId'],
    where: {
      [Op.or]: candidates.map(({ subscription, payments, neighborsFrom }) => ({
        subscriptionId: subscription.id,
        [Op.or]: [
          { dueDate: { [Op.gte]: neighborsFrom } },
          { transactionId: { [Op.in]: payments.map((payment) => payment.id) } },
        ],
      })),
    },
  });
  const periodsById = Map.groupBy(periods, (period) => period.subscriptionId);

  return new Map(
    candidates.map(({ subscription, dueDates, payments }) => {
      const stored = periodsById.get(subscription.id) ?? [];
      const settledIds = new Set(stored.map((period) => period.transactionId));
      const nearby = [...stored.map(({ dueDate }) => ({ dueDate })), ...dueDates.map((dueDate) => ({ dueDate }))];
      const covered = payments.flatMap((payment) => {
        if (settledIds.has(payment.id)) return [];
        const nearest = pickNearestOpenPeriod({
          periods: nearby,
          transactionTime: utcInstant({ date: payment.day }),
          frequency: subscription.frequency,
          intervalUnit: subscription.intervalUnit,
          intervalCount: subscription.intervalCount,
        });
        return nearest ? [nearest.dueDate] : [];
      });
      return [subscription.id, new Set(covered)] as const;
    }),
  );
};

/**
 * Occurrences from today on, as `{ day, dueDate }`: an overdue next payment lands on today but
 * keeps its due date for matching against planned rows. Covered due dates stay in, because a
 * planned row nearest to one must not move on to the next occurrence.
 */
const occurrencesFromToday = ({
  dueDates,
  covered,
  today,
}: {
  dueDates: string[];
  covered: ReadonlySet<string>;
  today: string;
}) => {
  const next = dueDates.find((dueDate) => !covered.has(dueDate));
  return dueDates.flatMap((dueDate) => {
    if (dueDate >= today) return [{ day: dueDate, dueDate }];
    // Only the first payment still owed lands on today; a later one before today is left out.
    if (dueDate === next || covered.has(dueDate)) return [{ day: today, dueDate }];
    return [];
  });
};

/**
 * Each planned row covers its nearest occurrence within the subscription's match tolerance,
 * one to one, so an occurrence the user already planned is not counted twice.
 */
const withoutPlanned = <T extends { dueDate: string }>({
  occurrences,
  plannedDays,
  subscription,
}: {
  occurrences: T[];
  plannedDays: string[];
  subscription: Subscriptions;
}): T[] => {
  let left = occurrences;
  for (const day of plannedDays.toSorted()) {
    const covered = pickNearestOpenPeriod({
      periods: left,
      transactionTime: utcInstant({ date: day }),
      frequency: subscription.frequency,
      intervalUnit: subscription.intervalUnit,
      intervalCount: subscription.intervalCount,
    });
    if (covered) left = left.filter((occurrence) => occurrence !== covered);
  }
  return left;
};

/**
 * Projected payments of the user's active subscriptions with an expected amount, on days in
 * `[from, to]` (inclusive) from today on. Nothing before today: an overdue open period counts
 * once, on today. An occurrence is dropped when a linked real payment covers it, or when one of
 * `coveringPlannedIds` is linked to it.
 */
export const getRecurringOccurrences = async ({
  userId,
  from,
  to,
  timezone,
  coveringPlannedIds = [],
}: {
  userId: number;
  from?: string;
  to: string;
  timezone: string;
  coveringPlannedIds?: RecordId[];
}): Promise<RecurringOccurrence[]> => {
  const today = toZonedDateString({ date: new Date(), timezone });
  const start = from && from > today ? from : today;
  if (to < start) return [];

  const subscriptions = await Subscriptions.findAll({
    where: { userId, isActive: true, expectedAmount: { [Op.ne]: null }, expectedCurrencyCode: { [Op.ne]: null } },
    include: [...scheduleInclude, { model: Tags, as: 'tags', attributes: ['id'], through: { attributes: [] } }],
  });
  if (!subscriptions.length) return [];

  const [consumedById, periodsById, plannedDaysById] = await Promise.all([
    consumedPeriodCounts({ subscriptions }),
    openAndLatestPeriods({ subscriptions }),
    coveringPlannedIds.length
      ? linkedPlannedDays({ userId, subscriptions, plannedIds: coveringPlannedIds, timezone })
      : new Map<string, string[]>(),
  ]);

  const schedules = subscriptions.map((subscription) => ({
    subscription,
    dueDates: openDueDates({
      subscription,
      periods: periodsById.get(subscription.id) ?? [],
      // A payment that covers a date by `to` can be a tolerance past it, and nearer to a date one more tolerance on.
      until: addUtcDays({ date: to, days: 1 + 2 * matchToleranceDays(subscription) }),
      consumed: consumedById.get(subscription.id) ?? 0,
    }),
  }));
  const coveredById = await dueDatesCoveredByPayments({ schedules, timezone });

  return schedules
    .flatMap(({ subscription, dueDates }) => {
      const { expectedAmount, expectedCurrencyCode } = subscription;
      if (expectedAmount === null || expectedCurrencyCode === null) return [];
      // A planned row near `to` may cover an occurrence just past it, so look that far ahead.
      const until = addUtcDays({ date: to, days: 1 + matchToleranceDays(subscription) });
      const covered = coveredById.get(subscription.id) ?? new Set<string>();
      const occurrences = withoutPlanned({
        occurrences: occurrencesFromToday({
          dueDates: dueDates.filter((dueDate) => dueDate < until),
          covered,
          today,
        }),
        plannedDays: plannedDaysById.get(subscription.id) ?? [],
        subscription,
      });

      return occurrences
        .filter(({ day, dueDate }) => day >= start && day <= to && !covered.has(dueDate))
        .map(
          ({ day, dueDate }): RecurringOccurrence => ({
            subscriptionId: subscription.id,
            name: subscription.name,
            date: day,
            dueDate,
            transactionType: subscription.transactionType,
            accountId: subscription.accountId,
            categoryId: subscription.categoryId,
            payeeId: subscription.payeeId,
            tagIds: (subscription.tags ?? []).map((tag) => tag.id),
            amount: expectedAmount,
            currencyCode: expectedCurrencyCode,
          }),
        );
    })
    .toSorted((a, b) => a.date.localeCompare(b.date) || a.subscriptionId.localeCompare(b.subscriptionId));
};

/** `amount` in `quoteCode` (the base currency when omitted) at `date`; `null`, with a warning, when no rate converts it. */
export const convertSubscriptionAmount = async ({
  userId,
  subscriptionId,
  amount,
  currencyCode,
  quoteCode,
  date,
}: {
  userId: number;
  subscriptionId: RecordId;
  amount: Money;
  currencyCode: string;
  quoteCode?: string;
  date: string;
}): Promise<Money | null> => {
  if (currencyCode === quoteCode) return amount;
  try {
    return await calculateRefAmount({
      userId,
      definitionOwnerUserId: userId,
      amount,
      baseCode: currencyCode,
      quoteCode,
      date,
    });
  } catch (e) {
    if (!(e instanceof ExchangeRateUnavailableError)) throw e;
    logger.warn('[Subscriptions] Subscription amount skipped: no exchange rate', {
      userId,
      subscriptionId,
      fromCurrencyCode: currencyCode,
      toCurrencyCode: quoteCode ?? 'base',
    });
    return null;
  }
};

/**
 * Each occurrence's amount in `quoteCode` (the base currency when omitted), converted once per
 * subscription at today's rate. A subscription with no rate is dropped.
 */
export const convertOccurrences = async ({
  userId,
  occurrences,
  timezone,
  quoteCode,
}: {
  userId: number;
  occurrences: RecurringOccurrence[];
  timezone: string;
  quoteCode?: string;
}): Promise<(RecurringOccurrence & { refAmount: Money })[]> => {
  const today = toZonedDateString({ date: new Date(), timezone });
  const firstBySubscription = new Map(occurrences.map((occurrence) => [occurrence.subscriptionId, occurrence]));

  const refAmountById = new Map<string, Money | null>(
    await Promise.all(
      [...firstBySubscription.values()].map(
        async ({ subscriptionId, amount, currencyCode }) =>
          [
            subscriptionId,
            await convertSubscriptionAmount({ userId, subscriptionId, amount, currencyCode, quoteCode, date: today }),
          ] as const,
      ),
    ),
  );

  return occurrences.flatMap((occurrence) => {
    const refAmount = refAmountById.get(occurrence.subscriptionId);
    return refAmount ? [{ ...occurrence, refAmount }] : [];
  });
};

/** Every pending planned row of the user, past-dated ones included unless `ignoreExpired` drops those past their match window. */
export const findPendingPlannedIds = async ({
  userId,
  ignoreExpired = false,
}: {
  userId: number;
  ignoreExpired?: boolean;
}): Promise<RecordId[]> =>
  (
    await findTransactions({
      planned: 'only',
      access: { creator: userId },
      balanceAdjustments: 'exclude',
      transfers: 'exclude',
      completeness: 'all',
      ...(ignoreExpired && { where: { time: { [Op.gte]: subDays(new Date(), PLANNED_MATCH_WINDOW_DAYS) } } }),
      attributes: ['id'],
    })
  ).map((tx) => tx.id);

export const getSubscriptionOccurrences = async ({
  userId,
  from,
  to,
  timezone,
  excludePlanned = false,
  ignoreExpiredPlans = false,
}: {
  userId: number;
  from: string;
  to: string;
  timezone: string;
  excludePlanned?: boolean;
  /** A plan past its match window no longer stands in for the payment it is linked to. */
  ignoreExpiredPlans?: boolean;
}): Promise<SubscriptionOccurrence[]> => {
  if (to > addUtcDays({ date: from, days: MAX_SUBSCRIPTION_OCCURRENCES_RANGE_DAYS - 1 })) {
    throw new ValidationError({
      message: t({ key: 'subscriptions.occurrencesRangeTooWide' }),
      details: { maxDays: MAX_SUBSCRIPTION_OCCURRENCES_RANGE_DAYS },
    });
  }

  const coveringPlannedIds = excludePlanned
    ? []
    : await findPendingPlannedIds({ userId, ignoreExpired: ignoreExpiredPlans });

  const occurrences = await getRecurringOccurrences({ userId, from, to, timezone, coveringPlannedIds });
  const converted = await convertOccurrences({ userId, occurrences, timezone });

  return converted.map((occurrence) => ({
    subscriptionId: occurrence.subscriptionId,
    name: occurrence.name,
    date: occurrence.date,
    dueDate: occurrence.dueDate,
    transactionType: occurrence.transactionType,
    accountId: occurrence.accountId,
    categoryId: occurrence.categoryId,
    amount: occurrence.amount.toNumber(),
    currencyCode: occurrence.currencyCode,
    refAmount: occurrence.refAmount.toNumber(),
  }));
};
