export type CredentialPlane = "machine" | "studio_vault" | "mixed" | "platform" | string;

export const WORKERS_AI_CURATED_MODEL_IDS: readonly string[];
export const WORKERS_AI_VISION_MODEL_IDS: readonly string[];

export interface ProviderCredentialResolution {
  configured: boolean;
  value?: string;
  source?: string | null;
  error?: string | null;
  account_id?: string | null;
}

export interface DiscoveredModelRecord {
  provider: string;
  provider_model_id: string;
  model_id?: string;
  model_key: string;
  label: string;
  description?: string | null;
  availability: string;
  availability_source?: string | null;
  context_window?: number | null;
  max_output_tokens?: number | null;
  reasoning_efforts?: string[];
  default_reasoning_effort?: string | null;
  service_tiers?: string[];
  service_tier_multipliers?: Record<string, number>;
  reasoning_effort_options?: Array<Record<string, unknown>>;
  service_tier_options?: Array<Record<string, unknown>>;
  control_metadata?: Record<string, unknown>;
  capabilities?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  source?: Record<string, unknown>;
  credential_id?: string | null;
  credential_name?: string | null;
  credential_last4?: string | null;
  credential_source?: string | null;
  visible?: boolean;
}

export interface CredentialScopedInventory {
  schemaVersion: string;
  generatedAt: string;
  authority: string;
  credential_plane: CredentialPlane;
  providers: Array<{
    id: string;
    label: string;
    configured: boolean;
    source: string | null;
    credentialError: string | null;
    credentialCount?: number;
  }>;
  discovery: Record<string, {
    attempted: boolean;
    ok: boolean;
    error: string | null;
    returnedModelCount: number;
    curation?: string;
  }>;
  providerModels: Record<string, DiscoveredModelRecord[]>;
  credentialModels: DiscoveredModelRecord[];
  credentialDiscovery: Array<{
    credential_id: string | null;
    credential_name: string | null;
    credential_last4: string | null;
    provider: string;
    source: string | null;
    attempted: boolean;
    ok: boolean;
    error: string | null;
    returnedModelCount: number;
  }>;
  availableModels: DiscoveredModelRecord[];
}

export const INVENTORY_API_PROVIDERS: readonly Readonly<{
  id: string;
  label: string;
  service: string;
  env: string;
  aliases?: readonly string[];
}>[];

export const WORKERS_AI_CURATED_MODEL_IDS: readonly string[];
export const WORKERS_AI_VISION_MODEL_IDS: readonly string[];

export function verifiedModelControls(model?: Partial<DiscoveredModelRecord>): {
  reasoning_efforts: readonly string[];
  default_reasoning_effort: string | null;
  service_tiers: readonly string[];
  service_tier_multipliers: Readonly<Record<string, number>>;
  control_metadata?: Record<string, unknown>;
  eligible: boolean;
  source: string;
};
export function resolveDiscoveredModelExecution(
  inventory: { availableModels?: Array<Record<string, unknown>> },
  provider: string,
  modelId: string,
  options?: { reasoningEffort?: string | null; serviceTier?: string | null },
): {
  provider: string;
  model_id: string;
  model_key: string | null;
  credential_id: string | null;
  reasoning_effort: string | null;
  reasoning_efforts: readonly string[];
  service_tier: string;
  service_tiers: readonly string[];
  capability_source: string;
};



export function providerIdForService(serviceName: unknown): string | null;
export function filterWorkersAiCurated(models?: DiscoveredModelRecord[], options?: { curated?: boolean }): DiscoveredModelRecord[];
export function makeMapCredentialResolver(
  credentialByProvider: Map<string, { value: string; source?: string; account_id?: string }>,
): (providerId: string) => Promise<ProviderCredentialResolution>;
export function collectCredentialScopedInventory(options: {
  fetchImpl?: typeof fetch;
  credentialPlane?: CredentialPlane;
  curateWorkersAi?: boolean;
  discoverRemote?: boolean;
  providers?: Array<{ id: string; label: string; service?: string; adapter?: string }>;
  credentialRecords?: Array<{
    id?: string | null;
    provider: string;
    name?: string | null;
    last4?: string | null;
    value: string;
    source?: string | null;
    account_id?: string | null;
  }>;
  resolveCredential?: (providerId: string) => ProviderCredentialResolution | Promise<ProviderCredentialResolution>;
}): Promise<CredentialScopedInventory>;
export function sanitizeInventoryForClient(status?: Partial<CredentialScopedInventory>): {
  schemaVersion?: string;
  generatedAt?: string;
  authority?: string;
  credential_plane?: CredentialPlane;
  providers: CredentialScopedInventory["providers"];
  discovery: CredentialScopedInventory["discovery"];
  credentialDiscovery: CredentialScopedInventory["credentialDiscovery"];
  credentialModels: Array<Record<string, unknown>>;
  availableModels: Array<{
    provider: string;
    model_id: string;
    model_key: string | null;
    label: string;
    description?: string | null;
    availability: string;
    availability_source: string | null;
    context_window: number | null;
    reasoning_efforts: string[];
    default_reasoning_effort: string | null;
    service_tiers: string[];
    service_tier_multipliers?: Record<string, number>;
    control_metadata?: Record<string, unknown>;
    capabilities: Record<string, unknown>;
    credential_id: string | null;
    credential_name: string | null;
    credential_last4: string | null;
    credential_source: string | null;
    availability_status: string;
    visible: boolean;
    chat_eligible: boolean;
    eligibility_reason: string | null;
    eligibility_source: string;
  }>;
};
export function modelChatEligibility(row?: DiscoveredModelRecord): {
  chat_eligible: boolean;
  eligibility_reason: string | null;
  eligibility_source: string;
};
export function assertModelAvailableForProvider(
  inventory: { availableModels?: Array<Record<string, unknown>> },
  provider: string,
  modelId: string,
): Record<string, unknown>;
