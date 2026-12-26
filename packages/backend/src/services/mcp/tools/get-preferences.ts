import { getUserSettings } from '@services/user-settings/get-user-settings';

import { defineTool } from '../define-tool';
import { preferencesForMcp } from './preferences';

export const getPreferencesTool = defineTool({
  name: 'get_preferences',
  toolset: 'core',
  access: 'read',
  description:
    'Read dashboard display and bank sync preferences. Each widget lists its instanceId, placement, configurable options and saved overrides. Missing options use defaults. widgetTypes lists what can be added.',
  run: async ({ userId }) => preferencesForMcp({ settings: await getUserSettings({ userId }) }),
});
