export type VaultKeyCustodyMode = 'provider_managed' | 'byok' | 'hyok' | 'xks' | 'hsm';
export type VaultKeyState = 'pending' | 'active' | 'revoked' | 'retired';
export declare const KEY_CUSTODY_MODES: readonly VaultKeyCustodyMode[];
export declare const KEY_STATES: readonly VaultKeyState[];
export declare const KEY_ACTIONS: readonly string[];
export declare function createVaultKeyManager(options: Record<string, unknown>): Record<string, Function>;
export declare function createMemoryVaultKeyStore(): Record<string, Function>;
