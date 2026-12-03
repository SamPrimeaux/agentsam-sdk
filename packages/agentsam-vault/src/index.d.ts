/**
 * Package entry types for `@inneranimalmedia/agentsam-vault`.
 * Re-exports crypto + contracts used by Local Studio / Worker consumers.
 */

export * from "./crypto/aes-gcm.js";
export * from "./contracts/credential.js";

export * from "./crypto/oauth-envelope.js";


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
