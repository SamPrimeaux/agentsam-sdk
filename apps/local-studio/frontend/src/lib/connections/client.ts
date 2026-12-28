import type { SettingsPluginTool } from "@inneranimalmedia/agentsam-settings/contracts";
import {
  isPackagedDesktop,
  openExternalUrl,
} from "../desktop/tauri.ts";

export type LocalStudioConnectionRecord = {
  id?: string;
  provider?: string;
  kind?: string;
  label?: string;
  display_name?: string;
  status?: string;
  connected?: boolean;
  granted_scopes?: string[];
  scopes?: string[];
  account_name?: string;
  accountName?: string;
  account_selection_required?: boolean;
  preferred_connection_id?: string | null;
  accounts?: Array<{
    connection_id?: string;
    connectionId?: string;
    cloudflare_account_id?: string;
    cloudflareAccountId?: string;
    account_label?: string;
    accountLabel?: string;
    preferred?: boolean;
  }>;
  connection?: {
    connectionId?: string;
    connection_id?: string;
    scopes?: string[];
    cloudflareAccountId?: string;
    cloudflare_account_id?: string;
    account_label?: string;
    preferred?: boolean;
  };
};

export type LocalStudioPluginRecord = {
  id: string;
  plugin_key: string;
  provider_key: string;
  installation_key: string;
  ui_destination?: "details" | "runtime" | "brand" | "campaign";
  connection_ref?: string | null;
  environment: string;
  plugin_kind: string;
  category: string;
  display_name: string;
  display_name_override?: string | null;
  installed_at?: number | null;
  version?: string | null;
  endpoint_url?: string | null;
  owned_by_account?: boolean;
  icon_url_override?: string | null;
  icon_dark_url_override?: string | null;
  icon_alt_override?: string | null;
  short_name?: string | null;
  description?: string | null;
  description_override?: string | null;
  transport: string;
  auth_type: string;
  setup_url?: string | null;
  disconnect_url?: string | null;
  icon_url?: string | null;
  icon_dark_url?: string | null;
  icon_alt?: string | null;
  icon_fit?: "contain" | "cover";
  composer_visible: boolean;
  settings_visible: boolean;
  is_enabled: boolean;
  setup_status: string;
  health_strategy: string;
  health_status: string;
  last_health_at?: number | null;
  last_healthy_at?: number | null;
  consecutive_failures: number;
  avg_latency_ms?: number | null;
  error_rate_24h: number;
  last_error_code?: string | null;
  last_error_message?: string | null;
  capabilities: string[];
  tool_lanes: string[];
  tool_count: number;
  permission_pack?: {
    id: string;
    label: string;
    description: string;
    granted_scope_count: number;
    required_scope_count: number;
    missing_scopes: string[];
    refresh_token_available: boolean;
    capabilities: string[];
  } | null;
  github_app_installations?: {
    account_login: string;
    account_type: string;
    repository_selection: string;
    repository_count: number | null;
    status: string;
    permissions_status: string;
    last_synced_at: number | null;
    permissions: Record<string, string>;
  }[] | null;
};

export type LocalStudioSideStageRecord = {
  id: string;
  pluginId: string;
  stageId: string;
  label: string;
  description: string;
  icon: string;
  iconUrl: string | null;
  tabKind: string;
  renderer: "builtin" | "embed" | "workspace";
  href?: string;
  ready: true;
  enabled?: boolean;
};

export type RegisteredMachineStatus = {
  code: string; label: string; enrollment: string; reachability: string; verification: string;
  heartbeat: { lastSeenAt: number | null; fresh: boolean };
};

export type RegisteredMachineConnection = {
  id: string;
  name: string;
  provider: string;
  substrate?: string | null;
  provider_product?: string | null;
  hostname?: string | null;
  platform?: string | null;
  arch?: string | null;
  hw_model?: string | null;
  identity_key?: string | null;
  possible_duplicate_instance_ids?: string[];
  last_seen_at: number | null;
  connection_id: string | null;
  connection_name: string | null;
  runtime_name?: string | null;
  transport: string | null;
  runtime_adapter: string | null;
  endpoint_url?: string | null;
  execution_lane?: string | null;
  is_active?: boolean;
  is_default?: boolean;
  priority?: number;
  health_status: string | null;
  health_checked_at: number | null;
  health_error?: string | null;
  active_credentials?: number;
  expired_credentials?: number;
  status?: RegisteredMachineStatus;
  device_status?: RegisteredMachineStatus;
};

export type LocalStudioConnectionsResponse = {
  machines?: {available: boolean; items: RegisteredMachineConnection[]};
  side_stages?: LocalStudioSideStageRecord[];
  side_stage_catalog?: LocalStudioSideStageRecord[];
  ok?: boolean;
  connections?: LocalStudioConnectionRecord[];
  items?: LocalStudioConnectionRecord[];
  plugins?: LocalStudioPluginRecord[];
  composer_plugins?: LocalStudioPluginRecord[];
  oauth_status?: {available:boolean;providers:{provider:string;activeCount:number;status:string}[]};
  repositories?: {available:boolean;items:{
    id:string;provider:string;owner:string|null;name:string;fullName:string|null;defaultBranch:string|null;
  }[]};
  error?: string;
};

export class LocalStudioConnectionError extends Error {
  status: number;
  payload: unknown;

  constructor(status: number, message: string, payload: unknown) {
    super(message);
    this.name = "LocalStudioConnectionError";
    this.status = status;
    this.payload = payload;
  }
}

function parseJsonBody(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function responseError(status: number, payload: unknown) {
  const body =
    payload && typeof payload === "object"
      ? (payload as { error?: unknown; message?: unknown })
      : null;
  const message = String(
    body?.message || body?.error || "Connection request failed (" + status + ")",
  );
  return new LocalStudioConnectionError(status, message, payload);
}

async function connectionRequest<T>(
  path: string,
  init: { method?: "GET" | "POST" | "DELETE"; body?: unknown } = {},
): Promise<T> {
  const method = init.method || "GET";

  const response = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: {
      accept: "application/json",
      "X-Agentsam-Oauth": "json",
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await response.text();
  const payload = parseJsonBody(text);
  if (!response.ok) throw responseError(response.status, payload);
  return payload as T;
}

export async function listLocalStudioConnections(): Promise<LocalStudioConnectionsResponse> {
  return connectionRequest<LocalStudioConnectionsResponse>("/api/connections");
}

/** Native panel preferences share the canonical plugin installation registry,
 * but must remain readable when unrelated OAuth/plugin health checks fail. */
export async function listLocalStudioSideStages(): Promise<LocalStudioSideStageRecord[]> {
  const response = await connectionRequest<Pick<LocalStudioConnectionsResponse, "ok" | "side_stage_catalog">>(
    "/api/connections/side-stages",
  );
  if (response.ok !== true || !Array.isArray(response.side_stage_catalog)) {
    throw new Error("Panel preferences are not available on this host.");
  }
  return response.side_stage_catalog;
}

/** Controls only personal panel visibility, never OAuth, install or permissions. */
export async function updateSideStageVisibility(pluginId: string, enabled: boolean) {
  if (!/^plg_[a-f0-9]{8,}$/i.test(pluginId)) throw new Error("side_stage_plugin_invalid");
  const result = await connectionRequest<{ok:boolean;pluginId:string;enabled:boolean}>(
    "/api/connections/side-stages/" + encodeURIComponent(pluginId),
    {method:"POST",body:{enabled}},
  );
  return result;
}

export async function startLocalStudioProviderConnection(
  provider: string,
  options: { returnTo?: string; packs?: string[]; capabilities?: string[]; connectionId?: string; forceReauth?: boolean } = {},
) {
  const providerId = String(provider || "").trim().toLowerCase();
  if (!/^[a-z0-9_-]+$/.test(providerId)) {
    throw new Error("connection_provider_invalid");
  }

  const query = new URLSearchParams();
  if (options.returnTo) query.set("return_to", options.returnTo);
  if (options.forceReauth === true) query.set("force_reauth", "1");
  if (options.packs?.length) query.set("packs", options.packs.join(","));
  if (options.capabilities?.length) {
    query.set("capabilities", options.capabilities.join(","));
  }
  if (options.connectionId) {
    const connectionId = String(options.connectionId).trim();
    if (!/^[a-f0-9]{32}$/i.test(connectionId)) throw new Error("cloudflare_account_identifier_required");
    query.set("connection_id", connectionId);
  }

  const suffix = query.toString() ? "?" + query.toString() : "";
  const payload = await connectionRequest<{
    ok?: boolean;
    authorize_url?: string;
    already_authorized?: boolean;
    error?: string;
  }>("/api/connections/" + encodeURIComponent(providerId) + "/start" + suffix);

  if (payload?.already_authorized === true) return payload;
  const authorizeUrl = String(payload?.authorize_url || "").trim();
  if (!authorizeUrl) {
    throw new Error(payload?.error || "provider_authorize_url_missing");
  }
  await openExternalUrl(authorizeUrl);
  return payload;
}

export async function disconnectLocalStudioProvider(
  provider: string,
  options: { accountId?: string; connectionId?: string } = {},
) {
  const providerId = String(provider || "").trim().toLowerCase();
  if (!/^[a-z0-9_-]+$/.test(providerId)) {
    throw new Error("connection_provider_invalid");
  }
  const accountId = String(options.accountId || options.connectionId || "").trim();
  return connectionRequest<{ ok?: boolean; error?: string }>(
    "/api/connections/" + encodeURIComponent(providerId) + "/disconnect",
    {
      method: "POST",
      body: accountId
        ? { account_id: accountId, connection_id: accountId }
        : {},
    },
  );
}

export async function selectLocalStudioCloudflareAccount(accountId: string) {
  const id = String(accountId || "").trim();
  if (!/^[a-f0-9]{32}$/i.test(id)) {
    throw new Error("cloudflare_account_identifier_required");
  }
  return connectionRequest<{
    ok?: boolean;
    preferred_connection_id?: string;
    connection?: LocalStudioConnectionRecord["connection"];
    accounts?: LocalStudioConnectionRecord["accounts"];
    error?: string;
  }>("/api/connections/cloudflare/select", {
    method: "POST",
    body: { account_id: id, connection_id: id },
  });
}


export async function updateLocalStudioPlugin(
  pluginId: string,
  patch: {
    enabled?: boolean;
    composer_visible?: boolean;
    settings_visible?: boolean;
    display_name?: string | null;
    description?: string | null;
    icon_url?: string | null;
    icon_dark_url?: string | null;
    icon_alt?: string | null;
  },
) {
  const id = String(pluginId || "").trim();
  if (!/^plg_[a-z0-9]+$/i.test(id)) throw new Error("plugin_id_invalid");
  const path = "/api/plugins/" + encodeURIComponent(id);

  const response = await fetch(path, {
    method: "PATCH",
    credentials: "same-origin",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
    },
    body: JSON.stringify(patch),
  });
  const payload = parseJsonBody(await response.text());
  if (!response.ok) throw responseError(response.status, payload);
  return payload as { ok?: boolean; plugin?: LocalStudioPluginRecord; error?: string };
}

export async function refreshLocalStudioPluginTools(pluginId: string) {
  const id = String(pluginId || "").trim();
  if (!/^plg_[a-z0-9]+$/i.test(id)) throw new Error("plugin_id_invalid");
  return connectionRequest<{ok:boolean;pluginKey:string;registeredTools:number}>(
    "/api/plugins/" + encodeURIComponent(id) + "/tools/refresh",
    {method:"POST"},
  );
}

// Public plugin discovery is host configured and account authenticated.
// A discovered manifest is not a granted connection or executable tool.
export type LocalStudioDiscoveredPlugin = {
  pluginKey: string;
  version: string;
  name: string;
  subtitle: string;
  description: string;
  publisher: string;
  iconUrl: string | null;
  category: string;
  keywords: string[];
  capabilities: string[];
  examples: string[];
  tools: string[];
  toolCount: number;
  skillCount: number;
  oauthScopes: string[];
  readOnlyScopes: string[];
  oauthResource: string | null;
  toolPermissions: {id:string;title:string;scopes:string[];readOnly:boolean;requiresApproval:boolean}[];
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
};

export type PluginDiscoveryResponse = {
  platformPlugins?: import('@inneranimalmedia/agentsam-settings/contracts').SettingsPlatformPlugin[];
  ok?: boolean;
  schema: string;
  plugins: LocalStudioDiscoveredPlugin[];
  errors: { source: string; reason: string }[];
  configuredSources: number;
};

// The desktop shell allowlists paths per operation: /api/plugins/* -> "plugins", /api/work/* -> "work".
async function pluginCatalogRequest<T>(method: 'GET' | 'POST' | 'DELETE', path: string, body?: Record<string, unknown>): Promise<T> {
  // Both plugin and Work endpoints use the same authenticated Worker API.
  const response = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: { accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const result = parseJsonBody(await response.text());
  if (!response.ok) throw responseError(response.status, result);
  return result as T;
}

export function readLocalStudioPluginWorkspace(pluginId: string) {
  if (!/^plg_[a-f0-9]{8,}$/i.test(pluginId)) throw new Error("plugin_id_invalid");
  return pluginCatalogRequest<{ok: boolean; pluginKey?: string; contextTool?: string; result?: unknown}>(
    "GET", "/api/plugins/" + encodeURIComponent(pluginId) + "/workspace",
  );
}

export function discoverLocalStudioPlugins() {
  return pluginCatalogRequest<PluginDiscoveryResponse>('GET','/api/plugins/catalog');
}
export function installLocalStudioPublicPlugin(pluginKey: string) {
  if (!/^[a-z0-9][a-z0-9-]{1,79}$/.test(pluginKey)) throw new Error('plugin_key_invalid');
  return pluginCatalogRequest<{ok:true;pluginId:string;status:string}>(
    'POST','/api/plugins/install',{plugin_key:pluginKey}
  );
}
export type LocalStudioMcpRegistrationInput = {
  url:string;name?:string;description?:string;
  authMode:"oauth"|"none"|"optional";
  connectionMode:"server_url"|"tunnel";
  riskAcknowledged:true;
};
export type LocalStudioMcpRegistrationResult = {
  ok:true;pluginId:string;pluginKey:string;name:string;
  status:"connected"|"requires_connection"|"unreachable";
  authType:"oauth"|"none";connectionMode:"server_url"|"tunnel";
  registeredTools?:number;errorCode?:string;
};
export function registerLocalStudioMcpServer(input:LocalStudioMcpRegistrationInput) {
  return pluginCatalogRequest<LocalStudioMcpRegistrationResult>('POST','/api/plugins/mcp',input);
}
export function checkLocalStudioPluginHealth(pluginId:string) {
  if (!/^plg_[a-z0-9]+$/i.test(pluginId)) throw new Error('plugin_id_invalid');
  return pluginCatalogRequest<{
    ok:true;status:string;toolCount:number|null;
    discoveryVerified?:boolean;executionVerified?:boolean;expectedToolCount?:number|null;
    missingTools?:string[];unexpectedTools?:string[];missingScopes?:string[];errorCode?:string|null;
  }>('POST','/api/plugins/'+encodeURIComponent(pluginId)+'/health',{});
}
export function removeLocalStudioPublicPlugin(pluginId: string) {
  if (!/^plg_[a-z0-9]+$/i.test(pluginId)) throw new Error('plugin_id_invalid');
  return pluginCatalogRequest<{ok:true;removed:true}>('DELETE','/api/plugins/'+encodeURIComponent(pluginId));
}


export async function uploadLocalStudioPluginIcon(pluginId: string, file: File, variant: 'light' | 'dark' = 'light') {
  if (!/^plg_[a-z0-9]+$/i.test(pluginId)) throw new Error('plugin_id_invalid');
  if (file.size > 512 * 1024) throw new Error('plugin_icon_too_large');
  const response = await fetch('/api/plugins/'+encodeURIComponent(pluginId)+'/icon?variant='+variant, {
    method: 'POST', credentials: 'same-origin',
    headers: { accept: 'application/json', 'content-type': 'application/octet-stream' }, body: file,
  });
  const result = parseJsonBody(await response.text());
  if (!response.ok) throw responseError(response.status, result);
  return result as { ok: true; url: string };
}

export function clearLocalStudioPluginIcon(pluginId: string) {
  if (!/^plg_[a-z0-9]+$/i.test(pluginId)) throw new Error('plugin_id_invalid');
  return pluginCatalogRequest<{ok:true}>('DELETE','/api/plugins/'+encodeURIComponent(pluginId)+'/icon');
}

export function listLocalStudioPluginTools(pluginId: string) {
  if (!/^plg_[a-z0-9]+$/i.test(pluginId)) throw new Error('plugin_id_invalid');
  return pluginCatalogRequest<{ok:true;tools:SettingsPluginTool[]}>(
    'GET','/api/plugins/'+encodeURIComponent(pluginId)+'/tools');
}

export function uninstallLocalStudioPlugin(pluginId: string) {
  if (!/^plg_[a-z0-9]+$/i.test(pluginId)) throw new Error('plugin_id_invalid');
  return pluginCatalogRequest<{ok:true}>('DELETE','/api/plugins/'+encodeURIComponent(pluginId)+'?mode=uninstall');
}

export function deleteLocalStudioPlugin(pluginId: string) {
  if (!/^plg_[a-z0-9]+$/i.test(pluginId)) throw new Error('plugin_id_invalid');
  return pluginCatalogRequest<{ok:true}>('DELETE','/api/plugins/'+encodeURIComponent(pluginId)+'?mode=delete');
}

export async function fetchLocalStudioPluginPackage(pluginId: string): Promise<{blob: Blob; filename: string}> {
  if (!/^plg_[a-z0-9]+$/i.test(pluginId)) throw new Error('plugin_id_invalid');
  const response = await fetch('/api/plugins/'+encodeURIComponent(pluginId)+'/package', { credentials: 'same-origin' });
  if (!response.ok) throw responseError(response.status, parseJsonBody(await response.text()));
  const named = /filename="([^"]+)"/.exec(response.headers.get('content-disposition') || '');
  return { blob: await response.blob(), filename: named?.[1] || 'plugin.zip' };
}

export async function uploadLocalStudioPluginVersion(pluginId: string, file: File) {
  if (!/^plg_[a-z0-9]+$/i.test(pluginId)) throw new Error('plugin_id_invalid');
  if (file.size > 1024 * 1024) throw new Error('plugin_package_too_large');
  const response = await fetch('/api/plugins/'+encodeURIComponent(pluginId)+'/version', {
    method: 'POST', credentials: 'same-origin',
    headers: { accept: 'application/json', 'content-type': 'application/octet-stream' }, body: file,
  });
  const result = parseJsonBody(await response.text());
  if (!response.ok) throw responseError(response.status, result);
  return result as { ok: true; pluginId: string; version: string; previousVersion: string };
}

export function beginLocalStudioPublicPluginOAuth(pluginId:string,allowWrites=true) {
  if(!/^plg_[a-z0-9]+$/i.test(pluginId))throw new Error('plugin_id_invalid');
  return pluginCatalogRequest<{ok:boolean;authorize_url:string;status:string}>(
    'POST','/api/plugins/'+encodeURIComponent(pluginId)+'/oauth/start',
    {allow_writes:allowWrites,desktop:isPackagedDesktop()},
  );
}
/** Repository visibility is checked server-side against this account's sealed GitHub grant. */
export function listLocalStudioGitHubRepositories(connectionRef: string) {
  if (!/^github:[a-zA-Z0-9-]{1,39}$/.test(connectionRef)) throw new Error("github_connection_invalid");
  return pluginCatalogRequest<{
    ok: boolean;
    account: string;
    repositories: Array<{
      id:string; fullName:string; description:string; private:boolean; defaultBranch:string;
      updatedAt:string; htmlUrl:string; permissions:{pull:boolean;push:boolean;admin:boolean};
    }>;
    limitedTo:number;
    hasMore:boolean;
  }>("GET","/api/work/github/repos?connection_id="+encodeURIComponent(connectionRef));
}

export function beginLocalStudioGmailConnection(returnTo: string) {
  return pluginCatalogRequest<{ok:boolean;authorize_url:string}>(
    'POST','/api/work/gmail/oauth/start',{return_to:returnTo},
  );
}
/** Start the host-owned OAuth flow for a plugin discovered from agentsam_plugins.
 * No provider URLs, secrets or OAuth scopes are assembled by the IDE. */
export function beginLocalStudioRegisteredPluginOAuth(
  pluginId: string,
  returnTo: string,
  options: {packs?:string[];capabilities?:string[];connectionId?:string} = {},
) {
  if (!/^plg_[a-f0-9]{8,}$/i.test(pluginId)) throw new Error('oauth_plugin_id_invalid');
  return pluginCatalogRequest<{ok:boolean;authorize_url:string;plugin_id?:string;provider?:string}>(
    'POST','/api/work/connect/plugins/'+encodeURIComponent(pluginId)+'/start',{
      return_to:returnTo,
      ...(options.connectionId?{connection_id:options.connectionId}:{}),
      ...(options.packs?.length?{packs:options.packs}:{}),
      ...(options.capabilities?.length?{capabilities:options.capabilities}:{}),
    },
  );
}
export function beginLocalStudioConnectorOAuth(
  providerKey: string,
  returnTo: string,
  options: { connectionId?: string; requestedScopes?: string[] } = {},
) {
  if (!/^(google_drive|google_calendar|google_cloud|github)$/.test(providerKey)) throw new Error('connector_provider_invalid');
  return pluginCatalogRequest<{ok:boolean;authorize_url:string}>(
    'POST','/api/work/connect/'+providerKey+'/start',{
      return_to:returnTo,
      ...(options.connectionId?{connection_id:options.connectionId}:{}),
      ...(options.requestedScopes?.length?{requested_scopes:options.requestedScopes}:{}),
    },
  );
}
export function disconnectLocalStudioConnector(connectionRef: string) {
  const providerKey = connectionRef.split(':')[0] || '';
  if (!/^(google_drive|google_calendar|google_cloud|github)$/.test(providerKey)) throw new Error('connector_provider_invalid');
  return pluginCatalogRequest<{ok:boolean}>(
    'POST','/api/work/connect/'+providerKey+'/disconnect',{connection_id:connectionRef},
  );
}
export function disconnectLocalStudioGmail(connectionRef: string) {
  return pluginCatalogRequest<{ok:boolean}>(
    'POST','/api/work/gmail/disconnect',{connection_id:connectionRef},
  );
}
export function disconnectLocalStudioPublicPlugin(pluginId:string) {
  if(!/^plg_[a-z0-9]+$/i.test(pluginId))throw new Error('plugin_id_invalid');
  return pluginCatalogRequest<{ok:boolean;disconnected:boolean}>(
    'POST','/api/plugins/'+encodeURIComponent(pluginId)+'/oauth/disconnect',{}
  );
}

/**
 * Machines & Runtimes provider evidence. Grant, discovery, registered
 * resources and exec/PTY are separate axes: a connected grant or a
 * discovered container/VM never implies an attachable terminal.
 */
export type RuntimeProviderResource = {
  instance_id: string;
  name: string;
  registered?: boolean;
  image?: string | null;
  instance_type?: string | null;
  instances?: {
    active: number; assigned: number; declared?: number | null;
    reported?: Array<{ id?: string | null; state?: string | null; location?: string | null }>;
    error?: string | null;
  } | null;
  project_name?: string | null;
  machine_type?: string | null;
  engine_verified?: boolean;
  exec_unavailable_reason?: string | null;
  provider_state?: string | null;
  provider: string;
  substrate: string;
  provider_product?: string | null;
  provider_resource_id?: string | null;
  provider_location?: string | null;
  status: string;
  classification?: string | null;
  ownership?: string | null;
  health?: string;
  attachable?: boolean;
  exec_available?: boolean;
  pty_available?: boolean;
  project_id?: string | null;
  zone?: string | null;
  verified_at?: string | null;
};

export type RuntimeProviderEvidence = {
  observed_at: string;
  providers: {
    cloudflare: {
      grant: {
        state: string;
        accounts: Array<{
          cloudflare_account_id: string;
          label?: string | null;
          state?: string;
          granted_scopes?: string[];
          containers_scope?: boolean;
          preferred?: boolean;
        }>;
      };
      discovery: { state: string; verified_at?: string | null; operation?: string };
      resources: RuntimeProviderResource[];
      sandbox?: { state: string; exec?: boolean; pty?: boolean; reason?: string; sandbox_id?: string; container_running?: boolean; verified_at?: string };
      create?: { available: boolean; reason?: string | null; required_scope?: string; remediation?: string; sandbox_id?: string | null };
      capabilities: { exec: boolean; pty: boolean; reason?: string };
    };
    google_cloud: {
      grant: {
        state: string;
        connections: Array<{
          account_identifier: string;
          installation_id?: string | null;
          state?: string;
          granted_scopes?: string[];
          read_scope?: boolean;
          create_scope?: boolean;
          projects?: Array<{ project_id: string; name?: string }>;
          selected_project_id?: string | null;
          project_selection_required?: boolean;
        }>;
      };
      discovery: { state: string; verified_at?: string | null; operation?: string };
      resources: RuntimeProviderResource[];
      create: {
        available: boolean; reason?: string | null; required_scope?: string; remediation?: string;
        cost_confirmation_required?: boolean;
        allowlist?: {
          zones: string[]; machine_types: string[];
          images: Array<{ id: string; label: string }>;
          disk_gb: { min: number; max: number; default: number };
        };
      };
      capabilities: { exec: boolean; pty: boolean; reason?: string };
    };
    local_containers: {
      docker: { state: string; verified_at?: string | null; provenance?: string; containers: RuntimeProviderResource[] };
      apple_container: { state: string; verified_at?: string | null; provenance?: string; containers: RuntimeProviderResource[] };
      capabilities: { exec: boolean; pty: boolean; reason?: string };
    };
  };
};

export async function getRuntimeProviderEvidence(): Promise<RuntimeProviderEvidence> {
  const response = await connectionRequest<{ ok: boolean; evidence: RuntimeProviderEvidence }>(
    "/api/machines/providers/evidence",
  );
  return response.evidence;
}

export type RuntimeProviderDiscoveryResult = {
  ok: boolean;
  provider?: string;
  discovery?: { state: string; verified_at?: string };
  applications?: Array<{ name: string; classification: string; status: string }>;
  virtual_machines?: Array<{ name: string; project_id: string; zone?: string | null; status: string }>;
  projects?: Array<{ project_id: string; name?: string }>;
  project_selection_required?: boolean;
  project_errors?: Array<{ code: string; project_id?: string | null }>;
  error?: string;
  remediation?: string;
};

export async function discoverRuntimeProvider(
  provider: "cloudflare" | "google_cloud",
  body: Record<string, unknown> = {},
): Promise<RuntimeProviderDiscoveryResult> {
  try {
    return await connectionRequest<RuntimeProviderDiscoveryResult>(
      `/api/machines/providers/${provider}/discover`,
      { method: "POST", body },
    );
  } catch (error) {
    const payload = error instanceof LocalStudioConnectionError
      ? (error.payload as RuntimeProviderDiscoveryResult | null) : null;
    return {
      ok: false,
      provider,
      error: payload?.error || (error instanceof Error ? error.message : "discovery_failed"),
      remediation: payload?.remediation,
    };
  }
}

export async function reportLocalContainers(body: {
  provider: "docker" | "apple_container";
  connection_id: string;
  context?: string;
  engine_verified: boolean;
  containers: Array<{ id: string; name?: string; image?: string; state?: string }>;
}): Promise<{ ok: boolean; registered?: number; verified_at?: string }> {
  return connectionRequest("/api/machines/providers/local-containers/report", {
    method: "POST",
    body,
  });
}

export type ProviderCreateResult = {
  ok: boolean;
  provider?: string;
  instance_id?: string;
  connection_id?: string;
  sandbox_id?: string;
  attachable?: boolean;
  exec_available?: boolean;
  pty_available?: boolean;
  name?: string;
  project_id?: string;
  zone?: string;
  machine_type?: string;
  status?: string;
  operation_id?: string | null;
  operation_status?: string;
  command?: string;
  enrollment_expires_at?: number | null;
  next?: string;
  error?: string;
  remediation?: string;
  requested_scopes?: string[];
  consent?: { provider: string; account_identifier?: string; requested_scopes: string[] };
};

async function providerAction(path: string, body: Record<string, unknown>): Promise<ProviderCreateResult> {
  try {
    return await connectionRequest<ProviderCreateResult>(path, { method: "POST", body });
  } catch (error) {
    const payload = error instanceof LocalStudioConnectionError
      ? (error.payload as ProviderCreateResult | null) : null;
    return {
      ok: false,
      error: payload?.error || (error instanceof Error ? error.message : "provider_action_failed"),
      remediation: payload?.remediation,
      requested_scopes: payload?.requested_scopes,
      consent: payload?.consent,
    };
  }
}

/** Create/connect the per-account Cloudflare sandbox (health-probed). */
export const createCloudflareSandbox = () =>
  providerAction("/api/machines/providers/cloudflare/sandbox/create", {});

/** Create a Google Cloud VM from the allowlist; confirm_cost is explicit. */
export const createGoogleCloudVm = (body: {
  project_id: string; zone: string; machine_type: string; image: string;
  name?: string; disk_gb?: number; confirm_cost: boolean; account_identifier?: string;
}) => providerAction("/api/machines/providers/google_cloud/create", { ...body });

/** Mint expiring enrollment for an existing VM; returns the run command. */
export const connectGoogleCloudVm = (instanceId: string) =>
  providerAction("/api/machines/providers/google_cloud/connect", { instance_id: instanceId });

export async function pollGoogleCloudOperation(query: {
  project_id: string; zone: string; operation_id: string; instance_id?: string;
}): Promise<ProviderCreateResult & { done?: boolean }> {
  const params = new URLSearchParams(
    Object.entries(query).filter(([, value]) => value) as Array<[string, string]>,
  );
  try {
    return await connectionRequest(`/api/machines/providers/google_cloud/operation?${params}`);
  } catch (error) {
    const payload = error instanceof LocalStudioConnectionError
      ? (error.payload as ProviderCreateResult | null) : null;
    return { ok: false, error: payload?.error || "google_operation_poll_failed", remediation: payload?.remediation };
  }
}
