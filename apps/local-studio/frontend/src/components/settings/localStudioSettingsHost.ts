import { passkeyForChange } from "@/lib/security/passkeys";
import { vaultRequest } from "@/lib/vault/client";
import { offlineFetch } from "@/lib/offline/sync";
import { INNERANIMAL_COMPANIONS } from "../../../agentsam/companions";
import { listStudioThemes, themeManagement } from "@/lib/themes/inventory";
import { studioAccountHost } from "@/lib/account/account-host";
import { studioExecutionEnvironmentsHost } from "./execution-environments-host";
import { THEME_PROJECTS_CHANGED } from "@/lib/themes/projects";
import type {
  HealthState,
  SettingsCapabilities,
  SettingsCatalogItem,
  SettingsAgent,
  SettingsAgentDraft,
  SettingsAgentIdentity,
  SettingsAgentPolicy,
  SettingsGeneralPreferences,
  SettingsCatalogKind,
  SettingsHost,
  SettingsCredential,
  SettingsCredentialAccess,
  SettingsCredentialSubject,
  SettingsVaultDiagnostic,
  SettingsMintInput,
  SettingsMintResult,
  SettingsPermissionOption,
  SettingsSecret,
  SettingsSecretInput,
  SettingsService,
  SettingsServiceRegistry,
  SettingsModel,
  SettingsNotificationProfile,
  SettingsNotificationProfileUpdate,
  SettingsPushDevice, SettingsNotifyChannels,
  SettingsPlugin,
  SettingsPlatformPlugin,
  SettingsSnapshot,
  SettingsStorageTarget,
  SettingsStoragePreferenceInput,
  SettingsWidget,
} from "@inneranimalmedia/agentsam-settings/contracts";
import {
  normalizeBillingApi, safeBillingUrl, BILLING_NOT_CONFIGURED,
  normalizeVerifiedToolUsage,
} from "@inneranimalmedia/agentsam-settings/contracts";
import {
  getDesktopWorkspaceContext,
  identitySessionExists,
  isPackagedDesktop,
  openExternalUrl,
} from "@/lib/desktop/tauri";
import {
  MODEL_INVENTORY_CHANGED_EVENT,
  loadEffectiveModelInventory,
} from "@/lib/work/model-inventory";
import type { StudioInventoryModel } from "@/lib/work/models";
import { verifiedModelControls } from "@inneranimalmedia/agentsam-sdk/models/inventory";
import {
  discoverLocalStudioPlugins,
  installLocalStudioPublicPlugin,
  registerLocalStudioMcpServer,
  checkLocalStudioPluginHealth,
  removeLocalStudioPublicPlugin,
  beginLocalStudioRegisteredPluginOAuth,
  disconnectLocalStudioConnector,
  beginLocalStudioPublicPluginOAuth,
  disconnectLocalStudioGmail,
  disconnectLocalStudioPublicPlugin,
  disconnectLocalStudioProvider,
  listLocalStudioConnections,
  listLocalStudioGitHubRepositories,
  startLocalStudioProviderConnection,
  updateLocalStudioPlugin,
  uninstallLocalStudioPlugin,
  listLocalStudioPluginTools,
  uploadLocalStudioPluginIcon,
  clearLocalStudioPluginIcon,
  deleteLocalStudioPlugin,
  fetchLocalStudioPluginPackage,
  uploadLocalStudioPluginVersion,
  type LocalStudioPluginRecord,
} from "@/lib/connections/client";
import { projectSettingsStorageTargets, type CloudflareStorageDiscovery, type StorageSettingsResponse } from "@/lib/storage/settings-targets";
import {
  listLocalStudioWidgets,
  subscribeLocalStudioWidgets,
} from "@/lib/widgets/preferences";
import {
  loadAccountWidgets, installAccountWidget, uninstallAccountWidget,
  updateAccountWidget, type AccountWidget,
} from "@/lib/widgets/account-widgets";
import { useWorkStore } from "@/lib/work/store";
import { COMMANDS } from "@/lib/commands/native-commands";


import { SETTINGS_CATALOG_CHANGED_EVENT, buildConnectionReturnUrl } from "@/lib/desktop/connection-deep-link";

function applyCatalogOverlay(snapshot: SettingsSnapshot): SettingsSnapshot {
  // The old catalog overlay is no longer treated as runtime authority.
  // Only verified host registries can populate Settings inventory.
  return snapshot;
}

function formatContextWindow(value?: number | null): string {
  const tokens = Number(value || 0);
  if (!Number.isFinite(tokens) || tokens <= 0) return "—";
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 ? 1 : 0)}m`;
  return `${Math.round(tokens / 1000)}k`;
}

function settingsModel(
  model: StudioInventoryModel,
  source: string | null,
  selected: boolean,
  verifiedAt: string | null,
): SettingsModel {
  return {
    id: model.provider + ":" + model.model_id,
    modelId: model.model_id,
    name: model.label || model.model_id,
    provider: model.provider,
    tier: model.service_tiers?.[0] || "default",
    context: formatContextWindow(model.context_window),
    status: model.availability_status && model.availability_status !== "available"
      ? "attention"
      : model.chat_eligible === true ? "healthy" : "unknown",
    enabled: model.availability_status !== "not_returned"
      && model.availability_status !== "stale"
      && model.chat_eligible === true,
    source: model.credential_source || source,
    selected,
    verifiedAt,
    credentialId: model.credential_id || null,
    credentialName: model.credential_name || null,
    credentialLast4: model.credential_last4 || null,
    availabilityStatus: model.availability_status || "available",
    eligibilityReason: model.eligibility_reason || null,
    visible: model.visible !== false,
    reasoningEfforts: verifiedModelControls({ ...model, model_key: model.model_key ?? undefined }).reasoning_efforts,
  };
}


function pluginHealthState(plugin: LocalStudioPluginRecord): HealthState {
  if (!plugin.is_enabled || plugin.health_status === "disabled") return "unknown";
  if (plugin.health_status === "healthy") return "healthy";
  if (["auth_error", "unhealthy", "unreachable"].includes(plugin.health_status)) return "attention";
  // A provider pack that has not been authorized yet is not a failed connection.
  // Its setup status and permission-pack details explain the next action.
  if (plugin.setup_status !== "connected") return "unknown";
  return plugin.health_status === "degraded" ? "attention" : "unknown";
}

function cloudflarePermissionPack(plugin: LocalStudioPluginRecord) {
  const pack = plugin.permission_pack;
  if (plugin.provider_key !== "cloudflare" || !pack) return null;
  return {
    id: pack.id,
    label: pack.label,
    description: pack.description,
    grantedScopeCount: pack.granted_scope_count,
    requiredScopeCount: pack.required_scope_count,
    missingScopes: pack.missing_scopes,
    refreshTokenAvailable: pack.refresh_token_available,
    capabilities: pack.capabilities,
  };
}

function announcePluginsChanged() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(SETTINGS_CATALOG_CHANGED_EVENT));
  window.dispatchEvent(new Event("agentsam:plugins-changed"));
}

function settingsPlugin(plugin: LocalStudioPluginRecord): SettingsPlugin {
  return {
    id: plugin.id,
    pluginKey: plugin.plugin_key,
    providerKey: plugin.provider_key,
    installationKey: plugin.installation_key,
    uiDestination: plugin.ui_destination,
    environment: plugin.environment,
    kind: plugin.plugin_kind,
    category: plugin.category,
    installedAt: plugin.installed_at || null,
    version: plugin.version || null,
    endpointUrl: plugin.endpoint_url || null,
    ownedByAccount: plugin.owned_by_account === true,
    name: plugin.display_name_override || plugin.display_name,
    subtitle: plugin.description_override || plugin.description || plugin.provider_key + " " + plugin.plugin_kind,
    status: pluginHealthState(plugin),
    meta: plugin.setup_status,
    transport: plugin.transport,
    authType: plugin.auth_type,
    setupStatus: plugin.setup_status,
    healthStatus: plugin.health_status,
    healthStrategy: plugin.health_strategy,
    enabled: plugin.is_enabled,
    composerVisible: plugin.composer_visible,
    settingsVisible: plugin.settings_visible,
    setupUrl: plugin.setup_url || null,
    disconnectUrl: plugin.disconnect_url || null,
    connectionRef: plugin.connection_ref || null,
    iconUrl: plugin.icon_url_override || plugin.icon_url || null,
    iconDarkUrl: plugin.icon_dark_url_override || plugin.icon_dark_url || null,
    iconAlt: plugin.icon_alt_override || plugin.icon_alt || null,
    iconFit: plugin.icon_fit || "contain",
    capabilities: plugin.capabilities || [],
    toolLanes: plugin.tool_lanes || [],
    toolCount: plugin.tool_count || 0,
    permissionPack: cloudflarePermissionPack(plugin),
    githubAppInstallations: plugin.provider_key === "github" && plugin.github_app_installations
      ? plugin.github_app_installations.map((row) => ({
          accountLogin: row.account_login,
          accountType: row.account_type,
          repositorySelection: row.repository_selection,
          repositoryCount: row.repository_count,
          status: row.status,
          permissionsStatus: row.permissions_status,
          lastSyncedAt: row.last_synced_at,
          permissions: row.permissions || {},
        }))
      : null,
    lastHealthAt: plugin.last_health_at || null,
    lastHealthyAt: plugin.last_healthy_at || null,
    lastErrorCode: plugin.last_error_code || null,
    lastErrorMessage: plugin.last_error_message || null,
  };
}

function settingsWidgets(catalog: AccountWidget[] | null = null): SettingsWidget[] {
  const curated = listLocalStudioWidgets();
  const curatedById = new Map(curated.map(widget => [widget.id, widget]));
  if (!catalog) return curated.map(widget => ({
    id: widget.id,
    name: widget.title,
    description: widget.description || "",
    kind: widget.kind,
    icon: widget.icon || null,
    sizes: [...widget.sizes],
    visible: false,
    removable: false,
    source: widget.source,
    preferenceScope: "Account widgets unavailable",
    deeplink: null,
    category: widget.category,
    tags: [...(widget.tags ?? [])],
    availability: widget.availability,
    ownerPackage: widget.ownerPackage,
    requiredProvider: 'requiredProvider' in widget ? widget.requiredProvider : undefined,
    installed: false,
    installable: false,
  }));
  return catalog.map(widget => {
    const definition = curatedById.get(widget.key);
    return {
      id: widget.key,
      name: widget.title,
      description: widget.description,
      kind: definition?.kind ?? widget.key,
      icon: widget.icon ?? definition?.icon ?? null,
      sizes: widget.sizes,
      visible: widget.installed && !widget.hidden,
      removable: widget.installed,
      source: widget.available ? 'Packaged Workbench widget' : 'Catalog concept · preview only',
      preferenceScope: 'Your account · New Tab',
      deeplink: null,
      category: widget.category,
      tags: [...(definition?.tags ?? [])],
      availability: widget.available ? 'ready' as const : 'demo' as const,
      ownerPackage: widget.ownerPackage ?? definition?.ownerPackage,
      requiredProvider: widget.requiredProvider ?? (definition && 'requiredProvider' in definition ? definition.requiredProvider : undefined),
      installed: widget.installed,
      installable: widget.available,
      pinned: widget.pinned,
      sizeClass: widget.sizeClass,
      configuration: widget.configuration,
    };
  });
}

/**
 * All Settings requests use the same Worker API as the web host.
 * The packaged-desktop fetch adapter supplies the Keychain-backed session.
 */
/** Saved-key changes share the vault client's Touch ID / passkey prompt. */
async function changeSecret(path:string,method:"POST"|"DELETE",body?:unknown) {
  const {ok,status,data}=await vaultRequest<{error?:string}>(path,{method,body});
  if(!ok)throw new Error(data.error||"settings_request_failed_"+status);
}

async function settingsRequest<T extends {ok?:boolean;error?:string}>(
  path:string,method:"GET"|"POST"|"PUT"|"PATCH"|"DELETE"="GET",body?:unknown,
):Promise<T> {
  // Allowlisted prefs/notification reads+writes work offline (cached read,
  // queued write replayed on reconnect); everything else passes through.
  const response=await offlineFetch(path,{method,credentials:"same-origin",
    headers:{accept:"application/json",...(body===undefined?{}:{"content-type":"application/json"})},
    body:body===undefined?undefined:JSON.stringify(body),
  });
  const payload=await response.json().catch(()=>({ok:false,error:"settings_invalid_response"} as T));
  if(response.status>=400||payload.ok!==true)throw new Error(payload.error||"settings_request_failed_"+response.status);
  return payload;
}

export const studioHooksApi = {
  list: () => settingsRequest<{ok:boolean;hooks?:StudioHookApiRecord[];access?:CatalogAccess;events?:Array<{value:string;label:string;detail:string}>}>("/api/settings/hooks"),
  workflows: () => settingsRequest<{ok:boolean;workflows?:Array<{id:string;name:string;workflowKey:string;revision:number;accountId:string;accountName:string}>}>("/api/settings/hooks/workflows"),
  executions: (id:string) => settingsRequest<{ok:boolean;executions?:Array<{id:string;status:string;eventType:string|null;action:string|null;actor:string|null;targetType:string|null;targetId:string|null;workflowRunId:string|null;durationMs:number|null;ranAt:string|null}>}>("/api/settings/hooks/"+encodeURIComponent(id)+"/executions"),
  create: (value:Record<string,unknown>) => settingsRequest<{ok:boolean;id:string}>("/api/settings/hooks","POST",value),
  update: (id:string,value:Record<string,unknown>) => settingsRequest<{ok:boolean;id:string}>("/api/settings/hooks/"+encodeURIComponent(id),"PUT",value),
  toggle: (id:string,enabled:boolean) => settingsRequest<{ok:boolean;enabled:boolean}>("/api/settings/hooks/"+encodeURIComponent(id)+"/enabled","PUT",{enabled}),
  archive: (id:string) => settingsRequest<{ok:boolean;archived:boolean}>("/api/settings/hooks/"+encodeURIComponent(id),"DELETE"),
};

function unixDate(value?: number | null, missing = "Unavailable"): string {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? new Date(value * 1000).toISOString() : missing;
}

function mapSettingsCredential(row: any): SettingsCredential {
  const scopes = Array.isArray(row.scopes) ? row.scopes : (() => {
    try { return JSON.parse(String(row.scopes_json || "null")); } catch { return null; }
  })();
  const safeScopes = Array.isArray(scopes) ? scopes.filter((scope): scope is string => typeof scope === "string") : undefined;
  const expiresAtUnix = row.expires_at_unix == null ? null : Number(row.expires_at_unix);
  const revokedAtUnix = row.revoked_at_unix == null ? null : Number(row.revoked_at_unix);
  const status = revokedAtUnix ? "revoked" : expiresAtUnix && expiresAtUnix <= Math.floor(Date.now() / 1000) ? "expired" : "active";
  const kind = row.authority_type === "service" || row.kind === "service" ? "service" : "account";
  const prefix = String(row.prefix || "");
  const usage = row.usage && typeof row.usage === "object" ? row.usage : null;
  const finite = (value:unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;
  const monthlySpendUsd = typeof row.monthly_spend_usd === "number" && Number.isFinite(row.monthly_spend_usd) ? row.monthly_spend_usd : null;
  return {
    id: String(row.id), name: String(row.name || row.label || "AgentSam credential"),
    kind, status, accountId: typeof row.account_id === "string" ? row.account_id : undefined,
    trackingId: String(row.tracking_id || row.id), secretPreview: prefix,
    created: unixDate(Number(row.created_at_unix || 0)), expires: unixDate(expiresAtUnix, "No expiration"),
    lastUsed: unixDate(row.last_used_at_unix == null ? null : Number(row.last_used_at_unix)),
    createdBy: String(row.minted_by || "Unavailable"),
    permissions: safeScopes?.includes("*") ? "Account wildcard" : safeScopes ? String(safeScopes.length) + " permissions" : "Unavailable",
    monthlySpend: monthlySpendUsd == null ? "Unavailable" : new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" }).format(monthlySpendUsd),
    monthlySpendUsd, observedUsage: usage && (usage.status === "partial" || usage.status === "unavailable") ? {
      status: usage.status, source: typeof usage.source === "string" ? usage.source : "unavailable",
      reservations: finite(usage.reservations), observations: finite(usage.observations),
      reservedUnits: finite(usage.reserved_units), observedUnits: finite(usage.observed_units),
      periodStartUnix: finite(usage.period_start_unix), periodEndUnix: finite(usage.period_end_unix),
    } : undefined, prefix, env: row.env || (kind === "service" ? "AGENTSAM_BRIDGE_KEY" : "AGENTSAM_API_KEY"),
    authorityType: row.authority_type === "service" || row.authority_type === "delegated" ? row.authority_type : undefined,
    clientType: ["cli","ci","agent","integration"].includes(row.client_type) ? row.client_type : undefined,
    subjectType: ["account","repo","instance","connection"].includes(row.subject_type) ? row.subject_type : undefined,
    subjectId: row.subject_id || undefined, mintedBy: row.minted_by || undefined, scopes: safeScopes,
    createdAtUnix: Number(row.created_at_unix || 0), expiresAtUnix,
    lastUsedAtUnix: row.last_used_at_unix == null ? null : Number(row.last_used_at_unix),
    rotatedFrom: row.rotated_from || null,
  };
}
function mapSettingsSecret(row: any): SettingsSecret {
  return {
    id: String(row.id), name: String(row.name || row.secret_name || ""),
    service: String(row.service || row.service_name || ""), type: row.type || row.secret_type || "api_key",
    kind: typeof row.kind === "string" ? row.kind : undefined,
    description: row.description || null, isActive: row.is_active !== 0 && row.is_active !== false,
    expiresAt: row.expires_at == null ? null : Number(row.expires_at),
    lastUsedAt: row.last_used_at == null ? null : Number(row.last_used_at),
    usageCount: typeof row.usage_count === "number" ? row.usage_count : null,
    createdAt: Number(row.created_at || 0), updatedAt: Number(row.updated_at || 0), last4: row.last4 || null,
    cryptoFormat: row.crypto_format || null, validationStatus: row.validation_status || null,
    validatedAt: row.validated_at == null ? null : Number(row.validated_at),
    isDefaultConnection: row.is_default_connection === true,
  };
}
function mapSettingsService(row: any): SettingsService {
  let metadata: Record<string, unknown> = {};
  try { metadata = typeof row.metadata === "object" && row.metadata ? row.metadata : JSON.parse(String(row.metadata_json || "{}")); } catch {}
  const fields = Array.isArray(metadata.credential_fields) ? metadata.credential_fields : [];
  const capabilities = Array.isArray(metadata.capabilities) ? metadata.capabilities.filter((value):value is string => typeof value === "string") : [];
  const credentialEligible = typeof row.credential_eligible === "boolean" ? row.credential_eligible
    : metadata.internal !== true && metadata.credential_storage !== "none"
      && metadata.credential_storage !== "agentsam_api_credentials" && metadata.credential_kind !== "agentsam_api_credential";
  return {
    serviceName: String(row.service_name), label: String(row.label), kind: String(row.kind || "other"),
    description: row.description || (typeof metadata.description === "string" ? metadata.description : null),
    credentialType: row.credential_type || "api_key", credentialEligible,
    credentialFields: fields, capabilities, metadata,
    isActive: row.is_active !== 0 && row.is_active !== false,
    isSystem: row.is_system === 1 || row.is_system === true, sortPriority: Number(row.sort_priority || 50),
  };
}

const PUSH_WORKER_URL="/push-sw.js";
function pushSupported(){
  return typeof window!=="undefined"&&"serviceWorker" in navigator&&"PushManager" in window&&"Notification" in window;
}
function applicationServerKey(publicKey:string){
  const pad="=".repeat((4-publicKey.length%4)%4);
  const raw=atob((publicKey+pad).replace(/-/g,"+").replace(/_/g,"/"));
  return Uint8Array.from(raw,c=>c.charCodeAt(0));
}
async function pushRegistration(){
  return navigator.serviceWorker.register(PUSH_WORKER_URL,{scope:"/",updateViaCache:"none"}).then(()=>navigator.serviceWorker.ready);
}
/** Push for this device. The server owns VAPID; the browser only ever sees the public key. */
const pushDevice:SettingsPushDevice={
  async state(){
    if(!pushSupported())return{supported:false,unsupportedReason:isPackagedDesktop()?"The Mac app can't receive web push. Turn it on from AgentSam in a browser or on your phone, or use iMessage.":undefined,permission:"unsupported",subscribed:false,configured:false,deviceCount:0};
    const [key,devices,registration]=await Promise.all([
      settingsRequest<{ok?:boolean;error?:string;public_key?:string}>("/api/push/vapid-key").catch(()=>null),
      settingsRequest<{ok?:boolean;error?:string;count?:number}>("/api/push/devices").catch(()=>null),
      navigator.serviceWorker.getRegistration(PUSH_WORKER_URL).catch(()=>undefined),
    ]);
    const subscription=await registration?.pushManager.getSubscription();
    return{supported:true,permission:Notification.permission,subscribed:!!subscription,configured:!!key?.public_key,deviceCount:devices?.count??0};
  },
  async enable(){
    if(!pushSupported())throw new Error("push_unsupported");
    const key=await settingsRequest<{ok?:boolean;error?:string;public_key?:string}>("/api/push/vapid-key");
    const permission=Notification.permission==="granted"?"granted":await Notification.requestPermission();
    if(permission!=="granted")throw new Error("permission_denied");
    const registration=await pushRegistration();
    const wanted=applicationServerKey(String(key.public_key));
    let existing=await registration.pushManager.getSubscription();
    const existingKey=existing?.options?.applicationServerKey?new Uint8Array(existing.options.applicationServerKey):null;
    if(existing&&(!existingKey||existingKey.length!==wanted.length||existingKey.some((b,i)=>b!==wanted[i]))){
      // Subscription was minted under an old VAPID key: it can never receive
      // again, so replace it instead of re-registering a dead endpoint.
      await settingsRequest("/api/push/subscribe","DELETE",{endpoint:existing.endpoint}).catch(()=>null);
      await existing.unsubscribe().catch(()=>false);
      existing=null;
    }
    const subscription=existing||await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:wanted});
    await settingsRequest("/api/push/subscribe","POST",{subscription:subscription.toJSON(),label:navigator.platform||null});
  },
  async disable(){
    const registration=await navigator.serviceWorker.getRegistration(PUSH_WORKER_URL);
    const subscription=await registration?.pushManager.getSubscription();
    if(!subscription)return;
    await settingsRequest("/api/push/subscribe","DELETE",{endpoint:subscription.endpoint});
    await subscription.unsubscribe();
  },
  async sendTest(){
    await settingsRequest("/api/push/test","POST",{});
  },
};
const notifyChannels:SettingsNotifyChannels={
  async status(){
    return settingsRequest("/api/notify/status");
  },
  async test(channel){
    await settingsRequest("/api/notify/test","POST",{channel});
  },
};
/** Read the real account-scoped tool ledger, never a fixture cost estimate. */
async function readAccountToolUsage(){
  try{
    const response=await fetch("/api/analytics/tool-usage?range=30d",{
      credentials:"same-origin",headers:{accept:"application/json"},
    });
    if(!response.ok || !response.headers.get("content-type")?.includes("application/json"))return [];
    return normalizeVerifiedToolUsage(await response.json());
  }catch{return [];}
}

/** Only read same-origin, session-scoped billing API routes when this host exposes them. */
async function billingGet(path:string):Promise<unknown>{
  const response=await fetch(path,{credentials:"same-origin",headers:{accept:"application/json"}});
  if(response.status===404)throw new Error("billing_not_configured");
  if(!response.ok)throw new Error("billing_request_failed");
  const contentType=response.headers.get("content-type")||"";
  if(!contentType.includes("application/json"))throw new Error("billing_invalid_response");
  return response.json();
}
async function readAccountBilling(){
  try {
    const [subscriptions,invoices]=await Promise.all([
      billingGet("/api/billing"),billingGet("/api/billing/invoices"),
    ]);
    return normalizeBillingApi(subscriptions,invoices);
  }catch(error){
    return {...BILLING_NOT_CONFIGURED,
      state:error instanceof Error&&error.message==="billing_not_configured"?"not_configured" as const:"unavailable" as const,
      message:error instanceof Error&&error.message==="billing_not_configured"
        ?"Billing has not been enabled on this application host."
        :"The billing service could not verify your current records."};
  }
}
async function openAccountBillingPortal(){
  const response=await fetch("/api/billing/portal",{method:"POST",credentials:"same-origin",
    headers:{"content-type":"application/json",accept:"application/json"},body:"{}"});
  if(!response.ok)throw new Error("billing_portal_request_failed");
  const payload=await response.json() as {portal_url?:string};
  const target=safeBillingUrl(payload.portal_url||null);
  if(!target)throw new Error("billing_portal_invalid_url");
  window.location.assign(target);
}

type StudioSkillApiRecord = {
  id:string;name:string;description:string;trigger:string;content:string;readOnly?:boolean;
};
type StudioRuleApiRecord = {
  id:string;name:string;content:string;enabled:boolean;applyMode:string;globs:string;
};
type StudioHookApiRecord = {
  id:string;name:string;subtitle:string;description?:string;status:"healthy"|"attention"|"blocked"|"unknown";
  meta:string;enabled:boolean;readOnly:boolean;canToggle?:boolean;trigger:string;provider:string;handlerType:string;
  eventType:string|null;runCount:number;lastRunAt:string|null;lastStatus:string|null;
  lastDurationMs?:number|null;priority:number;workflowId:string|null;workflowName?:string|null;
};
type CatalogAccess = NonNullable<SettingsSnapshot["catalogAccess"]>[SettingsCatalogKind];
function isStudioRuleRecord(value:unknown):value is StudioRuleApiRecord {
  if(!value||typeof value!=="object")return false;
  const record=value as Record<string,unknown>;
  return ["id","name","content","applyMode","globs"].every(key=>typeof record[key]==="string")
    && typeof record.enabled==="boolean";
}
/**
 * The adapter's capabilities are the operations it actually implements, so the
 * list cannot drift from the code. Per-registry permissions for the signed-in
 * account come from the service in SettingsSnapshot.catalogAccess.
 */
const HOST_CAPABILITY_METHODS:Array<[string,keyof SettingsHost]> = [
  ["settings.read","snapshot"],["settings.write","updateGeneralPreferences"],
  ["agents.write","saveAgent"],["agents.policy","updateAgentPolicy"],
  ["plugins.read","discoverPlugins"],["plugins.write","setPluginEnabled"],
  ["widgets.write","setWidgetVisible"],["catalog.write","upsertCatalogItem"],
  ["catalog.remove","removeCatalogItem"],["catalog.toggle","setCatalogItemEnabled"],
  ["themes.write","updateTheme"],["billing.read","readBilling"],
];
function describeHostCapabilities(host:SettingsHost):SettingsCapabilities {
  return {host:"local-studio",capabilities:HOST_CAPABILITY_METHODS.map(([id,method])=>({
    id,available:typeof host[method]==="function",
  }))};
}
function isStudioSkillRecord(value:unknown):value is StudioSkillApiRecord {
  if(!value||typeof value!=="object")return false;
  const record=value as Record<string,unknown>;
  return ["id","name","description","trigger","content"].every(key=>typeof record[key]==="string");
}
async function skillRequest(path="",init?:RequestInit) {
  const body=init?.body?JSON.parse(String(init.body)):undefined;
  return settingsRequest<{ok:boolean;skills?:unknown[];access?:CatalogAccess;error?:string}>(
    "/api/settings/skills"+path,(init?.method||"GET") as "GET"|"POST"|"PUT"|"DELETE",body);
}
type AgentApiRecord = SettingsAgent & {modelId:string;active:boolean};
async function loadGeneralSettings():Promise<SettingsGeneralPreferences>{
  const data=await settingsRequest<{ok:boolean;preferences:SettingsGeneralPreferences}>(
    "/api/settings/preferences");
  return data.preferences;
}

async function loadNotificationSettings():Promise<SettingsNotificationProfile>{
  const data=await settingsRequest<{ok:boolean;settings:SettingsNotificationProfile}>(
    "/api/settings/notifications");
  return data.settings;
}

async function loadAgentSettings():Promise<{
  agents:SettingsAgent[];templates:SettingsAgent[];policy:SettingsAgentPolicy;
}> {
  const [agents,policy]=await Promise.all([
    settingsRequest<{ok:boolean;agents:AgentApiRecord[];templates:AgentApiRecord[]}>("/api/settings/agents"),
    settingsRequest<{ok:boolean;policy:SettingsAgentPolicy}>("/api/settings/agents/policy"),
  ]);
  const normalize=(item:AgentApiRecord):SettingsAgent=>({
    ...item,role:item.slug||"Agent",
    model:item.modelId||"No model assigned",
    detail:item.description||"Saved agent definition",
    status:"unknown",
  });
  return {agents:(agents.agents||[]).map(normalize),
    templates:(agents.templates||[]).map(normalize),policy:policy.policy};
}

async function loadAccountSkills():Promise<{items:SettingsCatalogItem[];access?:CatalogAccess}> {
  const data=await skillRequest();
  return {access:data.access,items:(data.skills||[]).filter(isStudioSkillRecord).map(skill=>({
    id:skill.id,name:skill.name,subtitle:skill.description,
    meta:skill.trigger,trigger:skill.trigger,content:skill.content,status:"healthy" as const,
    readOnly:skill.readOnly===true,
  }))};
}

async function loadAccountRules():Promise<{items:SettingsCatalogItem[];access?:CatalogAccess}> {
  const data=await settingsRequest<{ok:boolean;rules?:unknown[];access?:CatalogAccess}>("/api/settings/rules");
  return {access:data.access,items:(data.rules||[]).filter(isStudioRuleRecord).map(rule=>({
    id:rule.id,name:rule.name,subtitle:"",content:rule.content,
    status:rule.enabled?"healthy" as const:"unknown" as const,
    enabled:rule.enabled,applyMode:rule.applyMode,globs:rule.globs,
  }))};
}
function isStudioHookRecord(value:unknown):value is StudioHookApiRecord {
  if(!value||typeof value!=="object")return false;
  const record=value as Record<string,unknown>;
  return ["id","name","subtitle","meta","trigger","provider","handlerType"].every(key=>typeof record[key]==="string")
    && typeof record.enabled==="boolean" && typeof record.readOnly==="boolean"
    && typeof record.runCount==="number" && typeof record.priority==="number";
}
async function loadAccountHooks():Promise<{items:SettingsCatalogItem[];access?:CatalogAccess}> {
  const data=await settingsRequest<{ok:boolean;hooks?:unknown[];access?:CatalogAccess}>("/api/settings/hooks");
  return {access:data.access,items:(data.hooks||[]).filter(isStudioHookRecord).map(hook=>({
    id:hook.id,name:hook.name,subtitle:hook.subtitle,description:hook.description||hook.subtitle,meta:hook.meta,
    status:hook.status,enabled:hook.enabled,readOnly:hook.readOnly,
    trigger:hook.trigger,provider:hook.provider,handlerType:hook.handlerType,
    eventType:hook.eventType||undefined,runCount:hook.runCount,lastRunAt:hook.lastRunAt||undefined,
    lastStatus:hook.lastStatus||undefined,lastDurationMs:hook.lastDurationMs||undefined,
    priority:hook.priority,workflowId:hook.workflowId||undefined,workflowName:hook.workflowName||undefined,
  }))};
}
function loadNativeCommandCatalog(preferences?:SettingsGeneralPreferences):SettingsCatalogItem[] {
  const visibility=preferences?.commandVisibility||{};
  return COMMANDS.filter(command=>command.palette===true).map(command=>{
    const enabled=visibility[command.id]!==false;
    return {
      id:command.id,
      name:command.title,
      subtitle:command.group+" action",
      status:"unknown",
      meta:"Command palette",
      trigger:command.id,
      group:command.group,
      shortcut:command.accel||"",
      enabled,
      paletteEligible:true,
      paletteVisible:enabled,
      readOnly:true,
    };
  });
}

async function loadPluginSettings() {
  return listLocalStudioConnections();
}

/** Cloudflare inventory is read from the existing OAuth discovery endpoint.
 * Browser/local capability and hosted provider health are reported separately.
 * A failed probe is unknown, never an empty bucket or healthy connection. */
async function loadStorageTargets(): Promise<SettingsStorageTarget[]> {
  const indexedDbAvailable = typeof indexedDB !== "undefined";
  const path = "/api/connections/cloudflare/resources?per_page=50&return_to=%2Fadmin%2Fsettings%2Fstorage";
  let cloudflare: CloudflareStorageDiscovery | null = null;
  try {
    const response = await fetch(path, {
      credentials: "same-origin",
      headers: { accept: "application/json" },
    });
    if (response.ok) cloudflare = await response.json() as CloudflareStorageDiscovery;
  } catch {
    // Do not convert failed provider discovery into fake empty/healthy resources.
  }
  // Storage prefs are account records, not proof of an authorized provider read/write.
  const settings=await settingsRequest<StorageSettingsResponse & {error?:string}>("/api/settings/storage")
    .catch(()=>null);
  const localCapabilities={
    opfs:typeof navigator!=="undefined" && typeof navigator.storage?.getDirectory==="function",
    deviceFsa:typeof window!=="undefined" && "showDirectoryPicker" in window,
  };
  return projectSettingsStorageTargets(indexedDbAvailable,cloudflare,settings,localCapabilities);
}

function emptySnapshot(): SettingsSnapshot {
  return {
    environmentLabel: "AgentSam",
    repositoryLabel: "Local runtime",
    health: "unknown",
    credentials: [],
    agents: [],
    agentTemplates: [],
    agentPolicy: null,
    agentError: null,
    models: [],
    plugins: [],
    pluginsError:null,
    integrationStatus:undefined,
    widgets: [],
    mcps: [],
    skills: [],
    subagents: [],
    rules: [],
    commands: [],
    hooks: [],
    cloudAgents: [],
    themes: [],
    storage: [],
    usage: [],
    notifications: [],
    notificationProfile: null,
    notificationProfileError: null,
    codebase: {
      indexedFiles: "Not checked",
      symbols: "Not checked",
      dependencies: "Not checked",
      branch: "—",
      policy: "Not checked",
    },
    network: {
      browser: "Not checked",
      tunnel: "Not checked",
      oauth: "Not checked",
      health: "unknown",
    },
    git: {
      provider: "Not checked",
      repository: "Not checked",
      branch: "—",
      pullRequests: "Not checked",
      health: "unknown",
    },
    general: {
      account: "Local device",
      organization: "—",
      project: "Local workspace",
      runtime: "Checking…",
      updateChannel: "Not checked",
      preferences:null,
      preferencesError:null,
    },
  };
}

async function liveSnapshot(): Promise<SettingsSnapshot> {
  const snapshot = emptySnapshot();
  const desktop = isPackagedDesktop();
  // Theme discovery must not delay independent account requests.
  const themesPromise = listStudioThemes().then(
    (themes) => ({ themes, ok: true }),
    () => ({ themes: [], ok: false }),
  );

  const [inventoryResult, pluginResult, skillsResult, rulesResult, hooksResult, agentsResult, prefsResult, notificationsResult, signedIn, workspace, usageMetrics, storageTargets, themeResult] = await Promise.all([
    loadEffectiveModelInventory().then(
      (value) => ({ ok: true as const, value }),
      () => ({ ok: false as const, value: null }),
    ),
    loadPluginSettings().then(
      (value) => ({ ok: true as const, value }),
      () => ({ ok: false as const, value: null }),
    ),
    loadAccountSkills().then(
      (value) => ({ ok: true as const, value }),
      () => ({ ok: false as const, value: null }),
    ),
    loadAccountRules().then(
      (value) => ({ ok: true as const, value }),
      (error) => ({ ok: false as const, error:String(error?.message||"Rules unavailable"), value: null }),
    ),
    loadAccountHooks().then(
      (value) => ({ ok: true as const, value }),
      (error) => ({ ok: false as const, error:String(error?.message||"Hooks unavailable"), value: null }),
    ),
    loadAgentSettings().then(
      (value)=>({ok:true as const,value}),
      (error)=>({ok:false as const,error:String(error?.message||"Agent settings unavailable"),value:null}),
    ),
    loadGeneralSettings().then(
      (value)=>({ok:true as const,value}),
      (error)=>({ok:false as const,error:String(error?.message||"Preferences unavailable"),value:null}),
    ),
    loadNotificationSettings().then(
      (value)=>({ok:true as const,value}),
      (error)=>({ok:false as const,error:String(error?.message||"Notification settings unavailable"),value:null}),
    ),
    desktop ? identitySessionExists().catch(() => false) : Promise.resolve(false),
    desktop ? getDesktopWorkspaceContext().catch(() => null) : Promise.resolve(null),
    desktop ? Promise.resolve([]) : readAccountToolUsage(),
    typeof window !== "undefined" && window.location.pathname.startsWith("/admin/settings/storage")
      ? loadStorageTargets() : Promise.resolve([] as SettingsStorageTarget[]),
    themesPromise,
  ]);
  snapshot.themes = themeResult.themes;
  if (!themeResult.ok) snapshot.health = "attention";
  snapshot.usage = usageMetrics;
  snapshot.storage = storageTargets;

  snapshot.general.runtime = desktop ? "Desktop runtime ready" : "Web runtime ready";
  snapshot.general.account = desktop
    ? signedIn ? "Connected account + local device" : "Local device"
    : "Web session";
  snapshot.general.project = workspace?.default_cwd || (desktop ? "Local workspace" : "Hosted workspace");
  // The authenticated catalog and installation are the authority, not localStorage.
  // Keep metadata previews available if the account service is offline.
  const accountWidgets = desktop ? null : await loadAccountWidgets('agentsam_stage').catch(() => null);
  snapshot.widgets = settingsWidgets(accountWidgets);
  snapshot.plugins = (pluginResult.value?.plugins||[]).map(settingsPlugin);
  snapshot.pluginsError = pluginResult.ok ? null : "Installed connections could not be verified. Try refreshing; existing authorizations are unchanged.";
  const machines = pluginResult.value?.machines;
  if (machines?.available) {
    const local = machines.items.filter(machine => machine.provider === "local" && machine.connection_id);
    snapshot.network.tunnel = local.length
      ? local.map(machine => `${machine.name} · ${machine.health_status || "unknown"} (last recorded)`).join(", ")
      : "No registered local connection";
  }
  const registryReachable = pluginResult.ok && pluginResult.value?.ok === true;
  snapshot.network.health = registryReachable ? "healthy" : "attention";
  snapshot.network.oauth = registryReachable && Array.isArray(pluginResult.value?.connections)
    ? pluginResult.value.connections.some(conn => conn.provider === "cloudflare" && conn.status === "connected") ? "Connected" : "Not connected"
    : "Not checked";
  const oauth=pluginResult.value?.oauth_status;
  const repositories=pluginResult.value?.repositories;
  if(oauth||repositories){
    snapshot.integrationStatus={
      available:oauth?.available===true,
      providers:oauth?.providers||[],repositoriesAvailable:repositories?.available===true,
      repositories:repositories?.items||[],
    };
    const github=oauth?.providers.find(provider=>provider.provider==="github");
    const linkedRepo=repositories?.items[0];
    snapshot.git.provider=github?.activeCount?"GitHub OAuth grant recorded":"Not verified";
    snapshot.git.repository=linkedRepo?.fullName||"No registered repository";
    snapshot.git.branch=linkedRepo?.defaultBranch||"—";
    snapshot.git.pullRequests="Not checked";

  }
  snapshot.skills = skillsResult.value?.items || [];
  snapshot.rules = rulesResult.value?.items || [];
  snapshot.commands = loadNativeCommandCatalog(prefsResult.ok ? prefsResult.value : undefined);
  snapshot.hooks = hooksResult.value?.items || [];
  snapshot.catalogAccess = {
    ...(skillsResult.value?.access ? { skills: skillsResult.value.access } : {}),
    ...(rulesResult.value?.access ? { rules: rulesResult.value.access } : {}),
    commands: {create:false,update:false,remove:false,toggle:false},
    ...(hooksResult.value?.access ? { hooks: hooksResult.value.access } : {}),
  };
  snapshot.catalogErrors = {
    ...(!rulesResult.ok ? {rules:rulesResult.error} : {}),
    ...(!hooksResult.ok ? {hooks:hooksResult.error} : {}),
  };
  if(prefsResult.ok)snapshot.general.preferences=prefsResult.value;
  else snapshot.general.preferencesError=prefsResult.error;
  if(notificationsResult.ok&&notificationsResult.value){
    snapshot.notificationProfile=notificationsResult.value;
    snapshot.notifications=notificationsResult.value.events;
    snapshot.notificationProfileError=null;
  }else{
    snapshot.notificationProfile=null;
    snapshot.notificationProfileError=notificationsResult.error||"Notification settings unavailable";
  }
  if(agentsResult.ok&&agentsResult.value) {
    snapshot.agents=agentsResult.value.agents;
    snapshot.agentTemplates=agentsResult.value.templates;
    snapshot.agentPolicy=agentsResult.value.policy;
  }else{
    snapshot.agentError=agentsResult.error;
  }
  if (!pluginResult.ok) snapshot.health = "attention";

  if (!inventoryResult.ok || !inventoryResult.value) {
    snapshot.health = "attention";
    snapshot.repositoryLabel = desktop ? "Runtime ready · models unavailable" : "Models unavailable";
    return applyCatalogOverlay(snapshot);
  }

  const inventory = inventoryResult.value;
  const providerSources = new Map(
    (inventory.providers || []).map((provider) => [provider.id, provider.source || null]),
  );
  const modelRows = inventory.credentialModels?.length
    ? inventory.credentialModels
    : (inventory.availableModels || []);
  const models = modelRows.map((model) =>
    settingsModel(
      model,
      providerSources.get(model.provider) || null,
      inventory.selection?.provider === model.provider && inventory.selection?.model_id === model.model_id,
      inventory.generatedAt || null,
    ),
  );
  const runnable = new Set(models
    .filter((model) => model.enabled && model.visible !== false)
    .map((model) => model.id)).size;
  const configuredProviders = (inventory.providers || []).filter((provider) => provider.configured).length;
  const discoveryErrors = Object.values(inventory.discovery || {}).filter(
    (entry) => entry?.attempted && entry.ok === false,
  ).length;
  const health: HealthState = runnable > 0
    ? discoveryErrors > 0 ? "attention" : "healthy"
    : configuredProviders > 0 ? "attention" : "unknown";

  snapshot.health = snapshot.health === "attention" ? "attention" : health;
  snapshot.models = models;
  snapshot.repositoryLabel = !inventory.providers?.length
    ? "Provider inventory unavailable"
    : configuredProviders===0
      ? "No verified provider connections"
      : runnable===0
        ? `${configuredProviders} connected providers · model discovery pending`
        : `${configuredProviders} provider${configuredProviders === 1 ? "" : "s"} · ${runnable} runnable model${runnable === 1 ? "" : "s"}`;
  snapshot.general.runtime = desktop
    ? `Desktop runtime · ${runnable} runnable models`
    : `Web runtime · ${runnable} runnable models`;


  return applyCatalogOverlay(snapshot);
}

// Share concurrent reads while keeping explicit refreshes fresh.
let pendingSettingsSnapshot: Promise<SettingsSnapshot> | null = null;

export const localStudioSettingsHost: SettingsHost = {
  executionEnvironments: studioExecutionEnvironmentsHost,
  documentationHref: "/admin/settings/docs",
  // Account self-service runs on the web session; the desktop bridge does not proxy it yet.
  account: studioAccountHost,
  ...themeManagement,
  readBilling: readAccountBilling,
  openBillingPortal: openAccountBillingPortal,
  async capabilities() {
    return describeHostCapabilities(localStudioSettingsHost);
  },
  snapshot() {
    if (!pendingSettingsSnapshot) {
      pendingSettingsSnapshot = liveSnapshot().finally(() => { pendingSettingsSnapshot = null; });
    }
    return pendingSettingsSnapshot;
  },
  async listCredentials() {
    const result = await settingsRequest<{ok:boolean;credentials?:any[]}>("/api/vault/credentials");
    if (!Array.isArray(result.credentials)) throw new Error("credential_inventory_unavailable");
    return result.credentials.map(mapSettingsCredential);
  },
  async listCredentialAccess():Promise<SettingsCredentialAccess> {
    const result = await settingsRequest<{ok:boolean;access?:any}>("/api/vault/credentials/access");
    if (!result.access) throw new Error("credential_access_unavailable");
    const a = result.access;
    return {
      role: typeof a.role === "string" ? a.role : null,
      canView: a.can_view === true, canCreate: a.can_create === true,
      canRotate: a.can_rotate === true, canRevoke: a.can_revoke === true,
      canViewUsage: a.can_view_usage === true, spendControlsSupported: a.spend_controls_supported === true,
      subjectTypes: Array.isArray(a.subject_types) ? a.subject_types.filter((t:unknown) => ["account","repo","instance","connection"].includes(String(t))) : [],
    };
  },
  async listCredentialSubjects():Promise<SettingsCredentialSubject[]> {
    const result = await settingsRequest<{ok:boolean;subjects?:any[]}>("/api/vault/credentials/subjects");
    if (!Array.isArray(result.subjects)) throw new Error("credential_subject_inventory_unavailable");
    return result.subjects.filter((row) => ["account","repo","instance","connection"].includes(row.type) && typeof row.id === "string" && typeof row.label === "string")
      .map((row) => ({ type: row.type, id: row.id, label: row.label }));
  },
  async listPermissionOptions() {
    const result = await settingsRequest<{ok:boolean;capabilities?:any[]}>("/api/vault/credentials/capabilities");
    if (!Array.isArray(result.capabilities)) throw new Error("credential_permissions_unavailable");
    return result.capabilities.map((item):SettingsPermissionOption => ({
      key: String(item.capability_key), domain: String(item.domain || "general"),
      verb: String(item.verb || ""), description: String(item.description || ""),
      mutating: item.is_mutating === 1 || item.is_mutating === true,
      serviceSupported: item.service_supported === 1 || item.service_supported === true,
    }));
  },
  async mintCredential(input:SettingsMintInput):Promise<SettingsMintResult> {
    const result = await settingsRequest<{ok:boolean;credential:any;secret_once:string;env:string}>(
      "/api/vault/credentials","POST",{
        kind:input.kind,name:input.name,expiration:input.expiration,expires_at_unix:input.expiresAtUnix,permissions:input.access,
        scopes:input.scopes,client_type:input.clientType,
        subject_type:input.subjectType || "account",subject_id:input.subjectId,
      });
    if (!result.credential || typeof result.secret_once !== "string" || !result.secret_once) throw new Error("credential_receipt_unavailable");
    return {credential:mapSettingsCredential(result.credential),secretOnce:result.secret_once,env:result.env};
  },
  async rotateCredential(id:string):Promise<SettingsMintResult> {
    const result = await settingsRequest<{ok:boolean;credential:any;secret_once:string;env:string}>(
      "/api/vault/credentials/"+encodeURIComponent(id)+"/rotate","POST",{});
    if (!result.credential || typeof result.secret_once !== "string" || !result.secret_once) throw new Error("credential_receipt_unavailable");
    return {credential:mapSettingsCredential(result.credential),secretOnce:result.secret_once,env:result.env};
  },
  async revokeCredential(id:string) {
    await settingsRequest("/api/vault/credentials/"+encodeURIComponent(id),"DELETE");
  },
  async listSecrets() {
    const result = await settingsRequest<{ok:boolean;secrets?:any[]}>("/api/vault/secrets");
    if (!Array.isArray(result.secrets)) throw new Error("vault_inventory_unavailable");
    return result.secrets.map(mapSettingsSecret);
  },
  async createSecret(input:SettingsSecretInput) {
    await changeSecret("/api/vault/secrets","POST",{
      service_name:input.service,secret_name:input.name,value:input.value,
      secret_type:input.type,description:input.description,
      ...(input.type === "credential" ? {kind:"credential_bundle"} : {}),
    });
  },
  async revokeSecret(id:string) {
    await changeSecret("/api/vault/secrets/"+encodeURIComponent(id),"DELETE");
  },
  async listServices():Promise<SettingsServiceRegistry> {
    const result = await settingsRequest<{ok:boolean;services?:any[];can_manage?:boolean}>("/api/vault/services?inventory=all");
    if (!Array.isArray(result.services)) throw new Error("service_registry_unavailable");
    return {services:result.services.map(mapSettingsService),canManage:result.can_manage === true};
  },
  async listVaultDiagnostics():Promise<SettingsVaultDiagnostic[]> {
    const result = await settingsRequest<{ok:boolean;items?:any[]}>("/api/vault/diagnostics");
    if (!Array.isArray(result.items)) throw new Error("vault_diagnostic_unavailable");
    return result.items.map((row) => ({ id: String(row.id), status: String(row.status), format: String(row.format), expired: row.expired === true }));
  },
  async verifySecret(id:string) {
    await changeSecret("/api/vault/secrets/"+encodeURIComponent(id)+"/test","POST",{});
  },
  async selectProviderConnection(service,id,input) {
    await changeSecret("/api/vault/providers/"+encodeURIComponent(service)+"/connection","POST",{
      credential_id:id, ...(input?.fromEmail ? {from_email:input.fromEmail} : {}),
      ...(input?.inboundWebhookSecret ? {inbound_webhook_secret:input.inboundWebhookSecret} : {}),
      ...(input?.outboundWebhookSecret ? {outbound_webhook_secret:input.outboundWebhookSecret} : {}),
    });
  },
  openSettingsUnit(unit) {
    if(typeof window!=="undefined")
      window.dispatchEvent(new CustomEvent("agentsam:navigate",{detail:{to:"/admin/settings/"+unit}}));
  },
  openPluginWorkspace(pluginKey, brandSlug) {
    if(typeof window === "undefined" || !/^[a-z0-9][a-z0-9_.-]{1,100}$/i.test(pluginKey))return;
    const params = new URLSearchParams({ view: "plugins", plugin: pluginKey });
    if (brandSlug && /^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(brandSlug)) params.set("brand", brandSlug);
    window.dispatchEvent(new CustomEvent("agentsam:navigate",{
      detail:{to:"/admin/settings/customize?"+params.toString()},
    }));
  },
  startPluginCreation() {
    const state = useWorkStore.getState();
    const chatId = state.startChat();
    state.setCreationDraft(chatId, { kind: "plugin" });
    state.setRunMode(chatId, "agent");
    state.setActiveApplication("agentsam");
    state.setWorkSurface("chat");
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("agentsam:set-mode", { detail: "work" }));
      window.dispatchEvent(new CustomEvent("agentsam:navigate", { detail: { to: "/admin/agentsam" } }));
    }
  },
  async updateGeneralPreferences(preferences:SettingsGeneralPreferences){
    await settingsRequest("/api/settings/preferences","PUT",preferences);
    if(typeof window!=="undefined") {
      window.dispatchEvent(new CustomEvent(SETTINGS_CATALOG_CHANGED_EVENT));
      window.dispatchEvent(new Event("agentsam:command-preferences-changed"));
    }
  },
  async setCommandVisibility(id:string,visible:boolean){
    if(!/^[a-z0-9][a-z0-9._:-]{0,119}$/i.test(id))throw new Error("command_id_invalid");
    const current=await loadGeneralSettings();
    await settingsRequest("/api/settings/preferences","PUT",{
      openLastProject:current.openLastProject,
      showRuntimeReceipts:current.showRuntimeReceipts,
      commandVisibility:{...(current.commandVisibility||{}),[id]:visible},
    });
    if(typeof window!=="undefined"){
      window.dispatchEvent(new CustomEvent(SETTINGS_CATALOG_CHANGED_EVENT));
      window.dispatchEvent(new Event("agentsam:command-preferences-changed"));
    }
  },
  async updateStoragePreference(preference:SettingsStoragePreferenceInput){
    await settingsRequest("/api/settings/storage","PUT",preference);
    if(typeof window!=="undefined")window.dispatchEvent(new CustomEvent(SETTINGS_CATALOG_CHANGED_EVENT));
  },
  pushDevice,
  notifyChannels,
  async updateNotificationSettings(settings:SettingsNotificationProfileUpdate){
    await settingsRequest("/api/settings/notifications","PUT",settings);
    if(typeof window!=="undefined")window.dispatchEvent(new CustomEvent(SETTINGS_CATALOG_CHANGED_EVENT));
  },
  listAgentCompanions() {
    return INNERANIMAL_COMPANIONS.filter(c=>c.selectable&&c.artworkStatus==="runtime-ready"&&c.portraitUrl).map(c=>({id:c.id,name:c.name,portraitUrl:c.portraitUrl!}));
  },
  async loadAgentIdentity(id:string) {
    return settingsRequest<SettingsAgentIdentity & {ok:boolean}>("/api/settings/agents/"+encodeURIComponent(id)+"/identity");
  },
  async saveAgentAppearance(id:string,appearance:SettingsAgentIdentity["appearance"]) {
    return settingsRequest<SettingsAgentIdentity & {ok:boolean}>("/api/settings/agents/"+encodeURIComponent(id)+"/appearance","PUT",appearance);
  },
  async reserveAgentMail(id:string,input:{localPart:string;domainId:string;senderName:string}) {
    return settingsRequest<SettingsAgentIdentity & {ok:boolean}>("/api/settings/agents/"+encodeURIComponent(id)+"/mail","POST",input);
  },
  async releaseAgentMail(id:string) {
    return settingsRequest<SettingsAgentIdentity & {ok:boolean}>("/api/settings/agents/"+encodeURIComponent(id)+"/mail","DELETE");
  },
  async saveAgent(draft:SettingsAgentDraft,id?:string) {
    const key=id?"/"+encodeURIComponent(id):"";
    await settingsRequest("/api/settings/agents"+key,id?"PUT":"POST",draft);
    if(typeof window!=="undefined")window.dispatchEvent(new CustomEvent(SETTINGS_CATALOG_CHANGED_EVENT));
  },
  async archiveAgent(id:string){
    await settingsRequest("/api/settings/agents/"+encodeURIComponent(id),"DELETE");
    if(typeof window!=="undefined")window.dispatchEvent(new CustomEvent(SETTINGS_CATALOG_CHANGED_EVENT));
  },
  async updateAgentPolicy(policy:SettingsAgentPolicy){
    try{await settingsRequest("/api/settings/agents/policy","PUT",policy);}
    catch(error){
      if((error as Error).message!=="passkey_required")throw error;
      const passkey=await passkeyForChange("policy:"+policy.approvalMode);
      await settingsRequest("/api/settings/agents/policy","PUT",{...policy,passkey});
    }
    if(typeof window!=="undefined")window.dispatchEvent(new CustomEvent(SETTINGS_CATALOG_CHANGED_EVENT));
  },
  async setModelVisibility(input) {
    if (!input.credentialId) throw new Error("model_credential_required");
    await settingsRequest("/api/llm/inventory","PATCH",{
      credential_id: input.credentialId,
      provider: input.provider,
      model_id: input.modelId,
      visible: input.visible,
    });
    if(typeof window!=="undefined") {
      window.dispatchEvent(new CustomEvent(MODEL_INVENTORY_CHANGED_EVENT));
      window.dispatchEvent(new CustomEvent(SETTINGS_CATALOG_CHANGED_EVENT));
    }
  },
  async discoverPlugins() {
    const result = await discoverLocalStudioPlugins();
    return {
      platformPlugins: result.platformPlugins || [],
      plugins: result.plugins,
      errors: result.errors,
      configuredSources: result.configuredSources,
    };
  },
  async installPluginFromCatalog(pluginKey) {
    await installLocalStudioPublicPlugin(pluginKey);
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(SETTINGS_CATALOG_CHANGED_EVENT));
      window.dispatchEvent(new Event("agentsam:plugins-changed"));
    }
  },
  async uploadPluginIcon(pluginId, file, variant = "light") {
    await uploadLocalStudioPluginIcon(pluginId, file, variant);
    announcePluginsChanged();
  },
  async clearPluginIcon(pluginId) {
    await clearLocalStudioPluginIcon(pluginId);
    announcePluginsChanged();
  },
  async registerMcpServer(input) {
    const { icon, ...payload } = input;
    const result=await registerLocalStudioMcpServer(payload);
    // The logo is presentation only: a failed upload must never undo a registered server.
    if (icon) await uploadLocalStudioPluginIcon(result.pluginId, icon).catch(() => undefined);
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(SETTINGS_CATALOG_CHANGED_EVENT));
      window.dispatchEvent(new Event("agentsam:plugins-changed"));
    }
    return result;
  },
  async checkPluginHealth(id) {
    const result = await checkLocalStudioPluginHealth(id);
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(SETTINGS_CATALOG_CHANGED_EVENT));
    return {
      status: result.status,
      toolCount: result.toolCount,
      expectedToolCount: result.expectedToolCount,
      missingTools: result.missingTools || [],
      unexpectedTools: result.unexpectedTools || [],
      missingScopes: result.missingScopes || [],
      errorCode: result.errorCode || null,
    };
  },
  async removeCatalogPlugin(pluginId) {
    await removeLocalStudioPublicPlugin(pluginId);
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(SETTINGS_CATALOG_CHANGED_EVENT));
      window.dispatchEvent(new Event("agentsam:plugins-changed"));
    }
  },
  async listPluginTools(pluginId) {
    return (await listLocalStudioPluginTools(pluginId)).tools;
  },
  async uninstallPlugin(pluginId) {
    await uninstallLocalStudioPlugin(pluginId);
    announcePluginsChanged();
  },
  async deletePlugin(pluginId) {
    await deleteLocalStudioPlugin(pluginId);
    announcePluginsChanged();
  },
  async downloadPluginPackage(pluginId) {
    const { blob, filename } = await fetchLocalStudioPluginPackage(pluginId);
    const href = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = href; link.download = filename; link.rel = "noopener";
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(href), 4000);
  },
  async uploadPluginVersion(pluginId, file) {
    const result = await uploadLocalStudioPluginVersion(pluginId, file);
    announcePluginsChanged();
    return { version: result.version };
  },
  async readPluginWorkspace(pluginId, options = {}) {
    if(!/^plg_[a-z0-9]+$/i.test(pluginId))throw new Error("plugin_id_invalid");
    const params = new URLSearchParams();
    if (options.brandSlug) params.set("brand", options.brandSlug);
    const path="/api/plugins/"+encodeURIComponent(pluginId)+"/workspace"+(params.size?"?"+params.toString():"");
    let body:{ok?:boolean;error?:string;pluginKey?:string;contextTool?:string;result?:unknown};
    const response=await fetch(path,{credentials:"same-origin"});
    body=await response.json().catch(()=>({ok:false,error:"plugin_workspace_invalid_response"}));
    if(!response.ok||body.ok!==true)throw new Error(body.error||"plugin_workspace_unavailable");
    return {pluginKey:body.pluginKey||"",contextTool:body.contextTool||"",result:body.result};
  },
  async createBrand(input) {
    const result = await settingsRequest<{ok?:boolean;error?:string;brand?:unknown}>("/api/brands","POST",input);
    if(typeof window!=="undefined")window.dispatchEvent(new CustomEvent("agentsam:brand-registry-changed"));
    return result;
  },
  async updateBrand(slug, input) {
    if(!/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(slug))throw new Error("brand_slug_invalid");
    const result = await settingsRequest<{ok?:boolean;error?:string;brand?:unknown}>("/api/brands/"+encodeURIComponent(slug),"PATCH",input);
    if(typeof window!=="undefined")window.dispatchEvent(new CustomEvent("agentsam:brand-registry-changed"));
    return result;
  },
  async listPluginRepositories(pluginId) {
    const registry = await loadPluginSettings();
    const record = (registry.plugins || []).find(plugin => plugin.id === pluginId);
    if (!record || record.provider_key !== "github" || record.plugin_kind !== "oauth" || !record.connection_ref)
      throw new Error("github_connection_required");
    const result = await listLocalStudioGitHubRepositories(record.connection_ref);
    return { repositories: result.repositories, hasMore: result.hasMore };
  },
  async setPluginEnabled(id, enabled) {
    await updateLocalStudioPlugin(id, { enabled });
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(SETTINGS_CATALOG_CHANGED_EVENT));
    }
  },
  async beginPluginSetup(id, options = {}) {
    const registry = await loadPluginSettings();
    const plugins = (registry.plugins||[]).map(settingsPlugin);
    const plugin = plugins.find((candidate) => candidate.id === id);
    if (!plugin) throw new Error("plugin_not_found");
    // Cloudflare owns a dedicated PKCE + resource-account connection; route it BEFORE
    // the generic OAuth adapters, which intentionally support only Google/GitHub.
    const settingsReturnTo = options.returnTo || `/settings/plugins-settings/${encodeURIComponent(id)}`;
    if (plugin.providerKey === "cloudflare") {
      const pluginsView = "/admin/settings/customize?view=plugins";
      const accountRef = String(plugin.connectionRef || "");
      const accountId = accountRef.startsWith("cloudflare:")
        ? accountRef.slice("cloudflare:".length) : "";
      // Every Cloudflare domain plugin owns a catalog-registered permission pack.
      // Carry that identity into the PKCE start request instead of reconnecting
      // the provider with its baseline/default scopes.
      const packs = options.fullCloudflareAccess === true
        ? ["all"]
        : plugin.pluginKey !== "cloudflare" ? [plugin.pluginKey] : [];
      const outcome = await startLocalStudioProviderConnection("cloudflare", {
        returnTo: isPackagedDesktop()
          ? buildConnectionReturnUrl("cloudflare", pluginsView) : pluginsView,
        ...(packs.length ? { packs } : {}),
        ...(accountId ? { connectionId: accountId } : {}),
      });
      if (outcome.already_authorized) window.dispatchEvent(new CustomEvent(SETTINGS_CATALOG_CHANGED_EVENT));
      return;
    }
    if (plugin.kind === "oauth") {
      // Provider-connection plugins use the host's existing connect routes.
      const returnTo = isPackagedDesktop()
        ? buildConnectionReturnUrl(plugin.providerKey, settingsReturnTo)
        : settingsReturnTo;
      // Settings and Files invoke the same account-owned registered plugin
      // broker. Google/Drive/GitHub/Gmail callbacks still stay in their proven
      // provider services; the host does not copy OAuth logic into the UI.
      const response = await beginLocalStudioRegisteredPluginOAuth(plugin.id, returnTo,
        plugin.connectionRef ? {connectionId:plugin.connectionRef} : {});
      if (!response?.authorize_url?.startsWith("https://")) throw new Error("plugin_oauth_url_invalid");
      await openExternalUrl(response.authorize_url);
      return;
    }
    if (plugin.installationKey === "catalog-v1" || (plugin.kind === "mcp" && plugin.authType === "oauth")) {
      const response = await beginLocalStudioPublicPluginOAuth(plugin.id, options.allowWrites !== false);
      if (!response?.authorize_url?.startsWith("https://")) throw new Error("plugin_oauth_url_invalid");
      await openExternalUrl(response.authorize_url);
      return;
    }
    if (!plugin.setupUrl) throw new Error("plugin_setup_unavailable");
    // Same-origin setup pages (e.g. Docker -> Machines & Runtimes) are real settings panels.
    if (/^\/(?!\/)/.test(plugin.setupUrl)) {
      window.location.assign(plugin.setupUrl);
      return;
    }
    if (/^https:\/\//i.test(plugin.setupUrl)) {
      await openExternalUrl(plugin.setupUrl);
      return;
    }
    throw new Error("plugin_setup_url_unsupported");
  },
  async beginPlatformPluginSetup(plugin: SettingsPlatformPlugin) {
    const provider = String(plugin.provider || "").trim().toLowerCase();
    const pluginsView = "/admin/settings/customize?view=plugins";
    const returnTo = isPackagedDesktop()
      ? buildConnectionReturnUrl(provider, pluginsView)
      : pluginsView;

    // The server decides which plugins this app can connect (`connectable`); the host keeps no list.
    if (!plugin.connectable) throw new Error("platform_plugin_not_connectable");
    // Cloudflare has its own PKCE/account-selection flow. Every other connectable
    // plugin goes through the registered-plugin OAuth endpoint, which re-validates it server-side.
    if (provider === "cloudflare") {
      // Each Cloudflare domain plugin owns a registered permission pack; connect
      // requests that pack's scopes instead of the baseline.
      const packs = plugin.pluginKey && plugin.pluginKey !== "cloudflare" ? [plugin.pluginKey] : [];
      const outcome = await startLocalStudioProviderConnection("cloudflare", { returnTo, ...(packs.length ? { packs } : {}) });
      if (outcome.already_authorized) window.dispatchEvent(new CustomEvent(SETTINGS_CATALOG_CHANGED_EVENT));
      return;
    }
    if (!plugin.id) throw new Error("platform_plugin_id_missing");

    // MCP servers that authenticate with OAuth + dynamic client registration own a
    // separate broker (/api/plugins/:id/oauth/start) that needs an account installation.
    // The registered-plugin endpoint below only knows plugin_kind='oauth' provider
    // connections and answers oauth_plugin_unavailable for MCP rows. Install is idempotent.
    if (plugin.kind === "mcp") {
      const pluginKey = String(plugin.pluginKey || "").trim();
      if (!pluginKey) throw new Error("platform_plugin_key_missing");
      const installed = await installLocalStudioPublicPlugin(pluginKey);
      const mcpResponse = await beginLocalStudioPublicPluginOAuth(installed?.pluginId || plugin.id);
      if (!mcpResponse?.authorize_url?.startsWith("https://")) {
        throw new Error("plugin_oauth_url_invalid");
      }
      await openExternalUrl(mcpResponse.authorize_url);
      return;
    }

    const response = await beginLocalStudioRegisteredPluginOAuth(plugin.id, returnTo);
    if (!response?.authorize_url?.startsWith("https://")) {
      throw new Error("plugin_oauth_url_invalid");
    }
    await openExternalUrl(response.authorize_url);
  },
  async updatePluginProfile(id, patch) {
    const body: Record<string, string | null> = {};
    if ("displayName" in patch) body.display_name = patch.displayName ?? null;
    if ("description" in patch) body.description = patch.description ?? null;
    if ("iconUrl" in patch) body.icon_url = patch.iconUrl ?? null;
    if ("iconDarkUrl" in patch) body.icon_dark_url = patch.iconDarkUrl ?? null;
    if ("iconAlt" in patch) body.icon_alt = patch.iconAlt ?? null;
    await updateLocalStudioPlugin(id, body);
  },
  async disconnectPlugin(id) {
    const registry = await loadPluginSettings();
    const plugins = (registry.plugins||[]).map(settingsPlugin);
    const plugin = plugins.find((candidate) => candidate.id === id);
    if (!plugin) throw new Error("plugin_not_found");
    if (plugin.providerKey === "cloudflare") {
      await disconnectLocalStudioProvider("cloudflare");
      return;
    }
    if (plugin.kind === "oauth") {
      const raw = (registry.plugins || []).find((candidate) => candidate.id === id);
      if (!raw?.connection_ref) throw new Error("plugin_disconnect_unavailable");
      if (plugin.providerKey === "google_gmail") await disconnectLocalStudioGmail(raw.connection_ref);
      else await disconnectLocalStudioConnector(raw.connection_ref);
      return;
    }
    if (plugin.installationKey === "catalog-v1" || (plugin.kind === "mcp" && plugin.authType === "oauth")) {
      await disconnectLocalStudioPublicPlugin(plugin.id);
      return;
    }
    throw new Error("plugin_disconnect_unavailable");
  },
  async setWidgetVisible(id, visible) {
    await updateAccountWidget(id, {hidden: !visible});
  },
  async installWidget(id) {
    await installAccountWidget(id);
  },
  async updateWidget(id, update) {
    await updateAccountWidget(id, update);
  },
  async removeWidget(id) {
    await uninstallAccountWidget(id);
  },
  openWidget(id) {
    if (typeof window === "undefined") return;
    // This action deliberately does not route through /admin/widgets.
    // The installed widget is rendered in the existing Side Stage New Tab.
    const state = useWorkStore.getState();
    const existing = state.sideTabs.find(tab => tab.kind === "newtab");
    if (existing) state.setActiveSideTab(existing.id);
    else state.openSideTab("newtab", { ephemeral: false });
    state.setSideOpen(true);
    window.dispatchEvent(
      new CustomEvent("agentsam:navigate", { detail: { to: "/admin/agentsam" } }),
    );
  },
  async upsertCatalogItem(kind, item) {
    if(kind==="skills") {
      const path=item.id.startsWith("skill_")?"/"+encodeURIComponent(item.id):"";
      const trigger=(item.trigger||item.meta||"").trim();
      await skillRequest(path,{
        method:path?"PUT":"POST",
        headers:{"content-type":"application/json"},
        body:JSON.stringify({name:item.name,description:item.subtitle,
          trigger,content:item.content||""}),
      });
      if(typeof window!=="undefined")
        window.dispatchEvent(new CustomEvent(SETTINGS_CATALOG_CHANGED_EVENT));
      return;
    }
    if(kind==="rules") {
      const path="/api/settings/rules"+(item.id?"/"+encodeURIComponent(item.id):"");
      await settingsRequest(path,item.id?"PUT":"POST",{name:item.name,content:item.content||"",
        applyMode:item.applyMode||"always",globs:item.globs||"",enabled:item.enabled!==false});
      if(typeof window!=="undefined")
        window.dispatchEvent(new CustomEvent(SETTINGS_CATALOG_CHANGED_EVENT));
      return;
    }
    throw new Error("settings_catalog_kind_requires_verified_adapter:"+kind);
  },
  async setCatalogItemEnabled(kind, id, enabled) {
    if(kind==="rules") {
      await settingsRequest("/api/settings/rules/"+encodeURIComponent(id)+"/enabled","PUT",{enabled});
    } else if(kind==="hooks") {
      await settingsRequest("/api/settings/hooks/"+encodeURIComponent(id)+"/enabled","PUT",{enabled});
    } else {
      throw new Error("settings_catalog_kind_requires_verified_adapter:"+kind);
    }
    if(typeof window!=="undefined")
      window.dispatchEvent(new CustomEvent(SETTINGS_CATALOG_CHANGED_EVENT));
  },
  async removeCatalogItem(kind, id) {
    if(kind==="skills") {
      await skillRequest("/"+encodeURIComponent(id),{method:"DELETE"});
      if(typeof window!=="undefined")
        window.dispatchEvent(new CustomEvent(SETTINGS_CATALOG_CHANGED_EVENT));
      return;
    }
    if(kind==="rules") {
      await settingsRequest("/api/settings/rules/"+encodeURIComponent(id),"DELETE");
      if(typeof window!=="undefined")
        window.dispatchEvent(new CustomEvent(SETTINGS_CATALOG_CHANGED_EVENT));
      return;
    }
    throw new Error("settings_catalog_kind_requires_verified_adapter:"+kind);
  },
  subscribe(_unitId, callback) {
    if (typeof window === "undefined") return () => {};
    const onChanged = () => callback();
    window.addEventListener(MODEL_INVENTORY_CHANGED_EVENT, onChanged);
    window.addEventListener(SETTINGS_CATALOG_CHANGED_EVENT, onChanged);
    window.addEventListener("focus", onChanged);
    window.addEventListener(THEME_PROJECTS_CHANGED, onChanged);
    const unsubscribeWidgets = subscribeLocalStudioWidgets(onChanged);
    return () => {
      window.removeEventListener(MODEL_INVENTORY_CHANGED_EVENT, onChanged);
      window.removeEventListener(SETTINGS_CATALOG_CHANGED_EVENT, onChanged);
      window.removeEventListener("focus", onChanged);
      window.removeEventListener(THEME_PROJECTS_CHANGED, onChanged);
      unsubscribeWidgets();
    };
  },
};

