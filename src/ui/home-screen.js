/**
 * @file src/ui/home-screen.js
 * @description Full-screen home for bare `agentsam`: the official AgentSam mark,
 * large and centered, with the prompt anchored at the bottom. Colors come from
 * the terminal theme tokens; the mark itself is generated from the brand SVG.
 */
import { AGENTSAM_MARK } from './brand/agentsam-mark.generated.js';
import { resolveCliBrandProfile } from './cli/brand-profile.js';
import { PALETTE } from './theme.js';

/** Rows the shell prints below the home screen: status line, hints, blank, prompt. */
export const HOME_RESERVED_ROWS = 4;
const HEADER_ROWS = 3;
const RESET = '\x1b[0m';
const BOLD = '\x1b[1m';

function fg(hex) {
  const n = Number.parseInt(hex.slice(1), 16);
  return `\x1b[38;2;${(n >> 16) & 255};${(n >> 8) & 255};${n & 255}m`;
}

function resizeMark(mark, width, height) {
  const sourceHeight = mark.length;
  const sourceWidth = Math.max(...mark.map((row) => row.length));
  return Object.freeze(Array.from({ length: height }, (_, y) => {
    const sourceY = Math.min(sourceHeight - 1, Math.floor(((y + 0.5) * sourceHeight) / height));
    const sourceRow = String(mark[sourceY] || '').padEnd(sourceWidth, ' ');
    let row = '';
    for (let x = 0; x < width; x += 1) {
      const sourceX = Math.min(sourceWidth - 1, Math.floor(((x + 0.5) * sourceWidth) / width));
      row += sourceRow[sourceX] || ' ';
    }
    return row;
  }));
}

/** Compact 26-column watermark: about 15% of a 178-column desktop terminal. */
export const COMPACT_MARK = resizeMark(AGENTSAM_MARK.medium, 26, 9);

/** A restrained watermark, never the largest logo that happens to fit. */
export function pickMark(cols, rows, markSet = AGENTSAM_MARK, compactWidth = 26) {
  if (!markSet) return null;
  const room = rows - HOME_RESERVED_ROWS - HEADER_ROWS;
  const compact = markSet === AGENTSAM_MARK && compactWidth === 26
    ? COMPACT_MARK
    : resizeMark(markSet.medium || markSet.small, compactWidth, 9);
  const compactFits = cols >= 150 && rows >= 50
    && compact.length + 2 <= room
    && compact[0].length + 4 <= cols;
  if (compactFits) return compact;

  const small = markSet.small || markSet.medium;
  if (cols >= 64 && rows >= 20 && small.length + 2 <= room && small[0].length + 4 <= cols) return small;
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
  const where = branch ? cwd + ' · ' + branch : cwd;
  const header = [
    '',
    '  ' + paint('>_', fg(PALETTE.subtle)) + ' ' + paint(brand.name, BOLD + fg(brand.accent || PALETTE.teal300)) + ' ' + paint('(v' + version + ')', fg(PALETTE.dim)),
    '     ' + paint(where, fg(PALETTE.dim)),
  ];
  const mark = pickMark(cols, rows, brand.mark, brand.compactWidth || 26);
  if (!mark) return header.join('\n') + '\n';

  const lines = [...header];
  const body = rows - HOME_RESERVED_ROWS - HEADER_ROWS;
  for (let i = Math.floor((body - mark.length) / 2); i > 0; i -= 1) lines.push('');
  const left = ' '.repeat(Math.max(0, Math.floor((cols - mark[0].length) / 2)));
  for (const row of mark) lines.push(left + paint(row, fg(PALETTE.ghost)));
  while (lines.length < rows - HOME_RESERVED_ROWS) lines.push('');
  return lines.join('\n') + '\n';
}
