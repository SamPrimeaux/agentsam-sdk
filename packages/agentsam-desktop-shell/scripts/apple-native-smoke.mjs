import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';

// Deliberately only the read-only probe and an expiring smoke assertion.
// No entitlement change, enrollment, persistent registration or capture.
if (process.platform !== 'darwin') throw new Error('Requires macOS');
const binary = process.argv[2];
if (!binary) throw new Error('Pass the built agentsam-rc-helper path');
const child = spawn(binary, [], { stdio: ['pipe', 'pipe', 'inherit'] });
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
const watchdog = setTimeout(() => child.kill('SIGKILL'), 15000);
async function next() {
  const line = await lines.next();
  assert.equal(line.done, false, 'helper exited');
  return JSON.parse(line.value);
}
async function call(command, args = {}) {
  const id = randomUUID();
  child.stdin.write(JSON.stringify({ v: 1, id, command, ...args }) + '\n');
  const result = await next();
  assert.equal(result.id, id);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}
const holdId = 'agentsam-native-smoke-' + randomUUID();
const assertions = () => execFileSync('/usr/bin/pmset', ['-g', 'assertions'], { encoding: 'utf8', timeout: 3000 });
try {
  assert.equal((await next()).type, 'ready');
  const { platformStatus } = await call('platform.status');
  assert.equal(platformStatus.permissionScope, 'rc_helper_process');
  assert.equal(platformStatus.widgetExtension, 'not_verified');
  for (const key of ['localAuthentication', 'secureEnclave', 'screenCapturePreflight', 'accessibilityPreflight', 'coreMLCompute', 'metal', 'virtualizationHardware', 'powerAssertions']) {
    assert.ok(platformStatus[key], key);
  }
  // OS must actually report this assertion, then release it while the
  // helper stays alive. An in-memory activeHolds count alone is not proof.
  assert.equal((await call('power.hold', { holdId, reason: holdId, ttlSeconds: 3 })).activeHolds, 1);
  assert.ok(assertions().includes(holdId), 'OS did not report the assertion');
  assert.equal((await call('power.hold', { holdId, reason: holdId, ttlSeconds: 30 })).activeHolds, 1);
  await delay(4500);
  assert.ok(!assertions().includes(holdId), 'OS did not expire the assertion');
  assert.equal((await call('power.release', { holdId })).activeHolds, 0);
  console.log('PASS: Apple platform probes and native expiring power assertion');
} finally {
  clearTimeout(watchdog);
  child.stdin.end();
  child.kill();
}

