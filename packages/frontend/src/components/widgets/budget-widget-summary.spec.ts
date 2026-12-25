import {
  loadBudgetPlanPeriodView,
  loadBudgetPlanPeriods,
  loadBudgetPlanScheduled,
  loadBudgetPlans,
} from '@/api/budget-plans';
import dashboardEn from '@/i18n/locales/chunks/en/pages/dashboard.json';
import { areAmountsHidden } from '@/js/helpers/formatters';
import type {
  BudgetPlanModel,
  BudgetPlanPeriodView,
  BudgetPlanPeriodViewLine,
  BudgetPlanPeriodViewLineGoal,
  BudgetPlanScheduled,
  BudgetPlanScheduledItem,
} from '@bt/shared/types';
import { createTestingPinia } from '@pinia/testing';
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { RouterLinkStub, enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { nextTick, reactive, ref } from 'vue';
import { createI18n } from 'vue-i18n';

import { everydayPace, periodDaysLeft, summarizeBudget } from './budget-widget-summary';

const NOW = new Date(2030, 5, 20, 12);

const line = ({
  lineId,
  assigned = 0,
  carriedIn = 0,
  activity = 0,
  autoAssigned = 0,
  ...rest
}: Partial<BudgetPlanPeriodViewLine> & { lineId: string }) =>
  ({
    lineId,
    name: lineId,
    assigned,
    carriedIn,
    activity,
    autoAssigned,
    available: carriedIn + assigned + autoAssigned + activity,
    autoCover: false,
    carryPolicy: 'none',
    goal: null,
    pace: null,
    ...rest,
  }) as BudgetPlanPeriodViewLine;

const yearlyGoal = (overrides: Partial<BudgetPlanPeriodViewLineGoal> = {}) =>
  ({
    frequency: 'yearly',
    behavior: 'budget_another',
    amount: 1200,
    target: 1200,
    progress: 600,
    dueDate: '2030-12-31',
    startPeriodStart: '2030-01-01',
    stopAtBalance: null,
    ...overrides,
  }) as BudgetPlanPeriodViewLineGoal;

const annualLine = (goal?: Partial<BudgetPlanPeriodViewLineGoal>) =>
  line({ lineId: 'annual', carriedIn: -250, assigned: 100, carryPolicy: 'signed', goal: yearlyGoal(goal) });

const bill = ({ lineId, amount }: { lineId: string | null; amount: number }) =>
  ({ lineId, amount }) as BudgetPlanScheduledItem;

const summarize = ({
  lines,
  bills = [],
  isCurrent = true,
  periods = [],
}: {
  lines: BudgetPlanPeriodViewLine[];
  bills?: BudgetPlanScheduledItem[] | null;
  isCurrent?: boolean;
  periods?: { startDate: string; endDate: string }[];
}) =>
  summarizeBudget({
    view: { lines, period: { isCurrent, endDate: '2030-07-01' } as BudgetPlanPeriodView['period'] },
    scheduled: bills && { items: bills },
    decimals: 2,
    periods,
    now: NOW,
  });

describe('components/widgets/budget-widget-summary', () => {
  test('reserves the split and earlier unpaid bills once instead of charging the whole bill to its parent line', () => {
    const { everyday, annual, outsideBills } = summarizeBudget({
      view: {
        period: { isCurrent: true } as BudgetPlanPeriodView['period'],
        lines: [line({ lineId: 'a', assigned: 300 }), annualLine()],
      },
      scheduled: {
        items: [bill({ lineId: 'a', amount: -100 })],
        outflowsByLine: [
          { lineId: 'a', amount: -70 },
          { lineId: 'annual', amount: -40 },
          { lineId: null, amount: -15 },
        ],
      },
      decimals: 2,
      periods: [],
      now: NOW,
    });

    expect(everyday).toMatchObject({ bills: 70, remaining: 230 });
    expect(annual[0]).toMatchObject({ bills: 40, remaining: -190 });
    expect(outsideBills).toBe(15);
  });

  test('takes unpaid bills off the everyday lines and keeps the annual deficit apart', () => {
    const { isSplit, everyday, annual, totalRemaining } = summarize({
      lines: [
        line({ lineId: 'a', assigned: 300, activity: -100 }),
        line({ lineId: 'b', assigned: 200, activity: -50 }),
        annualLine(),
      ],
      bills: [bill({ lineId: 'a', amount: -80 }), bill({ lineId: 'annual', amount: -20 })],
    });

    expect(isSplit).toBe(true);
    expect(everyday).toMatchObject({ limit: 500, spent: 150, bills: 80, remaining: 270, overCount: 0 });
    expect(everyday.spentPercent).toBeCloseTo(30);
    expect(everyday.committedPercent).toBeCloseTo(46);
    expect(annual).toHaveLength(1);
    expect(annual[0]).toMatchObject({ assigned: 100, bills: 20, remaining: -170, target: 1200 });
    expect(totalRemaining).toBe(100);
  });

  test.each([{ autoCover: false }, { autoCover: true }])(
    'leaves the same amount once a bill posts as a transaction ($autoCover)',
    ({ autoCover }) => {
      const other = line({ lineId: 'b', assigned: 100 });
      const before = summarize({
        lines: [line({ lineId: 'a', assigned: 50, autoCover }), other],
        bills: [bill({ lineId: 'a', amount: -80 })],
      });
      const after = summarize({
        lines: [line({ lineId: 'a', assigned: 50, activity: -80, autoCover, autoAssigned: autoCover ? 30 : 0 }), other],
      });

      expect(before.everyday.remaining).toBe(autoCover ? 100 : 70);
      expect(after.everyday).toMatchObject({
        remaining: before.everyday.remaining,
        limit: before.everyday.limit,
        overCount: before.everyday.overCount,
      });
    },
  );

  test('counts a line its bills push over while the group is still under', () => {
    const { everyday } = summarize({
      lines: [line({ lineId: 'a', assigned: 50 }), line({ lineId: 'b', assigned: 500 })],
      bills: [bill({ lineId: 'a', amount: -80 })],
    });

    expect(everyday).toMatchObject({ remaining: 470, overCount: 1 });
  });

  test('expects no automatic cover in a period that has not started', () => {
    const { everyday } = summarize({
      lines: [line({ lineId: 'a', assigned: 50, autoCover: true })],
      bills: [bill({ lineId: 'a', amount: -80 })],
      isCurrent: false,
    });

    expect(everyday).toMatchObject({ remaining: -30, overCount: 1 });
  });

  test('ignores expected income and reports bills no line holds without taking them off', () => {
    const { everyday, outsideBills } = summarize({
      lines: [line({ lineId: 'a', assigned: 100 })],
      bills: [
        bill({ lineId: 'a', amount: 900 }),
        bill({ lineId: null, amount: -40 }),
        bill({ lineId: 'gone', amount: -2 }),
      ],
    });

    expect(everyday).toMatchObject({ bills: 0, remaining: 100 });
    expect(outsideBills).toBe(42);
  });

  test('takes nothing off when the bills are unknown', () => {
    const { everyday, outsideBills } = summarize({
      lines: [line({ lineId: 'a', assigned: 100, activity: -30 })],
      bills: null,
    });

    expect(everyday).toMatchObject({ bills: 0, remaining: 70, limit: 100 });
    expect(outsideBills).toBe(0);
  });

  test('strips float noise, so a fully used budget is not over', () => {
    const { everyday } = summarize({
      lines: [line({ lineId: 'a', assigned: 0.3, activity: -0.1 })],
      bills: [bill({ lineId: 'a', amount: -0.1 }), bill({ lineId: 'a', amount: -0.1 })],
    });

    expect(everyday).toMatchObject({ remaining: 0, overCount: 0 });
    expect(everyday.rows[0]?.remaining).toBe(0);
  });

  test.each([
    { name: 'no annual goal', lines: [line({ lineId: 'a', assigned: 10 }), line({ lineId: 'b', assigned: 20 })] },
    { name: 'only annual goals', lines: [annualLine()] },
    {
      name: 'a yearly goal whose line resets',
      lines: [line({ lineId: 'a', assigned: 10 }), line({ lineId: 'b', goal: yearlyGoal() })],
    },
    { name: 'no lines', lines: [] },
  ])('keeps one group with $name', ({ lines }) => {
    const { isSplit, everyday, annual, totalRemaining } = summarize({ lines });

    expect(isSplit).toBe(false);
    expect(annual).toEqual([]);
    expect(everyday.rows).toHaveLength(lines.length);
    expect(everyday.remaining).toBe(totalRemaining);
  });

  describe('annual funding', () => {
    test('uses the first period boundary after a mid-month due date', () => {
      const { annual } = summarize({
        lines: [line({ lineId: 'a' }), annualLine({ dueDate: '2030-12-15' })],
        periods: [{ startDate: '2029-12-01', endDate: '2030-01-01' }],
      });
      expect(annual[0]?.annualRemaining).toEqual({ amount: 450, until: '2030-12-15' });
    });

    test.each([
      { repeatEvery: 1, repeatUnit: 'years' as const },
      { repeatEvery: 12, repeatUnit: 'months' as const },
    ])('separates a repeating annual due date in $repeatUnit', (repeat) => {
      expect(annualOf({ frequency: 'by_date', ...repeat })?.target).toBe(1200);
    });

    const annualOf = (goal?: Partial<BudgetPlanPeriodViewLineGoal>) =>
      summarize({ lines: [line({ lineId: 'a', assigned: 10 }), annualLine(goal)] }).annual[0];

    test('adds the unfunded part of the target to what is available', () => {
      expect(annualOf()).toMatchObject({
        funded: { amount: 600, since: null },
        annualRemaining: { amount: 450, until: '2030-12-31' },
      });
      expect(annualOf({ progress: 1300 })?.annualRemaining?.amount).toBe(-150);
    });

    test('auto-cover counts toward the target before and after an unpaid bill posts', () => {
      const groceries = line({ lineId: 'a', assigned: 300 });
      const travel = { lineId: 'annual', assigned: 100, carryPolicy: 'signed', autoCover: true } as const;
      const before = summarize({
        lines: [groceries, line({ ...travel, goal: yearlyGoal() })],
        bills: [bill({ lineId: 'annual', amount: -130 })],
      });
      const after = summarize({
        lines: [groceries, line({ ...travel, goal: yearlyGoal({ progress: 630 }), activity: -130, autoAssigned: 30 })],
      });

      expect(before.annual[0]?.annualRemaining?.amount).toBe(570);
      expect(before.annual[0]?.annualRemaining).toEqual(after.annual[0]?.annualRemaining);
      expect(before.annual[0]?.funded?.amount).toBe(600);
    });

    test('a deficit that resets next period only reduces the annual amount if the target is due this period', () => {
      const projection = (dueDate: string) =>
        summarize({
          lines: [
            line({ lineId: 'a', assigned: 100 }),
            line({
              lineId: 'annual',
              assigned: 100,
              activity: -150,
              carryPolicy: 'floor',
              goal: yearlyGoal({ dueDate, startPeriodStart: '2029-01-01' }),
            }),
          ],
        }).annual[0];
      expect(projection('2030-06-30')?.annualRemaining?.amount).toBe(550);
      expect(projection('2030-07-01')?.annualRemaining?.amount).toBe(600);
      expect(projection('2030-07-01')?.remaining).toBe(-50);
    });

    test('gives no annual figure when the goal started mid-cycle', () => {
      expect(annualOf({ startPeriodStart: '2030-06-01' })).toMatchObject({
        funded: { amount: 600, since: '2030-06-01' },
        annualRemaining: null,
      });
    });

    test('gives no annual figure past the due date or with a balance cap', () => {
      expect(annualOf({ dueDate: '2030-06-19', startPeriodStart: '2029-01-01' })?.annualRemaining).toBeNull();
      expect(annualOf({ stopAtBalance: 500 })?.annualRemaining).toBeNull();
    });

    test('does not read a balance goal as contributions', () => {
      expect(annualOf({ behavior: 'refill_up_to' })).toMatchObject({ funded: null, annualRemaining: null });
    });
  });

  test('counts the annual goals over budget apart from the everyday lines', () => {
    const lines = [line({ lineId: 'a', assigned: 100, activity: -120 }), annualLine()];

    expect(summarize({ lines })).toMatchObject({ annualOverCount: 1, everyday: { overCount: 1 } });
    // The only group already reports its own lines.
    expect(summarize({ lines: [annualLine()] })).toMatchObject({ annualOverCount: 0, everyday: { overCount: 1 } });
  });

  describe('everydayPace', () => {
    const JUNE = { startDate: '2030-06-01', endDate: '2030-07-01' };

    const paceOf = ({
      lines = [line({ lineId: 'a', assigned: 220 })],
      scheduled = { items: [], outflowsByLine: [] },
      today = '2030-06-20',
      period = JUNE,
      decimals = 2,
    }: {
      lines?: BudgetPlanPeriodViewLine[];
      scheduled?: Pick<BudgetPlanScheduled, 'items' | 'outflowsByLine'> | null;
      today?: string;
      period?: { startDate: string; endDate: string };
      decimals?: number;
    } = {}) => {
      const { everyday } = summarizeBudget({
        view: { lines, period: { ...period, isCurrent: true } as BudgetPlanPeriodView['period'] },
        periods: [],
        scheduled,
        decimals,
        now: NOW,
      });
      return everydayPace({ everyday, scheduled, period, decimals, today });
    };

    test('spreads what is left after bills from today through the last day of the period, both counted', () => {
      const result = paceOf({
        lines: [line({ lineId: 'a', assigned: 330, activity: -30 }), annualLine()],
        scheduled: {
          items: [bill({ lineId: 'a', amount: -80 })],
          outflowsByLine: [
            { lineId: 'a', amount: -80 },
            { lineId: 'annual', amount: -40 },
          ],
        },
      });

      expect(result).toMatchObject({ status: 'ready', dailyAmount: 20, lastDay: '2030-06-30' });
      const days = result?.status === 'ready' ? result.days : [];
      expect(days).toHaveLength(11);
      expect(days[0]).toEqual({ day: '2030-06-20', remaining: 200 });
      expect(days.at(-1)).toEqual({ day: '2030-06-30', remaining: 0 });
    });

    test.each(['open_ended', 'by_date'] as const)('protects %s savings and counts deficits', (frequency) => {
      const goal = yearlyGoal({ frequency, repeatEvery: null, repeatUnit: null });
      const result = paceOf({
        lines: [
          line({ lineId: 'a', assigned: 231 }),
          line({ lineId: 'savings', carriedIn: 5000, goal }),
          line({ lineId: 'deficit', activity: -11, goal }),
        ],
      });
      expect(result).toMatchObject({ status: 'ready', dailyAmount: 20 });
    });

    test('gives the whole amount to the last day', () => {
      expect(paceOf({ today: '2030-06-30' })).toEqual({
        status: 'ready',
        lastDay: '2030-06-30',
        dailyAmount: 220,
        days: [{ day: '2030-06-30', remaining: 0 }],
      });
    });

    test('starts with the period when it has not begun', () => {
      expect(paceOf({ today: '2030-05-30' })).toMatchObject({ dailyAmount: 7.33, days: { 0: { day: '2030-06-01' } } });
    });

    test.each([
      { left: 200, decimals: 2, dailyAmount: 66.67, dayEnds: [133.33, 66.67, 0] },
      { left: 200, decimals: 0, dailyAmount: 67, dayEnds: [133, 67, 0] },
      { left: 100, decimals: 2, dailyAmount: 33.33, dayEnds: [66.67, 33.33, 0] },
    ])('rounds the daily amount like the day-end amounts ($left, $decimals decimals)', (example) => {
      const { left, decimals, dailyAmount, dayEnds } = example;
      const result = paceOf({ lines: [line({ lineId: 'a', assigned: left })], today: '2030-06-28', decimals });

      expect(result).toMatchObject({ dailyAmount });
      expect(result?.status === 'ready' && result.days.map((day) => day.remaining)).toEqual(dayEnds);
    });

    test.each([
      { today: '2030-05-30', count: 30 },
      { today: '2030-06-01', count: 30 },
      { today: '2030-06-20', count: 11 },
      { today: '2030-06-30', count: 1 },
      { today: '2030-07-01', count: 0 },
    ])('counts $count days from $today through the last day', ({ today, count }) => {
      expect(periodDaysLeft({ period: JUNE, today }).count).toBe(count);
    });

    test.each([
      { name: 'used up', activity: -220 },
      { name: 'overspent', activity: -300 },
    ])('gives no daily amount when the budget is $name', ({ activity }) => {
      expect(paceOf({ lines: [line({ lineId: 'a', assigned: 220, activity })] })).toEqual({
        status: 'spent',
        lastDay: '2030-06-30',
      });
    });

    test.each([
      { name: 'failed to load', scheduled: null },
      { name: 'lack the per-line sums', scheduled: { items: [bill({ lineId: 'a', amount: -80 })] } },
    ])('gives no daily amount when the bills $name', ({ scheduled }) => {
      expect(paceOf({ scheduled })).toEqual({ status: 'needsBills' });
    });

    test.each([
      { name: 'only annual goals', params: { lines: [annualLine({ progress: 0 })] } },
      { name: 'no lines', params: { lines: [] } },
      { name: 'a period that ended', params: { today: '2030-07-01' } },
    ])('is absent with $name', ({ params }) => {
      expect(paceOf(params)).toBeNull();
    });
  });
});

const settings = vi.hoisted(() => ({ timezone: '' }));
vi.mock('@/api/user-settings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/user-settings')>()),
  getUserSettings: async () => ({ timezone: settings.timezone }),
}));
vi.mock('@/api/budget-plans', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/budget-plans')>()),
  loadBudgetPlans: vi.fn(),
  loadBudgetPlanPeriods: vi.fn(),
  loadBudgetPlanPeriodView: vi.fn(),
  loadBudgetPlanScheduled: vi.fn(),
}));
vi.mock('@/stores', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/stores')>()),
  useRootStore: () => reactive({ isAppInitialized: ref(true) }),
  useCurrenciesStore: () => reactive({ baseCurrency: ref({ currency: { code: 'USD' } }) }),
}));

describe('components/widgets/budget-widget pace', () => {
  enableAutoUnmount(afterEach);

  const period = { id: 'june', startDate: '2030-06-01', endDate: '2030-07-01', isCurrent: true };
  const groceries = line({ lineId: 'a', name: 'Groceries', assigned: 330, activity: -30, groupId: null });
  const annual = { ...annualLine({ status: 'underfunded' }), groupId: null };

  const renderWidget = async () => {
    const { default: BudgetWidget } = await import('./budget-widget.vue');
    return mount(BudgetWidget, {
      global: {
        plugins: [
          createTestingPinia({ createSpy: vi.fn }),
          [VueQueryPlugin, { queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }) }],
          createI18n({
            legacy: false,
            locale: 'en',
            missingWarn: false,
            fallbackWarn: false,
            messages: { en: dashboardEn },
          }),
        ],
        stubs: { RouterLink: RouterLinkStub, DesktopOnlyTooltip: true },
      },
    });
  };

  const mountWidget = async ({
    lines = [groceries],
    scheduled = async () => ({ items: [], outflowsByLine: [{ lineId: 'a', amount: -80 }] }) as never,
  }: { lines?: BudgetPlanPeriodViewLine[]; scheduled?: () => Promise<BudgetPlanScheduled> } = {}) => {
    vi.mocked(loadBudgetPlanPeriodView).mockResolvedValue({ period, lines, groups: [] } as never);
    vi.mocked(loadBudgetPlanScheduled).mockImplementation(scheduled);
    const wrapper = await renderWidget();
    // Each query starts once the one before it gives an ID.
    await vi.waitFor(() => expect(loadBudgetPlanScheduled).toHaveBeenCalled());
    await flushPromises();
    return { wrapper, pace: wrapper.find('[data-testid="budget-widget-pace"]') };
  };

  /** 110px wide, so each of the 11 days takes 10px. */
  const pointerOn = ({ chart }: { chart: Element }) => {
    chart.getBoundingClientRect = () => new DOMRect(0, 0, 110, 48);
    return async ({ type, pointerType, target = chart }: { type: string; pointerType: string; target?: Element }) => {
      const event = new MouseEvent(type, { bubbles: type !== 'pointerleave', clientX: 15 });
      Object.defineProperty(event, 'pointerType', { value: pointerType });
      target.dispatchEvent(event);
      await flushPromises();
    };
  };
  const isTooltipOpen = () => !!document.body.textContent?.includes('Left at the end of the day');

  beforeEach(() => {
    settings.timezone = '';
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    vi.mocked(loadBudgetPlans).mockResolvedValue([{ id: 'plan', deletedAt: null } as unknown as BudgetPlanModel]);
    vi.mocked(loadBudgetPlanPeriods).mockResolvedValue([period] as never);
  });

  afterEach(() => {
    areAmountsHidden.value = false;
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  test('counts days in the saved timezone when travelling across midnight', async () => {
    settings.timezone = 'America/Toronto';
    vi.setSystemTime(new Date('2030-06-30T02:00:00Z'));
    const { wrapper, pace } = await mountWidget();
    expect(wrapper.text()).toContain('2 days left');
    expect(pace.text()).toContain('About $110.00 a day');
  });

  test('shows the daily amount and reads out each day from the keyboard', async () => {
    const { wrapper, pace } = await mountWidget();
    expect(wrapper.text()).toContain('11 days left');
    expect(pace.text()).toContain('About $20.00 a day through 30 Jun');
    expect(pace.text()).not.toContain('annual goal');

    const chart = pace.get('[role="slider"]');
    expect(chart.attributes('aria-valuetext')).toBe('20 Jun: $200.00 left at the end of the day');

    for (const [key, day, text] of [
      ['ArrowLeft', '1', '20 Jun: $200.00'],
      ['ArrowRight', '2', '21 Jun: $180.00'],
      ['End', '11', '30 Jun: $0.00'],
      ['ArrowRight', '11', '30 Jun: $0.00'],
    ] as const) {
      await chart.trigger('keydown', { key });
      expect(chart.attributes('aria-valuenow'), key).toBe(day);
      expect(chart.attributes('aria-valuetext'), key).toContain(text);
    }
    expect(document.body.textContent).toContain('Left at the end of the day$0.00');

    await chart.trigger('keydown', { key: 'Escape' });
    expect(isTooltipOpen()).toBe(false);
  });

  test('keeps the tapped day open after the finger lifts and closes it on a tap outside', async () => {
    const { pace } = await mountWidget();
    const chart = pace.get('[role="slider"]');
    const pointer = pointerOn({ chart: chart.element });

    await pointer({ type: 'pointerdown', pointerType: 'touch' });
    await pointer({ type: 'pointerleave', pointerType: 'touch' });
    expect(isTooltipOpen()).toBe(true);
    expect(chart.attributes('aria-valuetext')).toContain('21 Jun: $180.00');

    await pointer({ type: 'pointerdown', pointerType: 'touch', target: document.body });
    expect(isTooltipOpen()).toBe(false);
  });

  test('closes the hovered day when the mouse leaves', async () => {
    const { pace } = await mountWidget();
    const pointer = pointerOn({ chart: pace.get('[role="slider"]').element });

    await pointer({ type: 'pointermove', pointerType: 'mouse' });
    expect(isTooltipOpen()).toBe(true);
    await pointer({ type: 'pointerleave', pointerType: 'mouse' });
    expect(isTooltipOpen()).toBe(false);
  });

  test('masks the amounts in the text, chart, accessible value and tooltip', async () => {
    const { pace } = await mountWidget();
    const chart = pace.get('[role="slider"]');
    await chart.trigger('keydown', { key: 'Home' });
    const drawing = pace.get('svg').html();
    expect(document.body.textContent).toContain('$200.00');

    areAmountsHidden.value = true;
    await nextTick();

    expect(pace.text()).toContain('About •••• a day through 30 Jun');
    expect(chart.attributes('aria-valuetext')).toBe('20 Jun: •••• left at the end of the day');
    expect(pace.html()).not.toMatch(/\$|200|220/);
    expect(pace.get('svg').html()).toBe(drawing);
    expect(document.body.textContent).toContain('Left at the end of the day••••');
    expect(document.body.textContent).not.toContain('$');
  });

  test('draws the same line for a different amount', async () => {
    const first = await mountWidget();
    const drawing = first.pace.get('svg').html();
    first.wrapper.unmount();
    const second = await mountWidget({ lines: [{ ...groceries, assigned: 9_030, available: 9_000 }] });
    expect(second.pace.text()).not.toContain('$20.00');
    expect(second.pace.get('svg').html()).toBe(drawing);
  });

  test('warns next to the pace when an annual goal is over budget', async () => {
    const { pace } = await mountWidget({ lines: [groceries, annual] });
    expect(pace.text()).toContain('$20.00 a day');
    expect(pace.text()).toContain('1 annual goal is over budget and not part of this pace.');
  });

  test('shows the last day as today, without an end date', async () => {
    vi.setSystemTime(new Date(2030, 5, 30, 12));
    const { wrapper, pace } = await mountWidget();
    expect(wrapper.text()).toContain('Last day of the period');
    expect(pace.text()).toContain('$220.00 for today');
    expect(pace.text()).not.toContain('30 Jun');
    expect(pace.get('[role="slider"]').attributes('aria-valuemax')).toBe('1');
  });

  test('gives no daily amount or chart once the budget is overspent', async () => {
    const { pace } = await mountWidget({ lines: [{ ...groceries, activity: -400, available: -70 }] });
    expect(pace.text()).toContain('Nothing left for everyday spending through 30 Jun.');
    expect(pace.find('[role="slider"]').exists()).toBe(false);
  });

  test('asks to retry instead of pacing when the bills fail to load', async () => {
    const { wrapper, pace } = await mountWidget({ scheduled: () => Promise.reject(new Error('offline')) });
    expect(wrapper.text()).toContain("Couldn't load upcoming bills");
    expect(pace.text()).toContain('The daily pace appears once all upcoming bills load.');
    expect(pace.find('[role="slider"]').exists()).toBe(false);
  });

  test('shows no pace while the bills load or with annual goals only', async () => {
    const loading = await mountWidget({ scheduled: () => new Promise(() => {}) });
    expect(loading.pace.exists()).toBe(false);
    loading.wrapper.unmount();

    const annualOnly = await mountWidget({ lines: [{ ...annual, carriedIn: 400, available: 500 }] });
    expect(annualOnly.wrapper.text()).toContain('$500.00');
    expect(annualOnly.pace.exists()).toBe(false);
  });

  test('shows the empty state without a budget', async () => {
    vi.mocked(loadBudgetPlans).mockResolvedValue([]);
    const wrapper = await renderWidget();
    await vi.waitFor(() => expect(wrapper.text()).toContain('No budget yet'));
    expect(wrapper.find('[data-testid="budget-widget-pace"]').exists()).toBe(false);
    expect(loadBudgetPlanScheduled).not.toHaveBeenCalled();
  });
});
