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
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<SettingsSnapshot>((_, reject) => {
    timer = setTimeout(() => reject(new Error("settings_snapshot_timeout")), timeoutMs);
  });
  return Promise.race([host.snapshot(), timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}
