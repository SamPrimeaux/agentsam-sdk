import pc from 'picocolors';
import { buildStatusActionPlan, formatStatusNextSteps } from '../status/actions.js';

const ANSI_RE = /\x1b\[[0-9;]*m/g;

function visibleLength(value) {
  return String(value).replace(ANSI_RE, '').length;
}

function trimMiddle(value, max = 44) {
  const text = String(value ?? '');
  if (text.length <= max) return text;
  const left = Math.ceil((max - 1) / 2);
  const right = Math.floor((max - 1) / 2);
  return `${text.slice(0, left)}…${text.slice(-right)}`;
}

function row(label, value, width = 58) {
  const body = ` ${pc.dim(label.padEnd(11))} ${value}`;
  const pad = Math.max(0, width - 2 - visibleLength(body));
  return `${pc.cyan('│')}${body}${' '.repeat(pad)}${pc.cyan('│')}`;
}

function state(ok, yes = 'ready', no = 'offline') {
  return ok ? pc.green(`● ${yes}`) : pc.dim(`○ ${no}`);
}

export function renderLocalStatus(status) {
  const width = 58;
  const title = ` Agent Sam · ${status.configured ? status.project : 'unconfigured directory'} `;
  const topFill = Math.max(0, width - 2 - title.length);
  const lines = [
    `${pc.cyan('╭')}${pc.bold(title)}${pc.cyan('─'.repeat(topFill))}${pc.cyan('╮')}`,
  ];

  if (!status.configured) {
    lines.push(row('project', pc.yellow('no .agentsam/config.json'), width));
    lines.push(row('root', trimMiddle(status.root), width));
    lines.push(row('next', pc.bold('agentsam init'), width));
    lines.push(`${pc.cyan('╰')}${pc.cyan('─'.repeat(width - 2))}${pc.cyan('╯')}`);
    return lines.join('\n');
  }

  lines.push(row('profile', `${status.lane || 'custom'} · ${status.agent || 'default'}`, width));
  lines.push(
    row(
      'git',
      status.git
        ? `${status.git.branch || 'detached'} · ${status.git.dirty ? pc.yellow('dirty') : pc.green('clean')} · ${String(status.git.revision || '').slice(0, 8)}`
        : pc.dim('not a git repository'),
      width,
    ),
  );
  lines.push(row('sqlite', `${state(status.db.ready)} · ${status.db.tables.length} tables`, width));
  const liveOk = status.live?.online === true;
  const apiLine = liveOk
    ? `${state(true, 'live')} · ${status.live.url}`
    : `${state(status.api.online)} · ${status.api.url}`;
  lines.push(row('api', apiLine, width));
  lines.push(row('pty', `${state(status.pty.online)} · ${status.pty.url.replace('/health', '')}`, width));
  lines.push(row('deploy', status.deployTarget || pc.dim('local only'), width));
  lines.push(`${pc.cyan('├')}${pc.cyan('─'.repeat(width - 2))}${pc.cyan('┤')}`);

  const actions = [];
  if (liveOk) {
    const liveApp = String(status.live?.url || '').replace(/\/(?:api\/)?health\/?$/i, '');
    if (liveApp) actions.push(`open ${liveApp}`);
    actions.push('agentsam cloudflare status');
  }
  if (!status.db.ready) actions.push('agentsam db init');
  if (!liveOk && !status.api.online && status.deployTarget !== 'cloudflare') actions.push('npm run dev');
  if (!liveOk && status.deployTarget === 'cloudflare') actions.push('agentsam cloudflare status');
  if (!status.pty.online) actions.push('npm run pty');
  if (!actions.length) actions.push('stack healthy');
  lines.push(row('next', pc.bold(actions.join(' · ')), width));
  lines.push(`${pc.cyan('╰')}${pc.cyan('─'.repeat(width - 2))}${pc.cyan('╯')}`);
  return lines.join('\n');
}

function yesNo(value, yes = 'ready', no = 'not ready') {
  return value ? pc.green(`● ${yes}`) : pc.yellow(`○ ${no}`);
}

/**
 * Person-facing runtime status. Default is progressive disclosure:
 * identity, one-line health, what is ready, real blockers only, and the
 * next runnable actions. The internal dump (every binding, vars/secrets
 * counts, state paths) is detail:'full' behind `agentsam status --verbose`.
 */
export function renderRuntimeStatus(status, { includeNext = true, detail = 'summary' } = {}) {
  if (detail !== 'full') return renderRuntimeSummary(status, { includeNext });
  return renderRuntimeFull(status, { includeNext });
}

function renderRuntimeSummary(status, { includeNext = true } = {}) {
  const checks = status.checks || {};
  const email = status.identity?.identity?.email;
  const authKind = status.identity?.active_auth?.kind;
  const lines = [
    `  ${pc.bold(`Agent Sam · ${status.local?.project || 'runtime'}`)}`,
    `  ${status.ready
      ? pc.green('Ready')
      : status.local_ready
        ? pc.green('Local Agent Sam available · connected features need setup')
        : pc.yellow('Local state needs setup or repair')}`,
    '',
    `  identity     ${email ? `${email}${authKind ? pc.dim(` · ${authKind}`) : ''}` : pc.yellow('not signed in')}`,
  ];

  const ready = [];
  if (checks.models) ready.push(`${status.model_summary?.verified_provider_models || 0} models`);
  if (checks.terminal) ready.push('terminal');
  const cloudflare = status.cloudflare || {};
  if (cloudflare.configured && cloudflare.health?.ok) {
    ready.push(`deployment ${cloudflare.worker_name || ''}${cloudflare.version?.number != null ? ` v${cloudflare.version.number}` : ''} healthy`.trim());
  }
  if (status.local?.git) {
    ready.push(`git ${status.local.git.branch || 'detached'} ${status.local.git.dirty ? 'dirty' : 'clean'}`);
  }
  if (ready.length) lines.push(`  ready        ${pc.green('●')} ${ready.join(' · ')}`);

  const blocked = [];
  if (!checks.account) blocked.push('not signed in — agentsam login');
  if (status.state_storage && !status.state_storage.migrated) blocked.push('local state not initialized');
  if (!checks.models) blocked.push('no verified model');
  if (cloudflare.bindings?.missing?.length) {
    blocked.push(`${cloudflare.bindings.missing.length} deployment binding(s) missing`);
  }
  if (cloudflare.configured && cloudflare.health && !cloudflare.health.ok) {
    blocked.push(`deployment health ${cloudflare.health.error || 'not verified'}`);
  }
  if (status.terminal?.error && !status.offline) blocked.push(`terminal: ${status.terminal.error}`);
  for (const item of blocked) lines.push(`  blocked      ${pc.yellow('○')} ${item}`);
  if (status.offline) lines.push(`  mode         ${pc.dim('offline snapshot; live state not verified')}`);

  if (includeNext) {
    const plan = buildStatusActionPlan(status);
    const actions = plan.actions.slice(0, 4);
    if (actions.length) {
      lines.push('', `  ${pc.bold('next')}`);
      for (const action of actions) {
        const command = action.id === 'open_health' ? `open ${action.command}` : action.command;
        lines.push(`    ${pc.cyan('$')} ${command}`);
      }
    }
  }
  lines.push(`  ${pc.dim('Full detail: agentsam status --verbose · skills: agentsam skills')}`);
  return lines.join('\n');
}

function renderRuntimeFull(status, { includeNext = true } = {}) {
  const lines = [
    `  ${pc.bold(`Agent Sam · ${status.local?.project || 'runtime'}`)}`,
    `  ${status.ready ? pc.green('Discovery checks passed · operation readiness evaluated separately') : status.local_ready ? pc.green('Local Agent Sam available · connected features need setup') : pc.yellow('Local state needs setup or repair')}`,
    '',
    `  account      ${yesNo(status.checks?.account, status.identity?.active_auth?.kind || 'authenticated', 'not authenticated')}`,
  ];
  if (status.state_storage) {
    lines.push(`  state        SQLite · ${status.state_storage.migrated ? 'migrated' : 'not initialized'} · ${status.state_storage.path}`);
    if (status.state_storage.actor_runtime) lines.push(`  actor       ${status.state_storage.actor_runtime}`);
  }
  if (status.identity?.identity?.email) lines.push(`  identity     ${status.identity.identity.email}`);
  if (status.identity?.api_key?.valid === false && status.identity?.active_auth?.kind === 'browser_oauth') {
    lines.push(`  auth note    ${pc.yellow('invalid environment API key ignored; browser OAuth is active')}`);
  }

  const configuredProviders = status.model_summary?.configured_providers || [];
  lines.push(`  models       ${yesNo(status.checks?.models, `${status.model_summary?.verified_provider_models || 0} provider-verified`, 'no verified model')}`);
  lines.push(`  providers    ${configuredProviders.length ? configuredProviders.join(', ') : pc.dim('none configured')}`);

  const terminal = status.terminal || {};
  lines.push(`  terminal     ${yesNo(status.checks?.terminal, `${terminal.active_connection_count || 0} active connections · local PTY ${terminal.local_pty?.online ? 'online' : 'offline'}`, 'no usable connection')}`);
  for (const connection of (terminal.connections || []).filter((row) => row.active).slice(0, 6)) {
    lines.push(`    ${connection.default ? '★' : '•'} ${connection.name || connection.id} · ${connection.kind || 'terminal'} · ${connection.health || 'unknown'}`);
  }
  if (terminal.error && !status.offline) lines.push(`  terminal err ${pc.yellow(terminal.error)}`);

  const cloudflare = status.cloudflare || {};
  if (cloudflare.configured) {
    const version = cloudflare.version?.number != null ? `v${cloudflare.version.number}` : 'version unknown';
    lines.push(`  deployment   ${yesNo(status.checks?.cloudflare, `${cloudflare.worker_name} · ${version}`, `${cloudflare.worker_name || 'Worker'} not verified`)}`);

    const hasLive = Array.isArray(cloudflare.bindings?.live) && cloudflare.bindings.live.length > 0;
    const summary = hasLive
      ? (cloudflare.bindings.match
          ? pc.green(`${cloudflare.bindings.live.length} live · declared contract satisfied`)
          : pc.yellow(`${cloudflare.bindings?.missing?.length || 0} missing`))
      : pc.dim(`${(cloudflare.bindings?.declared || []).length} declared contract bindings`);
    lines.push(`  bindings     ${summary}`);

    const liveBindings = cloudflare.bindings?.live || [];
    const declaredBindings = cloudflare.bindings?.declared || [];
    const declaredMap = new Map((Array.isArray(declaredBindings) ? declaredBindings : []).map((row) => [row.name, row]));

    const rawResources = (cloudflare.bindings?.resources && cloudflare.bindings.resources.length > 0)
      ? cloudflare.bindings.resources
      : (liveBindings.length > 0 ? liveBindings : declaredBindings).filter(
          (r) => r.type !== 'plain_text' && r.type !== 'json' && r.type !== 'secret_text' && r.type !== 'secret_key'
        );

    const sortedResources = [...rawResources].sort((a, b) => {
      if (a.name === 'DB') return -1;
      if (b.name === 'DB') return 1;
      return a.name.localeCompare(b.name);
    });

    for (const b of sortedResources) {
      const decl = declaredMap.get(b.name) || {};
      const detail = b.database_name || decl.database_name || b.bucket_name || decl.bucket_name || b.service || decl.service || b.id || decl.id || '';
      const typeDisplay = b.type === 'r2_bucket' ? 'r2' : b.type;
      const detailStr = detail ? pc.dim(` (${detail})`) : '';
      lines.push(`               • ${pc.bold(b.name)} · ${typeDisplay}${detailStr}`);
    }

    const varCount = cloudflare.bindings?.runtime_variables?.length
      ?? (liveBindings.length > 0 ? liveBindings : declaredBindings).filter((r) => r.type === 'plain_text' || r.type === 'json').length;
    const secretCount = cloudflare.bindings?.runtime_secrets?.length
      ?? (liveBindings.length > 0 ? liveBindings : declaredBindings).filter((r) => r.type === 'secret_text' || r.type === 'secret_key').length;
    if (varCount > 0 || secretCount > 0) {
      lines.push(`               • ${pc.dim(`${varCount} vars · ${secretCount} secrets`)}`);
    }

    if (cloudflare.bindings?.missing?.length) {
      lines.push(`               ${pc.red(`✗ missing: ${cloudflare.bindings.missing.map((b) => b.name).join(', ')}`)}`);
    }

    const healthUrl = cloudflare.health?.url || '';
    lines.push(
      `  health       ${
        cloudflare.health?.ok
          ? pc.green(`HTTP ${cloudflare.health.status}${healthUrl ? ` · ${healthUrl}` : ''}`)
          : pc.yellow(cloudflare.health?.error || 'not verified')
      }`,
    );
    if (cloudflare.error) lines.push(`  cloud error  ${pc.yellow(cloudflare.error)}`);
  } else {
    lines.push(`  deployment   ${pc.dim('not configured for this project')}`);
  }

  lines.push('');
  lines.push(`  git          ${status.local?.git ? `${status.local.git.branch || 'detached'} · ${status.local.git.dirty ? pc.yellow('dirty') : pc.green('clean')} · ${String(status.local.git.revision || '').slice(0, 8)}` : pc.dim('not a git repository')}`);
  lines.push(`  project      ${status.local?.root || ''}`);
  if (status.offline) lines.push(`  mode         ${pc.dim('offline snapshot; live identity/models/terminal/deployment not verified')}`);

  if (includeNext) lines.push(formatStatusNextSteps(buildStatusActionPlan(status)));
  return lines.join('\n');
}
