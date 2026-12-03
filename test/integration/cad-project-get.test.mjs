import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { localProjectRuntime } from '../../src/lib/cad/project-cli.js';

test('local design_project_get preserves exact CAD revisions and validates lookup arguments', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-cad-read-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = JSON.parse(fs.readFileSync(new URL('../fixtures/cad/courtyard-house.json', import.meta.url), 'utf8'));
  const { execute } = localProjectRuntime(root);
  const saved = await execute('design_project_save', { project, expected_revision: 0 });
  await execute('design_project_save', { project: { ...project, name: 'Second revision' }, expected_revision: 1 });
  const input = { project_id: project.id, revision: 1, expected_content_hash: saved.content_hash };
  assert.deepEqual(await execute('design_project_get', input), saved);
  assert.equal((await execute('design_project_get', { project_id: project.id })).revision, 2);
  await assert.rejects(execute('design_project_get', { ...input, project_id: [project.id] }), /invalid_project_id/);
  await assert.rejects(execute('design_project_get', { ...input, expected_content_hash: '' }), /invalid_expected_content_hash/);
  await assert.rejects(execute('design_project_get', { ...input, expected_content_hash: '0'.repeat(64) }), /reopen_verification_failed/);
});
