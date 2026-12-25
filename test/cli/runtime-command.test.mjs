import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { stopAgentsamd } from '../../src/commands/runtime.js';
import { installedAgentsamdPath, preferredAgentsamdPath } from '../../src/lib/setup/runtime.js';

test('runtime stop ignores a stale PID file that points at an unrelated process', async (t) => {
  if (process.platform === 'win32') t.skip('PID-file process identity is verified with ps on Unix hosts');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-runtime-stop-'));
  const runtimeDir = path.join(home, '.agentsam', 'runtime');
  fs.mkdirSync(runtimeDir, { recursive: true });
  const pidFile = path.join(runtimeDir, 'agentsamd.pid');
  fs.writeFileSync(pidFile, `${process.pid}\n`);

  const result = await stopAgentsamd(home, () => {}, { AGENTSAMD_LISTEN: '127.0.0.1:0' });

  assert.equal(result.ok, true);
  assert.equal(result.stopped, false);
  assert.equal(result.still_running, false);
  assert.equal(fs.existsSync(pidFile), false);
  assert.doesNotThrow(() => process.kill(process.pid, 0));
});

test('runtime stop honors an explicit AGENTSAM_HOME without touching another runtime', async (t) => {
  if (process.platform === 'win32') return t.skip('PID identity uses ps on Unix hosts');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-runtime-isolation-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const active = path.join(home, 'selected-runtime');
  const unrelated = path.join(home, '.agentsam', 'runtime');
  fs.mkdirSync(path.join(active, 'runtime'), { recursive: true });
  fs.mkdirSync(unrelated, { recursive: true });
  const selectedPid = path.join(active, 'runtime', 'agentsamd.pid');
  const unrelatedPid = path.join(unrelated, 'agentsamd.pid');
  fs.writeFileSync(selectedPid, String(process.pid));
  fs.writeFileSync(unrelatedPid, String(process.pid));
  await stopAgentsamd(home, () => {}, { AGENTSAM_HOME: active, AGENTSAMD_LISTEN: '127.0.0.1:0' });
  assert.equal(fs.existsSync(selectedPid), false);
  assert.equal(fs.existsSync(unrelatedPid), true);
});


test('scoped setup discovers the existing executable without borrowing another pairing state', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-runtime-binary-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const base = path.join(home, 'base');
  const scoped = path.join(home, 'profile');
  const env = { AGENTSAM_HOME: scoped, AGENTSAM_RC_BASE_HOME: base, AGENTSAM_RC_PROFILE: 'fixture' };
  const shared = preferredAgentsamdPath(home, { AGENTSAM_HOME: base });
  fs.mkdirSync(path.dirname(shared), { recursive: true });
  fs.writeFileSync(shared, 'existing runtime');
  assert.equal(installedAgentsamdPath(home, env), shared);
  assert.equal(installedAgentsamdPath(home, { AGENTSAM_HOME: scoped }), null);
  const own = preferredAgentsamdPath(home, env);
  fs.mkdirSync(path.dirname(own), { recursive: true });
  fs.writeFileSync(own, 'explicitly upgraded runtime');
  assert.equal(installedAgentsamdPath(home, env), own);
});
