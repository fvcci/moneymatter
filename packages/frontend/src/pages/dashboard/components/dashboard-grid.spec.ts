import type { PlacedDashboardWidget, UserSettingsSchema } from '@/api/user-settings';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, nextTick, provide, ref } from 'vue';

import { DASHBOARD_LAYOUT_KEY, useDashboardLayout } from '../composables/use-dashboard-layout';
import DashboardGrid from './dashboard-grid.vue';

const settings = ref<UserSettingsSchema | null>(null);
const patchAsync = vi.fn();
const containerWidth = ref(0);
const hasFinePointer = ref(true);

vi.mock('@/composable/data-queries/user-settings', () => ({
  useUserSettings: () => ({ data: settings, patchAsync }),
}));
vi.mock('@/lib/posthog', () => ({ trackAnalyticsEvent: vi.fn() }));
vi.mock('@vueuse/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@vueuse/core')>()),
  useElementSize: () => ({ width: containerWidth, height: ref(0), stop: () => {} }),
  useMediaQuery: (query: string) => (query === '(pointer: fine)' ? hasFinePointer : ref(false)),
}));

const PHONE_WIDTH_PX = 342;
// What an 844px wide sideways phone leaves beside the 300px sidebar.
const LANDSCAPE_PHONE_WIDTH_PX = 496;
// What a 683px wide window, half of a 1366px screen, leaves without the sidebar.
const NARROW_DESKTOP_WIDTH_PX = 651;
const DESKTOP_WIDTH_PX = 1100;

const WIDGETS: PlacedDashboardWidget[] = [
  { widgetId: 'balance-trend', id: 'balance-trend', x: 0, y: 0, w: 8, h: 6 },
  { widgetId: 'latest-records', id: 'latest-records', x: 8, y: 0, w: 4, h: 12 },
  { widgetId: 'budget', id: 'budget', x: 0, y: 6, w: 4, h: 6, config: { planId: 'plan' } },
  { widgetId: 'taxes', id: 'taxes', x: 4, y: 6, w: 4, h: 6 },
];
const SAVED_ORDER = ['balance-trend', 'latest-records', 'budget', 'taxes'];

const DashboardWidgetSlotStub = defineComponent({
  name: 'DashboardWidgetSlot',
  props: { widgetConfig: { type: Object, required: true }, stacked: Boolean },
  emits: ['remove', 'resize-start'],
  template: '<div data-testid="slot" :data-id="widgetConfig.id" :data-stacked="String(stacked)" />',
});

const mountGrid = async ({
  width,
  touch,
  widgets = WIDGETS,
}: {
  width: number;
  touch: boolean;
  widgets?: PlacedDashboardWidget[];
}) => {
  settings.value = { dashboard: { widgets: structuredClone(widgets) } };
  containerWidth.value = width;
  hasFinePointer.value = !touch;

  let dashboard!: ReturnType<typeof useDashboardLayout>;
  const Host = defineComponent({
    setup() {
      dashboard = useDashboardLayout();
      provide(DASHBOARD_LAYOUT_KEY, dashboard);
      return () => h(DashboardGrid, { currentPeriod: { from: new Date(2026, 0, 1), to: new Date(2026, 0, 31) } });
    },
  });
  const wrapper = mount(Host, {
    global: {
      mocks: { $t: (key: string) => key },
      stubs: {
        DashboardWidgetSlot: DashboardWidgetSlotStub,
        GridLayout: { template: '<div><slot /></div>' },
        GridItem: { template: '<div><slot /></div>' },
      },
    },
  });
  await nextTick();

  const slots = () => wrapper.findAll('[data-testid="slot"]');
  return {
    wrapper,
    dashboard,
    order: () => slots().map((slot) => slot.attributes('data-id')),
    stacked: () => slots().every((slot) => slot.attributes('data-stacked') === 'true'),
  };
};

describe('DashboardGrid widget order', () => {
  beforeEach(() => {
    localStorage.clear();
    patchAsync.mockReset();
    patchAsync.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    { name: 'an upright phone', width: PHONE_WIDTH_PX, viewport: 390 },
    { name: 'a sideways phone', width: LANDSCAPE_PHONE_WIDTH_PX, viewport: 844 },
  ])('keeps the saved order on $name without changing the layout', async ({ width, viewport }) => {
    vi.stubGlobal('innerWidth', viewport);
    const { order, stacked, dashboard } = await mountGrid({ width, touch: true });

    expect(stacked()).toBe(true);
    expect(order()).toEqual(SAVED_ORDER);
    expect(dashboard.layout.value).toMatchObject(WIDGETS);
    expect(patchAsync).not.toHaveBeenCalled();
  });

  it.each([
    { width: PHONE_WIDTH_PX, touch: true },
    { width: NARROW_DESKTOP_WIDTH_PX, touch: false },
    { width: DESKTOP_WIDTH_PX, touch: false },
  ])('shows Budget first when saved at the top left at width $width', async ({ width, touch }) => {
    const widgets = [
      { widgetId: 'balance-trend', id: 'balance-trend', x: 4, y: 0, w: 8, h: 6 },
      { widgetId: 'budget', id: 'budget', x: 0, y: 0, w: 4, h: 6 },
    ];
    const { order } = await mountGrid({ width, touch, widgets });
    expect(order()).toEqual(['budget', 'balance-trend']);
    expect(patchAsync).not.toHaveBeenCalled();
  });

  it('does not add the budget on a phone when it is not on the dashboard', async () => {
    const { order } = await mountGrid({
      width: PHONE_WIDTH_PX,
      touch: true,
      widgets: WIDGETS.filter(({ widgetId }) => widgetId !== 'budget'),
    });

    expect(order()).toEqual(['balance-trend', 'latest-records', 'taxes']);
  });

  it.each([
    { name: 'a wide window with a mouse', width: DESKTOP_WIDTH_PX, viewport: 1440, touch: false, isStacked: false },
    {
      name: 'a narrow window with a mouse',
      width: NARROW_DESKTOP_WIDTH_PX,
      viewport: 683,
      touch: false,
      isStacked: true,
    },
    { name: 'a touch tablet wide enough for the grid', width: 724, viewport: 1024, touch: true, isStacked: false },
  ])('keeps the saved order on $name', async ({ width, viewport, touch, isStacked }) => {
    vi.stubGlobal('innerWidth', viewport);
    const { order, stacked } = await mountGrid({ width, touch });

    expect(stacked()).toBe(isStacked);
    expect(order()).toEqual(SAVED_ORDER);
  });

  it('keeps the order when a touch device rotates between the stack and the grid', async () => {
    const { order } = await mountGrid({ width: PHONE_WIDTH_PX, touch: true });

    containerWidth.value = DESKTOP_WIDTH_PX;
    await nextTick();
    expect(order()).toEqual(SAVED_ORDER);

    containerWidth.value = PHONE_WIDTH_PX;
    await nextTick();
    expect(order()).toEqual(SAVED_ORDER);
    expect(patchAsync).not.toHaveBeenCalled();
  });

  it('saves the original positions when a widget is removed on a phone', async () => {
    const { wrapper } = await mountGrid({ width: PHONE_WIDTH_PX, touch: true });

    wrapper
      .findAllComponents({ name: 'DashboardWidgetSlot' })
      .find((slot) => slot.props('widgetConfig').id === 'taxes')!
      .vm.$emit('remove', 'taxes');
    await flushPromises();

    expect(patchAsync).toHaveBeenCalledTimes(1);
    expect(patchAsync.mock.calls[0]![0].dashboard.widgets).toEqual(WIDGETS.filter(({ id }) => id !== 'taxes'));
  });
});
