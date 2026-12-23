import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { RUNTIME_OPERATION_IDS, runtimeOperationEffect, RUNTIME_PROVIDER_OPERATION_ALIASES } from '../src/operations.js';

test('runtime operation projections match the canonical contract', () => {
  const root = new URL('../../../', import.meta.url);
  execFileSync(process.execPath, [fileURLToPath(new URL('scripts/generate-runtime-operations.mjs', root)), '--check']);
  const catalog = JSON.parse(readFileSync(new URL('packages/agentsam-contracts/schemas/runtime-operations.v1.json', root), 'utf8'));
  const records = ['health','terminal','filesystem','process','git','pty','container'].flatMap(group => catalog.groups[group]);
  assert.deepEqual(RUNTIME_OPERATION_IDS, records.map(row => row.id));
  for (const {id,effect} of records) assert.equal(runtimeOperationEffect(id), effect, id);
  assert.deepEqual(RUNTIME_PROVIDER_OPERATION_ALIASES, catalog.providerAliases);
  assert.equal(runtimeOperationEffect('unknown.operation'), 'write');
});


test('raw native Git command inventory is comprehensive and conservatively authorized', () => {
  const root = new URL('../../../', import.meta.url);
  const catalog = JSON.parse(readFileSync(new URL('packages/agentsam-contracts/schemas/runtime-operations.v1.json', root), 'utf8'));
  const native = catalog.groups.git.filter(row => row.nativeCommand);
  const commands = new Set(native.map(row => row.nativeCommand));
  assert.ok(commands.size >= 180);
  assert.equal(commands.size, native.length);
  for (const command of ['init','clone','add','commit','push','pull','fetch','checkout','switch','stash','merge','rebase','revert','cherry-pick','bisect','tag','notes','worktree','submodule','sparse-checkout','fast-import','fast-export','cat-file','hash-object','update-index','update-ref','credential','fsck','gc','repack','archive','bundle','config','help','lfs']) {
    assert.ok(commands.has(command), command);
  }
  for (const row of native) {
    assert.equal(row.id, 'git.command.' + row.nativeCommand);
    assert.equal(runtimeOperationEffect(row.id), 'write');
  }
});
