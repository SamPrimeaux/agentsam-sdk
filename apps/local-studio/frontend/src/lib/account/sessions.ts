import type { SettingsAccountSession } from "@inneranimalmedia/agentsam-settings/contracts";

/** A session as the identity API sends it. */
export type ApiSession = {
  id: string; type: string; provider: string | null; current: boolean;
  device?: string | null; browser?: string | null; device_name?: string | null;
  created_at: string | number | null; last_active_at: string | number | null; expires_at: string | number | null;
};

/** Unix seconds from either stored form: an epoch number or a UTC date string. */
function unixSeconds(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  if (Number.isFinite(Number(value))) return Number(value);
  const text = String(value);
  const parsed = Date.parse(/^\d{4}-\d{2}-\d{2} [\d:.]+$/.test(text) ? text.replace(" ", "T") + "Z" : text);
  return Number.isNaN(parsed) ? null : Math.floor(parsed / 1000);
}

export function accountSession(row: ApiSession): SettingsAccountSession {
  return {
    id: row.id, type: row.type, provider: row.provider ?? "", current: row.current === true,
    device: row.device ?? null, browser: row.browser ?? null, deviceName: row.device_name ?? null,
    createdAt: unixSeconds(row.created_at), lastActiveAt: unixSeconds(row.last_active_at), expiresAt: unixSeconds(row.expires_at),
  };
}
