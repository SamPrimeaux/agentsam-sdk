import { tryResolveGitContext } from '../../packages/agentsam-repository/src/git-context.js';
import { resolveAgentSamBaseUrl, resolveBridgeKey } from '../lib/bridge-client.js';
import { loadProjectRules } from '../lib/project-rules.js';
import { resolveAccountApiKey, describeAccountSession } from '../lib/account-session.js';
import { resolveCurrentAppContext } from '../lib/app-authority.js';
import { resolveProviderCredential } from '../lib/provider-credentials.js';

function parseArgs(argv = []) {
  const options = { json: false, cwd: process.cwd(), remote: 'origin' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') options.json = true;
    else if (arg === '--cwd') options.cwd = argv[++i] || options.cwd;
    else if (arg === '--remote') options.remote = argv[++i] || options.remote;
    else throw new Error(`unknown context option: ${arg}`);
  }
  return options;
}

export function buildContextReport(options = {}) {
  const env = options.env || process.env;
  const cwd = options.cwd || process.cwd();
  const git = tryResolveGitContext({ cwd, remote: options.remote || 'origin' });
  const rules = loadProjectRules(cwd);
  const accountKey = resolveAccountApiKey({ env, home: options.home });
  const browser = describeAccountSession({ env, home: options.home });
  const service = resolveProviderCredential('agentsam:service', { env, home: options.home });
  const app = resolveCurrentAppContext({ cwd });
  return {
    schemaVersion: 'agentsam-context-v2',
    git,
    rules: {
      found: rules.found,
      path: rules.path,
      chars: rules.chars,
      source_chars: rules.source_chars || 0,
      truncated: rules.truncated,
      hash: rules.hash,
    },
    authority: {
      app_host: app.host_origin || null,
      account_key: { configured: Boolean(accountKey.value), source: accountKey.source || null },
      browser_session: { configured: browser.configured, expired: browser.expired, kind: browser.kind },
      state: 'configuration_only',
    },
    bridge: {
      baseUrl: resolveAgentSamBaseUrl(env),
      configured: Boolean(resolveBridgeKey(env) || service.configured),
      valid_format: service.configured === true,
      source: service.source || null,
      role: 'scoped_service_only',
      auth: 'AGENTSAM_BRIDGE_KEY',
    },
  };
}

export async function runContext(argv = []) {
  const options = parseArgs(argv);
  const report = buildContextReport(options);

  if (options.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return report;
  }

  console.log('\n  Agent Sam context\n');
  if (report.git) {
    console.log(`  repo       ${report.git.repoFullName || report.git.root}`);
    console.log(`  root       ${report.git.root}`);
    console.log(`  revision   ${report.git.revisionSha}`);
    console.log(`  branch     ${report.git.branch || '(detached HEAD)'}`);
    console.log(`  dirty      ${report.git.dirty ? 'yes' : 'no'}`);
  } else {
    console.log('  repo       not inside a Git repository');
  }
  console.log(`  rules      ${report.rules.found ? `${report.rules.path} · ${report.rules.chars} chars` : 'none'}`);
  console.log(`  app host   ${report.authority.app_host || 'unresolved'}`);
  console.log(`  issuer     ${report.bridge.baseUrl}`);
  console.log(`  account    ${report.authority.account_key.configured ? 'key configured' : 'key not loaded'} · inspect: agentsam whoami --authority api-key`);
  console.log(`  session    ${report.authority.browser_session.configured ? 'stored' : 'not configured'} · inspect: agentsam whoami --authority session`);
  console.log(`  bridge     ${report.bridge.valid_format ? 'configured; service scope not verified' : report.bridge.configured ? 'invalid credential format' : 'optional; not configured'}`);
  if (!report.bridge.configured) console.log('             agentsam api-key bridge --scope health.diagnostics.read --store keychain --activate');
  console.log('  authority  local configuration only; use agentsam credentials audit for verification');
  console.log('');
  return report;
}
