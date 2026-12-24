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
  assert.equal(readDeviceEnrollment(home, {}).keyId, 'pdk_1');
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
  const stat = fs.statSync(deviceFileKeyPath(home, {}));
  assert.equal(stat.mode & 0o777, 0o600);
  // Reused, not regenerated, on the next enrollment.
  const before = fs.readFileSync(deviceFileKeyPath(home, {}), 'utf8');
  const signer = await resolveDeviceSigner({
    home, env: {}, allowFileKey: true, helperRequestImpl: async () => null,
  });
  assert.equal(signer.storageClass, 'file');
  assert.equal(fs.readFileSync(deviceFileKeyPath(home, {}), 'utf8'), before);
});
