/**
 * Universal source registry. Source trees describe capabilities; they
 * NEVER authorize execution, account installation, or publication by themselves.
 *
 * SDK/package source describes portable offers. Existing D1 registries own account records.
 * Live workflow graphs and hook execution records remain D1-owned histories.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CLI_COMMAND_CATALOG } from '../cli/command-catalog.js';
import { resolveNpmPackageRoot } from '../skills/package-source.js';
import { projectSourceTools, projectSourceWorkflows, TOOL_AUTHORITIES, WORKFLOW_AUTHORITIES } from './universal-authorities.js';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (root, relative) => JSON.parse(fs.readFileSync(path.join(root, relative), 'utf8'));
const hex = (value) => createHash('sha256').update(value).digest('hex');
const kebab = /^[a-z][a-z0-9-]*$/;

function command({ manager, name, version, executable, words, description, topic='', aliases=[], source, sourceDigest='', rootCommand=false }) {
  if (!['npm','pip'].includes(manager) || (!rootCommand && !words.length) || !words.every(w => /^[a-z][a-z0-9-]*$/.test(w))) {
    throw new Error('portable_cli_command_identity_invalid');
  }
  const commandKey = words.join(' ');
  const identity = [manager,name,version,executable,commandKey].join('\x1f');
  return {
    id: 'cli_' + hex(identity).slice(0,24),
    package_manager: manager,
    package_name: name,
    package_version: version,
    executable,
    command_key: commandKey,
    command_words: words,
    aliases: aliases.filter(x => typeof x === 'string' && !x.startsWith('-')),
    display_name: executable + (commandKey ? ' ' + commandKey : ''),
    description: description || '',
    topic,
    source_path: source,
    source_sha256: hex(JSON.stringify([identity,description||'',topic,aliases,source,sourceDigest])),
    release_state: 'source_only',
    is_active: false,
    // Explicitly not a credential, authorization, release receipt, or dispatch.
    verification: null,
  };
}

/** Static argparse inspection without running the CLI or user-specific operations. */
export function readPythonCli(root=DEFAULT_ROOT, python='python3') {
  const program = path.join(root,'python/agentsam_sdk/registry_cli.py');
  const result = execFileSync(python, [program], {
    cwd: root, encoding:'utf8', timeout:15000, maxBuffer:1024*1024,
    env: { PATH: process.env.PATH || '', PYTHONIOENCODING:'utf-8' },
  });
  const inventory = JSON.parse(result);
  if (inventory.schema !== 'agentsam.python-cli-source.v1' || inventory.package !== 'agentsam-sdk'
      || inventory.executable !== 'agentsam-py' || !inventory.commands?.length) {
    throw new Error('python_cli_source_not_verifiable');
  }
  return inventory;
}

/** One projection across every registry family, with evidence gates per family. */
export function buildUniversalSource({
  root=DEFAULT_ROOT, pythonInventory, npmCatalog=CLI_COMMAND_CATALOG,
}={}) {
  const pkg=read(root,'package.json');
  const py=pythonInventory || readPythonCli(root);
  if (pkg.name !== '@inneranimalmedia/agentsam-sdk' || !pkg.version || typeof pkg.bin !== 'object') {
    throw new Error('npm_sdk_distribution_identity_invalid');
  }
  if (py.source !== 'python/agentsam_sdk/cli.py' || !py.version) {
    throw new Error('pip_sdk_distribution_identity_invalid');
  }
  if (pkg.bin.agentsam !== 'bin/agentsam') throw new Error('npm_agentsam_entrypoint_changed');
  const sourceDigest=(relative)=>hex(fs.readFileSync(path.join(root,relative)));
  const commands=[];
  for (const row of npmCatalog) {
    if (!kebab.test(row.id)) throw new Error('nonportable_cli_catalog_id:'+row.id);
    commands.push(command({
      manager:'npm',name:pkg.name,version:pkg.version,executable:'agentsam',
      words:[row.id],description:row.summary,topic:row.topic,aliases:row.aliases||[],
      source:'src/cli/command-catalog.js',sourceDigest:sourceDigest('src/cli/command-catalog.js'),
    }));
  }
  // All additional actual npm console executables, not imaginary slash aliases.
  for (const [executable, target] of Object.entries(pkg.bin)) {
    if (executable === 'agentsam') continue;
    if (typeof target !== 'string' || target.startsWith('/') || target.includes('..')
        || !fs.existsSync(path.join(root,target))) {
      throw new Error('npm_bin_target_missing_or_unsafe:'+executable);
    }
    commands.push(command({
      manager:'npm',name:pkg.name,version:pkg.version,executable,
      words:[],rootCommand:true,description:'Published-package entrypoint candidate',
      topic:'binary',source:target,sourceDigest:sourceDigest(target),
    }));
  }
  const pySet=new Set();
  for (const item of py.commands) {
    if (!Array.isArray(item.words) || !item.words.length) throw new Error('python_cli_path_invalid');
    const key=item.words.join(' ');
    if (pySet.has(key)) throw new Error('python_cli_path_duplicated:'+key);
    pySet.add(key);
    commands.push(command({
      manager:'pip',name:py.package,version:py.version,executable:'agentsam',
      words:['py', ...item.words],description:item.description,topic:'py',
      source:py.source,sourceDigest:sourceDigest(py.source),
    }));
  }
  const identitySet=new Set();
  for (const row of commands) {
    if (identitySet.has(row.id)) throw new Error('portable_cli_identity_collision:'+row.id);
    identitySet.add(row.id);
  }
  // Do not use localeCompare here: ICU/locale differences between macOS and
  // Linux changed the checked-in projection in CI despite identical source.
  const commandSortKey=row=>[row.package_manager,row.executable,row.command_key].join('|');
  commands.sort((a,b)=>{
    const left=commandSortKey(a),right=commandSortKey(b);
    return left<right?-1:left>right?1:0;
  });

  const tools=projectSourceTools();
  const workflows=projectSourceWorkflows(root);
  const skillCatalog=read(root,'skills/catalog.json');
  if (!Array.isArray(skillCatalog.skills)) throw new Error('skills_catalog_invalid');
  const skills=skillCatalog.skills.map(row=>{
    const packageName=row.package_name||pkg.name;
    const packageRootRef=row.package_root||'';
    const packageRootPath=packageRootRef ? resolveNpmPackageRoot(packageRootRef) : null;
    const skillFile=packageRootPath
      ? path.join(packageRootPath,'skills',row.entry || (row.id+'/SKILL.md'))
      : path.join(root,'skills',row.entry || (row.id+'/SKILL.md'));
    const skillDir=path.dirname(skillFile);
    const manifestFile=path.join(skillDir,'agentsam.skill.json');
    const src=packageRootPath
      ? `${packageRootRef}/skills/${row.entry || (row.id+'/SKILL.md')}`
      : path.relative(root,skillFile).split(path.sep).join('/');
    if (!fs.existsSync(skillFile) || !fs.existsSync(manifestFile))
      throw new Error('skill_source_missing:'+row.id);
    const definition=JSON.parse(fs.readFileSync(manifestFile,'utf8'));
    if (definition.id !== row.id || definition.schema !== 'agentsam.skill.v1'
        || definition.instructions?.ref !== 'SKILL.md') throw new Error('skill_manifest_drift:'+row.id);
    const packageVersion=row.package_version||(packageRootPath
      ? JSON.parse(fs.readFileSync(path.join(packageRootPath,'package.json'),'utf8')).version
      : pkg.version);
    const packageManifest=packageRootPath
      ? JSON.parse(fs.readFileSync(path.join(packageRootPath,'package.json'),'utf8'))
      : pkg;
    const packageFiles=new Set(packageManifest.files||[]);
    const relativeDir=packageRootPath
      ? path.relative(packageRootPath,skillDir).split(path.sep).join('/')
      : path.relative(root,skillDir).split(path.sep).join('/');
    const packaged=[...packageFiles].some(f=>{
      const entry=String(f).replace(/\/$/,'');
      return relativeDir===entry || relativeDir.startsWith(entry+'/') || entry.startsWith(relativeDir+'/');
    });
    if (definition.package && definition.package!==packageName) throw new Error('skill_package_owner_mismatch:'+row.id);
    return {
      id:row.id,name:definition.name,slash_trigger:definition.slash?.suggested||null,
      npm_package_name:packageName,npm_source_version:packageVersion,
      source:src,content_checksum:hex(fs.readFileSync(skillFile)),
      content_markdown:fs.readFileSync(skillFile,'utf8'),
      description:definition.description||'',
      packaged_in_source_manifest:packaged,
      state:packaged?'package_candidate':'source_only',
      is_published:false,is_active:false,
      reason:'A source package files allowlist is not a published npm tarball receipt',
    };
  });
  const config=read(root,'.agentsam/hooks.json');
  const hooks=Object.entries(config.hooks||{}).flatMap(([event,entries])=>entries.map(row=>({
    id:row.id,event,adapter:row.adapter,
    source:'.agentsam/hooks.json',state:'workspace_local_only',is_active:false,
    reason:'Project hook configuration must never become a global production hook implicitly',
  })));
  // Index named npm scripts separately from console binaries. Neither is an
  // approved background execution; do not copy command strings into the catalog.
  const scripts=[
    ...Object.entries(pkg.bin).map(([executable,target])=>({
      id:executable,kind:'console_entrypoint',package_name:pkg.name,source:target,
      source_sha256:sourceDigest(target),state:'executable_entrypoint',
      safe_to_run:false,approval_required:true,
    })),
    ...Object.entries(pkg.scripts||{}).map(([name,command])=>({
      id:'npm:script:'+name,kind:'npm_script',name,package_name:pkg.name,
      source:'package.json#scripts.'+name,source_sha256:hex(command),
      state:'source_declared_only',safe_to_run:false,approval_required:true,
    })),
  ].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
  const rules=['AGENTSAM.md','AGENTS.md','.agentsamrules'].filter(relative=>fs.existsSync(path.join(root,relative))).map(relative=>({
    id:relative==='AGENTSAM.md'?'sdk-root-guidance':'sdk-rule:'+relative,source:relative,
    source_sha256:sourceDigest(relative),state:'repo_local_only',is_active:false,
    reason:'Repository instructions are not a platform-global rule grant',
  }));
  return {
    schema:'agentsam.universal-source-registry.v1',
    authority:{
      commands:['package.json','src/cli/command-catalog.js','python/pyproject.toml',py.source],
      tools:TOOL_AUTHORITIES,skills:['skills/catalog.json','@inneranimalmedia/primetech-procedures/skills/*/agentsam.skill.json'],
      scripts:['package.json#bin','package.json#scripts'],hooks:['.agentsam/hooks.json'],
      rules:rules.map(r=>r.source),workflows:WORKFLOW_AUTHORITIES,
    },
    counts:{commands:commands.length,tools:tools.length,skills:skills.length,
      scripts:scripts.length,hooks:hooks.length,rules:rules.length,workflows:workflows.length},
    commands,tools,skills,scripts,hooks,rules,
    workflows,workflow_policy:{
      authority:'D1',source_authority:'.agentsam/workflows/*.json',live_authority:'D1',registration:'versioned_graph_only',
      note:'Local definitions are real project workflows, not deployed account graphs. Never publish, activate, overwrite revisions or promote scripts automatically.',
    },
    preservation:{
      agentsam_commands:'existing workspace action authority; CLI source catalog is independent',
      agentsam_skill:'existing account skill authority; shared offers live in packaged skills/catalog.json',
      agentsam_hook_execution:'immutable execution evidence',
      agentsam_workflow_runs:'preserve executions',
      agentsam_scripts:'legacy records retained until source and runner proof',
    },
  };
}
