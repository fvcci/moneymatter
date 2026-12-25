import {
  CATEGORY_ORDER_ROOT_KEY,
  MAX_PROJECTION_FLOWS,
  MAX_PROJECTION_PLANS,
  MAX_SAVED_TRANSACTION_VIEWS,
  PAYMENT_TYPES,
  PROJECTION_NAME_MAX_LENGTH,
  type ProjectionPlan,
} from '@bt/shared/types';
import { generateRandomRecordId } from '@common/lib/record-id-helpers';
import { beforeEach, describe, expect, it } from '@jest/globals';
import { ERROR_CODES } from '@js/errors';
import UserSettings, { SettingsSchema } from '@models/user-settings.model';
import * as helpers from '@tests/helpers';

// Signup seeds a settings row; the lazy-creation paths need a user without one.
const dropSeededSettingsRow = async () => {
  const { id: userId } = await helpers.getUserInfo({ raw: true });
  await UserSettings.destroy({ where: { userId } });
};

const PROJECTION_PLAN: ProjectionPlan = {
  id: 'plan-1',
  name: 'Base case',
  currency: 'USD',
  startYear: 2026,
  age: 30,
  retireAge: 65,
  endAge: 90,
  cash: 10_000,
  investments: 50_000,
  property: 0,
  debt: 5_000,
  debtRate: 4.5,
  debtPayment: 200,
  income: 80_000,
  spending: 45_000,
  retirementSpending: 40_000,
  retirementIncome: 15_000,
  returnRate: 6,
  inflation: 2.5,
  volatility: 12,
  raiseRate: 3,
  reserve: 10_000,
  flows: [{ id: 'flow-1', name: 'Car', kind: 'expense', amount: 20_000, start: 'retirement', end: null }],
};

describe('Patch user settings', () => {
  it('seeds the default income category into incomeCategoryIds and lets it be cleared', async () => {
    const categories = await helpers.getCategoriesList();
    const income = categories.find((category) => category.key === 'income');

    const seeded = await helpers.getUserSettings({ raw: true });
    expect(seeded.incomeCategoryIds).toStrictEqual([income!.id]);

    const patched = await helpers.patchUserSettings({ raw: true, patch: { incomeCategoryIds: [] } });
    expect(patched.incomeCategoryIds).toStrictEqual([]);
  });

  it('rejects incomeCategoryIds that are not uuids', async () => {
    const res = await helpers.patchUserSettings({ patch: { incomeCategoryIds: ['nope'] } });
    expect(res.statusCode).toBe(ERROR_CODES.ValidationError);
  });

  it('persists categoryOrder per parent, replacing only the patched lists', async () => {
    const [first, second, third] = (await helpers.getCategoriesList()).map((category) => category.id);
    expect((await helpers.getUserSettings({ raw: true })).categoryOrder).toBeUndefined();

    await helpers.patchUserSettings({
      raw: true,
      patch: { categoryOrder: { [CATEGORY_ORDER_ROOT_KEY]: [first!, second!], [first!]: [third!] } },
    });
    const patched = await helpers.patchUserSettings({
      raw: true,
      patch: { categoryOrder: { [CATEGORY_ORDER_ROOT_KEY]: [second!] } },
    });

    expect(patched.categoryOrder).toStrictEqual({ [CATEGORY_ORDER_ROOT_KEY]: [second], [first!]: [third] });
  });

  it('rejects categoryOrder ids and parent keys that are not uuids', async () => {
    const badId = await helpers.patchUserSettings({
      patch: { categoryOrder: { [CATEGORY_ORDER_ROOT_KEY]: ['nope'] } },
    });
    expect(badId.statusCode).toBe(ERROR_CODES.ValidationError);

    const badKey = await helpers.patchUserSettings({ patch: { categoryOrder: { Root: [] } } });
    expect(badKey.statusCode).toBe(ERROR_CODES.ValidationError);
  });

  it('creates settings from defaults when the user has none stored yet', async () => {
    await dropSeededSettingsRow();
    const patched = await helpers.patchUserSettings({
      raw: true,
      patch: { ui: { transactionsTable: { mobileView: 'list' } } },
    });

    expect(patched.locale).toBe('en');
    expect(patched.ui?.transactionsTable?.mobileView).toBe('list');

    const fetched = await helpers.getUserSettings({ raw: true });
    expect(fetched).toStrictEqual(patched);
  });

  it('changes only the patched slice and preserves sibling fields', async () => {
    const initialSettings: SettingsSchema = {
      locale: 'en',
      includeCreditLimitInStats: true,
      ui: {
        transactionsTable: {
          visibleColumns: ['date', 'amount'],
          columnOrder: ['date', 'amount', 'note'],
          mobileView: 'table',
        },
      },
    };
    await helpers.updateUserSettings({ raw: true, settings: initialSettings });

    const patched = await helpers.patchUserSettings({
      raw: true,
      patch: { ui: { transactionsTable: { extraFilters: ['type', 'tags'] } } },
    });

    expect(patched.ui?.transactionsTable).toStrictEqual({
      visibleColumns: ['date', 'amount'],
      columnOrder: ['date', 'amount', 'note'],
      mobileView: 'table',
      extraFilters: ['type', 'tags'],
    });
    expect(patched.includeCreditLimitInStats).toBe(true);
    expect(patched.locale).toBe('en');
  });

  it('two patches to different slices do not clobber each other', async () => {
    await helpers.patchUserSettings({
      raw: true,
      patch: { ui: { transactionsTable: { visibleColumns: ['date'], columnOrder: ['date'] } } },
    });
    await helpers.patchUserSettings({
      raw: true,
      patch: { ui: { transactionsTable: { mobileView: 'table' } } },
    });

    const fetched = await helpers.getUserSettings({ raw: true });
    expect(fetched.ui?.transactionsTable).toStrictEqual({
      visibleColumns: ['date'],
      columnOrder: ['date'],
      mobileView: 'table',
    });
  });

  it('replaces columnWidths wholesale so a reset column stays reset, and rejects invalid widths', async () => {
    await helpers.patchUserSettings({
      raw: true,
      patch: {
        ui: {
          transactionsTable: {
            columnWidths: [
              { id: 'note', widthPx: 300 },
              { id: 'payee', widthPx: 90 },
            ],
          },
        },
      },
    });
    const patched = await helpers.patchUserSettings({
      raw: true,
      patch: { ui: { transactionsTable: { columnWidths: [{ id: 'payee', widthPx: 90 }] } } },
    });
    expect(patched.ui?.transactionsTable?.columnWidths).toStrictEqual([{ id: 'payee', widthPx: 90 }]);

    const cleared = await helpers.patchUserSettings({
      raw: true,
      patch: { ui: { transactionsTable: { columnWidths: [] } } },
    });
    expect(cleared.ui?.transactionsTable?.columnWidths).toStrictEqual([]);

    const invalid = await helpers.patchUserSettings({
      patch: { ui: { transactionsTable: { columnWidths: [{ id: 'note', widthPx: -5 }] } } },
    });
    expect(invalid.statusCode).toBe(ERROR_CODES.ValidationError);
  });

  it('persists currencyDisplay in both directions and keeps it through a rejected patch', async () => {
    const patched = await helpers.patchUserSettings({ raw: true, patch: { currencyDisplay: 'narrowSymbol' } });
    expect(patched.currencyDisplay).toBe('narrowSymbol');

    const invalid = await helpers.patchUserSettings({ patch: { currencyDisplay: 'code' } });
    expect(invalid.statusCode).toBe(ERROR_CODES.ValidationError);
    expect((await helpers.getUserSettings({ raw: true })).currencyDisplay).toBe('narrowSymbol');

    await helpers.patchUserSettings({ raw: true, patch: { currencyDisplay: 'symbol' } });
    expect((await helpers.getUserSettings({ raw: true })).currencyDisplay).toBe('symbol');
  });

  it('saves projectionPlans, keeps them through unrelated writes and a rejected patch, and removes them', async () => {
    const secondPlan = { ...PROJECTION_PLAN, id: 'plan-2', cash: 0, returnRate: 0, flows: [] };
    const plans = [PROJECTION_PLAN, secondPlan];
    expect((await helpers.getUserSettings({ raw: true })).projectionPlans).toBeUndefined();

    const saved = await helpers.patchUserSettings({
      raw: true,
      patch: { payday: 15, projectionPlans: plans, expectedProjectionPlans: [] },
    });
    expect(saved.projectionPlans).toStrictEqual(plans);
    expect(saved).not.toHaveProperty('expectedProjectionPlans');

    await helpers.patchUserSettings({ raw: true, patch: { hideZeroBalances: true } });
    await helpers.updateUserSettings({ raw: true, settings: { locale: 'uk' } });
    for (const patch of [
      { projectionPlans: [{ ...PROJECTION_PLAN, endAge: 60 }], expectedProjectionPlans: plans },
      { projectionPlans: [], expectedProjectionPlans: [{ ...PROJECTION_PLAN, endAge: 60 }] },
    ]) {
      const invalid = await helpers.patchUserSettings({ patch });
      expect(invalid.statusCode).toBe(ERROR_CODES.ValidationError);
    }
    expect((await helpers.getUserSettings({ raw: true })).projectionPlans).toStrictEqual(plans);

    const zeroed = { ...PROJECTION_PLAN, cash: 0, flows: [] };
    await helpers.patchUserSettings({
      raw: true,
      patch: { projectionPlans: [zeroed], expectedProjectionPlans: plans },
    });
    expect((await helpers.getUserSettings({ raw: true })).projectionPlans).toStrictEqual([zeroed]);

    await helpers.patchUserSettings({
      raw: true,
      patch: { projectionPlans: [], expectedProjectionPlans: [zeroed] },
    });
    // Another device changes its language using the settings it cached before the deletion.
    const staleSettings: SettingsSchema = { locale: 'en', projectionPlans: [zeroed] };
    await helpers.updateUserSettings({ raw: true, settings: staleSettings });
    const cleared = await helpers.getUserSettings({ raw: true });
    expect(cleared.projectionPlans).toStrictEqual([]);
    expect(cleared).not.toHaveProperty('expectedProjectionPlans');
    expect(cleared).toMatchObject({ payday: 15, hideZeroBalances: true, locale: 'en' });
  });

  it('replaces a full set of projectionPlans with another of the same size and rejects a stale copy of it', async () => {
    const buildFullPlans = ({ letter }: { letter: string }): ProjectionPlan[] =>
      Array.from({ length: MAX_PROJECTION_PLANS }, (_, index) => ({
        ...PROJECTION_PLAN,
        id: `plan-${index}`,
        flows: Array.from({ length: MAX_PROJECTION_FLOWS }, (_flow, flowIndex) => ({
          ...PROJECTION_PLAN.flows[0]!,
          id: `flow-${flowIndex}`,
          name: letter.repeat(PROJECTION_NAME_MAX_LENGTH),
        })),
      }));
    const byteLength = ({ plans }: { plans: ProjectionPlan[] }) => Buffer.byteLength(JSON.stringify(plans));

    const fullPlans = buildFullPlans({ letter: 'Ж' });
    const replacement = buildFullPlans({ letter: 'Я' });
    expect(byteLength({ plans: fullPlans })).toBeGreaterThan(100 * 1024);
    expect(byteLength({ plans: replacement })).toBe(byteLength({ plans: fullPlans }));

    await helpers.patchUserSettings({
      raw: true,
      patch: { payday: 15, projectionPlans: fullPlans, expectedProjectionPlans: [] },
    });
    expect((await helpers.getUserSettings({ raw: true })).projectionPlans).toStrictEqual(fullPlans);

    const replaced = await helpers.patchUserSettings({
      patch: { projectionPlans: replacement, expectedProjectionPlans: fullPlans },
    });
    expect(replaced.statusCode).toBe(200);

    // Differs from the stored plans only in the last event of the last plan.
    const almostCurrent = structuredClone(replacement);
    almostCurrent.at(-1)!.flows.at(-1)!.amount += 1;
    const rejected = await helpers.patchUserSettings({
      patch: { projectionPlans: fullPlans, expectedProjectionPlans: almostCurrent },
    });
    expect(rejected.statusCode).toBe(ERROR_CODES.ConflictError);

    const stored = await helpers.getUserSettings({ raw: true });
    expect(stored.projectionPlans).toStrictEqual(replacement);
    expect(stored.payday).toBe(15);
  });

  it('rejects projectionPlans based on missing or outdated plans and stores nothing from the patch', async () => {
    const edited = { ...PROJECTION_PLAN, name: 'Private plan name', income: 90_000 };
    const added = { ...PROJECTION_PLAN, id: 'plan-2' };

    const expectConflict = async ({ patch }: { patch: Record<string, unknown> }) => {
      const before = await helpers.getUserSettings({ raw: true });
      const response = await helpers.patchUserSettings({ patch: { locale: 'uk', ...patch } });

      expect(response.statusCode).toBe(ERROR_CODES.ConflictError);
      expect(JSON.stringify(response.body)).not.toContain(edited.name);
      expect(await helpers.getUserSettings({ raw: true })).toStrictEqual(before);
    };

    // Nothing stored yet: the expected plans are an empty list, and still required.
    await expectConflict({ patch: { projectionPlans: [PROJECTION_PLAN] } });
    await expectConflict({ patch: { projectionPlans: [PROJECTION_PLAN], expectedProjectionPlans: [added] } });

    await helpers.patchUserSettings({
      raw: true,
      patch: { payday: 15, projectionPlans: [PROJECTION_PLAN], expectedProjectionPlans: [] },
    });
    await helpers.patchUserSettings({
      raw: true,
      patch: { projectionPlans: [edited, added], expectedProjectionPlans: [PROJECTION_PLAN] },
    });

    await expectConflict({ patch: { projectionPlans: [] } });
    for (const expectedProjectionPlans of [[], [PROJECTION_PLAN], [PROJECTION_PLAN, added], [added, edited]]) {
      await expectConflict({ patch: { projectionPlans: [PROJECTION_PLAN], expectedProjectionPlans } });
    }

    // Without `projectionPlans` there is nothing to compare, and the expected plans are not stored.
    const unrelated = await helpers.patchUserSettings({
      raw: true,
      patch: { hideZeroBalances: true, expectedProjectionPlans: [] },
    });
    expect(unrelated).not.toHaveProperty('expectedProjectionPlans');
    expect(unrelated).toMatchObject({ payday: 15, hideZeroBalances: true });
    expect(unrelated.projectionPlans).toStrictEqual([edited, added]);
  });

  it('ignores a projectionPlans copy sent through a full update', async () => {
    // The first write creates the row straight from the PUT body.
    await dropSeededSettingsRow();
    const stalePut: SettingsSchema = { locale: 'uk', projectionPlans: [PROJECTION_PLAN] };
    const created = await helpers.updateUserSettings({ raw: true, settings: stalePut });
    expect(created.locale).toBe('uk');
    expect(created.projectionPlans).toBeUndefined();

    const current = [
      { ...PROJECTION_PLAN, name: 'Renamed' },
      { ...PROJECTION_PLAN, id: 'plan-2' },
    ];
    await helpers.patchUserSettings({
      raw: true,
      patch: { payday: 15, projectionPlans: current, expectedProjectionPlans: [] },
    });

    const ignoredCopies: ProjectionPlan[][] = [[PROJECTION_PLAN], [], [{ ...PROJECTION_PLAN, endAge: 60 }]];
    for (const [index, projectionPlans] of ignoredCopies.entries()) {
      const locale = index % 2 ? 'uk' : 'en';
      const settings: SettingsSchema = { locale, projectionPlans };
      const response = await helpers.updateUserSettings({ settings });
      expect(response.statusCode).toBe(200);

      const stored = await helpers.getUserSettings({ raw: true });
      expect(stored.projectionPlans).toStrictEqual(current);
      expect(stored).toMatchObject({ locale, payday: 15 });
    }
  });

  it('lets one of two racing projectionPlans edits win and keeps a racing patch of another setting', async () => {
    await helpers.patchUserSettings({
      raw: true,
      patch: { projectionPlans: [PROJECTION_PLAN], expectedProjectionPlans: [] },
    });

    const edits = ['First tab', 'Second tab'].map((name) => [{ ...PROJECTION_PLAN, name }]);
    const [unrelated, responses] = await Promise.all([
      helpers.patchUserSettings({ patch: { payday: 15 } }),
      Promise.all(
        edits.map((projectionPlans) =>
          helpers.patchUserSettings({ patch: { projectionPlans, expectedProjectionPlans: [PROJECTION_PLAN] } }),
        ),
      ),
    ]);
    expect(unrelated.statusCode).toBe(200);
    expect(responses.map((response) => response.statusCode).toSorted()).toEqual([200, ERROR_CODES.ConflictError]);

    const winner = edits[responses.findIndex((response) => response.statusCode === 200)];
    const stored = await helpers.getUserSettings({ raw: true });
    expect(stored.projectionPlans).toStrictEqual(winner);
    expect(stored.payday).toBe(15);
  });

  it('stores a timezone under its canonical name and rejects an unknown one', async () => {
    expect((await helpers.getUserSettings({ raw: true })).timezone).toBeUndefined();

    const patched = await helpers.patchUserSettings({ raw: true, patch: { timezone: 'america/new_york' } });
    expect(patched.timezone).toBe('America/New_York');

    const invalid = await helpers.patchUserSettings({ patch: { timezone: 'Mars/Olympus' } });
    expect(invalid.statusCode).toBe(ERROR_CODES.ValidationError);
    expect((await helpers.getUserSettings({ raw: true })).timezone).toBe('America/New_York');
  });

  it('replaces arrays wholesale instead of appending', async () => {
    await helpers.patchUserSettings({
      raw: true,
      patch: { ui: { transactionsTable: { extraFilters: ['type', 'tags'] } } },
    });
    await helpers.patchUserSettings({
      raw: true,
      patch: { ui: { transactionsTable: { extraFilters: ['note'] } } },
    });

    const fetched = await helpers.getUserSettings({ raw: true });
    expect(fetched.ui?.transactionsTable?.extraFilters).toStrictEqual(['note']);
  });

  it('persists ui.transactionsTable.alwaysShowLockedCells', async () => {
    const patched = await helpers.patchUserSettings({
      raw: true,
      patch: { ui: { transactionsTable: { alwaysShowLockedCells: true } } },
    });
    expect(patched.ui?.transactionsTable?.alwaysShowLockedCells).toBe(true);

    const fetched = await helpers.getUserSettings({ raw: true });
    expect(fetched.ui?.transactionsTable?.alwaysShowLockedCells).toBe(true);
  });

  it('persists ui.transactionForm.optionalFields, keeps an explicit empty list, rejects unknown fields', async () => {
    const patched = await helpers.patchUserSettings({
      raw: true,
      patch: { ui: { transactionForm: { optionalFields: ['externalUrl', 'location'] } } },
    });
    expect(patched.ui?.transactionForm?.optionalFields).toStrictEqual(['externalUrl', 'location']);

    const emptied = await helpers.patchUserSettings({
      raw: true,
      patch: { ui: { transactionForm: { optionalFields: [] } } },
    });
    expect(emptied.ui?.transactionForm?.optionalFields).toStrictEqual([]);

    const rejected = await helpers.patchUserSettings({
      patch: { ui: { transactionForm: { optionalFields: ['nope'] } } },
    });
    expect(rejected.statusCode).toBe(ERROR_CODES.ValidationError);
    expect((await helpers.getUserSettings({ raw: true })).ui?.transactionForm?.optionalFields).toStrictEqual([]);
  });

  it('merges notification preferences per category and rejects unknown categories and channels', async () => {
    expect((await helpers.getUserSettings({ raw: true })).notifications).toBeUndefined();

    await helpers.patchUserSettings({ raw: true, patch: { notifications: { watchlistAlerts: { push: false } } } });
    const patched = await helpers.patchUserSettings({
      raw: true,
      patch: { notifications: { watchlistAlerts: { email: false }, invitations: { enabled: false } } },
    });
    expect(patched.notifications).toEqual({
      watchlistAlerts: { push: false, email: false },
      invitations: { enabled: false },
    });

    await helpers.patchUserSettings({
      raw: true,
      patch: { notifications: { invitations: { browser: false }, unrealizedLoss: { browser: false } } },
    });
    const withBrowser = {
      watchlistAlerts: { push: false, email: false },
      invitations: { enabled: false, browser: false },
      unrealizedLoss: { browser: false },
    };
    expect((await helpers.getUserSettings({ raw: true })).notifications).toEqual(withBrowser);

    for (const notifications of [
      { watchlistAlerts: { push: 'no' } },
      { invitations: { email: true } },
      { invitations: { browser: 'no' } },
      { unrealizedLoss: { enabled: false } },
      { watchlistAlert: { push: false } },
      { appUpdates: { browser: true } },
      { push: { groups: { reminders: false } } },
    ]) {
      const rejected = await helpers.patchUserSettings({ patch: { notifications } });
      expect({ notifications, status: rejected.statusCode }).toEqual({
        notifications,
        status: ERROR_CODES.ValidationError,
      });
    }
    expect((await helpers.getUserSettings({ raw: true })).notifications).toEqual(withBrowser);
  });

  it('persists showPayeeLogos and forceIncludeScheduled and rejects a non-boolean', async () => {
    const initial = await helpers.getUserSettings({ raw: true });
    expect(initial.showPayeeLogos).toBeUndefined();
    expect(initial.forceIncludeScheduled).toBeUndefined();

    const patched = await helpers.patchUserSettings({
      raw: true,
      patch: { showPayeeLogos: false, forceIncludeScheduled: true },
    });
    expect(patched.showPayeeLogos).toBe(false);
    expect(patched.forceIncludeScheduled).toBe(true);

    for (const patch of [{ showPayeeLogos: 'no' }, { forceIncludeScheduled: 'yes' }]) {
      const rejected = await helpers.patchUserSettings({ patch });
      expect({ patch, status: rejected.statusCode }).toEqual({ patch, status: ERROR_CODES.ValidationError });
    }
    const stored = await helpers.getUserSettings({ raw: true });
    expect(stored.showPayeeLogos).toBe(false);
    expect(stored.forceIncludeScheduled).toBe(true);

    const cleared = await helpers.patchUserSettings({ raw: true, patch: { forceIncludeScheduled: false } });
    expect(cleared.forceIncludeScheduled).toBe(false);
  });

  it('persists colorTheme, merges partial patches, clears a custom dark accent with null', async () => {
    expect((await helpers.getUserSettings({ raw: true })).colorTheme).toBeUndefined();

    await helpers.patchUserSettings({
      raw: true,
      patch: {
        colorTheme: {
          light: 'custom',
          custom: { accent: '#2a6f6a', darkAccent: '#5fb8b0', background: 'warm', strength: 'medium' },
        },
      },
    });
    const patched = await helpers.patchUserSettings({
      raw: true,
      patch: { colorTheme: { separateDark: true, dark: 'ink', custom: { darkAccent: null } } },
    });

    expect(patched.colorTheme).toStrictEqual({
      light: 'custom',
      dark: 'ink',
      separateDark: true,
      custom: { accent: '#2a6f6a', darkAccent: null, background: 'warm', strength: 'medium' },
    });
  });

  it('keeps colorTheme through a full update that omits it', async () => {
    await helpers.patchUserSettings({ raw: true, patch: { colorTheme: { light: 'teal' } } });
    await helpers.updateUserSettings({ raw: true, settings: { locale: 'uk' } });
    expect((await helpers.getUserSettings({ raw: true })).colorTheme).toStrictEqual({ light: 'teal' });
  });

  it('rejects an unknown theme and a color that is not #rrggbb', async () => {
    await helpers.patchUserSettings({ raw: true, patch: { colorTheme: { light: 'teal' } } });

    const unknownTheme = await helpers.patchUserSettings({ patch: { colorTheme: { light: 'neon' } } });
    expect(unknownTheme.statusCode).toBe(ERROR_CODES.ValidationError);

    const badColor = await helpers.patchUserSettings({
      patch: {
        colorTheme: {
          custom: { accent: 'red;}body{display:none', darkAccent: null, background: 'plain', strength: 'subtle' },
        },
      },
    });
    expect(badColor.statusCode).toBe(ERROR_CODES.ValidationError);

    expect((await helpers.getUserSettings({ raw: true })).colorTheme).toStrictEqual({ light: 'teal' });
  });

  it('rejects selecting the custom theme without custom colors', async () => {
    const res = await helpers.patchUserSettings({ patch: { colorTheme: { light: 'custom' } } });
    expect(res.statusCode).toBe(ERROR_CODES.ValidationError);
    expect((await helpers.getUserSettings({ raw: true })).colorTheme).toBeUndefined();
  });

  it('rejects a partial custom theme when no custom colors are stored yet', async () => {
    const res = await helpers.patchUserSettings({
      patch: { colorTheme: { light: 'custom', custom: { darkAccent: '#5fb8b0' } } },
    });
    expect(res.statusCode).toBe(ERROR_CODES.ValidationError);
    expect((await helpers.getUserSettings({ raw: true })).colorTheme).toBeUndefined();
  });

  it('persists includeSharedAccountsInSidebarTotal and rejects a non-boolean', async () => {
    expect((await helpers.getUserSettings({ raw: true })).includeSharedAccountsInSidebarTotal).toBeUndefined();

    const patched = await helpers.patchUserSettings({
      raw: true,
      patch: { includeSharedAccountsInSidebarTotal: false },
    });
    expect(patched.includeSharedAccountsInSidebarTotal).toBe(false);

    const rejected = await helpers.patchUserSettings({ patch: { includeSharedAccountsInSidebarTotal: 'no' } });
    expect(rejected.statusCode).toBe(ERROR_CODES.ValidationError);
    expect((await helpers.getUserSettings({ raw: true })).includeSharedAccountsInSidebarTotal).toBe(false);
  });

  it('persists ui.transactionForm.mapPicker and rejects a non-boolean', async () => {
    const patched = await helpers.patchUserSettings({
      raw: true,
      patch: { ui: { transactionForm: { mapPicker: true } } },
    });
    expect(patched.ui?.transactionForm?.mapPicker).toBe(true);

    const rejected = await helpers.patchUserSettings({
      patch: { ui: { transactionForm: { mapPicker: 'yes' } } },
    });
    expect(rejected.statusCode).toBe(ERROR_CODES.ValidationError);
    expect((await helpers.getUserSettings({ raw: true })).ui?.transactionForm?.mapPicker).toBe(true);
  });

  it('persists ui.transactionForm.filterCategoriesByType and rejects a non-boolean', async () => {
    const patched = await helpers.patchUserSettings({
      raw: true,
      patch: { ui: { transactionForm: { filterCategoriesByType: false } } },
    });
    expect(patched.ui?.transactionForm?.filterCategoriesByType).toBe(false);

    const rejected = await helpers.patchUserSettings({
      patch: { ui: { transactionForm: { filterCategoriesByType: 'no' } } },
    });
    expect(rejected.statusCode).toBe(ERROR_CODES.ValidationError);
  });

  it('persists sidebarNav per key, leaves unset keys absent, rejects a non-boolean', async () => {
    await helpers.patchUserSettings({ raw: true, patch: { sidebarNav: { venture: false } } });
    const patched = await helpers.patchUserSettings({ raw: true, patch: { sidebarNav: { loans: false } } });
    expect(patched.sidebarNav).toStrictEqual({ venture: false, loans: false });

    const rejected = await helpers.patchUserSettings({ patch: { sidebarNav: { venture: 'no' } } });
    expect(rejected.statusCode).toBe(ERROR_CODES.ValidationError);
    expect((await helpers.getUserSettings({ raw: true })).sidebarNav).toStrictEqual({ venture: false, loans: false });
  });

  it('persists sidebarSections and calendarLayers switches one at a time and rejects a bad one', async () => {
    await helpers.patchUserSettings({ raw: true, patch: { sidebarSections: { loans: false } } });
    const patched = await helpers.patchUserSettings({ raw: true, patch: { sidebarSections: { assets: false } } });
    expect(patched.sidebarSections?.assets).toBe(false);
    expect(patched.sidebarSections?.loans).toBe(false);

    const rejected = await helpers.patchUserSettings({ patch: { sidebarSections: { assets: 'no' } } });
    expect(rejected.statusCode).toBe(ERROR_CODES.ValidationError);
    expect((await helpers.getUserSettings({ raw: true })).sidebarSections?.assets).toBe(false);

    await helpers.patchUserSettings({ raw: true, patch: { calendarLayers: { trackers: false } } });
    const layers = await helpers.patchUserSettings({ raw: true, patch: { calendarLayers: { reminders: false } } });
    expect(layers.calendarLayers).toEqual({ trackers: false, reminders: false });

    for (const calendarLayers of [{ dividends: false }, { trackers: 'no' }]) {
      const bad = await helpers.patchUserSettings({ patch: { calendarLayers } });
      expect(bad.statusCode).toBe(ERROR_CODES.ValidationError);
    }
    expect((await helpers.getUserSettings({ raw: true })).calendarLayers).toEqual({
      trackers: false,
      reminders: false,
    });
  });

  it('persists ui.transactionForm.defaultPaymentType and rejects an unknown type', async () => {
    const patched = await helpers.patchUserSettings({
      raw: true,
      patch: { ui: { transactionForm: { defaultPaymentType: PAYMENT_TYPES.cash } } },
    });
    expect(patched.ui?.transactionForm?.defaultPaymentType).toBe(PAYMENT_TYPES.cash);

    const rejected = await helpers.patchUserSettings({
      patch: { ui: { transactionForm: { defaultPaymentType: 'barter' } } },
    });
    expect(rejected.statusCode).toBe(ERROR_CODES.ValidationError);
    expect((await helpers.getUserSettings({ raw: true })).ui?.transactionForm?.defaultPaymentType).toBe(
      PAYMENT_TYPES.cash,
    );
  });

  it('rejects a patch that would make settings invalid and keeps stored value intact', async () => {
    await helpers.updateUserSettings({ raw: true, settings: { locale: 'uk' } });

    const response = await helpers.patchUserSettings({
      patch: { ui: { transactionsTable: { mobileView: 'grid' } } },
    });
    expect(response.statusCode).toBe(ERROR_CODES.ValidationError);

    const fetched = await helpers.getUserSettings({ raw: true });
    expect(fetched.locale).toBe('uk');
    expect(fetched.ui).toBeUndefined();
  });

  it('ignores the onboarding key — it has a dedicated endpoint', async () => {
    const patched = await helpers.patchUserSettings({
      raw: true,
      patch: { onboarding: { isDismissed: true }, includeCreditLimitInStats: true },
    });

    expect(patched.onboarding).toBeUndefined();
    expect(patched.includeCreditLimitInStats).toBe(true);
  });

  it('persists a saved pivot view and defaults heatmap to false and showDelta to true when omitted', async () => {
    const viewId = generateRandomRecordId();
    const patched = await helpers.patchUserSettings({
      raw: true,
      patch: {
        savedPivotViews: [
          {
            id: viewId,
            name: 'Monthly expenses by category',
            config: {
              rowDimension: 'category',
              granularity: 'monthly',
              measure: 'expense',
              from: '2025-01-01',
              to: '2025-12-31',
              // heatmap and showDelta intentionally omitted — heatmap defaults to false, showDelta to true.
            },
          },
        ],
      },
    });

    expect(patched.savedPivotViews).toHaveLength(1);
    const patchedView = patched.savedPivotViews![0]!;
    expect(patchedView.id).toBe(viewId);
    expect(patchedView.name).toBe('Monthly expenses by category');
    expect(patchedView.config.rowDimension).toBe('category');
    expect(patchedView.config.granularity).toBe('monthly');
    expect(patchedView.config.measure).toBe('expense');
    expect(patchedView.config.from).toBe('2025-01-01');
    expect(patchedView.config.to).toBe('2025-12-31');
    expect(patchedView.config.heatmap).toBe(false);
    expect(patchedView.config.showDelta).toBe(true);

    const fetched = await helpers.getUserSettings({ raw: true });
    expect(fetched.savedPivotViews).toStrictEqual(patched.savedPivotViews);
  });

  it('persists, replaces and clears saved transaction views', async () => {
    const view = {
      id: generateRandomRecordId(),
      name: 'Groceries',
      filters: { accountIds: ['a1'], search: 'lidl' },
      sorting: { sortBy: 'time', order: 'DESC' },
      datePreset: 'last3Months',
    };

    const patched = await helpers.patchUserSettings({ raw: true, patch: { savedTransactionViews: [view] } });
    expect(patched.savedTransactionViews).toStrictEqual([view]);

    const fetched = await helpers.getUserSettings({ raw: true });
    expect(fetched.savedTransactionViews).toStrictEqual([view]);

    const cleared = await helpers.patchUserSettings({ raw: true, patch: { savedTransactionViews: [] } });
    expect(cleared.savedTransactionViews).toStrictEqual([]);
  });

  it('rejects invalid patch payloads', async () => {
    const validPivotConfig = {
      rowDimension: 'category' as const,
      granularity: 'monthly' as const,
      measure: 'expense' as const,
      from: '2025-01-01',
      to: '2025-12-31',
    };

    const invalidPatches: Record<string, unknown>[] = [
      { payday: 0 },
      { payday: 29 },
      { payday: 1.5 },
      { savedPivotViews: [{ id: generateRandomRecordId(), name: '', config: validPivotConfig }] },
      { savedPivotViews: [{ id: generateRandomRecordId(), name: 'a'.repeat(121), config: validPivotConfig }] },
      { savedTransactionViews: [{ id: generateRandomRecordId(), name: '', filters: {} }] },
      {
        savedTransactionViews: [
          { id: generateRandomRecordId(), name: 'Bad preset', filters: {}, datePreset: 'lastWeek' },
        ],
      },
      {
        savedTransactionViews: Array.from({ length: MAX_SAVED_TRANSACTION_VIEWS + 1 }, () => ({
          id: 'v',
          name: 'v',
          filters: {},
        })),
      },
      { savedTransactionViews: [{ id: 'v', name: 'v', filters: {}, sorting: { sortBy: 'time', order: 'UP' } }] },
      { savedTransactionViews: [{ id: 'v', name: 'a'.repeat(121), filters: {} }] },
      { import: { recalculateAccountBalance: 'yes' } },
      { accounts: { defaultAccountId: 'not-a-uuid' } },
      { accounts: { showArchivedInDropdowns: 'yes' } },
      { ios: { addExpense: { showBankAccounts: 'yes' } } },
      { ios: { addExpense: { excludedCategoryIds: ['not-a-uuid'] } } },
      { ios: { addExpense: { excludedCategoryIds: Array.from({ length: 501 }, () => generateRandomRecordId()) } } },
      { currencyDisplay: 'code' },
    ];

    for (const patch of invalidPatches) {
      const response = await helpers.patchUserSettings({ patch });
      expect({ patch, statusCode: response.statusCode }).toStrictEqual({
        patch,
        statusCode: ERROR_CODES.ValidationError,
      });
    }
  });

  it('persists the import.recalculateAccountBalance setting and reads it back', async () => {
    const patched = await helpers.patchUserSettings({
      raw: true,
      patch: { import: { recalculateAccountBalance: true } },
    });
    expect(patched.import?.recalculateAccountBalance).toBe(true);

    const fetched = await helpers.getUserSettings({ raw: true });
    expect(fetched.import?.recalculateAccountBalance).toBe(true);

    // Toggling back off persists too.
    const toggledOff = await helpers.patchUserSettings({
      raw: true,
      patch: { import: { recalculateAccountBalance: false } },
    });
    expect(toggledOff.import?.recalculateAccountBalance).toBe(false);
  });

  it('persists category mapping presets and reads them back', async () => {
    const preset = {
      fingerprint: 'a'.repeat(64),
      name: 'PKO Bank',
      categoryMapping: {
        Groceries: { action: 'link-existing', categoryId: generateRandomRecordId() },
        Fuel: { action: 'create-new' },
      },
      updatedAt: new Date().toISOString(),
    };

    const patched = await helpers.patchUserSettings({
      raw: true,
      patch: { import: { categoryMappingPresets: [preset] } },
    });
    expect(patched.import?.categoryMappingPresets).toStrictEqual([preset]);

    const fetched = await helpers.getUserSettings({ raw: true });
    expect(fetched.import?.categoryMappingPresets).toStrictEqual([preset]);
  });

  it('rejects invalid category mapping presets', async () => {
    const validPreset = { fingerprint: 'a'.repeat(64), categoryMapping: {}, updatedAt: new Date().toISOString() };

    const missingCategoryId = await helpers.patchUserSettings({
      patch: {
        import: {
          categoryMappingPresets: [{ ...validPreset, categoryMapping: { Groceries: { action: 'link-existing' } } }],
        },
      },
    });
    expect(missingCategoryId.statusCode).toBe(ERROR_CODES.ValidationError);

    const blankName = await helpers.patchUserSettings({
      patch: { import: { categoryMappingPresets: [{ ...validPreset, name: '' }] } },
    });
    expect(blankName.statusCode).toBe(ERROR_CODES.ValidationError);

    const overCap = await helpers.patchUserSettings({
      patch: {
        import: {
          categoryMappingPresets: Array.from({ length: 21 }, (_, index) => ({
            ...validPreset,
            fingerprint: `fingerprint-${index}`,
          })),
        },
      },
    });
    expect(overCap.statusCode).toBe(ERROR_CODES.ValidationError);
  });

  it('persists the ios slice and keeps it through patches of other keys', async () => {
    const patched = await helpers.patchUserSettings({
      raw: true,
      patch: { ios: { addExpense: { showBankAccounts: true } } },
    });
    expect(patched.ios).toStrictEqual({ addExpense: { showBankAccounts: true } });

    const fetched = await helpers.getUserSettings({ raw: true });
    expect(fetched.ios).toStrictEqual({ addExpense: { showBankAccounts: true } });

    await helpers.patchUserSettings({
      raw: true,
      patch: { accounts: { showArchivedInDropdowns: true } },
    });

    const afterOtherPatch = await helpers.getUserSettings({ raw: true });
    expect(afterOtherPatch.ios).toStrictEqual({ addExpense: { showBankAccounts: true } });

    await helpers.patchUserSettings({
      raw: true,
      patch: { ios: { addExpense: { showBankAccounts: false } } },
    });

    const afterToggleOff = await helpers.getUserSettings({ raw: true });
    expect(afterToggleOff.ios).toStrictEqual({ addExpense: { showBankAccounts: false } });
  });

  it('replaces ios.addExpense.excludedCategoryIds wholesale without touching showBankAccounts', async () => {
    const [first, second, third] = [generateRandomRecordId(), generateRandomRecordId(), generateRandomRecordId()];

    await helpers.patchUserSettings({ raw: true, patch: { ios: { addExpense: { showBankAccounts: true } } } });

    const patched = await helpers.patchUserSettings({
      raw: true,
      patch: { ios: { addExpense: { excludedCategoryIds: [first, second, third] } } },
    });
    expect(patched.ios).toStrictEqual({
      addExpense: { showBankAccounts: true, excludedCategoryIds: [first, second, third] },
    });

    const fetched = await helpers.getUserSettings({ raw: true });
    expect(fetched.ios).toStrictEqual(patched.ios);

    await helpers.patchUserSettings({ raw: true, patch: { ios: { addExpense: { excludedCategoryIds: [second] } } } });
    const shrunk = await helpers.getUserSettings({ raw: true });
    expect(shrunk.ios).toStrictEqual({ addExpense: { showBankAccounts: true, excludedCategoryIds: [second] } });

    await helpers.patchUserSettings({ raw: true, patch: { ios: { addExpense: { showBankAccounts: false } } } });
    const afterToggle = await helpers.getUserSettings({ raw: true });
    expect(afterToggle.ios).toStrictEqual({ addExpense: { showBankAccounts: false, excludedCategoryIds: [second] } });

    await helpers.patchUserSettings({ raw: true, patch: { ios: { addExpense: { excludedCategoryIds: [] } } } });
    const cleared = await helpers.getUserSettings({ raw: true });
    expect(cleared.ios).toStrictEqual({ addExpense: { showBankAccounts: false, excludedCategoryIds: [] } });
  });

  it('persists, merges and clears the accounts slice', async () => {
    const accountId = generateRandomRecordId();

    const patched = await helpers.patchUserSettings({
      raw: true,
      patch: { accounts: { defaultAccountId: accountId, showArchivedInDropdowns: true } },
    });
    expect(patched.accounts).toStrictEqual({ defaultAccountId: accountId, showArchivedInDropdowns: true });

    const fetched = await helpers.getUserSettings({ raw: true });
    expect(fetched.accounts).toStrictEqual({ defaultAccountId: accountId, showArchivedInDropdowns: true });

    await helpers.patchUserSettings({
      raw: true,
      patch: { accounts: { showArchivedInDropdowns: false } },
    });

    const afterSiblingPatch = await helpers.getUserSettings({ raw: true });
    expect(afterSiblingPatch.accounts).toStrictEqual({ defaultAccountId: accountId, showArchivedInDropdowns: false });

    const cleared = await helpers.patchUserSettings({
      raw: true,
      patch: { accounts: { defaultAccountId: null } },
    });
    expect(cleared.accounts?.defaultAccountId).toBeNull();

    const afterClear = await helpers.getUserSettings({ raw: true });
    expect(afterClear.accounts?.defaultAccountId).toBeNull();
  });

  /**
   * Supertest requests here can share one transaction through CLS
   * (`with-transaction.ts`), so racing writes cannot be asserted for last-write-wins.
   * The race tests below assert only that a losing racer stays below a 500.
   */
  describe('UserSettings — one row per user', () => {
    beforeEach(dropSeededSettingsRow);

    it('keeps exactly one row per user when different create-or-fetch endpoints run sequentially', async () => {
      // Every endpoint below get-or-creates the settings row; a dropped unique
      // `userId` index would leave more than one.
      await helpers.patchUserSettings({ raw: true, patch: { locale: 'uk' } });
      await helpers.updateOnboarding({ raw: true, onboardingState: { isDismissed: true } });
      const settings = await helpers.getUserSettings({ raw: true });
      const onboarding = await helpers.getOnboarding({ raw: true });
      await helpers.patchUserSettings({ raw: true, patch: { includeCreditLimitInStats: true } });

      expect(settings.locale).toBe('uk');
      expect(onboarding.isDismissed).toBe(true);

      const { id: userId } = await helpers.getUserInfo({ raw: true });
      const rowCount = await UserSettings.count({ where: { userId } });

      expect(rowCount).toBe(1);
    });

    it('recovers instead of crashing when a settings patch and an onboarding update race on a fresh user', async () => {
      const [patchRes, onboardingRes] = await Promise.all([
        helpers.patchUserSettings({ patch: { locale: 'uk' } }),
        helpers.updateOnboarding({ onboardingState: { isDismissed: true } }),
      ]);

      // A losing racer adopts the winner's row, so neither request reaches a 500.
      expect(patchRes.statusCode).toBeLessThan(500);
      expect(onboardingRes.statusCode).toBeLessThan(500);

      const settings = await helpers.getUserSettings({ raw: true });
      expect(settings.locale).toBeDefined();
    });

    it('recovers instead of crashing when two settings patches race on a fresh user', async () => {
      const [first, second] = await Promise.all([
        helpers.patchUserSettings({ patch: { locale: 'uk' } }),
        helpers.patchUserSettings({ patch: { includeCreditLimitInStats: true } }),
      ]);

      expect(first.statusCode).toBeLessThan(500);
      expect(second.statusCode).toBeLessThan(500);

      const settings = await helpers.getUserSettings({ raw: true });
      expect(settings.locale).toBeDefined();
    });
  });
});
