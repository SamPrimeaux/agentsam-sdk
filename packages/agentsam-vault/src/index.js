export {
  CREDENTIAL_KINDS,
  CREDENTIAL_STATUSES,
  CREDENTIAL_AUTHORITY,
  normalizeCredentialRecord,
  defineCredentialProvider,
} from './contracts/credential.js';
export { DEFAULT_CREDENTIAL_PROVIDERS, createProviderRegistry } from './providers/registry.js';
export {
  importVaultMasterKey,
  parseVaultMasterKeyBytes,
  mintVaultMasterKeyV1,
  encryptVaultSecret,
  sealVaultSecret,
  sealVaultRow,
  VAULT_FORMAT_ASRUST,
  vaultFormatForRow,
  VAULT_FORMAT_V2,
  decryptVaultSecret,
  openVaultSecret,
  probeVaultSecret,
  vaultFormatForMetadata,
  vaultKeyMaterials,
  openVaultRow,
  VAULT_FORMAT_UNKNOWN,
  VAULT_FORMAT_CANONICAL,
  VAULT_FORMAT_LEGACY_IAM,
  last4,
  makeCredentialRef,
} from './crypto/aes-gcm.js';
export { createCredentialResolver } from './runtime/resolver.js';


export {
  oauthAad,
  oauthKeyId,
  sealOauthToken,
  unsealOauthToken,
  sealLegacyIamOauthToken,
} from './crypto/oauth-envelope.js';

export { classifyVaultRow, summarizeVaultReport, VAULT_ROW_STATUS } from './crypto/classify.js';
export {
  KEY_ACTIONS,
  KEY_CUSTODY_MODES,
  KEY_STATES,
  createMemoryVaultKeyStore,
  createVaultKeyManager,
} from './key-management.js';
export { createD1VaultKeyStore } from './runtime/key-store-d1.js';

export { resolveAccountCredential, resolveAccountCredentialById, storeAccountCredential } from './runtime/account-resolver.js';

export { resolveAccountOAuthCredential } from './runtime/oauth-resolver.js';

export { createAsrustVaultCustody } from './crypto/asrust-custody.js';
