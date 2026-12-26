import { afterEach, describe, expect, it } from '@jest/globals';
import * as helpers from '@tests/helpers';
import * as mcpHelpers from '@tests/helpers/mcp';
import { createHash, randomUUID } from 'node:crypto';

interface Preferences {
  dashboard: {
    widgetTypes: { widgetId: string; canAdd: boolean }[];
    widgets: { widgetId: string; instanceId: string; config: object; placement?: object }[];
  };
}

const call = async ({ token, name, args }: { token: string; name: string; args?: Record<string, unknown> }) => {
  const { result } = mcpHelpers.readMcpMessage({ res: await mcpHelpers.callMcpTool({ token, name, args }) });
  const { content, isError } = result as { content: { text: string }[]; isError?: boolean };
  return { isError: isError === true, text: content[0]!.text };
};

const parse = ({ text }: { text: string }) => JSON.parse(text) as Preferences;
const layoutOf = ({ text }: { text: string }) =>
  parse({ text }).dashboard.widgets.map(({ instanceId, placement }) => ({ instanceId, ...placement }));
const storedWidgets = async () => (await helpers.getUserSettings({ raw: true })).dashboard?.widgets;

describe('dashboard widgets over /mcp', () => {
  afterEach(async () => {
    await mcpHelpers.cleanupTestOAuthData();
  });

  it('adds, resizes, moves and removes widgets for the token’s user only, keeping hidden config', async () => {
    const token = await mcpHelpers.createTestMcpBearerToken({ scopes: ['finance:read', 'finance:write'] });
    const update = (args: Record<string, unknown>) => call({ token, name: 'update_preferences', args });

    // A second user with their own layout, which none of the edits below may touch.
    const second = await helpers.signUpSecondUser();
    const { authUserId } = await helpers.findAppUserByEmail({ email: second.email });
    const secondToken = randomUUID();
    await mcpHelpers.createTestOAuthAccessToken({
      id: `test-access-token-${secondToken}`,
      token: createHash('sha256').update(secondToken).digest('base64url'),
      userId: authUserId,
      scopes: JSON.stringify(['finance:read', 'finance:write']),
    });
    const added = await call({
      token: secondToken,
      name: 'update_preferences',
      args: { addWidget: { widgetId: 'trackers' } },
    });
    expect(added.isError).toBe(false);
    const secondBefore = await helpers.asUser({ cookies: second.cookies, fn: storedWidgets });
    expect(secondBefore).toHaveLength(5);

    // Never saved: the default dashboard, and every type is discoverable.
    const initial = await call({ token, name: 'get_preferences' });
    expect(parse(initial).dashboard.widgetTypes).toHaveLength(18);
    expect(parse(initial).dashboard.widgets).toHaveLength(4);

    const accounts = { widgetId: 'cash-accounts', id: 'cash-accounts', x: 0, y: 0, w: 8, h: 6 };
    const config = { hiddenAccountIds: ['hidden-account'] };
    await helpers.patchUserSettings({ patch: { dashboard: { widgets: [{ ...accounts, config }] } }, raw: true });

    const withBudget = await update({ addWidget: { widgetId: 'budget', placement: { w: 8 } } });
    expect(layoutOf(withBudget)).toEqual([
      { instanceId: 'cash-accounts', x: 0, y: 0, w: 8, h: 6 },
      { instanceId: 'budget', x: 0, y: 6, w: 8, h: 6 },
    ]);
    expect(withBudget.text).not.toContain('hidden-account');

    const instance = { widgetId: 'cash-accounts', instanceId: 'cash-accounts' };
    await update({ widget: { ...instance, placement: { h: 8 } } });
    const moved = await update({ widget: { ...instance, placement: { y: 6 } } });
    const movedLayout = [
      { instanceId: 'budget', x: 0, y: 0, w: 8, h: 6 },
      { instanceId: 'cash-accounts', x: 0, y: 6, w: 8, h: 8 },
    ];
    expect(layoutOf(moved)).toEqual(movedLayout);
    expect(layoutOf(await call({ token, name: 'get_preferences' }))).toEqual(movedLayout);
    expect(await storedWidgets()).toEqual([
      { widgetId: 'budget', id: 'budget', x: 0, y: 0, w: 8, h: 6 },
      { ...accounts, y: 6, h: 8, config },
    ]);

    // Rejected edits leave the saved layout alone.
    const beforeErrors = await storedWidgets();
    for (const args of [
      { addWidget: { widgetId: 'budget' } },
      { widget: { ...instance, placement: { x: 6 } } },
      { widget: { widgetId: 'trackers', instanceId: 'trackers', remove: true } },
    ]) {
      expect((await update(args)).isError).toBe(true);
    }
    const readOnly = await mcpHelpers.createTestMcpBearerToken({ scopes: ['finance:read'] });
    const denied = await call({
      token: readOnly,
      name: 'update_preferences',
      args: { widget: { ...instance, remove: true } },
    });
    expect(denied.isError).toBe(true);
    expect(await storedWidgets()).toEqual(beforeErrors);

    const removed = await update({ widget: { widgetId: 'budget', instanceId: 'budget', remove: true } });
    expect(layoutOf(removed)).toEqual([{ instanceId: 'cash-accounts', x: 0, y: 0, w: 8, h: 8 }]);
    expect((await update({ widget: { ...instance, remove: true } })).isError).toBe(true);
    expect(await storedWidgets()).toEqual([{ ...accounts, h: 8, config }]);

    expect(await helpers.asUser({ cookies: second.cookies, fn: storedWidgets })).toEqual(secondBefore);
  });
});
