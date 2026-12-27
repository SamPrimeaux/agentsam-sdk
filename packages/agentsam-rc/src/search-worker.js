import { parentPort, workerData as a } from 'node:worker_threads';
import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';

const skipped = new Set(['node_modules', 'dist', 'build', 'target', 'vendor']);
const literal = value => value.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
const glob = pattern => new RegExp('^' + pattern.split('').map(c => c === '*' ? '.*' : c === '?' ? '.' : literal(c)).join('') + '$');
try {
  const matcher = new RegExp(a.regex ? a.q : literal(a.q), a.case_sensitive ? '' : 'i');
  const filter = a.include ? glob(a.include) : null;
  const limit = a.limit || 100;
  const offset = a.offset || 0;
  const matches = [];
  let seen = 0;
  let visited = 0;
  let more = false;
  let limited = false;
  const match = value => {
    if (seen++ < offset) return;
    if (matches.length < limit) matches.push(value);
    else more = true;
  };
  async function visit(file) {
    if (more || limited) return;
    if (++visited > 100000) { limited = true; return; }
    const info = await fs.lstat(file);
    if (info.isSymbolicLink()) return;
    if (info.isDirectory()) {
      const dir = await fs.opendir(file);
      for await (const entry of dir) {
        if (!a.hidden && (entry.name.startsWith('.') || skipped.has(entry.name))) continue;
        try { await visit(path.join(file, entry.name)); }
        catch (error) { if (!['ENOENT', 'EACCES', 'EPERM', 'ELOOP'].includes(error.code)) throw error; }
        if (more || limited) break;
      }
    } else if (info.isFile() && (!filter || filter.test(path.basename(file)))) {
      if (a.mode !== 'content') {
        if (matcher.test(path.basename(file))) match({ path: file });
      } else if (info.size <= 1024 * 1024) {
        const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
        try {
          const actual = await handle.stat();
          if (!actual.isFile() || actual.size > 1024 * 1024) return;
          const bytes = Buffer.alloc(actual.size);
          const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
          if (bytes.includes(0)) return;
          const lines = bytes.subarray(0, bytesRead).toString('utf8').split(/\r?\n/);
          for (let i = 0; i < lines.length; i++) {
            if (matcher.test(lines[i])) match({ path: file, line: i + 1, text: lines[i].slice(0, 1000) });
            if (more) break;
          }
        } finally { await handle.close(); }
      }
    }
  }
  await visit(a.path);
  parentPort.postMessage({ result: { matches, next_offset: more ? offset + matches.length : null, truncated: more || limited, scan_limit_reached: limited, visited } });
} catch (error) { parentPort.postMessage({ error: error.code || 'search_invalid_pattern' }); }
