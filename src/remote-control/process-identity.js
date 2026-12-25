import fs from 'node:fs';
import path from 'node:path';

/** Stable, width-independent Linux identity for one exact scoped daemon. */
export function linuxScopedProcessIdentity(pid, listener) {
  if (!Number.isInteger(pid) || pid <= 0 || typeof listener !== 'string' || !listener) return '';
  try {
    // stat field 22 is the kernel start tick, protecting against PID reuse.
    const proc = `/proc/${pid}`;
    const stat = fs.readFileSync(`${proc}/stat`, 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const start = fields[19];
    const argv = fs.readFileSync(`${proc}/cmdline`, 'utf8').split('\0').filter(Boolean);
    const executable = fs.readlinkSync(`${proc}/exe`);
    if (!/^\d+$/.test(start || '') || fields[0] === 'Z' || path.basename(executable) !== 'agentsamd'
        || !argv.some((arg, i) => arg === '--listen' && argv[i + 1] === listener)) return '';
    return JSON.stringify({ platform: 'linux', start, executable, argv });
  } catch { return ''; }
}
