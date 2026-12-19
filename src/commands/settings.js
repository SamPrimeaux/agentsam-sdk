import fs from 'node:fs';
import { studioRequest } from '../remote-control/studio-client.js';
import { processError, usageError } from '../../packages/agentsam-errors/src/cli.js';

const CHANNELS = ['email', 'push', 'imessage', 'in_app'];
const PATH = '/api/settings/notifications';

function onOff(value) { return value ? 'on' : 'off'; }

export function renderNotifications(settings) {
  const lines = ['', '  Notifications', ''];
  lines.push(`  Email     ${settings.email || '—'}`, `  Phone     ${settings.phone || '—'}`, '', '  Channels');
  for (const id of CHANNELS) lines.push(`    ${id.padEnd(10)}${onOff(settings.channels?.[id])}`);
  lines.push('', '  Events');
  for (const row of settings.events || []) lines.push(`    ${String(row.id).padEnd(32)}${onOff(row.enabled)}`);
  lines.push('');
  return lines.join('\n');
}

/** Apply `--channel push=on`, `--event id=off`, `--phone`, `--email` to a settings profile. */
export function applyNotificationFlags(settings, argv) {
  const next = { ...settings, channels: { ...settings.channels }, events: (settings.events || []).map((e) => ({ ...e })) };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === '--phone') { next.phone = value || ''; i += 1; }
    else if (flag === '--email') { next.email = value || ''; i += 1; }
    else if (flag === '--channel' || flag === '--event') {
      const [key, state] = String(value || '').split('=');
      if (!['on', 'off'].includes(state)) throw usageError(`${flag} expects <id>=on|off`, { command: 'agentsam settings' });
      if (flag === '--channel') {
        if (!CHANNELS.includes(key)) throw usageError(`Unknown channel "${key}". Channels: ${CHANNELS.join(', ')}`, { command: 'agentsam settings' });
        next.channels[key] = state === 'on';
      } else {
        const row = next.events.find((e) => e.id === key);
        if (!row) throw usageError(`Unknown event "${key}".`, { command: 'agentsam settings' });
        row.enabled = state === 'on';
      }
      i += 1;
    }
  }
  return next;
}

/**
 * Every account settings area the hosted app exposes under /api/settings/*.
 * `single` areas are one document (GET, merge, PUT); `list` areas are records
 * (GET, POST, PUT/:id, DELETE/:id). One table, one dispatcher — no per-area commands.
 */
export const SETTINGS_AREAS = Object.freeze({
  notifications: { kind: 'notifications', path: PATH, about: 'Channels, contact details and event subscriptions' },
  preferences: { kind: 'single', path: '/api/settings/preferences', about: 'General app preferences' },
  'new-tab': { kind: 'single', path: '/api/settings/new-tab', about: 'New tab behaviour' },
  storage: { kind: 'single', path: '/api/settings/storage', about: 'Storage connections and defaults' },
  companions: { kind: 'single', path: '/api/settings/companions', about: 'Companion (pet) selection and display' },
  browser: { kind: 'single', path: '/api/settings/browser', about: 'Browser and network settings' },
  'agent-policy': { kind: 'single', path: '/api/settings/agents/policy', about: 'Account-wide agent policy' },
  'trusted-actions': { kind: 'single', path: '/api/settings/agents/policy/trusted-actions', about: 'Actions agents may take without asking' },
  rules: { kind: 'list', path: '/api/settings/rules', toggle: true, about: 'Rules documents agents follow' },
  skills: { kind: 'list', path: '/api/settings/skills', about: 'Account skills' },
  hooks: { kind: 'list', path: '/api/settings/hooks', toggle: true, about: 'Event hooks' },
  agents: { kind: 'list', path: '/api/settings/agents', about: 'Agent profiles' },
  memory: { kind: 'list', path: '/api/settings/memory', archive: true, about: 'Memory records' },
  mcps: { kind: 'list', path: '/api/settings/mcps', about: 'MCP server registry' },
  'github-app': { kind: 'github', path: '/api/settings/github-app', about: 'GitHub App connection (status, sync)' },
});

function parseValue(text) {
  try { return JSON.parse(text); } catch { return text; }
}

/** Body from `--json '{…}'`, `--file path`, or `key=value` pairs (values parsed as JSON when valid). */
export function parseSettingsBody(args = []) {
  let body = {};
  const positionals = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--json' && args[i + 1] && !args[i + 1].startsWith('--')) { body = { ...body, ...JSON.parse(args[++i]) }; continue; }
    if (arg === '--file') { body = { ...body, ...JSON.parse(fs.readFileSync(args[++i], 'utf8')) }; continue; }
    if (arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    if (eq > 0) body[arg.slice(0, eq)] = parseValue(arg.slice(eq + 1));
    else positionals.push(arg);
  }
  return { body, positionals };
}

const payloadOf = (response) => {
  if (!response || typeof response !== 'object') return response;
  const entries = Object.entries(response).filter(([k]) => !['ok', 'access', 'available', 'writable'].includes(k));
  const list = entries.find(([, v]) => Array.isArray(v));
  if (list) return list[1];
  return entries.length === 1 ? entries[0][1] : Object.fromEntries(entries);
};

function renderAreas() {
  const lines = ['', '  Account settings', ''];
  for (const [name, area] of Object.entries(SETTINGS_AREAS)) lines.push(`    ${name.padEnd(17)}${area.about}`);
  lines.push('', '  agentsam settings <area>                      show', '  agentsam settings <area> set key=value …      change (single-document areas)',
    '  agentsam settings <area> add --json \'{…}\'      create (list areas)', '  agentsam settings <area> update <id> key=value …',
    '  agentsam settings <area> enable|disable <id>  (rules, hooks)', '  agentsam settings <area> remove <id> --yes', '  Add --json for raw output.', '');
  return lines.join('\n');
}

async function runArea(name, area, rest, request, write) {
  const json = rest.includes('--json') && !rest.some((a, i) => a === '--json' && rest[i + 1] && rest[i + 1].trim().startsWith('{'));
  const [verb = 'show', ...tail] = rest.filter((a) => a !== '--yes');
  const yes = rest.includes('--yes');
  const { body, positionals } = parseSettingsBody(tail);
  const show = (value) => write(json || typeof value !== 'object' ? JSON.stringify(value, null, 2) + '\n' : JSON.stringify(value, null, 2) + '\n');
  const idOf = () => { if (!positionals[0]) throw usageError(`settings_id_required: agentsam settings ${name} ${verb} <id>`, { command: 'agentsam settings' }); return encodeURIComponent(positionals[0]); };

  if (area.kind === 'github') {
    if (verb === 'sync') { show(await request(`${area.path}/sync`, { method: 'POST', body: {} })); return 0; }
    show(payloadOf(await request(area.path))); return 0;
  }
  if (area.kind === 'single') {
    const current = payloadOf(await request(area.path));
    if (verb === 'show' || verb === 'get' || verb === 'list') { show(current); return 0; }
    if (verb === 'set' || verb === 'update') {
      if (!Object.keys(body).length) throw usageError(`settings_changes_required: agentsam settings ${name} set key=value`, { command: 'agentsam settings' });
      const next = { ...(current && typeof current === 'object' ? current : {}), ...body };
      await request(area.path, { method: 'PUT', body: next });
      show(next); return 0;
    }
  }
  if (area.kind === 'list') {
    if (verb === 'show' || verb === 'list' || verb === 'ls') { show(payloadOf(await request(area.path))); return 0; }
    if (verb === 'get') {
      const rows = payloadOf(await request(area.path));
      const row = (Array.isArray(rows) ? rows : []).find((r) => [r.id, r.key, r.rule_key, r.hook_key, r.name].some((v) => v != null && String(v) === positionals[0]));
      if (!row) throw processError(`settings_record_not_found: ${positionals[0]}`, { command: 'agentsam settings', reason: 'target_not_found' });
      show(row); return 0;
    }
    if (verb === 'add' || verb === 'create') { show(await request(area.path, { method: 'POST', body })); return 0; }
    if (verb === 'update' || verb === 'set') { show(await request(`${area.path}/${idOf()}`, { method: 'PUT', body })); return 0; }
    if ((verb === 'enable' || verb === 'disable') && area.toggle) { show(await request(`${area.path}/${idOf()}/enabled`, { method: 'PUT', body: { enabled: verb === 'enable' } })); return 0; }
    if ((verb === 'remove' || verb === 'delete' || verb === 'rm') && !area.archive) {
      const id = idOf();
      if (!yes) throw usageError(`delete_confirmation_required: re-run with --yes to remove ${positionals[0]} from ${name}`, { command: 'agentsam settings' });
      show(await request(`${area.path}/${id}`, { method: 'DELETE' })); return 0;
    }
    if ((verb === 'archive' || verb === 'remove') && area.archive) {
      const id = idOf();
      if (!yes) throw usageError(`archive_confirmation_required: re-run with --yes to archive ${positionals[0]}`, { command: 'agentsam settings' });
      show(await request(`${area.path}/${id}/archive`, { method: 'POST', body: {} })); return 0;
    }
  }
  throw usageError(`settings_verb_unsupported: ${name} ${verb}`, { command: 'agentsam settings' });
}

export async function runSettings(argv = [], deps = {}) {
  const write = deps.write || ((s) => process.stdout.write(s));
  const request = deps.request || studioRequest;
  const [area = 'notifications', ...rest] = argv;
  if (area === 'help' || area === 'areas' || area === '--help') { write(renderAreas()); return 0; }
  const def = SETTINGS_AREAS[area];
  if (!def) {
    write(`  Unknown settings area "${area}".\n` + renderAreas());
    return 1;
  }
  if (def.kind !== 'notifications') return runArea(area, def, rest, request, write);
  const current = (await request(PATH))?.settings;
  if (!current) throw processError('Could not load notification settings.', { command: 'agentsam settings', reason: 'execution_failed' });
  const mutating = rest.some((a) => ['--channel', '--event', '--phone', '--email'].includes(a));
  const settings = mutating ? applyNotificationFlags(current, rest) : current;
  if (mutating) await request(PATH, { method: 'PUT', body: settings });
  write(rest.includes('--json') ? JSON.stringify(settings) + '\n' : renderNotifications(settings));
  return 0;
}
