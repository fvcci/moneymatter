import {
  loadBudgetPlanPeriodView,
  loadBudgetPlanPeriods,
  loadBudgetPlanScheduled,
  loadBudgetPlans,
} from '@/api/budget-plans';
import { createSlavicPluralRule, i18n } from '@/i18n';
import budgetPlansEn from '@/i18n/locales/chunks/en/pages/budget-plans.json';
import dashboardEn from '@/i18n/locales/chunks/en/pages/dashboard.json';
import dashboardUk from '@/i18n/locales/chunks/uk/pages/dashboard.json';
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
import { defineComponent, nextTick, reactive, ref } from 'vue';
import { createI18n } from 'vue-i18n';

import { everydayPace, periodDaysLeft, summarizeBudget } from './budget-widget-summary';
import type { DashboardWidgetSize } from './dashboard-widget-context';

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
    { name: 'only annual goals', lines: [annualLine()], goals: ['annual'] },
    {
      name: 'a yearly goal whose line resets',
      lines: [line({ lineId: 'a', assigned: 10 }), line({ lineId: 'b', goal: yearlyGoal() })],
    },
    { name: 'no lines', lines: [] },
  ])('keeps one group with $name', ({ lines, goals = [] }) => {
    const { isSplit, everyday, annual, totalRemaining } = summarize({ lines });

    expect(isSplit).toBe(false);
    expect(annual.map((goal) => goal.line.lineId)).toEqual(goals);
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

    test('gives a goal the same figures with or without an everyday line', () => {
      const bills = [bill({ lineId: 'annual', amount: -20 })];
      const alone = summarize({ lines: [annualLine()], bills });
      const mixed = summarize({ lines: [line({ lineId: 'a', assigned: 10 }), annualLine()], bills });

      expect(alone.annual).toEqual(mixed.annual);
      expect(alone.annual[0]).toMatchObject({ remaining: -170, annualRemaining: { amount: 430, until: '2030-12-31' } });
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
    // One group holds the goals, so both counts cover the same lines.
    expect(summarize({ lines: [annualLine()] })).toMatchObject({
      annualOverCount: 1,
      everyday: { overCount: 1, remaining: -150 },
      totalRemaining: -150,
    });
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

const TooltipStub = defineComponent({
  setup:
    (_, { slots }) =>
    () =>
      slots.default?.(),
});

describe('components/widgets/budget-widget', () => {
  enableAutoUnmount(afterEach);

  const period = { id: 'june', startDate: '2030-06-01', endDate: '2030-07-01', isCurrent: true };
  const groceries = line({ lineId: 'a', name: 'Groceries', assigned: 330, activity: -30, groupId: null });
  const annual = { ...annualLine({ status: 'underfunded' }), groupId: null };

  const renderWidget = async ({
    config,
    locale = 'en',
    size = null,
  }: { config?: Record<string, unknown>; locale?: 'en' | 'uk'; size?: DashboardWidgetSize | null } = {}) => {
    const { default: BudgetWidget } = await import('./budget-widget.vue');
    // Dates follow the app's own i18n instance.
    i18n.global.locale.value = locale;
    return mount(BudgetWidget, {
      attachTo: document.body,
      global: {
        provide: {
          'dashboard-widget-size': ref(size),
          ...(config && { 'dashboard-widget-config': ref({ id: 'budget', widgetId: 'budget', config }) }),
        },
        plugins: [
          createTestingPinia({ createSpy: vi.fn }),
          [VueQueryPlugin, { queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }) }],
          createI18n({
            legacy: false,
            locale,
            pluralRules: { uk: createSlavicPluralRule({ locale: 'uk' }) },
            missingWarn: false,
            fallbackWarn: false,
            messages: { en: { ...budgetPlansEn, ...dashboardEn }, uk: dashboardUk },
          }),
        ],
        stubs: { RouterLink: RouterLinkStub, DesktopOnlyTooltip: TooltipStub },
      },
    });
  };

  const mountWidget = async ({
    lines = [groceries],
    scheduled = async () => ({ items: [], outflowsByLine: [{ lineId: 'a', amount: -80 }] }) as never,
    config,
    locale,
    size,
  }: {
    lines?: BudgetPlanPeriodViewLine[];
    scheduled?: () => Promise<BudgetPlanScheduled>;
    config?: Record<string, unknown>;
    locale?: 'en' | 'uk';
    size?: DashboardWidgetSize | null;
  } = {}) => {
    vi.mocked(loadBudgetPlanPeriodView).mockResolvedValue({ period, lines, groups: [] } as never);
    vi.mocked(loadBudgetPlanScheduled).mockImplementation(scheduled);
    const wrapper = await renderWidget({ config, locale, size });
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
    i18n.global.locale.value = 'en';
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

  const GRID_SIZE = { w: 4, h: 7 };
  const goalLine = ({
    name,
    available,
    ...goal
  }: { name: string; available: number } & Partial<BudgetPlanPeriodViewLineGoal>) => ({
    ...line({ lineId: name, name, carriedIn: available, carryPolicy: 'signed', goal: yearlyGoal(goal) }),
    groupId: null,
  });
  const annualText = ({ wrapper }: Pick<Awaited<ReturnType<typeof mountWidget>>, 'wrapper'>) =>
    wrapper.get('[data-testid="budget-widget-annual"]').text();

  test('shows every figure of the summary without opening the details', async () => {
    const { wrapper } = await mountWidget({
      lines: [groceries, { ...line({ lineId: 'b', name: 'Fun', activity: -5 }), groupId: null }, annual],
      scheduled: async () =>
        ({
          items: [],
          outflowsByLine: [
            { lineId: 'a', amount: -80 },
            { lineId: null, amount: -15 },
          ],
        }) as never,
    });
    const text = wrapper.get('[data-testid="budget-widget-summary"]').text();

    for (const part of [
      'Everyday',
      '1 line over',
      '$215.00',
      'left after bills',
      '11 days left',
      'Spent$35.00 of $330.00',
      'Upcoming bills$80.00',
      'Left overall$65.00',
      'Excludes $15.00 of unbudgeted bills',
    ]) {
      expect(text).toContain(part);
    }
    expect(text).not.toContain('Groceries');
    // The shortfall stays in view first when a small widget has to scroll.
    expect(text.indexOf('$150.00 over')).toBeLessThan(text.indexOf('Spent'));
  });

  test('names the annual goal that is over what it holds and what the year still leaves', async () => {
    const { wrapper } = await mountWidget({ lines: [groceries, { ...annual, name: 'Travel' }] });

    expect(annualText({ wrapper })).toContain('Travel$150.00 over');
    expect(annualText({ wrapper })).toContain("Over what's set aside. Through 31 Dec, $450.00 left once fully funded.");

    areAmountsHidden.value = true;
    await nextTick();
    expect(annualText({ wrapper })).toContain('Travel•••• over');
    expect(wrapper.get('[data-testid="budget-widget-annual"]').html()).not.toMatch(/\$|150|450/);
  });

  test('says when a goal is over for the whole year and gives no annual figure it cannot know', async () => {
    const { wrapper } = await mountWidget({
      lines: [
        groceries,
        goalLine({ name: 'Gifts', available: -150, progress: 1200 }),
        goalLine({ name: 'Car', available: -40, startPeriodStart: '2030-06-01' }),
      ],
    });
    const text = annualText({ wrapper });

    expect(text).toContain(
      "Gifts$150.00 overOver what's set aside. Through 31 Dec, still $150.00 over once fully funded.",
    );
    expect(text).toMatch(/Car\$40\.00 overOver what's set aside\. Due 31 Dec, annual amount left unknown\.$/);
  });

  test('names each goal over its funding in a plan of annual goals only, without repeating the total', async () => {
    const { wrapper } = await mountWidget({
      lines: [
        goalLine({ name: 'Healthy', available: 500 }),
        { ...annual, name: 'Travel' },
        goalLine({ name: 'Car', available: -40, startPeriodStart: '2030-06-01', dueDate: '2031-03-15' }),
      ],
      scheduled: async () => ({ items: [], outflowsByLine: [{ lineId: 'annual', amount: -20 }] }) as never,
      config: { sortBy: 'overspent' },
    });
    const text = annualText({ wrapper });

    expect(text).toContain('Travel$170.00 over');
    expect(text).toContain('Through 31 Dec, $430.00 left once fully funded.');
    expect(text).toContain("Car$40.00 overOver what's set aside. Due 15 Mar 2031, annual amount left unknown.");
    const summary = wrapper.get('[data-testid="budget-widget-summary"]').text();
    expect(summary).toContain('$290.00left after bills');
    for (const repeated of ['Left overall', 'Everyday', 'lines over']) expect(summary).not.toContain(repeated);

    await wrapper.get('[data-testid="budget-widget-details-btn"]').trigger('click');
    await flushPromises();
    const details = document.querySelector('[data-testid="budget-widget-details"]')!;
    expect(details.textContent).toContain('Annual target$1,200.00');
    expect(details.querySelectorAll('[data-testid="budget-widget-line"]')).toHaveLength(0);
    // Listed once each, in the saved sort order.
    expect(details.textContent!.match(/Travel|Car|Healthy/g)).toEqual(['Travel', 'Car', 'Healthy']);
    expect(details.querySelectorAll('span.text-muted-foreground.tabular-nums')).toHaveLength(3);
    expect(details.textContent).not.toContain('Everyday');
  });

  test('shows no annual section or second total in a plan without annual goals', async () => {
    const { wrapper } = await mountWidget({ lines: [{ ...groceries, activity: -400, available: -70 }] });
    const summary = wrapper.get('[data-testid="budget-widget-summary"]').text();

    expect(wrapper.find('[data-testid="budget-widget-annual"]').exists()).toBe(false);
    expect(summary).toContain('1 line over');
    expect(summary).toContain('$150.00over after bills');
    expect(summary).not.toContain('Left overall');
  });

  test('renders the summary in Ukrainian', async () => {
    const { wrapper } = await mountWidget({
      lines: [
        groceries,
        { ...line({ lineId: 'b', activity: -5 }), groupId: null },
        { ...line({ lineId: 'c', activity: -5 }), groupId: null },
        { ...annual, name: 'Подорожі' },
      ],
      locale: 'uk',
    });
    const summary = wrapper.get('[data-testid="budget-widget-summary"]').text();

    for (const part of ['Перевитрат: 2', 'залишок після оплат', 'Залишок разом', 'Подорожі']) {
      expect(summary).toContain(part);
    }
    expect(annualText({ wrapper })).toMatch(
      /Бракує .*150.*Понад відкладене\. За повного фінансування до 31 груд\. залишиться .*450/,
    );
  });

  test.each([
    {
      name: 'an unknown annual amount',
      goal: { available: -40, startPeriodStart: '2030-06-01' },
      caption: 'Понад відкладене. Термін 31 груд., залишок на рік невідомий.',
    },
    {
      name: 'an unknown annual amount due in another year',
      goal: { available: -40, startPeriodStart: '2031-02-01', dueDate: '2031-12-31' },
      caption: 'Понад відкладене. Термін 31 груд. 2031, залишок на рік невідомий.',
    },
    {
      name: 'no due date',
      goal: { available: -40, dueDate: null },
      caption: 'Понад відкладене. Залишок на рік невідомий.',
    },
    { name: 'an amount left', goal: { available: -150 }, caption: /до 31 груд\. залишиться .*450/ },
    {
      name: 'a full-year shortfall',
      goal: { available: -150, progress: 1200 },
      caption: /до 31 груд\. бракуватиме .*150/,
    },
  ])('ends a Ukrainian goal caption with one period ($name)', async ({ goal, caption }) => {
    const { wrapper } = await mountWidget({
      lines: [groceries, goalLine({ name: 'Подорожі', ...goal })],
      locale: 'uk',
    });
    const text = wrapper.get('[data-testid="budget-widget-goal"] p').text();

    if (typeof caption === 'string') expect(text).toBe(caption);
    else expect(text).toMatch(caption);
    expect(text).toMatch(/[^.]\.$/);
    expect(text).not.toContain('..');
  });

  test('says the annual amount is unknown when the goal has no due date', async () => {
    const { wrapper } = await mountWidget({
      lines: [groceries, goalLine({ name: 'Car', available: -40, dueDate: null })],
    });
    expect(annualText({ wrapper })).toBe(
      "Annual goalsCar$40.00 overOver what's set aside. Annual amount left unknown.",
    );
  });

  test.each([
    { available: [-300, -50], standard: null, narrow: '1 more over' },
    { available: [-300, 50], standard: null, narrow: '1 more' },
    { available: [-300, -50, -10, 5], standard: '1 more over', narrow: '2 more over' },
    { available: [-300], standard: null, narrow: null },
  ])('counts the goals each grid width leaves to the details ($available)', async ({ available, standard, narrow }) => {
    const { wrapper } = await mountWidget({
      lines: [groceries, ...available.map((amount, index) => goalLine({ name: `Goal ${index}`, available: amount }))],
      size: GRID_SIZE,
    });
    const label = ({ id }: { id: string }) => wrapper.find(`[data-testid="budget-widget-more-${id}"]`);

    expect(label({ id: 'standard' }).exists() ? label({ id: 'standard' }).text() : null).toBe(standard);
    expect(label({ id: 'narrow' }).exists() ? label({ id: 'narrow' }).text() : null).toBe(narrow);
  });

  test.each([390, 720, 1440])('takes its layout from the grid, not from a %ipx viewport', async (viewport) => {
    vi.stubGlobal('innerWidth', viewport);
    const lines = [
      groceries,
      ...[-300, -50, -10].map((available, index) => goalLine({ name: `Goal ${index}`, available })),
    ];
    const layoutOf = async ({ size }: { size: DashboardWidgetSize | null }) => {
      const { wrapper, pace } = await mountWidget({ lines, size });
      const summary = wrapper.get('[data-testid="budget-widget-summary"]');
      const layout = {
        chart: pace
          .get('[role="slider"]')
          .classes()
          .filter((name) => /^h-/.test(name)),
        gaps: summary.classes().filter((name) => /gap-y-/.test(name)),
        narrowHidden: wrapper
          .findAll('[data-testid="budget-widget-goal"]')
          .map((goal) => goal.classes().includes('@max-[260px]/budget:hidden')),
        labels: wrapper.findAll('[data-testid^="budget-widget-more-"]').map((item) => item.text()),
      };
      expect(summary.html()).not.toMatch(/\b(max-)?(sm|md|lg):/);
      wrapper.unmount();
      return layout;
    };

    expect(await layoutOf({ size: GRID_SIZE })).toEqual({
      chart: ['h-6'],
      gaps: ['gap-y-1', '@min-[14rem]/budget:gap-y-1.5'],
      narrowHidden: [false, true],
      labels: ['1 more over', '2 more over'],
    });
    expect(await layoutOf({ size: null })).toEqual({
      chart: ['h-12'],
      gaps: ['gap-y-3'],
      narrowHidden: [false, false],
      labels: ['1 more over'],
    });
  });

  test('lets a very large headline amount move below the ring, then break instead of being cut off', async () => {
    const { wrapper } = await mountWidget({
      lines: [{ ...groceries, assigned: 123_456_789_012.34, activity: 0, available: 123_456_789_012.34 }],
      size: GRID_SIZE,
    });
    const headline = wrapper.get('[data-testid="budget-widget-headline"]');

    expect(headline.get('p').text()).toBe('$123,456,788,932.34');
    expect(headline.element.parentElement!.classList).toContain('flex-wrap');
    expect(headline.classes()).toContain('max-w-full');
    // `min-w-0` or `wrap-anywhere` would let it shrink beside the ring instead of moving below.
    expect(headline.classes()).not.toContain('min-w-0');
    expect(headline.get('p').classes()).toContain('wrap-break-word');
    expect(headline.get('p').classes()).not.toContain('wrap-anywhere');
  });

  test('puts the largest shortfalls first and counts the goals it leaves to the details', async () => {
    const longName = 'Family travel and seasonal celebrations '.repeat(4).trim();
    const goals = [
      goalLine({ name: 'Healthy', available: 500 }),
      goalLine({ name: 'Small', available: -10 }),
      goalLine({ name: longName, available: -300 }),
      goalLine({ name: 'Medium', available: -50 }),
    ];
    const over = await mountWidget({ lines: [groceries, ...goals] });
    const text = annualText(over);
    expect(text.indexOf(longName)).toBeGreaterThan(-1);
    expect(text.indexOf(longName)).toBeLessThan(text.indexOf('Medium'));
    expect(text).not.toContain('Small');
    expect(text).toContain('Annual goals1 more over');

    await over.wrapper.get('[data-testid="budget-widget-details-btn"]').trigger('click');
    await flushPromises();
    const details = document.querySelector('[data-testid="budget-widget-details"]')?.textContent;
    for (const { name } of goals) expect(details).toContain(name);
    over.wrapper.unmount();

    const healthy = await mountWidget({
      lines: [groceries, ...['A', 'B', 'C'].map((name) => goalLine({ name, available: 5 }))],
    });
    expect(annualText(healthy)).toContain('A$5.00 available');
    expect(annualText(healthy)).toMatch(/^Annual goals1 more(?! over)/);
  });

  test('opens the sorted categories and annual breakdown in a dialog and returns focus on close', async () => {
    const lines = [
      groceries,
      { ...line({ lineId: 'b', name: 'Dining', assigned: 10, activity: -60 }), groupId: null },
      { ...line({ lineId: 'c', name: 'Fun', assigned: 10, activity: -20 }), groupId: null },
      { ...annual, name: 'Travel' },
    ];
    const { wrapper } = await mountWidget({ lines, config: { sortBy: 'overspent' } });
    const button = wrapper.get<HTMLButtonElement>('[data-testid="budget-widget-details-btn"]');
    expect(button.attributes()).toMatchObject({ 'aria-haspopup': 'dialog', 'aria-label': 'Budget details' });
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    button.element.focus();
    await button.trigger('click');
    await flushPromises();
    const dialog = document.querySelector('[role="dialog"]')!;
    const rows = [...dialog.querySelectorAll('[data-testid="budget-widget-line"]')];
    expect(rows.map((row) => row.querySelector('span')?.textContent)).toEqual(['Dining', 'Fun', 'Groceries']);
    for (const part of [
      'Travel',
      'Annual target$1,200.00',
      'Funded so far$600.00',
      'Assigned this period$100.00',
      'Left through 31 Dec 2030 once fully funded$450.00',
      'Excludes annual and savings goals.',
    ]) {
      expect(dialog.textContent).toContain(part);
    }

    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    await vi.waitFor(() => expect(document.activeElement).toBe(button.element));
  });

  test('keeps the same budget strings and placeholders in English and Ukrainian', () => {
    const tokensOf = ({ value, path = '' }: { value: unknown; path?: string }): [string, string[]][] =>
      typeof value === 'string'
        ? [[path, [...new Set(value.match(/\{\w+\}/g))].sort()]]
        : Object.entries(value as object).flatMap(([key, child]) => tokensOf({ value: child, path: `${path}.${key}` }));

    expect(Object.fromEntries(tokensOf({ value: dashboardUk.dashboard.widgets.budget }))).toEqual(
      Object.fromEntries(tokensOf({ value: dashboardEn.dashboard.widgets.budget })),
    );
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
