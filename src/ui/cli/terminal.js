/**
 * Shared terminal presentation authority for the AgentSam CLI (and RC, which
 * imports this module rather than re-deriving colors/markers).
 * Semantic tokens only: callers say "heading"/"success", never a raw color.
 * Honors NO_COLOR / FORCE_COLOR=0 / TERM=dumb and --json (callers pass
 * color:false for machine output; identity text stays plain).
 */

export const COMPANIONS = Object.freeze({
  geaux: Object.freeze({ id: 'geaux', name: 'Geaux', emoji: '🦍' }),
  meaux: Object.freeze({ id: 'meaux', name: 'Meaux', emoji: '🦝' }),
  coder: Object.freeze({ id: 'coder', name: 'Coder', emoji: '🦊' }),
  architect: Object.freeze({ id: 'architect', name: 'Architect', emoji: '🦉' }),
  engineer: Object.freeze({ id: 'engineer', name: 'Engineer', emoji: '🦫' }),
  boudreaux: Object.freeze({ id: 'boudreaux', name: 'Boudreaux', emoji: '🦫' }),
  py: Object.freeze({ id: 'py', name: 'Py', emoji: '🐍' }),
  bella: Object.freeze({ id: 'bella', name: 'Bella', emoji: '🐕' }),
  laissez: Object.freeze({ id: 'laissez', name: 'Laissez', emoji: '🦩' }),
  bao: Object.freeze({ id: 'bao', name: 'Bao', emoji: '🐼' }),
});
export const DEFAULT_COMPANION = COMPANIONS.geaux;

/** Companion selection: explicit > AGENTSAM_COMPANION > prefs.companion > Geaux. */
export function resolveCompanion(input = null, { env = process.env, preferences = null } = {}) {
  const raw = typeof input === 'string' ? input
    : input?.id || env?.AGENTSAM_COMPANION || preferences?.companion || '';
  const id = String(raw).trim().toLowerCase();
  return COMPANIONS[id] || DEFAULT_COMPANION;
}

export function colorEnabled({ env = process.env, json = false, tty = true } = {}) {
  if (json || !tty) return false;
  if (env && Object.hasOwn(env, 'NO_COLOR')) return false;
  if (String(env?.FORCE_COLOR || '') === '0') return false;
  if (env?.TERM === 'dumb') return false;
  return true;
}

const CODES = Object.freeze({
  heading: '38;2;125;211;252',   // light blue
  command: '38;2;56;189;248',    // cyan/blue
  foreground: '39',
  muted: '38;2;148;163;184',     // muted gray-blue
  success: '38;2;34;197;94',
  warning: '38;2;245;158;11',    // amber
  failure: '38;2;239;68;68',
  separator: '38;2;100;116;139',
  accent: '38;2;125;211;252',
});

export function paint(role, text, { color = true, bold = false } = {}) {
  const value = String(text ?? '');
  if (!color || !CODES[role]) return value;
  return `\x1b[${bold ? '1;' : ''}${CODES[role]}m${value}\x1b[0m`;
}

export const MARKERS = Object.freeze({
  active: '◆', diamond: '💎', success: '✓', failure: '✗', warning: '⚠',
  separator: '·', prompt: '›',
});

/** "🦍💎 AgentSam" — companion emoji swaps with the selected companion. */
export function identityLine({ companion = null, env, preferences = null, suffix = '', color = true, name: productName = 'AgentSam' } = {}) {
  const pet = resolveCompanion(companion, { env, preferences });
  const name = paint('heading', productName, { color, bold: true });
  return `${pet.emoji}${MARKERS.diamond} ${name}${suffix ? ` ${paint('separator', MARKERS.separator, { color })} ${suffix}` : ''}`;
}

/** Working indicator prefix for a (sub)agent: its companion animal emoji. */
export function workingPrefix(companion = null, options = {}) {
  return `${resolveCompanion(companion, options).emoji} ${MARKERS.active}`;
}

const ANSI_RE = /\x1b\[[0-9;]*m/g;
export function visibleWidth(text) {
  // Emoji/wide glyphs count as 2 cells; combining/variation selectors as 0.
  let width = 0;
  for (const ch of String(text ?? '').replace(ANSI_RE, '')) {
    const cp = ch.codePointAt(0);
    if (cp === 0xfe0f || (cp >= 0x300 && cp <= 0x36f)) continue;
    width += cp >= 0x1f000 || (cp >= 0x2600 && cp <= 0x27bf) ? 2 : 1;
  }
  return width;
}

/** Fit untrusted/plain labels to their terminal cell budget, not JS string length. */
export function fitVisible(text, max) {
  const clean = String(text ?? '').replace(/[\u0000-\u001f\u007f]/g, '');
  if (max <= 0) return '';
  if (visibleWidth(clean) <= max) return clean;
  if (max === 1) return '…';
  let result = '';
  for (const ch of clean) {
    if (visibleWidth(result + ch) > max - 1) break;
    result += ch;
  }
  return result + '…';
}

export function centerLine(text, cols = 80) {
  const pad = Math.max(0, Math.floor((cols - visibleWidth(text)) / 2));
  return ' '.repeat(pad) + text;
}

export function separatorLine(cols = 80, { color = true } = {}) {
  return paint('separator', '─'.repeat(Math.max(0, Math.min(cols, 72))), { color });
}

/** y / n / always consent options for @clack/prompts select(). */
export function consentOptions({ alwaysLabel = 'Always allow in this project' } = {}) {
  return [
    { value: 'once', label: 'Yes, allow once', hint: 'y' },
    { value: 'always', label: alwaysLabel, hint: 'always' },
    { value: 'deny', label: 'No', hint: 'n · esc' },
  ];
}

/**
 * Shared whoami header (CLI + RC). Only renders fields that exist; never
 * invents an account, authority, or online status.
 */
export function renderWhoamiHeader(status = {}, { color = true, companion = null, env, preferences = null } = {}) {
  const account = status.account?.email || status.identity?.email || status.account?.display_name || null;
  const authority = status.active_auth?.kind || status.authType || null;
  const authorityLabel = authority === 'agentsam_api_key' || authority === 'api_key'
    ? 'AgentSam API Key'
    : authority ? String(authority) : null;
  const credential = status.credential?.name || status.device?.name
    || (authorityLabel?.includes('API') && status.api_key?.configured ? 'account key · ' + (status.api_key.source || 'source unknown')
      : status.browser_session?.configured ? (status.authenticated ? 'verified sign-in session' : 'stored sign-in session · unverified') : null);
  const sessionId = status.session?.id || status.session_id || null;
  const online = status.authenticated || status.loggedIn
    ? 'Online' : status.active_auth?.reachability === 'unreachable' ? 'Unreachable' : 'Not signed in';
  const row = (label, value) => `  ${paint('muted', label.padEnd(11), { color })} ${value}`;
  const lines = ['', `  ${identityLine({ companion, env, preferences, suffix: 'Account', color })}`, ''];
  if (account) lines.push(row('Account', account));
  if (authorityLabel) lines.push(row('Authority', sessionId && !authorityLabel.includes('API') ? `${authorityLabel} · ${sessionId}` : authorityLabel));
  else if (sessionId) lines.push(row('Authority', sessionId));
  if (credential) lines.push(row('Credential', credential));
  lines.push(row('Status', paint(online === 'Online' ? 'success' : 'warning', online, { color })));
  return lines;
}
