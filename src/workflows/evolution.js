/** A bounded, observational project workflow. No build, remote call or mutation. */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readChangeSet, readPackageGraph, calculateImpact } from '../repository/impact.js';

export const EVOLUTION_KEY = 'ecosystem-evolution';
const FLOW = '.agentsam/workflows/' + EVOLUTION_KEY + '.json';
const steps = [
  ['source', 'observe-committed-source', []],
  ['contracts', 'fingerprint-repository-contracts', ['source']],
  ['impact', 'calculate-consumer-impact', ['source']],
  ['worktrees', 'observe-registered-worktrees', ['source']],
  ['reconcile', 'reconcile-delivery-evidence', ['contracts', 'impact', 'worktrees']],
];
const sha = value => createHash('sha256').update(value).digest('hex');
const git = (root, args, binary = false) => execFileSync('git', ['-C', root, ...args], {
  ...(binary ? {} : {encoding:'utf8'}), timeout:30_000, maxBuffer:32*1024*1024,
  stdio:['ignore','pipe','pipe'], env:{...process.env,GIT_OPTIONAL_LOCKS:'0'},
});
const hex = /^[0-9a-f]{40,64}$/;
const resolve = (root, ref) => git(root,['rev-parse','--verify',ref+'^{commit}']).trim();
function tryResolve(root, ref) { try { return resolve(root,ref); } catch { return null; } }
const sorted = rows => rows.sort((a,b)=>a<b?-1:a>b?1:0);

export function validateEvolutionWorkflow(flow) {
  if (flow?.schema !== 'agentsam.local.diagnostic.workflow.v1' || flow.workflow_key !== EVOLUTION_KEY ||
    flow.runtime !== 'local' || flow.revision !== 1 || !Array.isArray(flow.steps) || flow.steps.length !== steps.length ||
    flow.steps.some((step,i)=>step?.id!==steps[i][0] || step.operation!==steps[i][1] ||
      JSON.stringify(step.depends_on)!==JSON.stringify(steps[i][2]) ||
      Object.keys(step).some(key=>!['id','operation','depends_on'].includes(key)))) {
    throw Error('invalid_ecosystem_evolution_workflow');
  }
  return flow;
}

function readTree(root, source) {
  const map = new Map();
  for (const entry of git(root,['ls-tree','-r','-z',source]).split('\0').filter(Boolean)) {
    const tab = entry.indexOf('\t');
    const [mode,type,oid] = entry.slice(0,tab).split(' ');
    map.set(entry.slice(tab+1),{mode,type,oid});
  }
  return map;
}

function readBlob(root, tree, name) {
  const row = tree.get(name);
  if (row?.type!=='blob' || !['100644','100755'].includes(row.mode)) throw Error('not_regular_tracked_blob');
  return git(root,['cat-file','blob',row.oid],true);
}
function isWireContract(name) {
  return /^(protocol\/.*\.(proto|json|wit|capnp|graphql|ya?ml)|packages\/agentsam-contracts\/schemas\/.*\.json)$/.test(name);
}
function contractEvidence(root, tree, baseline) {
  const declarations = [], issues = [], seen = new Set();
  for (const file of sorted([...tree.keys()].filter(name=>/(^|\/)repository\.contracts\.json$/.test(name)))) {
    let value;
    try { value=JSON.parse(readBlob(root,tree,file)); } catch { issues.push({file,reason:'invalid_contract_manifest'}); continue; }
    if (value?.schema!=='agentsam.repository-contracts.v1' || !Array.isArray(value.contracts)) {
      issues.push({file,reason:'invalid_contract_manifest'}); continue;
    }
    for (const declaration of value.contracts) {
      const {contract_key:key,contract_version:version,manifest_path:target,contract_hash:declared}=declaration??{};
      if (typeof key!=='string'||!key||typeof version!=='string'||!version||typeof target!=='string'||!target) {
        issues.push({file,reason:'incomplete_contract_declaration'}); continue;
      }
      const identity=JSON.stringify([key,version]);
      if (seen.has(identity)) issues.push({file,key,version,reason:'duplicate_contract_identity'});
      seen.add(identity);
      try {
        const observed=sha(readBlob(root,tree,target));
        declarations.push({file,key,version,target,content_sha256:observed,declared_hash:typeof declared==='string'?declared:null});
        // The observed byte digest is not a claim of semantic compatibility or an account-owned pin.
        if (!declared) issues.push({file,key,version,reason:'contract_hash_unpinned'});
        else if (declared!==observed) issues.push({file,key,version,reason:'declared_hash_requires_reconciliation'});
      } catch { issues.push({file,key,version,reason:'contract_target_unavailable'}); }
    }
  }
  const names=sorted([...new Set([...tree.keys(),...(baseline?[...baseline.keys()]:[])])].filter(isWireContract));
  const wire=names.filter(name=>tree.has(name)).map(name=>({path:name,...tree.get(name)}));
  const changed=baseline?names.filter(name=>JSON.stringify(tree.get(name))!==JSON.stringify(baseline.get(name))):null;
  return {declarations,issues,wire_file_count:wire.length,wire_inventory_digest:sha(JSON.stringify(wire)),
    wire_changed_paths:changed,compatibility:'unverified',host_dependency_graph:'not_observed'};
}

function observeWorktrees(root) {
  const records=git(root,['worktree','list','--porcelain','-z']).split('\0\0').filter(Boolean);
  return records.map(record=>{
    const fields=new Map(record.split('\0').filter(Boolean).map(line=>{
      const space=line.indexOf(' ');return space<0?[line,true]:[line.slice(0,space),line.slice(space+1)];
    }));
    // Keep absolute paths out of portable evidence. This is inventory only, not safe-to-delete evidence.
    return {branch:typeof fields.get('branch')==='string'?fields.get('branch').replace(/^refs\/heads\//,''):null,
      source_sha:hex.test(fields.get('HEAD')||'')?fields.get('HEAD'):null,locked:fields.has('locked'),prunable_registration:fields.has('prunable'),
      detached:fields.has('detached'),current:fields.get('worktree')===root};
  });
}

export function inspectEvolution({root,base=null,flow=null,ciInput=null}) {
  root=git(root,['rev-parse','--show-toplevel']).trim();
  const head=resolve(root,'HEAD');
  const tree=readTree(root,head);
  const workflow=flow??validateEvolutionWorkflow(JSON.parse(readBlob(root,tree,FLOW)));
  validateEvolutionWorkflow(workflow);
  if(base!==null&&!hex.test(base)) throw Error('evolution_base_must_be_full_sha');
  if(ciInput && (ciInput.head!==head || (ciInput.base!==null&&!hex.test(ciInput.base)))) throw Error('evolution_ci_source_mismatch');
  const baseSha=ciInput ? ciInput.base : tryResolve(root,base??'refs/remotes/origin/main');
  const changes=ciInput ? ciInput.changes : readChangeSet(root,{base:baseSha,head,reason:base?'explicit-base-to-head':'local-origin-main-to-head'});
  const worktreeStatus=()=>git(root,['status','--porcelain','-z','--untracked-files=normal']);
  const status=worktreeStatus();
  const contracts=contractEvidence(root,tree,changes.known?readTree(root,baseSha):null);
  const graph=ciInput ? ciInput.graph : readPackageGraph(root,head);
  const impact=calculateImpact(changes,graph);
  const worktrees=observeWorktrees(root);
  // Snapshot facts are pinned to HEAD; concurrent or dirty checkout cannot be promoted.
  const changedDuringObservation=resolve(root,'HEAD')!==head||worktreeStatus()!==status;
  const blockers=[
    ...(status?['checkout_dirty']:[]),
    ...(changedDuringObservation?['checkout_changed_during_observation']:[]),
    ...(!changes.known?['comparison_base_unavailable_or_non_ancestor']:[]),
    ...(baseSha===head?['comparison_base_equals_head']:[]),
    ...(contracts.issues.length?['contract_declarations_require_reconciliation']:[]),
    ...(!graph.known?['package_graph_incomplete']:[]),
    'authenticated_cross_repository_dependencies_unobserved',
    'exact_source_ci_and_distribution_evidence_unverified',
    'published_artifact_and_deployment_health_unverified',
  ];
  const report={schema:'agentsam.ecosystem.evolution.observation.v1',observation_status:'observed',workflow_key:EVOLUTION_KEY,workflow_revision:workflow.revision,
    workflow_digest:sha(JSON.stringify(workflow)),source:{git_sha:head,git_tree:git(root,['rev-parse',head+'^{tree}']).trim(),
      base_sha:baseSha,base_kind:ciInput?'ci_event_range':base?'explicit_commit':'local_tracking_ref_not_live_remote',checkout_dirty:Boolean(status),
      changed_during_observation:changedDuringObservation},
    contracts,impact:{...impact,graph_known:graph.known,graph_digest:sha(JSON.stringify(graph.nodes)),
      changed_file_count:changes.known?changes.paths.length:null,selection_authority:false},
    worktrees:{registered_count:worktrees.length,entries:worktrees,cleanup_authority:false},
    delivery:{release_status:'unverified',blockers,merge_authority:false,publication_authority:false,
      next:[
        {phase:'reconcile',authority:'Company Repository Graph',evidence:'Authenticated account-owned contract hashes, consumer pins and Merkle snapshots'},
        {phase:'verify',authority:'Existing CI control plane and applicable local distribution workflows',evidence:'Exact-source verification receipts and protocol compatibility checks'},
        {phase:'promote',authority:'Existing product release and updater routes',evidence:'Authorized release, artifact hashes, signing and installed acceptance'},
        {phase:'observe',authority:'Existing deployment and health records',evidence:'Deployed revision and production smoke'},
        {phase:'close',authority:'Existing delivery-closure audit',evidence:'Merged exact branch tips, clean inactive worktrees; separate explicit maintenance'},
      ]}};
  return {...report,observation_digest:sha(JSON.stringify(report))};
}

export function runEvolutionWorkflow(argv,{root,write=console.log}={}) {
  const [verb,key,...args]=argv;
  try {
    if(key!==EVOLUTION_KEY) throw Error('unknown_ecosystem_workflow');
    if(verb==='help'||args.includes('--help')){write('agentsam workflows local review|run ecosystem-evolution [--base FULL_SHA] [--json]');return 0;}
    if(verb==='review'&&args.length===0){
      const head=resolve(root,'HEAD');
      write(JSON.stringify(validateEvolutionWorkflow(JSON.parse(readBlob(root,readTree(root,head),FLOW))),null,2));return 0;
    }
    if(verb!=='run') throw Error('unexpected_arguments');
    let base=null,json=false;
    for(let i=0;i<args.length;i++){
      if(args[i]==='--json'&&!json)json=true;
      else if(args[i]==='--base'&&base===null&&hex.test(args[i+1]??''))base=args[++i];
      else throw Error('unexpected_arguments');
    }
    const report=inspectEvolution({root,base});
    if(json) write(JSON.stringify(report,null,2));
    else {
      write('Ecosystem evolution · '+report.source.git_sha.slice(0,12));
      write('Contracts: '+report.contracts.declarations.length+' declared · '+report.contracts.wire_file_count+' wire files · '+report.contracts.issues.length+' issues');
      write('Impact: '+report.impact.mode+' · '+report.impact.packages.length+' packages · '+report.impact.reason);
      write('Worktrees: '+report.worktrees.registered_count+' registered (inventory only)');
      write('Release: UNVERIFIED · '+report.delivery.blockers.join(', '));
      for(const step of report.delivery.next)write(step.phase+' → '+step.authority+' · '+step.evidence);
      write('Full evidence: rerun with --json. No build, publication, database write or cleanup performed.');
    }
    return 0; // Observation succeeded, not release readiness.
  }catch(error){write('Ecosystem evolution: '+(error.code==='ENOENT'?'git_unavailable':(String(error.message).startsWith('Command failed')?'git_observation_failed':error.message.split('\n')[0])));return 2;}
}
