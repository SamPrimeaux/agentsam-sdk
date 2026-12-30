/**
 * Safe credentials / auth inventory — names, health, drift. Never returns secret values.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listProviderCredentialStatus, PROVIDER_CREDENTIALS } from './provider-credentials.js';
import { resolveAccountApiKey, describeAccountSession } from './account-session.js';
import { studioRequest } from '../remote-control/studio-client.js';
import { projectCryptographicAuthority } from '../remote-control/cryptographic-authority.js';
import { collectModelsStatus } from '../commands/models.js';
import { collectHostedProviderEvidence } from '../providers/account-provider-evidence.js';
import {
  remediateGithubTokenShadow,
  remediateProviderFailure,
} from './provider-command-remediation.js';

const execFileAsync = promisify(execFile);

function clean(value) {
  return value == null ? '' : String(value).trim();
}

function homeDirectory(options = {}) {
  return path.resolve(
    clean(options.home) || clean(options.env?.HOME) || clean(options.env?.USERPROFILE) || os.homedir(),
  );
}

async function tryExec(cmd, args, { env, timeoutMs = 8000, stripGithubToken = false } = {}) {
  try {
    const childEnv = { ...env };
    if (stripGithubToken) {
      delete childEnv.GITHUB_TOKEN;
      delete childEnv.GH_TOKEN;
      delete childEnv.GITHUB_PAT;
    }
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      timeout: timeoutMs,
      env: childEnv,
      maxBuffer: 1024 * 1024,
    });
    return { ok: true, stdout: String(stdout || '').trim(), stderr: String(stderr || '').trim() };
  } catch (error) {
    return {
      ok: false,
      stdout: String(error?.stdout || '').trim(),
      stderr: String(error?.stderr || error?.message || '').trim(),
      code: error?.code ?? null,
    };
  }
}

function presence(env, name) {
  return Boolean(clean(env?.[name]));
}

function envdVarNames(home) {
  const dir = path.join(home, '.agentsam', 'env.d');
  /** @type {Record<string, string[]>} */
  const byFile = {};
  if (!fs.existsSync(dir)) return byFile;
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.env')) continue;
    const full = path.join(dir, name);
    try {
      const text = fs.readFileSync(full, 'utf8');
      const vars = [];
      for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=/);
        if (match) vars.push(match[1]);
      }
      byFile[name] = vars.sort();
    } catch {
      byFile[name] = [];
    }
  }
  return byFile;
}

async function auditGithub({ env, verify, noNetwork, execute = tryExec }) {
  const envTokenPresent = presence(env, 'GITHUB_TOKEN') || presence(env, 'GH_TOKEN') || presence(env, 'GITHUB_PAT');
  const row = {
    provider: 'github',
    configured: false,
    mechanisms: [],
    drift: [],
    verified: null,
    scopes: [],
    account: null,
    remediation: null,
  };

  if (envTokenPresent) {
    row.mechanisms.push({ type: 'env_token', vars: ['GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_PAT'].filter((n) => presence(env, n)) });
    row.configured = true;
  }

  if (noNetwork || !verify) {
    if (!envTokenPresent) row.configured = null;
    if (envTokenPresent) {
      row.drift.push({
        code: 'env_token_may_shadow_keyring',
        severity: 'medium',
        message: 'GITHUB_TOKEN/GH_TOKEN is set; gh prefers it over macOS keyring OAuth.',
      });
    }
    return row;
  }

  const withEnv = await execute('gh', ['auth', 'status'], { env });
  const withoutEnv = await execute('gh', ['auth', 'status'], { env, stripGithubToken: true });

  const envHealthy = withEnv.ok && /Logged in to github\.com/i.test(`${withEnv.stdout}\n${withEnv.stderr}`) && !/token in GITHUB_TOKEN is invalid/i.test(`${withEnv.stdout}\n${withEnv.stderr}`);
  const keyringHealthy =
    withoutEnv.ok &&
    /Logged in to github\.com/i.test(`${withoutEnv.stdout}\n${withoutEnv.stderr}`);

  if (keyringHealthy) {
    row.mechanisms.push({ type: /keyring/i.test(`${withoutEnv.stdout}\n${withoutEnv.stderr}`) ? 'keyring_oauth' : 'native_cli_session', vars: [] });
    row.configured = true;
    const scopeMatch = `${withoutEnv.stdout}\n${withoutEnv.stderr}`.match(/Token scopes:\s*'([^']+)'/i)
      || `${withoutEnv.stdout}\n${withoutEnv.stderr}`.match(/Token scopes:\s*([^\n]+)/i);
    if (scopeMatch) {
      row.scopes = scopeMatch[1].split(/',\s*'|,\s*/).map((s) => s.replace(/'/g, '').trim()).filter(Boolean);
    }
    const acct = `${withoutEnv.stdout}\n${withoutEnv.stderr}`.match(/Logged in to github\.com account (\S+)/i);
    if (acct) row.account = acct[1];
  }

  if (envTokenPresent && !envHealthy && keyringHealthy) {
    row.drift.push({
      code: 'stale_env_token_shadows_keyring',
      severity: 'high',
      message: 'GITHUB_TOKEN is invalid and shadows a healthy keyring OAuth session.',
    });
    row.verified = false;
    row.remediation = remediateGithubTokenShadow({
      envTokenPresent: true,
      keyringHealthy: true,
      scopes: row.scopes,
    });
  } else if (envTokenPresent && envHealthy) {
    row.verified = true;
  } else if (keyringHealthy) {
    row.verified = true;
  } else if (envTokenPresent && !['ENOENT','ETIMEDOUT'].includes(withEnv.code)) {
    row.verified = false;
    row.drift.push({
      code: 'env_token_not_confirmed',
      severity: 'high',
      message: 'GITHUB_TOKEN/GH_TOKEN is present; gh did not confirm this credential.',
    });
  }

  if (envTokenPresent && ['ENOENT','ETIMEDOUT'].includes(withEnv.code)) row.probe_error = 'native_github_probe_unavailable';
  if (!envTokenPresent && !keyringHealthy) {
    row.configured = null;
    row.verified = false;
    row.probe_error = 'native_github_session_not_confirmed';
  }

  if (verify && keyringHealthy) {
    const user = await execute('gh', ['api', 'user', '--jq', '{login:.login,type:.type}'], {
      env,
      stripGithubToken: envTokenPresent && !envHealthy,
    });
    if (user.ok) {
      try {
        const parsed = JSON.parse(user.stdout);
        row.account = parsed.login || row.account;
      } catch {
        /* ignore */
      }
    }
  }

  return row;
}

async function auditGcloud({ env, verify, noNetwork, execute = tryExec }) {
  const row = {
    provider: 'google_cloud',
    configured: false,
    mechanisms: [],
    drift: [],
    verified: null,
    project_id: null,
    region: null,
    zone: null,
    projects_visible: null,
    instances_visible: null,
  };

  if (noNetwork || !verify) {
    row.configured = null;
    row.mechanisms.push({ type: 'gcloud_cli_unprobed', vars: [] });
    return row;
  }

  const auth = await execute('gcloud', ['auth', 'list', '--filter=status:ACTIVE', '--format=value(account)'], { env });
  if (auth.ok && auth.stdout) {
    row.configured = true;
    row.mechanisms.push({ type: 'gcloud_user_session', vars: [] });
    // Local active-account discovery does not verify the Google credential.
    // Do not store the account email in names-only mode callers can strip; keep for verify.
    row.account_configured = true;
  }

  const project = await execute('gcloud', ['config', 'get-value', 'project'], { env });
  if (project.ok && project.stdout && project.stdout !== '(unset)') {
    row.project_id = project.stdout;
  }
  const region = await execute('gcloud', ['config', 'get-value', 'compute/region'], { env });
  if (region.ok && region.stdout && region.stdout !== '(unset)') row.region = region.stdout;
  const zone = await execute('gcloud', ['config', 'get-value', 'compute/zone'], { env });
  if (zone.ok && zone.stdout && zone.stdout !== '(unset)') row.zone = zone.stdout;

  if (!row.configured) row.configured = null;
  if (verify && !noNetwork && row.configured) {
    const projects = await execute('gcloud', ['projects', 'list', '--format=value(projectId)'], { env, timeoutMs: 20000 });
    if (projects.ok) {
      row.projects_visible = projects.stdout.split('\n').filter(Boolean).length;
      row.verified = true;
    } else {
      row.verified = false;
      row.probe_error = 'gcloud_project_list_not_confirmed';
    }
    if (!row.project_id) return row;
    const instances = await execute(
      'gcloud',
      ['compute', 'instances', 'list', '--project', row.project_id, '--format=value(name)'],
      { env, timeoutMs: 20000 },
    );
    if (instances.ok) {
      row.instances_visible = instances.stdout.split('\n').filter(Boolean).length;
    } else if (/PERMISSION_DENIED/i.test(instances.stderr)) {
      row.verified = false;
      row.drift.push({
        code: 'compute_permission_denied',
        severity: 'high',
        message: 'compute.instances.list denied for active project.',
      });
      row.remediation = remediateProviderFailure({
        stderr: instances.stderr,
        projectId: row.project_id,
        argv: ['gcloud', 'compute', 'instances', 'list'],
      });
    }
  }

  return row;
}

async function auditCloudflare({ env, home, verify, noNetwork, providers, execute = tryExec, fetchImpl, disableOsStore }) {
  const status = providers.find((p) => p.provider === 'cloudflare') || {};
  const row = {
    provider: 'cloudflare',
    configured: Boolean(status.configured),
    source: status.source || null,
    env_var: 'CLOUDFLARE_API_TOKEN',
    account_id: status.account_id || null,
    verified: null,
    auth_type: null,
    mechanisms: status.configured
      ? [{ type: status.source === 'environment' ? 'api_token_env' : status.source || 'configured', vars: ['CLOUDFLARE_API_TOKEN'] }]
      : [],
    drift: [],
  };

  row.direct_token = { configured: row.configured, source: row.source, verified: null };
  row.native_oauth = { configured: null, verified: null };
  if (!verify || noNetwork) {
    if (!row.configured) row.configured = null;
    return row;
  }

  const nativeEnv = { ...env };
  delete nativeEnv.CLOUDFLARE_API_TOKEN;
  delete nativeEnv.CLOUDFLARE_API_KEY;
  delete nativeEnv.CF_API_TOKEN;
  delete nativeEnv.CF_API_KEY;
  const native = await execute('wrangler', ['whoami'], { env: nativeEnv, timeoutMs: 12000 });
  const nativeText = native.stdout + '\n' + native.stderr;
  if (native.ok && /OAuth/i.test(nativeText) && /logged in/i.test(nativeText)) {
    row.native_oauth = { configured: true, verified: true };
    row.mechanisms.push({ type: 'wrangler_oauth', vars: [] });
  } else row.native_oauth = { configured: null, verified: false, reason: 'native_oauth_not_confirmed' };
  // A native OAuth result must not certify a separately stored BYOK API token.
  if (row.direct_token.configured) {
    const { resolveProviderCredential } = await import('./provider-credentials.js');
    const credential = resolveProviderCredential('cloudflare', { env, home, disableOsStore });
    if (credential.value && credential.account_id) {
      try {
        const { CloudflareApiClient } = await import('../../packages/connectors/cfoa/src/index.js');
        const { probeCloudflareCore } = await import('../commands/cloudflare.js');
        const probes = await probeCloudflareCore(new CloudflareApiClient({ apiToken: credential.value, accountId: credential.account_id, fetchImpl: fetchImpl || globalThis.fetch }));
        row.direct_token = { ...row.direct_token, probes,
          verified: Object.values(probes).some(probe => probe.verified === true) ? true : null };
      } catch { row.direct_token.reason = 'direct_token_probe_unavailable'; }
    } else row.direct_token.reason = 'provider_account_unresolved';
  }
  row.configured = row.direct_token.configured || row.native_oauth.configured || null;
  row.verified = row.direct_token.verified === true || row.native_oauth.verified === true
    ? true : row.native_oauth.verified === false ? false : null;
  row.auth_type = row.native_oauth.verified ? 'oauth' : row.direct_token.verified ? 'api_token_read_probe' : null;
  // Report exact probe state; never infer complete token permissions from whoami.

  return row;
}

async function auditPlatformRole(role, configured, options) {
  const result = { configured: Boolean(configured), verified: null,
    state: configured ? 'configured_unverified' : 'not_configured' };
  if (!configured || options.noNetwork) return result;
  try {
    const data = await (options.requestStudio || studioRequest)('/api/sdk/context?include=capabilities&probe=asrust', {
      authorityMode: role, env: options.env, home: options.home,
      root: options.root, fetchImpl: options.fetchImpl,
    });
    if (data?.authenticated !== true || !data?.account_id || (role === 'api-key' && data.auth_type !== 'api_key') || (role === 'session' && data.auth_type !== 'local_studio_session')) return { ...result, state: 'unverified' };
    return { configured: true, verified: true, state: 'identity_verified',
      account_id: data.account_id, auth_type: data.auth_type || null,
      scopes: data.tokenPermissions || data.token_permissions || [],
      cryptographic_authority: projectCryptographicAuthority(data),
      catalog_state: data.capability_catalog?.state || 'unavailable',
      provider_inventory_state: data.provider_inventory?.state || 'unavailable',
      recorded_installations: data.provider_inventory?.installations?.length ?? null,
      recorded_grants: data.provider_inventory?.grants?.length ?? null };
  } catch (error) {
    return { ...result, verified: false, state: error?.status === 401 || error?.status === 403 ? 'rejected' : 'probe_failed',
      http_status: error?.status || null };
  }
}

/**
 * @param {{
 *   env?: NodeJS.ProcessEnv,
 *   home?: string,
 *   verify?: boolean,
 *   drift?: boolean,
 *   namesOnly?: boolean,
 *   noNetwork?: boolean,
 * }} [options]
 */
export async function collectCredentialsAudit(options = {}) {
  const env = options.env || process.env;
  const home = homeDirectory({ env, home: options.home });
  const verify = options.verify === true;
  const drift = options.drift !== false;
  const namesOnly = options.namesOnly === true;
  // Network probes only when --verify is set (unless --no-network forces offline).
  const noNetwork = options.noNetwork === true || !verify;

  const providers = listProviderCredentialStatus({ env, home, disableOsStore: options.disableOsStore, localVaultKey: options.localVaultKey });
  const apiKey = resolveAccountApiKey({ env, home, disableOsStore: options.disableOsStore, localVaultKey: options.localVaultKey });
  const browserSession = describeAccountSession({ env, home });
  const bridge = providers.find(row => row.provider === 'agentsam' && row.kind === 'service') || {};
  const storedAccount = providers.find(row => row.provider === 'agentsam' && row.kind === 'account') || {};

  const shellPresence = {
    AGENTSAM_API_KEY: presence(env, 'AGENTSAM_API_KEY'),
    AGENTSAM_BRIDGE_KEY: presence(env, 'AGENTSAM_BRIDGE_KEY'),
    CLOUDFLARE_API_TOKEN: presence(env, 'CLOUDFLARE_API_TOKEN'),
    CLOUDFLARE_ACCOUNT_ID: presence(env, 'CLOUDFLARE_ACCOUNT_ID'),
    GITHUB_TOKEN: presence(env, 'GITHUB_TOKEN'),
    GH_TOKEN: presence(env, 'GH_TOKEN'),
    OPENAI_API_KEY: presence(env, 'OPENAI_API_KEY'),
    ANTHROPIC_API_KEY: presence(env, 'ANTHROPIC_API_KEY'),
    GEMINI_API_KEY: presence(env, 'GEMINI_API_KEY'),
    CURSOR_API_KEY: presence(env, 'CURSOR_API_KEY'),
    IAM_CLIENT_ID: presence(env, 'IAM_CLIENT_ID'),
    IAM_CLIENT_SECRET: presence(env, 'IAM_CLIENT_SECRET'),
    IAM_OAUTH_ISSUER: presence(env, 'IAM_OAUTH_ISSUER'),
    IAM_ORIGIN: presence(env, 'IAM_ORIGIN'),
  };

  const probeOptions = { env, home, verify, noNetwork: noNetwork || options.local !== true, execute: options.execute, fetchImpl: options.fetchImpl, disableOsStore: options.disableOsStore };
  const [github, google_cloud, cloudflare, accountRole, sessionRole, modelStatus, hosted] = await Promise.all([
    auditGithub(probeOptions),
    auditGcloud(probeOptions),
    auditCloudflare({ ...probeOptions, providers }),
    auditPlatformRole('api-key', Boolean(apiKey.value || apiKey.error), { ...options, env, home, noNetwork }),
    auditPlatformRole('session', browserSession.configured, { ...options, env, home, noNetwork }),
    !noNetwork && options.local === true ? (options.modelStatusLoader || collectModelsStatus)({ env, home, discoverRemote: true, includeLocal: false, includeAccount: false, providerFetchImpl: options.fetchImpl }).catch(() => null) : Promise.resolve(null),
    (options.hostedLoader || collectHostedProviderEvidence)({...options,env,home,noNetwork}).catch(()=>({state:'unavailable',plane:'account'})),
  ]);

  const driftRows = [];
  if (drift) {
    if (shellPresence.IAM_ORIGIN && !shellPresence.IAM_OAUTH_ISSUER) {
      driftRows.push({
        code: 'iam_origin_without_issuer',
        severity: 'low',
        message: 'IAM_ORIGIN is set without IAM_OAUTH_ISSUER; issuer is canonical.',
      });
    }
    if (shellPresence.GITHUB_TOKEN || shellPresence.GH_TOKEN) {
      driftRows.push({
        code: 'github_env_token_present',
        severity: github.drift.some((d) => d.code === 'stale_env_token_shadows_keyring') ? 'high' : 'medium',
        message: 'Shell GitHub token variables are set; prefer keyring OAuth unless intentionally using a PAT.',
      });
    }
    for (const row of [...(github.drift || []), ...(google_cloud.drift || []), ...(cloudflare.drift || [])]) {
      driftRows.push({ ...row, provider: row.provider || undefined });
    }
  }

  const report = {
    schema_version: 'agentsam-credentials-audit-v1',
    generated_at: new Date().toISOString(),
    options: {
      verify,
      drift,
      names_only: namesOnly,
      no_network: noNetwork || !verify,
      local_probe: options.local === true,
    },
    hosted: namesOnly ? {state:hosted.state,plane:'account',cloudflare:{state:hosted.cloudflare?.state,granted_count:hosted.cloudflare?.granted_count,offered_count:hosted.cloudflare?.offered_count},model_inventory:hosted.model_inventory} : hosted,
    agentsam: {
      api_key_configured: Boolean(apiKey.value || apiKey.source || storedAccount.configured),
      api_key_source: apiKey.source || storedAccount.source || null,
      api_key_error: apiKey.error || null,
      bridge_key_configured: Boolean(bridge.configured),
      bridge_key_source: bridge.source || null,
      roles: { account: !apiKey.value && !apiKey.error && storedAccount.configured ? { ...accountRole, configured: true, state: 'stored_not_loaded' } : accountRole, session: sessionRole, service: {
        configured: Boolean(bridge.configured), verified: null,
        state: bridge.configured ? 'requires_subject_specific_probe' : 'optional_not_configured',
      } },
    },
    shell_presence: shellPresence,
    env_d_variable_names: envdVarNames(home),
    provider_credentials: providers.map((row) => ({
      provider: row.provider,
      label: row.label,
      configured: row.configured,
      source: row.source,
      env: row.env,
      account_id: row.account_id || null,
      error: row.error || null,
      kind: row.kind || null,
      slot: row.slot,
      verification: row.error ? 'blocked' : modelStatus?.discovery?.[row.slot || row.provider]?.ok ? 'inventory_verified'
        : modelStatus?.discovery?.[row.slot || row.provider]?.attempted ? 'probe_failed'
        : row.configured ? 'unverified' : 'not_configured',
    })),
    provider_catalog: Object.keys(PROVIDER_CREDENTIALS),
    github,
    google_cloud,
    cloudflare,
    drift: driftRows,
    coverage: {
      state: 'partial',
      network: noNetwork ? 'skipped' : 'read_probes_attempted',
      unchecked: [
        ...(noNetwork ? ['account_and_provider_live_credentials', 'github_native_session', 'gcloud_native_session', 'wrangler_native_oauth'] : []),
        'service_subject_authorization', 'asrust_kms_operations', 'hosted_plugin_effective_grants', 'resource_level_write_authority',
        ...(options.local !== true ? ['machine_local_live_provider_probes'] : []),
        ...(hosted.provider_inventory?.verification?.state!=='observed'?['github_and_google_cloud_live_hosted_resource_probes']:[]),
      ],
      note: 'No drift finding is not proof of complete credential or permission coverage.',
    },
    remediations: [github.remediation, google_cloud.remediation].filter(Boolean),
  };

  if (namesOnly) {
    // Strip any accidental identity detail beyond names/counts.
    for (const role of Object.values(report.agentsam.roles || {})) { if (role.account_id) role.account_id = '[resolved]'; }
    if (report.github) {
      report.github.account = report.github.account ? '[resolved]' : null;
    }
    if (report.google_cloud) {
      report.google_cloud.account_configured = Boolean(report.google_cloud.account_configured || report.google_cloud.configured);
      delete report.google_cloud.account;
    }
  }

  return report;
}

export function renderCredentialsAudit(report) {
  const lines = [
    '',
    '  Agent Sam · credentials audit',
    '',
    `  verify ${report.options.verify ? 'on' : 'off'} · drift ${report.options.drift ? 'on' : 'off'} · network ${report.options.no_network ? 'off' : 'on'}`,
    '',
  ];

  lines.push('  Platform');
  lines.push(`    AGENTSAM_API_KEY     ${report.agentsam.api_key_configured ? 'configured' : 'missing'}${report.agentsam.api_key_source ? ` · ${report.agentsam.api_key_source}` : ''}`);
  lines.push(`    AGENTSAM_BRIDGE_KEY  ${report.agentsam.bridge_key_configured ? 'configured' : 'optional; not configured'}${report.agentsam.bridge_key_source ? ' · ' + report.agentsam.bridge_key_source : ''}`);
  for (const [role, state] of Object.entries(report.agentsam.roles || {})) {
    lines.push(`    ${role.padEnd(20)} ${state.state}${state.scopes ? ' · scopes: ' + (state.scopes.join(', ') || '(none)') : ''}`);
    if (state.cryptographic_authority) {
      const crypto = state.cryptographic_authority;
      lines.push('      credential authority: ' + crypto.source + ' · ASRust: ' + crypto.binding_state + ' · KMS: ' + crypto.kms_state);
      lines.push('      exact KMS scopes: ' + (crypto.explicit_kms_scopes.join(', ') || '(none)') + ' · operations unverified');
    }
    if (state.catalog_state) lines.push(`      catalog: ${state.catalog_state} · hosted provider inventory: ${state.provider_inventory_state}`);
  }
  lines.push('');

  lines.push('  Hosted account connections (primary)');
  lines.push('    '+(report.hosted?.state || 'unverified'));
  const inv=report.hosted?.provider_inventory;
  if(inv) {
    lines.push('    plugin grant inventory: '+inv.state);
    for(const grant of inv.grants||[]) lines.push(`    ${grant.provider_key} · ${grant.revoked_at?'revoked':'recorded OAuth grant'} · ${grant.scopes?.length||0} scopes`);
    lines.push('    vault: '+(inv.vault?.state||'unavailable')+' · '+(inv.vault?.credentials?.length??'unknown')+' records');
    for(const row of inv.vault?.credentials||[]) lines.push('      '+(row.provider||'unclassified')+' · stored credential; operation unverified');
    lines.push('    sign-in provider links: '+(inv.identity_connections?.state||'unavailable'));
    for(const row of inv.identity_connections?.connections||[]) lines.push('      '+row.provider+' · recorded link; resource access unverified');
    lines.push('    cloud connections: '+(inv.cloud_connections?.state||'unavailable'));
    lines.push('    hosted provider probes: '+(inv.verification?.state||'unavailable on host'));
    for(const [provider,view] of Object.entries(inv.verification?.providers||{})) {
      lines.push('      '+provider+' · '+view.state);
      for(const conn of view.connections||[]) lines.push('        '+conn.status+' · '+(conn.resource_probe?.operation||'resource probe')+' · '+conn.resource_probe?.state);
    }
    for(const row of inv.cloud_connections?.connections||[]) lines.push('      '+row.provider+' · '+row.status+' · recorded connection');
  }
  const cf=report.hosted?.cloudflare;
  if(cf) {
    lines.push(`    Cloudflare selected grant: ${cf.granted_count??'unknown'} / ${cf.offered_count??'unknown'} offered scopes · ${cf.state}`);
    for(const [key,probe] of Object.entries(cf.probes||{})) lines.push('      '+key+' · '+(probe.verified?'read verified':probe.status));
  }
  lines.push('    account models: '+(report.hosted?.model_inventory?.count??'unverified'));
  lines.push('');
  lines.push('  Machine-local providers (independent; never override account settings)');
  for (const row of report.provider_credentials || []) {
    const mark = row.verification === 'inventory_verified' ? '✓' : row.error ? '✕' : row.configured ? '?' : '○';
    lines.push(`    ${mark} ${String(row.label || row.provider).padEnd(18)} ${row.error ? 'blocked · ' + row.error : row.configured ? (row.source || 'configured') + ' · ' + row.verification : 'not configured'}`);
  }
  lines.push('');

  lines.push('  Local GitHub');
  lines.push(`    configured   ${report.github?.configured == null ? 'unknown' : report.github?.configured ? 'yes' : 'no'}`);
  lines.push(`    verified     ${report.github?.verified == null ? 'skipped' : report.github.verified ? 'yes' : 'no'}`);
  if (report.github?.scopes?.length) lines.push(`    scopes       ${report.github.scopes.join(', ')}`);
  if (report.github?.account && !report.options.names_only) lines.push(`    account      ${report.github.account}`);
  lines.push('');

  lines.push('  Local Google Cloud');
  lines.push(`    configured   ${report.google_cloud?.configured == null ? 'unknown' : report.google_cloud?.configured ? 'yes' : 'no'}`);
  lines.push(`    verified     ${report.google_cloud?.verified == null ? 'skipped' : report.google_cloud.verified ? 'yes' : 'no'}`);
  if (report.google_cloud?.project_id) lines.push(`    project      ${report.google_cloud.project_id}`);
  if (report.google_cloud?.projects_visible != null) lines.push(`    projects     ${report.google_cloud.projects_visible} visible`);
  if (report.google_cloud?.instances_visible != null) lines.push(`    instances    ${report.google_cloud.instances_visible} visible`);
  lines.push('');

  lines.push('  Local Cloudflare');
  lines.push(`    configured   ${report.cloudflare?.configured == null ? 'unknown' : report.cloudflare?.configured ? 'yes' : 'no'}`);
  lines.push(`    verified     ${report.cloudflare?.verified == null ? 'skipped' : report.cloudflare.verified ? 'yes' : 'no'}`);
  for (const [label, item] of [['direct token', report.cloudflare?.direct_token], ['native OAuth', report.cloudflare?.native_oauth]]) {
    if (item) lines.push(`    ${label.padEnd(14)} ${item.verified === true ? 'verified (read)' : item.verified === false ? 'not confirmed' : 'unverified'}`);
  }
  if (report.cloudflare?.auth_type) lines.push(`    auth type    ${report.cloudflare.auth_type}`);
  lines.push('');

  if (report.drift?.length) {
    lines.push('  Drift');
    for (const row of report.drift) {
      lines.push(`    ✕ [${row.severity || 'info'}] ${row.code} — ${row.message}`);
    }
    lines.push('');
  } else {
    lines.push('  Drift');
    lines.push('    No findings in checked sources; verification is incomplete.');
    lines.push('');
  }

  if (report.env_d_variable_names && Object.keys(report.env_d_variable_names).length) {
    lines.push('  ~/.agentsam/env.d (names only)');
    for (const [file, vars] of Object.entries(report.env_d_variable_names)) {
      lines.push(`    ${file}: ${(vars || []).join(', ') || '(empty)'}`);
    }
    lines.push('');
  }

  lines.push('  Coverage');
  lines.push(`    ${report.coverage?.state || 'unknown'} · network ${report.coverage?.network || 'unknown'}`);
  for (const item of report.coverage?.unchecked || []) lines.push('    Unverified: ' + item);
  lines.push('');
  lines.push('  Next');
  if (report.options.no_network) lines.push('    agentsam credentials audit --verify --drift');
  lines.push('    agentsam whoami --authority api-key');
  lines.push('    agentsam whoami --authority session');
  if (!report.agentsam.bridge_key_configured) lines.push('    agentsam api-key bridge --scope health.diagnostics.read --store keychain --activate');
  if (report.options.local_probe && report.github?.verified !== true) lines.push('    gh auth status  # inspect the native GitHub session');
  if (report.options.local_probe && report.google_cloud?.verified !== true) lines.push('    gcloud auth list  # inspect the native Google Cloud session');
  if (report.options.local_probe && report.cloudflare?.verified !== true) lines.push('    agentsam cloudflare status --probe');

  lines.push('    agentsam cheat-sheet');
  lines.push('    docs: docs/contracts/environment-vocabulary.md');
  lines.push('');
  return lines.join('\n');
}
