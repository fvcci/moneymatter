export const DEFAULT_WIDGET_MIN_SIZE = { w: 3, h: 4 };

export interface DashboardWidgetTypeLimits {
  /** Grid cells, not pixels. */
  defaultW: number;
  defaultH: number;
  /** Lower below `DEFAULT_WIDGET_MIN_SIZE` only once the widget has a layout for that size. */
  minW: number;
  minH: number;
  /** Can be added more than once, each copy with its own config. */
  multiInstance: boolean;
}

const standard: DashboardWidgetTypeLimits = {
  defaultW: 4,
  defaultH: 6,
  minW: DEFAULT_WIDGET_MIN_SIZE.w,
  minH: DEFAULT_WIDGET_MIN_SIZE.h,
  multiInstance: false,
};

/** Every widget type the dashboard can show, keyed by `widgetId`. */
export const DASHBOARD_WIDGET_TYPES = {
  'balance-trend': { ...standard, defaultW: 8 },
  'spending-pace': standard,
  'spending-categories': { ...standard, minW: 2 },
  'tag-analysis': { ...standard, minW: 2, multiInstance: true },
  'latest-records': standard,
  'category-spending-tracker': standard,
  'cash-flow': standard,
  taxes: standard,
  'net-worth': standard,
  'cash-accounts': standard,
  'assets-liabilities': standard,
  'credit-utilization': standard,
  'planned-overview': standard,
  'subscriptions-overview': standard,
  budget: standard,
  trackers: standard,
  goals: standard,
  'fire-progress': standard,
} satisfies Record<string, DashboardWidgetTypeLimits>;

export type DashboardWidgetType = keyof typeof DASHBOARD_WIDGET_TYPES;

export const isDashboardWidgetType = (widgetId: string): widgetId is DashboardWidgetType =>
  Object.hasOwn(DASHBOARD_WIDGET_TYPES, widgetId);
