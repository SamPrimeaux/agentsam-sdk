import type { AgentSamWidgetProvider, AgentSamWidgetProviderData } from "@inneranimalmedia/agentsam-contracts/widgets";
export type { SettingsBillingSnapshot, SettingsBillingInvoice, SettingsBillingPlan } from "./billing";
export { normalizeBillingApi, safeBillingUrl, BILLING_NOT_CONFIGURED } from "./billing";
export { AGENTSAM_PLANS, AGENTSAM_TOKEN_TOPUPS, AGENTSAM_TRIAL, AI_USAGE_MARKUP_PERCENT, CHECKOUT_LIVE, type AgentsamPlan } from "./plans";
export { normalizeVerifiedToolUsage } from "./tool-usage";

export type SettingsUnitId =
  | "general"
  | "agents"
  | "customize"
  | "design"
  | "git-prs"
  | "codebase"
  | "connections"
  | "network"
  | "runtime"
  | "operations"
  | "themes"
  | "storage"
  | "keys"
  | "usage"
  | "notifications"
  | "docs";

export type SettingsIconKey =
  | "settings"
  | "bot"
  | "sliders"
  | "palette"
  | "git"
  | "code"
  | "network"
  | "connections"
  | "runtime"
  | "webhook"
  | "theme"
  | "storage"
  | "key"
  | "usage"
  | "bell"
  | "docs";

export type SettingsViewDefinition = {
  id: string;
  label: string;
};

export type SettingsUnitDefinition = {
  id: SettingsUnitId;
  label: string;
  description: string;
  icon: SettingsIconKey;
  /** Optional navigation group used by the shared Settings shell. */
  group?: string;
  views?: SettingsViewDefinition[];
};

export type SettingsBreadcrumb = {
  label: string;
  onClick?: () => void;
};

export type SettingsManifest = {
  productName: string;
  units: SettingsUnitDefinition[];
};

export type HealthState = "healthy" | "attention" | "blocked" | "unknown";

export type SettingsCapability = {
  id: string;
  available: boolean;
  reason?: string;
};

export type SettingsCapabilities = {
  host: string;
  capabilities: SettingsCapability[];
};

export type CredentialKind = "account" | "service" | "provider";

export type SettingsCredential = {
  id: string;
  name: string;
  kind: CredentialKind;
  provider?: string;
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
  usageCount: number;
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
  sortPriority: number;
};

export type SettingsServiceRegistry = {
  services: SettingsService[];
  canManage: boolean;
};

export type SettingsAgent = {
  environment?: SettingsAgentEnvironment | null;
  vaultId?: string | null;
  id: string;
  name: string;
  role: string;
  model: string;
  status: HealthState;
  detail: string;
  slug?: string;
  description?: string;
  instructions?: string;
  modelId?: string;
  allowedTools?: string[];
  workspaceId?: string;
  active?: boolean;
  readOnly?: boolean;
  template?: boolean;
  runInBackground?: boolean;
  sandboxMode?: "read-only" | "workspace-write";
  reasoningEffort?: string;
  maxConcurrentThreads?: number;
  updatedAt?: string;
};
export type SettingsAgentCompanion = { id:string; name:string; portraitUrl:string; description?:string; capabilities?:string[] };
export type SettingsAgentIdentity = {
  appearance:{companionId:string|null;avatarDataUrl:string|null};
  mail:{id:string;address:string;senderName:string;status:string;domainId:string}|null;
  domains:{id:string;domain:string;canSend:boolean;canReceive:boolean}[];
};
export type SettingsAgentDraft = {
  name: string;slug: string;description: string;instructions: string;
  modelId: string;allowedTools: string[];runInBackground: boolean;
  sandboxMode: "read-only" | "workspace-write";
  reasoningEffort: string;
  maxConcurrentThreads: number;active: boolean;
};
export type SettingsGeneralPreferences = {
  openLastProject:boolean;
  showRuntimeReceipts:boolean;
  commandVisibility?: Record<string, boolean>;
};

export type SettingsAgentPolicy = {
  approvalMode?: "ask" | "auto" | "custom";networkEnabled?: boolean;mcpEnabled?: boolean;
  allowSubagentSpawn: boolean;allowFanoutExecution: boolean;
  maxSpawnDepth: number;
  externalFileProtection?: boolean;fileDeletionProtection?: boolean;
  mcpToolsProtection?: boolean;ignoreSymlinks?: boolean;canRunPty?: boolean;
  /** US dollars; null means no limit. */
  maxCostPerCallUsd?: number | null;maxCostPerSessionUsd?: number | null;
};

export type SettingsModel = {
  id: string;
  modelId?: string;
  name: string;
  provider: string;
  tier: string;
  context: string;
  status: HealthState;
  enabled: boolean;
  source?: string | null;
  selected?: boolean;
  verifiedAt?: string | null;
  /** Verified for this model, not a global Settings preset. */
  reasoningEfforts?: readonly string[];
  credentialId?: string | null;
  credentialName?: string | null;
  credentialLast4?: string | null;
  availabilityStatus?: string;
  eligibilityReason?: string | null;
  visible?: boolean;
};

export type SettingsCatalogItem = {
  id: string;
  name: string;
  subtitle: string;
  status: HealthState;
  meta?: string;
  /** Account-owned instruction body, not a generated template. */
  content?: string;
  trigger?: string;
  /** Undefined means the registry has no on/off state for this item. */
  enabled?: boolean;
  /** The host refuses edits and deletes for this item. */
  readOnly?: boolean;
  /** Rules: when the rule is applied, and the comma-separated file patterns it targets. */
  applyMode?: string;
  globs?: string;
  group?: string;
  shortcut?: string;
  paletteEligible?: boolean;
  provider?: string;
  eventType?: string;
  handlerType?: string;
  runCount?: number;
  lastStatus?: string;
  lastRunAt?: string | number | null;
};

/**
 * What the signed-in account may do in one Customize registry. Reported by
 * the host from its installed storage, never assumed by the Settings UI.
 */
export type SettingsCatalogAccess = {
  create: boolean;
  update: boolean;
  remove: boolean;
  toggle: boolean;
};

export type SettingsPluginTool = {
  name: string;
  displayName: string | null;
  description: string | null;
  access: "read" | "write";
  capabilityKey: string | null;
};

export type SettingsPlugin = SettingsCatalogItem & {
  uiDestination?: "details" | "runtime" | "brand" | "campaign";
  pluginKey: string;
  providerKey: string;
  installationKey: string;
  environment: string;
  kind: string;
  category: string;
  /** Unix seconds this account installed the plugin. */
  installedAt?: number | null;
  /** Definition version, shown in the plugin's About section and bumped by Upload new version. */
  version?: string | null;
  endpointUrl?: string | null;
  /** True for plugins the account created itself; only these can be deleted or re-versioned. Platform plugins are uninstall-only. */
  ownedByAccount?: boolean;
  transport: string;
  authType: string;
  setupStatus: string;
  healthStatus: string;
  healthStrategy: string;
  enabled: boolean;
  composerVisible: boolean;
  settingsVisible: boolean;
  setupUrl?: string | null;
  disconnectUrl?: string | null;
  /** Safe account identifier reference; never a credential or token. */
  connectionRef?: string | null;
  accountLabel?: string | null;
  displayNameOverride?: string | null;
  descriptionOverride?: string | null;
  iconUrl?: string | null;
  iconDarkUrl?: string | null;
  iconAlt?: string | null;
  iconFit?: "contain" | "cover";
  capabilities: string[];
  toolLanes: string[];
  toolCount: number;
  permissionPack?: {
    id: string;
    label: string;
    description: string;
    grantedScopeCount: number;
    requiredScopeCount: number;
    missingScopes: string[];
    refreshTokenAvailable: boolean;
    capabilities: string[];
  } | null;
  githubAppInstallations?: {
    accountLogin: string;
    accountType: string;
    repositorySelection: string;
    repositoryCount: number | null;
    status: string;
    permissionsStatus: string;
    lastSyncedAt: number | null;
    permissions: Record<string, string>;
  }[] | null;
  lastHealthAt?: number | null;
  lastHealthyAt?: number | null;
  lastErrorCode?: string | null;
  lastErrorMessage?: string | null;
};

export type SettingsPluginRepository = {
  id: string;
  fullName: string;
  description: string;
  private: boolean;
  defaultBranch: string;
  updatedAt: string;
  htmlUrl: string;
  permissions: { pull:boolean; push:boolean; admin:boolean };
};

/** Operator-reviewed plugin catalog entries, never implicit permission grants. */
export type SettingsDiscoveredPlugin = {
  pluginKey: string;
  name: string;
  subtitle: string;
  description: string;
  publisher: string;
  iconUrl: string | null;
  publisherIconUrl?: string | null;
  category: string;
  version: string;
  keywords: string[];
  capabilities: string[];
  examples: string[];
  tools: string[];
  toolCount: number;
  skillCount: number;
  oauthScopes: string[];
  readOnlyScopes: string[];
  oauthResource: string | null;
  toolPermissions: {id:string;title:string;scopes:string[];readOnly:boolean}[];
  endpointUrl: string;
  catalogUrl: string;
  transport: string;
  authType: string;
  websiteUrl: string | null;
  privacyUrl: string | null;
  termsUrl: string | null;
  supportUrl: string | null;
  repositoryUrl: string | null;
  installationId: string | null;
  setupStatus: string;
  enabled: boolean;
  healthStatus: string;
  availability: 'available' | 'requires_connection' | 'connected';
  featured?: boolean;
  collections?: string[];
  publishedAt?: string | null;
};
export type SettingsPlatformPlugin = {
  id:string;
  /** Server-computed: this app can start OAuth for the plugin. The UI keeps no provider list. */
  connectable?:boolean;
  pluginKey:string;name:string;description:string;kind:string;category:string;
  provider:string;version:string;capabilities:string[];
  /** Ships inside AgentSam; listed under Built-in, never in the public gallery. */
  builtIn?:boolean;
  iconUrl?:string|null;iconDarkUrl?:string|null;iconAlt?:string|null;iconFit?:'contain'|'cover';
  installed:boolean;enabled:boolean;setupStatus:string;
  surface:'side_stage'|'app'|'integration';readiness:'tools_registered'|'definition_only';
  /** A server the account added by URL; ownership is the account's installation. */
  custom?:boolean;endpointUrl?:string|null;healthStatus?:string;lastHealthAt?:number|null;
};
export type SettingsPluginDiscovery = {
  platformPlugins?: SettingsPlatformPlugin[];
  plugins: SettingsDiscoveredPlugin[];
  errors: { source: string; reason: string }[];
  configuredSources: number;
};

export type SettingsWidget = {
  id: string;
  name: string;
  description: string;
  kind: string;
  icon?: string | null;
  sizes: string[];
  visible: boolean;
  removable: boolean;
  source: string;
  preferenceScope: string;
  deeplink?: string | null;
  /** Portable widget gallery metadata; undefined means a legacy ready widget. */
  category?: string;
  tags?: string[];
  availability?: "ready" | "demo";
  ownerPackage?: string;
  /** Provider authorization is owned by the host; Settings receives only a safe data projection. */
  requiredProvider?: AgentSamWidgetProvider;
  /** Account-backed New Tab installation, never a local demo toggle. */
  installed?: boolean;
  installable?: boolean;
  pinned?: boolean;
  sizeClass?: string;
  configuration?: Record<string, unknown>;
};

export type SettingsCatalogKind =
  | "plugins"
  | "mcps"
  | "skills"
  | "subagents"
  | "rules"
  | "commands"
  | "hooks";

export type SettingsTheme = {
  id: string;
  name: string;
  packageName: string;
  category: string;
  swatches: string[];
  version?: string;
  source?: 'bundled' | 'installed' | 'workspace' | 'local' | 'imported' | 'cms-draft' | 'catalog' | 'account-custom';
  /** ID of the already-installed CMS draft for this library package, if any. */
  draftId?: string;
  status?: string;
  previewUrl?: string;
  previewImageUrl?: string | null;
  slug?: string;
  themeFamily?: string;
  cssVars?: Record<string, string>;
  cssUrl?: string | null;
  cssR2Bucket?: string | null;
  cssR2Key?: string | null;
  compiledCssHash?: string | null;
  monacoTheme?: string;
  monacoBg?: string;
  monacoThemeData?: Record<string, unknown> | null;
  wcagScores?: Record<string, unknown> | null;
  contrastFlags?: Record<string, unknown> | null;
  tags?: string[];
  isDark?: boolean;
  /** Typed design spec (cms_themes tokens/typography/layout/components/motion JSON). */
  spec?: SettingsThemeSpec | null;
  visibility?: 'public' | 'private';
  accountOwned?: boolean;
  ownerAccountId?: string | null;
  aliasOfThemeId?: string | null;
  capabilities?: { preview: boolean; editable: boolean; duplicable: boolean; publishable: boolean };
  active?: boolean;
};

export type SettingsThemeTypeRole = {
  role: string; label: string; size: number; line: number; weight: number;
  tracking?: string; tone?: "muted"; sample: string; note?: string;
};
export type SettingsThemeSpec = {
  tokens?: Record<string, unknown>;
  typography?: ({ family?: string; scale?: SettingsThemeTypeRole[] } & Record<string, unknown>);
  layout?: {
    radii?: Array<{ label: string; value: number; note?: string }>;
    spacing?: number[];
    maxWidth?: Record<string, number>;
    [key: string]: unknown;
  };
  components?: {
    swatches?: Array<[label: string, token: string, use: string]>;
    [key: string]: unknown;
  };
  brand?: Record<string, unknown>;
  motion?: Record<string, unknown>;
};

export type SettingsThemeStyle = {
  name?: string;
  themeFamily?: string;
  cssVars?: Record<string, string>;
};

/** Storage target preferences never include provider credentials. */
export type SettingsStoragePreferenceProvider =
  | "artifacts_r2" | "google_drive" | "s3" | "supabase"
  | "github" | "opfs" | "device_fsa";
export type SettingsStoragePreferenceInput = {
  provider: SettingsStoragePreferenceProvider;
  enabled: boolean;
  isDefault: boolean;
  config: Record<string, string>;
};

export type SettingsStorageTarget = {
  id: string;
  name: string;
  kind: string;
  detail: string;
  status: HealthState;
  /** Host-authorized navigation, never a fabricated provider capability. */
  actionHref?: string;
  actionLabel?: string;
  brand?: "cloudflare-r2" | "cloudflare-images" | "cloudflare-stream" |
    "amazon-s3" | "google-drive" | "supabase" | "github" | "local";
  group?: "cloudflare" | "external" | "device" | "other";
  /** Provider authorization is not the same as verified storage access. */
  access?: "verified" | "authorization_recorded" | "needs_scope" | "not_configured" | "unverified";
  preferenceProvider?: SettingsStoragePreferenceProvider;
  enabled?: boolean;
  isDefault?: boolean;
  config?: Record<string, string>;
  lastVerifiedAt?: string | null;
};

export type SettingsUsage = {
  label: string;
  value: string;
  detail: string;
};

export type SettingsNotification = {
  id: string;
  label: string;
  description: string;
  enabled: boolean;
};

/** Delivery channels for Local Studio / portable hosts. */
export type SettingsNotificationChannels = {
  email: boolean;
  push: boolean;
  imessage: boolean;
  in_app: boolean;
};

/**
 * Account contact + channel/event prefs for the Notifications settings unit.
 * SSOT is accounts.id: email → accounts.notification_email;
 * phone/channels/events → accounts.meta_json.notifications.
 */
export type SettingsNotificationProfile = {
  email: string;
  phone: string;
  /** Read-only login identity when distinct from notification email. */
  loginEmail: string | null;
  channels: SettingsNotificationChannels;
  events: SettingsNotification[];
};

export type SettingsNotificationProfileUpdate = {
  email: string;
  phone: string;
  channels: SettingsNotificationChannels;
  events: Array<{ id: string; enabled: boolean }>;
};

/** One agent's own environment. Variables are plain text; secrets live in the agent vault. */
export type SettingsAgentEnvironment = {
  id?: string; instanceId: string | null; workdir: string; setupScript: string;
  network: "none" | "restricted" | "full"; repositories: string[]; allowedHosts: string[];
  variables: Record<string, string>;
};
export type SettingsAgentInstance = { id: string; name: string; provider: string; substrate: string; status: string };
export type SettingsAgentVaultSecret = { id: string; name: string; service: string };
export type SettingsAgentVault = {
  vault: { id: string; name: string } | null;
  secrets: SettingsAgentVaultSecret[]; available: SettingsAgentVaultSecret[];
};

/** Safe projection of a recorded agent run. */
export type SettingsAgentSession = {
  id: string; status: string; modelKey?: string; surface?: string; sourceClient?: string;
  createdAt?: number; startedAt?: number; completedAt?: number; errorMessage?: string;
  modelCallCount?: number; toolCallCount?: number; inputTokens?: number; outputTokens?: number; costUsd?: number;
};

export type SettingsAgentSessionEvent = { id: string; eventType: string; label?: string; detail?: string | null; createdAt?: number };

export type SettingsSnapshot = {
  /** Test-only fixture discriminator. Live Local Studio snapshots omit it. */
  fixtureName?: string;
  environmentLabel: string;
  repositoryLabel: string;
  health: HealthState;
  credentials: SettingsCredential[];
  agents: SettingsAgent[];
  integrationStatus?: {
    available: boolean;providers: {provider:string;activeCount:number;status:string}[];
    repositoriesAvailable: boolean;
    repositories: {id:string;provider:string;owner:string|null;name:string;fullName:string|null;defaultBranch:string|null}[];
  };
  agentTemplates?: SettingsAgent[];
  /** Undefined means the host could not read them; an empty list is a verified none. */
  agentPolicy?: SettingsAgentPolicy | null;
  agentError?: string | null;
  models: SettingsModel[];
  plugins: SettingsPlugin[];
  /** Failure reading installed capabilities; an empty array alone must not imply no installations. */
  pluginsError?: string | null;
  widgets: SettingsWidget[];
  mcps: SettingsCatalogItem[];
  skills: SettingsCatalogItem[];
  subagents: SettingsCatalogItem[];
  rules: SettingsCatalogItem[];
  commands: SettingsCatalogItem[];
  hooks: SettingsCatalogItem[];
  /** Per-registry permissions from the host; a missing kind is read-only. */
  catalogAccess?: Partial<Record<SettingsCatalogKind, SettingsCatalogAccess>>;
  /** A failed registry read is distinct from a verified empty registry. */
  catalogErrors?: Partial<Record<SettingsCatalogKind, string>>;
  cloudAgents: SettingsCatalogItem[];
  themes: SettingsTheme[];
  storage: SettingsStorageTarget[];
  usage: SettingsUsage[];
  /** Event toggles (also mirrored on notificationProfile.events when profile is loaded). */
  notifications: SettingsNotification[];
  notificationProfile?: SettingsNotificationProfile | null;
  notificationProfileError?: string | null;
  codebase: {
    indexedFiles: string;
    symbols: string;
    dependencies: string;
    branch: string;
    policy: string;
  };
  network: {
    browser: string;
    tunnel: string;
    oauth: string;
    health: HealthState;
  };
  git: {
    provider: string;
    repository: string;
    branch: string;
    pullRequests: string;
    health: HealthState;
  };
  general: {
    account: string;
    organization: string;
    project: string;
    runtime: string;
    updateChannel: string;
    preferences?:SettingsGeneralPreferences | null;
    preferencesError?:string | null;
  };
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
  expiration: "never" | "30 days" | "90 days" | "1 year";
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

/** Push state of the device running this UI (not of the account). */
export type SettingsPushDeviceState = {
  supported: boolean;
  /** Host-specific reason and next step when this device cannot receive push. */
  unsupportedReason?: string;
  permission: "default" | "granted" | "denied" | "unsupported";
  subscribed: boolean;
  /** Server has VAPID keys, so subscribing can succeed. */
  configured: boolean;
  deviceCount: number;
};

export interface SettingsPushDevice {
  state(): Promise<SettingsPushDeviceState>;
  enable(): Promise<void>;
  disable(): Promise<void>;
  sendTest(): Promise<void>;
}

/** Live delivery truth per channel, straight from the host outbox/registry. */
export type SettingsNotifyStatus = {
  channels: { in_app: boolean; email: boolean; push: boolean; imessage: boolean };
  push: { configured: boolean; devices: number };
  email: { connected: boolean; setup_status: string; has_address: boolean; connect_path: string };
  imessage: { has_phone: boolean; pump: string };
  recent: Array<{ channel: string; status: string; event: string; error: string | null; at: number }>;
};

export interface SettingsNotifyChannels {
  status(): Promise<SettingsNotifyStatus>;
  /** Throws an Error whose message is the server error code (e.g. resend_not_connected). */
  test(channel: "push" | "email" | "imessage"): Promise<void>;
}

export type SettingsMcpRegistrationInput = {
  name?: string;
  description?: string;
  url: string;
  authMode: "oauth" | "none" | "optional";
  connectionMode: "server_url" | "tunnel";
  riskAcknowledged: true;
  /** Optional logo picked in the dialog; uploaded after the server is registered. */
  icon?: File;
};

export type SettingsMcpRegistrationResult = {
  ok: true;
  pluginId: string;
  pluginKey: string;
  name: string;
  status: "connected" | "requires_connection" | "unreachable";
  authType: "oauth" | "none";
  connectionMode: "server_url" | "tunnel";
  registeredTools?: number;
  errorCode?: string;
};

export interface SettingsHost {
  documentationHref?: string;
  /** Self-service account (profile, password, sessions, backup codes). */
  account?: import("./account").SettingsAccountHost;
  capabilities(): Promise<SettingsCapabilities>;
  snapshot(): Promise<SettingsSnapshot>;
  listCredentials?(): Promise<SettingsCredential[]>;
  listPermissionOptions?(): Promise<SettingsPermissionOption[]>;
  mintCredential?(input: SettingsMintInput): Promise<SettingsMintResult>;
  rotateCredential?(id: string): Promise<SettingsMintResult>;
  revokeCredential?(id: string): Promise<void>;
  listSecrets?(): Promise<SettingsSecret[]>;
  createSecret?(input: SettingsSecretInput): Promise<void>;
  revokeSecret?(id: string): Promise<void>;
  listServices?(): Promise<SettingsServiceRegistry>;
  /** Billing data comes from the authenticated host, never package fixtures. */
  readBilling?(): Promise<import("./billing").SettingsBillingSnapshot>;
  /** Host generates a fresh provider session after checking account ownership. */
  openBillingPortal?(): Promise<void>;
  saveAgent?(draft: SettingsAgentDraft, id?: string): Promise<void>;
  getAgentEnvironment?(agentId: string): Promise<{ environment: SettingsAgentEnvironment | null; instances: SettingsAgentInstance[] }>;
  saveAgentEnvironment?(agentId: string, environment: SettingsAgentEnvironment): Promise<void>;
  getAgentVault?(agentId: string): Promise<SettingsAgentVault>;
  createAgentVault?(agentId: string): Promise<SettingsAgentVault>;
  setAgentVaultSecret?(agentId: string, secretId: string, attached: boolean): Promise<SettingsAgentVault>;
  listAgentSessions?(): Promise<SettingsAgentSession[]>;
  getAgentSession?(id: string): Promise<SettingsAgentSession>;
  listAgentSessionEvents?(id: string): Promise<SettingsAgentSessionEvent[]>;
  listAgentCompanions?(): SettingsAgentCompanion[];
  /** Opens the existing companion library in the context of this agent profile. */
  loadAgentIdentity?(agentId:string): Promise<SettingsAgentIdentity>;
  saveAgentAppearance?(agentId:string, appearance:SettingsAgentIdentity["appearance"]): Promise<SettingsAgentIdentity>;
  reserveAgentMail?(agentId:string, input:{localPart:string;domainId:string;senderName:string}): Promise<SettingsAgentIdentity>;
  releaseAgentMail?(agentId:string): Promise<SettingsAgentIdentity>;
  archiveAgent?(id: string): Promise<void>;
  updateAgentPolicy?(policy: Partial<SettingsAgentPolicy>): Promise<void>;
  setModelVisibility?(input: {
    credentialId: string;
    provider: string;
    modelId: string;
    visible: boolean;
  }): Promise<void>;
  updateGeneralPreferences?(preferences: SettingsGeneralPreferences): Promise<void>;
  setCommandVisibility?(id: string, visible: boolean): Promise<void>;
  updateStoragePreference?(preference: SettingsStoragePreferenceInput): Promise<void>;
  updateNotificationSettings?(settings: SettingsNotificationProfileUpdate): Promise<void>;
  pushDevice?: SettingsPushDevice;
  notifyChannels?: SettingsNotifyChannels;
  openSettingsUnit?(unit: SettingsUnitId): void;
  /** Navigate to an authenticated installed plugin workspace; does not grant new permissions. */
  openPluginWorkspace?(pluginKey: string, brandSlug?: string): void;
  /** Opens a new Agent-mode conversation with the guided plugin-creation brief prefilled. */
  startPluginCreation?(): void;
  upsertCatalogItem?(kind: SettingsCatalogKind, item: SettingsCatalogItem): Promise<void>;
  removeCatalogItem?(kind: SettingsCatalogKind, id: string): Promise<void>;
  setCatalogItemEnabled?(kind: SettingsCatalogKind, id: string, enabled: boolean): Promise<void>;
  discoverPlugins?(): Promise<SettingsPluginDiscovery>;
  installPluginFromCatalog?(pluginKey: string): Promise<void>;
  removeCatalogPlugin?(pluginId: string): Promise<void>;
  /** Uninstall: disconnect and remove this account's installation (account-owned plugins stay reinstallable). */
  /** Uploads a logo image (PNG, JPEG or WebP, up to 512 KB). The host stores it and points the plugin's presentation at it. */
  uploadPluginIcon?(pluginId: string, file: File, variant?: "light" | "dark"): Promise<void>;
  /** Removes uploaded logos so the plugin shows its default. */
  clearPluginIcon?(pluginId: string): Promise<void>;
  /** Tools this plugin exposes to the account (the "Apps" tool list). */
  listPluginTools?(pluginId: string): Promise<SettingsPluginTool[]>;
  uninstallPlugin?(pluginId: string): Promise<void>;
  /** Wholesale delete. Hosts must refuse it for platform plugins; the UI only offers it for ownedByAccount. */
  deletePlugin?(pluginId: string): Promise<void>;
  /** Saves the plugin definition ZIP (agentsam-plugin.json, no secrets). */
  downloadPluginPackage?(pluginId: string): Promise<void>;
  /** Replaces an account-owned plugin's definition with a newer version from a ZIP or agentsam-plugin.json. */
  uploadPluginVersion?(pluginId: string, file: File): Promise<{version: string}>;
  /** Add an MCP server by URL. The host discovers its OAuth requirements; no code change or deploy. */
  registerMcpServer?(input: SettingsMcpRegistrationInput): Promise<SettingsMcpRegistrationResult>;
  /** Authenticated MCP catalog and safe-probe health check for an installed server. */
  checkPluginHealth?(id: string): Promise<{
    status: string;
    discoveryVerified?: boolean;
    executionVerified?: boolean;
    toolCount: number | null;
    expectedToolCount?: number | null;
    missingTools?: string[];
    unexpectedTools?: string[];
    missingScopes?: string[];
    errorCode?: string | null;
  }>;
  readPluginWorkspace?(pluginId: string, options?: { brandSlug?: string }): Promise<{pluginKey:string;contextTool:string;result:unknown}>;
  /** Authenticated CRUD for the existing shared brands registry. Slugs remain stable on rename. */
  createBrand?(input: Record<string, unknown>): Promise<unknown>;
  updateBrand?(slug: string, input: Record<string, unknown>): Promise<unknown>;
  /** Provider-scoped live repository read; no tokens returned to Settings. */
  listPluginRepositories?(pluginId: string): Promise<{repositories:SettingsPluginRepository[];hasMore:boolean}>;
  setPluginEnabled?(id: string, enabled: boolean): Promise<void>;
  beginPluginSetup?(id: string, options?: {allowWrites?: boolean;fullCloudflareAccess?:boolean;returnTo?:string}): Promise<void>;
  beginPlatformPluginSetup?(plugin: SettingsPlatformPlugin): Promise<void>;
  disconnectPlugin?(id: string): Promise<void>;
  setPluginPresentation?(id: string, patch: {composerVisible?:boolean;settingsVisible?:boolean}): Promise<void>;
  /** Per-account presentation only (name, description, logo); a null/empty value clears that override. */
  updatePluginProfile?(id: string, patch: {displayName?:string|null;description?:string|null;iconUrl?:string|null;iconDarkUrl?:string|null;iconAlt?:string|null}): Promise<void>;
  refreshPluginTools?(id: string): Promise<{pluginKey:string;registeredTools:number}>;
  setWidgetVisible?(id: string, visible: boolean): Promise<void>;
  /** Installed for the account's AgentSam New Tab. */
  installWidget?(id: string): Promise<void>;
  updateWidget?(id: string, update: {
    pinned?: boolean; sizeClass?: string; configuration?: Record<string, unknown>;
  }): Promise<void>;
  openWidget?(id: string): void;
  removeWidget?(id: string): Promise<void>;
  /** Read-only, account-scoped provider data. Access tokens must never be returned. */
  readWidgetData?(id: string, configuration?: Record<string, unknown>): Promise<AgentSamWidgetProviderData>;
  activateTheme?(id: string): Promise<void>;
  applyTheme?(id: string): Promise<void>;
  installTheme?(id: string): Promise<void>;
  editTheme?(id: string): Promise<void>;
  duplicateTheme?(id: string, name: string, style?: SettingsThemeStyle): Promise<SettingsTheme | void>;
  createTheme?(name: string, style?: SettingsThemeStyle): Promise<SettingsTheme | void>;
  updateTheme?(id: string, style: SettingsThemeStyle): Promise<SettingsTheme | void>;
  archiveTheme?(id: string): Promise<void>;
  restoreTheme?(id: string): Promise<void>;
  importTheme?(project: unknown): Promise<void>;
  exportTheme?(id: string): Promise<void>;
  subscribe?(unitId: SettingsUnitId, callback: () => void): () => void;
}

export function defineSettingsManifest(manifest: SettingsManifest): SettingsManifest {
  return manifest;
}


export * from "./account";
