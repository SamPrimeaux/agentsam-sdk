/**
 * Package entry types for `@inneranimalmedia/agentsam-vault`.
 * Re-exports crypto + contracts used by Local Studio / Worker consumers.
 */

export * from "./crypto/aes-gcm.js";
export * from "./contracts/credential.js";

export * from "./crypto/oauth-envelope.js";
export * from "./key-management.js";
export declare function createD1VaultKeyStore(db: unknown): Record<string, Function>;


export interface ResolvedAccountCredential {
  source: 'vault';
  value: string;
  last4: string;
  ref: string;
  credentialId: string;
  connectionId: string;
  provider: string;
  accountId: string;
  kind: string;
  purpose?: string | null;
  label: string;
}

export function resolveAccountCredential(input: {
  env: Record<string, unknown>;
  db?: { prepare(sql: string): { bind(...values: unknown[]): { all(): Promise<{results?: unknown[]}>, first(): Promise<any>, run(): Promise<unknown> } } };
  accountId: string;
  provider: string;
  kind?: string;
  secretName?: string | null;
  connectionId?: string | null;
  credentialId?: string | null;
  purpose?: string | null;
  scope?: string | null;
  allowLatest?: boolean;
  actor?: string;
}): Promise<ResolvedAccountCredential | null>;

export function resolveAccountCredentialById(input: {
  env: Record<string, unknown>;
  db?: { prepare(sql: string): { bind(...values: unknown[]): { first(): Promise<any>, all(): Promise<{results?: unknown[]}>, run(): Promise<unknown> } } };
  accountId: string;
  credentialId: string;
  purpose?: string | null;
  scope?: string | null;
  actor?: string;
}): Promise<ResolvedAccountCredential | null>;

export function storeAccountCredential(input: {
  env: Record<string, unknown> & { VAULT_MASTER_KEY?: unknown };
  db?: { prepare(sql: string): { bind(...values: unknown[]): { first(): Promise<any>, run(): Promise<unknown> } } };
  accountId: string;
  provider: string;
  secretName: string;
  value: string;
  kind?: 'provider_api_key' | 'oauth_connection' | 'app_secret' | 'credential_bundle';
  secretType?: 'api_key' | 'password' | 'token' | 'credential' | 'certificate' | 'custom';
  description?: string | null;
  purpose?: string | null;
  resourceScope?: string | null;
  scopes?: string[];
  actor?: string;
}): Promise<{credentialId: string; ref: string; reused: boolean}>;

export interface ResolvedAccountOAuthCredential {
  source: 'oauth';
  value: string;
  provider: string;
  accountId: string;
  accountIdentifier: string;
  connectionId: string;
  scopes: string[];
  expiresAt: number | null;
  actor: string;
}

export function resolveAccountOAuthCredential(input: {
  env: Record<string, unknown>;
  db?: { prepare(sql: string): { bind(...values: unknown[]): { all(): Promise<{results?: unknown[]}>, first(): Promise<any>, run(): Promise<any> } } };
  accountId: string;
  provider: string;
  accountIdentifier?: string | null;
  connectionId?: string | null;
  scope?: string | null;
  oauthOwner?: string | null;
  oauthClientId?: string | null;
  refresh?: (input: { provider: string; accountId: string; accountIdentifier: string; refreshToken: string; grantedScopes: string[]; metadata: Record<string, unknown> }) => Promise<{ access_token: string; refresh_token?: string; expires_in: number; scope?: string | string[] }>;
  refreshSkewSeconds?: number;
  now?: number;
  actor?: string;
}): Promise<ResolvedAccountOAuthCredential | null>;

export function createAsrustVaultCustody(options: {binding: {fetch(input: string, init?: RequestInit): Promise<Response>}; protobuf: {create: Function; toBinary: Function; fromBinary: Function}; schemas: Record<string, unknown>; profileForAccount(accountId: string): Promise<{accountId: string; keyId: string; credential: string; writeEnabled: boolean} | null> | {accountId: string; keyId: string; credential: string; writeEnabled: boolean} | null}): import('./crypto/aes-gcm.js').VaultCustody;
