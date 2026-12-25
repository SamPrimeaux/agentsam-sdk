// Fixed, first-party distribution operations. No registry publishing path.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const root=process.cwd();
const artifacts=process.env.AGENTSAM_CI_ARTIFACTS;
const state=process.env.AGENTSAM_CI_STATE;
if(!artifacts || !state || !path.isAbsolute(artifacts) || !path.isAbsolute(state)) throw Error('distribution_runner_required');
const bin=(name)=>process.platform==='win32'?name+'.cmd':name;
const npm=bin('npm');
const python=path.join(state,'python','bin','python');
const pythonSmoke=path.join(state,'smoke','bin','python');
const target=process.env.CARGO_TARGET_DIR;
function run(command,args,{cwd=root,env={}}={}){
  console.log('> '+command+' '+args.join(' '));
  const r=spawnSync(command,args,{cwd,env:{...process.env,...env},stdio:'inherit'});
  if(r.error) throw r.error;
  if(r.status!==0) throw Error('distribution_command_failed:'+command+':'+(r.status??r.signal));
}
function capture(command,args,{cwd=root,env={}}={}){
  const r=spawnSync(command,args,{cwd,env:{...process.env,...env},encoding:'utf8',maxBuffer:32*1024*1024});
  if(r.error||r.status!==0) throw Error('distribution_command_failed:'+command+':'+(r.stderr||r.error?.message||r.status));
  return r.stdout;
}
function prepareNpm(){
  const packageManager=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')).packageManager;
  if(!/^npm@\d+\.\d+\.\d+$/.test(packageManager||''))throw Error('npm_package_manager_pin_required');
  const version=packageManager.slice(4);
  const toolDir=path.join(state,'npm-tool');
  const cli=path.join(toolDir,'node_modules','npm','bin','npm-cli.js');
  if(!fs.existsSync(cli)){
    run(npm,['install','--prefix',toolDir,'--ignore-scripts','--no-save','--no-audit','--no-fund','--package-lock=false',packageManager]);
  }
  process.env.PATH=path.join(toolDir,'node_modules','.bin')+path.delimiter+process.env.PATH;
  if(capture(npm,['--version']).trim()!==version)throw Error('npm_version_mismatch:'+version);
}
function prepareJsBridge({fullInstall=false}={}){
  const marker=path.join(state,'js-bridge-ready');
  if(!fullInstall && fs.existsSync(marker))return;
  run(npm,['ci',...(fullInstall?[]:['--ignore-scripts']),'--no-audit','--no-fund']);
  run(npm,['run','build:contracts']);
  fs.writeFileSync(marker,'ready\n',{mode:0o600});
}
function artifactDir(name){const dir=path.join(artifacts,name);fs.mkdirSync(dir,{recursive:true,mode:0o700});return dir;}
function exactly(dir,pattern,count){const found=fs.readdirSync(dir).filter(name=>pattern.test(name));if(found.length!==count)throw Error('distribution_artifact_count:'+dir+':'+found.length);return found.map(name=>path.join(dir,name));}
const crates=[
  {manifest:'native/agentsam-machine/core/Cargo.toml',name:'agentsam-machine-core'},
  {manifest:'native/agentsam-machine/cli/Cargo.toml',name:'agentsam-machine-cli'},
  {manifest:'packages/agentsam-hooks/bindings/rust/Cargo.toml',name:'agentsam-hooks'},
  {manifest:'packages/agentsam-rapid-rust/Cargo.toml',name:'agentsam-rapid-rust'},
];
function crateMetadata(crate){
  const meta=JSON.parse(capture('cargo',['metadata','--manifest-path',crate.manifest,'--no-deps','--format-version','1']));
  const pkg=meta.packages.find(p=>p.name===crate.name && path.resolve(p.manifest_path)===path.resolve(root,crate.manifest));
  if(!pkg||pkg.publish?.length===0) throw Error('crate_not_publishable:'+crate.name);
  return {pkg,workspace:meta.workspace_root};
}

switch(process.argv[2]){
case 'npm-install':
  prepareNpm();
  run(npm,['--version']);
  prepareJsBridge({fullInstall:true});
  for(const app of ['cad-creator','local-studio','design-canvas'])run(npm,['ci','--prefix','apps/'+app,'--ignore-scripts','--no-audit','--no-fund']);
  run(process.execPath,['apps/local-studio/scripts/link-local-sdk.mjs']);
  break;
case 'npm-verify':
  prepareNpm();
  run(npm,['run','release:train:check']);
  run(npm,['run','verify:packages:public']);
  run(npm,['run','pack:check']);
  run(npm,['run','security:release']);
  break;
case 'npm-pack': {
  prepareNpm();
  const {auditPackages,buildPublishPlan}=await import('../../src/commands/package.js');
  const audit=await auditPackages({root,publicOnly:true,offline:true});
  const plan=await buildPublishPlan({root,offline:true});
  const byName=new Map(audit.packages.map(p=>[p.name,p]));
  if(byName.size!==audit.packages.length||!audit.packages.length||plan.publish_order.length!==audit.packages.length)throw Error('npm_distribution_inventory_incomplete');
  const out=artifactDir('npm'),inventory=[];
  for(const entry of plan.publish_order){
    const pkg=byName.get(entry.name);
    if(!pkg||pkg.structural_blockers?.length)throw Error('npm_distribution_package_blocked:'+entry.name);
    const cwd=path.resolve(root,pkg.path);
    if(cwd!==root&&!cwd.startsWith(root+path.sep))throw Error('npm_package_path_invalid');
    const raw=capture(npm,['pack','--json','--pack-destination',out],{cwd});
    const values=JSON.parse(raw), item=values[0];
    if(values.length!==1||item.name!==pkg.name||item.version!==pkg.version||path.basename(item.filename)!==item.filename||!fs.statSync(path.join(out,item.filename)).isFile())throw Error('npm_distribution_artifact_mismatch:'+pkg.name);
    inventory.push({name:item.name,version:item.version,filename:item.filename});
  }
  if(new Set(inventory.map(x=>x.filename)).size!==inventory.length)throw Error('npm_distribution_duplicate_artifact');
  fs.writeFileSync(path.join(out,'inventory.json'),JSON.stringify(inventory,null,2)+'\n');
  break;
}
case 'pypi-prepare':
  run('python3.12',['--version']);
  run('python3.12',['-m','venv',path.join(state,'python')]);
  run(python,['-m','pip','install','build==1.2.2.post1','twine==6.1.0','setuptools==80.9.0','wheel==0.45.1']);
  run(python,['-m','pip','install','-e','./python','--no-build-isolation']);
  fs.writeFileSync(path.join(artifactDir('pypi'),'build-environment.txt'),capture(python,['-m','pip','freeze']));
  break;
case 'pypi-test':
  prepareNpm();
  // Full Python tests include the optional JS SAM bridge against this exact source.
  prepareJsBridge();
  run(process.execPath,['scripts/verify-python.mjs'],{env:{PYTHON:python}});
  break;
case 'pypi-build': {
  const out=artifactDir('pypi');
  run(python,['-m','build','--no-isolation','--outdir',out],{cwd:path.join(root,'python')});
  const files=[...exactly(out,/\.whl$/,1),...exactly(out,/\.tar\.gz$/,1)];
  run(python,['-m','twine','check','--strict',...files]);
  run(python,['scripts/check-dist.py',out],{cwd:path.join(root,'python')});
  break;
}
case 'pypi-smoke': {
  const out=artifactDir('pypi'),wheel=exactly(out,/\.whl$/,1)[0],cwd=state;
  run('python3.12',['-m','venv',path.join(state,'smoke')]);
  run(pythonSmoke,['-m','pip','install',wheel],{cwd});
  const cli=path.join(state,'smoke','bin','agentsam-py');
  run(cli,['--help'],{cwd});
  run(cli,['doctor','--json'],{cwd});
  run(pythonSmoke,['-c','import agentsam_sdk; from agentsam_sdk import AgentSamClient; assert hasattr(AgentSamClient(), "assets"); print(agentsam_sdk.__version__)'],{cwd});
  fs.writeFileSync(path.join(out,'wheel-smoke-environment.txt'),capture(pythonSmoke,['-m','pip','freeze'],{cwd}));
  break;
}
case 'crates-test': {
  run('cargo',['--version']);run('rustc',['--version']);
  const locks=new Map();
  for(const crate of crates){
    const {workspace}=crateMetadata(crate);
    const lock=path.join(workspace,'Cargo.lock');
    if(!fs.existsSync(lock))throw Error('crate_lock_missing:'+crate.name);
    locks.set(path.relative(root,lock),createHash('sha256').update(fs.readFileSync(lock)).digest('hex'));
    run('cargo',['test','--locked','--manifest-path',crate.manifest,'-p',crate.name,'--all-targets']);
  }
  fs.writeFileSync(path.join(artifactDir('crates'),'lock-digests.json'),JSON.stringify(Object.fromEntries(locks),null,2)+'\n');
  break;
}
case 'crates-package': {
  const out=artifactDir('crates');
  for(const crate of crates){
    const {pkg}=crateMetadata(crate);
    run('cargo',['package','--locked','--manifest-path',crate.manifest,'-p',crate.name]);
    const filename=pkg.name+'-'+pkg.version+'.crate';
    fs.copyFileSync(path.join(target,'package',filename),path.join(out,filename),fs.constants.COPYFILE_EXCL);
  }
  exactly(out,/\.crate$/,crates.length);
  break;
}
default: throw Error('unknown_distribution_operation');
}
