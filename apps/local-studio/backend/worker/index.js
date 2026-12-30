import { authorizeControllerTarget } from './controller-pairing.js';
import { BASIN_TOKEN_NAME, testBasinSqlCredential } from "./basin-runtime-probes.js";
import { runDeviceAction } from './device-actions.js';
import { runChatMachineTool } from './chat-machine-tools.js';
import { createRuntimeClient } from '../../../../packages/runtime-protocol/src/client.js';
import { createRcRuntimeBindings } from './terminal-runtime-host.js';
import { createRcMachineToolBinding } from './terminal-tool-authorization.js';
import { handleAccessExternalEvaluation } from './access-external-evaluation.js';
import nitroWorker from "../../.output/server/index.mjs";
import { validateTerminalRuntimeTarget, terminalWorkloadPolicyFailure } from "./terminal-connect-policy.js";
import { serveCadChessAsset } from "./cad-chess-assets.js";
import { handleComposerActionAssetRequest } from "./composer-action-assets.js";
import { handleStudioNotifications } from "./studio-notifications.js";
import { createNotifyHost, handleNotifyRoutes } from "./notify-host.js";
import { createWorkflowToolHandlers } from "./workflow-tool-handlers.js";
import { handlePasskeyRoutes } from "./passkeys.js";
import { testResendProviderConnection } from "./resend-provider.js";
import { selectProviderConnection } from "./provider-connection-runtime.js";
import { handleStudioConversationShares, handlePublicConversationShare } from "./studio-conversation-shares.js";
import { handleStudioQueueObservability } from "./studio-queue-observability.js";
import { handleExecutionReadiness } from "./studio-execution-readiness.js";
import { serveStudioNavigationAsset } from "./studio-navigation-asset.js";
import { serveDesignCanvasAdminRoute } from "./design-canvas-admin-route.js";
import { decideChatIdentity } from "./studio-chat-gate.js";
import { requireStudioBridgeKey } from "./studio-bridge-auth.js";
import { handleHealthDiagnostics } from "./studio-health-diagnostics.js";
import { resolveStudioSession, resolveStudioSessionUser, resolveStudioAccountIdForUser, guardStudioDocumentSession, guardStudioAdminBoundary } from "./studio-session.js";
import { handleSdkContextRequest } from "./sdk-context.js";
import { handleSdkProviderCredentialRequest } from "./sdk-provider-credential.js";
import { serveStudioMerchantStart } from "./studio-merchant-start.js";
import { handleMerkle } from "./merkle-snapshots.js";
import { resolveStudioGoalsCliAccount, resolveStudioGoalsCliCredential, resolveStudioAccountCredential, accountCredentialAllowsTool } from "./studio-goals-auth.js";
import { authorizeConnectedToolAction } from "./connected-tool-approval.js";
import { resolveMcpCliAccount, handleMcpWorkspacePolicy } from "./studio-mcp-authority.js";
import { handleAgentSamRcMcpServer, ensureAgentSamRcMcpDefinition } from "./agentsam-rc-mcp-server.js";
import { createTerminalRuntimeHandlers, invokeRuntimeOperation, listRuntimeConnections, runtimeErrorEnvelope } from "./terminal-runtime-host.js";
import { resolveManifestRouteNamespace } from "./manifest-route-namespace.js";
import { serveIncludedWasmAsset } from "./included-wasm-assets.js";
import installScript from "../../../../scripts/install.sh";
import { handleCloudflareConnectionRequest, isCloudflareConnectionPath } from "@inneranimalmedia/agentsam-connector-cloudflare/routes";
import { withAsrustVaultCustody, provisionCanaryCustody } from "./asrust-vault-host.js";
// Direct generated import: cf build normalizes away Wrangler aliases.
import asrustVaultCodec from "../generated/asrust-vault-codec.mjs";
import { withCloudflarePluginOAuthStore } from "./cloudflare-plugin-oauth.js";
import { resolveCloudflareOAuthClient } from "@inneranimalmedia/agentsam-connector-cloudflare";
import { createPluginOAuthPermissionRegistry } from "./cloudflare-plugin-permission-registry.js";
import { handleIdentityWorkerRequest, createIdentityService, createCloudflareD1Adapter } from "@inneranimalmedia/agentsam-identity/server/worker-router";
import { createAgentSamRcMcpFetch } from "./rc-mcp-dispatch.js";
import { handleAgentSamRcProduct } from "./rc-product-host.js";
import { APP_STORE_INSTALL_ORIGIN, isAllowedMarketplaceInstallOrigin, marketplaceInstallCorsHeaders } from "./marketplace-install-cors.js";
import {
  IDENTITY_ROUTE_IDS,
  projectionFromAppManifest,
  createRouteRegistry,
} from "@inneranimalmedia/agentsam-identity/contracts/routes";
import { mountRequiresAuth } from "@inneranimalmedia/agentsam-identity/server/mount-policy";
import {
  importVaultMasterKey,
  sealVaultRow,
  openVaultRow,
  classifyVaultRow,
  summarizeVaultReport,
  last4 as vaultLast4,
  createProviderRegistry,
  createCredentialResolver,
} from "@inneranimalmedia/agentsam-vault";
import {
  collectCredentialScopedInventory,
  sanitizeInventoryForClient,
} from "@inneranimalmedia/agentsam-sdk/models/inventory";
import { runStudioCmsAssistant } from "./studio-cms-assistant.js";
import { mergeBoundWorkersAIInventory } from "./bound-workers-inventory.js";
import { loadModelProviderDefinitions, withStudioWorkerBindings } from "@inneranimalmedia/agentsam-local-shared/studio-vault";
import { applyAccountModelVisibilityPreferences } from "@inneranimalmedia/agentsam-local-shared/studio-model-preferences";
import { handleCmsWorkerRequest } from "./cms-service.js";
import { resolveCmsSiteAccess, readCmsSiteSelector, readCmsAssistantSiteSelector, isCmsThemeEditorRoute, configuredCmsWorkers } from "./cms-authority.js";
import { withLocalStudioCmsContext } from "@inneranimalmedia/agentsam-cms/account-context";
import { serveCanonicalHomepage } from "./canonical-homepage.js";
import { isPublicSitePath, publicSitePathForRequest, servePublicSitePage } from "./public-site.js";
import { handlePublicConfigRequest } from "./public-config.js";
import { listNativeOAuthAvailability } from "@inneranimalmedia/agentsam-identity/contracts/sign-in-options";
import { handleGoogleDesktopExchangeRequest } from "./goaude.js";
import {
  handleGoogleCliCloudRequest,
  isGoogleCliCloudCallbackRequest,
  isGoogleCliCloudPath,
} from "./gclioa.js";
import { loadConnectionsRegistry, safePluginSettingsRecord } from "./connections-registry.js";
import { readAccountSideStageCatalog, updateAccountSideStage } from "./plugin-side-stages.js";
import { handleDatabaseRequest, isDatabaseRequest, resolveDeploymentOwnerAccount, probeHyperdrive } from "./database-service.js";
import { handleWorkRequest, isWorkRequest } from "./work-service.js";
import { drainWebhookDeliveries, handleWebhookOperations, handleInboundWebhook } from "./webhook-operations.js";
import { consumeCloudflareEmailEvents } from "./email-lifecycle.js";
import { handleMailApi, drainCommunicationsQueue, handleCloudflareInboundEmail, handleResendInboundWebhook, handleResendOutboundWebhook, enqueueDueGmailSyncJobs } from "./email-runtime.js";
export { CanvasWorkflow } from "./canvas-workflow-entrypoint.js";
export { IamLocalTerminal } from "./iam-local-terminal.js";
import { handleSamSpeaksRequest } from "@inneranimalmedia/agentsam-communications/samspeaks";
import { handleStudioChatHistory } from "./studio-chat-history.js";
import { handleSdkSessionSync } from "./sdk-session-sync.js";
import { workflowScope, WORKFLOW_ACCOUNT_HEADER } from "./workflow-account.js";
import {handleOpenScadLibraries} from "./cad-openscad-libraries.js";
import { canonicalStudioPath, canonicalMediaDashboardPath, isMediaDashboardPath, isStudioAdminPath, resolveLegacyContentMediaPath, STUDIO_ADMIN_PRERENDERED_ROUTES, resolveRetiredStructurePath, isRetiredSitesPath } from "../../shared/studio-admin-routes.mjs";
import { isLocalStudioEcommerceDocumentPath } from "../../shared/ecommerce-admin-routes.mjs";
import { handleKnowledgeNodeApiRequest } from "./knowledge-node-api.js";
import { completeGmailOAuth, isGmailOAuthCallbackRequest } from "./gmail-service.js";
import { completeConnectorOAuth, isConnectorOAuthCallbackRequest, refreshStudioGithubGrant } from "./connector-oauth.js";
import { createLocalStudioPluginRuntime, loadPluginRegistry, updateLocalStudioPluginPreferences } from "./plugin-registry.js";
import { searchConnectedAgentTools } from "./connected-agent-tools.js";
import { updatePluginProfile } from "./plugin-profile.js";
import { listPluginTools } from "./plugin-tools.js";
import { savePluginIcon, readPluginIcon, clearPluginIcon, PLUGIN_ICON_MAX_BYTES } from "./plugin-icon.js";
import { exportPluginPackage, applyPluginVersion, uninstallCustomMcp } from "./plugin-package.js";
import { listCatalogForAccount, installFromCatalog, removeCatalogInstallation } from "./plugin-discovery.js";
import { registerCustomMcp, renameCustomMcp, removeCustomMcp, checkMcpHealth, isCustomMcp } from "./custom-mcp.js";
import { redeemMachineEnrollment, reportMachine } from "./machine-pairing.js";
import { mintDeviceCredential } from "./device-credential-mint.js";
import { handleMachineAccountRoute, handleDeviceEnrollmentRoute, machineErrorCode, machineErrorResponse } from "./machine-pairing-routes.js";
import { handleRuntimeProviderDiscoveryRoute } from "./runtime-provider-discovery.js";
import { handleCloudflareRuntimeRoute } from "./cloudflare-runtime.js";
import { handleCloudflareTunnelsRoute } from "./cloudflare-tunnels.js";
import { handleTerminalSessionRoute, recordHostedConnect } from "./terminal-session-routes.js";
import { connectSandboxTerminal, handleSandboxTerminalUpgrade } from "./sandbox-bridge.js";
import { handleGoogleCloudProvisionRoute } from "./google-cloud-provision.js";
import { handleDelegatedCredentialRoute } from "./agentsam-delegated-credential-routes.js";
import { beginPluginOAuth, completePluginOAuth, disconnectPublicPlugin, pluginOAuthReturnUrl } from "./plugin-oauth.js";
import { handleStudioSkills } from "./studio-skills.js";
import { handleStudioHooks } from "./studio-hooks.js";
import { handleStudioLifecycleHooks } from "./studio-lifecycle-hooks.js";
import { handleStudioRules } from "./studio-rules.js";
import { handleStudioMemory } from "./studio-memory.js";
import { drainMemoryProjections } from "./studio-memory-retrieval.js";
import { handleStudioAgentSettings } from "./studio-agents-settings.js";
import { handleStudioUserPreferences, handleStudioNewTabPreferences, handleStudioAccountAvatar, handleStudioCompanionSettings, getStudioModelVisibilityPreferences, setStudioModelVisibilityPreference } from "./studio-user-preferences.js";
import { handleStudioLivingPlan } from "./studio-living-plan.js";
import { handleStudioStorageSettings } from "./studio-storage-settings.js";
import { handleMovieModeStorageApi } from "./moviemode-storage-api.js";
import { handleStudioNotificationSettings, assertMutationGuards } from "./studio-notification-settings.js";
import { readPluginWorkspace } from "./plugin-workspace.js";
import { handleBrandRegistryRequest } from "./brand-registry.js";
import { emitAnalyticsFact } from "./analytics-service.js";
import { agentControlAuthMode, handleAgentControlRequest } from "./agent-control-service.js";
import { credentialAdminAccess, credentialSubjects, credentialExpiration, credentialUsage } from "./credential-admin.js";
import { drainHostedAcpQueue } from "./acp-execution-host.js";
import { handleAnalyticsQueryRequest } from "./analytics-query-service.js";
import {
  mintStudioCredential,
  listStudioCredentials,
  rotateStudioCredential,
  revokeStudioCredential,
} from "./agentsam-credentials-mint.js";
import localStudioApp from "../../agentsam.app.json";
import { MAC_DOWNLOAD_PATH, PWA_MANIFEST_PATH, redirectToMacDownload, serveWebManifest } from "./desktop-distribution.js";
import cadCreatorApp from "../../../cad-creator/agentsam.app.json";
import ecommerceApp from "../../../ecommerce-cms-agentsam/agentsam.app.json";
import goalGuruApp from "../../../../packages/agentsam-goalguru/agentsam.app.json";
import { handleStudioPlatformProducts } from "./studio-platform-products.js";
import { handleStudioSitesOverview } from "./studio-sites-overview.js";
import { handleStudioThemeDrafts } from "./studio-theme-drafts.js";
import { handleStudioWebsiteThemeCatalog } from "./studio-website-theme-catalog.js";
import { handleStudioWebsiteThemeInstall } from "./studio-website-theme-install.js";
import { handleStudioThemes } from "./studio-themes.js";
import { handleStudioNavigation, loadStudioNavigationCatalog } from "./studio-navigation-preferences.js";
import { listLauncherApps, installNativeAdminApp, removeNativeAdminApp, setNativeAdminAppEnabled, setNativeAdminAppPinned, touchNativeAdminAppOpened } from "./apps-launcher.js";
import { listBrowserHistory, recordBrowserVisit, removeBrowserHistoryEntry } from "./browser-history.js";
import { handleAccountWidgetsRequest } from "./account-widgets.js";
import { handleNewsletterSubscribers } from "./newsletter-subscribers.js";
import { handleVoiceRequest } from "./voice.js";
import { handleStudioWidgetData } from "./studio-widget-data.js";
import { listEmbedPolicy, listTrustedOrigins, trustOrigin, untrustOrigin } from "./browser-trust.js";
import { handleBrowserPage } from "./browser-page.js";
import { handleAgentSamFormsApi, handleAgentSamFormsPublic } from "./agentsam-forms.js";
import { servePackagedConsole, shouldServeProductCatalogView } from "./packaged-console.js";
import { handleAdminApi as handleEcommerceAdminApi } from "../../../ecommerce-cms-agentsam/backend/admin/api.js";
import { ensureAssetStorage } from "@inneranimalmedia/agentsam-cms/asset-storage-runtime";
import { handleMediaServe } from "@inneranimalmedia/agentsam-cms/media-serve";
import { handleStudioContentMediaApi, resolveCloudflareProductMediaReference } from "./content-media-api.js";
import { handleCompletefulWebhook } from "../../../ecommerce-cms-agentsam/backend/webhooks/completeful.js";
import { handleGitHubAppWebhook } from "./github-app-webhooks.js";
import { handleOpenAIWebhook } from "./openai-webhooks.js";
import { handleGitHubAppSettingsRequest } from "./github-app-settings.js";
import { serveCatalogImage } from "../../../ecommerce-cms-agentsam/backend/completeful/images.js";
import { completefulRequest } from "@inneranimalmedia/agentsam-cms/completeful-client";
import { resolveAccountProviderCredential } from "./provider-credential-runtime.js";

const APP = localStudioApp;
const ROUTE_PROJECTION = projectionFromAppManifest(APP);
const ROUTE_REGISTRY = createRouteRegistry([ROUTE_PROJECTION]);
const PROVIDER_REGISTRY = createProviderRegistry();

const LOGIN_PATH = ROUTE_REGISTRY.resolve(APP.id, IDENTITY_ROUTE_IDS.LOGIN);
const SIGNUP_PATH = ROUTE_REGISTRY.resolve(APP.id, IDENTITY_ROUTE_IDS.SIGNUP);
const RESET_PATH = ROUTE_REGISTRY.resolve(APP.id, IDENTITY_ROUTE_IDS.RESET);
// Every MCP endpoint, including connect and discovery aliases, is resolved from the app manifest.
const resolveMcpRoutes = () => resolveManifestRouteNamespace(
  APP,
  'mcp',
  (appId, routeId) => ROUTE_REGISTRY.resolve(appId, routeId),
);
const MERCHANT_ROUTES = Object.freeze({
  entry:ROUTE_REGISTRY.resolve(APP.id,'commerce.merchant.start'),
  identity:{
    me:ROUTE_REGISTRY.resolve(APP.id,IDENTITY_ROUTE_IDS.AUTH_ME),
    login:LOGIN_PATH, signup:SIGNUP_PATH,
  },
  sites:{
    list:ROUTE_REGISTRY.resolve(APP.id,'commerce.sites'),
    create:ROUTE_REGISTRY.resolve(APP.id,'commerce.sites'),
  },
  destinations:{
    store:ROUTE_REGISTRY.resolve(APP.id,'commerce.store')+'?site_id={site_id}',
    pages:ROUTE_REGISTRY.resolve(APP.id,'commerce.pages')+'?site_id={site_id}',
    themes:ROUTE_REGISTRY.resolve(APP.id,'commerce.store')+'?site_id={site_id}',
  },
  branding:{name:'InnerAnimalMedia'},
  siteIdParam:'site_id',
  selectionStorageKey:'agentsam.cms.selected-site.v1',
  selectionEvent:'agentsam:cms-site-changed',
});

// Paths owned by the identity package (auth pages, auth API, OAuth, company branding).
const IDENTITY_EXACT_PATHS = new Set([
  LOGIN_PATH,
  SIGNUP_PATH,
  RESET_PATH,
  "/api/company",
].filter(Boolean));
function isIdentityPath(pathname) {
  return (
    IDENTITY_EXACT_PATHS.has(pathname) ||
    pathname.startsWith("/api/auth/") ||
    pathname.startsWith("/api/oauth/") ||
    pathname === "/api/account" ||
    pathname.startsWith("/api/account/")
  );
}

function isProtectedAppPath(pathname) {
  return mountRequiresAuth(pathname, APP);
}

function isSiteScopedCmsAdminApi(pathname, request) {
  const globalCmsRoutes = new Set([
    "/api/admin/cms/registry",
    "/api/admin/cms/embed-catalog",
    "/api/admin/cms/resolve-portal/templates",
    "/api/admin/cms/checkout-previews/offers",
  ]);
  if (globalCmsRoutes.has(pathname) || pathname === "/api/admin/cms/sites") return false;

  // Account-wide catalog inventory is explicitly read-only. Every product,
  // collection, variant, and inventory mutation still resolves an authorized
  // site before the commerce handler receives the request.
  const accountWideCatalogRead = ["GET", "HEAD"].includes(request?.method)
    && new URL(request.url).searchParams.get("scope") === "account"
    && ["/api/admin/products", "/api/admin/collections"].includes(pathname);
  if (accountWideCatalogRead) return false;

  const siteCommerceRoute = pathname === "/api/admin/products"
    || /^\/api\/admin\/collections(?:\/[A-Za-z0-9_-]+(?:\/items)?)?$/.test(pathname)
    || /^\/api\/admin\/(?:products\/\d+(?:\/variants|\/images(?:\/[A-Za-z0-9_-]+(?:\/primary)?)?)?|variants\/\d+(?:\/inventory)?|inventory)$/.test(pathname);
  return siteCommerceRoute
    || pathname.startsWith("/api/admin/product-studio/")
    || pathname.startsWith("/api/admin/theme-editor/")
    || pathname.startsWith("/api/admin/store/themes/")
    || pathname.startsWith("/api/admin/cms/");
}

function isLocalStudioCommerceApi(pathname) {
  return pathname === "/api/admin/overview"
    || pathname === "/api/admin/me"
    || pathname === "/api/admin/products"
    || /^\/api\/admin\/collections(?:\/[A-Za-z0-9_-]+(?:\/items)?)?$/.test(pathname)
    || /^\/api\/admin\/(?:products\/\d+(?:\/variants|\/images(?:\/[A-Za-z0-9_-]+(?:\/primary)?)?)?|variants\/\d+(?:\/inventory)?|inventory|collections)$/.test(pathname)
    || pathname === "/api/admin/platform/bindings"
    || pathname === "/api/admin/media" || pathname.startsWith("/api/admin/media/")
    || pathname.startsWith("/api/admin/assets/")
    || pathname.startsWith("/api/admin/growth/")
    || pathname.startsWith("/api/admin/product-studio/")
    || pathname.startsWith("/api/admin/completeful/")
    || pathname.startsWith("/api/admin/cms/")
    || pathname.startsWith("/api/admin/agentsam/")
    || pathname.startsWith("/api/admin/theme-editor/")
    || pathname.startsWith("/api/admin/store/");
}

/** Install paths derived from app manifests (not a hardcoded mini-registry). */
function buildInstallTargets(manifests) {
  const map = { "/install": "", "/install/app": "desktop" };
  for (const m of manifests) {
    if (!m?.id) continue;
    const selector = m.install?.selector || m.id;
    const paths = Array.isArray(m.install?.paths) && m.install.paths.length
      ? m.install.paths
      : [`/install/${m.id}`];
    for (const p of paths) map[p] = selector;
  }
  return Object.freeze(map);
}

const INSTALL_APP_TARGETS = buildInstallTargets([
  localStudioApp,
  cadCreatorApp,
  ecommerceApp,
  goalGuruApp,
]);

/**
 * One generic installer script. An /install/<app> path preselects that app;
 * an explicit --app on the client still wins, and plain /install stays the CLI.
 */
const INSTALLABLE_SELECTORS = new Set(["desktop", "local-studio", "cad-creator", "ecommerce-cms-agentsam"]);

function serveInstallScript(pathname) {
  const selector = INSTALL_APP_TARGETS[pathname];
  const script = INSTALLABLE_SELECTORS.has(selector)
    ? installScript.replace('\nPATH_APP=""\n', `\nPATH_APP="${selector}"\n`)
    : installScript;
  return new Response(script, {
    headers: {
      "content-type": "text/x-shellscript; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

/**
 * Local Studio Worker — vault + credential mint (agentsam-sdk Worker `agentsam-sdk`).
 *
 * Crypto SSOT: `@inneranimalmedia/agentsam-vault` AES-256-GCM
 *   VAULT_MASTER_KEY = `v1.<base64 of exactly 32 bytes>` (no truncate/hash fallbacks)
 *   AAD              = `${accountId}:${serviceName}:${secretName}` (accountId = accounts.id au_*)
 *   packed           = base64(iv || ciphertext||tag)
 *
 * Stores:
 *   user_secrets              — account BYOK ciphertext
 *   agentsam_api_credentials  — minted aak_* / brk_* (hash only; secret_once once)
 *
 * Routes:
 *   GET/POST/DELETE /api/vault/secrets
 *   GET/POST/DELETE /api/vault/credentials
 *   GET /api/llm/inventory
 *   GET /health
 *
 * Auth: session cookie (accounts.id) OR AGENTSAM_BRIDGE_KEY (+ X-User-Id for the account).
 * Session always wins over a client-asserted X-User-Id.
 */
const STUDIO_VAULT_ACTOR = APP.id;

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extra,
    },
  });
}

function last4(value) {
  return vaultLast4(value);
}

async function decryptSecret(env, row, accountId) {
  const aad = accountId + ":" + row.service_name + ":" + row.secret_name;
  return (await openVaultRow(env, row, aad, { db: env.DB, accountId })).value;
}


/**
 * Resolve the validated session user via the identity package (D1
 * auth_sessions). Browser requests use the cookie; installed desktop requests
 * use the Keychain-backed Bearer session. Returns null when neither credential
 * is present or the session is missing/expired/revoked.
 */
async function resolveSessionUser(request, env) {
  return resolveStudioSessionUser(request, env, { app: APP, routeRegistry: ROUTE_REGISTRY });
}

async function guardStudioDocument(request, env) {
  return guardStudioDocumentSession(request, {
    resolveUser: () => resolveSessionUserId(request, env), loginPath: LOGIN_PATH,
  });
}

async function resolveSessionUserId(request, env) {
  return (await resolveSessionUser(request, env))?.id || null;
}

/**
 * Bind a Nitro-bound Studio request to the validated session user by
 * rewriting X-User-Id. Returns the (possibly cloned) request. Only the
 * session value is ever written — the client header can narrow nothing.
 */
function bindSessionUser(request, sessionUserId) {
  try {
    const headers = new Headers(request.headers);
    headers.set("x-user-id", sessionUserId);
    return new Request(request, { headers });
  } catch (err) {
    console.error("session_bind_error", String(err));
    return null;
  }
}

/**
 * Vault authority: session identity is accounts.id (au_*).
 * user_secrets.account_id owns rows — never tenant/workspace.
 * VAULT_MASTER_KEY is Worker AES-GCM material (`v1.<base64-32>`), not a personal key.
 */
function resolveVaultAccountId(sessionUserId) {
  const accountId = String(sessionUserId || "").trim();
  if (!accountId) throw new Error("vault_owner_required");
  return accountId;
}

/** Same-origin only for vault/credential surfaces (no reflective CORS). */
function vaultCors(request) {
  const origin = request.headers.get("origin");
  if (!origin) return {};
  const self = new URL(request.url).origin;
  if (origin !== self) return {};
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-credentials": "true",
    "access-control-allow-headers": "authorization, content-type, x-user-id, x-bridge-key",
    "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
    vary: "Origin",
  };
}

async function audit(env, row) {
  const accountId = String(row.account_id || "").trim();
  if (!accountId || !row.secret_id) return;
  try {
    // tenant_id column is NOT NULL legacy — mirror account_id (au_*), never a fake tenant.
    await env.DB.prepare(
      `INSERT INTO secret_audit_log (
         id, secret_id, secret_source, tenant_id, account_id, user_id, event_type,
         triggered_by, previous_last4, new_last4, notes, created_at
       ) VALUES (?, ?, 'user_secrets', ?, ?, ?, ?, ?, ?, ?, ?, unixepoch())`,
    )
      .bind(
        `saudit_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
        row.secret_id,
        accountId,
        accountId,
        accountId,
        row.event_type,
        row.triggered_by || STUDIO_VAULT_ACTOR,
        row.previous_last4 || null,
        row.new_last4 || null,
        row.notes || null,
      )
      .run();
  } catch (err) {
    console.error("audit_failed", String(err));
  }
}

async function handleList(env, accountId) {
  const { results } = await env.DB.prepare(
    `SELECT id, secret_name, secret_type, kind, service_name, description, is_active,
            expires_at, last_used_at, usage_count, created_at, updated_at,
            metadata_json
     FROM user_secrets
     WHERE account_id = ? AND is_active = 1
     ORDER BY updated_at DESC
     LIMIT 100`,
  )
    .bind(accountId)
    .all();

  const connectionResult = await env.DB.prepare(
    `SELECT p.plugin_key, i.secret_ref
       FROM agentsam_plugin_installations i
       JOIN agentsam_plugins p ON p.id = i.plugin_id
      WHERE i.account_id = ? AND i.secret_ref IS NOT NULL`,
  ).bind(accountId).all();
  const selectedConnectionByProvider = new Map(
    (connectionResult?.results || []).map((row) => [String(row.plugin_key || '').toLowerCase(), String(row.secret_ref || '')]),
  );

  return json({
    ok: true,
    count: results?.length ?? 0,
    secrets: (results || []).map((r) => {
      let metadata = {};
      try {
        metadata = JSON.parse(String(r.metadata_json || "{}"));
      } catch {
        metadata = {};
      }
      return {
        id: r.id,
        vault_item_id: r.id,
        name: r.secret_name,
        type: r.secret_type,
        kind: r.kind || "provider_key",
        service: r.service_name,
        description: r.description,
        expires_at: r.expires_at,
        last_used_at: r.last_used_at,
        usage_count: r.usage_count,
        created_at: r.created_at,
        updated_at: r.updated_at,
        last4: typeof metadata.last4 === "string" ? metadata.last4 : null,
        crypto_format: typeof metadata.crypto_format === "string" ? metadata.crypto_format : null,
        is_default_connection: selectedConnectionByProvider.get(String(r.service_name || '').toLowerCase()) === String(r.id),
        validation_status: typeof metadata.validation_status === "string" ? metadata.validation_status : null,
        validated_at: Number.isFinite(Number(metadata.validated_at)) ? Number(metadata.validated_at) : null,
        last_validation_error: typeof metadata.last_validation_error === "string" ? metadata.last_validation_error : null,
      };
    }),
  });
}

async function handleCreate(env, accountId, body) {
  const rawService = String(body.service_name || body.service || "").trim().toLowerCase();
  // Canonical service_name for AAD — aliases only, no silent remaps to unrelated ids.
  const service =
    rawService === "cloudflare_r2" || rawService === "cf"
      ? "cloudflare"
      : rawService === "google_ai" || rawService === "google"
        ? "gemini"
        : rawService === "grok"
          ? "xai"
          : rawService;
  const name = String(body.secret_name || body.name || service || "default").trim();
  const value = String(body.value || body.secret || "").trim();
  const secretType = String(body.secret_type || "api_key").trim();
  const description = body.description ? String(body.description).slice(0, 500) : null;
  const kind =
    String(body.kind || "").trim() === "credential_bundle" || secretType === "credential"
      ? "credential_bundle"
      : "provider_key";

  if (!service) return json({ ok: false, error: "service_name required" }, 400);
  if (!value || value.length < 8) return json({ ok: false, error: "value too short" }, 400);
  const known = await env.DB.prepare(
    "SELECT kind, metadata_json FROM agentsam_service_registry WHERE service_name = ?",
  ).bind(service).first();
  if (!known) return json({ ok: false, error: "provider_not_available" }, 400);
  let serviceMetadata = {};
  try { serviceMetadata = JSON.parse(String(known.metadata_json || "{}")); } catch { serviceMetadata = {}; }
  if (serviceMetadata.credential_storage === "agentsam_api_credentials" || serviceMetadata.credential_kind === "agentsam_api_credential") {
    return json({ ok: false, error: "use_agentsam_api_credential_manager" }, 409);
  }
  // Internal infrastructure registry rows (tunnels, VPC, ExecOS, sandbox,
  // go-worker) are inventory, not key providers: never mint user secrets
  // against them just because a registry row exists.
  if (serviceMetadata.internal === true || serviceMetadata.credential_storage === "none") {
    return json({ ok: false, error: "service_not_a_credential_provider" }, 409);
  }

  // Creation never overwrites an active credential. Explicit replacement requires
  // verification and a separate selection/revocation workflow.
  const existing = await env.DB.prepare("SELECT id FROM user_secrets WHERE account_id=? AND secret_name=? AND service_name=? AND is_active=1")
    .bind(accountId,name,service).first();
  if (existing) return json({ok:false,error:"vault_active_secret_exists",action:"Save a new uniquely named credential, verify it and then select it."},409);
  // AAD must match decrypt sites exactly: `${accountId}:${service_name}:${secret_name}`.
  const sealed = await sealVaultRow(env, {accountId, service, name, value});
  const ciphertext = sealed.ciphertext;
  const id = `usec_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
  const now = Math.floor(Date.now() / 1000);

  const stored = await env.DB.prepare(
    `INSERT INTO user_secrets (
       id, account_id, secret_name, secret_value_encrypted, secret_type, kind,
       description, service_name, is_active, created_at, updated_at, metadata_json
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
     ON CONFLICT(account_id, secret_name, service_name) DO UPDATE SET
       secret_value_encrypted = excluded.secret_value_encrypted,
       secret_type = excluded.secret_type,
       kind = excluded.kind,
       description = excluded.description,
       is_active = 1,
       updated_at = excluded.updated_at,
       metadata_json = excluded.metadata_json
       WHERE user_secrets.is_active = 0
         AND (user_secrets.secret_value_encrypted NOT LIKE 'asrust:%'
          OR excluded.secret_value_encrypted LIKE 'asrust:v1:%') `,
  )
    .bind(
      id,
      accountId,
      name,
      ciphertext,
      secretType === "credential" ? "credential" : secretType,
      kind,
      description,
      service,
      now,
      now,
      JSON.stringify({
        key_version: sealed.keyVersion,
        crypto_format: sealed.format,
        aad_bound: true,
        source: STUDIO_VAULT_ACTOR,
        kind,
        last4: last4(value),
      }),
    )
    .run();
  if (stored?.meta?.changes === 0) return json({ok:false,error:'vault_conflict_or_kms_downgrade_refused'},409);


  const row = await env.DB.prepare(
    `SELECT id FROM user_secrets WHERE account_id = ? AND secret_name = ? AND service_name = ?`,
  )
    .bind(accountId, name, service)
    .first();

  await audit(env, {
    secret_id: row?.id || id,
    account_id: accountId,
    event_type: "created",
    new_last4: last4(value),
    notes: `service=${service}`,
  });

  return json({
    ok: true,
    id: row?.id || id,
    vault_item_id: row?.id || id,
    service,
    name,
    crypto_format: sealed.format,
    last4: last4(value),
  });
}

async function handleDelete(env, accountId, secretId) {
  const existing = await env.DB.prepare(
    `SELECT id FROM user_secrets WHERE id = ? AND account_id = ?`,
  )
    .bind(secretId, accountId)
    .first();
  if (!existing) return json({ ok: false, error: "not found" }, 404);

  await env.DB.prepare(
    `UPDATE user_secrets SET is_active = 0, updated_at = unixepoch() WHERE id = ? AND account_id = ?`,
  )
    .bind(secretId, accountId)
    .run();

  await audit(env, {
    secret_id: secretId,
    account_id: accountId,
    event_type: "revoked",
    notes: "soft-revoke",
  });

  return json({ ok: true, id: secretId, revoked: true });
}

/**
 * Server-side vault resolution for identity-owned outbound capabilities
 * (transactional email). The company row names WHICH account's vault holds the
 * credential (meta.credentials.<purpose>.vault_account_id); this host only
 * decrypts that account's active row for the requested provider. Precedence and
 * the env compatibility lane come from @inneranimalmedia/agentsam-vault.
 */
function createIdentityCredentialResolver(env) {
  return async function resolveCredential({ provider, accountId }) {
    // The installation's own mail key decides account mail; a key saved in someone's vault does not.
    if (provider === "resend" && String(env.RESEND_API_KEY || "").trim()) return { value: String(env.RESEND_API_KEY).trim(), source: "environment" };
    const resolver = createCredentialResolver({
      env,
      envMap: { resend: "RESEND_API_KEY" },
      async lookupVaultMeta({ provider: service }) {
        if (!accountId || !env.DB) return null;
        const row = await env.DB.prepare(
          `SELECT id, metadata_json FROM user_secrets
           WHERE account_id = ? AND service_name = ? AND is_active = 1
           ORDER BY updated_at DESC LIMIT 1`,
        ).bind(accountId, service).first();
        if (!row?.id) return null;
        let meta = {};
        try { meta = JSON.parse(row.metadata_json || "{}"); } catch { meta = {}; }
        return { ref: row.id, last4: meta.last4 };
      },
      async unwrap(ref) {
        const row = await env.DB.prepare(
          `SELECT id, account_id, secret_name, service_name, secret_value_encrypted, metadata_json
           FROM user_secrets WHERE id = ? AND account_id = ? AND is_active = 1`,
        ).bind(ref, accountId).first();
        if (!row) return null;
        const value = await decryptSecret(env, row, accountId);
        await env.DB.prepare(
          `UPDATE user_secrets SET last_used_at = unixepoch(), usage_count = COALESCE(usage_count,0) + 1 WHERE id = ?`,
        ).bind(row.id).run();
        await audit(env, {
          secret_id: row.id,
          account_id: row.account_id,
          event_type: "decrypted_for_use",
          new_last4: last4(value),
          notes: "identity:email.transactional",
        });
        return value;
      },
    });
    return resolver.resolve({ provider });
  };
}

async function handleSetProviderConnection(env, accountId, provider, body = {}) {
  const selected = await selectProviderConnection(env, accountId, provider, body);
  return json(selected.body, selected.statusCode);
}

const CLOUDFLARE_DEPLOY_HOOK_RE = /^https:\/\/api\.cloudflare\.com\/client\/v4\/workers\/builds\/deploy_hooks\/[A-Za-z0-9-]+$/;

/**
 * Cloudflare provider secrets are either API tokens or Workers Builds deploy-hook
 * URLs. A deploy hook is not a read-only verification operation. The secret value
 * never appears in the response, logs or stored metadata.
 */
async function testCloudflareProviderSecret(env, accountId, row) {
  let metadata = {};
  try { metadata = JSON.parse(row.metadata_json || "{}"); } catch { metadata = {}; }
  if (metadata.kind && metadata.kind !== "provider_key") {
    return json({ ok: false, error: "provider_test_not_supported", provider: "cloudflare" }, 400);
  }
  if (row.secret_name === BASIN_TOKEN_NAME) {
    const result = await testBasinSqlCredential(env, accountId, row.id);
    metadata.validation_status = result.ok ? "connected" : result.reason === "basin_permission_required" ? "auth_error" : "degraded";
    metadata.validated_at = Math.floor(Date.now() / 1000);
    if (result.ok) delete metadata.last_validation_error; else metadata.last_validation_error = result.reason;
    await env.DB.prepare("UPDATE user_secrets SET metadata_json = ?, updated_at = unixepoch() WHERE id = ? AND account_id = ?")
      .bind(JSON.stringify(metadata), row.id, accountId).run();
    return result.ok
      ? json({ ok: true, provider: "cloudflare", kind: "basin_sql", status: "connected" })
      : json({ ok: false, provider: "cloudflare", kind: "basin_sql", error: result.reason, action: result.action }, 502);
  }
  let outcome;
  try {
    const credential = await resolveAccountProviderCredential(env, accountId, {
      provider: "cloudflare", kind: "provider_api_key", credentialId: row.id, allowEnvironmentFallback: false,
    });
    const value = String(credential?.value || "").trim();
    if (!value) return json({ ok: false, error: "provider_credential_missing" }, 409);
    if (CLOUDFLARE_DEPLOY_HOOK_RE.test(value)) {
      return json({ok:false,error:"provider_test_not_supported",kind:"deploy_hook",action:"Deploy hooks trigger builds and cannot be verified without mutation."},409);
    }
    const response = await fetch("https://api.cloudflare.com/client/v4/user/tokens/verify", {
      headers: { Authorization: `Bearer ${value}` }, redirect:"error", signal:AbortSignal.timeout(10000),
    });
    outcome = { kind: "api_token", status: response.status, ok: response.ok };
  } catch (error) {
    outcome = { kind: "unknown", status: 0, ok: false, code: String(error?.code || "provider_connection_failed").slice(0, 100) };
  }
  metadata.validation_status = outcome.ok ? "connected" : (outcome.status === 401 || outcome.status === 403 || outcome.status === 404 ? "auth_error" : "degraded");
  metadata.validated_at = Math.floor(Date.now() / 1000);
  if (outcome.ok) delete metadata.last_validation_error; else metadata.last_validation_error = outcome.code || `http_${outcome.status}`;
  await env.DB.prepare(
    "UPDATE user_secrets SET metadata_json = ?, updated_at = unixepoch() WHERE id = ? AND account_id = ?",
  ).bind(JSON.stringify(metadata), row.id, accountId).run().catch(() => {});
  if (!outcome.ok) {
    return json({ ok: false, error: outcome.status === 401 || outcome.status === 403 || outcome.status === 404 ? "provider_credential_rejected" : "provider_connection_failed", kind: outcome.kind }, 502);
  }
  return json({ ok: true, provider: "cloudflare", status: "connected", kind: outcome.kind });
}

async function handleTestProviderSecret(env, accountId, secretId) {
  const row = await env.DB.prepare(
    `SELECT id, service_name, secret_name, metadata_json FROM user_secrets
      WHERE id = ? AND account_id = ? AND is_active = 1 LIMIT 1`,
  ).bind(secretId, accountId).first();
  if (!row) return json({ ok: false, error: "not_found" }, 404);
  const provider = String(row.service_name || "").toLowerCase();
  if (provider === "resend") {
    const result = await testResendProviderConnection(env, accountId, row.id);
    return json(result.body, result.statusCode);
  }
  if (provider === "cloudflare") return testCloudflareProviderSecret(env, accountId, row);
  if (provider !== "completeful") {
    return json({ ok: false, error: "provider_test_not_supported", provider }, 400);
  }
  try {
    const credential = await resolveAccountProviderCredential(env, accountId, {
      provider,
      kind: "provider_api_key",
      credentialId: row.id,
      allowEnvironmentFallback: false,
    });
    if (!credential?.value) return json({ ok: false, error: "provider_credential_missing" }, 409);
    const providerEnv = { ...env, CAPP_KEY: credential.value };
    const response = await completefulRequest(providerEnv, "GET", "/shops");
    let metadata = {};
    try { metadata = JSON.parse(row.metadata_json || "{}"); } catch { metadata = {}; }
    metadata.validation_status = "connected";
    metadata.validated_at = Math.floor(Date.now() / 1000);
    delete metadata.last_validation_error;
    await env.DB.prepare(
      "UPDATE user_secrets SET metadata_json = ?, updated_at = unixepoch() WHERE id = ? AND account_id = ?",
    ).bind(JSON.stringify(metadata), row.id, accountId).run();
    await env.DB.prepare(
      `UPDATE agentsam_plugin_installations SET secret_ref = COALESCE(secret_ref, ?),
          setup_status = 'connected', health_status = 'healthy', last_error_code = NULL,
          last_error_message = NULL, updated_at = unixepoch()
        WHERE account_id = ? AND plugin_id = (SELECT id FROM agentsam_plugins WHERE plugin_key = 'completeful' LIMIT 1)
          AND (secret_ref IS NULL OR secret_ref = ?)`,
    ).bind(row.id, accountId, row.id).run();
    return json({ ok: true, provider, status: "connected", request_id: response.meta?.request_id || null });
  } catch (error) {
    const code = String(error?.code || (error?.status === 401 || error?.status === 403 ? "provider_credential_rejected" : "provider_connection_failed"));
    const status = error?.status === 401 || error?.status === 403 ? "auth_error" : "degraded";
    let metadata = {};
    try { metadata = JSON.parse(row.metadata_json || "{}"); } catch { metadata = {}; }
    metadata.validation_status = status;
    metadata.validated_at = Math.floor(Date.now() / 1000);
    metadata.last_validation_error = code.slice(0, 100);
    await env.DB.prepare(
      "UPDATE user_secrets SET metadata_json = ?, updated_at = unixepoch() WHERE id = ? AND account_id = ?",
    ).bind(JSON.stringify(metadata), row.id, accountId).run();
    await env.DB.prepare(
      `UPDATE agentsam_plugin_installations SET setup_status = 'configured', health_status = ?,
          last_error_code = ?, last_error_message = ?, updated_at = unixepoch()
        WHERE account_id = ? AND plugin_id = (SELECT id FROM agentsam_plugins WHERE plugin_key = 'completeful' LIMIT 1)
          AND secret_ref = ?`,
    ).bind(status, code.slice(0, 120), 'Provider connection validation failed', accountId, row.id).run();
    const httpStatus = error?.status === 401 || error?.status === 403 ? 401 : 502;
    return json({ ok: false, provider, status, error: code }, httpStatus);
  }
}

/** Internal decrypt-for-use — never expose via public docs as a browser API. */
async function handleUnwrap(env, accountId, body) {
  const secretId = String(body.id || body.secret_id || "").trim();
  if (!secretId) return json({ ok: false, error: "id required" }, 400);

  const row = await env.DB.prepare(
    `SELECT id, account_id, secret_name, service_name, secret_value_encrypted, metadata_json, is_active
     FROM user_secrets WHERE id = ? AND account_id = ?`,
  )
    .bind(secretId, accountId)
    .first();

  if (!row || !row.is_active) return json({ ok: false, error: "not found" }, 404);

  const aad = `${accountId}:${row.service_name}:${row.secret_name}`;
  let plaintext;
  try {
    plaintext = await decryptSecret(env, row, accountId);
  } catch (err) {
    await audit(env, {
      secret_id: secretId,
      account_id: accountId,
      event_type: "failed_decrypt",
      notes: String(err).slice(0, 200),
    });
    return json({ ok: false, error: "decrypt_failed" }, 500);
  }

  await env.DB.prepare(
    `UPDATE user_secrets SET last_used_at = unixepoch(), usage_count = COALESCE(usage_count,0) + 1
     WHERE id = ? AND account_id = ?`,
  )
    .bind(secretId, accountId)
    .run();

  await audit(env, {
    secret_id: secretId,
    account_id: accountId,
    event_type: "decrypted_for_use",
    new_last4: last4(plaintext),
    notes: "unwrap",
  });

  // Returned only to authorized server callers (API key). UI must never call this.
  return json({
    ok: true,
    id: secretId,
    service: row.service_name,
    name: row.secret_name,
    value: plaintext,
    last4: last4(plaintext),
  });
}

const SERVICE_TO_PROVIDER = Object.freeze(
  Object.fromEntries(
    PROVIDER_REGISTRY.list()
      .filter((p) => p.credential?.kind === "provider_api_key" || p.id === "cloudflare")
      .flatMap((p) => {
        const aliases = [p.id];
        if (p.id === "xai") aliases.push("grok");
        if (p.id === "gemini") aliases.push("google");
        return aliases.map((alias) => [alias, p.id]);
      }),
  ),
);

async function loadVaultCredentialsForAccount(env, accountId) {
  const { results } = await env.DB.prepare(
    "SELECT us.id, us.account_id, us.secret_name, us.service_name, us.secret_value_encrypted, us.metadata_json, "
      + "sr.kind AS service_kind, sr.metadata_json AS service_metadata_json "
      + "FROM user_secrets us LEFT JOIN agentsam_service_registry sr ON sr.service_name = us.service_name "
      + "WHERE us.account_id = ? AND us.is_active = 1 AND us.kind = 'provider_key' "
      + "AND (sr.kind = 'ai_provider' OR sr.kind IS NULL) "
      + "ORDER BY us.updated_at DESC LIMIT 100",
  ).bind(accountId).all();

  const credentials = [];
  for (const row of results || []) {
    const serviceName = String(row.service_name || '').trim().toLowerCase();
    if (serviceName === 'cloudflare' && row.secret_name === BASIN_TOKEN_NAME) continue;
    let serviceMetadata = {};
    try {
      const parsed = typeof row.service_metadata_json === 'string'
        ? JSON.parse(row.service_metadata_json)
        : row.service_metadata_json;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) serviceMetadata = parsed;
    } catch {
      serviceMetadata = {};
    }
    const modelDiscovery = serviceMetadata.model_discovery && typeof serviceMetadata.model_discovery === 'object'
      ? serviceMetadata.model_discovery
      : null;
    const providerId = String(serviceMetadata.provider_id || SERVICE_TO_PROVIDER[serviceName] || '').trim().toLowerCase();
    if (!providerId || (row.service_kind && row.service_kind !== 'ai_provider')) continue;
    if (modelDiscovery && modelDiscovery.enabled === false) continue;
    const aad = accountId + ":" + row.service_name + ":" + row.secret_name;
    try {
      const value = await decryptSecret(env, row, accountId);
      if (!String(value || '').trim()) continue;
      credentials.push({
        id: String(row.id || (serviceName + ":" + row.secret_name)),
        provider: providerId,
        serviceName,
        name: String(row.secret_name || serviceName),
        last4: last4(value),
        value,
        source: 'user_vault',
        ...(providerId === 'cloudflare' ? { cloudflare_account_id: env.CLOUDFLARE_ACCOUNT_ID || null } : {}),
      });
    } catch (err) {
      console.error('vault_inventory_decrypt_failed', providerId, String(err));
    }
  }
  return credentials;
}

/**
 * Resolve Completeful BYOK from the existing signed-in AgentSam account vault.
 * Never use a different storefront's database, settings or API key.
 * Decryption uses the same AAD and vault master key as /api/vault/secrets.
 */
async function completefulAccountEnvironment(env, accountId) {
  if (!accountId || !env.DB) return { ...env, CAPP_KEY: undefined, COMPLETEFUL_CREDENTIAL_SOURCE: "not_connected" };
  try {
    const installation = await env.DB.prepare(
      `SELECT i.secret_ref FROM agentsam_plugin_installations i
         JOIN agentsam_plugins p ON p.id = i.plugin_id
        WHERE i.account_id = ? AND p.plugin_key = 'completeful'
        ORDER BY i.updated_at DESC LIMIT 1`,
    ).bind(accountId).first();
    const credential = await resolveAccountProviderCredential(env, accountId, {
      provider: "completeful",
      kind: "provider_api_key",
      credentialId: installation?.secret_ref || undefined,
      allowEnvironmentFallback: false,
    });
    if (!credential?.value) {
      return { ...env, CAPP_KEY: undefined, COMPLETEFUL_CREDENTIAL_SOURCE: "not_connected" };
    }
    return {
      ...env,
      CAPP_KEY: credential.value,
      COMPLETEFUL_CREDENTIAL_SOURCE: "account_vault",
      COMPLETEFUL_CREDENTIAL_ID: credential.credentialId || null,
    };
  } catch (error) {
    // Missing, ambiguous or broken Vault credentials must never fall back to
    // a different account or a Worker-wide provider key.
    console.error("completeful_vault_resolution_failed", error?.message === "provider_connection_required"
      ? "provider_connection_required" : error?.name || "unknown");
    return { ...env, CAPP_KEY: undefined, COMPLETEFUL_CREDENTIAL_SOURCE: "vault_unavailable" };
  }
}

function platformCredentials(env) {
  const map = new Map();
  const put = (providerId, value, extra = {}) => {
    if (!value || !String(value).trim()) return;
    if (map.has(providerId)) return;
    map.set(providerId, { value: String(value).trim(), source: 'platform', ...extra });
  };
  put('openai', env.OPENAI_API_KEY);
  put('anthropic', env.ANTHROPIC_API_KEY);
  put('gemini', env.GEMINI_API_KEY);
  put('xai', env.XAI_API_KEY);
  put('cursor', env.CURSOR_API_KEY);
  put('cloudflare', env.CLOUDFLARE_API_TOKEN, {
    cloudflare_account_id: env.CLOUDFLARE_ACCOUNT_ID || null,
  });
  return map;
}

async function handleLlmModelPreference(env, accountId, request) {
  const body = await request.json().catch(() => ({}));
  const credentialId = String(body.credential_id || '').trim();
  const provider = String(body.provider || '').trim().toLowerCase();
  const modelId = String(body.model_id || '').trim();
  const visible = body.visible;
  if (!credentialId || !provider || !modelId || typeof visible !== 'boolean') {
    return json({ ok: false, error: 'invalid_model_preference' }, 400);
  }

  if (credentialId === 'host:cloudflare') {
    if (!env.AGENTSAM_WAI || typeof env.AGENTSAM_WAI.run !== 'function') {
      return json({ ok: false, error: 'model_resource_unavailable' }, 404);
    }
    if (provider !== 'cloudflare') {
      return json({ ok: false, error: 'model_credential_provider_mismatch' }, 409);
    }
  } else {
    const row = await env.DB.prepare(
      "SELECT us.service_name, sr.metadata_json AS service_metadata_json "
        + "FROM user_secrets us LEFT JOIN agentsam_service_registry sr ON sr.service_name = us.service_name "
        + "WHERE us.id = ? AND us.account_id = ? AND us.is_active = 1 "
        + "AND us.kind = 'provider_key' AND sr.kind = 'ai_provider' LIMIT 1",
    ).bind(credentialId, accountId).first();
    if (!row) return json({ ok: false, error: 'model_credential_not_found' }, 404);
    let metadata = {};
    try {
      metadata = typeof row.service_metadata_json === 'string'
        ? JSON.parse(row.service_metadata_json)
        : row.service_metadata_json || {};
    } catch {
      metadata = {};
    }
    const providerId = String(metadata.provider_id || SERVICE_TO_PROVIDER[String(row.service_name || '').toLowerCase()] || '').toLowerCase();
    if (providerId !== provider) return json({ ok: false, error: 'model_credential_provider_mismatch' }, 409);
  }

  try {
    const saved = await setStudioModelVisibilityPreference(env, accountId, {
      credentialId, provider, modelId, visible,
    });
    return json({ ok: true, ...saved });
  } catch (err) {
    console.error('model_preference_save_failed', String(err));
    return json({ ok: false, error: 'model_preference_save_failed' }, 500);
  }
}

async function handleLlmInventory(env, userId, request) {
  // Platform/Worker secrets never widen an account's model list unless a caller explicitly
  // asks (the CMS assistant does); user-facing inventory is the account's own vault.
  const includePlatform = new URL(request.url).searchParams.get('include_platform') === '1';
  const vault = await loadVaultCredentialsForAccount(env, userId);
  const platform = includePlatform ? platformCredentials(env) : new Map();
  const credentialRecords = [...vault];
  const vaultProviders = new Set(vault.map((credential) => credential.provider));
  for (const [provider, row] of platform.entries()) {
    // Platform keys fill a provider gap; they never replace or shadow any account-owned key.
    if (vaultProviders.has(provider)) continue;
    credentialRecords.push({
      id: 'platform:' + provider,
      provider,
      serviceName: provider,
      name: 'Platform key',
      last4: last4(row.value),
      ...row,
    });
  }

  const hasVault = vault.length > 0;
  const hasPlatform = credentialRecords.some((credential) => credential.source === 'platform');
  const credentialPlane = hasVault ? (hasPlatform ? 'mixed' : 'studio_vault') : 'platform';
  const providers = await loadModelProviderDefinitions(env.DB);
  if (!providers.length) {
    return json({ ok: false, error: 'provider_model_discovery_registry_empty' }, 503);
  }
  const discovered = await collectCredentialScopedInventory({
    credentialPlane,
    credentialRecords,
    providers,
  });
  const inventory = await applyAccountModelVisibilityPreferences(
    env,
    userId,
    mergeBoundWorkersAIInventory(sanitizeInventoryForClient(discovered), env.AGENTSAM_WAI),
  );

  return json({
    ok: true,
    user_id: userId,
    account_id: userId,
    ...inventory,
  });
}

export default {
  ...nitroWorker,
  async email(message, env, context) {
    const hostedEnv = withAsrustVaultCustody(withCloudflarePluginOAuthStore(env), asrustVaultCodec);
    try { return await handleCloudflareInboundEmail(message, hostedEnv, context); }
    catch (error) {
      console.error("AgentSam inbound email processing failed", error?.code || error?.message || error);
      throw error;
    }
  },
  async queue(batch,env,context) {
    return consumeCloudflareEmailEvents(batch,withAsrustVaultCustody(withCloudflarePluginOAuthStore(env), asrustVaultCodec));
  },
  async scheduled(controller, env, context) {
    // Wake the existing D1-backed queue, not a provider-specific queue or binding.
    if (typeof nitroWorker.scheduled === 'function') await nitroWorker.scheduled(controller,env,context);
    const hostedEnv = withAsrustVaultCustody(withCloudflarePluginOAuthStore(env), asrustVaultCodec);
    await drainHostedAcpQueue(hostedEnv);
    try { await drainWebhookDeliveries(hostedEnv); }
    catch (error) { console.error('AgentSam webhook delivery drain failed', error?.code || error?.message || error); }
    try { await enqueueDueGmailSyncJobs(hostedEnv); }
    catch (error) { console.error('AgentSam Gmail sync scheduling failed', error?.code || error?.message || error); }
    try { await drainMemoryProjections(hostedEnv); }
    catch (error) { console.error('AgentSam memory projection drain failed', error?.code || error?.message || error); }
    try { await drainCommunicationsQueue(hostedEnv); }
    catch (error) { console.error('AgentSam communications drain failed', error?.code || error?.message || error); }
  },
  async fetch(request, env, context) {
    env = withAsrustVaultCustody(withCloudflarePluginOAuthStore(env), asrustVaultCodec);
    const url = new URL(request.url);

    // Cloudflare Access calls these server-to-server, before any session handling.
    const accessEvaluation = await handleAccessExternalEvaluation(request, env);
    if (accessEvaluation) return accessEvaluation;

    // Public composer-action icons are served from the private WEBSITE_ASSETS R2
    // bucket through an explicit allowlist; source masters remain private.
    const composerActionAsset = await handleComposerActionAssetRequest(request, env);
    if (composerActionAsset) return composerActionAsset;

    // The Media Library root and category paths (including trailing-slash
    // variants) are dashboard routes, not R2 object keys. Deeper paths such as
    // /media/images/photo.webp remain public registered assets.
    const isMediaDashboardRoute = (request.method === "GET" || request.method === "HEAD") &&
      isMediaDashboardPath(url.pathname);
    if (isMediaDashboardRoute) {
      const canonical = canonicalMediaDashboardPath(url.pathname) || canonicalStudioPath(url.pathname);
      if (canonical) {
        const target = new URL(url);
        target.pathname = canonical;
        return new Response(null, {
          status: 301,
          headers: { location: target.toString(), 'cache-control': 'private, max-age=300' },
        });
      }
    }

    // Media-library files are public storefront assets, but WEBSITE_ASSETS is a
    // shared bucket: only keys registered in media_assets are served. Dashboard
    // routes are deliberately excluded above so they cannot collide.
    if (!isMediaDashboardRoute && url.pathname.startsWith("/media/") && env.WEBSITE_ASSETS && env.DB) {
      const key = decodeURIComponent(url.pathname.slice("/media/".length));
      return handleMediaServe(request, env, key, async (k) =>
        !k.includes("..") && Boolean(await env.DB.prepare("SELECT 1 AS ok FROM media_assets WHERE r2_key = ? LIMIT 1").bind(k).first()));
    }

    // Hosted ACP always persists to the authenticated account's canonical D1
    // rows. Resolve either the browser session or the existing CLI bearer
    // authority before exposing run, event, queue, or timeout operations.
    if (url.pathname === "/api/agent-control" || url.pathname.startsWith("/api/agent-control/")) {
      let accountId = null;
      let actorId = null;
      let authenticatedSession = false;
      let credentialId = null;
      try {
        if (agentControlAuthMode(request) === "key") {
          // Key principal: a cookie riding along never upgrades this to a
          // human session, so keys cannot decide approvals (self-approval).
          const credential = await resolveStudioGoalsCliCredential(request, env);
          accountId = credential?.accountId ?? null;
          credentialId = credential?.id ?? null;
          actorId = accountId;
        } else {
          const ctx = await resolveStudioSession(request, env, { app: APP, routeRegistry: ROUTE_REGISTRY });
          const principal = ctx?.user || null;
          authenticatedSession = Boolean(principal?.id);
          actorId = principal?.id || null;
          if (principal) {
            // Honor the selected account (explicit header, else the
            // session's selection); membership is enforced by the resolver
            // and a non-member selection fails closed, never the default.
            const selected = request.headers.get(WORKFLOW_ACCOUNT_HEADER) || ctx?.session?.account_id || "";
            accountId = await resolveStudioAccountIdForUser(env.DB, principal.id, selected);
            if (!accountId) return json({ ok: false, error: "account_membership_unavailable" }, 403);
          }
        }
      } catch {
        return json({ ok: false, error: "unauthorized" }, 401);
      }
      return handleAgentControlRequest(request, env, accountId, actorId, { authenticatedSession, credentialId });
    }

    // Public merchant entry lives outside /admin. Guests see the existing
    // identity portal; only the signed-in CMS API may create a real store.
    const merchantStart = await serveStudioMerchantStart(request,env,MERCHANT_ROUTES);
    if (merchantStart) return merchantStart;
    // Signing in (or up) mints the owning principal before any /admin/ shell,
    // script, editor, theme install or mutation is reachable. No site_id needed.
    const adminDenied = await guardStudioAdminBoundary(request, {
      resolveUser: () => resolveSessionUserId(request, env), loginPath: LOGIN_PATH,
    });
    if (adminDenied) return adminDenied;
    // Preserve source distribution under /design-canvas/sources/ while removing
    // the second editor presented at its obsolete app root.
    if ((url.pathname === '/design-canvas/' || url.pathname === '/design-canvas') &&
        (request.method === 'GET' || request.method === 'HEAD')) {
      return new Response(null, {status:302, headers:{
        location:new URL('/canvas?library=sources',url).toString(), 'cache-control':'no-store',
      }});
    }
    if (url.pathname === "/samspeaks" && ["GET","HEAD"].includes(request.method)) {
      const target=new URL("/admin/samspeaks", request.url);target.search=url.search;
      return new Response(null,{status:302,headers:{location:target.toString(),"cache-control":"no-store"}});
    }
    const designCanvasAdmin = await serveDesignCanvasAdminRoute(request, env, guardStudioDocument);
    if (designCanvasAdmin) return designCanvasAdmin;
    // Only published forms are exposed publicly; account-owned management uses
    // the existing authenticated /api/forms path further below.
    if (url.pathname.startsWith("/forms/embed/") || url.pathname.startsWith("/api/forms/public/")) {
      const formPage = await handleAgentSamFormsPublic(request, env);
      if (formPage) return formPage;
    }
    const publicShareMatch = /^\/share\/([A-Za-z0-9_-]{40,60})$/.exec(url.pathname);
    if (publicShareMatch) return handlePublicConversationShare(request, env, publicShareMatch[1]);
    if (url.pathname === "/api/studio/conversation-shares" || url.pathname.startsWith("/api/studio/conversation-shares/")) {
      return handleStudioConversationShares(request, env, await resolveSessionUserId(request, env), url);
    }
    const navigationAsset = await serveStudioNavigationAsset(request, env);
    if (navigationAsset) return navigationAsset;
    // Legacy Ecommerce Console login belongs to customer installations, not
    // the hosted AgentSam identity boundary. Never serve its Fuel & Free Time
    // form or submit credentials to the unrelated /api/admin/login endpoint.
    if ((request.method === "GET" || request.method === "HEAD") &&
        (/^\/admin\/login(?:\.html)?\/?$/.test(url.pathname) ||
         /^\/ecommerce-cms-agentsam\/admin\/login(?:\.html)?\/?$/.test(url.pathname))) {
      const canonicalLogin = new URL(url);
      canonicalLogin.pathname = LOGIN_PATH;
      return new Response(null, { status: 302, headers: {
        location: canonicalLogin.toString(), "cache-control": "no-store",
      } });
    }
    // This shared legacy icon URL is embedded in the reusable identity portal;
    // the hosted app's verified brand icon is served from its own asset root.
    if ((request.method === "GET" || request.method === "HEAD") && url.pathname === "/shared/app-icon.png") {
      return new Response(null, { status: 302, headers: {
        location: new URL("/__agentsam/pwa/icon-512.png", url).toString(),
        "cache-control": "no-store",
      } });
    }
    const includedWasm = await serveIncludedWasmAsset(request, env);
    if (includedWasm) return includedWasm;
    const chessAsset = await serveCadChessAsset(request);
    if (chessAsset) return chessAsset;
    // Public, credential-free derivative of Completeful catalog images. The product UI requests
    // /catalog-image?src=...; the proxy only accepts the allowlisted provider storage host and path.
    if (request.method === "GET" && url.pathname === "/catalog-image") return serveCatalogImage(request, env, context);
    const isQueueObservability = url.pathname === "/api/queues/observability";
    const isVault = url.pathname.startsWith("/api/vault/");
    const isLlmInventory = url.pathname === "/api/llm/inventory";
    const isCfConnection = isCloudflareConnectionPath(url.pathname);
    const isConnectionsRegistry = url.pathname === "/api/connections";
    const isSideStageCatalog = url.pathname === "/api/connections/side-stages";
    const sideStagePreferenceMatch = /^\/api\/connections\/side-stages\/(plg_[a-f0-9]{8,})$/i.exec(url.pathname);
    const isStudioPreferences=url.pathname==="/api/settings/preferences";
    const isStudioNewTabPreferences=url.pathname==="/api/settings/new-tab";
    const isStudioStorage=url.pathname==="/api/settings/storage";
    const isMovieModeStorage=url.pathname==="/api/admin/moviemode/storage"||url.pathname.startsWith("/api/admin/moviemode/storage/");
    const isStudioAccountAvatar=url.pathname==="/api/settings/account-avatar"
      || /^\/api\/settings\/account-avatar\/assets\/[a-f0-9-]{36}\.(?:png|jpg|webp|avif)$/i.test(url.pathname);
    const isStudioCompanions=url.pathname==="/api/settings/companions";
    const isStudioNotifications=url.pathname==="/api/settings/notifications";
    const isStudioAgentSettings=url.pathname==="/api/settings/agents"
      || url.pathname.startsWith("/api/settings/agents/");
    const isStudioSkills = url.pathname === "/api/settings/skills"
      || url.pathname.startsWith("/api/settings/skills/");
    const isLegacyMcpRegistry = url.pathname === "/api/settings/mcps"
      || url.pathname.startsWith("/api/settings/mcps/");
    const isMcpWorkspacePolicy = url.pathname === "/api/plugins/mcp/workspace-policy";
    const isStudioRules = url.pathname === "/api/settings/rules"
      || url.pathname.startsWith("/api/settings/rules/");
    const isStudioMemory = url.pathname === "/api/settings/memory"
      || url.pathname.startsWith("/api/settings/memory/");
    const isStudioHooks = url.pathname === "/api/settings/hooks"
      || url.pathname.startsWith("/api/settings/hooks/");
    const workspaceMatch = /^\/api\/plugins\/(plg_[a-z0-9]+)\/workspace$/i.exec(url.pathname);
    const brandRegistryMatch = /^\/api\/brands\/([^/]+)$/i.exec(url.pathname);
    const isBrandRegistry = url.pathname === "/api/brands" || Boolean(brandRegistryMatch);
    const isAppsLauncher = url.pathname === "/api/apps/launcher";
    const isAppsInstall = url.pathname === "/api/apps/install";
    const isAppsOpen = url.pathname === "/api/apps/open";
    const isBrowserHistory = url.pathname === "/api/browser/history";
    const isBrowserPage = url.pathname === "/api/browser/page";
    const isBrowserSettings = url.pathname === "/api/settings/browser";
    const isPluginCatalog = url.pathname === "/api/plugins/catalog";
    const isPluginInstall = url.pathname === "/api/plugins/install";
    const marketplaceInstallOrigin = request.headers.get("origin");
    const marketplaceJson = (payload, status = 200, extra = {}) =>
      json(payload, status, { ...marketplaceInstallCorsHeaders(marketplaceInstallOrigin), ...extra });
    if ((isAppsInstall || isPluginInstall) && request.method === "OPTIONS") {
      if (marketplaceInstallOrigin !== APP_STORE_INSTALL_ORIGIN)
        return json({ ok: false, error: "origin_not_allowed" }, 403);
      return new Response(null, { status: 204, headers: marketplaceInstallCorsHeaders(marketplaceInstallOrigin) });
    }
    const isPluginOAuthCallback = url.pathname === "/api/plugins/oauth/callback";
    const isCustomMcpRegister = url.pathname === "/api/plugins/mcp";
    const pluginHealthMatch = /^\/api\/plugins\/(plg_[a-z0-9]+)\/health$/i.exec(url.pathname);
    const pluginOAuthMatch = /^\/api\/plugins\/(plg_[a-z0-9]+)\/oauth\/(start|disconnect)$/i.exec(url.pathname);
    const pluginSettingsMatch = /^\/api\/plugins\/([^/]+)$/.exec(url.pathname);
    const pluginIconMatch = /^\/api\/plugins\/(plg_[a-z0-9]+)\/icon$/i.exec(url.pathname);
    const pluginPackageMatch = /^\/api\/plugins\/(plg_[a-z0-9]+)\/(package|version|tools)$/i.exec(url.pathname);
    const isDatabaseApi = isDatabaseRequest(url.pathname);
    const isWorkApi = isWorkRequest(url.pathname);
    const isPluginToolExecute = url.pathname === "/api/plugins/tools/execute";
    const isAnalyticsSmoke = url.pathname === "/api/analytics/smoke";
    const isAnalyticsApi = url.pathname.startsWith("/api/analytics/");
    const isTerminalConnect = url.pathname === "/api/agent/terminal/connect";
    const isIdeRuntimeConnections = url.pathname === "/api/work/ide/runtime/connections";
    const isIdeRuntimeOperation = url.pathname === "/api/work/ide/runtime/operation";

    // Flat Local Studio URLs remain compatible document-entry redirects only.
    // Keep query strings and project IDs; do not redirect API or Ecommerce paths.
    if (request.method === "GET" || request.method === "HEAD") {
      const canonical = canonicalStudioPath(url.pathname);
      if (canonical) {
        const target = new URL(url);
        target.pathname = canonical;
        return new Response(null, {
          status: 301,
          headers: { location: target.toString(), 'cache-control': 'private, max-age=300' },
        });
      }
      // Legacy Content /admin/content(?kind=) → first-party Media Library.
      // Prevents packaged-console remounts that bounced valid sessions to login.
      const mediaPath = resolveLegacyContentMediaPath(url.pathname, url.searchParams);
      if (mediaPath) {
        const target = new URL(mediaPath, request.url);
        return new Response(null, {
          status: 302,
          headers: { location: target.toString(), 'cache-control': 'private, no-store' },
        });
      }
      if (url.pathname === '/docs' || url.pathname === '/docs/') {
        const target = new URL('/admin/settings/docs', request.url);
        target.search = url.search;
        return Response.redirect(target, 302);
      }
      if (url.pathname === '/admin/products/help/artwork' || url.pathname === '/admin/products/help/artwork/') {
        const target = new URL('/admin/settings/docs', request.url);
        target.searchParams.set('topic', 'artwork');
        return Response.redirect(target, 302);
      }
    }

    // Legacy Ecommerce email entry is only a compatibility link. The reusable
    // AgentSam Work Mail surface owns the inbox on this host.
    if (request.method === "GET" &&
        (url.pathname === "/admin/email" || url.pathname === "/admin/email.html")) {
      const target = new URL("/mail", request.url);
      target.search = url.search;
      return Response.redirect(target, 302);
    }

    // Retire the duplicate donor Atlas page. Existing deep links lead into
    // the canonical in-app Theme Studio; shared section runtime is retained.
    if (url.pathname === "/admin/revise-atlas" || url.pathname === "/admin/revise-atlas.html") {
      const target=new URL('/admin/store',request.url);
      return Response.redirect(target,302);
    }

    // Local Studio owns /admin/products and dispatches its catalog capability.
    // Keep Product Studio on /admin/products/create; never redirect the parent
    // into creation. Normalize obsolete or invalid view URLs.
    if ((request.method === "GET" || request.method === "HEAD") &&
        (url.pathname === "/admin/products.html" ||
         (url.pathname === "/admin/products" && !shouldServeProductCatalogView(url)))) {
      const target = new URL("/admin/products", request.url);
      if (!shouldServeProductCatalogView(target)) target.searchParams.delete("view");
      return Response.redirect(target, 302);
    }

    // Retired Sites URLs (old bookmarks and Theme Store handoffs) enter the
    // canonical Store route with auth and query state intact.
    if ((request.method === "GET" || request.method === "HEAD") &&
        isRetiredSitesPath(url.pathname)) {
      const denied = await guardStudioDocument(request, env);
      if (denied) return denied;
      const target = new URL("/admin/store", request.url);
      target.search = url.search;
      return new Response(null, {
        status: 302,
        headers: { location: target.toString(), "cache-control": "private, no-store" },
      });
    }

    // The canonical Studio Home entry reuses the real packaged Ecommerce
    // dashboard surface, but requires a Local Studio session and receives the
    // same host-owned shell projection as every other installed console page.
    if ((request.method === "GET" || request.method === "HEAD") && url.pathname === "/admin/home") {
      const denied = await guardStudioDocument(request, env);
      if (denied) return denied;
      const home = await servePackagedConsole(request, env.ASSETS, { allowStudioHome: true });
      return home || json({ ok: false, error: "studio_home_unavailable" }, 503);
    }

    // Old bookmarks enter the Store. Editors themselves remain on site-scoped routes.
    if (["GET", "HEAD"].includes(request.method) && ["/admin/theme-editor", "/admin/theme-editor.html", "/admin/theme-editor/"].includes(url.pathname)) {
      const target = new URL("/admin/store", url.origin);
      const requestedSite = url.searchParams.get("site_id");
      if (requestedSite && /^[A-Za-z0-9_-]{1,160}$/.test(requestedSite)) target.searchParams.set("site_id", requestedSite);
      return Response.redirect(target.toString(), 308);
    }

    // Existing Ecommerce console UI is served by the Local Studio Worker.
    // The packaged UI and its APIs remain on this origin and use Local Studio D1.
    const embeddedEcommerceHome = url.pathname === "/admin/home"
      && url.searchParams.get("__agentsamEmbedded") === "1";
    if ((request.method === "GET" || request.method === "HEAD") &&
        (url.pathname.startsWith("/admin/") && (isLocalStudioEcommerceDocumentPath(url.pathname) || !isStudioAdminPath(url.pathname) || embeddedEcommerceHome))) {
      if (url.pathname === "/admin/host-config.js") return env.ASSETS.fetch(request);
      let storeBootstrap=null;
      if(url.pathname==='/admin/store' && request.method==='GET'){
        const principal=await resolveSessionUser(request,env);
        if(principal){
          const overview=await handleStudioSitesOverview(request,env,principal.id);
          if(overview.ok)storeBootstrap=await overview.json();
        }
      }
      const mounted = await servePackagedConsole(request, env.ASSETS,{storeBootstrap});
      if (mounted) return mounted;
    }

    // Resend callbacks are public provider deliveries. Verify Svix signatures
    // before resolving account-owned inboxes or queueing canonical message work.
    if (url.pathname === "/api/webhooks/resend/inbound") {
      return handleResendInboundWebhook(request, env, context);
    }
    if (url.pathname === "/api/webhooks/resend/outbound") {
      return handleResendOutboundWebhook(request, env, context);
    }

    // GitHub App callbacks are public provider deliveries. Verify the raw-body
    // signature and resolve the App installation to its account-owned plugin
    // connection before recording or processing the delivery.
    if (url.pathname.startsWith("/api/webhooks/inbound/")) return handleInboundWebhook(request,env);
    if (url.pathname === "/api/webhooks/openai") {
      if (!env.DB) return json({ ok: false, error: "webhook_database_unavailable" }, 503);
      return handleOpenAIWebhook(request, env);
    }
    if (url.pathname === "/api/webhooks/github") {
      if (!env.DB) return json({ ok: false, error: "webhook_database_unavailable" }, 503);
      return handleGitHubAppWebhook(request, env);
    }

    // Completeful callbacks are public by design; the handler verifies the
    // provider signature before recording events in this Local Studio D1.
    if (url.pathname === "/api/webhooks/completeful") {
      if (!env.DB) return json({ ok: false, error: "commerce_database_unavailable" }, 503);
      return handleCompletefulWebhook(request, env);
    }

    // Account-scoped theme registry. Shared presets are read-only; every
    // customization is cloned into a private cms_themes row for this account.
    if (isQueueObservability) {
      try {
        const accountId = await resolveSessionUserId(request, env);
        return await handleStudioQueueObservability(request, env, accountId);
      } catch (error) {
        console.warn('studio_queue_observability_unavailable', String(error?.message || error).slice(0, 140));
        return json({ ok: false, error: 'queue_observability_unavailable' }, 503, { 'cache-control': 'private, no-store' });
      }
    }

    // Execution readiness: queue wait vs dispatch/startup vs execution timing
    // for this account's ACP runs and terminal jobs. Same bridge-or-session
    // gate as health diagnostics; rows stay account-scoped inside the handler.
    // This block must stay above the Nitro delegation below, which answers
    // every other non-vault path first.
    if (url.pathname === "/api/health/readiness") {
      const gate = await requireStudioBridgeKey(request, env, { requiredScope: "health.diagnostics.read" });
      let accountId = gate.ok && gate.accountId ? gate.accountId : null;
      if (!accountId) {
        try {
          accountId = await resolveStudioAccountIdForUser(env.DB, await resolveSessionUserId(request, env));
        } catch {
          accountId = null;
        }
      }
      return handleExecutionReadiness(request, env, accountId);
    }

    if (url.pathname === '/api/notifications' || url.pathname.startsWith('/api/notifications/')) {
      const principal = await resolveSessionUser(request, env);
      return handleStudioNotifications(request, env, principal?.id || null);
    }

    // Authenticated identity for Studio routes. Resolved lazily (single D1
    // session lookup, skipped entirely when no Cookie header is present) so
    // static-asset traffic through the Worker pays nothing.
    let studioSession;
    let sessionAccountId;
    async function sessionContext() {
      studioSession ??= resolveStudioSession(request, env, { app: APP, routeRegistry: ROUTE_REGISTRY });
      return studioSession;
    }
    async function sessionUser() {
      return (await sessionContext())?.user?.id ?? null;
    }
    async function sessionAccount() {
      if (sessionAccountId === undefined) {
        const ctx = await sessionContext();
        sessionAccountId = await resolveStudioAccountIdForUser(env.DB, ctx?.user?.id, ctx?.session?.account_id);
      }
      return sessionAccountId;
    }

    // Authenticated diagnostics (bridge or session). Must stay above the
    // Nitro delegation below, which answers every other non-vault path
    // first — below it this route returned Nitro's HTML 404 (proven live
    // Dec 24, 2026). Same treatment /api/health/readiness already has.
    if (url.pathname === "/api/lifecycle/hooks") {
      const accountId = await sessionAccount();
      const userId = await sessionUser();
      return handleStudioLifecycleHooks(request, env, {accountId,userId});
    }

    if (url.pathname.startsWith("/api/merkle/")) {
      const accountId = await sessionAccount() || await resolveStudioGoalsCliAccount(request, env).catch(() => null);
      return handleMerkle(request, env, accountId);
    }

    if (url.pathname === "/api/health/diagnostics") {
      return handleHealthDiagnostics(request, env, {
        requireStudioBridgeKey,
        sessionUser,
        allowBindingProbes:async()=>{
          const owner=await resolveDeploymentOwnerAccount(env);
          return Boolean(owner && owner===await sessionAccount());
        },
        probeHyperdrive,
        appId: APP.id,
        importVaultMasterKey,
        resolveCloudflareOAuthClient,
        json,
      });
    }

    if (url.pathname === '/api/studio/navigation') {
      // Navigation preferences are account-owned. Resolve the canonical
      // accounts.id through the validated session membership, not auth_users.id.
      const accountId = await sessionAccount();
      return handleStudioNavigation(request, env, accountId);
    }

    if (url.pathname === '/api/studio/themes' || url.pathname.startsWith('/api/studio/themes/')) {
      return handleStudioThemes(request, env, await sessionAccount());
    }

    // Read-only packaged theme catalog for the authenticated Sites dashboard.
    // No writes, entitlements, or theme activation may flow through this reader.
    // Real website products come from the separately hosted Theme Store,
    // never from cms_themes (dashboard appearance presets).
    if (url.pathname === '/api/admin/website-themes') {
      const principal = await resolveSessionUser(request, env);
      return handleStudioWebsiteThemeCatalog(request, principal?.id || null, env);
    }
    const websiteThemeInstall = url.pathname.match(/^\/api\/admin\/website-themes\/([a-z][a-z0-9-]{0,63})\/install$/);
    if (websiteThemeInstall) {
      const principal = await resolveSessionUser(request, env);
      return handleStudioWebsiteThemeInstall(request, env, principal?.id || null, websiteThemeInstall[1]);
    }
    if (url.pathname === '/api/admin/theme-products/drafts') {
      const principal=await resolveSessionUser(request,env);
      return handleStudioThemeDrafts(request,env,principal?.id||null);
    }
    if (url.pathname === '/api/admin/theme-products') {
      if (request.method !== 'GET') return json({ok:false,error:'method_not_allowed'},405);
      const principal = await resolveSessionUser(request, env);
      if (!principal) return json({ok:false,error:'unauthorized'},401);
      return handleStudioWebsiteThemeCatalog(request, principal?.id || null, env);
    }

    if (url.pathname === '/api/admin/platform/products' || url.pathname.startsWith('/api/admin/platform/products/')) {
      return handleStudioPlatformProducts(request, env, await resolveSessionUserId(request, env));
    }

    // Resolve Local Studio identity for the packaged commerce API. Never proxy
    // to the separately installed ecommerce Worker or trust client identities.
    if (url.pathname.startsWith("/api/admin/") && isLocalStudioCommerceApi(url.pathname)) {
      if (!env.DB) return json({ ok: false, error: "commerce_database_unavailable" }, 503);
      const principal = await resolveSessionUser(request, env);
      if (!principal) return json({ ok: false, error: "unauthorized" }, 401);
      const studioUser = { ...principal, id: principal.id, account_id: principal.id, role: "owner", authority: "local-studio" };
      if (url.pathname === "/api/admin/cms/sites") {
        const hostUrl = new URL(request.url);
        hostUrl.pathname = "/api/cms/sites";
        return handleCmsWorkerRequest(new Request(hostUrl, request), env, principal.id);
      }
      // The media library derives its delivery URLs from this; the standalone worker
      // configures it at startup, the hosted worker must do it per isolate too.
      await ensureAssetStorage(env, request).catch(() => null);
      let cmsSite = null;
      const themeAuthoringRoute = /^\/api\/admin\/cms\/(?:theme-projects(?:\/|$)|themes\/[a-z0-9-]+\/install$)/.test(url.pathname);
      const explicitThemeSite = themeAuthoringRoute ? await readCmsSiteSelector(request) : null;
      if (isSiteScopedCmsAdminApi(url.pathname, request) && (!themeAuthoringRoute || explicitThemeSite)) {
        const selector = explicitThemeSite || await readCmsSiteSelector(request);
        const access = await resolveCmsSiteAccess(env.DB, principal.id, selector,
          /\/(?:publish|rollback)$/.test(url.pathname) ? "publish" : ["GET", "HEAD"].includes(request.method) ? "read" : "write",
          { remoteWorkerNames: configuredCmsWorkers(env) });
        if (!access.ok) return json({ ok: false, error: access.error }, access.status || 404);
        cmsSite = access.site;
        if (cmsSite.source === "worker" && url.pathname.startsWith("/api/admin/cms/")) {
          const remoteUrl = new URL(request.url);
          remoteUrl.pathname = "/api/cms/remote/" + url.pathname.slice("/api/admin/cms/".length);
          return handleCmsWorkerRequest(new Request(remoteUrl, request), env, principal.id);
        }
        if (cmsSite.source === "worker" && !isCmsThemeEditorRoute(url.pathname))
          return json({ ok: false, error: "remote_site_operation_not_supported_by_this_editor" }, 409);
        studioUser.account_id = cmsSite.account_id;
        studioUser.role = cmsSite.role || "owner";
        studioUser.site_id = cmsSite.id;
        studioUser.site = cmsSite;
      }
      // The Theme Editor assistant is an account-level chat endpoint, but its
      // selected CMS section belongs to one explicitly selected site. Carry the
      // site through the same server-side authorization used by theme-editor
      // APIs before CMS helpers resolve the selected section.
      if (url.pathname === "/api/admin/agentsam/chat" && request.method === "POST") {
        let selector = null;
        try { selector = await readCmsAssistantSiteSelector(request); }
        catch { return json({ ok: false, error: "cms_site_required" }, 400); }
        if (selector) {
          const access = await resolveCmsSiteAccess(env.DB, principal.id, selector, "read",
            { remoteWorkerNames: configuredCmsWorkers(env) });
          if (!access.ok) return json({ ok: false, error: access.error }, access.status || 404);
          cmsSite = access.site;
          if (cmsSite.source === "worker") {
            return json({ ok: false, error: "remote_site_operation_not_supported_by_this_editor" }, 409);
          }
          studioUser.account_id = cmsSite.account_id;
          studioUser.role = cmsSite.role || "owner";
          studioUser.site_id = cmsSite.id;
          studioUser.site = cmsSite;
        }
      }
      if (url.pathname === "/api/admin/me") {
        try {
          const accountId = await resolveStudioAccountIdForUser(env.DB, principal.id);
          const preference = await handleStudioAccountAvatar(new Request(request.url), env, accountId);
          if (preference.ok) {
            const art = await preference.json();
            studioUser.avatar_url = art.follows_active
              ? art.companion_url || art.avatar_url || null
              : art.avatar_url || principal.avatar_url || null;
          }
        } catch { /* Identity remains usable when optional profile preferences are unavailable. */ }
      }
      if (["/api/admin/store/online", "/api/admin/overview"].includes(url.pathname) && request.method === "GET")
        return handleStudioSitesOverview(request, env, principal.id);
      const commerceEnv = url.pathname.startsWith("/api/admin/completeful/")
        ? await completefulAccountEnvironment(env, principal.id)
        : env;
      const scopedCommerceEnv = /^\/api\/admin\/products\/\d+\/images(?:\/|$)/.test(url.pathname)
        ? {
            ...commerceEnv,
            PRODUCT_MEDIA_SCHEMA: "platform",
            PRODUCT_MEDIA_OWNER_ID: principal.id,
            resolvePlatformMediaReference: (asset) => resolveCloudflareProductMediaReference(env, principal.id, asset),
          }
        : commerceEnv;
      let imageProviderCredentials;
      const resolveImageProviderCredential = async (providerId) => {
        imageProviderCredentials ||= loadVaultCredentialsForAccount(env, principal.id);
        const credentials = await imageProviderCredentials;
        return credentials.find((credential) => credential.provider === String(providerId || "").trim().toLowerCase())?.value || null;
      };
      const providerMediaResponse = await handleStudioContentMediaApi(
        request, env, studioUser, url, context,
        { resolveCredential: resolveImageProviderCredential },
      );
      if (providerMediaResponse) return providerMediaResponse;
      if (url.pathname === "/api/admin/agentsam/chat" && request.method === "POST") {
        if (request.headers.get("origin") && request.headers.get("origin") !== url.origin) {
          return json({ ok: false, error: "origin_not_allowed" }, 403);
        }
        const CMS_ASSISTANT_INFERENCE = input => runStudioCmsAssistant(input, {
          signal: request.signal,
          async getInventory() {
            // Include the platform's configured providers as well as this
            // account's vault. Vault credentials take precedence; the inventory
            // also adds the host Workers AI candidates for the same fallback.
            const inventoryUrl = new URL(request.url);
            inventoryUrl.searchParams.set("include_platform", "1");
            const inventoryRequest = new Request(inventoryUrl.toString());
            const response = await handleLlmInventory(env, principal.id, inventoryRequest);
            const inventory = await response.json();
            if (!response.ok || inventory?.ok === false) throw new Error("model_inventory_unavailable");
            return inventory.availableModels || [];
          },
          sendChat(body) {
            const chat = new Request(new URL("/api/chat", url), {
              method: "POST",
              headers: { "content-type": "application/json", "x-user-id": principal.id },
              body: JSON.stringify(body),
              signal: request.signal,
            });
            return withStudioWorkerBindings(env, () => nitroWorker.fetch(chat, env, context));
          },
        });
        try {
          return await withLocalStudioCmsContext(studioUser.account_id, cmsSite, () => handleEcommerceAdminApi(request, { ...commerceEnv, CMS_ASSISTANT_INFERENCE }, url, context, studioUser), principal.id);
        } catch (error) {
          console.error("studio_cms_assistant_error", error?.stack || error?.message || String(error));
          return json({ ok: false, error: "AgentSam could not load the editor conversation. Try again." }, 503);
        }
      }
      return withLocalStudioCmsContext(studioUser.account_id, cmsSite, () => handleEcommerceAdminApi(request, scopedCommerceEnv, url, context, studioUser), principal.id);
    }

    // Public marketing/docs and merchant CMS routes: D1-resolved site ownership,
    // published page URLs, and same-site aliases are served before app fallback.
    const publicPath = publicSitePathForRequest(request);
    const knownPublicPath = isPublicSitePath(publicPath);
    const hostedPublicSitePath = request.method === "GET" &&
      url.hostname === "agentsam.inneranimalmedia.com" &&
      /^\/public-sites\/[a-zA-Z0-9_-]{1,128}(?:\/.*)?$/.test(publicPath);

    const customSiteHtmlRoute = request.method === "GET" &&
      url.hostname !== "agentsam.inneranimalmedia.com" &&
      /(?:^|,)text\/html/i.test(request.headers.get("accept") || "") &&
      !/^\/(?:admin|api|auth|media|settings|_next|assets|favicon)(?:\/|$)/.test(publicPath) &&
      !/\.[a-z0-9]{1,8}$/i.test(publicPath);
    if (request.method === "GET" && (knownPublicPath || customSiteHtmlRoute || hostedPublicSitePath)) {
      const page = await servePublicSitePage(request, env, publicPath);
      if (page) return page;
      if (knownPublicPath || hostedPublicSitePath) {
        // Do not fall back to another tenant's static assets.
        return new Response("Published site page not found", {
          status: 404,
          headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
        });
      }
    }

    if (request.method === "GET" && url.pathname === PWA_MANIFEST_PATH) return serveWebManifest(request, env);
    if (request.method === "GET" && url.pathname === MAC_DOWNLOAD_PATH) return redirectToMacDownload();

    if (request.method === "GET" && Object.hasOwn(INSTALL_APP_TARGETS, url.pathname)) {
      return serveInstallScript(url.pathname);
    }

    // Stock public OAuth / issuer config (no secrets) — CLI resolves desktop client from here.
    if (url.pathname === "/api/public-config") {
      return handlePublicConfigRequest(request, env, { nativeOAuthProviders: listNativeOAuthAvailability(env) });
    }

    // IAM can request an owner-side refresh without receiving Studio secrets.
    if (url.pathname === "/api/internal/oauth/github/refresh") {
      const gate=await requireStudioBridgeKey(request,env,{allowServiceCredential:false});
      if(!gate.ok)return json({ok:false,error:"unauthorized"},gate.status||401);
      return refreshStudioGithubGrant(request,env);
    }

    // Gmail resource OAuth callback is public only long enough to redeem the one-time PKCE state.
    if (isGmailOAuthCallbackRequest(request)) {
      return completeGmailOAuth(request, env);
    }

    // Drive / Calendar / GitHub connector callbacks share the same one-time-state redemption.
    if (isConnectorOAuthCallbackRequest(request)) {
      return completeConnectorOAuth(request, env);
    }

    // CLI desktop PKCE token exchange broker (secrets stay on Worker).
    if (url.pathname === "/api/oauth/google/desktop-exchange") {
      return handleGoogleDesktopExchangeRequest(request, env);
    }

    // CLI Google Cloud via Studio Web client (reliable when Desktop PKCE is rejected).
    // Callback shares /api/oauth/google/callback with identity when state is cli_*.
    if (isGoogleCliCloudPath(url.pathname) || isGoogleCliCloudCallbackRequest(request)) {
      return handleGoogleCliCloudRequest(request, env);
    }

    // Legacy canonical homepage path (assets missing for public-site router)
    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      return serveCanonicalHomepage(request, env);
    }

    // The checked-in Worker owns vault + health + llm inventory. Everything else belongs
    // to the generated Nitro application handler.
    if (isCfConnection) {
      return handleCloudflareConnectionRequest(request, env, {
        permissionRegistry: createPluginOAuthPermissionRegistry(env),
        resolveAccountIdForUser: resolveStudioAccountIdForUser,
        app: APP,
        routeRegistry: ROUTE_REGISTRY,
        loginPath: LOGIN_PATH,
      });
    }

    // Identity package owns auth pages, auth API, OAuth, and company branding.
    if (isIdentityPath(url.pathname)) {
      return handleIdentityWorkerRequest(request, env, {
        app: APP,
        routeRegistry: ROUTE_REGISTRY,
        // Local Studio's DB is the account-owned auth_users/accounts schema, so the
        // deployment selects the compatibility adapter explicitly (no SDK default).
        identityProfile: "iam-compat",
        resolveCredential: createIdentityCredentialResolver(env),
      });
    }

    // CMS is account- and site-scoped. These routes run before the generic
    // Studio API gate, so they MUST resolve an IAM session themselves.
    if (url.pathname.startsWith("/api/cms/")) {
      if (request.method === "OPTIONS") return new Response(null, { status: 204 });
      const cmsActorId = await resolveSessionUserId(request, env);
      if (!cmsActorId) return json({ ok: false, error: "unauthorized" }, 401);
      return handleCmsWorkerRequest(request, env, cmsActorId);
    }

    // Retired Structure is not a renderable admin surface. Preserve old bookmarks.
    if (request.method === "GET" || request.method === "HEAD") {
      const retiredStructure = resolveRetiredStructurePath(url.pathname, url.searchParams);
      if (retiredStructure) {
        const denied = await guardStudioDocument(request, env);
        if (denied) return denied;
        return Response.redirect(new URL(retiredStructure, url.origin), 302);
      }
    }

    // Canonical React app mounts are served as data-free, pre-rendered
    // document shells, never the Ecommerce's legacy /admin/agentsam.html.
    // The packaged Workbench, CAD and MovieMode route chunks hydrate in-place.
    // This also avoids the Cloudflare-only Nitro SSR 500 for these app routes.
    if ((request.method === "GET" || request.method === "HEAD") &&
        (STUDIO_ADMIN_PRERENDERED_ROUTES.includes(url.pathname) ||
         url.pathname === "/mail" ||
         url.pathname === "/artifacts" ||
         url.pathname === "/artifacts/tickets" ||
         url.pathname === "/tickets" ||
         url.pathname === "/themes")) {
      const denied = await guardStudioDocument(request, env);
      if (denied) return denied;
      const assetUrl=new URL(request.url);
      // Both /admin/* mounts and Work package top-level routes hydrate the
      // same canonical React app; no legacy HTML donor is introduced.
      const shellRoute=url.pathname.startsWith("/admin/")
        ? url.pathname.slice("/admin".length) : url.pathname;
      assetUrl.pathname="/studio-app-shell"+shellRoute+"/";
      assetUrl.search="";
      const shell=await env.ASSETS.fetch(new Request(assetUrl,{method:"GET"}));
      if(!shell.ok)return json({ok:false,error:"studio_app_shell_unavailable"},503);
      const headers=new Headers(shell.headers);
      headers.set("content-type","text/html; charset=utf-8");
      headers.set("cache-control","private, no-store");
      headers.delete("content-length");
      return new Response(request.method==="HEAD"?null:shell.body,{status:200,headers});
    }

    // Settings are served as build-generated, canonical React route shells.
    // The browser hydrates the installed Settings package normally. This
    // isolates Cloudflare's Settings-only Nitro SSR failure without creating
    // a separate editor, storing fake preferences or exposing account data.
    if ((request.method === "GET" || request.method === "HEAD") &&
        (url.pathname === "/admin/settings" || url.pathname.startsWith("/admin/settings/"))) {
      // Plugin pages have path URLs that resolve to the one Customize page state.
      const pluginPath=/^\/admin\/settings\/customize\/(plugins|plugins-settings)(?:\/(plg_[a-z0-9]+))?\/?$/i.exec(url.pathname);
      if (pluginPath) {
        const target=new URL("/admin/settings/customize",request.url);
        target.searchParams.set("view","plugins");
        for (const [key,value] of url.searchParams) if (key!=="view"&&key!=="plugin"&&key!=="page") target.searchParams.set(key,value);
        if (pluginPath[2]) {
          target.searchParams.set("plugin",pluginPath[2]);
          if (pluginPath[1].toLowerCase()==="plugins-settings") target.searchParams.set("page","settings");
        }
        return Response.redirect(target,302);
      }
      const unit=url.pathname.split("/").filter(Boolean)[2] || "general";
      const allowed=new Set(["general","agents","customize","design","git-prs",
        "codebase","network","runtime","themes","storage","keys","usage",
        "notifications","docs","integrations","skills"]);
      if(url.pathname === "/admin/settings" || !allowed.has(unit))
        return Response.redirect(new URL("/admin/settings/general",request.url),302);
      const denied = await guardStudioDocument(request, env);
      if (denied) return denied;
      const assetUrl=new URL(request.url);
      assetUrl.pathname="/studio-settings-shell/"+unit+"/";
      assetUrl.search="";
      const shell=await env.ASSETS.fetch(new Request(assetUrl,{method:"GET"}));
      if(!shell.ok)return json({ok:false,error:"settings_shell_unavailable"},503);
      const headers=new Headers(shell.headers);
      headers.set("content-type","text/html; charset=utf-8");
      headers.set("cache-control","private, no-store");
      headers.delete("content-length");
      return new Response(request.method === "HEAD" ? null : shell.body,{
        status:200,headers,
      });
    }

    // Gate authenticated Studio app routes from the app manifest mounts.
    if (request.method === "GET" && isProtectedAppPath(url.pathname)) {
      const denied = await guardStudioDocument(request, env);
      if (denied) return denied;
    }

    if (url.pathname === "/api/operations/webhooks" || url.pathname.startsWith("/api/operations/webhooks/")) {
      const accountId = await sessionAccount();
      const actorId = await sessionUser();
      if (!accountId || !actorId) return json({ ok: false, error: "authenticated_account_required" }, 401);
      return handleWebhookOperations(request, env, accountId, actorId, context);
    }

    if (url.pathname === "/api/mail" || url.pathname.startsWith("/api/mail/")) {
      const accountId = await sessionAccount();
      const actorId = await sessionUser();
      if (!accountId || !actorId) return json({ ok: false, error: "authenticated_account_required" }, 401);
      return handleMailApi(request, env, accountId, actorId, context);
    }

    const notifyHandlers = {
      ...createNotifyHost(env, { origin: url.origin, cookie: request.headers.get("cookie") || "" }).handlers,
      ...createWorkflowToolHandlers(env),
    };
    const mcpRoutes = resolveMcpRoutes();
    const mcpContext = {
      routes: mcpRoutes,
      loginPath: LOGIN_PATH,
      sessionUser,
      sessionAccount,
      handlers: notifyHandlers,
      createHandlers: async ({ accountId, sourceClient } = {}) => ({ ...notifyHandlers, ...createTerminalRuntimeHandlers(env, { accountId, sourceClient }) }),
    };
    const rcProductContext = {
      loginPath: LOGIN_PATH,
      readSession: (req) => createIdentityService({ adapter: createCloudflareD1Adapter(env.DB), app: APP, routeRegistry: ROUTE_REGISTRY }).sessionFromRequest(req),
    };
    const mcpFetch = createAgentSamRcMcpFetch({
      origin: url.origin, env, routes: mcpRoutes, context: mcpContext, productContext: rcProductContext,
    });
    mcpContext.mcpFetch = mcpFetch;
    // Public RC issuer routes and in-process MCP requests share the product handler.
    // Only local MCP paths the RC product does not own fall through to the legacy adapter.
    const rcProductResponse = await handleAgentSamRcProduct(request, env, rcProductContext);
    if (rcProductResponse) return rcProductResponse;
    const mcpServerResponse = await handleAgentSamRcMcpServer(request, env, mcpContext);
    if (mcpServerResponse) return mcpServerResponse;

    if (isBrandRegistry) {
      const accountId = await sessionAccount();
      const userId = await sessionUser();
      if (!accountId || !userId) return json({ ok: false, error: "authenticated_account_required" }, 401);
      return handleBrandRegistryRequest(request, env, {
        accountId,
        userId,
        slug: brandRegistryMatch ? decodeURIComponent(brandRegistryMatch[1]) : null,
      });
    }

    if (url.pathname.startsWith("/api/samspeaks/")) {
      const accountId = await sessionAccount();
      if (!accountId) return json({ok:false,error:"authenticated_account_required"},401);
      let apiKey;
      try { apiKey = (await loadVaultCredentialsForAccount(env, accountId)).get("gemini")?.value; }
      catch { return json({ok:false,error:"credential_vault_unavailable"},503); }
      return handleSamSpeaksRequest(request,{apiKey,ttsModel:env.SAMSPEAKS_TTS_MODEL,textModel:env.SAMSPEAKS_TEXT_MODEL});
    }

    if(workspaceMatch) {
      if(request.method!=="GET")return json({ok:false,error:"method_not_allowed"},405);
      const accountId=await sessionAccount();
      if(!accountId)return json({ok:false,error:"authenticated_account_required"},401);
      try{
        const response=await readPluginWorkspace(env,accountId,workspaceMatch[1],fetch,{
          brandSlug:new URL(request.url).searchParams.get("brand") || undefined,
        });
        return json({ok:true,...response},200,{"cache-control":"no-store"});
      }catch(error){
        const code=String(error?.message||"plugin_workspace_unavailable");
        return json({ok:false,error:code.slice(0,120)},code.includes("not_connected")?409:400);
      }
    }
    if(isStudioAccountAvatar) {
      try{return await handleStudioAccountAvatar(request,env,await sessionAccount(),await sessionUser());}
      catch(error){
        console.warn("studio_account_avatar_error",String(error?.message||error).slice(0,120));
        return json({ok:false,error:"account_avatar_unavailable"},503);
      }
    }
    if(isStudioCompanions) {
      try{return await handleStudioCompanionSettings(request,env,await sessionAccount());}
      catch(error){
        console.warn("studio_companion_settings_error",String(error?.message||error).slice(0,120));
        return json({ok:false,error:"companion_settings_unavailable"},503);
      }
    }
    if (url.pathname === "/api/studio/living-plan" || url.pathname.startsWith("/api/studio/living-plan/")) {
      try {
        const accountId = await sessionAccount() || await resolveStudioGoalsCliAccount(request,env);
        return await handleStudioLivingPlan(request,env,accountId);
      }
      catch (error) { console.warn("studio_living_plan_unavailable", String(error?.message || error).slice(0, 100));
        return json({ ok: false, error: "living_plan_unavailable" }, 503); }
    }
    if (isStudioStorage) {
      try { return await handleStudioStorageSettings(request, env, await sessionUser()); }
      catch (error) { console.warn("studio_storage_settings_error", String(error?.message || error).slice(0, 120));
        return json({ ok: false, error: "storage_settings_unavailable" }, 503); }
    }
    if (isMovieModeStorage) {
      try { return await handleMovieModeStorageApi(request, env, await sessionUser()); }
      catch (error) {
        console.warn("moviemode_storage_api_error", String(error?.message || error).slice(0, 120));
        return json({ ok: false, error: "moviemode_storage_unavailable" }, 503);
      }
    }
    if(isStudioNewTabPreferences) {
      try { return await handleStudioNewTabPreferences(request,env,await sessionAccount()); }
      catch(error) {
        console.warn("studio_new_tab_preferences_error",String(error?.message||error).slice(0,120));
        return json({ok:false,error:"new_tab_preferences_unavailable"},503);
      }
    }
    if(isStudioPreferences) {
      try{return await handleStudioUserPreferences(request,env,await sessionAccount());}
      catch(error){
        console.warn("studio_user_preferences_error",String(error?.message||error).slice(0,120));
        return json({ok:false,error:"preferences_unavailable"},503);
      }
    }
    if(isStudioNotifications) {
      try{return await handleStudioNotificationSettings(request,env,await sessionAccount());}
      catch(error){
        console.warn("studio_notification_settings_error",String(error?.message||error).slice(0,120));
        return json({ok:false,error:"notifications_unavailable"},503);
      }
    }
    if (isStudioAgentSettings) {
      try {return await handleStudioAgentSettings(request,env,await sessionUser());}
      catch(error){console.warn("studio_agent_settings_error",String(error?.message||error).slice(0,140));
        return json({ok:false,error:"agent_settings_unavailable"},503);}
    }
    if (isMcpWorkspacePolicy) {
      try {
        const accountId=await sessionAccount()||await resolveMcpCliAccount(request,env,"workspace");
        return await handleMcpWorkspacePolicy(request,env,accountId);
      } catch(error) {
        console.warn("studio_mcp_workspace_policy_error",String(error?.message||error).slice(0,150));
        return json({ok:false,error:"mcp_workspace_policy_unavailable"},503);
      }
    }
    if (isLegacyMcpRegistry) {
      return json({ok:false,error:'mcp_registry_deprecated',replacement:'/api/plugins/mcp'},410);
    }

    if (isStudioSkills) {
      try {
        return await handleStudioSkills(request,env,await sessionUser());
      } catch(error) {
        console.warn('studio_skills_error',String(error?.message||error).slice(0,150));
        return json({ok:false,error:'skills_unavailable'},503);
      }
    }
    if (isStudioRules) {
      try {
        return await handleStudioRules(request,env,await sessionUser());
      } catch(error) {
        console.warn('studio_rules_error',String(error?.message||error).slice(0,150));
        return json({ok:false,error:'rules_unavailable'},503);
      }
    }
    if (isStudioMemory) {
      try {
        return await handleStudioMemory(request,env,await sessionAccount());
      } catch(error) {
        console.warn('studio_memory_error',String(error?.message||error).slice(0,150));
        return json({ok:false,error:'memory_unavailable'},503);
      }
    }
    if (isStudioHooks) {
      try {
        const userId=await sessionUser();
        const accountId=await sessionAccount();
        return await handleStudioHooks(request,env,{accountId,userId});
      } catch(error) {
        console.warn('studio_hooks_error',String(error?.message||error).slice(0,150));
        return json({ok:false,error:'hooks_unavailable'},503);
      }
    }
    if (isIdeRuntimeConnections || isIdeRuntimeOperation) {
      const method = isIdeRuntimeConnections ? "GET" : "POST";
      if (request.method !== method) return json({ ok: false, error: "method_not_allowed" }, 405, { allow: method });
      const accountId = await sessionAccount();
      if (!accountId) {
        const envelope = runtimeErrorEnvelope(Object.assign(new Error("authenticated_account_required"), { code: "authenticated_account_required" }));
        return json(envelope.body, envelope.status);
      }
      try {
        if (isIdeRuntimeConnections) {
          const lane = url.searchParams.get("lane") || null;
          const connections = await listRuntimeConnections(env, accountId, lane);
          return json({ ok: true, connections });
        }
        const declaredLength = Number(request.headers.get("content-length") || 0);
        if (declaredLength > 1024 * 1024) return json({ ok: false, error: "request_too_large" }, 413);
        const body = await request.json().catch(() => null);
        if (!body || typeof body !== "object" || Array.isArray(body)) return json({ ok: false, error: "input_invalid" }, 400);
        const result = await invokeRuntimeOperation(env, accountId, body, { authorizeTarget: async target => authorizeControllerTarget(env.DB, accountId, (await sessionContext())?.session, target) });
        return json({ ok: true, result });
      } catch (error) {
        // Truthful envelope: sanitized code, classified reason, retryable,
        // remediation, the checked connection and when, upstream status when
        // the daemon answered. Never a bare code with a blanket 403.
        if (error?.code === 'controller_pairing_required') return json({ok:false,error:'controller_pairing_required'},403);
        const envelope = runtimeErrorEnvelope(error);
        return json(envelope.body, envelope.status);
      }
    }

    if (url.pathname === "/api/machines/tool") {
      if (request.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405, { allow: "POST" });
      const accountId = await sessionAccount();
      if (!accountId) return json({ ok: false, error: "authenticated_account_required" }, 401);
      if (Number(request.headers.get("content-length") || 0) > 1024 * 1024) return json({ ok: false, error: "request_too_large" }, 413);
      // A tool failure is a result the model reads, so it is not an HTTP error.
      return json(await runChatMachineTool(env, accountId, await request.json().catch(() => null), {
        makeRuntime: (e) => createRuntimeClient(createRcRuntimeBindings(e)),
        makeBinding: createRcMachineToolBinding,
        authorizeTarget: async target => authorizeControllerTarget(env.DB, accountId, (await sessionContext())?.session, target),
      }));
    }

    if (url.pathname === "/api/machines/action") {
      if (request.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405, { allow: "POST" });
      const accountId = await sessionAccount();
      if (!accountId) return json({ ok: false, error: "authenticated_account_required" }, 401);
      try {
        const result = await runDeviceAction(env, accountId, await request.json().catch(() => null), {
          makeRuntime: (e) => createRuntimeClient(createRcRuntimeBindings(e)),
          makeBinding: createRcMachineToolBinding,
          authorizeTarget: async target => authorizeControllerTarget(env.DB, accountId, (await sessionContext())?.session, target),
        });
        return json(result, result.ok ? 200 : 400);
      } catch (error) {
        const envelope = runtimeErrorEnvelope(error);
        return json(envelope.body, envelope.status);
      }
    }

    if (isTerminalConnect) {
      if (request.method !== "POST") {
        return json({ ok: false, error: "method_not_allowed" }, 405, { allow: "POST" });
      }
      const userId = await sessionAccount();
      if (!userId) return json({ ok: false, error: "authenticated_account_required" }, 401);
      const body = await request.json().catch(() => ({}));
      const targetPolicyError = validateTerminalRuntimeTarget(body);
      if (targetPolicyError) {
        return json({ ok: false, ...targetPolicyError }, targetPolicyError.status);
      }
      const selectedConnection = String(body.connection_id || '').trim();
      if (body.runtime_provider_id === 'agentsamd' && (!selectedConnection || selectedConnection === 'runtime-auto')) {
        return json({ok:false,error:'controller_explicit_host_required'},403);
      }
      if (selectedConnection && selectedConnection !== 'runtime-auto') {
        const target = await env.DB.prepare(`SELECT c.id,c.runtime_adapter,i.substrate FROM terminal_connections c JOIN terminal_instances i ON i.id=c.instance_id AND i.account_id=c.account_id WHERE c.account_id=? AND c.id=? AND c.is_active=1`).bind(userId, selectedConnection).first();
        if (!target) return json({ok:false,error:'runtime_connection_not_found'},404);
        try { await authorizeControllerTarget(env.DB,userId,(await sessionContext())?.session,target); }
        catch(error) { return json({ok:false,error:error.code || 'controller_access_unavailable'},error.status || 503); }
      }
      const executionPolicyError = await terminalWorkloadPolicyFailure(env.DB, userId);
      if (executionPolicyError) {
        return json({ ok: false, ...executionPolicyError }, executionPolicyError.status);
      }
      // Sandbox terminals use the pre-existing EXECOS hosted service.
      // No new sandbox Worker/binding (Sam declined, 2026-12-23);
      // discovered Cloudflare container apps stay registered/visible
      // via provider discovery, local sandboxes via Docker/Apple.
      if (!env.EXECOS?.fetch) {
        return json({ ok: false, error: "execos_binding_unavailable" }, 503);
      }
      const bridgeKey = String(env.AGENTSAM_BRIDGE_KEY || "").trim();
      if (!bridgeKey) {
        return json({ ok: false, error: "execos_bridge_key_unavailable" }, 503);
      }
      try {
        const upstream = await env.EXECOS.fetch("https://execos.internal/terminal/connect", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-bridge-key": bridgeKey,
          },
          body: JSON.stringify({ ...body, account_id: userId }),
        });
        const payload = await upstream.json().catch(() => ({
          ok: false,
          error: `execos_terminal_connect_http_${upstream.status}`,
        }));
        if (upstream.ok && payload?.ok && payload?.ws_url) {
          // Durable terminal_sessions record for this hosted session, so the
          // UI resumes/closes the same row instead of bypassing it. A record
          // failure is reported, never hidden behind the connect success.
          const sessionRecord = await recordHostedConnect(env, userId, body, payload);
          return json({
            ...payload,
            terminal_session_id: sessionRecord.terminal_session_id,
            session_record: sessionRecord,
          }, upstream.status);
        }
        return json(payload, upstream.status);
      } catch (error) {
        console.error("execos_terminal_connect_error", String(error));
        return json({ ok: false, error: "execos_terminal_connect_failed" }, 502);
      }
    }

    if (isAnalyticsSmoke) {
      if (request.method !== "POST") {
        return json({ ok: false, error: "method_not_allowed" }, 405, {
          allow: "POST",
        });
      }

      const accountId = await sessionAccount();
      if (!accountId) {
        const envelope = runtimeErrorEnvelope(Object.assign(new Error("authenticated_account_required"), { code: "authenticated_account_required" }));
        return json(envelope.body, envelope.status);
      }
      const gate = await requireStudioBridgeKey(request, env, { allowServiceCredential: false });
      if (!gate.ok) {
        return json(
          { ok: false, error: gate.error || "unauthorized" },
          gate.status || 401,
        );
      }

      try {
        const versionMetadata = env.CF_VERSION_METADATA || {};
        const result = await emitAnalyticsFact(env, accountId, {
          event_kind: "runtime",
          domain: "analytics",
          operation: "basin_smoke_test",
          outcome: "passed",
          git_sha: versionMetadata.tag || null,
          source_client: "operator_smoke",
          duration_ms: 1,
          attempt_count: 1,
          dimensions: { source: "operator_smoke" },
          metrics: { smoke: true },
        });

        return json({
          ok: true,
          operation: "basin_smoke_test",
          analytics: result,
        });
      } catch (error) {
        console.error("analytics_smoke_failed", String(error));
        return json(
          {
            ok: false,
            error: "analytics_smoke_failed",
            detail: String(error?.message || error).slice(0, 200),
          },
          500,
        );
      }
    }

if (isAnalyticsApi && !isAnalyticsSmoke) {
      // Private analytics are always scoped to the account resolved from the
      // authenticated session. A bridge key is not an identity substitute.
      const accountId = await sessionAccount();
      if (!accountId) {
        const envelope = runtimeErrorEnvelope(Object.assign(new Error("authenticated_account_required"), { code: "authenticated_account_required" }));
        return json(envelope.body, envelope.status);
      }

      const result = await handleAnalyticsQueryRequest(request, env, accountId);
      return json(result.body, result.status, result.headers || {});
    }

    if (url.pathname.startsWith("/api/knowledge/node-api")) {
      const userId = await sessionUser();
      if (!userId) return json({ ok: false, error: "unauthorized" }, 401);
      return handleKnowledgeNodeApiRequest(request, env, userId);
    }

    if (isDatabaseApi) {
      const userId = await sessionUser();
      if (!userId) return json({ ok: false, error: "unauthorized" }, 401);
      return handleDatabaseRequest(request, env, userId, context);
    }

    if (url.pathname === '/api/studio/chats' || /^\/api\/studio\/chats\/[a-zA-Z0-9_-]+(?:\/messages)?$/.test(url.pathname)) {
      const actorId = await sessionUser();
      if (!actorId) return json({ error: 'unauthorized' }, 401);
      const scope = await workflowScope(env.DB, actorId, request.headers.get(WORKFLOW_ACCOUNT_HEADER));
      if (scope.error) return json({ error: scope.error }, scope.status || 403);
      if (!scope.account) return json({ error: 'account_required', accounts: scope.accounts || [] }, 409);
      return handleStudioChatHistory(request, env, scope.account.accountId);
    }

    if (isWorkApi) {
      const userId = await sessionUser();
      if (!userId) return json({ ok: false, error: "unauthorized" }, 401);
      // Resolve provider credentials lazily and only from this verified account.
      let canvasCredentials;
      return handleWorkRequest(request, env, userId, {
        waitUntil: context?.waitUntil ? (task) => context.waitUntil(task) : undefined,
        canvasRuntime: {
          resolveCredential: async (providerId) => {
            canvasCredentials ||= loadVaultCredentialsForAccount(env, userId);
            return (await canvasCredentials).get(providerId) || null;
          },
        },
      });
    }

    if(url.pathname==='/api/agentsam/openscad-libraries'||
       url.pathname.startsWith('/api/agentsam/openscad-libraries/')){
      const accountId=await sessionUser();
      if(!accountId)return json({ok:false,error:'unauthorized'},401);
      return handleOpenScadLibraries(request,env,{id:accountId});
    }

    if (sideStagePreferenceMatch) {
      if (request.method !== 'POST') return json({ok:false,error:'method_not_allowed'},405,{allow:'POST'});
      const userId = await sessionUser();
      if (!userId) return json({ok:false,error:'unauthorized'},401);
      const origin = request.headers.get('origin');
      if (origin && origin !== url.origin) return json({ok:false,error:'origin_not_allowed'},403);
      if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))
        return json({ok:false,error:'json_content_type_required'},415);
      const body=await request.json().catch(()=>null);
      if (!body || typeof body !== 'object' || Array.isArray(body) ||
          Object.keys(body).length!==1 || typeof body.enabled!=='boolean')
        return json({ok:false,error:'side_stage_request_invalid'},400);
      try {
        return json(await updateAccountSideStage(env.DB,userId,sideStagePreferenceMatch[1],body.enabled));
      } catch(error) {
        const code=String(error?.message||'side_stage_update_failed');
        return json({ok:false,error:code.slice(0,100)},code==='side_stage_not_found'?404:400);
      }
    }

    // Read native panel preferences directly from the existing plugin/install tables.
    // This view must not depend on OAuth probes or plugin registration side effects.
    if (isSideStageCatalog) {
      if (request.method !== "GET") return json({ok:false,error:"method_not_allowed"},405,{allow:"GET"});
      const accountId = await sessionAccount();
      if (!accountId) return json({ok:false,error:"unauthorized"},401);
      if (!env.DB) return json({ok:false,error:"panel_registry_unavailable"},503);
      try {
        return json(await readAccountSideStageCatalog(env.DB,accountId));
      } catch (err) {
        console.error("side_stage_catalog_error",String(err));
        return json({ok:false,error:"panel_registry_unavailable"},503);
      }
    }

    if (isConnectionsRegistry) {
      if (request.method !== "GET") {
        return json({ ok: false, error: "method_not_allowed" }, 405, {
          allow: "GET",
        });
      }
      const accountId = await sessionAccount();
      if (!accountId) return json({ ok: false, error: "unauthorized" }, 401);
      try {
        return json({ ok: true, ...(await loadConnectionsRegistry(env, accountId)) });
      } catch (err) {
        if (err?.code === "load_shed") {
          return json({ ok: false, error: "load_shed", retryable: true }, 503,
            { "retry-after": String(err.retryAfterSeconds || 2) });
        }
        console.error("connections_registry_error", String(err));
        return json({ ok: false, error: "internal_error" }, 500);
      }
    }

    if (isPluginOAuthCallback) {
      if (request.method !== 'GET') return json({ok:false,error:'method_not_allowed'},405);
      const nav='/admin/settings/customize?view=plugins';
      try {
        const result=await completePluginOAuth(env,request,mcpFetch);
        // The grant and tools are already committed. Return to the originating client
        // using only the validated plugin key and server-persisted source_client.
        const destination=pluginOAuthReturnUrl(request.url,result.plugin_key,result.source_client);
        return new Response(null,{status:303,headers:{
          location:destination,'cache-control':'no-store',
          'referrer-policy':'no-referrer','x-content-type-options':'nosniff',
        }});
      } catch(error) {
        console.warn('plugin_oauth_callback_failed',String(error?.code||error?.message||'error').slice(0,90));
        const recovery = error?.rcStage ? nav + '&plugin=agentsam-rc' : nav;
        const message = error?.rcStage === 'exchange' ? 'AgentSam could not exchange the authorization code.'
          : error?.rcStage === 'verify' ? 'AgentSam could not verify the new Remote Control grant.'
          : 'This request may have expired, been cancelled, or already been used.';
        return new Response('<!doctype html><html lang="en"><meta charset="utf-8"><title>Connection not completed</title>'
          + '<body><main><h1>Connection was not completed</h1><p>' + message + '</p>'
          + '<a href="' + recovery + '">Back to plugin settings</a></main></body></html>',{
          status:400,headers:{'content-type':'text/html; charset=utf-8','cache-control':'no-store',
            'referrer-policy':'no-referrer','content-security-policy':"default-src 'none'; frame-ancestors 'none'; base-uri 'none'"},
        });
      }
    }

    if (url.pathname === "/api/machines/credential") {
      // private_key_jwt mint: device assertion is the credential, no session.
      if(request.method!=='POST')return json({ok:false,error:'method_not_allowed'},405,{allow:'POST'});
      const body=await request.json().catch(()=>({}));
      try{return json({ok:true,...await mintDeviceCredential(env,{
        assertion:body?.client_assertion,audience:url.origin+"/api/machines/credential",
        connectionId:body?.connection_id||null,instanceId:body?.instance_id||null,requestedScopes:body?.scope?String(body.scope).split(/\s+/).filter(Boolean):(body?.scopes||[]),
      })},201);}
      catch(error){const code=machineErrorCode(error);console.warn('machine_request_failed',code||'internal_error');
        if(!code)return machineErrorResponse(null);
        return json({ok:false,error:code,
          ...(error.instanceId?{instanceId:error.instanceId}:{}),
          ...(Array.isArray(error.connectionIds)?{connectionIds:error.connectionIds}:{}),
        },code==='scope_denied'||code==='machine_instance_mismatch'?403:code==='machine_connection_ambiguous'?409:code.endsWith('_not_found')?404:401);}
    }
    const machinePairRoute = url.pathname === "/api/machines/pair";
    const machineReportRoute = url.pathname === "/api/machines/report";
    if (machineReportRoute) {
      // Daemon heartbeat; authenticated by the machine credential, not a browser session.
      if(request.method!=='POST')return json({ok:false,error:'method_not_allowed'},405,{allow:'POST'});
      const credential=(request.headers.get('authorization')||'').replace(/^Bearer\s+/i,'');
      const body=await request.json().catch(()=>({}));
      try{return json({ok:true,...await reportMachine(env,credential,body)});}
      catch(error){const code=machineErrorCode(error);if(!code){console.warn('machine_request_failed','internal_error');return machineErrorResponse(null);}return json({ok:false,error:code},code==='machine_credential_invalid'?401:code==='machine_connection_superseded'?409:400);}
    }
    if (machinePairRoute) {
      // The one-time code is the credential; the daemon has no browser session.
      if(request.method!=='POST')return json({ok:false,error:'method_not_allowed'},405,{allow:'POST'});
      const body=await request.json().catch(()=>({}));
      try{return json({ok:true,...await redeemMachineEnrollment(env,body)},201,{'cache-control':'private, no-store'});}catch(error){
        const code=machineErrorCode(error);
        console.warn('machine_request_failed',code||'internal_error');
        if(!code)return machineErrorResponse(null);
        return json({ok:false,error:code},code.endsWith('_not_found')?404:code.startsWith('machine_code_')?403:400);
      }
    }
    const terminalSessionResponse = await handleTerminalSessionRoute(request, env, {
      sessionAccount,
      authorizeConnection: async (accountId, connectionId) => {
        const session = (await sessionContext())?.session;
        if (!session || session.type === 'desktop') return; // separately authenticated CLI or native app
        if (!connectionId) throw Object.assign(new Error('controller_pairing_required'),{code:'controller_pairing_required'});
        const target = await env.DB.prepare(`SELECT c.id,c.runtime_adapter,i.substrate FROM terminal_connections c JOIN terminal_instances i ON i.id=c.instance_id AND i.account_id=c.account_id WHERE c.account_id=? AND c.id=? AND c.is_active=1`).bind(accountId,connectionId).first();
        if (!target) throw Object.assign(new Error('controller_pairing_required'),{code:'controller_pairing_required'});
        await authorizeControllerTarget(env.DB,accountId,session,target);
      },
      // CLI account credentials (aak_*) with terminal.manage use the same
      // session spine routes as the browser/desktop session.
      cliAccount: (req) => resolveStudioGoalsCliAccount(req, env, { requiredScope: "terminal.manage" }),
    });
    if (terminalSessionResponse) return terminalSessionResponse;
    const runtimeDiscoveryResponse = await handleRuntimeProviderDiscoveryRoute(request, env, { sessionAccount });
    if (runtimeDiscoveryResponse) return runtimeDiscoveryResponse;
    const googleProvisionResponse = await handleGoogleCloudProvisionRoute(request, env, { sessionAccount });
    if (googleProvisionResponse) return googleProvisionResponse;
    const sandboxTerminalResponse = await handleSandboxTerminalUpgrade(request, env, { sessionAccount });
    if (sandboxTerminalResponse) return sandboxTerminalResponse;
    const cloudflareRuntimeResponse = await handleCloudflareRuntimeRoute(request, env, { sessionAccount });
    if (cloudflareRuntimeResponse) return cloudflareRuntimeResponse;
    const cloudflareTunnelsResponse = await handleCloudflareTunnelsRoute(request, env, { sessionAccount });
    if (cloudflareTunnelsResponse) return cloudflareTunnelsResponse;
    const deviceEnrollmentResponse = await handleDeviceEnrollmentRoute(request, env, { sessionAccount });
    if (deviceEnrollmentResponse) return deviceEnrollmentResponse;
    const machineAccountResponse = await handleMachineAccountRoute(request, env, {
      sessionAccount: async (requestedAccount) => {
        if (!requestedAccount) return sessionAccount();
        const userId = await sessionUser();
        if (!userId) return null;
        const selected = await resolveStudioAccountIdForUser(env.DB, userId, requestedAccount);
        if (!selected) throw Object.assign(new Error('account_membership_unavailable'), { code: 'account_membership_unavailable' });
        return selected;
      },
      sessionId: async () => (await sessionContext())?.sessionId || null,
      sessionType: async () => (await sessionContext())?.session?.type || null,
    });
    if (machineAccountResponse) return machineAccountResponse;
    const delegatedCredentialResponse = await handleDelegatedCredentialRoute(request, env);
    if (delegatedCredentialResponse) return delegatedCredentialResponse;
    if (isCustomMcpRegister || pluginHealthMatch) {
      if(request.method!=='POST')return json({ok:false,error:'method_not_allowed'},405,{allow:'POST'});
      const accountId=await sessionAccount();
      if(!accountId)return json({ok:false,error:'unauthorized'},401);
      const origin=request.headers.get('origin');
      if(origin&&origin!==url.origin)return json({ok:false,error:'origin_not_allowed'},403);
      const body=await request.json().catch(()=>({}));
      try {
        const result=isCustomMcpRegister
          ? await registerCustomMcp(env,accountId,{
              name:body?.name,url:body?.url,description:body?.description,
              authMode:body?.authMode,connectionMode:body?.connectionMode,
              riskAcknowledged:body?.riskAcknowledged===true,
            })
          : await checkMcpHealth(env,accountId,pluginHealthMatch[1],mcpFetch);
        return json({ok:true,...result},isCustomMcpRegister?201:200);
      } catch(error) {
        const code=String(error?.code||error?.message||'mcp_request_failed').slice(0,120);
        console.warn('custom_mcp_failed',code);
        return json({ok:false,error:code},code.includes('not_found')?404:code.includes('unavailable')||code.includes('discovery_failed')?422:400);
      }
    }
    if (pluginOAuthMatch) {
      if(request.method!=='POST')return json({ok:false,error:'method_not_allowed'},405,{allow:'POST'});
      const userId=await sessionUser();
      if(!userId)return json({ok:false,error:'unauthorized'},401);
      const accountId=await sessionAccount();
      if(!accountId)return json({ok:false,error:'authenticated_account_required'},403);
      const origin=request.headers.get('origin');
      if(origin&&origin!==url.origin)return json({ok:false,error:'origin_not_allowed'},403);
      if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))
        return json({ok:false,error:'json_content_type_required'},415);
      const body=await request.json().catch(()=>null);
      if(!body||typeof body!=='object'||Array.isArray(body))return json({ok:false,error:'request_invalid'},400);
      try {
        const result=pluginOAuthMatch[2]==='start'
          ? await beginPluginOAuth(env,accountId,pluginOAuthMatch[1],{
              allowWrites:body.allow_writes===true,desktop:body.desktop===true,
              callbackUrl:new URL("/api/plugins/oauth/callback",request.url).toString(),
            },mcpFetch)
          : await disconnectPublicPlugin(env,accountId,pluginOAuthMatch[1]);
        return json({ok:true,...result});
      } catch(error) {
        const code=String(error?.code||error?.message||'plugin_oauth_failed').slice(0,120);
        console.warn('plugin_oauth_action_failed',code);
        return json({ok:false,error:code},code.includes('not_found')?404:code.includes('unavailable')?503:400);
      }
    }
    if (url.pathname === "/api/forms" || url.pathname.startsWith("/api/forms/")) {
      return handleAgentSamFormsApi(request, env, await sessionUser());
    }
    if (isAppsLauncher) {
      if (request.method !== "GET") return json({ok:false,error:"method_not_allowed"},405,{allow:"GET"});
      const userId = await sessionAccount();
      if (!userId) return json({ok:false,error:"unauthorized"},401);
      try {
        const hostCatalog = await loadStudioNavigationCatalog(request, env);
        return json({ok:true,account_id:userId,apps:await listLauncherApps(env.DB,userId,hostCatalog.appManifests || [])});
      } catch (error) {
        console.error("apps_manifest_catalog_unavailable", String(error?.message || error).slice(0,120));
        return json({ok:false,error:"apps_manifest_catalog_unavailable"},503);
      }
    }
    if (isAppsInstall) {
      if (!["POST", "DELETE", "PATCH"].includes(request.method))
        return marketplaceJson({ ok: false, error: "method_not_allowed" }, 405, { allow: "POST, DELETE, PATCH" });
      const userId = await sessionAccount();
      if (!userId) return marketplaceJson({ ok: false, error: "unauthorized" }, 401);
      if (!isAllowedMarketplaceInstallOrigin(marketplaceInstallOrigin, url.origin))
        return marketplaceJson({ ok: false, error: "origin_not_allowed" }, 403);
      if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json"))
        return marketplaceJson({ ok: false, error: "json_content_type_required" }, 415);
      const body = await request.json().catch(() => null);
      const patchField = request.method === "PATCH" && body && typeof body === "object" && "pinned" in body ? "pinned" : "enabled";
      const allowed = request.method === "PATCH" ? ["key", patchField] : ["key"];
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          Object.keys(body).length !== allowed.length ||
          Object.keys(body).some(key => !allowed.includes(key)) ||
          typeof body.key !== "string" ||
          (request.method === "PATCH" && typeof body[patchField] !== "boolean"))
        return marketplaceJson({ ok: false, error: "app_install_request_invalid" }, 400);
      try {
        const result = request.method === "POST" ? await installNativeAdminApp(env.DB, userId, body.key)
          : request.method === "DELETE" ? await removeNativeAdminApp(env.DB, userId, body.key)
          : patchField === "pinned" ? await setNativeAdminAppPinned(env.DB, userId, body.key, body.pinned)
          : await setNativeAdminAppEnabled(env.DB, userId, body.key, body.enabled);
        return marketplaceJson({ ok: true, ...result }, request.method === "POST" ? 201 : 200);
      } catch (error) {
        const code = String(error?.message || "app_install_failed");
        return marketplaceJson({ ok: false, error: code.slice(0, 120) },
          code === "app_install_not_found" || code === "app_install_unavailable" || code === "app_not_installed" ? 404 :
          code === "app_install_not_supported" ? 409 :
          code === "app_install_key_invalid" || code === "app_enabled_invalid" || code === "app_pinned_invalid" ? 400 : 503);
      }
    }
    if (url.pathname.startsWith("/api/voice/")) {
      try { return await handleVoiceRequest(request, env, { userId: await sessionUser(), accountId: await sessionAccount() }); }
      catch (error) {
        console.warn("voice_api_error", String(error?.message || error).slice(0, 120));
        return json({ ok: false, error: "voice_unavailable" }, 503);
      }
    }
    if (url.pathname === "/api/newsletter/subscribers" || url.pathname.startsWith("/api/newsletter/subscribers/")) {
      try { return await handleNewsletterSubscribers(request, env.DB, await sessionAccount()); }
      catch (error) {
        console.warn("newsletter_subscribers_unavailable", String(error?.message || error).slice(0, 120));
        return json({ ok: false, error: "subscriber_service_unavailable" }, 503);
      }
    }
    if (url.pathname === "/api/widgets/data") {
      return handleStudioWidgetData(request, env, await sessionAccount(), await sessionUser());
    }
    if (url.pathname === "/api/widgets") {
      return handleAccountWidgetsRequest(request, env.DB, await sessionAccount());
    }
    if (isAppsOpen) {
      if (request.method !== "POST") return json({ok:false,error:"method_not_allowed"},405,{allow:"POST"});
      const userId = await sessionAccount();
      if (!userId) return json({ok:false,error:"unauthorized"},401);
      if (request.headers.get("origin") && request.headers.get("origin") !== url.origin)
        return json({ok:false,error:"origin_not_allowed"},403);
      const body = await request.json().catch(()=>null);
      if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.key !== "string" ||
          Object.keys(body).length !== 1)
        return json({ok:false,error:"app_open_request_invalid"},400);
      try { return json({ok:true,...await touchNativeAdminAppOpened(env.DB,userId,body.key)}); }
      catch (error) {
        const code=String(error?.message||"app_open_failed");
        return json({ok:false,error:code.slice(0,120)},
          code==="app_not_installed"?404:code==="app_install_key_invalid"?400:503);
      }
    }
    if (isBrowserPage) return handleBrowserPage(request, await sessionUser());
    if (isBrowserHistory) {
      if (!["GET","POST","DELETE"].includes(request.method))
        return json({ok:false,error:"method_not_allowed"},405,{allow:"GET, POST, DELETE"});
      const userId = await sessionUser();
      if (!userId) return json({ok:false,error:"unauthorized"},401);
      try {
        if (request.method === "GET") {
          const limit = Number(url.searchParams.get("limit") || 12);
          return json({ok:true,history:await listBrowserHistory(env.DB,userId,limit)});
        }
        if (request.headers.get("origin") && request.headers.get("origin") !== url.origin)
          return json({ok:false,error:"origin_not_allowed"},403);
        const body = await request.json().catch(()=>null);
        if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.url !== "string")
          return json({ok:false,error:"history_request_invalid"},400);
        if (request.method === "POST") return json({ok:true,entry:await recordBrowserVisit(env.DB,userId,body)},201);
        return json({ok:true,...await removeBrowserHistoryEntry(env.DB,userId,body.url)});
      } catch (error) {
        const code=String(error?.message||"history_unavailable");
        return json({ok:false,error:code.slice(0,120)},code==="history_url_invalid"?400:503);
      }
    }
    if (isBrowserSettings) {
      if (!["GET","POST","DELETE"].includes(request.method))
        return json({ok:false,error:"method_not_allowed"},405,{allow:"GET, POST, DELETE"});
      const userId = await sessionUser();
      if (!userId) return json({ok:false,error:"unauthorized"},401);
      try {
        if (request.method === "GET")
          return json({ok:true,trusted_origins:await listTrustedOrigins(env.DB,userId),embed_policy:await listEmbedPolicy(env.DB)});
        if (request.headers.get("origin") && request.headers.get("origin") !== url.origin)
          return json({ok:false,error:"origin_not_allowed"},403);
        const body = await request.json().catch(()=>null);
        if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.origin !== "string")
          return json({ok:false,error:"browser_trust_request_invalid"},400);
        if (request.method === "POST") return json({ok:true,...await trustOrigin(env.DB,userId,body)},201);
        return json({ok:true,...await untrustOrigin(env.DB,userId,body.origin)});
      } catch (error) {
        const code=String(error?.message||"browser_trust_unavailable");
        return json({ok:false,error:code.slice(0,120)},code==="trust_origin_invalid"||code==="trust_scope_invalid"?400:503);
      }
    }
    if (url.pathname === "/api/settings/github-app" || url.pathname.startsWith("/api/settings/github-app/")) {
      if (!["GET", "POST"].includes(request.method))
        return json({ ok: false, error: "method_not_allowed" }, 405, { allow: "GET, POST" });
      const userId = await sessionUser();
      if (!userId) return json({ ok: false, error: "unauthorized" }, 401);
      const accountId = await sessionAccount();
      if (!accountId) return json({ ok: false, error: "authenticated_account_required" }, 403);
      if (request.method === "POST") {
        if (request.headers.get("origin") && request.headers.get("origin") !== url.origin)
          return json({ ok: false, error: "origin_not_allowed" }, 403);
        if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json"))
          return json({ ok: false, error: "json_content_type_required" }, 415);
      }
      return handleGitHubAppSettingsRequest(request, env, accountId);
    }
    if (isPluginCatalog) {
      if (request.method !== "GET") return json({ok:false,error:"method_not_allowed"},405,{allow:"GET"});
      const userId = await sessionUser();
      if (!userId) return json({ok:false,error:"unauthorized"},401);
      const accountId = await sessionAccount();
      if (!accountId) return json({ok:false,error:"authenticated_account_required"},403);
      try {
        try { await ensureAgentSamRcMcpDefinition(env,accountId,url.origin,resolveMcpRoutes()); }
        catch (error) { console.error("studio_mcp_definition_error",String(error?.message||error)); }
        const catalog = await listCatalogForAccount(env,accountId);
        return json({ok:true,...catalog});
      } catch (error) {
        console.error("plugin_catalog_error",String(error?.message||error));
        return json({ok:false,error:"plugin_catalog_unavailable"},503);
      }
    }
    if (isPluginInstall) {
      if (request.method !== "POST") return marketplaceJson({ ok: false, error: "method_not_allowed" }, 405, { allow: "POST" });
      const userId = await sessionUser();
      if (!userId) return marketplaceJson({ ok: false, error: "unauthorized" }, 401);
      const accountId = await sessionAccount();
      if (!accountId) return marketplaceJson({ ok: false, error: "authenticated_account_required" }, 403);
      if (!isAllowedMarketplaceInstallOrigin(marketplaceInstallOrigin, url.origin))
        return marketplaceJson({ ok: false, error: "origin_not_allowed" }, 403);
      if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json"))
        return marketplaceJson({ ok: false, error: "json_content_type_required" }, 415);
      const body = await request.json().catch(() => null);
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          Object.keys(body).some(key => key !== "plugin_key") || typeof body.plugin_key !== "string")
        return marketplaceJson({ ok: false, error: "plugin_install_request_invalid" }, 400);
      try {
        const result = await installFromCatalog(env, accountId, body.plugin_key);
        return marketplaceJson({ ok: true, ...result }, 201);
      } catch (error) {
        const code = String(error?.message || 'plugin_install_failed');
        const status = code.includes('unavailable') ? 503 : code.includes('not_found') ? 404 :
          code.includes('conflict') || code.includes('requires_reconnect') ? 409 : 400;
        return marketplaceJson({ ok: false, error: code.slice(0, 140) }, status);
      }
    }
    if (pluginIconMatch) {
      if (!["GET", "POST", "DELETE"].includes(request.method)) return json({ ok: false, error: "method_not_allowed" }, 405, { allow: "GET, POST, DELETE" });
      const userId = await sessionAccount();
      if (!userId) return json({ ok: false, error: "authenticated_account_required" }, 401);
      const pluginId = pluginIconMatch[1];
      try {
        if (request.method === "GET") {
          const icon = await readPluginIcon(env, userId, pluginId, url.searchParams.get("variant"));
          return new Response(icon.body, { headers: { "content-type": icon.contentType, "x-content-type-options": "nosniff",
            "cache-control": "private, max-age=31536000, immutable", "content-security-policy": "default-src 'none'; sandbox" } });
        }
        const origin = request.headers.get("origin");
        if (origin && origin !== url.origin) return json({ ok: false, error: "origin_not_allowed" }, 403);
        if (request.method === "DELETE") return json({ ok: true, ...(await clearPluginIcon(env, userId, pluginId)) });
        if (Number(request.headers.get("content-length") || 0) > PLUGIN_ICON_MAX_BYTES) return json({ ok: false, error: "plugin_icon_too_large" }, 413);
        const bytes = new Uint8Array(await request.arrayBuffer());
        return json({ ok: true, ...(await savePluginIcon(env, userId, pluginId, url.searchParams.get("variant"), bytes)) });
      } catch (error) {
        const code = String(error?.code || error?.message || "plugin_icon_failed").slice(0, 120);
        return json({ ok: false, error: code }, code.includes("not_found") ? 404 : code.includes("too_large") ? 413 : 400);
      }
    }
    if (pluginPackageMatch) {
      const kind = pluginPackageMatch[2];
      const download = kind === "package";
      const readOnly = download || kind === "tools";
      if (request.method !== (readOnly ? "GET" : "POST")) {
        return json({ ok: false, error: "method_not_allowed" }, 405, { allow: readOnly ? "GET" : "POST" });
      }
      const userId = await sessionAccount();
      if (!userId) return json({ ok: false, error: "authenticated_account_required" }, 401);
      const pluginId = pluginPackageMatch[1];
      try {
        if (kind === "tools") return json({ ok: true, ...(await listPluginTools(env.DB, userId, pluginId)) });
        if (download) {
          const out = await exportPluginPackage(env.DB, userId, pluginId);
          return new Response(out.bytes, { status: 200, headers: {
            "content-type": "application/zip", "cache-control": "no-store",
            "content-disposition": `attachment; filename="${out.filename.replace(/[^A-Za-z0-9._-]/g, "_")}"` } });
        }
        const origin = request.headers.get("origin");
        if (origin && origin !== url.origin) return json({ ok: false, error: "origin_not_allowed" }, 403);
        if (Number(request.headers.get("content-length") || 0) > 1024 * 1024) return json({ ok: false, error: "plugin_package_too_large" }, 413);
        const bytes = new Uint8Array(await request.arrayBuffer());
        return json({ ok: true, ...(await applyPluginVersion(env, userId, pluginId, bytes)) });
      } catch (error) {
        const code = String(error?.code || error?.message || "plugin_package_failed").slice(0, 120);
        return json({ ok: false, error: code }, code.includes("not_found") ? 404 : code.includes("too_large") ? 413 : 400);
      }
    }
    if (pluginSettingsMatch) {
      if (request.method !== "PATCH" && request.method !== "DELETE") {
        return json({ ok: false, error: "method_not_allowed" }, 405, { allow: "PATCH, DELETE" });
      }
      const userId = await sessionAccount();
      if (!userId) return json({ ok: false, error: "authenticated_account_required" }, 401);
      const pluginId = decodeURIComponent(pluginSettingsMatch[1] || "").trim();
      if (!/^plg_[a-z0-9]+$/i.test(pluginId)) {
        return json({ ok: false, error: "plugin_id_invalid" }, 400);
      }
      if (request.method === "DELETE") {
        const origin = request.headers.get("origin");
        if (origin && origin !== url.origin) return json({ok:false,error:"origin_not_allowed"},403);
        try {
          const owned=await isCustomMcp(env.DB,userId,pluginId);
          const mode=url.searchParams.get("mode");
          if (mode && mode!=="uninstall" && mode!=="delete") return json({ok:false,error:"plugin_remove_mode_invalid"},400);
          // Platform plugins are never deleted wholesale: only the account's installation can go.
          if (mode==="delete" && !owned) return json({ok:false,error:"platform_plugin_cannot_be_deleted"},403);
          if (mode==="uninstall" && owned) return json({ok:true,...await uninstallCustomMcp(env,userId,pluginId)});
          return json({ok:true,...(owned?await removeCustomMcp(env,userId,pluginId):await removeCatalogInstallation(env,userId,pluginId))});
        } catch(error) {
          const code=String(error?.message||'plugin_remove_failed');
          return json({ok:false,error:code.slice(0,120)},code.includes('not_found')?404:400);
        }
      }
      const body = await request.json().catch(() => ({}));
      if (typeof body?.name === "string" && Object.keys(body).length === 1) {
        try { return json({ok:true,...(await renameCustomMcp(env,userId,pluginId,body.name))}); }
        catch(error) { const code=String(error?.code||error?.message||"rename_failed").slice(0,120); return json({ok:false,error:code},code.includes("not_found")?404:400); }
      }
      const preferenceKeys = ["enabled", "composer_visible", "settings_visible"];
      const profileKeys = ["display_name", "description", "icon_url", "icon_dark_url", "icon_alt"];
      const allowedKeys = new Set([...preferenceKeys, ...profileKeys]);
      if (Object.keys(body || {}).some((key) => !allowedKeys.has(key))) {
        return json({ ok: false, error: "plugin_preference_field_invalid" }, 400);
      }
      try {
        // Name/description/logo curation is per account and never edits the catalog definition.
        const profilePatch = Object.fromEntries(profileKeys.filter((key) => key in (body || {})).map((key) => [key, body[key]]));
        if (Object.keys(profilePatch).length) await updatePluginProfile(env.DB, userId, pluginId, profilePatch);
        if (preferenceKeys.some((key) => key in (body || {}))) {
          await updateLocalStudioPluginPreferences(env, userId, pluginId, body || {});
        }
        const registry = await loadPluginRegistry(env, userId, { includeDisabled: true });
        const plugin = registry.plugins.find((row) => row.id === pluginId);
        if (!plugin) return json({ ok: false, error: "plugin_not_found" }, 404);
        return json({
          ok: true,
          plugin: safePluginSettingsRecord(plugin, registry.tools),
        });
      } catch (error) {
        const code = String(error?.message || "plugin_update_failed");
        const status = code === "plugin_not_found" || code === "plugin_installation_not_found" ? 404 : 400;
        return json({ ok: false, error: code.slice(0, 160) }, status);
      }
    }

    if (url.pathname === "/api/security/passkeys" || url.pathname.startsWith("/api/security/passkeys/")) {
      // Human session only: no API key or machine credential manages passkeys.
      const accountId = await sessionAccount();
      if (!(await sessionUser()) || !accountId) return json({ ok: false, error: "unauthorized" }, 401);
      const blocked = request.method === "GET" ? null : assertMutationGuards(request);
      if (blocked) return blocked;
      const account = await env.DB.prepare("SELECT email FROM accounts WHERE id=?").bind(accountId).first();
      return handlePasskeyRoutes(request, env, { accountId, email: account?.email });
    }

    if (url.pathname.startsWith("/api/push/") || url.pathname.startsWith("/api/notify/")) {
      const userId = await sessionUser();
      const accountId = await sessionAccount();
      if (!userId || !accountId) return json({ ok: false, error: "unauthorized" }, 401);
      const blocked = request.method === "GET" ? null : assertMutationGuards(request);
      if (blocked) return blocked;
      const handled = await handleNotifyRoutes(request, env, { accountId, userId });
      if (handled) return handled;
    }

    if (isPluginToolExecute) {
      if (request.method !== "POST") {
        return json({ ok: false, error: "method_not_allowed" }, 405, { allow: "POST" });
      }
      const blocked = assertMutationGuards(request);
      if (blocked) return blocked;
      // An explicitly presented API key must never become a browser session
      // with broader authority (even when a cookie is present).
      const keyRequest = /^Bearer\s+aak_/i.test(request.headers.get("authorization") || "");
      const sid = keyRequest ? null : await sessionUser();
      const credential = keyRequest ? await resolveStudioAccountCredential(request, env) : null;
      const accountId = sid ? await sessionAccount() : credential?.accountId;
      if (!accountId) return json({ ok: false, error: "unauthorized" }, 401);
      const body = await request.json().catch(() => ({}));
      const action = body?.action || "execute";
      if (!["execute", "agent_execute", "discover"].includes(action)) return json({ ok: false, error: "plugin_tool_action_invalid" }, 400);
      const toolKey = String(body?.tool_key || "").trim();
      if (action !== "discover" && !toolKey) return json({ ok: false, error: "tool_key_required" }, 400);
      if (action === "discover" && (typeof body.query !== "string" || body.query.length > 300))
        return json({ ok: false, error: "plugin_tool_query_invalid" }, 400);
      const authorize = async tool => (tool.account_id == null || tool.account_id === accountId)
        && Boolean(tool.plugin_key) && (!credential || await accountCredentialAllowsTool(env.DB, credential, tool));
      try {
        const runtime = await createLocalStudioPluginRuntime(env, accountId, {
          toolKey: toolKey || undefined,
          agentToolsOnly: action !== "execute",
          enforceAccountPolicy:true,
          mcpFetch,
          executionContext: context,
          handlers: {
            ...createNotifyHost(env, { origin: url.origin }).handlers,
            ...createWorkflowToolHandlers(env, { actorId: sid || "" }),
          },
          authorizeTool: async ({ tool }) => ({
            // Registry rows are already account-scoped; the tool contract,
            // not a hard-coded provider allowlist, decides which installed
            // plugin may execute.
            allowed: await authorize(tool),
          }),
          requireApproval: async ({tool,args}) => {
            if(action==="execute" && sid && body?.approved===true) return true; // existing explicit manual Studio action
            const sessionId=sid?(await sessionContext())?.session?.id:null;
            return authorizeConnectedToolAction(env.DB,{
              accountId,sessionId,authority:credential?.id?'credential:'+credential.id:sessionId?'session:'+sessionId:null,
              conversationId:typeof body?.conversation_id==="string"?body.conversation_id:null,
              approvalId:typeof body?.approval_id==="string"?body.approval_id:null,tool,args,
            });
          },
        });
        if (action === "discover") {
          return json({ ok: true, ...await searchConnectedAgentTools(runtime, body.query, authorize) });
        }
        const result = await runtime.execute(toolKey, body?.arguments || {}, {
          accountId,
          agentRunId: body?.agent_run_id || null,
          conversationId: body?.conversation_id || null,
          callIndex: body?.call_index,
          sourceClient: credential ? "sdk-api-key" : action === "agent_execute" ? "local-studio-agent" : "local-studio",
        });
        return json({ ok: true, tool_key: toolKey, result });
      } catch (error) {
        const code = String(error?.code || error?.message || "plugin_tool_error");
        const status = code === "AGENTSAM_TOOL_NOT_APPROVED" || code.startsWith("approval_") ? 409 : code === "AGENTSAM_TOOL_NOT_AUTHORIZED" ? 403 : code.includes("not_found") ? 404 : 400;
        return json({ ok: false, error: code.slice(0, 160), ...(error?.approvalId?{approval_id:error.approvalId,
          instructions:code==="approval_required"?"Approve this exact action in AgentSam Approvals, then retry with approval_id.":undefined}: {}) }, status);
      }
    }

    // AgentSam SDK account context is served by Local Studio itself. The
    // shared Identity package validates native auth_sessions and aak_* account
    // credentials; this route does not proxy through the InnerAnimalMedia API.
    if (url.pathname === "/api/sdk/sessions" || url.pathname.startsWith("/api/sdk/sessions/")) {
      const actor = await sessionUser();
      const requestedAccount = request.headers.get(WORKFLOW_ACCOUNT_HEADER);
      // Existing API-key scope authorizes metadata submission, not account-wide
      // history browsing or management. Those require an interactive account session.
      const account = actor
        ? await resolveStudioAccountIdForUser(env.DB,actor,requestedAccount || '')
        : request.method === "POST" && url.pathname === "/api/sdk/sessions"
          ? await resolveStudioGoalsCliAccount(request,env,{requiredScope:"models.invoke"})
          : null;
      if (!account || (requestedAccount && requestedAccount !== account)) return json({ok:false,error:"Sign in to the account that owns this session."},403);
      return handleSdkSessionSync(request,env,account);
    }
    if (url.pathname === "/api/sdk/context") {
      return handleSdkContextRequest(request, env, {
        resolveSessionContext: () => sessionContext(),
        resolveSessionUser: async () => (await sessionContext())?.user ?? null,
        resolveAccountIdForUser: (db, userId, selected) => resolveStudioAccountIdForUser(db, userId, selected),
      });
    }
    if (url.pathname === "/api/sdk/provider-credentials/resolve") {
      return handleSdkProviderCredentialRequest(request, env, {
        resolveSessionUser: async () => (await sessionContext())?.user ?? null,
        resolveAccountIdForUser: sessionAccount,
        authorizeSession: async (accountId,actorId)=>(await credentialAdminAccess(env.DB,accountId,actorId)).can_view,
      });
    }

    if (!isVault && url.pathname !== "/health") {
      // Nitro chat binds the selected account, regardless of client surface.
      // Inventory is authorized independently by its Worker-owned routes below.
      if (url.pathname === "/api/chat" && request.method === "POST") {
        const sid = await sessionUser();
        const sessionAccountId = sid ? await sessionAccount() : null;
        if (sid && !sessionAccountId) {
          return json({ ok: false, error: "account_membership_unavailable" }, 403, vaultCors(request));
        }
        let cliAccountId = null;
        if (!sid) {
          try { cliAccountId = await resolveStudioGoalsCliAccount(request, env, { requiredScope: "models.invoke" }); } catch { cliAccountId = null; }
        }
        const bridgeGate = sid || cliAccountId
          ? { ok: false }
          : await requireStudioBridgeKey(request, env, {
              requiredScope: "models.invoke",
            });
        const bridgeAccountId = bridgeGate.ok ? bridgeGate.accountId || null : null;
        const decision = decideChatIdentity({
          sessionUserId: sessionAccountId || cliAccountId || bridgeAccountId,
          bridgeOk: bridgeGate.ok,
          headerUserId: request.headers.get("x-user-id"),
        });
        if (decision.action === "deny") {
          return json({ ok: false, error: decision.error }, decision.status, vaultCors(request));
        }
        if (decision.action === "bind") {
          const bound = bindSessionUser(request, decision.userId);
          if (!bound) return json({ ok: false, error: "identity_bind_failed" }, 500, vaultCors(request));
          request = bound;
        }
      }

      if (!isLlmInventory) {
        return withStudioWorkerBindings(env, () => nitroWorker.fetch(request, env, context));
      }
      // Inventory is served by the authenticated Worker owner below. Delegating
      // first to Nitro loses the host binding and can report zero models even
      // when AGENTSAM_WAI and the user's saved vault credentials are present.
    }

    const headers = isVault || isLlmInventory ? vaultCors(request) : {};

    if (isVault && request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers });
    }
    if (isLlmInventory && request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers });
    }

    // Public liveness only — no DB/vault/OAuth diagnostics.
    if (url.pathname === "/health") {
      const versionMetadata = env.CF_VERSION_METADATA || {};
      return json({
        ok: true,
        app: APP.id,
        worker: "agentsam-sdk",
        version: APP.version || null,
        git_sha: versionMetadata.tag || null,
        deployment_id: versionMetadata.id || null,
      }, 200);
    }

    // PATCH /api/llm/inventory: account-owned model visibility preference.
    // Browser sessions and scoped AgentSam CLI bearer keys resolve to the owning account.
    if (isLlmInventory && request.method === "PATCH") {
      const sid = await sessionUser();
      let cliAccountId = null;
      if (!sid) {
        try { cliAccountId = await resolveStudioGoalsCliAccount(request, env, { requiredScope: "models.visibility.write" }); } catch { cliAccountId = null; }
      }
      const gate = sid || cliAccountId ? { ok: false } : await requireStudioBridgeKey(request, env, { requiredScope: "models.visibility.write" });
      if (!gate.ok && !sid && !cliAccountId) return json({ ok: false, error: gate.error || "unauthorized" }, gate.status || 401, headers);
      const accountId = sid
        ? await sessionAccount()
        : cliAccountId || (gate.ok ? (gate.accountId || request.headers.get("x-user-id") || "").trim() : "");
      if (sid && !accountId) return json({ ok: false, error: "account_membership_unavailable" }, 403, headers);
      if (!accountId || accountId.length < 3) {
        return json({ ok: false, error: "account_id_required" }, 400, headers);
      }
      try {
        const res = await handleLlmModelPreference(env, accountId, request);
        Object.entries(headers).forEach(([k, v]) => res.headers.set(k, v));
        return res;
      } catch (err) {
        console.error("model_preference_update_failed", String(err));
        return json({ ok: false, error: "model_preference_update_failed" }, 500, headers);
      }
    }

    // GET /api/llm/inventory: browser session, scoped AgentSam CLI bearer key, or bridge.
    if (isLlmInventory && request.method === "GET") {
      const sid = await sessionUser();
      let cliAccountId = null;
      if (!sid) {
        try { cliAccountId = await resolveStudioGoalsCliAccount(request, env, { requiredScope: "models.list" }); } catch { cliAccountId = null; }
      }
      const gate = sid || cliAccountId ? { ok: false } : await requireStudioBridgeKey(request, env, { requiredScope: "models.list" });
      if (!gate.ok && !sid && !cliAccountId) return json({ ok: false, error: gate.error || "unauthorized" }, gate.status || 401, headers);
      const accountId = sid
        ? await sessionAccount()
        : cliAccountId || (gate.ok ? (gate.accountId || request.headers.get("x-user-id") || "").trim() : "");
      if (sid && !accountId) return json({ ok: false, error: "account_membership_unavailable" }, 403, headers);
      if (!accountId || accountId.length < 3) {
        return json({ ok: false, error: "account_id_required" }, 400, headers);
      }
      try {
        const res = await handleLlmInventory(env, accountId, request);
        Object.entries(headers).forEach(([k, v]) => res.headers.set(k, v));
        return res;
      } catch (err) {
        console.error("studio_vault_error", String(err));
        return json({ ok: false, error: "internal_error", detail: String(err).slice(0, 200) }, 500, headers);
      }
    }

    // Vault + credential provisioning is authorized by an interactive user
    // session or the trusted platform bridge. Resolve the canonical account
    // separately from the authenticated user principal; never store auth_users.id
    // in agentsam_api_credentials.account_id. Session identity always wins over
    // a bridge-supplied X-User-Id.
    const sessionId = await sessionUser();
    const gate = await requireStudioBridgeKey(request, env, { allowServiceCredential: false });
    if (!sessionId && !gate.ok) {
      return json({ ok: false, error: gate.error }, gate.status, headers);
    }

    const headerUser = (request.headers.get("x-user-id") || "").trim();
    const actorId = sessionId || (gate.ok ? headerUser : "");
    const userId = sessionId
      ? await sessionAccount()
      : gate.ok
        ? gate.accountId || (headerUser ? await resolveStudioAccountIdForUser(env.DB, headerUser) : null)
        : null;
    if (!userId || userId.length < 3) {
      return json({ ok: false, error: "authenticated_account_required" }, 401, headers);
    }

    try {
      const vaultManagement = /^(?:\/api\/vault\/(?:secrets(?:\/|$)|diagnostics$|kms\/provision$|providers\/|unwrap$))/.test(url.pathname);
      if (vaultManagement) {
        headers["cache-control"]="no-store";
        const access=await credentialAdminAccess(env.DB,userId,actorId);
        if (!access.can_view) return json({ok:false,error:"vault_admin_required"},403,headers);
        if (request.method !== "GET") {
          const origin=request.headers.get("origin");
          if (origin && origin!==url.origin) return json({ok:false,error:"origin_not_allowed"},403,headers);
        }
      }
      // The same D1 service registry that authorizes key creation drives
      // the Settings provider picker. No parallel hardcoded provider list.
      // Read-only integrity report for this account's own rows. Classification only: no
      // plaintext, ciphertext, keys or provider validity. Never rewrites a row.
      if (url.pathname === "/api/vault/diagnostics" && request.method === "GET") {
        const { results } = await env.DB.prepare(
          `SELECT id, secret_name, service_name, secret_value_encrypted, metadata_json, is_active, expires_at
           FROM user_secrets WHERE account_id = ? ORDER BY service_name, created_at LIMIT 500`,
        ).bind(userId).all();
        const items = [];
        for (const row of results || []) {
          const verdict = await classifyVaultRow(env, row, `${userId}:${row.service_name}:${row.secret_name}`);
          items.push({
            id: row.id,
            service_name: row.service_name,
            secret_name: row.secret_name,
            is_active: row.is_active === 1,
            ...verdict,
          });
        }
        return json({
          ok: true,
          account_id: userId,
          provider_validity: "not_checked",
          summary: summarizeVaultReport(items),
          items,
        }, 200, headers);
      }

      if (url.pathname === "/api/vault/services" && request.method === "GET") {
        const rows = await env.DB.prepare(
          "SELECT service_name, label, kind, metadata_json, updated_at FROM agentsam_service_registry ORDER BY label, service_name"
        ).all();
        // Explicit inventory view includes all registry entries but must not
        // imply credential eligibility or account connection status.
        const allInventory = url.searchParams.get("inventory") === "all";
        const services = (rows.results || []).flatMap(row => {
          let metadata = {};
          try { metadata=JSON.parse(String(row.metadata_json || "{}")); } catch {}
          const visible=metadata.internal!==true && metadata.credential_storage!=="none";
          const eligible=visible && metadata.credential_storage!=="agentsam_api_credentials"
            && metadata.credential_kind!=="agentsam_api_credential";
          if (!allInventory && !visible) return [];
          if (!allInventory) return [row];
          // Do not expose arbitrary service metadata in the public inventory projection.
          const safeMetadata = Object.fromEntries(["internal","credential_storage","credential_kind","canonical_service_name","legacy_alias","service_role"]
            .filter(k=>typeof metadata[k]==="string" || typeof metadata[k]==="boolean").map(k=>[k,metadata[k]]));
          return [{...row,metadata_json:JSON.stringify(safeMetadata),credential_eligible:eligible}];
        });
        return json({ ok: true, services, can_manage: false }, 200, headers);
      }

      // Explicit provisioning; no auto-mint or user-selected account/key.
      if (url.pathname === "/api/vault/kms/provision" && request.method === "POST") {
        try {
          const result = await provisionCanaryCustody(env, userId);
          return json({ok:true, receipt_id:result.receiptId}, 200, {...headers,"cache-control":"no-store"});
        } catch (error) {
          const code = error?.code || 'vault_kms_unavailable';
          return json({ok:false,error:code}, code === 'vault_kms_profile_unavailable' ? 404 : code === 'vault_kms_authority_denied' ? 403 : 503, {...headers,"cache-control":"no-store"});
        }
      }

      if (url.pathname === "/api/vault/secrets" && request.method === "GET") {
        const res = await handleList(env, userId);
        Object.entries(headers).forEach(([k, v]) => res.headers.set(k, v));
        return res;
      }

      if (url.pathname === "/api/vault/secrets" && request.method === "POST") {
        const body = await request.json().catch(() => ({}));
        const res = await handleCreate(env, userId, body);
        Object.entries(headers).forEach(([k, v]) => res.headers.set(k, v));
        return res;
      }

      // Management is an administrative authority, not a data-plane API-key scope.
      // Reject explicitly presented minted bearer credentials even if a session
      // cookie also accompanies the request. A platform bridge must identify a
      // real authorized issuing actor; it cannot borrow arbitrary account access.
      const credentialAdminRoute = url.pathname === "/api/vault/credentials" || url.pathname.startsWith("/api/vault/credentials/");
      if (credentialAdminRoute) {
        const auth = request.headers.get("authorization") || "";
        const bridge = request.headers.get("x-bridge-key") || "";
        if (/^Bearer\s+(?:aak_|brk_)/i.test(auth.trim()) || /^(?:aak_|brk_)/i.test(bridge.trim())) {
          return json({ok:false,error:"credential_admin_session_required"},403,{...headers,"cache-control":"no-store"});
        }
        headers["cache-control"] = "no-store";
        const access = await credentialAdminAccess(env.DB, userId, actorId);
        if (url.pathname === "/api/vault/credentials/access" && request.method === "GET") return json({ok:true,access},200,headers);
        if (!access.can_view) return json({ok:false,error:"credential_admin_required"},403,headers);
        if (request.method !== "GET") {
          const origin=request.headers.get("origin");
          if (origin && origin!==url.origin) return json({ok:false,error:"origin_not_allowed"},403,headers);
          if (request.method === "POST" && url.pathname === "/api/vault/credentials") {
            const blocked = assertMutationGuards(request); if (blocked) return blocked;
          }
        }
        if (url.pathname === "/api/vault/credentials/subjects" && request.method === "GET") {
          return json({ok:true,subjects:await credentialSubjects(env.DB,userId)},200,headers);
        }
      }

      if (url.pathname === "/api/vault/credentials" && request.method === "GET") {
        const credentials = await listStudioCredentials(env, userId);
        let withUsage;
        try { withUsage=await credentialUsage(env.DB,userId,credentials); }
        catch { withUsage=credentials.map(c=>({...c,monthly_spend_usd:null,usage:{status:"unavailable",reason:"credential_usage_unavailable"}})); }
        return json({ ok: true, count: credentials.length, credentials:withUsage }, 200, headers);
      }

      if (url.pathname === "/api/vault/credentials" && request.method === "POST") {
        const body = await request.json().catch(() => ({}));
        const rawKind = String(body.kind || body.owner || "account").trim().toLowerCase();
        if (!['account', 'service'].includes(rawKind)) {
          return json({ ok: false, error: "credential_kind_invalid" }, 400, headers);
        }
        const kind = rawKind;
        let expiresAtUnix;
        try { expiresAtUnix = credentialExpiration(body); }
        catch { return json({ok:false,error:"credential_expiration_invalid"},400,headers); }
        if (expiresAtUnix===null && !(await credentialAdminAccess(env.DB,userId,actorId)).can_issue_permanent) {
          return json({ok:false,error:"credential_permanent_requires_owner"},403,headers);
        }
        if (["monthly_spend_usd","monthly_spend_limit_usd","max_cost_per_call_usd","max_cost_per_session_usd","spending_policy"].some(key=>Object.hasOwn(body,key))) {
          return json({ok:false,error:"credential_spend_controls_unsupported"},422,headers);
        }
        if (kind === "service" && !(body.subject_type || body.subjectType) ) {
          return json({ok:false,error:"credential_subject_type_required"},400,headers);
        }
        let minted;
        try {
          minted = await mintStudioCredential(env, {
            accountId: userId,
            kind,
            name: body.name || body.label || "",
            clientType: body.client_type || body.clientType,
            subjectType: body.subject_type || body.subjectType,
            subjectId: body.subject_id || body.subjectId,
            expiresAtUnix,
            scopes: Array.isArray(body.scopes) ? body.scopes : undefined,
            permissions: body.permissions || (Array.isArray(body.scopes) && body.scopes.length ? "custom" : "read-only"),
            delegationMaxTtlSeconds: body.delegation_max_ttl_seconds,
            mintedBy: actorId || STUDIO_VAULT_ACTOR,
          });
        } catch (error) {
          const message = String(error && error.message ? error.message : error);
          if (/^(scopes_required|kms_exact_scopes_required|kms_account_subject_required|unknown_scopes:|no_read_only_capabilities|service_wildcard_forbidden|credential_kind_invalid|credential_client_type_invalid|credential_subject_type_invalid|credential_subject_id_required|credential_subject_account_mismatch|credential_subject_not_found|account_credential_subject_must_be_account|delegation_requires_service_credential|delegation_ttl_invalid)/.test(message)) {
            return json({ ok: false, error: message.split(":")[0], detail: message }, 400, headers);
          }
          throw error;
        }
        return json(
          {
            ok: true,
            credential: {
              id: minted.id,
              account_id: minted.account_id,
              name: minted.name,
              kind: minted.kind,
              authority_type: minted.authority_type,
              env: minted.env,
              prefix: minted.prefix,
              client_type: minted.client_type,
              subject_type: minted.subject_type,
              subject_id: minted.subject_id,
              minted_by: minted.minted_by,
              rotated_from: minted.rotated_from,
              created_at_unix: minted.created_at_unix,
              expires_at_unix: minted.expires_at_unix,
              scopes: minted.scopes,
            },
            secret_once: minted.secret_once,
            env: minted.env,
          },
          200,
          headers,
        );
      }

      if (url.pathname === "/api/vault/credentials/capabilities" && request.method === "GET") {
        const { results } = await env.DB.prepare(
          "SELECT capability_key, domain, verb, description, is_mutating FROM agentsam_capabilities WHERE is_active = 1 ORDER BY domain, verb",
        ).all();
        // The active capability registry is the single scope catalog for both
        // delegated and service credentials. Service keys still require explicit
        // scopes and cannot receive the account wildcard.
        const capabilities = (results || []).map((item) => ({ ...item, service_supported: true }));
        return json({ ok: true, capabilities }, 200, headers);
      }

      const rotatePrefix = "/api/vault/credentials/";
      const rotateSuffix = "/rotate";
      const rotateId = url.pathname.startsWith(rotatePrefix) && url.pathname.endsWith(rotateSuffix)
        ? url.pathname.slice(rotatePrefix.length, -rotateSuffix.length)
        : "";
      if (rotateId && !rotateId.includes("/") && request.method === "POST") {
        try {
          const minted = await rotateStudioCredential(env, {
            accountId: userId,
            credentialId: decodeURIComponent(rotateId),
            mintedBy: actorId || STUDIO_VAULT_ACTOR,
            preservePrevious: true,
          });
          return json({
            ok: true,
            credential: {
              id: minted.id,
              account_id: minted.account_id,
              name: minted.name,
              kind: minted.kind,
              authority_type: minted.authority_type,
              env: minted.env,
              prefix: minted.prefix,
              client_type: minted.client_type,
              subject_type: minted.subject_type,
              subject_id: minted.subject_id,
              minted_by: minted.minted_by,
              rotated_from: minted.rotated_from,
              created_at_unix: minted.created_at_unix,
              expires_at_unix: minted.expires_at_unix,
              scopes: minted.scopes,
            },
            secret_once: minted.secret_once,
            env: minted.env,
            previous_revoked: false,
          }, 200, headers);
        } catch (error) {
          const message = String(error && error.message ? error.message : error);
          const status = message === "credential_not_found" ? 404 : message === "credential_expired" ? 409 : 400;
          return json({ ok: false, error: message.split(":")[0], detail: message }, status, headers);
        }
      }

      const delCred = url.pathname.match(/^\/api\/vault\/credentials\/([^/]+)$/);
      if (delCred && request.method === "DELETE") {
        const result = await revokeStudioCredential(env, {
          accountId: userId,
          credentialId: decodeURIComponent(delCred[1]),
        });
        return json({ ok: result.ok, revoked_at_unix: result.revoked_at_unix }, result.ok ? 200 : 404, headers);
      }

      const providerConnection = url.pathname.match(/^\/api\/vault\/providers\/([^/]+)\/connection$/);
      if (providerConnection && request.method === "POST") {
        const body = await request.json().catch(() => ({}));
        const res = await handleSetProviderConnection(env, userId, decodeURIComponent(providerConnection[1]), body);
        Object.entries(headers).forEach(([k, v]) => res.headers.set(k, v));
        return res;
      }

      if (url.pathname === "/api/vault/unwrap" && request.method === "POST") {
        // The legacy endpoint is only for an authenticated native client
        // pulling a secret directly into OS storage, never browser JS.
        const nativeBearer = sessionId && /^Bearer\s+\S+$/i.test(request.headers.get("authorization") || "")
          && !request.headers.get("cookie") && !request.headers.get("origin")
          && !request.headers.get("sec-fetch-site") && request.headers.get("x-agentsam-native-client")==="1";
        if (!nativeBearer) return json({ok:false,error:"vault_native_client_required"},403,headers);
        const body = await request.json().catch(() => ({}));
        const res = await handleUnwrap(env, userId, body);
        Object.entries(headers).forEach(([k, v]) => res.headers.set(k, v));
        return res;
      }

      const testSecret = url.pathname.match(/^\/api\/vault\/secrets\/([^/]+)\/test$/);
      if (testSecret && request.method === "POST") {
        const res = await handleTestProviderSecret(env, userId, decodeURIComponent(testSecret[1]));
        Object.entries(headers).forEach(([k, v]) => res.headers.set(k, v));
        return res;
      }

      const del = url.pathname.match(/^\/api\/vault\/secrets\/([^/]+)$/);
      if (del && request.method === "DELETE") {
        const res = await handleDelete(env, userId, decodeURIComponent(del[1]));
        Object.entries(headers).forEach(([k, v]) => res.headers.set(k, v));
        return res;
      }

      return json({ ok: false, error: "not_found" }, 404, headers);
    } catch (err) {
      console.error("studio_vault_error", typeof err?.code==="string" ? err.code.slice(0,100) : "vault_operation_failed");
      return json({ ok: false, error: "internal_error" }, 500, {...headers,"cache-control":"no-store"});
    }
  },
};
