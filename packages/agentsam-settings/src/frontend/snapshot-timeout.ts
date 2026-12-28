import type { SettingsHost, SettingsSnapshot } from "../contracts/index";

/**
 * Time-box a settings snapshot request. A hung host promise must surface the
 * error + Retry path instead of leaving "Loading settings…" on screen forever.
 */
export const SETTINGS_SNAPSHOT_TIMEOUT_MS = 20_000;

export function snapshotSettingsWithTimeout(
  host: SettingsHost,
  timeoutMs: number = SETTINGS_SNAPSHOT_TIMEOUT_MS,
): Promise<SettingsSnapshot> {
  return settingsReadWithTimeout(() => host.snapshot(), timeoutMs, "settings_snapshot_timeout");
}

/** Account-specific reads must fail independently of unrelated settings inventory. */
export function settingsReadWithTimeout<T>(
  read: () => Promise<T>,
  timeoutMs = SETTINGS_SNAPSHOT_TIMEOUT_MS,
  errorCode = "settings_read_timeout",
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error(errorCode)), timeoutMs);
  });
  return Promise.race([Promise.resolve().then(read), timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}
