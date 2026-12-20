import { usageError } from '../../packages/agentsam-errors/src/cli.js';
import { collectWhoami } from '../lib/whoami-capabilities.js';
import { renderWhoamiHeader } from '../ui/cli/terminal.js';
export { collectWhoami } from '../lib/whoami-capabilities.js';

function writeLine(write, value = '') { write(`${value}\n`); }

export function renderWhoami(status) {
  const lines = [...renderWhoamiHeader(status), ''];
  if (status.authenticated || status.loggedIn) {
    lines.push('  authenticated  yes');
    lines.push(`  authType       ${status.authLabel || status.authType || status.active_auth?.kind || 'unknown'}`);
    if (status.account?.email || status.account?.display_name || status.identity?.email) {
      const accountLabel = [status.account?.display_name, status.account?.email]
        .filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(' · ');
      lines.push(`  account        ${accountLabel || status.identity?.email}`);
    }
    if (status.identity?.email && status.identity.email !== status.account?.email) {
      lines.push(`  user           ${status.identity.email}`);
    }
    if (status.account?.id || status.identity?.account_id) {
      lines.push(`  account id     ${status.account?.id || status.identity?.account_id}`);
    }
    if (status.credential?.name || status.credential?.prefix) {
      lines.push(`  credential     ${[status.credential.name, status.credential.prefix].filter(Boolean).join(' · ')}`);
    }
    if (status.tokenPermissions?.length) {
      lines.push(`  permissions    ${status.tokenPermissions.join(', ')}`);
    }
    lines.push(`  active auth    ${status.active_auth?.kind || 'unknown'} · ${status.active_auth?.source || 'runtime'}`);
    if (status.session?.id) {
      lines.push(`  session        ${status.session.id} · auth_sessions${status.session.verified ? ' · verified' : ''}`);
    }
  } else {
    lines.push('  authenticated  no');
    lines.push(`  API key        ${status.api_key?.configured ? status.api_key?.valid === false ? 'invalid' : 'configured' : 'not configured'}`);
    lines.push(`  browser login  ${status.browser_session?.configured ? 'stored' : 'not configured'}`);
    if (status.active_auth?.error) lines.push(`  error          ${status.active_auth.error}`);
    if (status.reauth?.login_url) lines.push(`  sign in        ${status.reauth.login_url}   (or: ${status.reauth.login_command})`);
    if (status.active_auth?.next) lines.push(`  next           ${status.active_auth.next}`);
    lines.push('');
    if (status.active_auth?.reachability === 'unreachable') {
      lines.push('  tip            AgentSam could not be reached. Your credentials were not rejected;');
      lines.push('                 check your connection and retry `agentsam whoami`.');
    } else if (status.browser_session?.configured && status.active_auth?.error) {
      lines.push('  tip            A login session is saved locally, but the server rejected it on this');
      lines.push('                 request (see error above). Run `agentsam login` again, or');
      lines.push('                 `agentsam whoami --json` for the full response.');
    } else if (!status.api_key?.configured) {
      lines.push('  tip            Run `agentsam login` then `agentsam api-key create --store keychain --activate`.');
      lines.push('                 Then: source ~/.agentsam/load-agent-env.sh');
    } else if (status.active_auth?.next) {
      lines.push(`  tip            ${status.active_auth.next}`);
    }
  }

  const shadow = describeAuthShadow(status);
  if (shadow) {
    lines.push('');
    lines.push(...shadow);
  }

  lines.push('');
  lines.push('  Capabilities');
  const caps = status.capabilities || {};
  for (const [key, value] of Object.entries(caps)) {
    if (key === 'edit' || key === 'tools' || key === 'cloudflare') continue;
    const available = value?.state || (value?.available === true ? 'yes' : value?.available === false ? 'no' : 'unverified');
    let extra = '';
    if (key === 'terminal' && value?.lanes) {
      const lanes = Object.entries(value.lanes)
        .filter(([, on]) => on)
        .map(([lane]) => lane);
      extra = lanes.length ? ` · granted lanes: ${lanes.join(', ')}` : ' · (no terminal grant on this credential)';
    } else if (Array.isArray(value?.configuredProviders)) {
      extra = ` · providers ${value.configuredProviders.join(',') || 0}`;
    } else if (value?.configuredProviders != null) {
      extra = ` · providers ${value.configuredProviders}`;
    } else if (Array.isArray(value?.drivers)) {
      const ids = value.drivers.map((d) => (typeof d === 'string' ? d : d.id)).filter(Boolean);
      if (ids.length) extra = ` · ${ids.join(', ')}`;
    }
    lines.push(`  ${key.padEnd(14)} ${available}${extra}`);
  }
  const catalog = caps.account?.capability_catalog;
  if (catalog?.state === 'verified') lines.push(`  Live scope catalog: ${catalog.capabilities.length} definitions (not executable permissions)`);
  const inventory = caps.account?.provider_inventory;
  if (inventory?.state === 'observed') {
    lines.push('  Account plugin installations (recorded state)');
    for (const row of inventory.installations || []) lines.push(`    ${row.plugin_key} · ${row.setup_status} · ${row.health_status} · ${row.enabled ? 'enabled' : 'disabled'}`);
    for (const grant of inventory.grants || []) lines.push(`    ${grant.provider_key} grant · ${grant.revoked_at ? 'revoked' : 'recorded'} · ${grant.scopes.length} scopes`);
  }
  if (caps.cloudflare?.granted_count != null) lines.push(`  Cloudflare hosted grant: ${caps.cloudflare.granted_count} / ${caps.cloudflare.offered_count??'unknown'} offered scopes`);
  for (const [id, probe] of Object.entries(caps.cloudflare?.probes || {})) {
    lines.push(`    ${id} · ${probe.verified ? 'read probe verified' : probe.status || 'unverified'}`);
  }
  if (status.capabilities?.edit) {
    lines.push('');
    lines.push('  Edit capabilities');
    for (const [key, cmd] of Object.entries(status.capabilities.edit)) {
      lines.push(`  ${key.padEnd(18)} ${cmd}`);
    }
  }
  lines.push('');
  lines.push('  Provider credentials');
  for (const row of status.provider_credentials || []) {
    const state = row.configured ? 'available' : row.error ? `blocked (${row.error})` : 'not configured';
    const source = row.source ? ` · ${row.source}` : '';
    const label = row.provider === 'agentsam' ? (row.kind === 'service' ? 'AgentSam (service key)' : 'AgentSam (account key)') : String(row.provider);
    lines.push(`  ${label.padEnd(28)} ${state}${source}`);
  }
  lines.push('');
  lines.push('  Secret values are never printed by whoami.');
  lines.push('');
  return lines.join('\n');
}

/**
 * Describe the account-key operation context without invalidating a separate session.
 */
export function describeAuthShadow(status = {}) {
  const browser = status.browser_session || {};
  const active = status.active_auth || {};
  const apiKey = status.api_key || {};
  if (!browser.configured) return null;
  if (active.kind === 'agentsam_browser_oauth' || active.kind === 'browser_oauth') return null;
  if (!(active.kind === 'agentsam_api_key' || active.kind === 'api_key')) return null;

  const lines = [
    '  Authority lanes',
    `  Current authoritative credential`,
    `    agentsam_api_key · ${apiKey.source || active.source || 'environment'}`,
    '',
    '  agentsam_browser_oauth',
    `    available${browser.expired ? ' · expired' : ''}${browser.refreshable ? ' · refreshable' : ''} but not currently authoritative`,
    browser.email ? `    email ${browser.email}` : '    email (resolve via agentsam whoami after login)',
    '',
    '  Credential roles',
    '    AGENTSAM_API_KEY is the account credential; the browser session is independent interactive authority.',
    '',
    '  Options',
    '    agentsam whoami --authority api-key',
    '    agentsam whoami --authority session',
    '    agentsam credentials audit',
  ];
  return lines;
}

/**
 * Post-login summary: verify the session independently of the account key.
 */
export function renderLoginResult(status = {}) {
  const verified = status.login?.session_verified === true;
  const lines = [
    '',
    verified ? '  ✓ AgentSam login session verified' : '  ✗ AgentSam login not verified',
    '',
  ];
  if (!verified) {
    const detail = status.login?.verification_error || status.active_auth?.error;
    if (detail) lines.push('  Verification    ' + detail);
    lines.push('  No successful login is reported until the new session is accepted by /api/sdk/context.');
    lines.push('');
    return lines.join('\n');
  }

  const sessionKind = status.login?.session_kind || status.browser_session?.kind || null;
  lines.push('  Verified session ' + (sessionKind || 'AgentSam account session'));
  if (status.login?.verified_account_id) lines.push('  Verified account  ' + status.login.verified_account_id);
  lines.push('');

  const shadow = describeAuthShadow(status);
  if (shadow) {
    lines.push('  Current authoritative credential');
    lines.push('    agentsam_api_key · ' + (status.api_key?.source || status.active_auth?.source || 'environment'));
    if (status.active_auth?.valid === false && status.active_auth?.error) {
      lines.push('    rejected · ' + status.active_auth.error);
    }
    lines.push('');
    lines.push('  ' + (sessionKind || 'agentsam_browser_oauth'));
    lines.push('    saved and independently verified; not currently authoritative');
    lines.push('');
    lines.push('  Why?');
    lines.push('    The account request selected AGENTSAM_API_KEY. Both credential roles remain configured.');
    lines.push('');
    lines.push('  Options');
    lines.push('    agentsam whoami --authority api-key');
    lines.push('    agentsam whoami --authority session');
    lines.push('    agentsam credentials audit');
    lines.push('');
  } else if (status.active_auth?.kind === 'agentsam_local_studio_session') {
    lines.push('  Current authoritative credential');
    lines.push('    agentsam_local_studio_session');
    lines.push('');
  } else if (status.active_auth?.kind === 'agentsam_browser_oauth' || status.active_auth?.kind === 'browser_oauth') {
    lines.push('  Current authoritative credential');
    lines.push('    agentsam_browser_oauth');
    lines.push('');
  } else if (status.active_auth?.kind === 'agentsam_api_key' || status.active_auth?.kind === 'api_key') {
    lines.push('  Current authoritative credential');
    lines.push('    agentsam_api_key · ' + (status.active_auth?.source || 'runtime'));
    if (status.active_auth?.valid === false && status.active_auth?.error) {
      lines.push('    rejected · ' + status.active_auth.error);
    }
    lines.push('    The new account session was verified independently and remains saved.');
    lines.push('');
  } else {
    lines.push('  Current authoritative credential');
    lines.push('    ' + (status.authLabel || status.active_auth?.kind || 'unknown') + ' · ' + (status.active_auth?.source || 'runtime'));
    lines.push('');
  }
  return lines.join('\n');
}

export async function runWhoami(argv = [], options = {}) {
  const args = [...argv];
  const roleIndex = args.indexOf('--authority');
  const credentialRole = roleIndex >= 0 ? args.splice(roleIndex, 2)[1] : options.credentialRole;
  if (roleIndex >= 0 && !credentialRole) throw usageError('whoami --authority requires a role', { command: 'whoami' });
  if (credentialRole && !['api-key', 'session', 'account'].includes(credentialRole)) throw usageError('whoami --authority requires api-key, session or account', { command: 'whoami' });
  const allowed = new Set(['--json','--local']);
  const unknown = args.filter((arg) => !allowed.has(arg));
  if (unknown.length) throw usageError(`unknown whoami option: ${unknown[0]}`, { command: 'whoami' });
  const status = await collectWhoami({ ...options, credentialRole, local:args.includes('--local') });
  const write = options.write || ((text) => process.stdout.write(text));
  if (argv.includes('--json')) writeLine(write, JSON.stringify(status, null, 2));
  else write(renderWhoami(status));
  return status;
}
