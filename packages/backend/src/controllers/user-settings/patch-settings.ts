import { createController } from '@controllers/helpers/controller-factory';
import { ZodSettingsPatchSchema } from '@models/user-settings.model';
import * as userSettingsService from '@services/user-settings/patch-settings';
import { z } from 'zod';

const schema = z.object({
  body: ZodSettingsPatchSchema.extend({
    /** The plans the client based its `projectionPlans` on. Compared with the stored ones, never saved. */
    expectedProjectionPlans: ZodSettingsPatchSchema.shape.projectionPlans,
  }),
});

export default createController(schema, async ({ user, body }) => {
  const { id: userId } = user;
  const { expectedProjectionPlans, ...patch } = body;

  const data = await userSettingsService.patchUserSettings({
    userId,
    patch,
    expectedProjectionPlans,
  });

  return { data };
});
