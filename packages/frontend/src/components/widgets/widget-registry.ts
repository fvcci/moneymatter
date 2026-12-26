import { ensureChunkLoaded } from '@/i18n';
import {
  DASHBOARD_WIDGET_TYPES,
  type DashboardWidgetType,
  type DashboardWidgetTypeLimits,
} from '@bt/shared/dashboard/widget-types';
import type { Component } from 'vue';

import AssetsLiabilitiesSkeleton from './skeletons/assets-liabilities-skeleton.vue';
import BalanceTrendSkeleton from './skeletons/balance-trend-skeleton.vue';
import BudgetSkeleton from './skeletons/budget-skeleton.vue';
import CashAccountsSkeleton from './skeletons/cash-accounts-skeleton.vue';
import CashFlowSkeleton from './skeletons/cash-flow-skeleton.vue';
import CategorySpendingTrackerSkeleton from './skeletons/category-spending-tracker-skeleton.vue';
import CreditUtilizationSkeleton from './skeletons/credit-utilization-skeleton.vue';
import FireProgressSkeleton from './skeletons/fire-progress-skeleton.vue';
import GoalsSkeleton from './skeletons/goals-skeleton.vue';
import LatestRecordsSkeleton from './skeletons/latest-records-skeleton.vue';
import NetWorthSkeleton from './skeletons/net-worth-skeleton.vue';
import PlannedOverviewSkeleton from './skeletons/planned-overview-skeleton.vue';
import SpendingCategoriesSkeleton from './skeletons/spending-categories-skeleton.vue';
import SpendingPaceSkeleton from './skeletons/spending-pace-skeleton.vue';
import SubscriptionsOverviewSkeleton from './skeletons/subscriptions-overview-skeleton.vue';
import TagAnalysisSkeleton from './skeletons/tag-analysis-skeleton.vue';
import TaxesSkeleton from './skeletons/taxes-skeleton.vue';
import TrackersSkeleton from './skeletons/trackers-skeleton.vue';

interface WidgetConfigOption {
  key: string;
  label: string;
  defaultValue?: string;
  choices: { value: string; label: string }[];
}

interface WidgetDefinition extends DashboardWidgetTypeLimits {
  id: string;
  name: string;
  description: string;
  component: () => Promise<{ default: Component }>;
  /** Shown while the widget chunk loads; the widget renders the same one while its data loads. */
  skeleton: Component;
  needsPeriod: boolean;
  configOptions?: WidgetConfigOption[];
}

export const FIRE_WIDGET_ID = 'fire-progress';

// `satisfies` fails the typecheck when a type is missing here or in the shared list.
const registry = {
  'balance-trend': {
    id: 'balance-trend',
    skeleton: BalanceTrendSkeleton,
    name: 'dashboard.widgets.registry.balanceTrend.name',
    description: 'dashboard.widgets.registry.balanceTrend.description',
    ...DASHBOARD_WIDGET_TYPES['balance-trend'],
    component: () => import('@/components/widgets/balance-trend.vue'),
    needsPeriod: true,
  },
  'spending-pace': {
    id: 'spending-pace',
    skeleton: SpendingPaceSkeleton,
    name: 'dashboard.widgets.registry.spendingPace.name',
    description: 'dashboard.widgets.registry.spendingPace.description',
    ...DASHBOARD_WIDGET_TYPES['spending-pace'],
    component: () => import('@/components/widgets/spending-pace-widget/index.vue'),
    needsPeriod: false,
  },
  'spending-categories': {
    id: 'spending-categories',
    skeleton: SpendingCategoriesSkeleton,
    name: 'dashboard.widgets.registry.spendingCategories.name',
    description: 'dashboard.widgets.registry.spendingCategories.description',
    ...DASHBOARD_WIDGET_TYPES['spending-categories'],
    component: () => import('@/components/widgets/expenses-structure/index.vue'),
    needsPeriod: true,
  },
  'tag-analysis': {
    id: 'tag-analysis',
    skeleton: TagAnalysisSkeleton,
    name: 'dashboard.widgets.registry.tagAnalysis.name',
    description: 'dashboard.widgets.registry.tagAnalysis.description',
    ...DASHBOARD_WIDGET_TYPES['tag-analysis'],
    component: () => import('@/components/widgets/tag-analysis/index.vue'),
    needsPeriod: true,
  },
  'latest-records': {
    id: 'latest-records',
    skeleton: LatestRecordsSkeleton,
    name: 'dashboard.widgets.registry.latestRecords.name',
    description: 'dashboard.widgets.registry.latestRecords.description',
    ...DASHBOARD_WIDGET_TYPES['latest-records'],
    component: () => import('@/components/widgets/latest-records.vue'),
    needsPeriod: false,
  },
  'category-spending-tracker': {
    id: 'category-spending-tracker',
    skeleton: CategorySpendingTrackerSkeleton,
    name: 'dashboard.widgets.registry.categoryTracker.name',
    description: 'dashboard.widgets.registry.categoryTracker.description',
    ...DASHBOARD_WIDGET_TYPES['category-spending-tracker'],
    component: () => import('@/components/widgets/category-spending-tracker/index.vue'),
    needsPeriod: true,
  },
  'cash-flow': {
    id: 'cash-flow',
    skeleton: CashFlowSkeleton,
    name: 'dashboard.widgets.registry.cashFlow.name',
    description: 'dashboard.widgets.registry.cashFlow.description',
    ...DASHBOARD_WIDGET_TYPES['cash-flow'],
    component: () => import('@/components/widgets/cash-flow-widget/index.vue'),
    needsPeriod: true,
  },
  taxes: {
    id: 'taxes',
    skeleton: TaxesSkeleton,
    name: 'dashboard.widgets.registry.taxes.name',
    description: 'dashboard.widgets.registry.taxes.description',
    ...DASHBOARD_WIDGET_TYPES.taxes,
    component: () => import('@/components/widgets/taxes-widget/index.vue'),
    needsPeriod: false,
  },
  'net-worth': {
    id: 'net-worth',
    skeleton: NetWorthSkeleton,
    name: 'dashboard.widgets.registry.netWorth.name',
    description: 'dashboard.widgets.registry.netWorth.description',
    ...DASHBOARD_WIDGET_TYPES['net-worth'],
    component: () => import('@/components/widgets/net-worth-widget/index.vue'),
    needsPeriod: true,
  },
  'cash-accounts': {
    id: 'cash-accounts',
    skeleton: CashAccountsSkeleton,
    name: 'dashboard.widgets.registry.cashAccounts.name',
    description: 'dashboard.widgets.registry.cashAccounts.description',
    ...DASHBOARD_WIDGET_TYPES['cash-accounts'],
    component: () => import('@/components/widgets/cash-accounts-widget/index.vue'),
    needsPeriod: false,
  },
  'assets-liabilities': {
    id: 'assets-liabilities',
    skeleton: AssetsLiabilitiesSkeleton,
    name: 'dashboard.widgets.registry.assetsLiabilities.name',
    description: 'dashboard.widgets.registry.assetsLiabilities.description',
    ...DASHBOARD_WIDGET_TYPES['assets-liabilities'],
    component: () => import('@/components/widgets/assets-liabilities-widget/index.vue'),
    needsPeriod: false,
  },
  'credit-utilization': {
    id: 'credit-utilization',
    skeleton: CreditUtilizationSkeleton,
    name: 'dashboard.widgets.registry.creditUtilization.name',
    description: 'dashboard.widgets.registry.creditUtilization.description',
    ...DASHBOARD_WIDGET_TYPES['credit-utilization'],
    component: () => import('@/components/widgets/credit-utilization-widget.vue'),
    needsPeriod: false,
  },
  'planned-overview': {
    id: 'planned-overview',
    skeleton: PlannedOverviewSkeleton,
    name: 'dashboard.widgets.registry.plannedOverview.name',
    description: 'dashboard.widgets.registry.plannedOverview.description',
    ...DASHBOARD_WIDGET_TYPES['planned-overview'],
    component: () => import('@/components/widgets/planned-overview.vue'),
    needsPeriod: false,
  },
  'subscriptions-overview': {
    id: 'subscriptions-overview',
    skeleton: SubscriptionsOverviewSkeleton,
    name: 'dashboard.widgets.registry.subscriptions.name',
    description: 'dashboard.widgets.registry.subscriptions.description',
    ...DASHBOARD_WIDGET_TYPES['subscriptions-overview'],
    component: () => import('@/components/widgets/subscriptions-overview.vue'),
    needsPeriod: false,
  },
  budget: {
    id: 'budget',
    skeleton: BudgetSkeleton,
    name: 'dashboard.widgets.registry.budget.name',
    description: 'dashboard.widgets.registry.budget.description',
    ...DASHBOARD_WIDGET_TYPES.budget,
    // The line rows reuse budget page components, whose copy lives outside the dashboard chunk.
    component: () =>
      Promise.all([import('@/components/widgets/budget-widget.vue'), ensureChunkLoaded('pages/budget-plans')]).then(
        ([component]) => component,
      ),
    needsPeriod: false,
  },
  trackers: {
    id: 'trackers',
    skeleton: TrackersSkeleton,
    name: 'dashboard.widgets.registry.trackers.name',
    description: 'dashboard.widgets.registry.trackers.description',
    ...DASHBOARD_WIDGET_TYPES.trackers,
    component: () => import('@/components/widgets/trackers-widget/index.vue'),
    needsPeriod: false,
  },
  goals: {
    id: 'goals',
    skeleton: GoalsSkeleton,
    name: 'dashboard.widgets.registry.goals.name',
    description: 'dashboard.widgets.registry.goals.description',
    ...DASHBOARD_WIDGET_TYPES.goals,
    // Status and timing copy comes from the goals page chunk.
    component: () =>
      Promise.all([import('@/components/widgets/goals-widget/index.vue'), ensureChunkLoaded('pages/goals')]).then(
        ([component]) => component,
      ),
    needsPeriod: false,
  },
  [FIRE_WIDGET_ID]: {
    id: FIRE_WIDGET_ID,
    skeleton: FireProgressSkeleton,
    name: 'dashboard.widgets.registry.fireProgress.name',
    description: 'dashboard.widgets.registry.fireProgress.description',
    ...DASHBOARD_WIDGET_TYPES[FIRE_WIDGET_ID],
    component: () => import('@/components/widgets/fire-progress-widget/index.vue'),
    needsPeriod: false,
    configOptions: [
      {
        key: 'style',
        label: 'widgets.fireProgress.config.style.label',
        defaultValue: 'ring',
        choices: [
          { value: 'ring', label: 'widgets.fireProgress.config.style.ring' },
          { value: 'numbers', label: 'widgets.fireProgress.config.style.numbers' },
        ],
      },
    ],
  },
} satisfies Record<DashboardWidgetType, WidgetDefinition>;

export const WIDGET_REGISTRY: Record<string, WidgetDefinition> = registry;

export { DEFAULT_WIDGET_MIN_SIZE } from '@bt/shared/dashboard/widget-types';
export { DEFAULT_DASHBOARD_LAYOUT } from '@bt/shared/types';
