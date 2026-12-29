import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const appRoot = resolve(import.meta.dirname, "..");
const repoRoot = resolve(appRoot, "..", "..");
// tauri.conf.json is generated, not tracked: make sure it exists before reading it.
spawnSync(process.execPath, [join(repoRoot, "packages/agentsam-desktop-shell/scripts/ensure-tauri-conf.mjs")], { cwd: repoRoot });
const desktopDist = join(appRoot, "desktop-dist");

function read(path) {
  return readFileSync(path, "utf8");
}

function walkJs(root) {
  const out = [];
  for (const name of readdirSync(root)) {
    const path = join(root, name);
    const stat = statSync(path);
    if (stat.isDirectory()) out.push(...walkJs(path));
    else if (path.endsWith(".js")) out.push(path);
  }
  return out;
}

const source = {
  portal: read(join(appRoot, "frontend/src/components/desktop/DesktopIdentityPortal.tsx")),
  auth: read(join(appRoot, "frontend/src/lib/desktop/native-auth.ts")),
  tauri: read(join(appRoot, "frontend/src/lib/desktop/tauri.ts")),
  rust: read(join(repoRoot, "packages/agentsam-desktop-shell/src-tauri/src/commands/local_identity.rs")),
  googleDesktopRust: read(join(repoRoot, "packages/agentsam-desktop-shell/src-tauri/src/commands/google_desktop_identity.rs")),
  googleDesktopWorker: read(join(repoRoot, "packages/identity/src/oauth/goaude.js")),
  deepLink: read(join(repoRoot, "packages/agentsam-desktop-shell/src-tauri/src/commands/deep_link.rs")),
  keychain: read(join(repoRoot, "packages/agentsam-desktop-shell/src-tauri/src/commands/keychain.rs")),
  config: read(join(repoRoot, "packages/agentsam-desktop-shell/src-tauri/tauri.conf.json")),
};

const googleAccountWorker = source.googleDesktopWorker.slice(
  source.googleDesktopWorker.indexOf("export const GOOGLE_DESKTOP_LOGIN_EXCHANGE_PATH"),
);

const failures = [];
function requireSource(condition, reason) {
  if (!condition) failures.push(reason);
}

requireSource(!source.portal.includes("<iframe"), "desktop_identity_iframe_present");
requireSource(!source.portal.includes("/auth/login.html?desktop=1"), "legacy_desktop_login_path_present");
requireSource(source.auth.includes("agentsamstudio://auth/callback"), "native_callback_scheme_missing");
requireSource(source.auth.includes('op: "native_exchange"'), "native_exchange_client_missing");
requireSource(source.tauri.includes('invoke("identity_pending_set"'), "pkce_pending_set_command_missing");
requireSource(source.tauri.includes('invoke("identity_pending_get"'), "pkce_pending_get_command_missing");
requireSource(source.tauri.includes('invoke("identity_pending_delete"'), "pkce_pending_delete_command_missing");
requireSource(source.keychain.includes("IdentityPendingState"), "pkce_pending_process_state_missing");
requireSource(!source.keychain.includes('"identity_native_oauth_pending"'), "pkce_pending_still_in_keychain");
requireSource(source.auth.includes("openExternalUrl"), "system_browser_open_missing");
requireSource(source.auth.includes("listenDeepLinks"), "frontend_deep_link_listener_missing");
requireSource(source.tauri.includes('invoke("take_pending_deep_links"'), "native_deep_link_drain_missing");
requireSource(source.deepLink.includes("DeepLinkState"), "native_deep_link_state_missing");
requireSource(source.deepLink.includes("take_pending_deep_links"), "native_deep_link_command_missing");
requireSource(source.auth.includes('provider === "google"'), "google_desktop_branch_missing");
requireSource(source.auth.includes("google_desktop_identity_login"), "google_desktop_command_missing");
requireSource(source.auth.includes("google_desktop_native_flow_required"), "google_web_native_fail_closed_missing");
requireSource(source.googleDesktopRust.includes("google_agent_desktop_client_id"), "google_agent_desktop_public_config_missing");
requireSource(source.googleDesktopRust.includes("openid email profile"), "google_desktop_identity_scopes_missing");
requireSource(!source.googleDesktopRust.includes("https://oauth2.googleapis.com/token"), "google_desktop_direct_token_exchange_present");
requireSource(!source.googleDesktopRust.includes("google_token_exchange_form"), "google_desktop_duplicate_token_exchange_present");
requireSource(source.googleDesktopRust.includes('"code_verifier": verifier'), "google_desktop_pkce_forward_missing");
requireSource(source.portal.includes("Continue with Google"), "google_provider_removed");
requireSource(source.portal.includes("Continue with GitHub"), "github_provider_removed");
requireSource(source.portal.includes("Continue with Cloudflare"), "cloudflare_provider_removed");
requireSource(source.portal.includes("Continue with Inner Animal Media"), "iam_provider_removed");
requireSource(source.portal.includes("loadNativeProviderAvailability"), "desktop_provider_readiness_not_wired");
requireSource(source.rust.includes('"/api/public-config"'), "identity_public_config_route_missing");
requireSource(source.portal.includes("portalToBody"), "desktop_account_dialog_body_portal_missing");
requireSource(source.googleDesktopRust.includes("/api/oauth/google/desktop-login-exchange"), "google_desktop_identity_exchange_missing");
requireSource(source.googleDesktopWorker.includes("GOOGLE_AGENT_DESKTOP_CLIENT_ID"), "google_agent_desktop_worker_client_gate_missing");
requireSource(source.googleDesktopWorker.includes("sessionType: SESSION_TYPES.DESKTOP"), "google_desktop_session_type_missing");
requireSource(googleAccountWorker.includes("desktop_public_pkce_native_exchange"), "google_desktop_native_session_handoff_missing");
requireSource(source.googleDesktopWorker.includes("GOOGLE_AGENT_DESKTOP_CLIENT_SECRET"), "google_agent_desktop_provider_secret_support_missing");
requireSource(googleAccountWorker.includes("code_verifier"), "google_desktop_worker_pkce_exchange_missing");
requireSource(googleAccountWorker.includes("exchangeGoogleAuthorizationCode"), "google_desktop_worker_token_exchange_missing");
requireSource(source.rust.includes('"/api/oauth/native/exchange"'), "native_exchange_rust_route_missing");
requireSource(source.deepLink.includes('"agentsam://deep-link"'), "rust_deep_link_emit_missing");
requireSource(source.config.includes('"agentsamstudio"'), "deep_link_registration_missing");

if (!existsSync(desktopDist)) {
  failures.push("desktop_dist_missing");
} else {
  const jsFiles = walkJs(desktopDist);
  const bundle = jsFiles.map(read).join("\n");
  requireSource(bundle.includes("agentsamstudio://auth/callback"), "built_native_callback_missing");
  requireSource(bundle.includes("native_exchange"), "built_native_exchange_missing");
  requireSource(bundle.includes("identity_pending_set"), "built_pkce_pending_set_missing");
  requireSource(bundle.includes("identity_pending_get"), "built_pkce_pending_get_missing");
  requireSource(bundle.includes("identity_pending_delete"), "built_pkce_pending_delete_missing");
  requireSource(bundle.includes("google_desktop_identity_login"), "built_google_desktop_command_missing");
  requireSource(bundle.includes("google_desktop_native_flow_required"), "built_google_web_native_fail_closed_missing");
  requireSource(!bundle.includes("/auth/login.html?desktop=1"), "built_legacy_desktop_iframe_path_present");
}

if (failures.length) {
  console.error("[desktop-auth-smoke] FAIL", failures.join(", "));
  process.exit(4);
}

console.log("[desktop-auth-smoke] PASS");
console.log("[desktop-auth-smoke] Google Desktop PKCE + native handoff providers + secure AgentSam session contract present");
