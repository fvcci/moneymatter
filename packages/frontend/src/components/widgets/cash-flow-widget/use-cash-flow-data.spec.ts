import { getCashFlow } from '@/api/stats';
import { VUE_QUERY_CACHE_KEYS } from '@/common/const';
import type { GetCashFlowResponse } from '@bt/shared/types';
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { type VueWrapper, flushPromises, mount } from '@vue/test-utils';
import { endOfDay, format, parseISO } from 'date-fns';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, ref } from 'vue';

import { useCashFlowData } from './use-cash-flow-data';

vi.mock('@/api/stats', () => ({ getCashFlow: vi.fn() }));
vi.mock('@/composable/data-queries/user-settings', async () => {
  const vue = await import('vue');
  return { useUserSettings: () => ({ data: vue.ref({ payday: 1 }), isPending: vue.ref(false) }) };
});
vi.mock('@/stores', async () => {
  const vue = await import('vue');
  return { useRootStore: () => ({ isAppInitialized: vue.ref(true) }) };
});
vi.mock('pinia', async (importOriginal) => ({
  ...(await importOriginal<typeof import('pinia')>()),
  storeToRefs: (store: unknown) => store,
}));

type Totals = { income: number; expenses: number };
type Params = Parameters<typeof getCashFlow>[0];

const response = ({ start, income, expenses }: Totals & { start: string }): GetCashFlowResponse => ({
  periods: [{ periodStart: start, periodEnd: start, income, expenses, netFlow: income - expenses }],
  totals: { income, expenses, netFlow: income - expenses, savingsRate: 0 },
});

const isScheduledCall = ({ includeRecurring, excludePlanned }: Params) => !!includeRecurring || !excludePlanned;

/** The month's posted totals, and the totals with scheduled money the endpoint returns on top. */
const mockTotals = ({ posted, withScheduled }: { posted: Totals; withScheduled: Totals }) =>
  vi
    .mocked(getCashFlow)
    .mockImplementation(async (params) =>
      response({ start: '2026-07-01', ...(isScheduledCall(params) ? withScheduled : posted) }),
    );

const JULY = { from: parseISO('2026-07-01'), to: endOfDay(parseISO('2026-07-31')) };
const JUNE = { from: parseISO('2026-06-01'), to: endOfDay(parseISO('2026-06-30')) };

let wrapper: VueWrapper;
const mountData = ({ period = JULY, includePlanned = true, includeRecurring = true } = {}) => {
  let data!: ReturnType<typeof useCashFlowData>;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  wrapper = mount(
    defineComponent({
      setup() {
        data = useCashFlowData({
          selectedPeriod: () => period,
          excludedCategoryIds: ref(['hidden-category']),
          includePlanned: ref(includePlanned),
          includeRecurring: ref(includeRecurring),
        });
        return () => null;
      },
    }),
    { global: { plugins: [[VueQueryPlugin, { queryClient }]] } },
  );
  return { data, queryClient };
};

const calls = () => vi.mocked(getCashFlow).mock.calls.map(([params]) => params);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: parseISO('2026-07-14T12:00:00') });
  vi.resetAllMocks();
});

afterEach(() => {
  wrapper.unmount();
  vi.useRealTimers();
});

describe('useCashFlowData', () => {
  it('keeps the pay preview available before the first transaction', async () => {
    const empty = { income: 0, expenses: 0 };
    mockTotals({ posted: empty, withScheduled: empty });
    const { data } = mountData();
    await vi.waitFor(() => expect(data.upcoming.value).toEqual(empty));
    expect(data.isEmpty.value).toBe(false);
  });

  it('keeps scheduled money out of the posted totals and reports it as upcoming', async () => {
    mockTotals({ posted: { income: 100, expenses: 700 }, withScheduled: { income: 600, expenses: 950 } });
    const { data } = mountData();

    await vi.waitFor(() => expect(data.upcoming.value).toEqual({ income: 500, expenses: 250 }));
    expect(data.currentTotals.value).toMatchObject({ income: 100, expenses: 700, netFlow: -600 });

    const [scheduled, ...others] = calls().filter(isScheduledCall);
    expect(others).toHaveLength(0);
    expect(scheduled).toMatchObject({ includeRecurring: true, excludePlanned: undefined });
    expect([scheduled!.from, scheduled!.to].map((day) => format(day, 'yyyy-MM-dd'))).toEqual([
      '2026-07-01',
      '2026-07-31',
    ]);
    expect(calls().every(({ excludedCategoryIds }) => excludedCategoryIds?.[0] === 'hidden-category')).toBe(true);
  });

  it('asks only for the scheduled sources that are on', async () => {
    mockTotals({ posted: { income: 0, expenses: 0 }, withScheduled: { income: 0, expenses: 0 } });
    mountData({ includePlanned: false });
    await vi.waitFor(() => expect(calls().filter(isScheduledCall)).toHaveLength(1));
    expect(calls().find(isScheduledCall)).toMatchObject({ includeRecurring: true, excludePlanned: true });
  });

  it('has nothing upcoming, and sends no scheduled request, with both sources off', async () => {
    mockTotals({ posted: { income: 100, expenses: 700 }, withScheduled: { income: 600, expenses: 950 } });
    const { data } = mountData({ includePlanned: false, includeRecurring: false });

    await vi.waitFor(() => expect(data.upcoming.value).toEqual({ income: 0, expenses: 0 }));
    expect(calls().filter(isScheduledCall)).toHaveLength(0);
  });

  it('does not project a period that has ended', async () => {
    vi.mocked(getCashFlow).mockResolvedValue(response({ start: '2026-06-01', income: 900, expenses: 400 }));
    const { data } = mountData({ period: JUNE });

    await vi.waitFor(() => expect(data.currentTotals.value.netFlow).toBe(500));
    expect(data.canProject.value).toBe(false);
    expect(data.upcoming.value).toBeNull();
    expect(calls().filter(isScheduledCall)).toHaveLength(0);
  });

  it('withholds upcoming until both totals have refreshed after a payment posts', async () => {
    const before = { posted: { income: 0, expenses: 100 }, withScheduled: { income: 500, expenses: 100 } };
    mockTotals(before);
    const { data, queryClient } = mountData();
    await vi.waitFor(() => expect(data.upcoming.value).toEqual({ income: 500, expenses: 0 }));

    let finishScheduled!: () => void;
    const paid = { income: 500, expenses: 100 };
    vi.mocked(getCashFlow).mockImplementation(async (params) => {
      if (isScheduledCall(params)) await new Promise<void>((resolve) => (finishScheduled = resolve));
      return response({ start: '2026-07-01', ...paid });
    });
    void queryClient.invalidateQueries({ queryKey: [VUE_QUERY_CACHE_KEYS.widgetCashFlow[0]] });

    await vi.waitFor(() => expect(data.currentTotals.value.income).toBe(500));
    expect(data.upcoming.value).toBeNull();

    finishScheduled();
    await vi.waitFor(() => expect(data.upcoming.value).toEqual({ income: 0, expenses: 0 }));
  });

  it('keeps the posted totals when the scheduled request fails, and recovers on retry', async () => {
    vi.mocked(getCashFlow).mockImplementation(async (params) => {
      if (isScheduledCall(params)) throw new Error('unavailable');
      return response({ start: '2026-07-01', income: 100, expenses: 700 });
    });
    const { data } = mountData();

    await vi.waitFor(() => expect(data.isUpcomingError.value).toBe(true));
    expect(data.upcoming.value).toBeNull();
    expect(data.currentTotals.value.netFlow).toBe(-600);

    mockTotals({ posted: { income: 100, expenses: 700 }, withScheduled: { income: 600, expenses: 700 } });
    await data.retryUpcoming();
    await flushPromises();
    expect(data.isUpcomingError.value).toBe(false);
    expect(data.upcoming.value).toEqual({ income: 500, expenses: 0 });
  });

  it('reports a recorded cash flow failure instead of showing zero income and expenses', async () => {
    vi.mocked(getCashFlow).mockRejectedValue(new Error('offline'));
    const { data } = mountData();
    await vi.waitFor(() => expect(data.isPostedError.value).toBe(true));
    expect(data.upcoming.value).toBeNull();
    mockTotals({ posted: { income: 100, expenses: 70 }, withScheduled: { income: 100, expenses: 80 } });
    await data.retryUpcoming();
    await flushPromises();
    expect(data.isPostedError.value).toBe(false);
    expect(data.currentTotals.value.netFlow).toBe(30);
  });
});
