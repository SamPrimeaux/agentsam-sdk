export type MediaModelType = 'image' | '3d' | 'video';
export type AccountCredentialSource = 'user_vault' | 'studio_vault' | 'account_vault';

export interface AccountMediaModel {
  provider: string;
  model_id: string;
  model_key: string;
  label?: string;
  availability: string;
  availability_status?: string;
  visible?: boolean;
  credential_id: string;
  credential_source?: string | null;
  capabilities: Record<string, boolean | unknown>;
  [key: string]: unknown;
}

export interface AccountModelInventory {
  accountId?: string;
  account_id?: string;
  credential_plane: 'studio_vault' | 'mixed' | string;
  availableModels: AccountMediaModel[];
}

export interface AccountModelAccess {
  /** Return only the authenticated account's availableModels inventory. */
  listAvailableModels(input: { accountId: string }): Promise<AccountModelInventory & { accountId: string }>;
  /** Resolve a secret only inside the same account's credential vault. */
  resolveCredential(input: {
    accountId: string;
    provider: string;
    credentialId: string | null;
    modelId: string;
  }): Promise<{ value: string; accountId: string; provider: string }>;
}

export const MEDIA_MODEL_CAPABILITIES: Readonly<Record<MediaModelType, string>>;
export function listAccountModelsForMedia(inventory: AccountModelInventory, mediaType: MediaModelType): AccountMediaModel[];
export function resolveAccountModelForMedia(inventory: AccountModelInventory, mediaType: MediaModelType, selector?: string | null): AccountMediaModel;
export function createAccountModelRuntime(options: {
  accountModelAccess: AccountModelAccess;
  adapters?: Map<string, unknown> | Record<string, unknown>;
  fetchImpl?: typeof fetch;
}): {
  listModels(input: { accountId: string; mediaType: MediaModelType }): Promise<Array<{
    provider: string; model_id: string; model_key: string | null; label: string;
    capability: string; adapter_available: boolean;
  }>>;
  generate(input: {
    accountId: string; mediaType: MediaModelType; model?: string | null;
    input: Record<string, unknown>; signal?: AbortSignal;
  }): Promise<Record<string, unknown>>;
};
