/**
 * @file src/ui/home-screen.js
 * @description Full-screen home for bare `agentsam`: the official AgentSam mark,
 * large and centered, with the prompt anchored at the bottom. Colors come from
 * the terminal theme tokens; the mark itself is generated from the brand SVG.
 */
import { AGENTSAM_MARK } from './brand/agentsam-mark.generated.js';
import { resolveCliBrandProfile } from './cli/brand-profile.js';
import { centerLine, fitVisible, visibleWidth } from './cli/terminal.js';
import { PALETTE } from './theme.js';

/** Rows the shell prints below the home screen: status line, hints, blank, prompt. */
export const HOME_RESERVED_ROWS = 4;
const LOCKUP_ROWS = 7;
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
  const room = rows - HOME_RESERVED_ROWS - LOCKUP_ROWS;
  const width = mark => Math.max(...mark.map(row => row.length));
  const fits = mark => Array.isArray(mark) && mark.length > 0
    && mark.length <= room && width(mark) + 4 <= cols;
  if (markSet === AGENTSAM_MARK && cols >= 120 && rows >= 38 && fits(markSet.medium)) return markSet.medium;
  const compact = markSet.compact;
  if (cols >= 90 && rows >= 28 && fits(compact) && width(compact) <= compactWidth) return compact;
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
  const heading = brand.name + (version ? ' (v' + version + ')' : '');
  const centered = (line, code = '\x1b[39m') => centerLine(paint(fitVisible(line, Math.max(1, cols - 2)), code), cols);
  const mark = pickMark(cols, rows, brand.mark, brand.compactWidth || 26);
  const title = centered(heading, BOLD + '\x1b[39m');
  const location = centered(where);
  if (rows < 20 || cols < 64) return ['', title, location].join('\n') + '\n';

  const hero = [];
  if (mark) {
    const markWidth = Math.max(...mark.map(row => visibleWidth(row)));
    const left = ' '.repeat(Math.max(0, Math.floor((cols - markWidth) / 2)));
    // Retain the authored silhouette without turning the idle screen into a
    // bright, high-density color block. Accent remains reserved for actions.
    for (const row of mark) hero.push(left + paint(row, fg(brand.watermark || PALETTE.subtle)));
    hero.push('');
  }
  hero.push(title, location, '', centered('/model  Choose model   ·   /help  Commands'));
  const target = rows - HOME_RESERVED_ROWS;
  const lines = Array(Math.max(0, Math.floor((target - hero.length) / 2))).fill('');
  lines.push(...hero);
  while (lines.length < target) lines.push('');
  return lines.join('\n') + '\n';
}
