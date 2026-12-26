import { DASHBOARD_WIDGET_TYPES } from '@bt/shared/dashboard/widget-types';
import { DEFAULT_DASHBOARD_LAYOUT } from '@bt/shared/types';
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type UserSettings from '@models/user-settings.model';
import { getOrCreateUserSettings } from '@services/user-settings/get-or-create-user-settings';
import { getUserSettings } from '@services/user-settings/get-user-settings';
import { captureTools, makeExtra, parseToolResult } from '@tests/helpers/mcp-tools';

import { getPreferencesTool } from './get-preferences';
import { updatePreferencesTool } from './update-preferences';

jest.mock('@services/user-settings/get-user-settings', () => ({ getUserSettings: jest.fn() }));
jest.mock('@services/user-settings/get-or-create-user-settings', () => ({ getOrCreateUserSettings: jest.fn() }));
jest.mock('@services/common/with-transaction', () => ({ withTransaction: (fn: unknown) => fn }));
jest.mock('@services/currencies/base-currency-lock', () => ({ isBaseCurrencyChangeLocked: async () => false }));

const read = captureTools({ register: getPreferencesTool })[0]!;
const update = captureTools({ register: updatePreferencesTool })[0]!;
const reader = makeExtra({ scopes: ['finance:read'], readOnly: true });
const writer = makeExtra({ scopes: ['finance:read', 'finance:write'] });
const budget = { widgetId: 'budget', instanceId: 'budget', config: { sortBy: 'overspent' } };

function mockRow(settings: object) {
  const row = { settings, changed: jest.fn(), save: jest.fn() };
  jest.mocked(getOrCreateUserSettings).mockResolvedValue([row as unknown as UserSettings, false]);
  return row;
}

beforeEach(() => {
  jest.resetAllMocks();
});

describe('get_preferences', () => {
  it('exposes saved exclusions for category lookup without enabling writes or echoing invalid IDs', async () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const widget = { widgetId: 'spending-pace', config: { excludedCategoryIds: [id, 'private', null] } };
    jest.mocked(getUserSettings).mockResolvedValue({ dashboard: { widgets: [widget] } } as never);
    const result = parseToolResult({ result: await read.handler(reader) });
    expect(result).toMatchObject({ dashboard: { widgets: [{ config: { excludedCategoryIds: [id] } }] } });
    expect(result).not.toHaveProperty('dashboard.widgets.0.configurable.excludedCategoryIds');
  });

  it('returns the caller’s preferences and only valid display fields for each widget', async () => {
    jest.mocked(getUserSettings).mockResolvedValue({
      locale: 'en',
      ai: { customInstructions: 'private' },
      dashboard: {
        widgets: [
          { widgetId: 'budget', config: { sortBy: 'overspent', token: 'private', includePlanned: true } },
          { widgetId: 'cash-flow', config: { showSavingsRateLine: true, includeRecurring: { secret: 'private' } } },
          { widgetId: 'constructor', config: { token: 'private' } },
          { widgetId: 'latest-records', config: { includeScheduled: 'false' } },
          { widgetId: 'latest-records', id: 'untrusted id!', config: {} },
        ],
      },
      bankSyncHoursUtc: [8, 8],
    });
    const result = await read.handler(reader);
    expect(getUserSettings).toHaveBeenCalledWith({ userId: 42 });
    expect(parseToolResult({ result })).toEqual({
      forceIncludeScheduled: false,
      includeCreditLimitInStats: false,
      importPendingBankTransactions: false,
      matchTransfersWithManualAccounts: false,
      bankSyncHoursUtc: [8, 8],
      dashboard: {
        density: 'standard',
        freePlacement: false,
        layoutRules: expect.any(String),
        widgetTypes: expect.any(Array),
        widgets: [
          {
            ...budget,
            placement: { x: 0, y: 0, w: 4, h: 6 },
            configurable: {
              moveToTop: expect.objectContaining({ const: true }),
              sortBy: expect.objectContaining({ enum: ['custom', 'spend-desc', 'spend-asc', 'overspent'] }),
            },
          },
          {
            widgetId: 'cash-flow',
            instanceId: 'cash-flow',
            configurable: expect.any(Object),
            config: { showSavingsRateLine: true },
            placement: { x: 4, y: 0, w: 4, h: 6 },
          },
          {
            widgetId: 'latest-records',
            instanceId: 'latest-records',
            configurable: expect.any(Object),
            config: { includeRecurring: false },
            placement: { x: 8, y: 0, w: 4, h: 6 },
          },
        ],
      },
    });
  });

  it('uses the web dashboard and bank sync defaults when preferences have never been saved', async () => {
    jest.mocked(getUserSettings).mockResolvedValue({ locale: 'en' });
    const result = await read.handler(reader);
    expect(parseToolResult({ result })).toMatchObject({
      bankSyncHoursUtc: [6, 18],
      dashboard: { widgets: DEFAULT_DASHBOARD_LAYOUT.map(({ id }) => ({ instanceId: id })) },
    });
  });
});

describe('get_preferences widget types', () => {
  it('lists all 18 types and shows each placed one, without echoing config that has no editable field', async () => {
    const types = Object.keys(DASHBOARD_WIDGET_TYPES);
    const widgets = types.map((widgetId) => ({ widgetId, config: { hiddenAccountIds: ['private'] } }));
    jest.mocked(getUserSettings).mockResolvedValue({ dashboard: { widgets } } as never);
    const result = parseToolResult({ result: await read.handler(reader) });
    expect(types).toHaveLength(18);
    expect(result).toMatchObject({
      dashboard: {
        widgetTypes: types.map((widgetId) => ({ widgetId, canAdd: widgetId === 'tag-analysis' })),
        widgets: types.map((widgetId) => ({ widgetId, config: {}, configurable: { moveToTop: expect.any(Object) } })),
      },
    });
    expect(JSON.stringify(result)).not.toContain('private');
  });

  it('reports default and minimum sizes, and what can be added to the default dashboard', async () => {
    jest.mocked(getUserSettings).mockResolvedValue({ locale: 'en' });
    const result = parseToolResult({ result: await read.handler(reader) }) as {
      dashboard: { widgetTypes: { widgetId: string }[] };
    };
    const type = (id: string) => result.dashboard.widgetTypes.find(({ widgetId }) => widgetId === id);
    expect(type('balance-trend')).toEqual({
      widgetId: 'balance-trend',
      defaultSize: { w: 8, h: 6 },
      minSize: { w: 3, h: 4 },
      multiInstance: false,
      canAdd: false,
    });
    expect(type('tag-analysis')).toMatchObject({ minSize: { w: 2, h: 4 }, multiInstance: true, canAdd: true });
    expect(type('trackers')).toMatchObject({ multiInstance: false, canAdd: true });
  });
});

describe('placement of a layout saved without positions', () => {
  const legacy = [
    { widgetId: 'retired-type', id: 'retired', colSpan: 3, config: { token: 'private' } },
    { widgetId: 'balance-trend', id: 'balance-trend', colSpan: 2, config: { title: 'private' } },
    { widgetId: 'latest-records', id: 'latest-records', colSpan: 1, rowSpan: 2 },
    { widgetId: 'budget', id: 'budget', colSpan: 1 },
  ];
  const placed = [
    { instanceId: 'balance-trend', placement: { x: 0, y: 0, w: 8, h: 6 } },
    { instanceId: 'latest-records', placement: { x: 8, y: 0, w: 4, h: 12 } },
    { instanceId: 'budget', placement: { x: 0, y: 6, w: 4, h: 6 } },
  ];

  it('reads as the web shows it, giving unknown types no space', async () => {
    const settings = { dashboard: { widgets: legacy } };
    jest.mocked(getUserSettings).mockResolvedValue(settings as never);
    const result = parseToolResult({ result: await read.handler(reader) }) as { dashboard: { widgets: object[] } };
    expect(result.dashboard.widgets).toHaveLength(3);
    expect(result).toMatchObject({ dashboard: { widgets: placed } });
    expect(JSON.stringify(result)).not.toContain('private');
    expect(getOrCreateUserSettings).not.toHaveBeenCalled();
  });

  it('is not saved by an edit that changes no placement', async () => {
    const row = mockRow({ dashboard: { widgets: legacy } });
    const result = parseToolResult({ result: await update.handler({ widget: budget }, writer) });
    expect(result).toMatchObject({ dashboard: { widgets: placed } });
    expect((row.settings as { dashboard: object }).dashboard).toEqual({
      widgets: [...legacy.slice(0, 3), { ...legacy[3], config: budget.config }],
    });
  });

  it('is saved with the first placement edit, keeping every config', async () => {
    const row = mockRow({ dashboard: { widgets: legacy } });
    await update.handler(
      { widget: { widgetId: 'latest-records', instanceId: 'latest-records', remove: true } },
      writer,
    );
    expect((row.settings as { dashboard: object }).dashboard).toEqual({
      widgets: [{ ...legacy[1], x: 0, y: 0, w: 8, h: 6 }, { ...legacy[3], x: 0, y: 6, w: 4, h: 6 }, legacy[0]],
    });
  });
});

describe('update_preferences widget layout', () => {
  const top = { widgetId: 'cash-accounts', id: 'cash-accounts', x: 0, y: 0, w: 4, h: 6 };
  const middle = { widgetId: 'budget', id: 'budget', x: 0, y: 6, w: 4, h: 6 };
  const bottom = { widgetId: 'trackers', id: 'trackers', x: 0, y: 12, w: 4, h: 6 };
  const side = { widgetId: 'net-worth', id: 'net-worth', x: 4, y: 0, w: 8, h: 6 };
  const hiddenConfig = { hiddenAccountIds: ['private'] };
  const target = { widgetId: 'cash-accounts', instanceId: 'cash-accounts' };

  const edit = async ({
    widgets,
    args,
    freePlacement,
  }: {
    widgets: object[];
    args: object;
    freePlacement?: boolean;
  }) => {
    const row = mockRow({ ai: { customInstructions: 'private' }, dashboard: { widgets, freePlacement } });
    const result = parseToolResult({ result: await update.handler(args, writer) });
    expect(JSON.stringify(result)).not.toContain('private');
    expect(row.save).toHaveBeenCalledTimes(1);
    expect(row.settings).toMatchObject({ ai: { customInstructions: 'private' } });
    return (row.settings as { dashboard: { widgets: object[] } }).dashboard.widgets;
  };

  it('adds each type at its default size without changing the other widgets', async () => {
    for (const [widgetId, { defaultW: w, defaultH: h }] of Object.entries(DASHBOARD_WIDGET_TYPES)) {
      const existing = widgetId === 'budget' ? { ...top, config: hiddenConfig } : middle;
      const widgets = await edit({ widgets: [{ ...existing, y: 0 }], args: { addWidget: { widgetId } } });
      expect(widgets).toEqual([
        { ...existing, y: 0 },
        { widgetId, id: widgetId, x: 4, y: 0, w, h },
      ]);
    }
  });

  it('first-fits a new widget at the size asked for, and puts it where asked when given a position', async () => {
    const wide = { ...side, x: 0 };
    const add = (placement: object) =>
      edit({ widgets: [wide], args: { addWidget: { widgetId: 'budget', placement } } });
    const added = { widgetId: 'budget', id: 'budget' };

    expect(await add({ w: 8 })).toEqual([wide, { ...added, x: 0, y: 6, w: 8, h: 6 }]);
    expect(await add({ h: 9 })).toEqual([wide, { ...added, x: 8, y: 0, w: 4, h: 9 }]);
    expect(await add({ x: 0, y: 0 })).toEqual([
      { ...added, x: 0, y: 0, w: 4, h: 6 },
      { ...wide, y: 6 },
    ]);

    // An x alone replaces the free column found (8) and keeps its row, so the widget lands on `wide`.
    expect(await add({ x: 2 })).toEqual([
      { ...added, x: 2, y: 0, w: 4, h: 6 },
      { ...wide, y: 6 },
    ]);

    // The gap between these holds four rows, so a height of five goes below them.
    const gap = [
      { ...side, x: 0, w: 12, h: 6 },
      { ...middle, y: 10, w: 12 },
    ];
    const args = (h: number) => ({ addWidget: { widgetId: 'trackers', placement: { h } } });
    expect(await edit({ widgets: gap, freePlacement: true, args: args(4) })).toMatchObject([{}, { y: 6, h: 4 }, {}]);
    expect(await edit({ widgets: gap, freePlacement: true, args: args(5) })).toMatchObject([{}, {}, { y: 16, h: 5 }]);
  });

  it('gives a second copy of a multi-instance type its own id and refuses one of any other type', async () => {
    const tags = { widgetId: 'tag-analysis', id: 'tag-analysis', x: 0, y: 0, w: 4, h: 6, config: { title: 'private' } };
    const widgets = await edit({ widgets: [tags], args: { addWidget: { widgetId: 'tag-analysis' } } });
    expect(widgets).toEqual([tags, { widgetId: 'tag-analysis', id: 'tag-analysis-2', x: 4, y: 0, w: 4, h: 6 }]);

    const row = mockRow({ dashboard: { widgets: [middle] } });
    await expect(update.handler({ addWidget: { widgetId: 'budget' } }, writer)).rejects.toThrow(/allows one instance/);
    expect(row.save).not.toHaveBeenCalled();
  });

  it('removes only the given instance and closes its gap unless placement is free', async () => {
    const copy = { widgetId: 'tag-analysis', id: 'tag-analysis-2', x: 0, y: 0, w: 4, h: 6 };
    const kept = { ...copy, id: 'tag-analysis', y: 6, config: { title: 'private' } };
    const args = { widget: { widgetId: 'tag-analysis', instanceId: 'tag-analysis-2', remove: true } };
    expect(await edit({ widgets: [copy, kept, side], args })).toEqual([{ ...kept, y: 0 }, side]);
    expect(await edit({ widgets: [copy, kept, side], args, freePlacement: true })).toEqual([side, kept]);
  });

  it('refuses to remove the last visible widget, which would bring the default dashboard back', async () => {
    const retired = { widgetId: 'retired-type', id: 'retired', config: { token: 'private' } };
    const row = mockRow({ dashboard: { widgets: [top, retired] } });
    await expect(update.handler({ widget: { ...target, remove: true } }, writer)).rejects.toThrow(
      /at least one widget/,
    );
    expect(row.save).not.toHaveBeenCalled();
  });

  it('removes from the default dashboard when none was saved', async () => {
    const removed = DEFAULT_DASHBOARD_LAYOUT[1]!;
    const widgets = await edit({
      widgets: [],
      args: { widget: { widgetId: removed.widgetId, instanceId: removed.id, remove: true } },
    });
    expect(widgets).toEqual(DEFAULT_DASHBOARD_LAYOUT.filter(({ id }) => id !== removed.id));
  });

  it('resizes one widget, pushing covered ones down and keeping their sizes and hidden config', async () => {
    const widgets = [{ ...top, config: hiddenConfig }, side, middle];
    expect(await edit({ widgets, args: { widget: { ...target, placement: { w: 6, h: 8 } } } })).toEqual([
      { ...top, w: 6, h: 8, config: hiddenConfig },
      { ...middle, y: 8 },
      { ...side, y: 8 },
    ]);
  });

  it('moves a widget to a lower slot, sideways, or both with a config edit in one save', async () => {
    const widgets = [{ ...top, config: hiddenConfig }, middle, bottom];
    const moved = { ...top, config: hiddenConfig };
    const place = (placement: object) => edit({ widgets, args: { widget: { ...target, placement } } });

    expect(await place({ y: 6 })).toEqual([{ ...middle, y: 0 }, { ...moved, y: 6 }, bottom]);
    expect(await place({ y: 12 })).toEqual([
      { ...middle, y: 0 },
      { ...bottom, y: 6 },
      { ...moved, y: 12 },
    ]);
    expect(await place({ y: 1000 })).toEqual([
      { ...middle, y: 0 },
      { ...bottom, y: 6 },
      { ...moved, y: 12 },
    ]);
    expect(await place({ x: 8 })).toEqual([
      { ...middle, y: 0 },
      { ...moved, x: 8 },
      { ...bottom, y: 6 },
    ]);

    const args = {
      widget: { widgetId: 'budget', instanceId: 'budget', config: { sortBy: 'custom' }, placement: { x: 4, y: 0 } },
    };
    expect(await edit({ widgets, args })).toEqual([
      moved,
      { ...middle, x: 4, y: 0, config: { sortBy: 'custom' } },
      { ...bottom, y: 6 },
    ]);
  });

  it('keeps gaps and the exact position when placement is free', async () => {
    const args = { widget: { ...target, placement: { y: 30 } } };
    expect(await edit({ widgets: [top, middle], args, freePlacement: true })).toEqual([middle, { ...top, y: 30 }]);
  });

  it('keeps entries of unknown types but gives them no grid space', async () => {
    const retired = { widgetId: 'retired-type', id: 'retired', x: 4, y: 0, w: 8, h: 6, config: { token: 'private' } };
    const widgets = await edit({ widgets: [top, retired], args: { addWidget: { widgetId: 'budget' } } });
    expect(widgets).toEqual([top, { ...middle, x: 4, y: 0 }, retired]);
  });

  it.each([
    { addWidget: { widgetId: 'budget', placement: { w: 2 } } },
    { addWidget: { widgetId: 'budget', placement: { h: 3 } } },
    { addWidget: { widgetId: 'budget', placement: { x: 9 } } },
    { widget: { ...target, placement: { w: 2 } } },
    { widget: { ...target, placement: { w: 13 } } },
    { widget: { ...target, placement: { h: 49 } } },
    { widget: { ...target, placement: { x: 12 } } },
    { addWidget: { widgetId: 'constructor' } },
    { addWidget: { widgetId: 'trackers', placement: { w: 13 } } },
    { addWidget: { widgetId: 'trackers', placement: { h: 49 } } },
    { widget: { ...target, placement: { h: 3 } } },
    { widget: { ...target, placement: { x: 9 } } },
    { widget: { ...target, instanceId: 'budget', placement: { y: 0 } } },
    { widget: { ...target, instanceId: 'other', remove: true } },
    { widget: { ...target, widgetId: 'budget', remove: true } },
    { widget: { ...target, placement: { y: 6 } }, addWidget: { widgetId: 'budget' } },
  ])('saves nothing for an edit the dashboard cannot hold %j', async (input) => {
    const row = mockRow({ dashboard: { widgets: [top, side] } });
    await expect(update.handler({ ...input, forceIncludeScheduled: true }, writer)).rejects.toThrow();
    expect(row.save).not.toHaveBeenCalled();
    expect(row.settings).toEqual({ dashboard: { widgets: [top, side] } });
  });

  it('saves nothing when pushed widgets would pass the last grid row', async () => {
    const row = mockRow({ dashboard: { freePlacement: true, widgets: [top, { ...middle, y: 998 }] } });
    await expect(update.handler({ widget: { ...target, placement: { y: 996 } } }, writer)).rejects.toThrow();
    expect(row.save).not.toHaveBeenCalled();
  });
});

describe('update_preferences', () => {
  it('updates a budget widget and bank sync with the locked row, keeping other display settings and private fields', async () => {
    const row = mockRow({
      ai: { customInstructions: 'private' },
      dashboard: { widgets: [{ widgetId: 'budget', config: { unknown: 'private' } }], freePlacement: true },
    });
    const patch = {
      bankSyncHoursUtc: [7, 21],
      importPendingBankTransactions: true,
      matchTransfersWithManualAccounts: true,
      forceIncludeScheduled: true,
    };
    const result = await update.handler({ ...patch, dashboard: { density: 'compact' }, widget: budget }, writer);
    expect(getOrCreateUserSettings).toHaveBeenCalledWith({ userId: 42 });
    expect(getUserSettings).not.toHaveBeenCalled();
    expect(row.save).toHaveBeenCalledTimes(1);
    expect(row.settings).toMatchObject({
      ai: { customInstructions: 'private' },
      dashboard: { widgets: [{ config: { sortBy: 'overspent', unknown: 'private' } }] },
    });
    expect(parseToolResult({ result })).toEqual({
      ...patch,
      includeCreditLimitInStats: false,
      dashboard: {
        density: 'compact',
        freePlacement: true,
        layoutRules: expect.any(String),
        widgetTypes: expect.any(Array),
        widgets: [{ ...budget, placement: { x: 0, y: 0, w: 4, h: 6 }, configurable: expect.any(Object) }],
      },
    });
  });

  it('accepts a single daily sync and explicit false values without creating a dashboard', async () => {
    const row = mockRow({ forceIncludeScheduled: true });
    await update.handler({ bankSyncHoursUtc: [0, 0], forceIncludeScheduled: false }, writer);
    expect(row.settings).toMatchObject({ bankSyncHoursUtc: [0, 0], forceIncludeScheduled: false });
    expect(row.settings).not.toHaveProperty('dashboard');
  });

  it('closes grid gaps when free placement is switched off, keeping saved display options', async () => {
    const widget = { widgetId: 'budget', id: 'budget', x: 0, y: 9, w: 4, h: 6, config: { sortBy: 'custom' } };
    const row = mockRow({ dashboard: { freePlacement: true, widgets: [widget] } });
    await update.handler({ dashboard: { freePlacement: false } }, writer);
    expect(row.settings).toMatchObject({ dashboard: { freePlacement: false, widgets: [{ ...widget, y: 0 }] } });
  });

  it('moves one widget above its column without changing the other column or overwriting private config', async () => {
    const first = {
      widgetId: 'cash-flow',
      id: 'cash-flow',
      x: 0,
      y: 0,
      w: 4,
      h: 5,
      config: { includeRecurring: true },
    };
    const second = { widgetId: 'balance-trend', id: 'balance-trend', x: 4, y: 0, w: 8, h: 6 };
    const last = { widgetId: 'budget', id: 'budget', x: 0, y: 5, w: 4, h: 7, config: { custom: 'private' } };
    const row = mockRow({ dashboard: { widgets: [first, second, last] } });
    const args = { widget: { ...budget, config: { moveToTop: true } } };
    const result = parseToolResult({ result: await update.handler(args, writer) });
    expect(result).toMatchObject({
      dashboard: {
        widgets: [
          { instanceId: 'budget', placement: { x: 0, y: 0, w: 4, h: 7 } },
          { instanceId: 'balance-trend', placement: { x: 4, y: 0, w: 8, h: 6 } },
          { instanceId: 'cash-flow', placement: { x: 0, y: 7, w: 4, h: 5 } },
        ],
      },
    });
    expect(JSON.stringify(result)).not.toContain('private');
    const expected = [{ ...last, y: 0 }, second, { ...first, y: 7 }];
    expect(row.settings).toMatchObject({ dashboard: { widgets: expected } });
    expect(JSON.stringify(row.settings)).not.toContain('moveToTop');
    await update.handler(args, writer);
    expect(row.settings).toMatchObject({ dashboard: { widgets: expected } });
    expect(JSON.stringify(row.settings)).not.toContain('moveToTop');
  });

  it('moves the requested legacy instance and applies its other settings in the same save', async () => {
    const row = mockRow({
      dashboard: { freePlacement: true, widgets: [{ widgetId: 'budget' }, { widgetId: 'budget' }] },
    });
    await update.handler(
      { widget: { ...budget, instanceId: 'budget-2', config: { moveToTop: true, sortBy: 'custom' } } },
      writer,
    );
    expect(row.settings).toMatchObject({
      dashboard: {
        widgets: [
          { id: 'budget-2', x: 0, y: 0, config: { sortBy: 'custom' } },
          { id: 'budget', x: 0, y: 6 },
        ],
      },
    });
    expect(row.save).toHaveBeenCalledTimes(1);
  });

  it('targets only the matching instance and preserves the full layout and unrelated config', async () => {
    const first = { widgetId: 'tag-analysis', id: 'tag-analysis', config: { includeTransfers: false } };
    const second = {
      widgetId: 'tag-analysis',
      id: 'tag-analysis-2',
      x: 4,
      y: 0,
      w: 4,
      h: 6,
      config: { title: 'private' },
    };
    const row = mockRow({ dashboard: { widgets: [first, second] } });
    const widget = { widgetId: second.widgetId, instanceId: second.id, config: { includeTransfers: true } };
    await update.handler({ widget }, writer);
    expect(row.settings).toMatchObject({
      dashboard: { widgets: [first, { ...second, config: { title: 'private', includeTransfers: true } }] },
    });
  });

  it('materializes every default widget on the first chart edit', async () => {
    const row = mockRow({});
    const widget = { widgetId: 'balance-trend', instanceId: 'balance-trend', config: { includePlanned: false } };
    await update.handler({ widget, dashboard: { density: 'tight' } }, writer);
    expect(row.settings).toMatchObject({
      dashboard: {
        widgets: DEFAULT_DASHBOARD_LAYOUT.map((w) =>
          w.id === widget.instanceId ? { ...w, config: widget.config } : w,
        ),
      },
    });
  });

  it('rejects a mismatched widget type without saving any accompanying changes', async () => {
    const row = mockRow({ dashboard: { widgets: [{ widgetId: 'cash-flow', id: 'budget' }] } });
    await expect(update.handler({ widget: budget, forceIncludeScheduled: true }, writer)).rejects.toThrow(
      /not on this dashboard/,
    );
    expect(row.save).not.toHaveBeenCalled();
  });

  it.each([
    {},
    { userId: 99 },
    { security: {} },
    { widget: { ...budget, widgetId: 'category-spending-tracker' } },
    { widget: { ...budget, widgetId: 'constructor' } },
    { widget: { ...budget, config: { sortBy: { token: 'private' } } } },
    { ai: { customInstructions: 'private' } },
    { dashboard: { widgets: [] } },
    { dashboard: { density: 'invalid' } },
    { bankSyncHoursUtc: [0, 24] },
    { bankSyncHoursUtc: [1.5, 12] },
    { bankSyncHoursUtc: [12] },
    { widget: { ...budget, config: {} } },
    { widget: { ...budget, config: { moveToTop: 'true' } } },
    { widget: { ...budget, config: { moveToTop: true, x: 0 } } },
    { widget: { ...budget, config: JSON.parse('{"constructor":"bad"}') } },
    { widget: { ...budget, config: { sortBy: 'invalid' } } },
    { widget: { widgetId: 'budget', instanceId: 'budget' } },
    { widget: { ...budget, config: undefined, placement: {} } },
    { widget: { ...budget, config: { moveToTop: true }, placement: { x: 0 } } },
    { widget: { ...budget, placement: { x: 1.5 } } },
    { widget: { ...budget, placement: { x: -1 } } },
    { widget: { ...budget, placement: { y: 1001 } } },
    { widget: { ...budget, placement: { i: 'budget' } } },
    { addWidget: { widgetId: 'trackers', config: { token: 'private' } } },
    { addWidget: { widgetId: 'trackers', userId: 99 } },
    { widget: { widgetId: 'budget', remove: true } },
    { widget: { widgetId: 'constructor', instanceId: 'constructor', remove: true } },
    { widget: { ...budget, remove: true } },
    { widget: { ...budget, config: undefined, placement: { x: 0 }, remove: true } },
    { widget: { widgetId: 'budget', instanceId: 'budget', remove: false } },
    { widget: { ...budget, config: { includePlanned: true } } },
    { widget: { ...budget, config: { sortBy: 'custom', token: 'private' } } },
  ])('rejects out-of-scope or malformed input %j', async (input) => {
    await expect(update.handler(input, writer)).rejects.toThrow();
    expect(getOrCreateUserSettings).not.toHaveBeenCalled();
  });

  it.each([makeExtra({ scopes: ['finance:read'] }), makeExtra({ readOnly: true }), makeExtra({ role: 'demo' })])(
    'blocks a caller without write access',
    async (caller) => {
      for (const input of [
        { forceIncludeScheduled: true },
        { addWidget: { widgetId: 'trackers' } },
        { widget: { widgetId: 'budget', instanceId: 'budget', remove: true } },
        { widget: { widgetId: 'budget', instanceId: 'budget', placement: { x: 0 } } },
      ]) {
        await expect(update.handler(input, caller)).rejects.toThrow();
      }
      expect(getOrCreateUserSettings).not.toHaveBeenCalled();
    },
  );
});
