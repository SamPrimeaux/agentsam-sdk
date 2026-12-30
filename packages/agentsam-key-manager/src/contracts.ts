export type CredentialKind = "account" | "service" | "provider";

export type SettingsCredential = {
  id: string;
  name: string;
  kind: CredentialKind;
  provider?: string;
  accountId?: string;
  monthlySpendUsd?: number | null;
  observedUsage?: {
    status: "partial" | "unavailable";
    source: string;
    reservations: number | null;
    observations: number | null;
    reservedUnits: number | null;
    observedUnits: number | null;
    periodStartUnix: number | null;
    periodEndUnix: number | null;
  };
  status: "active" | "revoked" | "expired";
  trackingId: string;
  secretPreview: string;
  created: string;
  expires: string;
  lastUsed: string;
  createdBy: string;
  permissions: string;
  monthlySpend: string;
  /** Safe projections from agentsam_api_credentials; never contains the plaintext key. */
  prefix?: string;
  env?: string;
  authorityType?: "delegated" | "service";
  clientType?: "cli" | "ci" | "agent" | "integration";
  subjectType?: "account" | "repo" | "instance" | "connection";
  subjectId?: string;
  mintedBy?: string;
  scopes?: string[];
  createdAtUnix?: number;
  expiresAtUnix?: number | null;
  lastUsedAtUnix?: number | null;
  rotatedFrom?: string | null;
};

export type SettingsSecret = {
  id: string;
  name: string;
  service: string;
  type: "api_key" | "password" | "token" | "credential" | "certificate" | "custom";
  description?: string | null;
  isActive: boolean;
  expiresAt?: number | null;
  lastUsedAt?: number | null;
  usageCount: number | null;
  kind?: string;
  cryptoFormat?: string | null;
  validationStatus?: string | null;
  validatedAt?: number | null;
  isDefaultConnection?: boolean;
  createdAt?: number;
  updatedAt?: number;
  last4?: string | null;
};

export type SettingsSecretInput = {
  service: string;
  name: string;
  value: string;
  type: SettingsSecret["type"];
  description?: string;
};

export type SettingsService = {
  serviceName: string;
  label: string;
  kind: string;
  description?: string | null;
  credentialType: SettingsSecret["type"];
  credentialFields: Array<{ key: string; label: string; type?: string; required?: boolean }>;
  capabilities: string[];
  metadata: Record<string, unknown>;
  isActive: boolean;
  isSystem: boolean;
  /** Explicit host evidence that this registry entry accepts vault credentials. */
  credentialEligible?: boolean;
  sortPriority: number;
};

export type SettingsServiceRegistry = {
  services: SettingsService[];
  canManage: boolean;
};

export type SettingsPermissionOption = {
  key: string;
  domain: string;
  verb: string;
  description: string;
  mutating: boolean;
  serviceSupported: boolean;
};

export type SettingsMintInput = {
  kind: Exclude<CredentialKind, "provider">;
  name: string;
  expiration: "never" | "1 day" | "7 days" | "30 days" | "90 days" | "1 year" | "custom";
  expiresAtUnix?: number;
  access: "all" | "read-only" | "custom";
  scopes?: string[];
  clientType?: "cli" | "ci" | "agent" | "integration";
  subjectType?: "account" | "repo" | "instance" | "connection";
  subjectId?: string;
};

export type SettingsMintResult = {
  credential: SettingsCredential;
  secretOnce: string;
  env: string;
};


/** Account-owned resource identifiers; never infer one from another surface. */
export type SettingsCredentialSubject = { type: "account" | "repo" | "instance" | "connection"; id: string; label: string };
export type SettingsCredentialAccess = {
  role: string | null;
  canView: boolean;
  canCreate: boolean;
  canRotate: boolean;
  canRevoke: boolean;
  canViewUsage: boolean;
  spendControlsSupported: boolean;
  subjectTypes: SettingsCredentialSubject["type"][];
};
export type SettingsVaultDiagnostic = { id: string; status: string; format: string; expired: boolean };
export type KeyManagerHost = {
  listCredentials?(): Promise<SettingsCredential[]>;
  listCredentialAccess?(): Promise<SettingsCredentialAccess>;
  listCredentialSubjects?(): Promise<SettingsCredentialSubject[]>;
  listPermissionOptions?(): Promise<SettingsPermissionOption[]>;
  mintCredential?(input: SettingsMintInput): Promise<SettingsMintResult>;
  rotateCredential?(id: string): Promise<SettingsMintResult>;
  revokeCredential?(id: string): Promise<void>;
  listSecrets?(): Promise<SettingsSecret[]>;
  createSecret?(input: SettingsSecretInput): Promise<void>;
  revokeSecret?(id: string): Promise<void>;
  listServices?(): Promise<SettingsServiceRegistry>;
  listVaultDiagnostics?(): Promise<SettingsVaultDiagnostic[]>;
  verifySecret?(id: string): Promise<void>;
  selectProviderConnection?(service: string, id: string, input?: { fromEmail?: string; inboundWebhookSecret?: string; outboundWebhookSecret?: string }): Promise<void>;
};
