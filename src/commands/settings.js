import { studioRequest } from '../remote-control/studio-client.js';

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
      if (!['on', 'off'].includes(state)) throw new Error(`${flag} expects <id>=on|off`);
      if (flag === '--channel') {
        if (!CHANNELS.includes(key)) throw new Error(`Unknown channel "${key}". Channels: ${CHANNELS.join(', ')}`);
        next.channels[key] = state === 'on';
      } else {
        const row = next.events.find((e) => e.id === key);
        if (!row) throw new Error(`Unknown event "${key}".`);
        row.enabled = state === 'on';
      }
      i += 1;
    }
  }
  return next;
}

export async function runSettings(argv = [], deps = {}) {
  const write = deps.write || ((s) => process.stdout.write(s));
  const request = deps.request || studioRequest;
  const [area = 'notifications', ...rest] = argv;
  if (area !== 'notifications') {
    write('  Usage: agentsam settings notifications [--channel push=on] [--event <id>=off] [--phone +1…] [--email you@…] [--json]\n');
    return area === 'help' ? 0 : 1;
  }
  const current = (await request(PATH))?.settings;
  if (!current) throw new Error('Could not load notification settings.');
  const mutating = rest.some((a) => ['--channel', '--event', '--phone', '--email'].includes(a));
  const settings = mutating ? applyNotificationFlags(current, rest) : current;
  if (mutating) await request(PATH, { method: 'PUT', body: settings });
  write(rest.includes('--json') ? JSON.stringify(settings) + '\n' : renderNotifications(settings));
  return 0;
}
