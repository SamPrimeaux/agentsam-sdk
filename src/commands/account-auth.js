import { authenticateViaBrowser, authenticateViaLocalStudio } from '../lib/auth.js';
import { resolveLocalStudioApiAudience } from '../lib/app-authority.js';
import { clearAccountSession, saveAccountSession } from '../lib/account-session.js';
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
  if (unknown.length) throw new Error(`unknown login option: ${unknown[0]}`);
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
    provider === 'inneranimalmedia' ? authenticateViaBrowser : authenticateViaLocalStudio
  );
  const session = await authenticate({
    home: options.home,
    env: options.env || process.env,
    input: options.input,
    output: options.output,
    loginProvider: provider,
    studioHost: hostFlag || options.studioHost,
    root: options.root,
    ...(provider === 'inneranimalmedia'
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
  const status = await collectWhoami({
    home: options.home,
    env: options.env || process.env,
    root: options.root,
    contextLoader: options.contextLoader,
  });
  if (argv.includes('--json')) {
    writeLine(write, JSON.stringify({
      ...status,
      login: {
        session_saved: true,
        provider,
        session_kind: status.active_auth?.kind || null,
        oauth_authoritative:
          status.active_auth?.kind === 'agentsam_browser_oauth'
          || status.active_auth?.kind === 'browser_oauth',
        api_key_shadows_oauth:
          Boolean(status.browser_session?.configured)
          && (status.active_auth?.kind === 'agentsam_api_key' || status.active_auth?.kind === 'api_key'),
      },
    }, null, 2));
  } else {
    write(renderLoginResult(status));
    write(renderWhoami(status));
  }
  return status;
}

export function runLogout(argv = [], options = {}) {
  const allowed = new Set(['--json']);
  const unknown = argv.filter((arg) => !allowed.has(arg));
  if (unknown.length) throw new Error(`unknown logout option: ${unknown[0]}`);
  const write = options.write || ((text) => process.stdout.write(text));
  const removed = clearAccountSession({ home: options.home });
  const result = {
    schema_version: 1,
    local_session_removed: removed,
    provider_credentials_unchanged: true,
    note: 'Local IAM session removed. Provider credentials were not deleted or revoked.',
  };
  if (argv.includes('--json')) writeLine(write, JSON.stringify(result, null, 2));
  else {
    writeLine(write, '');
    writeLine(write, removed ? '  Signed out of the local Agent Sam IAM session.' : '  No local Agent Sam IAM session was stored.');
    writeLine(write, '  Provider credentials were not deleted or revoked.');
    writeLine(write, '');
  }
  return result;
}
