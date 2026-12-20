/**
 * Shared Remote Control presentation. Semantic colors only; every renderer
 * honors no-color and narrow terminals, and never invents a status: callers
 * pass the probed state, this module only lays it out.
 */
import { PALETTE } from '../ui/theme.js';

const RESET = '\u001b[0m';
const hex = (value) => {
  const n = parseInt(String(value).replace('#', ''), 16);
  return `\u001b[38;2;${(n >> 16) & 255};${(n >> 8) & 255};${n & 255}m`;
};

export const REMOTE_SEMANTIC = Object.freeze({
  identity: PALETTE.info,       // light blue headings / identity
  heading: PALETTE.info,
  command: PALETTE.teal300,     // cyan commands
  foreground: PALETTE.white,
  muted: PALETTE.subtle,        // descriptions
  success: PALETTE.success,
  warning: PALETTE.warning,     // amber
  failure: PALETTE.error,
  separator: PALETTE.ghost,
});

export function remoteColorEnabled(env = process.env, { json = false, noColor = false } = {}) {
  return !json && !noColor && !Object.hasOwn(env, 'NO_COLOR') && env.TERM !== 'dumb';
}

export function createRemoteStyle(color = true) {
  const wrap = (token) => (value) => (color ? `${hex(token)}${value}${RESET}` : String(value));
  return Object.freeze({
    identity: (v) => (color ? `\u001b[1m${hex(REMOTE_SEMANTIC.identity)}${v}${RESET}` : String(v)),
    heading: wrap(REMOTE_SEMANTIC.heading),
    command: wrap(REMOTE_SEMANTIC.command),
    foreground: wrap(REMOTE_SEMANTIC.foreground),
    muted: wrap(REMOTE_SEMANTIC.muted),
    success: wrap(REMOTE_SEMANTIC.success),
    warning: wrap(REMOTE_SEMANTIC.warning),
    failure: wrap(REMOTE_SEMANTIC.failure),
    separator: wrap(REMOTE_SEMANTIC.separator),
  });
}

const clean = (value) => String(value ?? '').replace(/[\x00-\x1f\x7f]/g, '').trim();
export const visibleWidth = (value) => [...String(value).replace(/\u001b\[[0-9;]*m/g, '')].length;
const center = (value, columns) => {
  const pad = Math.max(0, Math.floor((columns - visibleWidth(value)) / 2));
  return `${' '.repeat(pad)}${value}`;
};

/** Compact original wordmark; centered, one line on narrow terminals. */
export function renderRemoteWordmark({ columns = 80, color = true, version = '', companionEmoji = '' } = {}) {
  const style = createRemoteStyle(color);
  const width = Math.max(24, Math.min(columns || 80, 100));
  const animal = clean(companionEmoji) || '🦍';
  const title = `${animal}💎 ${style.identity('AgentSam')} ${style.muted('Remote Control')}`;
  const lines = ['', center(title, width)];
  if (width >= 44) lines.push(center(style.separator('─'.repeat(Math.min(36, width - 8))), width));
  if (version) lines.push(center(style.muted(clean(version)), width));
  lines.push('');
  return `${lines.join('\n')}\n`;
}

function box(title, rows, { columns = 80, color = true } = {}) {
  const style = createRemoteStyle(color);
  const width = Math.max(32, Math.min(columns || 80, 88));
  const inner = width - 4;
  const clip = (value) => {
    const text = String(value);
    return visibleWidth(text) > inner ? `${[...text.replace(/\u001b\[[0-9;]*m/g, '')].slice(0, inner - 1).join('')}…` : text;
  };
  const pad = (value) => `${clip(value)}${' '.repeat(Math.max(0, inner - visibleWidth(clip(value))))}`;
  const head = ` ${clean(title)} `;
  const top = `${style.separator('╭─')}${style.heading(head)}${style.separator('─'.repeat(Math.max(0, width - 4 - visibleWidth(head))))}${style.separator('╮')}`;
  const body = rows.filter((row) => row != null).map((row) => `${style.separator('│')} ${pad(row)} ${style.separator('│')}`);
  return [top, ...body, style.separator(`╰${'─'.repeat(width - 2)}╯`)].join('\n');
}

const field = (style, label, value) => `${style.muted(String(label).padEnd(11))} ${style.foreground(clean(value) || '—')}`;

/**
 * Whoami / verified / next / commands blocks (Desktop Commander shape,
 * AgentSam truth): Online and Verified render only when `verified` is true,
 * i.e. a fresh inbound execution probe passed for this connection.
 */
export function renderRemoteIdentity({
  account = '', authority = '', credential = '', deviceName = '', deviceId = '',
  sessionId = '', authSessionId = '', rcSessionId = '', verified = false, status = '', columns = 80, color = true,
  companionEmoji = '', showNext = true,
} = {}) {
  // Session is the auth_sessions row id (platform session SSOT) when the
  // user is signed in with a session credential. The RC session UUID is a
  // separate device-presence identity and is labeled as such, never
  // presented as the account session.
  const accountSession = clean(authSessionId);
  const remoteSession = clean(rcSessionId || (!accountSession ? sessionId : ''));
  const style = createRemoteStyle(color);
  const animal = clean(companionEmoji) || '🦍';
  const state = clean(status) || (verified ? 'Online' : 'Unknown');
  const stateStyled = state === 'Online' ? style.success(`◆ ${state}`)
    : state === 'Offline' ? style.failure(`◆ ${state}`) : style.warning(`◆ ${state}`);
  const lines = [
    `${animal}💎 ${style.identity('AgentSam')} ${style.muted('· Account')}`,
    field(style, 'Account', account),
    field(style, 'Authority', authority),
    field(style, 'Credential', credential),
    `${style.muted('Status'.padEnd(11))} ${stateStyled}`,
    '',
    box(verified ? '✔ Remote execution verified' : 'Remote execution not verified', [
      field(style, 'Device', deviceName),
      field(style, 'Account', account),
      field(style, 'Device ID', deviceId),
      accountSession ? field(style, 'Session', accountSession) : null,
      remoteSession ? field(style, accountSession ? 'RC session' : 'Session', remoteSession) : null,
      `${style.muted('Status'.padEnd(11))} ${stateStyled}`,
    ], { columns, color }),
  ];
  if (showNext) {
    lines.push('', box('Next', verified ? [
      style.foreground('Return to ChatGPT or Claude and continue.'),
      style.muted('Keep this terminal running; you can minimize it.'),
      `${style.command('Ctrl+C')} ${style.muted('to disconnect.')}`,
    ] : [
      style.warning('Fix the checks above, then run remote doctor.'),
      style.muted('Nothing is reported online until execution is verified.'),
    ], { columns, color }));
    lines.push('', box('Commands', [
      `${style.muted('Help'.padEnd(11))} ${style.command('npx @inneranimalmedia/agentsam-rc@latest remote --help')}`,
      `${style.muted('Whoami'.padEnd(11))} ${style.command('npx @inneranimalmedia/agentsam-rc@latest remote whoami')}`,
      `${style.muted('Log out'.padEnd(11))} ${style.command('npx @inneranimalmedia/agentsam-rc@latest remote --logout')}`,
      style.muted('Run these in a new terminal, or after disconnecting.'),
    ], { columns, color }));
  }
  return `${lines.join('\n')}\n`;
}

/** Suppress duplicate consecutive status lines (one offline line, ever). */
export function createDedupedWriter(write) {
  let last = null;
  return (value) => {
    const text = String(value);
    const key = text.replace(/\u001b\[[0-9;]*m/g, '').trim();
    if (key && key === last) return;
    if (key) last = key;
    write(text);
  };
}
