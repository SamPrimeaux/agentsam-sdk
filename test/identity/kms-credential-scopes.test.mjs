import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveCredentialScopes } from '../../packages/identity/src/core/studio-credentials.js';
const rows=[
  {capability_key:'memory.read',domain:'memory',is_mutating:0},
  {capability_key:'kms.keys.read',domain:'kms.keys',is_mutating:0},
  {capability_key:'kms.encrypt',domain:'kms',is_mutating:1},
];
const db={prepare:()=>({all:async()=>({results:rows})})};

test('read-only presets do not silently acquire KMS access',async()=>{
  for(const kind of ['account','service']) {
    assert.deepEqual(await resolveCredentialScopes(db,kind,{permissions:'read-only'}),['memory.read']);
  }
});

test('KMS scopes must be exact, active and requested explicitly',async()=>{
  for(const kind of ['account','service']) {
    assert.deepEqual(await resolveCredentialScopes(db,kind,{scopes:['kms.keys.read','kms.encrypt']}),['kms.keys.read','kms.encrypt']);
    await assert.rejects(resolveCredentialScopes(db,kind,{scopes:['kms.*']}),/kms_exact_scopes_required/);
    await assert.rejects(resolveCredentialScopes(db,kind,{scopes:['kms.keys.*']}),/kms_exact_scopes_required/);
    await assert.rejects(resolveCredentialScopes(db,kind,{scopes:['kms.unknown']}),/unknown_scopes/);
  }
  await assert.rejects(resolveCredentialScopes(db,'account',{scopes:['*','kms.encrypt']}),/kms_exact_scopes_required/);
  assert.deepEqual(await resolveCredentialScopes(db,'account',{permissions:'all'}),['*']);
});
