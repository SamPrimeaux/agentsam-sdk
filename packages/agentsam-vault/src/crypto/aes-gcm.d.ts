/**
 * Type declarations for `@inneranimalmedia/agentsam-vault/crypto`.
 * Runtime stays plain JS (Workers + Node); this file is for TS consumers only.
 */

export function parseVaultMasterKeyBytes(rawMasterKey: string): Uint8Array;

export function importVaultMasterKey(rawMasterKey: string): Promise<CryptoKey>;

/** Mint `v1.<base64-32-bytes>` for wrangler secret put. */
export function mintVaultMasterKeyV1(): string;

export function encryptVaultSecret(
  key: CryptoKey,
  plaintext: string,
  aad: string,
): Promise<string>;

export function decryptVaultSecret(
  key: CryptoKey,
  packedB64: string,
  aad: string,
): Promise<string>;

export function last4(value: unknown): string;

export function makeCredentialRef(input: {
  backend?: string;
  id: string;
}): string;

export function sealVaultSecret(material: string, plaintext: string, aad: string): Promise<string>;
export function vaultFormatForRow(row: { secret_value_encrypted: string; metadata_json?: unknown }): string;
export const VAULT_FORMAT_ASRUST: "asrust-v1";
export interface VaultCustody {
  shouldWrite(accountId: string): Promise<boolean>;
  seal(row: {accountId: string; service: string; name: string}, plaintext: string): Promise<string>;
  open(row: {accountId: string; service: string; name: string}, envelope: string): Promise<string>;
  provision(accountId: string): Promise<{keyId: string; receiptId: string}>;
}
export function sealVaultRow(env: { VAULT_MASTER_KEY?: unknown; ASRUST_VAULT_CUSTODY?: VaultCustody }, row: {accountId: string; service: string; name: string; value: string}): Promise<{ciphertext: string; format: string; keyVersion: number}>;
export const VAULT_FORMAT_V2: "v2-aad";
export const VAULT_FORMAT_CANONICAL: "v1-aad";
export const VAULT_FORMAT_LEGACY_IAM: "hkdf-noaad";
export const VAULT_FORMAT_UNKNOWN: "unknown";
export function vaultFormatForMetadata(metadata: unknown): string;
export function vaultKeyMaterials(
  env: { VAULT_MASTER_KEY?: unknown; VAULT_KEY?: unknown },
  format: string,
): string[];
export function openVaultRow(
  env: { VAULT_MASTER_KEY?: unknown; VAULT_KEY?: unknown; ASRUST_VAULT_CUSTODY?: VaultCustody },
  row: { secret_value_encrypted: string; metadata_json?: unknown; id?: string; account_id?: string; service_name?: string; secret_name?: string },
  aad: string,
  options?: { db?: { prepare(sql: string): { bind(...args: any[]): { run(): Promise<unknown> } } }; accountId?: string },
): Promise<{ value: string; format: string }>;
export function openVaultSecret(
  masterKeyMaterials: string | string[],
  packedB64: string,
  aad: string,
  format?: string,
): Promise<{ value: string; format: string }>;
export function probeVaultSecret(
  masterKeyMaterials: string | string[],
  packedB64: string,
  aad: string,
): Promise<{ "v1-aad": boolean; "hkdf-noaad": boolean }>;

export function deriveVaultPurposeKey(rawMasterKey: string, options: { context: string; purpose: string; algorithm: 'HMAC' | 'AES-GCM' }): Promise<CryptoKey>;
