#!/usr/bin/env node
/** Owner-repository CI control plane. npm graph remains diagnostic only.
 * Narrow, reviewed input rules plus recent successful main job receipts
 * authorize reuse; unavailable evidence falls back to the entire suite. */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readChangeSet, readPackageGraph, calculateImpact } from '../../src/repository/impact.js';
export { readChangeSet, readPackageGraph, calculateImpact };

export const REQUIRED_JOBS = Object.freeze(['plan', 'sdk', 'checks', 'apps', 'go', 'packaging', 'rc', 'release-build', 'studio-worker-gate', 'runtime-conformance', 'consolidation-wave']);
const SHA = /^[0-9a-f]{40}$/;
const validSha = (s) => typeof s === 'string' && SHA.test(s) && !/^0+$/.test(s);
const sorted = (values) => [...new Set(values)].sort();
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const GIT_MAX_BYTES = 32 * 1024 * 1024;

function git(root, args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: GIT_MAX_BYTES, timeout: 30_000 });
  if (result.status !== 0) throw new Error(`ci_git_failed:${args[0]}`);
  return result.stdout;
}

export function resolveRange({ eventName, event = {}, head }) {
  if (!validSha(head)) throw new Error('ci_invalid_head_sha');
  if (eventName === 'pull_request') {
    const base = event.pull_request?.base?.sha;
    return validSha(base) ? { base, head, reason: 'pull-request-base-to-checked-out-merge' } : { base: null, head, reason: 'missing-pr-base' };
  }
  if (eventName === 'push') {
    const base = event.before;
    return validSha(base) ? { base, head, reason: 'push-before-to-head' } : { base: null, head, reason: 'missing-push-base' };
  }
  return { base: null, head, reason: 'manual-or-unknown-event-full-verification' };
}

// The native test scripts archive exact tracked sources. Keep the coverage
// test aligned with both archive commands; a change to any workflow/toolchain
// or input list forces full verification. Do not infer coverage from npm.
export const NATIVE_INPUTS = Object.freeze([
  'apps/agentsam-go-worker/', 'native/agentsam-machine/', 'python/',
  'test/conformance/', 'test/fixtures/', 'packages/agentsam-contracts/schemas/',
  'packages/runtime-protocol/', 'packages/agentsam-vault/', 'packages/agentsam-errors/',
  'protocol/', 'contracts/', 'apps/local-studio/backend/worker/',
  'apps/local-studio/backend/migrations/', 'apps/ecommerce-cms-agentsam/cms-editor/fixtures/',
  'package.json', 'package-lock.json', '.nvmrc', '.github/',
  'scripts/test-runtime-container.sh', 'scripts/test-runtime-sandbox-image.sh', 'scripts/ci/',
]);
const reusableJobNames = Object.freeze({
  'runtime-conformance':['runtime-conformance (amd64)','runtime-conformance (arm64)'],
  go:['go (runtime, container, worker)'],
  rc:['rc (package, live acceptance)'],
  packaging:['packaging (installed package, Python tools)'],
});
const proofMaxAge=48*60*60*1000;
const nativeInput = file=>NATIVE_INPUTS.some(prefix=>prefix.endsWith('/')?file.startsWith(prefix):file===prefix);
const safeFrontendSource = file=>/^apps\/local-studio\/frontend\/src\/.+\.(?:ts|tsx|js|jsx|css|scss|svg|png|webp|jpg|jpeg)$/.test(file)
  && !/(^|\/)(?:package\.json|tsconfig[^/]*|vite\.config[^/]*|[^/]+\.config\.[^/]+)$/.test(file);
export function reuseCandidates(changes, eventName) {
  if (!['pull_request','push'].includes(eventName)||!changes.known||!changes.paths.length) return [];
  // A dependency/CI/toolchain or unrecognized native path must be retested.
  const global=changes.paths.some(file=>/(^|\/)(?:package\.json|package-lock\.json|npm-shrinkwrap\.json|Cargo\.toml|Cargo\.lock|go\.mod|go\.sum|pyproject\.toml|\.npmrc|\.nvmrc|\.gitattributes|\.gitmodules|\.dockerignore|\.node-version)$/.test(file)
    || file.startsWith('.github/') || file.startsWith('scripts/'));
  if(global) return [];
  const candidates=[];
  if(changes.paths.every(file=>!nativeInput(file))) candidates.push('runtime-conformance');
  // For the broader standalone Go/RC/Python lanes, allow only authored Studio
  // frontend source, not backend, shared packages, lockfiles or build scripts.
  if(changes.paths.every(safeFrontendSource)) candidates.push('go','rc','packaging');
  return candidates;
}
function exactBaseProof(run,jobs,base,now=Date.now()) {
  if(!validSha(base)||run?.head_sha!==base||run.head_branch!=='main'||run.event!=='push'
    ||run.status!=='completed'||run.conclusion!=='success'||!Number.isSafeInteger(run.id)||!Number.isSafeInteger(run.run_attempt)) return null;
  const timestamp=Date.parse(run.updated_at);
  if(!Number.isFinite(timestamp)||timestamp>now||now-timestamp>proofMaxAge) return null;
  const passed=name=>jobs.filter(j=>j.name===name).length===1 && jobs.some(j=>j.name===name&&j.status==='completed'&&j.conclusion==='success');
  if(!passed('verify')) return null;
  return {source_sha:base,run_id:run.id,run_attempt:run.run_attempt,verified_at:run.updated_at,
    successful_jobs:Object.entries(reusableJobNames).filter(([,names])=>names.every(passed)).map(([id])=>id)};
}
export {exactBaseProof};
export async function loadBaseProof({repo,base,token,fetchImpl=fetch,runId,now=Date.now()}={}) {
  if(!validSha(base)||!token||!/^[-\w.]+\/[-\w.]+$/.test(repo||'')||(runId!=null&&!Number.isSafeInteger(runId))) return null;
  const request=async suffix=>{
    const response=await fetchImpl('https://api.github.com/repos/'+repo+suffix,{headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json'},signal:AbortSignal.timeout(12000)});
    if(!response.ok) throw Error('ci_baseline_unavailable');
    return response.json();
  };
  try {
    const run=runId
      ? await request('/actions/runs/'+runId)
      : (await request('/actions/workflows/ci.yml/runs?branch=main&event=push&head_sha='+base+'&per_page=10')).workflow_runs?.sort((a,b)=>b.id-a.id)[0];
    if(!run||run.head_sha!==base||run.workflow_id==null||run.conclusion!=='success'||run.status!=='completed')return null;
    // A passed run from another workflow cannot authorize reuse.
    const workflow=await request('/actions/workflows/ci.yml');
    if(workflow.id!==run.workflow_id)return null;
    const {jobs=[]}=await request('/actions/runs/'+run.id+'/attempts/'+run.run_attempt+'/jobs?per_page=100');
    return exactBaseProof(run,jobs,base,now);
  } catch { return null; }
}

export function createPlan({ head, eventName, changes, graph, base=null, baseProof=null }) {
  if (!validSha(head)) throw new Error('ci_invalid_head_sha');
  const candidates=reuseCandidates(changes,eventName);
  const reused=baseProof?.source_sha===base && validSha(base)
    ? candidates.filter(job=>baseProof.successful_jobs?.includes(job)) : [];
  const required = [...REQUIRED_JOBS, ...(eventName === 'pull_request' ? [] : ['ui'])].filter(job=>!reused.includes(job));
  const allowedSkipped = [...(eventName === 'pull_request' ? ['ui'] : []),...reused];
  const impact = calculateImpact(changes, graph);
  const payload = { schema: 'agentsam.ci.plan.v1', source_sha: head, event: eventName, required_jobs: required, allowed_skipped_jobs: allowedSkipped,
    changed_files: changes.known ? changes.paths.length : null, change_reason: changes.reason,
    graph_digest: hash(graph.nodes), impact_mode: impact.mode, impact_reason: impact.reason, affected_packages: impact.packages,
    selection_authority: reused.length>0, reused_jobs: reused, base_proof: reused.length?baseProof:null };
  return { ...payload, plan_digest: hash(payload) };
}

export function verifyResults({ plan, needs, head, eventName, expectedPlan=null }) {
  if (!plan || plan.schema !== 'agentsam.ci.plan.v1' || plan.source_sha !== head || plan.event !== eventName || !validSha(head)) throw new Error('ci_missing_or_stale_plan');
  const { plan_digest: digest, ...payload } = plan;
  if (hash(payload) !== digest || (plan.selection_authority && (!expectedPlan||expectedPlan.plan_digest!==digest))) throw new Error('ci_invalid_plan_digest_or_authority');
  // Full plans never depend on an external artifact. Selective plans must
  // match an independently recomputed current source + verified base plan.
  const required = expectedPlan?.required_jobs ?? [...REQUIRED_JOBS, ...(eventName === 'pull_request' ? [] : ['ui'])];
  const allowed = expectedPlan?.allowed_skipped_jobs ?? (eventName === 'pull_request' ? ['ui'] : []);
  if (JSON.stringify(plan.required_jobs) !== JSON.stringify(required) || JSON.stringify(plan.allowed_skipped_jobs) !== JSON.stringify(allowed)) throw new Error('ci_plan_coverage_mismatch');
  if (!needs || typeof needs !== 'object' || Array.isArray(needs)) throw new Error('ci_missing_needs');
  const expected = sorted([...required, ...allowed]);
  const actual = Object.keys(needs).sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`ci_job_inventory_mismatch:expected=${expected.join(',')}:actual=${actual.join(',')}`);
  const jobs = Object.fromEntries(expected.map((name) => [name, needs[name]?.result ?? null]));
  const failures = required.filter((name) => jobs[name] !== 'success').map((name) => ({ job: name, result: jobs[name] }));
  for (const name of allowed) if (!['success', 'skipped'].includes(jobs[name])) failures.push({ job: name, result: jobs[name] });
  return { schema: 'agentsam.ci.receipt.v1', source_sha: head, plan_digest: digest, event: eventName, ok: failures.length === 0, jobs, failures,
    allowed_skipped_jobs: allowed.filter((name) => jobs[name] === 'skipped'), reused_jobs: (plan.reused_jobs||[]).filter(name=>jobs[name]==='skipped'),base_proof:plan.base_proof??null };
}

function jsonEnv(name) {
  if (!process.env[name]) throw new Error(`ci_missing_env:${name}`);
  return JSON.parse(process.env[name]);
}
function writeReceipt(value) {
  console.log(JSON.stringify(value, null, 2));
  if (process.env.CI_RECEIPT_PATH) writeFileSync(process.env.CI_RECEIPT_PATH, JSON.stringify(value, null, 2) + '\n');
}
async function main() {
  const command = process.argv[2];
  const root = process.cwd();
  const head = git(root, ['rev-parse', 'HEAD']).trim();
  if (process.env.GITHUB_SHA && process.env.GITHUB_SHA !== head) throw new Error('ci_checkout_sha_mismatch');
  const eventName = process.env.GITHUB_EVENT_NAME || 'local';
  if (command === 'plan') {
    if (git(root, ['status', '--porcelain', '--untracked-files=no']).trim()) throw new Error('ci_checkout_tracked_dirty');
    // Reject invalid source workflow definitions before the expensive fan-out.
    // Same projector used by the universal registry, no npm installation.
    const { projectSourceWorkflows } = await import('../../src/workflows/catalog.js');
    projectSourceWorkflows(root);
    const event = process.env.GITHUB_EVENT_PATH ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')) : {};
    const range = resolveRange({ eventName, event, head });
    const changes = readChangeSet(root, range);
    const graph = readPackageGraph(root, head);
    const baseProof=reuseCandidates(changes,eventName).length ? await loadBaseProof({repo:process.env.GITHUB_REPOSITORY,base:range.base,token:process.env.GH_TOKEN}) : null;
    const plan = createPlan({ head, eventName, changes, graph, base:range.base, baseProof });
    writeReceipt(plan);
    // Retain one observational lifecycle artifact in the existing plan job.
    // Diagnostic failure is explicit and never becomes CI selection authority.
    if (process.env.CI_EVOLUTION_PATH) {
      let observation;
      try {
        const { inspectEvolution } = await import('../../src/workflows/evolution.js');
        observation = inspectEvolution({root,ciInput:{head,base:range.base,changes,graph}});
      } catch {
        observation = {schema:'agentsam.ecosystem.evolution.observation.v1',source:{git_sha:head},
          observation_status:'failed',delivery:{release_status:'unverified',merge_authority:false,
            publication_authority:false,blockers:['evolution_observation_failed']}};
      }
      writeFileSync(process.env.CI_EVOLUTION_PATH,JSON.stringify(observation,null,2)+'\n');
    }
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `plan=${JSON.stringify(plan)}\n`);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## CI plan\n\nSource: \`${head}\` · ${plan.changed_files ?? 'unknown'} changed files · ${plan.affected_packages.length} shadow-affected packages. Reused lanes: ${plan.reused_jobs.join(', ') || 'none (full suite)'}.\n`);
  } else if (command === 'verify') {
    const plan=jsonEnv('CI_PLAN_JSON');
    let expectedPlan=null;
    if(plan.selection_authority){
      const event=JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH,'utf8'));
      const range=resolveRange({eventName,event,head});
      const changes=readChangeSet(root,range);
      const baseProof=await loadBaseProof({repo:process.env.GITHUB_REPOSITORY,base:range.base,token:process.env.GH_TOKEN,runId:plan.base_proof?.run_id});
      expectedPlan=createPlan({head,eventName,changes,graph:readPackageGraph(root,head),base:range.base,baseProof});
    }
    const receipt = verifyResults({ plan, needs: jsonEnv('CI_NEEDS_JSON'), head, eventName, expectedPlan });
    writeReceipt(receipt);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## CI verdict: ${receipt.ok ? 'PASS' : 'FAIL'}\n\n${Object.entries(receipt.jobs).map(([name, status]) => `- ${name}: ${status}`).join('\n')}\n`);
    if (!receipt.ok) process.exitCode = 1;
  } else throw new Error('usage: node scripts/ci/control-plane.mjs plan|verify');
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(); } catch (error) {
    console.error(error.message);
    // Preserve a terminal failure artifact even when the plan itself was missing.
    if (process.env.CI_RECEIPT_PATH) {
      try { writeFileSync(process.env.CI_RECEIPT_PATH, JSON.stringify({schema:'agentsam.ci.error.v1',source_sha:process.env.GITHUB_SHA||null,event:process.env.GITHUB_EVENT_NAME||null,ok:false,error:error.message},null,2)+'\n'); } catch {}
    }
    process.exitCode = 1;
  }
}
