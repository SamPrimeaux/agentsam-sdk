/**
 * Serializes credential recovery on one computer. Two reconnects started
 * together (two terminals, a login item racing a manual run) must not both
 * rotate: the second waits, re-reads the saved pairing, and stands down if the
 * first already produced a valid one. An abandoned lock (dead process or an
 * old timestamp) is taken over, never waited on forever.
 */
import fs from 'node:fs';
import path from 'node:path';
import { machineConfigPath } from './machine-connection.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; }
}

export function recoveryLockPath(home, env, connectionId = null) {
  const name = connectionId ? `recovery-${encodeURIComponent(String(connectionId))}.lock` : 'recovery.lock';
  return path.join(path.dirname(machineConfigPath(home, env)), name);
}

export async function withRecoveryLock(home, env, task, { staleMs = 120_000, waitMs = 60_000, pollMs = 100, connectionId = null } = {}) {
  const file = recoveryLockPath(home, env, connectionId);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const deadline = Date.now() + waitMs;
  let fd = null;
  for (;;) {
    try { fd = fs.openSync(file, 'wx', 0o600); break; } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
    }
    let holder = null;
    try { holder = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* unreadable lock is stale */ }
    const age = Date.now() - Number(holder?.at || 0);
    if (!holder || !alive(Number(holder.pid)) || age > staleMs) {
      try { fs.unlinkSync(file); } catch { /* another process took it over first */ }
      continue;
    }
    if (Date.now() >= deadline) throw Object.assign(new Error('credential_recovery_in_progress: another reconnect on this computer is still running'), { code: 'credential_recovery_in_progress' });
    await sleep(pollMs);
  }
  try {
    fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }));
    fs.closeSync(fd);
    fd = null;
    return await task();
  } finally {
    if (fd !== null) { try { fs.closeSync(fd); } catch { /* closed */ } }
    try { fs.unlinkSync(file); } catch { /* already removed */ }
  }
}
