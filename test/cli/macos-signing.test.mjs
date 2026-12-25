import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCodesigningIdentities, pickSigningIdentity, signLocalBinary } from '../../src/lib/setup/macos-signing.js';

const H1 = 'A'.repeat(40);
const H2 = 'B'.repeat(40);
const LISTING = `  1) ${H1} "Apple Development: dev@example.test (ABCDE12345)"
  2) ${H2} "Developer ID Application: Example Inc (ZZZZZ99999)"
     2 valid identities found
`;

test('parses identities and prefers the strongest certificate type', () => {
  const ids = parseCodesigningIdentities(LISTING);
  assert.equal(ids.length, 2);
  assert.equal(pickSigningIdentity(ids).hash, H2);
  assert.equal(pickSigningIdentity(ids.slice(0, 1)).hash, H1);
  assert.equal(pickSigningIdentity([{ hash: H1, name: 'iPhone Distribution: x' }]), null, 'unrelated certificates are never used');
  assert.deepEqual(parseCodesigningIdentities('     0 valid identities found'), []);
});

test('signs with the identity hash and an explicit identifier, then verifies', async () => {
  const calls = [];
  const run = async (cmd, args) => { calls.push([cmd, ...args]); return { stdout: cmd === 'security' ? LISTING : '' }; };
  const out = await signLocalBinary('/tmp/agentsamd', { identifier: 'com.example.agentsamd', platform: 'darwin', run });
  assert.deepEqual(out, { signed: true, identifier: 'com.example.agentsamd' });
  assert.deepEqual(calls[1], ['codesign', '--force', '--sign', H2, '-i', 'com.example.agentsamd', '/tmp/agentsamd']);
  assert.deepEqual(calls[2], ['codesign', '--verify', '--strict', '/tmp/agentsamd']);
  assert.ok(!JSON.stringify(calls).includes('Example Inc'), 'the certificate name (an email) is never passed around');
});

test('no identity, non-macOS, missing identifier and tool failures leave the binary untouched and never throw', async () => {
  const none = async () => ({ stdout: '     0 valid identities found\n' });
  assert.deepEqual(await signLocalBinary('/x', { identifier: 'i', platform: 'darwin', run: none }), { signed: false, reason: 'no_identity' });
  assert.deepEqual(await signLocalBinary('/x', { identifier: 'i', platform: 'linux' }), { signed: false, reason: 'not_macos' });
  assert.deepEqual(await signLocalBinary('/x', { platform: 'darwin' }), { signed: false, reason: 'identifier_required' });
  const boom = async (cmd) => { if (cmd === 'codesign') throw Object.assign(new Error('keychain locked'), { code: 1 }); return { stdout: LISTING }; };
  const failed = await signLocalBinary('/x', { identifier: 'i', platform: 'darwin', run: boom });
  assert.equal(failed.signed, false);
  assert.equal(failed.reason, '1');
});
