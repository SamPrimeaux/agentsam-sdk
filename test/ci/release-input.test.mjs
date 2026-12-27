import assert from 'node:assert/strict';
import test from 'node:test';
import { assertCurrentMain, assertRequestedCandidates, parsePackageSelection, validateReleaseInputs, queryRegistryVersions, assertUnpublished, assertSceneDependencies } from '../../scripts/ci/release-input.mjs';
const name='@inneranimalmedia/agentsam-sdk', sibling='@inneranimalmedia/agentsam-contracts';
const ok={mode:'stable',ref:'refs/heads/main',approvedVersion:'2.6.23',actualVersion:'2.6.23',packages:name};
test('stable manual inputs must be exact main/version and validated package names',()=>{
  assert.deepEqual(validateReleaseInputs(ok),[name]);
  assert.throws(()=>validateReleaseInputs({...ok,ref:'refs/heads/release/foo'}),/requires_main/);
  assert.throws(()=>validateReleaseInputs({...ok,approvedVersion:'2.6.22'}),/version_mismatch/);
  assert.throws(()=>validateReleaseInputs({...ok,packages:sibling}),/required_package_not_selected/);
  for(const value of ["x'; echo injected",`${name},`,`${name},${name}`,"--publish",`${name}\nother`]) assert.throws(()=>parsePackageSelection(value),/invalid_package_selection|duplicate_package_selection/);
  assert.throws(()=>validateReleaseInputs({...ok,publishEcommerce:true,ecommerceVersion:'',actualEcommerceVersion:'1.2.3'}),/missing_approval/);
});
test('alpha demands an approved alpha version; stable never accepts alpha',()=>{
  assert.throws(()=>validateReleaseInputs({...ok,mode:'alpha'}),/requires_alpha/);
  assert.throws(()=>validateReleaseInputs({...ok,approvedVersion:'2.6.23-alpha.1',actualVersion:'2.6.23-alpha.1'}),/requires_stable/);
  assert.deepEqual(validateReleaseInputs({...ok,mode:'alpha',approvedVersion:'2.6.23-alpha.1',actualVersion:'2.6.23-alpha.1'}),[]);
});
test('preflight surfaces actual candidate failure reason rather than wasting builds',()=>{
  assert.throws(()=>assertRequestedCandidates({publish_order:[],blocked:[{name,state:'version_bump_required',reason:'published immutable version'}],skipped:[]},[name],[name]),/required_package_not_a_release_candidate:.*version_bump_required:published immutable version/);
  assert.throws(()=>assertRequestedCandidates({publish_order:[{name}],blocked:[],skipped:[{name:sibling,state:'published_current',reason:'already published'}]},[name,sibling],[name]),/selected_package_not_a_release_candidate:.*published_current/);
  assert.doesNotThrow(()=>assertRequestedCandidates({publish_order:[{name},{name:sibling}],blocked:[],skipped:[]},[name,sibling],[name]));
});
test('stale and dirty release source is never admitted',()=>{
  const head='a'.repeat(40),remoteMain=head,expectedHead=head;
  assert.doesNotThrow(()=>assertCurrentMain({head,remoteMain,expectedHead,dirty:false}));
  assert.throws(()=>assertCurrentMain({head,remoteMain:'b'.repeat(40),expectedHead,dirty:false}),/not_current_main/);
  assert.throws(()=>assertCurrentMain({head,remoteMain,expectedHead,dirty:true}),/dirty/);
  assert.throws(()=>assertCurrentMain({head,remoteMain,expectedHead,dirty:' M package.json\n?? .agentsam/receipts/test.json'}),/release_worktree_dirty[\s\S]*package.json[\s\S]*test.json/);
  const many=Array.from({length:42},(_,i)=>`?? generated-${i}.json`).join('\n');
  assert.throws(()=>assertCurrentMain({head,remoteMain,expectedHead,dirty:many}),error=>{
    assert.match(error.message,/2 additional entries/);
    assert.doesNotMatch(error.message,/generated-41/);
    return true;
  });
});

test('registry admission never treats network or auth failures as an unpublished version',()=>{
 const lookup=(status,stdout='',stderr='')=>queryRegistryVersions('p@1.0.0',{run:()=>({status,stdout,stderr})});
 assert.deepEqual(lookup(1,'','npm error code E404'),{ok:true,versions:[]});
 for(const error of ['ETIMEDOUT','E401','503 Service Unavailable','proxy 404 Not Found']) assert.deepEqual(lookup(1,'',error),{ok:false,versions:[]});
 assert.deepEqual(lookup(0,'"1.0.0"'),{ok:true,versions:['1.0.0']});
 assert.deepEqual(lookup(0,'{}'),{ok:false,versions:[]});
 assert.throws(()=>assertUnpublished('p','1.0.0',()=>({ok:false,versions:[]})),/registry_state_unverified/);
 assert.throws(()=>assertUnpublished('p','1.0.0',()=>({ok:true,versions:['1.0.0']})),/already_published/);
});
test('scene dependency verification is driven by manifests not stale version constants',()=>{
 const scene={bundledDependencies:[sibling],dependencies:{[sibling]:'^2.6.19'}};
 const siblings=[{name:sibling,version:'2.6.19'}];
 assert.doesNotThrow(()=>assertSceneDependencies(scene,siblings,spec=>{assert.equal(spec,`${sibling}@^2.6.19`); return {ok:true,versions:['2.6.19']};}));
 assert.throws(()=>assertSceneDependencies(scene,siblings,()=>({ok:true,versions:['2.6.15']})),/dependency_version_unverified/);
});

test('stable release resume is restricted to an explicit approved cohort', () => {
  const common = { mode: 'stable', ref: 'refs/heads/main', actualVersion: '2.6.24', approvedVersion: '2.6.24', resumeCohort: true };
  assert.throws(() => validateReleaseInputs(common), /release_resume_requires_explicit_cohort/);
  assert.deepEqual(validateReleaseInputs({ ...common, packages: '@inneranimalmedia/agentsam-sdk,@inneranimalmedia/agentsam-rc' }),
    ['@inneranimalmedia/agentsam-sdk','@inneranimalmedia/agentsam-rc']);
});
