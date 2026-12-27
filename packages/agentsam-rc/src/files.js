// Thin OS adapter for the stdio-only RC plugin. No account or runtime registry.
import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';

export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
export function localPath(value = '~') {
  if (value === '~') return homedir();
  if (value.startsWith('~/') || value.startsWith('~\\')) return path.resolve(homedir(), value.slice(2));
  return path.resolve(homedir(), value);
}
export function fault(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}
async function maybeStat(file) {
  try { return await fs.lstat(file); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
function describe(file, info) {
  return {
    path: file, name: path.basename(file), type: info.isDirectory() ? 'directory' : info.isSymbolicLink() ? 'symlink' : info.isFile() ? 'file' : 'other',
    size: info.size, mode: info.mode & 0o777, modified_at: info.mtime.toISOString(),
  };
}
async function readBytes(file, max) {
  // Refuse special devices and symlinks rather than blocking on a FIFO or device.
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw fault('file_not_regular');
    if (stat.size > max) throw fault('file_too_large');
    const buffer = Buffer.alloc(Math.min(stat.size + 1, max + 1));
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > max || (await handle.stat()).size !== stat.size) throw fault('file_changed_during_read');
    return { bytes: buffer.subarray(0, offset), stat };
  } finally { await handle.close(); }
}
function textContent(bytes) {
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw fault('file_not_utf8'); }
}
function sameVersion(a, b) {
  return a && b && a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}
async function atomicWrite(file, content, previous) {
  const stage = path.join(path.dirname(file), '.' + path.basename(file) + '.rc-' + randomUUID());
  try {
    await fs.writeFile(stage, content, { flag: 'wx', mode: previous ? previous.mode & 0o777 : 0o600 });
    if (previous) {
      if (!sameVersion(previous, await maybeStat(file))) throw fault('file_version_conflict');
      await fs.rename(stage, file);
    } else {
      // link fails atomically if another writer has created the destination.
      await fs.link(stage, file);
    }
  } finally { await fs.unlink(stage).catch(() => {}); }
}
async function directoryList(directory, depth, limit) {
  const entries = [];
  let truncated = false;
  async function visit(dir, level) {
    const handle = await fs.opendir(dir);
    for await (const entry of handle) {
      if (entries.length >= limit) { truncated = true; break; }
      const file = path.join(dir, entry.name);
      const info = await maybeStat(file);
      if (!info) continue;
      entries.push(describe(file, info));
      if (info.isDirectory() && level < depth) await visit(file, level + 1);
      if (truncated) break;
    }
  }
  await visit(directory, 1);
  return { path: directory, entries, truncated };
}
async function search(a) {
  // A malicious regular expression can never stall MCP's main thread. The OS
  // worker executes regex and filesystem traversal under an explicit deadline.
  const worker = new Worker(new URL('./search-worker.js', import.meta.url), { workerData: { ...a, path: localPath(a.path) } });
  return await new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      if (error) reject(error);
      else resolve(result);
    };
    const timer = setTimeout(() => finish(fault('search_timeout')), a.timeout_ms || 30000);
    worker.once('message', msg => finish(msg.error ? fault(msg.error) : null, msg.result));
    worker.once('error', () => finish(fault('search_worker_failed')));
    worker.once('exit', () => finish(fault('search_worker_exited')));
  });
}

export function createFileAdapter() {
  // Serialize mutations from this MCP connection; an unrelated OS process may
  // still modify a destination, so atomic writes and version checks are used.
  let tail = Promise.resolve();
  const mutation = operation => {
    const result = tail.then(operation);
    tail = result.catch(() => {});
    return result;
  };
  return async (name, a) => {
    const file = localPath(a.path);
    switch (name) {
      case 'rc.fs.list':
        return directoryList(file, a.depth || 1, a.limit || 1000);
      case 'rc.fs.stat':
        return describe(file, await fs.lstat(file));
      case 'rc.fs.read': {
        const { bytes } = await readBytes(file, a.max_bytes || 1024 * 1024);
        return { path: file, content: textContent(bytes), sha256: digest(bytes), size: bytes.length };
      }
      case 'rc.fs.search':
        return search(a);
      case 'rc.fs.write':
        return mutation(async () => {
          const previous = await maybeStat(file);
          if (previous && !previous.isFile()) throw fault('file_not_regular');
          if (previous && !a.overwrite && !a.expected_sha256) throw fault('file_exists');
          if (a.expected_sha256) {
            if (!previous || digest((await readBytes(file, 8 * 1024 * 1024)).bytes) !== a.expected_sha256) throw fault('file_version_conflict');
          }
          await atomicWrite(file, a.content, previous);
          return { path: file, sha256: digest(a.content), size: Buffer.byteLength(a.content) };
        });
      case 'rc.fs.edit':
        return mutation(async () => {
          const { bytes, stat } = await readBytes(file, 8 * 1024 * 1024);
          const content = textContent(bytes);
          const first = content.indexOf(a.old_text);
          if (first < 0) throw fault('edit_match_not_found');
          if (content.indexOf(a.old_text, first + 1) !== -1) throw fault('edit_match_ambiguous');
          const next = content.slice(0, first) + a.new_text + content.slice(first + a.old_text.length);
          await atomicWrite(file, next, stat);
          return { path: file, sha256: digest(next), size: Buffer.byteLength(next) };
        });
      case 'rc.fs.mkdir':
        return mutation(async () => {
          await fs.mkdir(file, { recursive: true });
          return { path: file };
        });
      case 'rc.fs.move':
        return mutation(async () => {
          const destination = localPath(a.new_path);
          const source = await fs.lstat(file);
          if (await maybeStat(destination)) {
            if (!a.overwrite) throw fault('file_exists');
            await fs.rename(file, destination);
          } else if (source.isFile()) {
            await fs.link(file, destination);
            await fs.unlink(file);
          } else {
            await fs.rename(file, destination);
          }
          return { path: file, new_path: destination };
        });
      case 'rc.fs.remove':
        return mutation(async () => {
          if ([path.parse(file).root, homedir()].includes(file)) throw fault('protected_path');
          const info = await fs.lstat(file);
          if (info.isDirectory() && !a.recursive) await fs.rmdir(file);
          else await fs.rm(file, { recursive: !!a.recursive });
          return { path: file, removed: true };
        });
      default: throw fault('unsupported_operation');
    }
  };
}
