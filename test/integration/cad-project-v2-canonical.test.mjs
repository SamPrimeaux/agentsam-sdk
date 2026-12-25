import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { FileProjectStore, projectHash } from '../../src/lib/cad/project-store.js';
import { D1ProjectStore } from '../../src/lib/cad/d1-project-store.js';
import { localProjectRuntime } from '../../src/lib/cad/project-cli.js';
import { runProjectWorkflow } from '../../src/lib/cad/project-workflows.js';
import {
  canonicalizeCadProject, editableCadProjectView, validateCadProjectV2,
} from '../../src/lib/cad/project-v2.js';

const v1 = JSON.parse(fs.readFileSync(new URL('../fixtures/cad/courtyard-house.json', import.meta.url), 'utf8'));

function legacyStore(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cad-v2-canonical-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // Pre-canonicalization layout: v1 document in the revision file.
  const projectDir = path.join(dir, v1.id);
  fs.mkdirSync(projectDir, { recursive: true });
  const row = { project: v1, revision: 1, content_hash: projectHash(v1), message: 'legacy', created_at: 1 };
  fs.writeFileSync(path.join(projectDir, '1.json'), JSON.stringify(row));
  fs.writeFileSync(path.join(projectDir, 'head.json'), JSON.stringify({ revision: 1 }));
  return { dir, row };
}

test('v1 revision file reads migrated to v2, saves v2, reopens with geometry preserved', async t => {
  const { dir, row: legacyRow } = legacyStore(t);
  const store = new FileProjectStore(dir);
  const read = await store.read(v1.id);
  assert.equal(read.project.schema, 'cad.project.v2');
  assert.equal(read.revision, 1);
  assert.equal(read.migrated_from, 'cad.project.v1');
  assert.equal(read.legacy_content_hash, legacyRow.content_hash);
  assert.equal(read.content_hash, projectHash(read.project));
  assert.deepEqual(validateCadProjectV2(read.project), { valid: true, errors: [] });
  assert.deepEqual(editableCadProjectView(read.project).walls, v1.walls);
  assert.deepEqual(editableCadProjectView(read.project).rooms, v1.rooms);

  const saved = await store.save(read.project, 1, 'canonical save');
  assert.equal(saved.revision, 2);
  const onDisk = JSON.parse(fs.readFileSync(path.join(dir, v1.id, '2.json'), 'utf8'));
  assert.equal(onDisk.project.schema, 'cad.project.v2');
  const reopened = await new FileProjectStore(dir).read(v1.id);
  assert.deepEqual(reopened.project, saved.project);
  assert.equal(reopened.content_hash, saved.content_hash);
  // History intact: revision 1 still migrates on read.
  assert.equal((await store.read(v1.id, 1)).legacy_content_hash, legacyRow.content_hash);
});

test('v1 input to save is written as v2; tampered legacy hash refuses', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cad-v2-write-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new FileProjectStore(dir);
  const saved = await store.save(v1, 0);
  assert.equal(saved.project.schema, 'cad.project.v2');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, v1.id, '1.json'), 'utf8')).project.schema, 'cad.project.v2');

  const { dir: legacyDir } = legacyStore(t);
  const file = path.join(legacyDir, v1.id, '1.json');
  const tampered = JSON.parse(fs.readFileSync(file, 'utf8'));
  tampered.project = { ...tampered.project, name: 'tampered' };
  fs.writeFileSync(file, JSON.stringify(tampered));
  await assert.rejects(new FileProjectStore(legacyDir).read(v1.id), /revision_digest_mismatch/);
});

test('v2 document through the local CLI runtime: validate, save, apply, get, restore', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cad-v2-cli-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { execute } = localProjectRuntime(root);
  const v2 = canonicalizeCadProject(v1);
  const validation = await execute('design_project_validate', { project: v2 });
  assert.equal(validation.valid, true);
  assert.equal(validation.schema, 'cad.project.v2');
  const legacyValidation = await execute('design_project_validate', { project: v1 });
  assert.equal(legacyValidation.valid, true);
  assert.equal(legacyValidation.migrated_from, 'cad.project.v1');

  const saved = await execute('design_project_save', { project: v2, expected_revision: 0 });
  assert.equal(saved.project.schema, 'cad.project.v2');
  const edited = await execute('design_apply_operation', {
    project_id: v1.id, expected_revision: 1,
    operation: { type: 'update_wall', wallId: 'wall-0', updates: { height3D: 132 } },
  });
  assert.equal(edited.revision, 2);
  assert.equal(edited.project.schema, 'cad.project.v2');
  assert.equal(editableCadProjectView(edited.project).walls[0].height3D, 132);
  const got = await execute('design_project_get', {
    project_id: v1.id, revision: 2, expected_content_hash: edited.content_hash,
  });
  assert.deepEqual(got.project, edited.project);
  const restored = await execute('design_project_restore', {
    project_id: v1.id, revision: 1, expected_revision: 2,
  });
  assert.equal(restored.revision, 3);
  assert.equal(editableCadProjectView(restored.project).walls[0].height3D, 120);
});

test('workflows operate on v2 documents end to end (native lane stubbed)', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cad-v2-wf-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const native = {
    blenderBuild: async ({ output }) => { fs.writeFileSync(output, 'blend'); return { artifact: { path: output, sha256: 'a'.repeat(64) } }; },
    blenderInspect: async () => ({ objects: 1 }),
    blenderRenderPreview: async ({ output }) => { fs.writeFileSync(output, 'png'); return { artifact: { path: output } }; },
    blenderExport: async ({ output }) => { fs.writeFileSync(output, 'glb'); return { artifact: { path: output } }; },
  };
  const { createProjectRuntime } = await import('../../src/lib/cad/project-runtime.js');
  const runtime = createProjectRuntime({
    store: new FileProjectStore(path.join(root, 'projects')),
    artifactRoot: path.join(root, 'artifacts'), native,
  });
  // sha256File check in inspect/render/export verifies the blend bytes.
  const { sha256File } = await import('../../src/lib/cad/blender.js');
  native.blenderBuild = async ({ output }) => {
    fs.writeFileSync(output, 'blend');
    return { artifact: { path: output, sha256: sha256File(output) } };
  };
  const evidence = await runProjectWorkflow(runtime, 'cad.house_baseline',
    { project: canonicalizeCadProject(v1), expected_revision: 0 }, {});
  assert.equal(evidence.status, 'completed');
  assert.equal(evidence.verified_results.revision, 1);
  const edit = await runProjectWorkflow(runtime, 'cad.edit_preview', {
    project_id: v1.id, expected_revision: 1,
    operation: { type: 'update_wall', wallId: 'wall-0', updates: { height3D: 132 } },
  }, {});
  assert.equal(edit.status, 'completed');
  assert.equal(edit.verified_results.revision, 2);
});

test('D1 store: legacy v1 row/snapshot read-migrate, writes are v2', async t => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec(`CREATE TABLE designstudio_design_blueprints (
    id TEXT PRIMARY KEY, tenant_id TEXT, workspace_id TEXT, title TEXT,
    intent_json TEXT DEFAULT '{}', sketch_json TEXT DEFAULT '{}',
    generation_config_json TEXT DEFAULT '{}', status TEXT, updated_at TEXT);
  CREATE TABLE scene_snapshots (
    id TEXT PRIMARY KEY, workspace_id TEXT, user_id TEXT, tenant_id TEXT, name TEXT,
    project_type TEXT, entity_count INTEGER, r2_key TEXT, r2_bucket TEXT,
    project_id TEXT, version INTEGER, description TEXT, created_at INTEGER, updated_at INTEGER);`);
  const scope = { account_id: 'acct', workspace_id: 'ws', tenant_id: 'tenant' };
  const blobs = new Map();
  const objects = {
    async put(k, v) { blobs.set(k, v); },
    async get(k) { return blobs.has(k) ? { async text() { return blobs.get(k); } } : null; },
  };
  const db = {
    prepare(sql) {
      return { bind(...params) { return { sql, params, async first() { return sqlite.prepare(sql).get(...params) || null; } }; } };
    },
    async batch(statements) {
      sqlite.exec('BEGIN');
      try {
        const results = statements.map(s => ({ meta: { changes: Number(sqlite.prepare(s.sql).run(...s.params).changes) } }));
        sqlite.exec('COMMIT'); return results;
      } catch (e) { sqlite.exec('ROLLBACK'); throw e; }
    },
  };
  // Seed a legacy v1 row + snapshot exactly as the old store wrote them.
  const legacyHash = projectHash(v1);
  sqlite.prepare(`INSERT INTO designstudio_design_blueprints
    (id,tenant_id,workspace_id,title,intent_json,sketch_json,generation_config_json,status)
    VALUES (?,?,?,?,?,?,?,'structured')`)
    .run(v1.id, scope.tenant_id, scope.workspace_id, v1.name,
      JSON.stringify({ account_id: scope.account_id }), JSON.stringify(v1),
      JSON.stringify({ project_revision: 1, content_hash: legacyHash }));
  const legacyKey = 'legacy/1.json';
  blobs.set(legacyKey, JSON.stringify({ project: v1, revision: 1, content_hash: legacyHash, message: 'legacy', created_at: 1 }));
  sqlite.prepare(`INSERT INTO scene_snapshots
    (id,workspace_id,user_id,tenant_id,name,project_type,entity_count,r2_key,r2_bucket,project_id,version,description,created_at,updated_at)
    VALUES ('scene_legacy',?,?,?,?,'CAD_PROJECT',?,?,?,?,1,'legacy',1,1)`)
    .run(scope.workspace_id, scope.account_id, scope.tenant_id, v1.name,
      v1.walls.length, legacyKey, 'test-bucket', v1.id);

  const store = new D1ProjectStore({ db, objects, bucket: 'test-bucket', scope });
  const current = await store.read(v1.id);
  assert.equal(current.project.schema, 'cad.project.v2');
  assert.equal(current.migrated_from, 'cad.project.v1');
  assert.equal(current.legacy_content_hash, legacyHash);
  assert.deepEqual(editableCadProjectView(current.project).walls, v1.walls);

  const saved = await store.save(current.project, 1, 'canonical');
  assert.equal(saved.revision, 2);
  const row = sqlite.prepare('SELECT sketch_json, intent_json FROM designstudio_design_blueprints WHERE id=?').get(v1.id);
  assert.equal(JSON.parse(row.sketch_json).schema, 'cad.project.v2');
  assert.equal(JSON.parse(row.intent_json).contract, 'cad.project.v2');
  const snapshot = [...blobs.values()].map(v => JSON.parse(v)).find(v => v.revision === 2);
  assert.equal(snapshot.project.schema, 'cad.project.v2');
  // Legacy snapshot revision still readable and migrated.
  const old = await store.read(v1.id, 1);
  assert.equal(old.project.schema, 'cad.project.v2');
  assert.equal(old.legacy_content_hash, legacyHash);
  const restored = await store.restore(v1.id, 1, 2);
  assert.equal(restored.revision, 3);
  assert.equal(restored.project.schema, 'cad.project.v2');
});
