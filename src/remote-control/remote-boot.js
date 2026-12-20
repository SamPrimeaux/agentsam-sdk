// Compact AgentSam lockup: the canonical mark (src/ui/brand) beside the product
// name, version and account host. One source for the mark; nothing sampled or
// duplicated here.
import { AGENTSAM_MARK } from '../ui/brand/agentsam-mark.generated.js';

const RESET = '\u001b[0m';
const BLUE = [[0, 25, 180], [0, 45, 252]];
const fg = ([r, g, b]) => `\u001b[38;2;${r};${g};${b}m`;
const dim = '\u001b[2m';
const bold = '\u001b[1m';

export function renderRemoteBoot({ columns = 80, color = true, version = '' } = {}) {
  const mark = AGENTSAM_MARK.small;
  const width = Math.max(...mark.map((row) => [...row].length));
  if (!color || columns < width + 26) return `\nAGENTSAM REMOTE${version ? ` ${version}` : ''}\nMachine connection\n\n`;
  const label = [
    '',
    `${bold}${fg(BLUE[1])}AGENTSAM${RESET}`,
    `${fg(BLUE[0])}Remote Control${RESET}`,
    version ? `${dim}${version}${RESET}` : '',
    '', '', '',
  ];
  const lines = mark.map((row, index) => {
    const tint = fg(BLUE[index < mark.length / 2 ? 0 : 1]);
    return `  ${tint}${row.padEnd(width)}${RESET}  ${label[index] || ''}`.trimEnd();
  });
  return `\n${lines.join('\n')}\n\n`;
}
export function remoteBootColor(env = process.env) {
  return !Object.hasOwn(env, 'NO_COLOR') && env.TERM !== 'dumb';
}
