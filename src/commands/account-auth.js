import { authenticateViaBrowser, authenticateViaLocalStudio, resolveAccountAuthority, revokeAccountOAuthSession } from '../lib/auth.js';
import { processError } from '../errors/index.js';
import { resolveLocalStudioApiAudience } from '../lib/app-authority.js';
import { clearAccountSession, readAccountSession, resolveAccountApiKey, saveAccountSession } from '../lib/account-session.js';
import { collectWhoami, renderLoginResult, renderWhoami } from './whoami.js';
import readline from 'node:readline';

function writeLine(write, value = '') { write(`${value}\n`); }

export const LOGIN_PROVIDERS = Object.freeze([
  { id: 'google', label: 'Google', aliases: ['1', 'google'] },
  { id: 'github', label: 'GitHub', aliases: ['2', 'github', 'gh'] },
  { id: 'cloudflare', label: 'Cloudflare', aliases: ['3', 'cloudflare', 'cf'] },
  // Explicit service-identity login (platform OAuth issuer). 'iam' / 'inneranimalmedia' stay as aliases so old flags and scripts keep working.
  { id: 'agentsam', label: 'AgentSam service identity (optional)', aliases: ['4', 'service', 'agentsam', 'iam', 'inneranimalmedia'] },
]);

export function resolveLoginProvider(value) {
  const raw = String(value || '').trim().toLowerCase();
  return LOGIN_PROVIDERS.find((p) => p.aliases.includes(raw))?.id || null;
}

/**
 * Interactive provider picker for `agentsam login`. Provider-first: the user
 * signs in with an account they already have; Inner Animal Media is one option.
 * @returns {Promise<'google'|'github'|'cloudflare'|'inneranimalmedia'>}
 */
export async function promptLoginProvider(options = {}) {
  const input = options.input || process.stdin;
  const output = options.output || process.stdout;
  const write = options.write || ((text) => output.write(text));

  const preset = resolveLoginProvider(options.provider);
  if (preset) return preset;

  // Non-interactive / CI: sign in through the Local Studio host with Google.
  if (!input?.isTTY || !output?.isTTY || options.skipPrompt === true) return 'google';

  writeLine(write, '');
  writeLine(write, '  Sign in with');
  LOGIN_PROVIDERS.forEach((p, i) => writeLine(write, `    [${i + 1}] ${p.label}`));
  writeLine(write, '');

  const rl = readline.createInterface({ input, output });
  try {
    const answer = await new Promise((resolve) => rl.question('  Choose [1-4] (default 1): ', resolve));
    const raw = String(answer || '').trim();
    if (!raw) return 'google';
    const chosen = resolveLoginProvider(raw);
    if (chosen) return chosen;
    writeLine(write, `  Unknown choice "${raw}" — using Google.`);
    return 'google';
  } finally {
    rl.close();
  }
}

export async function runLogin(argv = [], options = {}) {
  const allowed = new Set(['--json', '--provider', '--iam', '--service', '--google', '--github', '--cloudflare', '--host']);
  const unknown = argv.filter((arg) => {
    if (allowed.has(arg)) return false;
    if (arg.startsWith('--provider=') || arg.startsWith('--host=')) return false;
    return true;
  });
  if (unknown.length) throw processError(`unknown login option: ${unknown[0]}`, { command: 'agentsam login' });
  const write = options.write || ((text) => process.stdout.write(text));

  let providerFlag = null;
  let hostFlag = '';
  for (const arg of argv) {
    if (arg === '--iam' || arg === '--service') providerFlag = 'agentsam';
    if (arg === '--google') providerFlag = 'google';
    if (arg === '--github') providerFlag = 'github';
    if (arg === '--cloudflare') providerFlag = 'cloudflare';
    if (arg.startsWith('--provider=')) providerFlag = arg.slice('--provider='.length);
    if (arg.startsWith('--host=')) hostFlag = arg.slice('--host='.length);
  }

  const provider = await promptLoginProvider({
    ...options,
    provider: providerFlag || options.provider,
    write,
    input: options.input,
    output: options.output,
    skipPrompt: argv.includes('--json') || options.skipPrompt === true,
  });

  if (provider === 'cloudflare') {
    // Cloudflare is a connector grant (feature packs), not an AgentSam account login.
    const { runCloudflareBrowserOAuthLogin } = await import('./cloudflare-login.js');
    return runCloudflareBrowserOAuthLogin([], { ...options, write });
  }

  // Google/GitHub sign in through the Local Studio identity portal and its
  // PKCE-bound identity_native_handoffs flow. The optional IAM account choice
  // uses the shared OAuth issuer and the API resource declared by the app.
  const authenticate = options.authenticateImpl || (
    provider === 'agentsam' ? authenticateViaBrowser : authenticateViaLocalStudio
  );
  const session = await authenticate({
    ...options,
    home: options.home,
    env: options.env || process.env,
    input: options.input,
    output: options.output,
    loginProvider: provider,
    studioHost: hostFlag || options.studioHost,
    root: options.root,
    ...(provider === 'agentsam'
      ? {
          clientPurpose: 'platform',
          resource: resolveLocalStudioApiAudience({ root: options.root }),
          scope: 'openid iam:profile',
        }
      : {}),
  });
  if (!String(session?.session_id || session?.access_token || '').trim()) {
    throw new Error('AgentSam login did not return a valid account session');
  }
  saveAccountSession({
    ...session,
    credential_kind: session.session_id
      ? 'agentsam_local_studio_session'
      : 'agentsam_browser_oauth',
  }, {
    home: options.home,
    env: options.env || process.env,
    preserveRefreshToken: false,
  });
  const env = options.env || process.env;
  const whoamiOptions = {
    home: options.home,
    env,
    root: options.root,
    contextLoader: options.contextLoader,
    discoverRemote: options.discoverRemote,
  };

  // Verify the credential just issued, not whichever credential happens to win
  // normal precedence. An AGENTSAM_API_KEY must never mask a broken native login.
  const sessionVerification = await collectWhoami({
    ...whoamiOptions,
    authorityLoader: (authOptions) => resolveAccountAuthority({
      ...authOptions,
      browserSessionOnly: true,
    }),
  });
  if (sessionVerification.authenticated !== true || sessionVerification.active_auth?.valid !== true) {
    const detail = sessionVerification.active_auth?.error || 'Local Studio did not confirm the new account session.';
    const error = new Error(
      'AgentSam received the sign-in handoff and saved the session, but account-context verification failed: '
      + detail + '. The saved session was not accepted as a successful login; inspect with agentsam whoami --json.',
    );
    error.code = 'login_session_verification_failed';
    error.stage = 'account_context_verification';
    error.details = {
      session_kind: sessionVerification.active_auth?.kind || null,
      endpoint: '/api/sdk/context',
      error: detail,
    };
    throw error;
  }

  // Preserve normal credential precedence for the final status display. If no
  // account key is configured, the independently verified session is already
  // the effective authority and a second context request is unnecessary.
  const apiKey = resolveAccountApiKey({ env, home: options.home });
  const status = apiKey.value
    ? await collectWhoami(whoamiOptions)
    : sessionVerification;
  status.login = {
    session_saved: true,
    session_verified: true,
    session_kind: sessionVerification.active_auth?.kind || null,
    verified_account_id: sessionVerification.account?.id || sessionVerification.identity?.account_id || null,
    provider,
    authoritative: status.active_auth?.kind || null,
    api_key_shadows_session: Boolean(apiKey.value),
  };

  if (argv.includes('--json')) {
    writeLine(write, JSON.stringify(status, null, 2));
  } else {
    write(renderLoginResult(status));
    write(renderWhoami(status));
  }
  return status;
}

export async function runLogout(argv = [], options = {}) {
  const allowed = new Set(['--json', '--local-only']);
  const unknown = argv.filter((arg) => !allowed.has(arg));
  if (unknown.length) throw processError(`unknown logout option: ${unknown[0]}`, { command: 'agentsam logout' });
  const write = options.write || ((text) => process.stdout.write(text));
  const storage = { home: options.home, env: options.env || process.env };
  const session = readAccountSession(storage);
  const localOnly = argv.includes('--local-only');
  let revocation = 'not_applicable';
  if (session?.session_id && !localOnly) {
    const url = new URL('/api/auth/logout', session.host_origin);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) {
      throw new Error('Identity origin requires HTTPS. Session retained; use --local-only to explicitly discard it.');
    }
    // Same endpoint as web and desktop, never an API key, never redirect a
    // bearer credential to another origin. Retain the credential on failure.
    const response = await (options.fetchImpl || fetch)(url, {
      method: 'POST', redirect: 'error',
      headers: { authorization: `Bearer ${session.session_id}`, accept: 'application/json' },
      signal: options.signal || AbortSignal.timeout(15_000),
    });
    const body = await response.json().catch(() => null);
    if (response.status !== 401 && (!response.ok || body?.ok !== true)) {
      throw new Error(`Session revocation not confirmed (HTTP ${response.status}). Local session retained; retry or explicitly use --local-only.`);
    }
    revocation = response.status === 401 ? 'already_invalid' : 'confirmed';
  } else if (session && !localOnly) {
    // Platform OAuth token families belong to the issuer, not Studio.
    const revoked = await revokeAccountOAuthSession({ ...options, session });
    revocation = revoked.server_revocation;
  } else if (session) {
    revocation = 'local_only_requested';
  }
  // Do not delete a replacement login that completed while revocation was in flight.
  const current = readAccountSession(storage);
  if (current && (current.session_id !== session?.session_id || current.access_token !== session?.access_token || current.refresh_token !== session?.refresh_token)) {
    throw new Error('Session changed during sign-out. The newer session was retained.');
  }
  const removed = clearAccountSession(storage);
  const result = {
    schema_version: 1,
    local_session_removed: removed,
    server_revocation: revocation,
    provider_credentials_unchanged: true,
    note: 'Provider credentials were not deleted or revoked.',
  };
  if (argv.includes('--json')) writeLine(write, JSON.stringify(result, null, 2));
  else {
    writeLine(write, '');
    writeLine(write, removed ? ' Signed out of the local AgentSam session.' : ' No local AgentSam session was stored.');
    if (session) writeLine(write, ` Server revocation: ${revocation}.`);
    writeLine(write, ' Provider credentials were not deleted or revoked.');
  }
  return result;
}
