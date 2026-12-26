import { AGENTSAM_REMOTE_BANNER } from '../brand/agentsam-remote-banner.generated.js';
import { centerLine, colorEnabled, fitVisible, paint } from './terminal.js';

const RESET = '\x1b[0m';
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(';');
const foreground = (hex) => '\x1b[38;2;' + rgb(hex) + 'm';
const background = (hex) => '\x1b[48;2;' + rgb(hex) + 'm';

/** Exact source-derived banner, scaled to terminal cells with a plain fallback. */
export function renderRemoteBanner({ columns = 80, rows = 24, color = colorEnabled(), version = '' } = {}) {
  const cols = Math.max(1, Math.floor(columns));
  const title = centerLine(paint('heading', fitVisible('AgentSam Remote Control', cols), { color, bold: true }), cols);
  const palette = [null, ...AGENTSAM_REMOTE_BANNER.palette];
  const mark = color ? ['large', 'medium', 'compact', 'small']
    .map((size) => AGENTSAM_REMOTE_BANNER[size])
    .find((pixels) => pixels[0].length + 2 <= cols && pixels.length / 2 + 4 <= rows) : null;
  const lines = [''];
  if (mark) {
    const width = mark[0].length;
    const pad = ' '.repeat(Math.max(0, Math.floor((cols - width) / 2)));
    for (let y = 0; y < mark.length; y += 2) {
      let line = pad;
      for (let x = 0; x < width; x++) {
        const top = palette[Number(mark[y][x])];
        const bottom = palette[Number(mark[y + 1][x])];
        if (!top && !bottom) line += ' ';
        else if (top && bottom && top === bottom) line += foreground(top) + '█' + RESET;
        else if (top && bottom) line += foreground(top) + background(bottom) + '▀' + RESET;
        else if (top) line += foreground(top) + '▀' + RESET;
        else line += foreground(bottom) + '▄' + RESET;
      }
      lines.push(line);
    }
  }
  lines.push(title);
  if (version) lines.push(centerLine(paint('muted', fitVisible(version, cols), { color }), cols));
  return lines.join('\n') + '\n\n';
}
