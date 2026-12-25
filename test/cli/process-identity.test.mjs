import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { linuxScopedProcessIdentity } from '../../src/remote-control/process-identity.js';

test('Linux identity survives long argv, rejects a different listener and unrelated process', { skip: process.platform !== 'linux' }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-identity-'));
  const dir = path.join(root, 'a'.repeat(140));
  fs.mkdirSync(dir);
  // A real Linux executable with the daemon filename, no network or customer state.
  const executable = path.join(dir, 'agentsamd');
  fs.copyFileSync('/bin/sh', executable);
  fs.chmodSync(executable, 0o700);
  const listener = '127.0.0.1:34567';
  const child = spawn(executable, ['-c', 'while :; do sleep 1; done', '--listen', listener], { stdio: 'ignore' });
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) { child.kill(); await once(child, 'exit'); } fs.rmSync(root, { recursive: true, force: true }); });
  await once(child, 'spawn');
  let identity = '';
  for (let i = 0; i < 20 && !identity; i += 1) {
    identity = linuxScopedProcessIdentity(child.pid, listener);
    if (!identity) await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.ok(identity);
  assert.equal(JSON.parse(identity).executable, executable);
  assert.equal(linuxScopedProcessIdentity(child.pid, listener), identity);
  assert.equal(linuxScopedProcessIdentity(child.pid, listener + '0'), '');
  assert.equal(linuxScopedProcessIdentity(process.pid, listener), '');
  child.kill();
  await once(child, 'exit');
  assert.equal(linuxScopedProcessIdentity(child.pid, listener), '');
});
