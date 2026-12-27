export interface CloudflareApiClientConfig {
  apiToken?: string;
  accountId?: string;
  authSource?: string;
  connectionId?: string | null;
  grantedScopes?: string[];
  capabilityId?: string | null;
  permissionCatalog?: unknown;
  fetchImpl?: (input: string | URL, init?: RequestInit) => Promise<Response>;
  env?: Record<string, string | undefined>;
}
export class CloudflareApiError extends Error {
  readonly code: string;
  readonly httpStatus: number | null;
  readonly providerErrors: unknown[];
  constructor(message: string, details?: Record<string, unknown>);
  toJSON(): Record<string, unknown>;
}
export class CloudflareApiClient {
  constructor(config?: CloudflareApiClientConfig);
  requireAccount(operation?: string): void;
  requireToken(operation?: string): void;
  accountPath(suffix: string): string;
  zonePath(zoneId: string, suffix: string): string;
  request(method: string, path: string, options?: Record<string, unknown>): Promise<any>;
  authMeta(): Record<string, unknown>;
}
export function resolveCloudflareApiAuth(env?: Record<string, string | undefined>): {apiToken: string; accountId: string; configured: boolean; account_resolved: boolean};
export function bindFetchImpl(fetchImpl?: typeof fetch): typeof fetch;
export function createCloudflareApiClient(opts?: Record<string, unknown>): Promise<CloudflareApiClient>;
export function receipt(capabilityId: string, action: string, payload?: Record<string, unknown>): Record<string, unknown>;
