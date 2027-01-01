/**
 * Self-service account contract. Hosts implement these against the identity
 * package's /api/account routes (or an equivalent authority); the package never
 * reads identity tables or fixtures directly.
 */
export type SettingsAccountProfile = {
  id: string;
  email: string;
  displayName: string | null;
  avatarUrl: string | null;
  avatarSource?: "photo" | "companion" | "active-companion" | null;
  avatarCompanionId?: string | null;
  profilePhotoUrl?: string | null;
  timezone: string | null;
  notificationEmail: string | null;
  createdAt: number | null;
};

export type SettingsAccountProfilePatch = Partial<
  Pick<SettingsAccountProfile, "displayName" | "avatarUrl" | "avatarSource" | "avatarCompanionId" | "profilePhotoUrl" | "timezone" | "notificationEmail">
>;

export type SettingsAccountAvatarOption = {
  id: string;
  name: string;
  animal: string;
  avatarUrl: string;
};

export type SettingsBackupCodeStatus = {
  total: number;
  remaining: number;
  generatedAt: number | null;
};

export type SettingsAccountOverview = {
  profile: SettingsAccountProfile;
  security: {
    hasPassword: boolean;
    backupCodes: SettingsBackupCodeStatus;
    activeSessions: number;
    emailVerified?: boolean;
    twoFactor?: boolean;
  };
  capabilities: {
    canManageCompany: boolean;
    passwordReset: boolean;
    activeCompanionAvatar?: boolean;
  };
};

export type SettingsAccountSession = {
  id: string;
  type: string;
  provider: string;
  /** Coarse device and browser names, when the host knows them. */
  device?: string | null;
  browser?: string | null;
  deviceName?: string | null;
  createdAt: number | null;
  lastActiveAt: number | null;
  expiresAt: number | null;
  current: boolean;
};

export type SettingsPasswordChange = {
  currentPassword?: string;
  password: string;
  confirmPassword: string;
};

export type SettingsTeam = {
  /** Roles the signed-in user may invite; empty means they cannot invite. */
  roles: string[];
  members: Array<{ email: string; name: string | null; role: string }>;
  invitations: Array<{ id: string; email: string; role: string; expiresAt: number }>;
};

export interface SettingsAccountHost {
  /** Optional: hosts without email two-factor or teams simply omit these. */
  startTwoFactor?(): Promise<void>;
  confirmTwoFactor?(code: string): Promise<void>;
  disableTwoFactor?(currentPassword: string): Promise<void>;
  readTeam?(): Promise<SettingsTeam>;
  inviteTeamMember?(email: string, role: string): Promise<void>;
  revokeTeamInvitation?(id: string): Promise<void>;
  readAccount(): Promise<SettingsAccountOverview>;
  updateAccountProfile(patch: SettingsAccountProfilePatch): Promise<SettingsAccountProfile>;
  changeAccountEmail(email: string, currentPassword: string): Promise<SettingsAccountProfile>;
  uploadAccountAvatar(file: File): Promise<string>;
  listAvatarCompanions(): Promise<SettingsAccountAvatarOption[]>;
  changePassword(input: SettingsPasswordChange): Promise<void>;
  listAccountSessions(): Promise<SettingsAccountSession[]>;
  revokeAccountSession(id: string): Promise<void>;
  revokeOtherAccountSessions(): Promise<number>;
  /** Returns the plaintext codes exactly once; they are never readable again. */
  regenerateBackupCodes(currentPassword?: string): Promise<{ codes: string[]; status: SettingsBackupCodeStatus }>;
  signOut(): Promise<void>;
}
