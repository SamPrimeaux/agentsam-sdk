// Authenticated smoke proof uses a dedicated browser session, never a bridge key.
import { mkdtempSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";

export function browserAuthConfig(url, env = {}) {
  const target = new URL(url);
  const state = env.BROWSER_SMOKE_AUTH_STATE;
  const accountId = env.BROWSER_SMOKE_EXPECTED_ACCOUNT_ID;
  const readyText = env.BROWSER_SMOKE_READY_TEXT;
  const remoteAdmin = !["localhost", "127.0.0.1", "[::1]"].includes(target.hostname)
    && /^\/admin(?:\/|$)/.test(target.pathname);
  if (!state && !accountId && !readyText && !remoteAdmin) return null;
  if (!state || !accountId || !readyText) throw new Error("authenticated_smoke_configuration_required");
  if (target.protocol !== "https:" || target.username || target.password || target.search || target.hash) {
    throw new Error("authenticated_smoke_requires_https_route");
  }
  if (!/^[A-Za-z0-9_-]+\.json$/.test(state) || !/^[A-Za-z0-9_-]{4,128}$/.test(accountId)
      || readyText.length > 160 || !readyText.trim()) throw new Error("authenticated_smoke_configuration_invalid");
  return { state, accountId, readyText, origin: target.origin, pathname: target.pathname };
}

export function scopeBrowserStorage(state, origin) {
  const { hostname } = new URL(origin);
  if (!Array.isArray(state?.cookies) || !Array.isArray(state?.origins)) throw new Error("authenticated_smoke_state_invalid");
  // A dedicated account state must not carry unrelated provider sessions.
  const cookies = state.cookies.filter(c => {
    const domain = String(c?.domain || "").replace(/^\./, "");
    return domain && (hostname === domain || hostname.endsWith("." + domain));
  });
  if (!cookies.length) throw new Error("authenticated_smoke_cookie_missing");
  return { cookies, origins: state.origins.filter(o => o?.origin === origin) };
}

function privateQaRoot() {
  const root = join(homedir(), ".agentsam", "browser-qa");
  const directory = realpathSync(root);
  const stats = statSync(directory);
  if (directory !== root || !stats.isDirectory() || (stats.mode & 0o077) !== 0
      || (typeof process.getuid === "function" && stats.uid !== process.getuid())) throw new Error();
  return directory;
}

export function loadBrowserStorage(config) {
  // Only a private state file in the operator-owned QA directory may be read.
  try {
    const directory = privateQaRoot();
    const expected = join(directory, config.state);
    const file = realpathSync(expected);
    const stats = statSync(file);
    if (file !== expected || !file.startsWith(directory + sep) || !stats.isFile() || (stats.mode & 0o077) !== 0
        || (typeof process.getuid === "function" && stats.uid !== process.getuid()) || stats.size > 1024 * 1024) throw new Error();
    return scopeBrowserStorage(JSON.parse(readFileSync(file, "utf8")), config.origin);
  } catch {
    throw new Error("authenticated_smoke_private_state_unavailable");
  }
}

export function createPrivateProofDirectory() {
  // Unique 0700 directory prevents cross-run overwrite and public proof artifacts.
  try { return mkdtempSync(join(privateQaRoot(), "proof-")); }
  catch { throw new Error("authenticated_smoke_private_proof_directory_unavailable"); }
}

export function assertBrowserContext(body, expectedAccount) {
  if (body?.ok !== true || body.authenticated !== true
      || body.auth_type !== "local_studio_session" || !body.session?.id
      || body.account_id !== expectedAccount || body.session.account_id !== expectedAccount) {
    throw new Error("authenticated_smoke_account_or_session_mismatch");
  }
}

export async function verifyBrowserSession(page, config, timeoutMs) {
  let response;
  try {
    response = await page.request.get(new URL("/api/sdk/context", config.origin).href, {
      maxRedirects: 0, timeout: timeoutMs,
      headers: { accept: "application/json" },
    });
    if (response.status() !== 200) throw new Error("authenticated_smoke_context_denied");
    assertBrowserContext(await response.json(), config.accountId);
  } catch {
    // Never serialize the response payload, session IDs, credentials or request headers.
    throw new Error("authenticated_smoke_session_not_verified");
  } finally {
    await response?.dispose();
  }
}

export function assertDashboardRoute(actualUrl, config) {
  const current = new URL(actualUrl);
  if (current.origin !== config.origin || current.pathname !== config.pathname) {
    throw new Error("authenticated_smoke_unexpected_route");
  }
}

// Terminal output is retained by the remote runtime. Keep account IDs, page
// titles, body fingerprints and private screenshot paths in the private verdict.
export function publicBrowserProof(verdict) {
  return { authenticated: true, viewports: Object.fromEntries(
    Object.entries(verdict.viewports || {}).map(([name, value]) => [name, {
      status: value.status, sessionVerified: value.authenticationProof?.sessionVerified === true,
      ready: value.authenticationProof?.ready === true,
      horizontalOverflow: value.horizontalOverflow,
      consoleErrorCount: value.consoleErrors?.length || 0,
      pageErrorCount: value.pageErrors?.length || 0,
    }]),
  ), divergesFromBaseline: verdict.divergesFromBaseline === true };
}
