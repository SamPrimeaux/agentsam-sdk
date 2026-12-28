#!/usr/bin/env node
/** Cheap, read-only admission before expensive installs/builds. Reuses the
 * existing package planner for dependency/registry/source eligibility after
 * the root install; does not publish, mutate tags, or decide versions. */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const PACKAGE = /^@inneranimalmedia\/[a-z0-9][a-z0-9._-]*$/;
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const SDK = '@inneranimalmedia/agentsam-sdk';
export function parsePackageSelection(raw = '') {
  if (typeof raw !== 'string') throw new Error('release_invalid_package_selection');
  if (!raw.trim()) return [];
  const names = raw.split(',').map(s=>s.trim());
  if (names.some(n=>!PACKAGE.test(n))) throw new Error('release_invalid_package_selection');
  if (new Set(names).size !== names.length) throw new Error('duplicate_package_selection');
  return names;
}
export function assertRequestedCandidates(plan, selected, required) {
  if (!Array.isArray(plan?.publish_order) || !Array.isArray(plan?.blocked) || !Array.isArray(plan?.skipped)) throw new Error('release_plan_invalid');
  const byName = new Map(plan.publish_order.map(row=>[row.name,row]));
  const rows = [...plan.blocked, ...plan.skipped];
  const explain = name => { const row = rows.find(x=>x.name===name); return `${name}:${row?.state || 'not_a_candidate'}:${row?.reason || 'not present in the publish plan'}`; };
  const missingRequired = required.filter(name=>!byName.has(name));
  if (missingRequired.length) throw new Error(`required_package_not_a_release_candidate:${missingRequired.map(explain).join('; ')}`);
  const missingSelected = selected.filter(name=>!byName.has(name));
  if (missingSelected.length) throw new Error(`selected_package_not_a_release_candidate:${missingSelected.map(explain).join('; ')}`);
}
/** npm E404 is the only registry response that proves absence; an outage,
 * malformed response, timeout or authentication failure is unknown, not free. */
export function queryRegistryVersions(spec, { cwd=process.cwd(), run=spawnSync }={}) {
  const r=run('npm',['view',spec,'version','--json','--prefer-online','--fetch-retries=0'],{cwd,encoding:'utf8',timeout:20_000,maxBuffer:1024*1024});
  if(r.status!==0){
    const text=`${r.stderr||''} ${r.stdout||''}`;
    return {ok:/\bE404\b/.test(text),versions:[]};
  }
  try {
    const raw=JSON.parse(r.stdout), values=Array.isArray(raw)?raw:[raw];
    const versions=values.map(v=>typeof v==='string'?v:v?.version);
    if(!versions.length||versions.some(v=>typeof v!=='string'||!VERSION.test(v))) return {ok:false,versions:[]};
    return {ok:true,versions};
  }catch{return {ok:false,versions:[]};}
}
export function assertUnpublished(name,version,query=queryRegistryVersions) {
  const spec=`${name}@${version}`, data=query(spec);
  if(!data.ok) throw new Error(`registry_state_unverified:${spec}`);
  if(data.versions.length) throw new Error(`version_already_published:${spec}`);
}
export function sceneDependencySpecs(scene, siblings) {
  const wanted=scene.bundledDependencies;
  if(!Array.isArray(wanted)||!wanted.length) throw new Error('scene_bundled_dependencies_missing');
  return wanted.map(name=>{
    if(!PACKAGE.test(name)) throw new Error('scene_bundled_dependency_invalid');
    const sibling=siblings.find(m=>m.name===name);
    const range=scene.dependencies?.[name];
    if(!sibling||!VERSION.test(sibling.version||'')||typeof range!=='string'||!range) throw new Error(`scene_dependency_manifest_missing:${name}`);
    return {name,version:sibling.version,range};
  });
}
export function assertSceneDependencies(scene,siblings,query=queryRegistryVersions) {
  for(const {name,version,range} of sceneDependencySpecs(scene,siblings)) {
    const result=query(`${name}@${range}`);
    if(!result.ok||!result.versions.includes(version)) throw new Error(`scene_dependency_version_unverified:${name}@${version} (${range})`);
  }
}
export function validateReleaseInputs({mode,ref,approvedVersion,actualVersion,packages='',publishEcommerce=false,ecommerceVersion='',actualEcommerceVersion=null,resumeCohort=false}) {
  if(ref!=='refs/heads/main') throw new Error('release_requires_main');
  if (!VERSION.test(approvedVersion || '') || approvedVersion !== actualVersion) throw new Error('release_version_mismatch');
  if (mode==='stable') {
    if (approvedVersion.includes('-')) throw new Error('stable_release_requires_stable_version');
    const names=parsePackageSelection(packages);
    if (resumeCohort && !names.length) throw new Error('release_resume_requires_explicit_cohort');
    if (names.length && !names.includes(SDK)) throw new Error('required_package_not_selected:'+SDK);
    if (publishEcommerce && (!VERSION.test(ecommerceVersion)||ecommerceVersion!==actualEcommerceVersion)) throw new Error('ecommerce_release_version_mismatch_or_missing_approval');
    return names;
  }
  if (mode==='alpha' && !/^\d+\.\d+\.\d+-alpha\./.test(approvedVersion)) throw new Error('alpha_release_requires_alpha_version');
  if (!['alpha','scene'].includes(mode)) throw new Error('release_mode_invalid');
  return [];
}
function git(args) {
  const r=spawnSync('git',args,{encoding:'utf8',timeout:20_000,maxBuffer:1024*1024});
  if (r.status!==0) throw new Error(`release_git_check_failed:${args[0]}`);
  return r.stdout.trim();
}
export function assertCurrentMain({head,remoteMain,dirty,expectedHead}) {
  if (!/^[0-9a-f]{40}$/.test(head)||head!==remoteMain||head!==expectedHead) throw new Error('release_source_not_current_main');
  if (dirty) {
    // Keep the rejection strict, but identify the files that caused it. Never
    // print diffs/file contents or silently clean a release checkout.
    const entries = typeof dirty === 'string' ? dirty.split('\n') : [];
    const details = entries.slice(0, 40).join('\n');
    const omitted = entries.length > 40 ? `\n... ${entries.length - 40} additional entries` : '';
    throw new Error(`release_worktree_dirty${details ? `\n${details}${omitted}` : ''}`);
  }
}
function main() {
  const mode=process.argv[2];
  const env=process.env;
  if (!['stable','alpha','scene','python','deploy'].includes(mode)) throw new Error('release_mode_invalid');
  // Reject invalid event/ref before any network or toolchain work. Tags are
  // accepted only for the Python lane and still must identify current main.
  if (mode==='python') {
    if (!/^refs\/tags\/py-v[^/]+$/.test(env.GITHUB_REF || '')) throw new Error('python_release_requires_version_tag');
  } else if (env.GITHUB_REF!=='refs/heads/main') throw new Error('release_requires_main');
  if (!['python','deploy'].includes(mode)) {
    const file=mode==='scene'?'packages/iamscene/package.json':'package.json';
    const manifest=JSON.parse(readFileSync(file,'utf8'));
    const ecommerce=env.PUBLISH_ECOMMERCE==='true';
    const ecommerceManifest=ecommerce?JSON.parse(readFileSync('apps/ecommerce-cms-agentsam/package.json','utf8')):null;
    validateReleaseInputs({mode,ref:env.GITHUB_REF,approvedVersion:env.APPROVED_VERSION,actualVersion:manifest.version,packages:env.RELEASE_PACKAGES||'',publishEcommerce:ecommerce,ecommerceVersion:env.ECOMMERCE_VERSION||'',actualEcommerceVersion:ecommerceManifest?.version,resumeCohort:env.RESUME_COHORT==='true'});
  }
  const head=git(['rev-parse','HEAD']);
  const remoteMain=git(['ls-remote','--exit-code','origin','refs/heads/main']).split(/\s+/)[0];
  assertCurrentMain({head,remoteMain,dirty:git(['status','--porcelain','--untracked-files=all']),expectedHead:env.GITHUB_SHA});
  if(['stable','alpha','scene'].includes(mode)) {
    const file=mode==='scene'?'packages/iamscene/package.json':'package.json';
    const manifest=JSON.parse(readFileSync(file,'utf8'));
    if (mode==='stable' && env.RESUME_COHORT==='true') {
      const registry=queryRegistryVersions(manifest.name+'@'+manifest.version);
      if (!registry.ok) throw new Error('registry_state_unverified:'+manifest.name+'@'+manifest.version);
      // Exact artifact integrity is checked after build and before any publish.
    } else assertUnpublished(manifest.name,manifest.version);
    if(mode==='scene') {
      const declared=JSON.parse(readFileSync('packages/iamscene/agentsam.package.json','utf8'));
      if(declared.version!==manifest.version||declared.name!==manifest.name) throw new Error('iamscene_release_version_mismatch');
      const siblings=(manifest.bundledDependencies||[]).map(name=>{
        if(!PACKAGE.test(name)) throw new Error('scene_bundled_dependency_invalid');
        return JSON.parse(readFileSync(`packages/${name.split('/')[1]}/package.json`,'utf8'));
      });
      assertSceneDependencies(manifest,siblings);
    }
  }
  console.log(`RELEASE_INPUT_PREFLIGHT_PASS ${mode} ${head}`);
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try { main(); } catch(error){console.error(error.message);process.exitCode=1;}
}
