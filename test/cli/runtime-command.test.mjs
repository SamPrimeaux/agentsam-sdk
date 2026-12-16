import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { stopAgentsamd } from '../../src/commands/runtime.js';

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
