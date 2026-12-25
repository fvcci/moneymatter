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
        widgets: [
          {
            ...budget,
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
          },
          {
            widgetId: 'latest-records',
            instanceId: 'latest-records',
            configurable: expect.any(Object),
            config: { includeRecurring: false },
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
        widgets: [{ ...budget, configurable: expect.any(Object) }],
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
    { widget: { ...budget, config: { includePlanned: true } } },
    { widget: { ...budget, config: { sortBy: 'custom', token: 'private' } } },
  ])('rejects out-of-scope or malformed input %j', async (input) => {
    await expect(update.handler(input, writer)).rejects.toThrow();
    expect(getOrCreateUserSettings).not.toHaveBeenCalled();
  });

  it.each([makeExtra({ scopes: ['finance:read'] }), makeExtra({ readOnly: true }), makeExtra({ role: 'demo' })])(
    'blocks a caller without write access',
    async (caller) => {
      await expect(update.handler({ forceIncludeScheduled: true }, caller)).rejects.toThrow();
      expect(getOrCreateUserSettings).not.toHaveBeenCalled();
    },
  );
});
