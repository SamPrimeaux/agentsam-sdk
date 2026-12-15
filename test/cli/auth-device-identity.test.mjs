import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { resolveCliDeviceIdentity } from '../../src/lib/auth.js';

test('CLI device identity is generated once and reused without storing credentials', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'agentsam-device-'));
  try {
    const first = await resolveCliDeviceIdentity({ home });
    const second = await resolveCliDeviceIdentity({ home });
    assert.equal(first.device_id, second.device_id);
    assert.match(first.device_id, /^[0-9a-f-]{36}$/i);
    assert.equal(first.client_id, 'agentsam-cli');
    assert.ok(first.platform);
    assert.ok(first.os_version);
    assert.ok(first.app_version);
    assert.equal(first.sdk_version, first.app_version);
    const file = path.join(home, '.agentsam', 'device-id');
    assert.equal((await readFile(file, 'utf8')).trim(), first.device_id);
    assert.equal((await stat(file)).mode & 0o777, 0o600);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
