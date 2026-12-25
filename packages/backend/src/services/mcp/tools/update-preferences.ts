import { patchUserSettings } from '@services/user-settings/patch-settings';

import { defineTool } from '../define-tool';
import { preferenceInput, preferencesForMcp } from './preferences';

export const updatePreferencesTool = defineTool({
  name: 'update_preferences',
  toolset: 'core',
  access: 'write',
  description:
    'Patch display or bank sync. Use widgetId, instanceId and configurable options from get_preferences for partial config edits. Set widget.config.moveToTop to true to move it to the top left once. forceIncludeScheduled overrides individual planned and recurring toggles except on Spending pace. Returns updated preferences.',
  input: preferenceInput,
  run: async ({ userId, args }) => {
    const { widget, ...patch } = args;
    if (!widget && !Object.keys(patch).length) throw new Error('Supply at least one preference to change.');
    const settings = await patchUserSettings({ userId, patch, widget });
    return preferencesForMcp({ settings });
  },
});
