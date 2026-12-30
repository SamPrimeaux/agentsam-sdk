/**
 * RFC 8252 native-app OAuth for AgentSam CLI.
 *
 * The CLI is a public PKCE client of canonical IAM. It does not reuse the
 * confidential hosted-web client or ship an IAM client secret.
 */
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { resolveIamIssuer } from '../../packages/identity/src/contracts/auth-config.js';
import { resolveLocalStudioHostOrigin } from './app-authority.js';

const require = createRequire(import.meta.url);
const AGENTSAM_SDK_VERSION = String(require('../../package.json').version || 'unknown');
import { promptToOpenUrl } from './open-url.js';
import {
  isBrowserSessionExpired,
  readAccountSession,
  resolveAccountApiKey,
  saveAccountSession,
} from './account-session.js';

export const AGENTSAM_OAUTH_SCOPE = 'openid iam:profile';
export const AGENTSAM_OAUTH_CALLBACK_PATH = '/callback';
/** First-party public OAuth client used by the AgentSam CLI. */
export const DEFAULT_AGENTSAM_IAM_CLIENT_ID = 'iam_cli_agentsam';
/** Separate OAuth client retained for resource-scoped MCP grants. */
export const DEFAULT_AGENTSAM_MCP_OAUTH_CLIENT_ID = 'iam_cli_agentsam';

function clean(value) { return value == null ? '' : String(value).trim(); }
function base64url(value) {
  return Buffer.from(value).toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}
function randomUrlSafe(bytes = 32, randomBytesImpl = randomBytes) {
  return base64url(randomBytesImpl(bytes));
}
function oauthErrorMessage(body, status) {
  const code = clean(body?.error);
  const description = clean(body?.error_description || body?.message);
  if (code && description) return `${code}: ${description}`;
  return code || description || `OAuth token HTTP ${status}`;
}

/**
 * Resolve the public native IAM OAuth client for the CLI.
 * IAM_CLIENT_ID belongs to hosted/confidential app surfaces and is intentionally ignored.
 * @returns {{ clientId: string, error: null } | { clientId: string, error: string }}
 */
export function resolveIamClientId(options = {}) {
  const env = options.env || process.env;
  const clientId = clean(options.clientId)
    || (options.resource
      ? clean(env.AGENTSAM_MCP_OAUTH_CLIENT_ID) || DEFAULT_AGENTSAM_MCP_OAUTH_CLIENT_ID
      : clean(env.AGENTSAM_NATIVE_OAUTH_CLIENT_ID) || DEFAULT_AGENTSAM_IAM_CLIENT_ID);
  if (!clientId) {
    return { error: 'iam_oauth_not_configured', clientId: '' };
  }
  return { clientId, error: null };
}

export function createPkcePair(options = {}) {
  const verifier = randomUrlSafe(32, options.randomBytesImpl || randomBytes);
  const challenge = base64url(createHash('sha256').update(verifier, 'ascii').digest());
  return Object.freeze({ verifier, challenge, method: 'S256' });
}

export function buildNativeAuthorizationUrl(options = {}) {
  const env = options.env || process.env;
  const issuer = resolveIamIssuer(env, options.issuer || '');
  const resolved = resolveIamClientId(options);
  if (resolved.error) {
    const err = new Error(resolved.error);
    err.code = resolved.error;
    throw err;
  }
  const clientId = resolved.clientId;
  const redirectUri = clean(options.redirectUri);
  const state = clean(options.state);
  const codeChallenge = clean(options.codeChallenge);
  const scope = clean(options.scope ?? AGENTSAM_OAUTH_SCOPE);
  if (!redirectUri || !state || !codeChallenge) throw new Error('oauth_authorization_parameters_required');

  const url = new URL('/api/oauth/authorize', `${issuer}/`);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('state', state);
  if (scope) url.searchParams.set('scope', scope);
  if (options.resource) {
    const resource = new URL(options.resource);
    if (resource.protocol !== 'https:') throw new Error('oauth_resource_must_be_https');
    url.searchParams.set('resource', resource.toString());
  }
  return url.toString();
}

/** Wrap a network failure so the underlying cause (DNS, TLS, reset, timeout) is visible. */
export function describeNetworkError(error, target = '') {
  const cause = error?.cause?.code || error?.cause?.message || '';
  const what = error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'timed out' : (error?.message || 'network error');
  const wrapped = new Error(`Could not reach ${target || 'the AgentSam server'} (${[what, cause].filter(Boolean).join(': ')}). Credentials were not rejected; check your connection and retry.`);
  wrapped.code = 'network_unreachable';
  wrapped.transport = true;
  wrapped.cause = error;
  return wrapped;
}

async function oauthTokenRequest(params, options = {}) {
  const env = options.env || process.env;
  const issuer = resolveIamIssuer(env, options.issuer || '');
  const fetchImpl = options.fetchImpl || fetch;
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(params || {})) {
    const normalized = clean(value);
    if (normalized) body.set(key, normalized);
  }
  const response = await fetchImpl(new URL('/api/oauth/token', `${issuer}/`).toString(), {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: body.toString(),
    signal: options.signal || (typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(15_000) : undefined),
  }).catch((error) => { throw describeNetworkError(error, issuer); });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(oauthErrorMessage(data, response.status));
    error.status = response.status;
    error.oauth_error = clean(data?.error) || null;
    throw error;
  }
  if (!clean(data?.access_token)) throw new Error('oauth_token_response_missing_access_token');
  return data;
}

export async function exchangeAuthorizationCode(options = {}) {
  const code = clean(options.code);
  const codeVerifier = clean(options.codeVerifier);
  const redirectUri = clean(options.redirectUri);
  if (!code || !codeVerifier || !redirectUri) throw new Error('oauth_authorization_code_exchange_parameters_required');
  const resolved = resolveIamClientId(options);
  if (resolved.error) {
    const err = new Error(resolved.error);
    err.code = resolved.error;
    throw err;
  }
  return oauthTokenRequest({
    grant_type: 'authorization_code',
    client_id: resolved.clientId,
    redirect_uri: redirectUri,
    code,
    code_verifier: codeVerifier,
    ...(options.resource ? { resource: options.resource } : {}),
  }, options);
}

/** Refresh an explicitly resource-scoped IAM OAuth token without overwriting
 * the independent CLI account session. Callers own persistence and approval. */
export async function refreshNativeOAuthToken(options = {}) {
  const session = options.session;
  if (!session?.refresh_token) throw new Error('mcp_oauth_refresh_unavailable');
  const resolved = resolveIamClientId({ ...options, clientId: session.client_id || options.clientId });
  if (resolved.error) throw new Error(resolved.error);
  const refreshed = await oauthTokenRequest({
    grant_type: 'refresh_token',
    client_id: resolved.clientId,
    refresh_token: session.refresh_token,
    ...(options.resource ? { resource: options.resource } : {}),
  }, options);
  return {
    ...refreshed,
    refresh_token: clean(refreshed.refresh_token) || session.refresh_token,
    client_id: resolved.clientId,
  };
}

/** Revoke the first-party CLI OAuth token family at the issuing IAM host.
 * Never submit platform grants to Studio or send an API key to this endpoint. */
export async function revokeAccountOAuthSession(options = {}) {
  const session = options.session || readAccountSession(options);
  if (!session?.access_token || session.session_id) throw new Error('browser_oauth_session_required');
  const issuer = resolveIamIssuer(options.env || process.env, session.issuer || options.issuer || '');
  const origin = new URL(issuer);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname);
  if (origin.username || origin.password || origin.search || origin.hash
      || (origin.protocol !== 'https:' && !(loopback && origin.protocol === 'http:'))) {
    throw new Error('oauth_issuer_invalid');
  }
  const client = resolveIamClientId({ ...options, clientId: session.client_id });
  if (client.error) throw new Error(client.error);
  const response = await (options.fetchImpl || fetch)(new URL('/api/oauth/revoke', origin), {
    method: 'POST', redirect: 'error',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({
      client_id: client.clientId,
      token: session.refresh_token || session.access_token,
      token_type_hint: session.refresh_token ? 'refresh_token' : 'access_token',
    }),
    signal: options.signal || AbortSignal.timeout(15_000),
  });
  // RFC 7009: successful revocation is HTTP 200 even for an already-invalid
  // token. Do not treat a 404, 401, redirect, or server failure as sign-out.
  if (response.status !== 200) throw new Error(`oauth_revocation_not_confirmed: HTTP ${response.status}`);
  return { server_revocation: 'confirmed' };
}

export async function refreshAccountSession(options = {}) {
  const session = options.session || readAccountSession(options);
  if (!session?.refresh_token) throw new Error('browser_oauth_refresh_unavailable');
  const resolved = resolveIamClientId({
    ...options,
    clientId: clean(session.client_id) || clean(options.clientId),
  });
  if (resolved.error) {
    const err = new Error(resolved.error);
    err.code = resolved.error;
    throw err;
  }
  const refreshed = await oauthTokenRequest({
    grant_type: 'refresh_token',
    client_id: resolved.clientId,
    refresh_token: session.refresh_token,
  }, { ...options, issuer: session.issuer || options.issuer });

  return saveAccountSession({
    ...refreshed,
    issuer: resolveIamIssuer(options.env || process.env, session.issuer || options.issuer || ''),
    refresh_token: clean(refreshed.refresh_token) || session.refresh_token,
    client_id: resolved.clientId,
    user_id: session.user_id,
    account_id: session.account_id,
    email: session.email,
  }, {
    ...options,
    preserveRefreshToken: true,
  });
}

/**
 * Canonical SDK account authority resolution.
 * Credential roles are selected by the operation: account key, interactive
 * session, or the compatibility account transport (either accepted role).
 */
export async function resolveAccountAuthority(options = {}) {
  const role = options.credentialRole || (options.browserSessionOnly ? 'session' : 'account');
  if (!['account', 'api-key', 'session'].includes(role)) throw new Error('invalid_account_credential_role');
  const apiKey = role === 'session' ? {} : resolveAccountApiKey(options);
  if (role === 'api-key') return apiKey.value ? apiKey : { ...apiKey, error: apiKey.error || 'account_api_key_missing' };
  if (apiKey.value) return apiKey;
  if (apiKey.error && (clean(options.explicit) || apiKey.error === 'secure_credential_unavailable')) return apiKey;

  let session = readAccountSession(options);
  if (!session) {
    return apiKey.error ? apiKey : { value: '', source: null, kind: null, session: null };
  }

  // The Local Studio native handoff is the account's interactive CLI session.
  // It is deliberately distinct from an OAuth access token and is accepted
  // only by the selected AgentSam app host.
  if (session.credential_kind === 'agentsam_local_studio_session' && session.session_id) {
    if (isBrowserSessionExpired(session, options)) {
      return {
        value: '',
        source: 'agentsam_local_studio_session',
        kind: 'agentsam_local_studio_session',
        session,
        error: 'local_studio_session_expired',
      };
    }
    return {
      value: session.session_id,
      source: 'agentsam_local_studio_session',
      kind: 'agentsam_local_studio_session',
      session,
      fallback_error: apiKey.error || null,
    };
  }

  if (!session.access_token) {
    return apiKey.error ? apiKey : { value: '', source: null, kind: null, session: null };
  }

  if (options.forceRefresh === true || isBrowserSessionExpired(session, options)) {
    if (!session.refresh_token) {
      return {
        value: '',
        source: 'agentsam_browser_oauth',
        kind: 'agentsam_browser_oauth',
        session,
        error: 'browser_oauth_session_expired',
      };
    }
    try {
      const refreshImpl = options.refreshImpl || refreshAccountSession;
      session = await refreshImpl({ ...options, session });
    } catch (error) {
      return {
        value: '',
        source: 'agentsam_browser_oauth',
        kind: 'agentsam_browser_oauth',
        session,
        error: `browser_oauth_refresh_failed: ${error?.message || String(error)}`,
      };
    }
  }

  return {
    value: session.access_token,
    source: 'agentsam_browser_oauth',
    kind: 'agentsam_browser_oauth',
    session,
    fallback_error: apiKey.error || null,
  };
}

export async function createLoopbackCallbackListener(options = {}) {
  const requestedHost = clean(options.host) || '127.0.0.1';
  const host = requestedHost === '[::1]' ? '::1' : requestedHost;
  if (!['127.0.0.1', 'localhost', '::1'].includes(host)) throw new Error('oauth_loopback_host_invalid');
  const urlHost = host === '::1' ? '[::1]' : host;
  const callbackPath = clean(options.callbackPath) || AGENTSAM_OAUTH_CALLBACK_PATH;
  const expectedState = clean(options.state);
  if (!expectedState) throw new Error('oauth_state_required');
  const timeoutMs = Number.isFinite(Number(options.timeoutMs)) ? Number(options.timeoutMs) : 180_000;
  const createServerImpl = options.createServerImpl || http.createServer;

  let settle;
  let settled = false;
  let timer = null;
  const callbackPromise = new Promise((resolve, reject) => {
    settle = (error, result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (error) reject(error);
      else resolve(result);
    };
  });
  // A browser can return an error while the terminal is still opening it.
  // Attach a rejection handler now, but preserve the original promise for waiters.
  callbackPromise.catch(() => {});

  const server = createServerImpl((req, res) => {
    try {
      const method = String(req.method || 'GET').toUpperCase();
      if (method !== 'GET') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET' });
        res.end('Method not allowed');
        return;
      }

      const requestUrl = new URL(req.url || '/', `http://${urlHost}`);
      if (requestUrl.pathname !== callbackPath) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }

      const returnedState = clean(requestUrl.searchParams.get('state'));
      const oauthError = clean(requestUrl.searchParams.get('error'));
      const oauthDescription = clean(requestUrl.searchParams.get('error_description'));
      const code = clean(requestUrl.searchParams.get('code'));
      const pickup = clean(requestUrl.searchParams.get('pickup'));

      if (!returnedState || returnedState !== expectedState) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        // Browser probes and unrelated requests must never consume a pending
        // authorization. Only the expected state can settle the listener.
        res.end('Invalid OAuth state. Return to the original authorization tab.');
        return;
      }
      if (oauthError) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Authorization was not completed. Return to the terminal.');
        settle(new Error(oauthDescription ? `${oauthError}: ${oauthDescription}` : oauthError));
        return;
      }
      // Local Studio native handoff returns a single-use handoff= bound to our PKCE challenge.
      const handoff = clean(requestUrl.searchParams.get('handoff'));
      if (handoff) {
        const flowId = clean(requestUrl.searchParams.get('flow_id'));
        settle(null, { handoff, state: returnedState, flowId, mode: 'native_handoff' });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><body style="font-family:system-ui"><h1>Agent Sam</h1><p>Sign-in response received. Return to your terminal to finish session verification.</p></body></html>');
        return;
      }
      // Studio Web-brokered CLI cloud login returns pickup= instead of Google code=.
      if (pickup) {
        settle(null, { pickup, state: returnedState, mode: 'studio_pickup' });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><body style="font-family:system-ui"><h1>Agent Sam</h1><p>Sign-in response received. Return to your terminal to finish session verification.</p></body></html>');
        return;
      }
      if (!code) {
        // Ignore probe/prefetch hits with no code so a later real redirect can settle.
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Authorization code missing. Return to the terminal and retry.');
        return;
      }

      // Settle before writing the body so the CLI continues even if the client
      // disconnects mid-response (common with some browsers closing the tab).
      settle(null, { code, state: returnedState, mode: 'google_code' });
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body style="font-family:system-ui"><h1>Agent Sam</h1><p>Authorization response received. Return to your terminal to finish session verification.</p></body></html>');
    } catch (error) {
      try {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('OAuth callback failed. Return to the terminal.');
      } catch { /* response may already be closed */ }
      settle(error);
    }
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen({ host, port: Number(options.port) || 0, exclusive: true });
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('oauth_loopback_listener_address_unavailable');
  }
  const redirectUri = `http://${urlHost}:${address.port}${callbackPath}`;
  return {
    redirectUri,
    waitForCallback: () => {
      // The listener must exist before opening the browser, but the consent
      // budget begins when the CLI waits, not while the user reads its prompt.
      if (!settled && !timer) {
        timer = setTimeout(() => {
          const error = new Error(`oauth_callback_timeout: no sign-in completed within ${Math.round(timeoutMs / 1000)}s. Run \`agentsam login\` again and finish the browser step.`);
          error.code = 'oauth_callback_timeout';
          settle(error);
        }, Math.max(1, timeoutMs));
        timer.unref?.();
      }
      return callbackPromise;
    },
    close: () => new Promise((resolve) => {
      if (timer) clearTimeout(timer);
      if (!server.listening) return resolve();
      server.close(() => resolve());
      server.closeIdleConnections?.();
    }),
  };
}

const LOCAL_STUDIO_LOGIN_PROVIDERS = Object.freeze(['google', 'github', 'inneranimalmedia']);

function toIsoExpiry(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  const ms = Number.isFinite(n) ? (n < 1e12 ? n * 1000 : n) : Date.parse(String(value));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/**
 * Stable, random local device identifier for audit correlation. This file stores
 * no session/token material and is separate from account authentication state.
 */
export async function resolveCliDeviceIdentity(options = {}) {
  if (options.deviceMetadata && typeof options.deviceMetadata === 'object') {
    return { ...options.deviceMetadata, client_id: 'agentsam-cli' };
  }
  const home = options.home || os.homedir();
  const directory = path.join(home, '.agentsam');
  const file = path.join(directory, 'device-id');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  let deviceId = '';
  try {
    deviceId = String(await readFile(file, 'utf8')).trim();
  } catch { /* create below */ }
  if (!/^[0-9a-f-]{36}$/i.test(deviceId)) {
    deviceId = randomUUID();
    try {
      await writeFile(file, `${deviceId}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      deviceId = String(await readFile(file, 'utf8')).trim();
    }
  }
  return {
    client_id: 'agentsam-cli',
    device_id: deviceId,
    device_name: os.hostname().slice(0, 96) || 'AgentSam CLI device',
    platform: `${process.platform}-${process.arch}`.slice(0, 64),
    os_version: os.release().slice(0, 64),
    app_version: AGENTSAM_SDK_VERSION,
    sdk_version: AGENTSAM_SDK_VERSION,
  };
}

/**
 * Sign in through the Local Studio host that owns the app (RFC 8252 loopback +
 * PKCE), using the worker's native handoff. No platform issuer is involved: the
 * host comes from `--host` or the app manifest `hosts[]`.
 */
export async function authenticateViaLocalStudio(options = {}) {
  const raw = clean(options.studioHost);
  let hostOrigin = '';
  if (raw) {
    let parsed;
    try { parsed = new URL(raw); } catch { throw new Error('local_studio_host_invalid'); }
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('local_studio_host_invalid');
    hostOrigin = parsed.origin;
  } else {
    hostOrigin = resolveLocalStudioHostOrigin({ root: options.root, env: options.env || process.env });
  }
  if (!hostOrigin) throw new Error('local_studio_host_required: select your AgentSam installation with --host');
  const provider = LOCAL_STUDIO_LOGIN_PROVIDERS.includes(options.loginProvider) ? options.loginProvider : 'google';
  const state = randomUrlSafe(24, options.randomBytesImpl || randomBytes);
  const pkce = createPkcePair({ randomBytesImpl: options.randomBytesImpl });
  const listener = await createLoopbackCallbackListener({
    state, host: options.listenHost, port: options.port, callbackPath: options.callbackPath,
    timeoutMs: options.timeoutMs, createServerImpl: options.createServerImpl,
  });
  try {
    // The server appends handoff= to this loopback URL; state rides along unchanged.
    const nativeRedirect = new URL(listener.redirectUri);
    nativeRedirect.searchParams.set('state', state);
    const start = new URL(`/api/oauth/${provider}/start`, `${hostOrigin}/`);
    start.searchParams.set('client', 'native');
    start.searchParams.set('native_challenge', pkce.challenge);
    start.searchParams.set('native_redirect', nativeRedirect.toString());
    const deviceMetadata = await resolveCliDeviceIdentity(options);
    for (const [key, value] of Object.entries(deviceMetadata)) {
      if (value != null && String(value).trim()) start.searchParams.set(key, String(value));
    }
    start.searchParams.set('auth_method', 'oauth');

    const label = { google: 'Google', github: 'GitHub', inneranimalmedia: 'Inner Animal Media' }[provider];
    const promptImpl = options.promptToOpenUrlImpl || promptToOpenUrl;
    await promptImpl(start.toString(), {
      heading: `Sign in with ${label} at:`,
      prompt: `Press ENTER to open ${label} sign-in in your browser.`,
      input: options.input, output: options.output, openImpl: options.openImpl,
    });

    const callback = await listener.waitForCallback();
    if (!callback?.handoff) throw new Error('native_handoff_missing');
    const fetchImpl = options.fetchImpl || fetch;
    const response = await fetchImpl(new URL('/api/oauth/native/exchange', `${hostOrigin}/`).toString(), {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        handoff: callback.handoff,
        code_verifier: pkce.verifier,
        flow_id: callback.flowId || null,
        ...deviceMetadata,
        auth_method: 'oauth',
      }),
      signal: options.signal || (typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(20_000) : undefined),
    }).catch((error) => { throw describeNetworkError(error, hostOrigin); });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body?.ok || !clean(body.session_id)) {
      throw new Error(`native_exchange_failed: ${clean(body?.error) || `HTTP ${response.status}`}`);
    }
    const session = {
      session_id: body.session_id,
      credential_kind: 'agentsam_local_studio_session',
      token_type: 'Bearer',
      expires_at: toIsoExpiry(body.expires_at),
      user_id: clean(body.user?.id),
      // Google (or any door) login captures the one account, au_*.
      account_id: clean(body.account_id || body.user?.account_id) || null,
      email: clean(body.user?.email),
      host_origin: hostOrigin,
      client_id: 'local-studio-native',
    };
    if (options.saveSession === false) return session;
    return saveAccountSession(session, { env: options.env, home: options.home });
  } finally {
    await listener.close?.();
  }
}

export async function authenticateViaBrowser(options = {}) {
  // Account login belongs to the selected installation, whichever provider is
  // used. A direct issuer grant is only for an external resource (e.g. MCP).
  if (!options.resource) {
    return authenticateViaLocalStudio(options);
  }
  const env = options.env || process.env;
  const resolved = resolveIamClientId(options);
  if (resolved.error) {
    const err = new Error(
      'IAM OAuth is not configured. AgentSam CLI uses the public PKCE client '
      + `${DEFAULT_AGENTSAM_IAM_CLIENT_ID}. Set AGENTSAM_NATIVE_OAUTH_CLIENT_ID only to override that registered native client. `
      + 'Do not use IAM_CLIENT_ID/IAM_CLIENT_SECRET for CLI authentication.',
    );
    err.code = 'iam_oauth_not_configured';
    throw err;
  }
  const clientId = resolved.clientId;
  // Account sessions are minted by the canonical AgentSam IAM authorization
  // server; Google/GitHub are identity-provider hints, not alternate token issuers.
  const providerHint = ['google', 'github'].includes(options.loginProvider) ? options.loginProvider : '';
  const issuer = resolveIamIssuer(env, options.issuer || '');

  const state = randomUrlSafe(24, options.randomBytesImpl || randomBytes);
  const pkce = createPkcePair({ randomBytesImpl: options.randomBytesImpl });
  const listener = await createLoopbackCallbackListener({
    state,
    host: options.host,
    port: options.port,
    callbackPath: options.callbackPath,
    timeoutMs: options.timeoutMs,
    createServerImpl: options.createServerImpl,
  });

  try {
    const authorizationUrl = buildNativeAuthorizationUrl({
      env,
      issuer: options.issuer,
      clientId,
      redirectUri: listener.redirectUri,
      state,
      codeChallenge: pkce.challenge,
      scope: options.scope,
      resource: options.resource,
    });

    // Resource-scoped MCP OAuth must enter IAM's authorize endpoint directly.
    // IAM stores a short-lived login challenge and redirects to a compact
    // /auth/login?flow=oauth&challenge=... URL. Do not put full PKCE data in
    // /auth/login?next=... (WAF false positives and unnecessary URL exposure).
    // Preserve the legacy entry URL for ordinary CLI account login.
    let browserUrl = authorizationUrl;
    if (!options.resource) {
      const authorizePath = authorizationUrl.startsWith(issuer)
        ? authorizationUrl.slice(issuer.length)
        : authorizationUrl.replace(/^https?:\/\/[^/]+/, '');
      const loginGateUrl = new URL('/auth/login', `${issuer}/`);
      loginGateUrl.searchParams.set('next', authorizePath.startsWith('/') ? authorizePath : `/${authorizePath}`);
      if (providerHint) loginGateUrl.searchParams.set('provider', providerHint);
      browserUrl = loginGateUrl.toString();
    }

    const promptImpl = options.promptToOpenUrlImpl || promptToOpenUrl;
    await promptImpl(browserUrl, {
      heading: providerHint ? `Sign in with ${providerHint === 'github' ? 'GitHub' : 'Google'} at:` : 'Authenticate your AgentSam service identity at:',
      prompt: providerHint ? `Press ENTER to open ${providerHint === 'github' ? 'GitHub' : 'Google'} sign-in in your browser.` : 'Press ENTER to open AgentSam service sign-in in your browser.',
      input: options.input,
      output: options.output,
      openImpl: options.openImpl,
    });

    const callback = await listener.waitForCallback();
    const tokenSet = await exchangeAuthorizationCode({
      env,
      issuer: options.issuer,
      clientId,
      redirectUri: listener.redirectUri,
      code: callback.code,
      codeVerifier: pkce.verifier,
      resource: options.resource,
      fetchImpl: options.fetchImpl,
      signal: options.signal,
    });

    // MCP resource login is a separate OAuth grant, never replace the CLI's
    // own account token with an MCP audience token.
    if (options.saveSession === false) return { ...tokenSet, client_id: clientId };
    return saveAccountSession({
      ...tokenSet,
      client_id: clientId,
      issuer,
    }, {
      home: options.home,
      env,
      nowMs: options.nowMs,
      preserveRefreshToken: false,
    });
  } finally {
    await listener.close();
  }
}
