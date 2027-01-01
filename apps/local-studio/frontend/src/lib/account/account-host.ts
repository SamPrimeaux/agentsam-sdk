import type {
  SettingsAccountHost,
  SettingsAccountAvatarOption,
  SettingsAccountOverview,
  SettingsAccountProfile,
  SettingsBackupCodeStatus,
  SettingsTeam,
} from "@inneranimalmedia/agentsam-settings/contracts";
import { INNERANIMAL_COMPANIONS } from "../../../agentsam/companions.ts";
import { accountSession, type ApiSession } from "./sessions.ts";

/**
 * Settings account authority for the web host: the identity package's
 * /api/account and /api/auth routes on this origin, using the session cookie.
 */
function notifyAccountProfileChanged() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event("agentsam:account-profile-changed"));
}

async function accountRequest<T extends { ok?: boolean; error?: string }>(
  path: string,
  method: "GET" | "POST" | "PATCH" | "DELETE" = "GET",
  body?: unknown,
): Promise<T> {
  const response = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: { accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = (await response.json().catch(() => ({ ok: false, error: "invalid_response" }))) as T;
  if (!response.ok || payload.ok !== true) throw new Error(payload.error || `request_failed_${response.status}`);
  return payload;
}

async function resolveAccountAvatar(profile: SettingsAccountProfile): Promise<SettingsAccountProfile> {
  if (profile.avatarSource !== "active-companion") return profile;
  const appearance = await accountRequest<{ ok?: boolean; follows_active?: boolean; companion_url?: string | null }>(
    "/api/settings/account-avatar",
  ).catch(() => null);
  return { ...profile, avatarUrl: (appearance?.follows_active ? appearance.companion_url : null) || profile.profilePhotoUrl || null };
}

export const studioAccountHost: SettingsAccountHost = {
  async readAccount() {
    const { account } = await accountRequest<{ ok: boolean; account: SettingsAccountOverview }>("/api/account");
    return {
      ...account,
      capabilities: { ...account.capabilities, activeCompanionAvatar: true },
      profile: await resolveAccountAvatar(account.profile),
    };
  },
  async updateAccountProfile(patch) {
    const profile = (await accountRequest<{ ok: boolean; profile: SettingsAccountProfile }>("/api/account/profile", "PATCH", patch)).profile;
    notifyAccountProfileChanged();
    return resolveAccountAvatar(profile);
  },
  async changeAccountEmail(email, currentPassword) {
    const profile = (await accountRequest<{ ok: boolean; profile: SettingsAccountProfile }>("/api/account/email", "POST", {
      email,
      current_password: currentPassword,
    })).profile;
    notifyAccountProfileChanged();
    return resolveAccountAvatar(profile);
  },
  async uploadAccountAvatar(file) {
    const form = new FormData();
    form.append("avatar", file, file.name || "profile-image");
    const response = await fetch("/api/settings/account-avatar", {
      method: "POST",
      credentials: "same-origin",
      body: form,
    });
    const payload = await response.json().catch(() => ({ ok: false, error: "invalid_response" })) as { ok?: boolean; error?: string; avatar_url?: string };
    if (!response.ok || payload.ok !== true || !payload.avatar_url) throw new Error(payload.error || `request_failed_${response.status}`);
    notifyAccountProfileChanged();
    return payload.avatar_url;
  },
  async listAvatarCompanions(): Promise<SettingsAccountAvatarOption[]> {
    const response = await fetch("/api/settings/companions", { credentials: "same-origin", headers: { accept: "application/json" } });
    const payload = await response.json().catch(() => ({ ok: false, error: "invalid_response" })) as {
      ok?: boolean;
      error?: string;
      settings?: { customCompanions?: Array<{ id: string; name: string; animal: string; imageUrl: string | null }> };
    };
    if (!response.ok || payload.ok !== true || !payload.settings) throw new Error(payload.error || `request_failed_${response.status}`);
    const builtIn = INNERANIMAL_COMPANIONS
      .filter(item => item.selectable && Boolean(item.avatarUrl))
      .map(item => ({ id: item.id, name: item.name, animal: item.animal, avatarUrl: item.avatarUrl! }));
    const custom = (payload.settings.customCompanions || [])
      .filter(item => Boolean(item.id && item.name && item.imageUrl))
      .map(item => ({ id: item.id, name: item.name, animal: item.animal || "Companion", avatarUrl: item.imageUrl! }));
    return [...builtIn, ...custom];
  },
  async changePassword({ currentPassword, password, confirmPassword }) {
    await accountRequest("/api/auth/password", "POST", {
      current_password: currentPassword,
      password,
      confirm_password: confirmPassword,
    });
  },
  async listAccountSessions() {
    const { sessions } = await accountRequest<{ ok: boolean; sessions: ApiSession[] }>("/api/account/sessions");
    return sessions.map(accountSession);
  },
  async revokeAccountSession(id) {
    await accountRequest(`/api/account/sessions/${encodeURIComponent(id)}`, "DELETE");
  },
  async revokeOtherAccountSessions() {
    return (await accountRequest<{ ok: boolean; revoked: number }>("/api/account/sessions/revoke-others", "POST")).revoked;
  },
  async regenerateBackupCodes(currentPassword) {
    const result = await accountRequest<{ ok: boolean; codes: string[]; backupCodes: SettingsBackupCodeStatus }>(
      "/api/account/backup-codes", "POST", currentPassword ? { current_password: currentPassword } : {},
    );
    return { codes: result.codes, status: result.backupCodes };
  },
  async startTwoFactor() {
    await accountRequest("/api/account/two-factor/request", "POST", {});
  },
  async confirmTwoFactor(code) {
    await accountRequest("/api/account/two-factor/confirm", "POST", { code });
  },
  async disableTwoFactor(currentPassword) {
    await accountRequest("/api/account/two-factor/disable", "POST", { current_password: currentPassword });
  },
  async readTeam() {
    return accountRequest<SettingsTeam & { ok: boolean }>("/api/account/invitations");
  },
  async inviteTeamMember(email, role) {
    await accountRequest("/api/account/invitations", "POST", { email, role });
  },
  async revokeTeamInvitation(id) {
    await accountRequest(`/api/account/invitations/${encodeURIComponent(id)}`, "DELETE", {});
  },
  async signOut() {
    await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" }).catch(() => null);
    window.location.assign("/auth/login");
  },
};
