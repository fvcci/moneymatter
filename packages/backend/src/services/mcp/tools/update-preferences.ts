import { patchUserSettings } from '@services/user-settings/patch-settings';

import { defineTool } from '../define-tool';
import { preferenceInput, preferencesForMcp } from './preferences';

export const updatePreferencesTool = defineTool({
  name: 'update_preferences',
  toolset: 'core',
  access: 'write',
  description:
    'Patch display or bank sync. Edit one widget per call with widget or addWidget, using ids, options, widgetTypes and layoutRules from get_preferences. forceIncludeScheduled overrides individual planned and recurring toggles except on Spending pace. Returns updated preferences.',
  input: preferenceInput,
  run: async ({ userId, args }) => {
    const { widget, addWidget, ...patch } = args;
    if (!widget && !addWidget && !Object.keys(patch).length) {
      throw new Error('Supply at least one preference to change.');
    }
    if (widget && addWidget) throw new Error('Supply widget or addWidget, not both.');
    const settings = await patchUserSettings({ userId, patch, widget, addWidget });
    return preferencesForMcp({ settings });
  },
});
