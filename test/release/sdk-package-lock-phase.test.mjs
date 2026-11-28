import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { expectedSdkTarballVersion } from '../../apps/local-studio/scripts/sdk-package-lock-phase.mjs';

function fixture({ state = 'candidate', target = '2.6.19', latest = '2.6.18' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-sdk-release-phase-'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: target }));
  fs.writeFileSync(path.join(root, 'agentsam.yaml'), `schema_version: "2.0"\nrelease:\n  root_sdk:\n    target_version: "${target}"\n    state: ${state}\n    current_latest: "${latest}"\n`);
  return root;
}

test('candidate Local Studio lock uses the latest published SDK without matching app version to candidate', () => {
  const root = fixture();
  try {
    const result = expectedSdkTarballVersion(root, '2.6.18');
    assert.deepEqual(result, { version: '2.6.18', phase: 'candidate-uses-previous-published-sdk' });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('published SDK phase switches product locks to the published target', () => {
  const root = fixture({ state: 'published', target: '2.6.19', latest: '2.6.19' });
  try {
    const result = expectedSdkTarballVersion(root, '2.6.18');
    assert.deepEqual(result, { version: '2.6.19', phase: 'published-verification' });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('explicit published verification refuses an unpublished candidate', () => {
  const root = fixture();
  try {
    assert.throws(() => expectedSdkTarballVersion(root, '2.6.18', { requirePublished: true }), /published_sdk_phase_required/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
