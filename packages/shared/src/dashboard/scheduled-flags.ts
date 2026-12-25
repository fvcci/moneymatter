/** A missing or non-boolean stored value reads as `defaultValue`. */
export const readWidgetConfigFlag = ({
  config,
  key,
  defaultValue,
}: {
  config: Record<string, unknown> | undefined;
  key: string;
  defaultValue: boolean;
}): boolean => {
  const value = config?.[key];
  return typeof value === 'boolean' ? value : defaultValue;
};

/**
 * Older Latest records configs store the recurring flag as `includeScheduled`, sometimes as the
 * string `'false'`; `includeRecurring` wins once it is saved.
 */
export const readIncludeRecurring = ({
  config,
  defaultValue,
}: {
  config: Record<string, unknown> | undefined;
  defaultValue: boolean;
}): boolean => {
  const value = config?.includeRecurring ?? config?.includeScheduled;
  if (typeof value === 'boolean') return value;
  if (value === 'false') return false;
  if (value === 'true') return true;
  return defaultValue;
};

export const readScheduledFlags = ({
  config,
  isForcedGlobally,
  plannedDefault,
  recurringDefault,
}: {
  config: Record<string, unknown> | undefined;
  isForcedGlobally: boolean;
  plannedDefault: boolean;
  recurringDefault: boolean;
}): { includePlanned: boolean; includeRecurring: boolean } =>
  isForcedGlobally
    ? { includePlanned: true, includeRecurring: true }
    : {
        includePlanned: readWidgetConfigFlag({ config, key: 'includePlanned', defaultValue: plannedDefault }),
        includeRecurring: readIncludeRecurring({ config, defaultValue: recurringDefault }),
      };
