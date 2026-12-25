import { compactUpward, placeWidgets, resizeWidget, sortByPosition } from '@bt/shared/dashboard/place-widgets';
import {
  DEFAULT_DASHBOARD_LAYOUT,
  assignDashboardWidgetIds,
  FIRE_HISTORY_BASELINE_MONTH,
  FIRE_HISTORY_MAX_ENTRIES,
  FIRE_VIEW_KEYS,
  type FireSettings,
} from '@bt/shared/types';
import { normalizeTimezoneOrThrow } from '@common/lib/timezone';
import { t } from '@i18n/index';
import { ConflictError, ValidationError } from '@js/errors';
import { type SettingsPatchSchema, type SettingsSchema, ZodSettingsSchema } from '@models/user-settings.model';
import isEqual from 'lodash/isEqual';
import omit from 'lodash/omit';

import { withTransaction } from '../common/with-transaction';
import { getOrCreateUserSettings } from './get-or-create-user-settings';
import { type RedactedSettingsSchema, redactKeyMaterial } from './redact-key-material';
import { mergeIntoStoredSettings, stripServiceOwnedSlices } from './service-owned-slices';

const withoutViewFields = ({ fire }: { fire: FireSettings | undefined }): FireSettings =>
  omit(fire ?? {}, FIRE_VIEW_KEYS);

/** Upserts the current month's snapshot. A change to view fields alone records nothing. */
const recordFireHistory = ({
  stored,
  merged,
}: {
  stored: SettingsSchema;
  merged: SettingsSchema;
}): SettingsSchema['fireHistory'] => {
  const previousFire = withoutViewFields({ fire: stored.fire });
  const nextFire = withoutViewFields({ fire: merged.fire });
  if (isEqual(previousFire, nextFire)) return stored.fireHistory;

  const month = new Date().toISOString().slice(0, 7);
  const history = stored.fireHistory?.length
    ? [...stored.fireHistory]
    : [{ month: FIRE_HISTORY_BASELINE_MONTH, fire: previousFire }];
  if (history.at(-1)?.month === month) history.pop();
  history.push({ month, fire: nextFire });

  return history.slice(-FIRE_HISTORY_MAX_ENTRIES);
};

/**
 * Applies a partial settings update: only keys present in `patch` change. Prefer it over the
 * full update endpoint, which sends the whole object and loses concurrent writes from other
 * tabs.
 *
 * `projectionPlans` is replaced whole, so a patch that carries it must also pass the plans it was
 * based on as `expectedProjectionPlans`. If they are missing or differ from the stored plans,
 * nothing is written and the call fails with a 409.
 */
export const patchUserSettings = withTransaction(
  async ({
    userId,
    patch,
    widget,
    expectedProjectionPlans,
  }: {
    userId: number;
    patch: SettingsPatchSchema;
    widget?: { widgetId: string; instanceId: string; config: Record<string, unknown> };
    expectedProjectionPlans?: SettingsPatchSchema['projectionPlans'];
  }): Promise<RedactedSettingsSchema> => {
    const safePatch = stripServiceOwnedSlices({ settings: patch });

    if (safePatch.timezone !== undefined) {
      safePatch.timezone = await normalizeTimezoneOrThrow({ zone: safePatch.timezone });
    }

    // Ensure the row exists (race-safe), then serialize the read-modify-write:
    // FOR UPDATE when it already existed, or exclusive-by-being-uncommitted
    // (guarded by the unique index) when this call inserted it. A bare FOR
    // UPDATE can't help the first write for a fresh user — no row to lock yet.
    const [existing] = await getOrCreateUserSettings({ userId });

    if (safePatch.projectionPlans && !isEqual(expectedProjectionPlans, existing.settings.projectionPlans ?? [])) {
      throw new ConflictError({ message: t({ key: 'userSettings.projectionPlansChanged' }) });
    }

    const merged = mergeIntoStoredSettings({ stored: existing.settings, incoming: safePatch });

    // The web client sends compacted positions. A preferences-only patch has no layout attached.
    if (
      safePatch.dashboard?.freePlacement === false &&
      !safePatch.dashboard.widgets &&
      existing.settings.dashboard?.freePlacement &&
      merged.dashboard?.widgets?.length
    ) {
      const widgets = assignDashboardWidgetIds({ widgets: merged.dashboard.widgets });
      merged.dashboard.widgets = compactUpward({ widgets: placeWidgets({ widgets }) });
    }

    // Widget arrays replace the entire layout. Merge into the instance under the row lock so
    // an assistant editing one chart cannot overwrite another change made since its last read.
    if (widget) {
      const widgets: NonNullable<SettingsSchema['dashboard']>['widgets'] = merged.dashboard?.widgets?.length
        ? merged.dashboard.widgets
        : DEFAULT_DASHBOARD_LAYOUT;
      const target = widgets.find((w) => w.id === widget.instanceId && w.widgetId === widget.widgetId);
      if (!target) throw new ValidationError({ message: 'Widget instance is not on this dashboard.' });

      // A move is a one-time command. Never persist it as a preference that could undo a drag.
      const { moveToTop, ...config } = widget.config;
      const updated = widgets.map((item) =>
        item === target && Object.keys(config).length ? { ...item, config: { ...item.config, ...config } } : item,
      );
      if (moveToTop === true) {
        const placed = placeWidgets({ widgets: assignDashboardWidgetIds({ widgets: updated }) });
        const { w, h } = placed.find((item) => item.id === target.id)!;
        const moved = resizeWidget({
          widgets: placed,
          id: widget.instanceId,
          rect: { x: 0, y: 0, w, h },
          stackUpward: !merged.dashboard?.freePlacement,
        });
        merged.dashboard = { ...merged.dashboard, widgets: sortByPosition({ widgets: moved }) };
      } else {
        merged.dashboard = { ...merged.dashboard, widgets: updated };
      }
    }

    const fireHistory = safePatch.fire ? recordFireHistory({ stored: existing.settings, merged }) : merged.fireHistory;

    // `fire` and `fireHistory` skip re-validation: the patched part is already validated, and a
    // stored value that fails a later-tightened limit must not break unrelated PATCHes.
    const parsed = ZodSettingsSchema.safeParse({ ...merged, fire: undefined, fireHistory: undefined });
    if (!parsed.success) {
      throw new ValidationError({
        message: 'Patched settings do not match the settings schema',
        details: { issues: parsed.error.issues },
      });
    }

    existing.settings = { ...parsed.data, fire: merged.fire, fireHistory };
    existing.changed('settings', true);
    await existing.save();

    return redactKeyMaterial({ settings: existing.settings });
  },
);
