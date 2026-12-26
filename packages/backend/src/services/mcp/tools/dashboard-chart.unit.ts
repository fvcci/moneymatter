import { SORT_DIRECTIONS, TRANSACTION_TYPES } from '@bt/shared/types';
import { getReportBaseCurrencyPrecision } from '@common/lib/currency-precision';
import { Money } from '@common/types/money';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { getAccounts } from '@services/accounts.service';
import { getCashFlowReport } from '@services/stats/reports/cash-flow.report';
import { getCombinedBalanceHistoryReport } from '@services/stats/reports/combined-balance-history.report';
import { getSpendingsByCategoriesReport } from '@services/stats/reports/spendings-by-categories.report';
import { getSubscriptionOccurrences } from '@services/subscriptions/recurring-occurrences';
import { getTransactions } from '@services/transactions/get-transactions';
import { getUserSettings } from '@services/user-settings/get-user-settings';
import { getUserTimezone } from '@services/user-settings/get-user-timezone';
import { captureTools, makeExtra, parseToolResult } from '@tests/helpers/mcp-tools';

jest.mock('@common/lib/currency-precision', () => ({ getReportBaseCurrencyPrecision: jest.fn() }));
jest.mock('@services/user-settings/get-user-timezone', () => ({ getUserTimezone: jest.fn() }));
jest.mock('@services/user-settings/get-user-settings', () => ({ getUserSettings: jest.fn() }));
jest.mock('@services/accounts.service', () => ({ getAccounts: jest.fn() }));
jest.mock('@services/stats/reports/cash-flow.report', () => ({ getCashFlowReport: jest.fn() }));
jest.mock('@services/stats/reports/combined-balance-history.report', () => ({
  getCombinedBalanceHistoryReport: jest.fn(),
}));
jest.mock('@services/stats/reports/spendings-by-categories.report', () => ({
  getSpendingsByCategoriesReport: jest.fn(),
}));
jest.mock('@services/subscriptions/recurring-occurrences', () => ({ getSubscriptionOccurrences: jest.fn() }));
jest.mock('@services/transactions/get-transactions', () => ({ getTransactions: jest.fn() }));

import { getDashboardChartTool } from './get-dashboard-chart';

const tool = captureTools({ register: getDashboardChartTool })[0]!;
const read = async (args: Record<string, unknown>) =>
  parseToolResult({ result: await tool.handler(args, makeExtra({ scopes: ['finance:read'] })) });
const hidden = '11111111-1111-4111-8111-111111111111';
const timezone = 'America/Toronto';
const settings = (value: Record<string, unknown>) => jest.mocked(getUserSettings).mockResolvedValue(value as never);
const cash = jest.mocked(getCashFlowReport);
const totals = { income: 100, expenses: 20, netFlow: 80, savingsRate: 80 };

const day = (date: string, expenses: number) => ({
  periodStart: date,
  periodEnd: date,
  income: 0,
  expenses,
  netFlow: -expenses,
});

const plannedExpense = ({ accountId, amount }: { accountId: string; amount: number }) => ({
  accountId,
  time: new Date('2026-05-16T16:00:00Z'),
  note: null,
  refAmount: Money.fromDecimal(amount),
  transactionType: TRANSACTION_TYPES.expense,
});

const recurringExpense = ({ accountId, refAmount }: { accountId: string; refAmount: number }) => ({
  accountId,
  name: 'Bill',
  date: '2026-05-17',
  refAmount,
  transactionType: TRANSACTION_TYPES.expense,
});

describe('get_dashboard_chart', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    // Still May 14 locally, one day before the user's next payday.
    jest.useFakeTimers().setSystemTime(new Date('2026-05-15T02:00:00Z'));
    jest.mocked(getUserTimezone).mockResolvedValue(timezone);
    jest.mocked(getReportBaseCurrencyPrecision).mockResolvedValue({ code: 'CAD', decimals: 2 });
    settings({});
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('forecasts Spending Pace by pay month and adds only upcoming plans', async () => {
    jest.setSystemTime(new Date('2026-12-25T17:00:00Z'));
    settings({
      payday: 15,
      dashboard: {
        widgets: [
          {
            widgetId: 'spending-pace',
            config: { compare: 'last', includePlanned: true, excludedCategoryIds: [hidden] },
          },
        ],
      },
    });
    const periods = [day('2026-11-15', 10), day('2026-12-01', 40), day('2026-12-16', 20)];
    cash.mockResolvedValueOnce({ periods, totals }).mockResolvedValueOnce({
      periods: [...periods, day('2026-12-20', 50), day('2027-01-02', 5)],
      totals,
    });
    const result = await read({ chart: 'spending-pace' });
    expect(result).toMatchObject({
      from: '2026-12-15',
      to: '2027-01-14',
      compare: 'last',
      spent: 20,
      hasForecast: true,
      forecastSpikeDates: ['2026-12-31'],
      comparison: { byToday: 10, total: 50, forecast: 65, monthsCount: 1 },
    });
    const query = {
      userId: 42,
      timezone,
      from: '2026-09-15',
      to: '2027-01-14',
      granularity: 'daily',
      excludedCategoryIds: [hidden],
    };
    expect(cash).toHaveBeenNthCalledWith(1, { ...query, excludePlanned: true });
    expect(cash).toHaveBeenNthCalledWith(2, query);
  });

  it('returns no Spending Pace forecast without history even when other widgets force scheduled payments', async () => {
    settings({ forceIncludeScheduled: true });
    cash.mockResolvedValue({ periods: [], totals });
    expect(await read({ chart: 'spending-pace' })).toMatchObject({
      includePlanned: false,
      spent: 0,
      comparison: null,
      hasForecast: false,
      forecastSpikeDates: [],
    });
    expect(cash).toHaveBeenCalledTimes(1);
    expect(cash).toHaveBeenCalledWith(expect.objectContaining({ excludePlanned: true }));
  });

  it('keeps the last day comparison without presenting a forecast or echoing a free-text widget ID', async () => {
    settings({ payday: 15, dashboard: { widgets: [{ widgetId: 'spending-pace', id: 'legacy private text' }] } });
    cash.mockResolvedValue({ periods: [day('2026-03-18', 5), day('2026-05-12', 8)], totals });
    expect(await read({ chart: 'spending-pace' })).toMatchObject({
      instanceId: null,
      hasForecast: false,
      spent: 8,
      comparison: { total: 5 },
    });
    await expect(read({ chart: 'spending-pace', instanceId: 'legacy private text' })).rejects.toThrow();
  });

  it('compares matching payday offsets while the projection uses both whole months', async () => {
    jest.setSystemTime(new Date('2026-03-10T12:00:00Z'));
    settings({ payday: 15 });
    cash
      .mockResolvedValueOnce({
        periods: [
          { ...day('2026-01-15', 0), income: 200, netFlow: 200 },
          day('2026-02-07', 20),
          day('2026-02-08', 80),
          { ...day('2026-03-10', 0), income: 100, netFlow: 100 },
        ],
        totals,
      })
      .mockResolvedValueOnce({ periods: [], totals: { income: 150, expenses: 30, netFlow: 120, savingsRate: 80 } });
    const result = await read({ chart: 'cash-flow' });
    expect(result).toMatchObject({
      comparison: {
        current: { from: '2026-02-15', to: '2026-03-10', netFlow: 100 },
        previous: { from: '2026-01-15', to: '2026-02-07', netFlow: 180 },
      },
      previousNetFlow: 180,
      trailingSavingsRate: 50,
      projection: {
        previousNetFlow: 100,
        totals: { income: 150, expenses: 30, netFlow: 120, savingsRate: 80 },
        projectedNet: 120,
      },
    });
    expect(cash).toHaveBeenNthCalledWith(1, expect.objectContaining({ granularity: 'daily', excludePlanned: true }));
  });

  it('reports missing savings rates for a month with spending and no income', async () => {
    cash.mockResolvedValue({
      periods: [day('2026-04-01', 10), day('2026-05-01', 10)],
      totals: { income: 0, expenses: 10, netFlow: -10, savingsRate: 0 },
    });
    expect(await read({ chart: 'cash-flow' })).toMatchObject({
      includePlanned: true,
      includeRecurring: false,
      posted: { savingsRate: null },
      trailingSavingsRate: null,
      projection: { totals: { savingsRate: null } },
    });
  });

  it('uses the saved pay period for the six posted bars and separates upcoming income and bills', async () => {
    settings({
      payday: 15,
      dashboard: {
        widgets: [
          {
            widgetId: 'cash-flow',
            config: { excludedCategoryIds: [hidden], includePlanned: false, includeRecurring: true },
          },
        ],
      },
    });
    cash
      .mockResolvedValueOnce({
        periods: [
          { periodStart: '2026-03-15', periodEnd: '2026-04-14', ...totals, expenses: 40, netFlow: 60 },
          { periodStart: '2026-04-15', periodEnd: '2026-05-14', ...totals },
        ],
        totals,
      })
      .mockResolvedValueOnce({
        periods: [],
        totals: { income: 110.12, expenses: 21.03, netFlow: 89.09, savingsRate: 81 },
      });
    const result = await read({ chart: 'cash-flow' });
    expect(result).toMatchObject({
      from: '2026-04-15',
      to: '2026-05-14',
      today: '2026-05-14',
      timezone,
      currencyCode: 'CAD',
      instanceId: 'cash-flow',
      posted: totals,
      previousNetFlow: 60,
      projection: { upcoming: { income: 10.12, expenses: 1.03 }, projectedNet: 89.09 },
    });
    expect(result).toHaveProperty('trend.length', 6);
    expect(cash).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        userId: 42,
        timezone,
        from: '2025-11-15',
        to: '2026-05-14',
        alignToPayday: true,
        excludePlanned: true,
        excludedCategoryIds: [hidden],
      }),
    );
    expect(cash).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        from: '2026-04-15',
        to: '2026-05-14',
        excludePlanned: true,
        includeRecurring: true,
      }),
    );
  });

  it('uses exact current and previous totals for custom dates, without projecting a finished period', async () => {
    cash.mockResolvedValue({ periods: [], totals });
    const result = await read({ chart: 'cash-flow', from: '2026-05-04', to: '2026-05-06' });
    expect(result).toMatchObject({ instanceId: null, posted: totals, previousNetFlow: 80, projection: null });
    expect(cash).toHaveBeenCalledTimes(4);
    expect(cash).toHaveBeenNthCalledWith(
      4,
      expect.objectContaining({ from: '2026-02-01', to: '2026-04-30', excludePlanned: true }),
    );
    expect(cash).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        from: '2026-05-01',
        to: '2026-05-03',
        excludePlanned: true,
      }),
    );
  });

  it('uses the selected instance and scheduled override, dropping excluded, zero and negative pie slices', async () => {
    settings({
      forceIncludeScheduled: true,
      dashboard: {
        widgets: [
          { widgetId: 'spending-categories' },
          {
            widgetId: 'spending-categories',
            config: {
              showIncome: true,
              includePlanned: false,
              includeRecurring: false,
              excludedCategoryIds: [hidden],
            },
          },
        ],
      },
    });
    await expect(read({ chart: 'spending-categories' })).rejects.toThrow(/instanceId/);
    await expect(read({ chart: 'balance-trend', instanceId: 'spending-categories-2' })).rejects.toThrow(/instanceId/);
    jest.mocked(getSpendingsByCategoriesReport).mockResolvedValue({
      [hidden]: { name: 'Hidden', amount: 100, color: 'red' },
      refund: { name: 'Refund', amount: -20, color: 'blue' },
      empty: { name: 'Empty', amount: 0, color: 'white' },
      pay: { name: 'Pay', amount: 20.24, color: 'green' },
    });
    const result = await read({ chart: 'spending-categories', instanceId: 'spending-categories-2' });
    expect(result).toMatchObject({
      categories: [{ categoryId: 'pay', name: 'Pay', amount: 20.24 }],
      total: 20.24,
    });
    expect(getSpendingsByCategoriesReport).toHaveBeenCalledWith(
      expect.objectContaining({
        transactionType: TRANSACTION_TYPES.income,
        excludePlanned: false,
        includeRecurring: true,
        excludedCategoryIds: [hidden],
      }),
    );
  });

  it('keeps real balances separate from scheduled steps in local days, excluding archived accounts', async () => {
    settings({
      dashboard: {
        widgets: [{ widgetId: 'balance-trend', config: { includeVehiclesInTotal: false, includeRecurring: true } }],
      },
    });
    jest.mocked(getCombinedBalanceHistoryReport).mockResolvedValue([
      {
        date: '2026-05-14',
        accountsBalance: 100,
        cashBalance: 100,
        realAssetsBalance: 0,
        portfoliosBalance: 0,
        venturesBalance: 0,
        vehiclesBalance: 500,
        loansBalance: -30,
        totalBalance: 570,
      },
    ]);
    jest.mocked(getAccounts).mockResolvedValue([
      { id: 'cash', status: 'active', accountCategory: 'cash' },
      { id: 'closed', status: 'archived', accountCategory: 'cash' },
    ] as never);
    const plan = {
      time: new Date('2026-05-16T02:00:00Z'),
      note: 'Private memo',
      refAmount: Money.fromDecimal(10.25),
      transactionType: TRANSACTION_TYPES.expense,
    };
    jest.mocked(getTransactions).mockResolvedValue([
      { ...plan, accountId: 'closed' },
      { ...plan, accountId: 'cash' },
    ] as never);
    jest.mocked(getSubscriptionOccurrences).mockResolvedValue([
      {
        accountId: null,
        name: 'Bill',
        date: '2026-05-17',
        refAmount: 2.5,
        transactionType: TRANSACTION_TYPES.expense,
      },
    ] as never);
    const result = await read({ chart: 'balance-trend' });
    expect(result).toMatchObject({
      points: [{ totalBalance: 70 }],
      projection: {
        points: [
          { date: '2026-05-14', value: 70 },
          { date: '2026-05-15', value: 59.75 },
          { date: '2026-05-17', value: 57.25 },
          { date: '2026-05-31', value: 57.25 },
        ],
        projectedValue: 57.25,
        planCount: 2,
      },
    });
    expect(JSON.stringify(result)).not.toMatch(/Private memo|Bill|closed/);
    expect(getCombinedBalanceHistoryReport).toHaveBeenCalledWith({
      userId: 42,
      timezone,
      from: '2026-04-30',
      to: '2026-05-14',
    });
    expect(getTransactions).toHaveBeenCalledWith(
      expect.objectContaining({
        isPlanned: true,
        order: SORT_DIRECTIONS.asc,
        limit: 30,
        endDate: '2026-06-01T03:59:59.999Z',
      }),
    );
    expect(getSubscriptionOccurrences).toHaveBeenCalledWith({
      userId: 42,
      timezone,
      from: '2026-05-14',
      to: '2026-05-31',
      excludePlanned: false,
    });
  });

  it('projects only accounts included in stats, matching the balance it starts from', async () => {
    settings({ dashboard: { widgets: [{ widgetId: 'balance-trend', config: { includeRecurring: true } }] } });
    jest.mocked(getCombinedBalanceHistoryReport).mockResolvedValue([
      {
        date: '2026-05-14',
        accountsBalance: 100,
        cashBalance: 100,
        realAssetsBalance: 0,
        portfoliosBalance: 0,
        venturesBalance: 0,
        vehiclesBalance: 0,
        loansBalance: 0,
        totalBalance: 100,
      },
    ]);
    jest.mocked(getAccounts).mockResolvedValue([
      { id: 'included', status: 'active', accountCategory: 'cash', excludeFromStats: false },
      { id: 'excluded', status: 'active', accountCategory: 'cash', excludeFromStats: true },
    ] as never);
    jest
      .mocked(getTransactions)
      .mockResolvedValue([
        plannedExpense({ accountId: 'included', amount: 10 }),
        plannedExpense({ accountId: 'excluded', amount: 1000 }),
      ] as never);
    jest
      .mocked(getSubscriptionOccurrences)
      .mockResolvedValue([
        recurringExpense({ accountId: 'included', refAmount: 5 }),
        recurringExpense({ accountId: 'excluded', refAmount: 2000 }),
      ] as never);

    expect(await read({ chart: 'balance-trend' })).toMatchObject({
      points: [{ totalBalance: 100 }],
      projection: { projectedValue: 85, planCount: 2 },
    });

    jest.mocked(getTransactions).mockResolvedValue([plannedExpense({ accountId: 'excluded', amount: 1000 })] as never);
    jest
      .mocked(getSubscriptionOccurrences)
      .mockResolvedValue([recurringExpense({ accountId: 'excluded', refAmount: 2000 })] as never);
    expect(await read({ chart: 'balance-trend' })).toMatchObject({ projection: null });
  });

  it('keeps excluded plans from filling the pending cap and skips the query with no eligible account', async () => {
    settings({ dashboard: { widgets: [{ widgetId: 'balance-trend', config: { includeRecurring: true } }] } });
    jest.mocked(getCombinedBalanceHistoryReport).mockResolvedValue([
      {
        date: '2026-05-14',
        accountsBalance: 100,
        cashBalance: 100,
        realAssetsBalance: 0,
        portfoliosBalance: 0,
        venturesBalance: 0,
        vehiclesBalance: 0,
        loansBalance: 0,
        totalBalance: 100,
      },
    ]);
    const excluded = { id: 'excluded', status: 'active', accountCategory: 'cash', excludeFromStats: true };
    jest
      .mocked(getAccounts)
      .mockResolvedValue([{ ...excluded, id: 'included', excludeFromStats: false }, excluded] as never);
    const rows = [
      ...Array.from({ length: 30 }, () => plannedExpense({ accountId: 'excluded', amount: 1000 })),
      plannedExpense({ accountId: 'included', amount: 10 }),
    ];
    // Same contract as the service: an empty account list means no account filter.
    jest
      .mocked(getTransactions)
      .mockImplementation((async ({ accountIds, limit }: { accountIds?: string[]; limit: number }) =>
        rows.filter((row) => !accountIds?.length || accountIds.includes(row.accountId)).slice(0, limit)) as never);
    jest
      .mocked(getSubscriptionOccurrences)
      .mockResolvedValue([{ ...recurringExpense({ accountId: 'any', refAmount: 5 }), accountId: null }] as never);

    expect(await read({ chart: 'balance-trend' })).toMatchObject({
      pendingPlanLimitReached: false,
      projection: { projectedValue: 85, planCount: 2 },
    });
    expect(getTransactions).toHaveBeenCalledWith(
      expect.objectContaining({ accountIds: ['included'], limit: 30, order: SORT_DIRECTIONS.asc }),
    );

    jest.mocked(getTransactions).mockClear();
    jest.mocked(getAccounts).mockResolvedValue([excluded] as never);
    expect(await read({ chart: 'balance-trend' })).toMatchObject({
      pendingPlanLimitReached: false,
      projection: { projectedValue: 95, planCount: 1 },
    });
    expect(getTransactions).not.toHaveBeenCalled();
  });

  it('uses the day before the chart for spikes and applies the saved thresholds and count', async () => {
    const config = {
      spikePercentThreshold: 10,
      spikeAbsoluteThreshold: 1000,
      spikeMaxCount: 1,
      privateKey: 'never return',
    };
    settings({ dashboard: { widgets: [{ widgetId: 'balance-trend', config }] } });
    jest.mocked(getCombinedBalanceHistoryReport).mockResolvedValue(
      [100, 125, 100, 105].map((totalBalance, i) => ({
        date: '2026-05-0' + (i + 1),
        accountsBalance: totalBalance,
        cashBalance: totalBalance,
        realAssetsBalance: 0,
        portfoliosBalance: 0,
        venturesBalance: 0,
        vehiclesBalance: 0,
        loansBalance: 0,
        totalBalance,
      })),
    );
    const result = await read({ chart: 'balance-trend', from: '2026-05-02', to: '2026-05-04' });
    expect(result).toMatchObject({
      previousTotal: 100,
      spikes: [{ date: '2026-05-02', deltaAbsolute: 25, deltaPercent: 25 }],
      projection: null,
    });
    expect(result).toHaveProperty('points.length', 3);
    expect(JSON.stringify(result)).not.toContain('never return');
  });

  it('rejects over a year of daily balances before requesting history', async () => {
    await expect(read({ chart: 'balance-trend', from: '2025-01-01', to: '2026-01-02' })).rejects.toThrow(/366 days/);
    expect(getCombinedBalanceHistoryReport).not.toHaveBeenCalled();
  });

  it('does not invent a forecast with no actual balance', async () => {
    jest.mocked(getCombinedBalanceHistoryReport).mockResolvedValue([]);
    expect(await read({ chart: 'balance-trend' })).toMatchObject({
      instanceId: 'balance-trend',
      points: [],
      projection: null,
    });
    expect(getTransactions).not.toHaveBeenCalled();
    expect(getSubscriptionOccurrences).not.toHaveBeenCalled();
  });

  it('keeps Spending Pace on its own planned switch even with the global override', async () => {
    settings({
      forceIncludeScheduled: true,
      dashboard: { widgets: [{ widgetId: 'spending-pace', config: { excludedCategoryIds: [hidden] } }] },
    });
    cash.mockResolvedValue({ periods: [], totals });
    expect(await read({ chart: 'spending-pace' })).toMatchObject({ includePlanned: false });
    expect(cash).toHaveBeenCalledTimes(1);
    expect(cash).toHaveBeenCalledWith(
      expect.objectContaining({
        timezone,
        granularity: 'daily',
        excludePlanned: true,
        excludedCategoryIds: [hidden],
      }),
    );
  });

  it('rejects partial, reversed or invalid dates, and historical spending pace', async () => {
    await expect(read({ chart: 'cash-flow', from: '2026-01-01' })).rejects.toThrow();
    await expect(read({ chart: 'cash-flow', from: '2026-02-02', to: '2026-02-01' })).rejects.toThrow();
    await expect(read({ chart: 'cash-flow', from: '2026-02-30', to: '2026-03-01' })).rejects.toThrow();
    await expect(read({ chart: 'spending-pace', from: '2026-02-01', to: '2026-02-28' })).rejects.toThrow(
      /current pay period/,
    );
    expect(cash).not.toHaveBeenCalled();
  });
});
