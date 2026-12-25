import {
  PENDING_PLANS_LIMIT,
  buildBalanceProjection,
  buildProjectionPlans,
  selectProjectedTotalAccounts,
} from '@bt/shared/dashboard/balance-trend-projection';
import { composeNetWorth } from '@bt/shared/dashboard/net-worth-composition';
import { readWidgetConfigFlag } from '@bt/shared/dashboard/scheduled-flags';
import { detectSpikes, spikeOptionsFromConfig } from '@bt/shared/dashboard/spike-detection';
import { MAX_CURRENCY_DECIMALS, MAX_SUBSCRIPTION_OCCURRENCES_RANGE_DAYS, SORT_DIRECTIONS } from '@bt/shared/types';
import { moneyToApiDecimal } from '@common/types/money';
import { toZonedDateString, zonedDayEnd } from '@common/utils/date';
import { getAccounts } from '@services/accounts.service';
import { addUtcDays } from '@services/budget-plans/date-ranges';
import { getCombinedBalanceHistoryReport } from '@services/stats/reports/combined-balance-history.report';
import { getSubscriptionOccurrences } from '@services/subscriptions/recurring-occurrences';
import { getTransactions } from '@services/transactions/get-transactions';
import { format, parseISO } from 'date-fns';

// The widget sums decimal components and scheduled amounts as JS numbers.
const decimal = (value: number) => Number(value.toFixed(MAX_CURRENCY_DECIMALS));

export async function getBalanceTrendChart({
  userId,
  timezone,
  from,
  to,
  today,
  includePlanned,
  includeRecurring,
  config,
}: {
  userId: number;
  timezone: string;
  from: string;
  to: string;
  today: string;
  includePlanned: boolean;
  includeRecurring: boolean;
  config: Record<string, unknown>;
}) {
  const include = (key: string) => readWidgetConfigFlag({ config, key, defaultValue: true });
  const settings = {
    includeVentures: include('includeVenturesInTotal'),
    includeVehicles: include('includeVehiclesInTotal'),
    includeRealAssets: include('includeRealAssetsInTotal'),
    includeLoans: include('includeLoansInTotal'),
  };
  // One extra day supplies a baseline for the first point without a second balance-history query.
  const previousDay = addUtcDays({ date: from, days: -1 });
  const history =
    from > today
      ? []
      : await getCombinedBalanceHistoryReport({
          userId,
          timezone,
          from: previousDay,
          to: to < today ? to : today,
        });
  const previous = history.find((point) => point.date === previousDay);
  const previousTotal = previous ? decimal(composeNetWorth({ point: previous, settings })) : null;
  const points = history
    .filter((point) => point.date >= from)
    .map((point) => ({
      ...point,
      totalBalance: decimal(composeNetWorth({ point, settings })),
    }));
  const spikes = detectSpikes({
    data: points.map((point) => ({ date: parseISO(point.date).getTime(), value: point.totalBalance })),
    baselineValue: previousTotal,
    opts: spikeOptionsFromConfig(config),
  }).map(({ date, deltaAbsolute, deltaPercent }) => ({
    date: format(date, 'yyyy-MM-dd'),
    deltaAbsolute: decimal(deltaAbsolute),
    deltaPercent,
  }));
  const actual = { settings, points, previousTotal, spikes };
  const last = points.at(-1);
  if (!last || to < today || !(includePlanned || includeRecurring)) {
    return { ...actual, projection: null };
  }

  const horizon = addUtcDays({ date: today, days: MAX_SUBSCRIPTION_OCCURRENCES_RANGE_DAYS - 1 });
  const recurringThrough = to < horizon ? to : horizon;
  const accounts = await getAccounts({ userId });
  const accountIds = new Set(selectProjectedTotalAccounts({ accounts, statsOnly: true }).map((account) => account.id));
  const [pending, occurrences] = await Promise.all([
    // `getTransactions` reads an empty account list as no filter, so no eligible account means no query.
    includePlanned && accountIds.size > 0
      ? getTransactions({
          userId,
          accountIds: [...accountIds],
          isPlanned: true,
          from: 0,
          limit: PENDING_PLANS_LIMIT,
          order: SORT_DIRECTIONS.asc,
          endDate: zonedDayEnd({ day: to, timezone }).toISOString(),
        })
      : [],
    includeRecurring
      ? getSubscriptionOccurrences({
          userId,
          timezone,
          from: today,
          to: recurringThrough,
          excludePlanned: !includePlanned,
        })
      : [],
  ]);
  // Map instants to the user's calendar before the shared widget math groups plans by local day.
  const plans = buildProjectionPlans({
    accountIds,
    includePlanned,
    includeRecurring,
    pendingPlans: pending.map((tx) => ({
      time: parseISO(toZonedDateString({ date: tx.time, timezone })),
      refAmount: moneyToApiDecimal(tx.refAmount),
      accountId: tx.accountId,
      transactionType: tx.transactionType,
      note: tx.note ?? '',
    })),
    occurrences,
  });
  const projection = buildBalanceProjection({
    lastRealPoint: { date: parseISO(last.date).getTime(), value: last.totalBalance },
    plans,
    periodEnd: parseISO(to).getTime(),
    now: parseISO(today).getTime(),
  });

  return {
    ...actual,
    pendingPlanLimitReached: pending.length === PENDING_PLANS_LIMIT,
    recurringThrough: includeRecurring ? recurringThrough : null,
    projection: projection && {
      points: projection.points.map(({ date, value }) => ({ date: format(date, 'yyyy-MM-dd'), value: decimal(value) })),
      projectedValue: decimal(projection.projectedValue),
      planCount: projection.planCount,
    },
  };
}
