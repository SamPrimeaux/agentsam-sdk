import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  enrollDevice, resolveDeviceSigner, readDeviceEnrollment, deviceFileKeyPath,
} from '../../src/remote-control/device-enrollment.js';

function tempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-enroll-'));
}

function fakeHelper() {
  const pair = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = pair.publicKey.export({ format: 'jwk' });
  const calls = [];
  const impl = async (command, fields) => {
    calls.push(command);
    if (command === 'key.ensure') {
      return {
        ok: true, storageClass: 'secure_enclave', keyAlg: 'ES256',
        thumbprint: 'helper-thumbprint',
        publicKeyJWK: JSON.stringify({ kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }),
      };
    }
    if (command === 'key.sign') {
      const payload = Buffer.from(fields.payload, 'base64url');
      return {
        ok: true, storageClass: 'secure_enclave',
        signatureBase64URL: crypto.sign('sha256', payload, {
          key: pair.privateKey, dsaEncoding: 'ieee-p1363',
        }).toString('base64url'),
      };
    }
    return null;
  };
  return { impl, calls, pair };
}

test('helper enrollment: key.ensure -> begin -> key.sign -> activate, record persisted', async () => {
  const home = tempHome();
  const helper = fakeHelper();
  const requests = [];
  const requestImpl = async (pathname, options) => {
    requests.push({ pathname, body: options.body });
    if (pathname.endsWith('/begin')) {
      assert.equal(options.body.storageClass, 'secure_enclave');
      assert.equal(options.body.instanceId, 'tinst_mac');
      assert.equal(options.body.publicKeyJwk.kty, 'EC');
      return {
        ok: true, state: 'pending', installationId: 'pinst_dev', keyId: 'pdk_1',
        thumbprint: 'tp', scopes: ['terminal.read'], popPayload: '{"aud":"x"}',
      };
    }
    assert.equal(options.body.keyId, 'pdk_1');
    const signature = Buffer.from(options.body.signature, 'base64url');
    assert.equal(signature.length, 64);
    assert.ok(crypto.verify('sha256', Buffer.from('{"aud":"x"}'),
      { key: helper.pair.publicKey, dsaEncoding: 'ieee-p1363' }, signature));
    return {
      ok: true, state: 'active', installationId: 'pinst_dev', keyId: 'pdk_1',
      instanceId: 'tinst_mac', thumbprint: 'tp', storageClass: 'secure_enclave',
    };
  };
  const record = await enrollDevice({
    home, env: {}, instanceId: 'tinst_mac',
    helperRequestImpl: helper.impl, requestImpl,
  });
  assert.deepEqual(helper.calls, ['key.ensure', 'key.sign']);
  assert.equal(record.storageClass, 'secure_enclave');
  assert.equal(readDeviceEnrollment(home, {}, 'tinst_mac').keyId, 'pdk_1');
  assert.equal(fs.existsSync(deviceFileKeyPath(home, {})), false);
});

test('no helper and no opt-in: refusal, never a silent file key', async () => {
  const home = tempHome();
  await assert.rejects(resolveDeviceSigner({
    home, env: {}, helperRequestImpl: async () => null,
  }), { code: 'device_key_helper_unavailable' });
  assert.equal(fs.existsSync(deviceFileKeyPath(home, {})), false);
});

test('explicit file fallback: 0600 key, storage_class=file, visible warning', async () => {
  const home = tempHome();
  const warnings = [];
  const requestImpl = async (pathname, options) => {
    if (pathname.endsWith('/begin')) {
      assert.equal(options.body.storageClass, 'file');
      return {
        ok: true, state: 'pending', installationId: 'pinst_dev', keyId: 'pdk_file',
        thumbprint: 'tp', scopes: [], popPayload: 'payload-bytes',
      };
    }
    return {
      ok: true, state: 'active', installationId: 'pinst_dev', keyId: 'pdk_file',
      instanceId: 'tinst_vm', thumbprint: 'tp', storageClass: 'file',
    };
  };
  const record = await enrollDevice({
    home, env: {}, instanceId: 'tinst_vm', allowFileKey: true,
    helperRequestImpl: async () => null, requestImpl,
    write: (message) => warnings.push(message),
  });
  assert.equal(record.storageClass, 'file');
  assert.ok(warnings.some((message) => message.includes('file-backed')));
  const stat = fs.statSync(deviceFileKeyPath(home, {}, 'tinst_vm'));
  assert.equal(stat.mode & 0o777, 0o600);
  // Reused, not regenerated, on re-enrollment of the SAME instance.
  const before = fs.readFileSync(deviceFileKeyPath(home, {}, 'tinst_vm'), 'utf8');
  const signer = await resolveDeviceSigner({
    home, env: {}, allowFileKey: true, instanceId: 'tinst_vm',
    helperRequestImpl: async () => null,
  });
  assert.equal(signer.storageClass, 'file');
  assert.equal(fs.readFileSync(deviceFileKeyPath(home, {}, 'tinst_vm'), 'utf8'), before);
});

function thumbprintOf(jwk) {
  const canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
  return crypto.createHash('sha256').update(canonical).digest('base64url');
}

test('two instances on one home get different keys; same instance idempotent', async () => {
  const home = tempHome();
  const noHelper = async () => null;
  const a = await resolveDeviceSigner({ home, env: {}, allowFileKey: true, instanceId: 'tinst_a', helperRequestImpl: noHelper });
  const b = await resolveDeviceSigner({ home, env: {}, allowFileKey: true, instanceId: 'tinst_b', helperRequestImpl: noHelper });
  assert.notEqual(thumbprintOf(a.publicKeyJwk), thumbprintOf(b.publicKeyJwk));
  const a2 = await resolveDeviceSigner({ home, env: {}, allowFileKey: true, instanceId: 'tinst_a', helperRequestImpl: noHelper });
  assert.equal(thumbprintOf(a2.publicKeyJwk), thumbprintOf(a.publicKeyJwk));
});

test('legacy global key adopted only by the instance its record names', async () => {
  const home = tempHome();
  const noHelper = async () => null;
  // Pre-scoping state: global key + record naming tinst_first.
  const legacy = await resolveDeviceSigner({ home, env: {}, allowFileKey: true, helperRequestImpl: noHelper });
  const legacyPath = deviceFileKeyPath(home, {});
  assert.ok(fs.existsSync(legacyPath));
  const { deviceEnrollmentPath } = await import('../../src/remote-control/device-enrollment.js');
  fs.writeFileSync(deviceEnrollmentPath(home, {}), JSON.stringify({
    schema: 'agentsam.device-enrollment.v1', instanceId: 'tinst_first',
    installationId: 'pinst_1', keyId: 'pdk_1', thumbprint: thumbprintOf(legacy.publicKeyJwk),
    storageClass: 'file', scopes: [], enrolledAt: new Date().toISOString(),
  }), { mode: 0o600 });
  // Second instance must NOT reuse the legacy key.
  const other = await resolveDeviceSigner({ home, env: {}, allowFileKey: true, instanceId: 'tinst_second', helperRequestImpl: noHelper });
  assert.notEqual(thumbprintOf(other.publicKeyJwk), thumbprintOf(legacy.publicKeyJwk));
  assert.ok(fs.existsSync(legacyPath), 'legacy key untouched by other instance');
  // The named instance adopts it (same thumbprint, moved to scoped path).
  const adopted = await resolveDeviceSigner({ home, env: {}, allowFileKey: true, instanceId: 'tinst_first', helperRequestImpl: noHelper });
  assert.equal(thumbprintOf(adopted.publicKeyJwk), thumbprintOf(legacy.publicKeyJwk));
  assert.equal(fs.existsSync(legacyPath), false);
  assert.ok(fs.existsSync(deviceFileKeyPath(home, {}, 'tinst_first')));
});

test('helper lane passes per-instance keyLabel to ensure and sign', async () => {
  const home = tempHome();
  const seen = [];
  const pair = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = pair.publicKey.export({ format: 'jwk' });
  const impl = async (command, fields) => {
    seen.push([command, fields.keyLabel]);
    if (command === 'key.ensure') return { ok: true, storageClass: 'keychain', publicKeyJWK: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y } };
    return { ok: true, signatureBase64URL: 'c2ln' };
  };
  const signer = await resolveDeviceSigner({ home, env: {}, instanceId: 'tinst_mac', helperRequestImpl: impl });
  await signer.sign('payload');
  assert.deepEqual(seen, [['key.ensure', 'instance:tinst_mac'], ['key.sign', 'instance:tinst_mac']]);
});

test('enrollment record stores server + connectionId, explicit or from matching pairing', async () => {
  const { writeMachineConfig } = await import('../../src/remote-control/machine-connection.js');
  const requestImpl = async (pathname) => pathname.endsWith('/begin')
    ? { ok: true, state: 'pending', installationId: 'pinst_dev', keyId: 'pdk_1', thumbprint: 'tp', scopes: ['terminal.read'], popPayload: 'payload' }
    : { ok: true, state: 'active', installationId: 'pinst_dev', keyId: 'pdk_1', instanceId: 'tinst_mac', thumbprint: 'tp', storageClass: 'file' };

  // Explicit server/connection (enrolled instance may have no pairing config).
  const explicitHome = tempHome();
  const explicit = await enrollDevice({
    home: explicitHome, env: {}, instanceId: 'tinst_mac', allowFileKey: true,
    server: 'https://agentsam.example.com/', connectionId: 'conn_mac',
    helperRequestImpl: async () => null, requestImpl,
  });
  assert.equal(explicit.server, 'https://agentsam.example.com');
  assert.equal(explicit.connectionId, 'conn_mac');
  assert.equal(readDeviceEnrollment(explicitHome, {}, 'tinst_mac').server, 'https://agentsam.example.com');

  // Derived from the matching pairing config when not passed.
  const derivedHome = tempHome();
  writeMachineConfig({
    server: 'https://studio.example.test', connectionId: 'conn_derived',
    instanceId: 'tinst_mac', credential: 'agsc_legacy',
  }, derivedHome, {});
  const derived = await enrollDevice({
    home: derivedHome, env: {}, instanceId: 'tinst_mac', allowFileKey: true,
    helperRequestImpl: async () => null, requestImpl,
  });
  assert.equal(derived.server, 'https://studio.example.test');
  assert.equal(derived.connectionId, 'conn_derived');
});


// Real child-process round trip against a fake helper that, like the Swift
// one, announces itself with an id-less `ready` line before reading input.
test('helperRequest skips the ready line, handles split chunks, and surfaces helper errors', { skip: process.platform === 'win32' }, async () => {
  const { helperRequest } = await import('../../src/remote-control/device-enrollment.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-helper-node-'));
  const script = (name, body) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return file;
  };
  const ready = `echo '{"v":1,"type":"ready","serviceLabel":"com.inneranimalmedia.agentsam-rc"}'`;
  const ok = script('ok.sh', `${ready}\nread line\nprintf '{"v":1,"id":"enroll","ok":true,'\nsleep 0.1\necho '"command":"key.status","storageClass":"keychain"}'`);
  const result = await helperRequest('key.status', {}, { helperPath: ok });
  assert.equal(result.ok, true);
  assert.equal(result.storageClass, 'keychain');

  const failing = script('fail.sh', `${ready}\nread line\necho '{"v":1,"id":"enroll","ok":false,"command":"key.ensure","error":"boom","storageClass":"unavailable"}'`);
  await assert.rejects(helperRequest('key.ensure', {}, { helperPath: failing }), (error) => {
    assert.equal(error.code, 'device_helper_failed');
    assert.match(error.message, /boom/);
    assert.equal(error.storageClass, 'unavailable');
    return true;
  });

  const protocol = script('proto.sh', `${ready}\nread line\necho '{"v":1,"ok":false,"error":"invalid_request"}'`);
  await assert.rejects(helperRequest('key.status', {}, { helperPath: protocol }), /invalid_request/);

  const silent = script('silent.sh', `${ready}\nsleep 5`);
  assert.equal(await helperRequest('key.status', {}, { helperPath: silent, timeoutMs: 300 }), null);
  fs.rmSync(dir, { recursive: true, force: true });
});
