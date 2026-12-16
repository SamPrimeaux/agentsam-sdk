/** Bound client-side Settings chunk loading so a stalled import becomes retryable. */
export const SETTINGS_PAGE_LOAD_TIMEOUT_MS = 15_000;

/**
 * @template T
 * @param {() => Promise<T>} load
 * @param {number} [timeoutMs]
 * @returns {Promise<T>}
 */
export function loadSettingsPageModule(load, timeoutMs = SETTINGS_PAGE_LOAD_TIMEOUT_MS) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timeoutId;
  /** @type {Promise<never>} */
  const timeout = new Promise((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error("settings_page_load_timeout")), timeoutMs);
  });
  return Promise.race([Promise.resolve().then(load), timeout]).finally(() => {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
  });
}
