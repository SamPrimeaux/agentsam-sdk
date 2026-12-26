/**
 * agentsam auth — one understandable authentication experience.
 *
 * Account API credentials, interactive sessions and scoped service credentials
 * have different roles. The compatibility account transport accepts the
 * first two; explicit inspection can select either without unsetting keys.
 * Machine credentials and runtime tokens are never CLI credentials.
 * Raw credential material is never printed.
 */
import { resolveAccountAuthority } from '../lib/auth.js';
import {
  describeAccountSession,
  isBrowserSessionExpired,
  readAccountSession,
  resolveAccountApiKey,
  resolveBrowserSessionCredential,
} from '../lib/account-session.js';
import { isApiKey } from '../../packages/identity/src/contracts/auth-config.js';
import { usageError } from '../errors/index.js';
import { studioRequest } from '../remote-control/studio-client.js';

function clean(value) { return value == null ? '' : String(value).trim(); }
function writeLine(write, value = '') { write(`${value}\n`); }

function fingerprint(value) {
  const raw = clean(value);
  if (!raw) return null;
  if (raw.length <= 10) return '…(too short to fingerprint)';
  return `${raw.slice(0, 4)}…${raw.slice(-4)} (${raw.length} chars)`;
}

function maskSession(session) {
  if (!session) return null;
  return {
    credential_kind: session.credential_kind || null,
    host_origin: session.host_origin || null,
    user_id: session.user_id || null,
    account_id: session.account_id || null,
    email: session.email || null,
    scope: session.scope || null,
    expires_at: session.expires_at || null,
    expired: isBrowserSessionExpired(session),
    refreshable: Boolean(clean(session.refresh_token)),
    client_id: session.client_id || null,
  };
}

function precedenceDoc() {
  return [
    'Account requests accept the account credential or a compatible session. Select the role explicitly with --authority api-key or --authority session.',
    'AGENTSAM_BRIDGE_KEY (brk_*) is service authority and is never accepted as CLI auth.',
    'Machine credentials and agentsamd runtime tokens are never CLI credentials.',
  ];
}

export async function runAuth(argv = [], options = {}) {
  const write = options.write || ((v) => process.stdout.write(v));
  const [sub = 'status', ...rest] = argv.filter((a) => a !== '--verbose');
  const json = argv.includes('--json') || rest.includes('--json');
  const verbose = argv.includes('--verbose');
  const env = options.env || process.env;

  if (sub === 'status' || sub === 'inspect') {
    const detailed = sub === 'inspect' || verbose;
    const explicit = (() => {
      const idx = rest.findIndex((a) => a === '--api-key');
      return idx >= 0 ? clean(rest[idx + 1]) : '';
    })();
    const apiKey = resolveAccountApiKey({ env, explicit });
    const browser = resolveBrowserSessionCredential({ env, home: options.home });
    const roleIndex = rest.indexOf('--authority');
    const credentialRole = roleIndex >= 0 ? rest[roleIndex + 1] : 'account';
    if (!['account','api-key','session'].includes(credentialRole)) throw usageError('auth --authority requires account, api-key or session', { command: 'agentsam auth' });
    const authority = rest.includes('--no-network')
      ? (credentialRole === 'session' ? browser : credentialRole === 'api-key' ? apiKey : apiKey.value ? apiKey : browser)
      : await (options.authorityLoader || resolveAccountAuthority)({ env, home: options.home, explicit: explicit || undefined, credentialRole });
    let verified = false, verification = authority.value ? 'unverified' : 'not_configured';
    if (authority.value && !rest.includes('--no-network')) {
      try {
        const context = await (options.studioRequestImpl || studioRequest)('/api/sdk/context', {
          authorityMode: credentialRole, authorityLoader: async () => authority,
          env, home: options.home, hostOrigin: authority.session?.host_origin || '', root: options.root, fetchImpl: options.fetchImpl,
        });
        verified = context?.authenticated === true && Boolean(context.account_id);
        verification = verified ? 'identity_verified' : 'unverified';
      } catch (error) {
        verification = error?.status === 401 || error?.status === 403 ? 'rejected' : 'probe_failed';
      }
    }
    const sessionInfo = describeAccountSession({ env, home: options.home });
    const rawSession = readAccountSession({ env, home: options.home });

    const selected = authority.value
      ? { source: authority.source, kind: authority.kind }
      : { source: authority.source || apiKey.source || browser.source || null, kind: authority.kind || apiKey.kind || browser.kind || null };

    const report = {
      schema: 'agentsam.auth-status.v1',
      authenticated: verified,
      verification,
      credential_role: credentialRole,
      selected_source: selected.source,
      selected_kind: selected.kind,
      found: {
        explicit_api_key: Boolean(clean(explicit)),
        env_api_key: Boolean(clean(env.AGENTSAM_API_KEY)),
        env_api_key_valid_prefix: clean(env.AGENTSAM_API_KEY) ? isApiKey(clean(env.AGENTSAM_API_KEY)) : null,
        stored_session: sessionInfo.configured,
      },
      api_key: apiKey.value
        ? { source: apiKey.source, kind: apiKey.kind, fingerprint: fingerprint(apiKey.value) }
        : { source: apiKey.source || null, kind: apiKey.kind || null, error: apiKey.error || null },
      session: maskSession(rawSession),
      authority_error: authority.error || null,
      authority_fallback_error: authority.fallback_error || null,
      next: authority.value
        ? (verified ? 'Identity verified. Try: agentsam capabilities --account' : 'Credential present; identity not verified. Try: agentsam credentials audit')
        : (apiKey.error === 'invalid_api_key_prefix'
          ? 'AGENTSAM_API_KEY does not look like an aak_* key. Check agentsam api-key list from a signed-in host.'
          : (!sessionInfo.configured ? 'No CLI credential found. Run: agentsam login' : 'Stored session expired or invalid. Run: agentsam login')),
      precedence: precedenceDoc(),
    };

    if (json) {
      writeLine(write, JSON.stringify(report, null, 2));
    } else {
      writeLine(write, '');
      writeLine(write, '  AgentSam · auth');
      writeLine(write, '');
      writeLine(write, `  Authentication ${report.verification}`);
      writeLine(write, `  Source         ${report.selected_source || '—'}${report.selected_kind ? ` (${report.selected_kind})` : ''}`);
      if (report.api_key.fingerprint) writeLine(write, `  API key        ${report.api_key.fingerprint} via ${report.api_key.source}`);
      else if (report.api_key.error) writeLine(write, `  API key        ${report.api_key.error} (${report.api_key.source || 'env'})`);
      if (report.session) {
        writeLine(write, `  Session        ${report.session.credential_kind || '—'}${report.session.expired ? ' · expired' : ''}${report.session.host_origin ? ` · ${report.session.host_origin}` : ''}`);
        if (report.session.email) writeLine(write, `  Account        ${report.session.email}`);
      } else writeLine(write, '  Session        — none stored');
      if (report.authority_error) writeLine(write, `  Error          ${report.authority_error}`);
      writeLine(write, `  Next           ${report.next}`);
      if (detailed) {
        writeLine(write, '');
        for (const line of report.precedence) writeLine(write, `  ${line}`);
      }
      writeLine(write, '');
    }
    return report.authenticated ? 0 : 2;
  }

  if (sub === 'login' || sub === 'logout') {
    const { runLogin, runLogout } = await import('./account-auth.js');
    if (sub === 'login') { await runLogin(rest, options); return 0; }
    await runLogout(rest, options); return 0;
  }

  if (sub === '--help' || sub === '-h' || sub === 'help') {
    writeLine(write, '  AgentSam · auth\n\n    agentsam auth status [--authority api-key|session|account] [--json]  verify selected role\n    agentsam auth inspect [--json]      verbose source diagnostics (never prints secrets)\n    agentsam auth login [--provider google|github]   sign in\n    agentsam auth logout [--local-only]  sign out and revoke the Studio session\n');
    return 0;
  }

  throw usageError(`unknown auth action: ${sub} (try: agentsam auth status|inspect|login|logout)`, { command: 'agentsam auth' });
}
