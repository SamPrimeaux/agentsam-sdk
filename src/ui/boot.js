import path from 'node:path';
import pc from 'picocolors';
import pkg from '../../package.json' with { type: 'json' };
import { renderHomeScreen } from './home-screen.js';
import { resolveCliBrandProfile } from './cli/brand-profile.js';
import { colorEnabled, identityLine, paint } from './cli/terminal.js';


function compactHome(value) {
  const home = process.env.HOME || process.env.USERPROFILE || '';
  if (home && value.startsWith(home)) return `~${value.slice(home.length)}`;
  return value;
}

function modelLine(preferences) {
  const model = preferences.modelPreference && preferences.modelPreference !== 'auto' ? preferences.modelPreference : 'auto';
  const reasoning = preferences.reasoningEffort && preferences.reasoningEffort !== 'auto' ? preferences.reasoningEffort : 'auto';
  const tier = preferences.serviceTier || 'default';
  return `${model} · ${reasoning} · ${tier}`;
}

export function renderBootSummary({ identity, preferences, brand: brandInput = null }) {
  const brand = resolveCliBrandProfile(brandInput);
  const branch = identity.branch ? ` · ${pc.cyan(identity.branch)}` : '';
  const runtime = preferences.runtime || 'local';
  const terminal = preferences.terminal || path.basename(process.env.SHELL || '') || 'shell';
  return [
    '',
    `  ${identityLine({ preferences })}  ${paint('success', '◆')}`,
    `  ${pc.cyan(identity.project)}${branch}`,
    `  ${pc.white(modelLine(preferences))}`,
    `  ${pc.dim(compactHome(identity.root))}`,
    `  ${pc.green('✓')} ${pc.dim(runtime)} · ${pc.dim(terminal)} · ready`,
    `  ${pc.dim('Tip: /model changes model + reasoning + processing; / shows the command menu.')}`,
    '',
  ].join('\n');
}

export async function runBootScene({
  identity,
  preferences = {},
  systemStatus = null,
  observationError = null,
  brand: brandInput = null,
  stream = process.stderr,
  env = process.env,
  write = stream.write.bind(stream),
}) {
  // Presentation belongs on stderr and never pollutes data-oriented stdout.
  if (!stream.isTTY || env.CI) return;
  const brand = resolveCliBrandProfile(brandInput);
  const color = colorEnabled({ env, tty: stream.isTTY });
  const rows = stream.rows || 24;
  const cols = stream.columns || 80;
  const status = observationError ? 'Status unavailable · /status to diagnose'
    : systemStatus ? (systemStatus.ready ? 'Runtime ready' : systemStatus.local_ready ? 'Local runtime ready' : 'Setup may be required · /status') : '';
  // Reset the visible viewport without deleting scrollback. The prompt sits
  // below the mark; status never replaces the entire home screen.
  if (env.TERM === 'dumb') {
    write('\n' + renderHomeScreen({ version: pkg.version, cwd: compactHome(identity.root),
      branch: identity.branch || '', cols, rows: 4, color: false, preferences, brand, status }));
    return;
  }
  write('\n'.repeat(rows) + '\x1b[H' + renderHomeScreen({
    version: pkg.version,
    cwd: compactHome(identity.root),
    branch: identity.branch || '',
    cols,
    rows,
    color,
    preferences,
    brand,
    status,
  }));
}
