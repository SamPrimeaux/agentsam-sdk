/**
 * @file src/ui/home-screen.js
 * @description Full-screen home for bare `agentsam`: the official AgentSam mark,
 * large and centered, with the prompt anchored at the bottom. Colors come from
 * the terminal theme tokens; the mark itself is generated from the brand SVG.
 */
import { AGENTSAM_MARK } from './brand/agentsam-mark.generated.js';
import { resolveCliBrandProfile } from './cli/brand-profile.js';
import { PALETTE } from './theme.js';
import { centerLine, fitVisible, identityLine, visibleWidth } from './cli/terminal.js';

/** Rows the shell prints below the home screen: status line, hints, blank, prompt. */
export const HOME_RESERVED_ROWS = 4;
const HEADER_ROWS = 3;
const RESET = '\x1b[0m';
const BOLD = '\x1b[1m';

function fg(hex) {
  const n = Number.parseInt(hex.slice(1), 16);
  return `\x1b[38;2;${(n >> 16) & 255};${(n >> 8) & 255};${n & 255}m`;
}

// Rasterize each size from the registered vector source at build time.
// Never resample Unicode glyphs: the quadrant geometry is part of each cell.
export const COMPACT_MARK = AGENTSAM_MARK.compact;

export function pickMark(cols, rows, markSet = AGENTSAM_MARK, compactWidth = 26) {
  if (!markSet) return null;
  const room = rows - HOME_RESERVED_ROWS - HEADER_ROWS;
  const width = mark => Math.max(...mark.map(row => row.length));
  const fits = mark => Array.isArray(mark) && mark.length > 0
    && mark.length + 2 <= room && width(mark) + 4 <= cols;
  const compact = markSet.compact;
  if (cols >= 150 && rows >= 50 && fits(compact) && width(compact) <= compactWidth) return compact;
  const small = markSet.small || markSet.medium;
  if (cols >= 64 && rows >= 20 && fits(small)) return small;
  return null;
}

export function renderHomeScreen(options = {}) {
  const version = options.version;
  const cwd = options.cwd || '';
  const branch = options.branch || '';
  const cols = options.cols || 80;
  const rows = options.rows || 24;
  const color = options.color !== false;
  const brand = resolveCliBrandProfile(options.brand || null);
  const paint = (text, code) => (color ? code + text + RESET : text);
  const where = [cwd, branch, options.status].filter(Boolean).join(' · ');
  const identity = identityLine({ preferences: options.preferences || null, color, name: brand.name });
  const heading = identity + ' ' + paint('(v' + version + ')', fg(PALETTE.dim));
  const header = [
    '',
    centerLine(visibleWidth(heading) <= cols ? heading : fitVisible(brand.name + ' (v' + version + ')', cols), cols),
    centerLine(paint(fitVisible(where, Math.max(1, cols - 2)), fg(PALETTE.dim)), cols),
  ];
  const mark = pickMark(cols, rows, brand.mark, brand.compactWidth || 26);
  if (!mark) return header.join('\n') + '\n';

  const lines = [...header];
  const body = rows - HOME_RESERVED_ROWS - HEADER_ROWS;
  for (let i = Math.floor((body - mark.length) / 2); i > 0; i -= 1) lines.push('');
  const markWidth = Math.max(...mark.map((row) => visibleWidth(row)));
  const left = ' '.repeat(Math.max(0, Math.floor((cols - markWidth) / 2)));
  // Use the terminal's foreground, not a fixed gray that vanishes on custom themes.
  for (const row of mark) lines.push(left + paint(row, '\x1b[2;39m'));
  while (lines.length < rows - HOME_RESERVED_ROWS) lines.push('');
  return lines.join('\n') + '\n';
}
