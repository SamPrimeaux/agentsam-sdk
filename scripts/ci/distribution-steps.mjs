// Fixed, first-party distribution operations. No registry publishing path.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { prepareDistributionOcct } from '../../src/workflows/distribution-native-occt.js';
import { assertDistributionArchive } from '../lib/distribution-artifact-boundary.mjs';
import { packEntries } from '../lib/npm-pack-json.mjs';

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
// Locked root dependencies plus the apps the desktop and release lanes build.
function installWorkspaces(){
  prepareNpm();
  run(npm,['--version']);
  prepareJsBridge({fullInstall:true});
  for(const app of ['cad-creator','local-studio','design-canvas'])run(npm,['ci','--prefix','apps/'+app,'--ignore-scripts','--no-audit','--no-fund']);
  run(process.execPath,['apps/local-studio/scripts/link-local-sdk.mjs']);
}
const desktopShell=path.join(root,'packages','agentsam-desktop-shell');
const desktopManifest=()=>JSON.parse(fs.readFileSync(path.join(desktopShell,'manifests','local-studio.json'),'utf8'));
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
  installWorkspaces();
  break;
case 'npm-verify':
  prepareNpm();
  prepareDistributionOcct({root,state,artifacts});
  run(npm,['run','release:train:check']);
  run(npm,['run','verify:packages:public']);
  run(npm,['run','pack:check']);
  run(npm,['run','security:release']);
  break;
case 'npm-pack': {
  prepareNpm();
  const {auditPackages,orderPublicPackageVerification}=await import('../../src/commands/package.js');
  const audit=await auditPackages({root,publicOnly:true,offline:true});
  const ordered=orderPublicPackageVerification(audit);
  const out=artifactDir('npm'),inventory=[];
  for(const pkg of ordered){
    const cwd=path.resolve(root,pkg.path);
    if(cwd!==root&&!cwd.startsWith(root+path.sep))throw Error('npm_package_path_invalid');
    const raw=capture(npm,['pack','--json','--pack-destination',out],{cwd});
    const values=packEntries(JSON.parse(raw)), item=values[0];
    if(values.length!==1||item.name!==pkg.name||item.version!==pkg.version||path.basename(item.filename)!==item.filename||!fs.statSync(path.join(out,item.filename)).isFile())throw Error('npm_distribution_artifact_mismatch:'+pkg.name);
    assertDistributionArchive(path.join(out,item.filename));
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
  for (const file of files) assertDistributionArchive(file, { python });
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
    assertDistributionArchive(path.join(out,filename));
  }
  exactly(out,/\.crate$/,crates.length);
  break;
}
case 'desktop-prepare': {
  if(process.platform!=='darwin')throw Error('desktop_lane_requires_macos');
  run('xcrun',['--find','swift']);run('xcrun',['--find','codesign']);run('cargo',['--version']);
  installWorkspaces();
  const out=artifactDir('desktop');
  fs.writeFileSync(path.join(out,'build-environment.txt'),[
    'macOS '+capture('sw_vers',['-productVersion']).trim(),
    capture('xcrun',['swift','--version']).trim(),
    capture('cargo',['--version']).trim(),
    capture('rustc',['--version']).trim(),
    'node '+process.version,
  ].join('\n')+'\n');
  break;
}
case 'desktop-build':
  if(process.platform!=='darwin')throw Error('desktop_lane_requires_macos');
  // No signing identity is passed in and HOME is isolated, so this is an
  // ad-hoc build: it proves the app builds and is internally consistent.
  // Developer-ID signing and notarization stay with the person who owns the
  // credentials. The bundle script stages into src-tauri/target, so the
  // runner's per-run CARGO_TARGET_DIR is dropped for this step.
  run(npm,['run','bundle:app:local'],{cwd:desktopShell,env:{CARGO_TARGET_DIR:undefined}});
  break;
case 'desktop-verify': {
  if(process.platform!=='darwin')throw Error('desktop_lane_requires_macos');
  const {verifyAppBundle}=await import('../../packages/agentsam-desktop-shell/scripts/verify-app-bundle.mjs');
  const manifest=desktopManifest();
  const appPath=path.join(desktopShell,'src-tauri','target','release','bundle','macos',manifest.app_name+'.app');
  const result=verifyAppBundle({appPath,manifest});
  fs.writeFileSync(path.join(artifactDir('desktop'),'bundle-evidence.json'),JSON.stringify(result,null,2)+'\n');
  if(!result.ok)throw Error('desktop_bundle_invalid:'+result.problems.join('; '));
  const expectedAppServer = result.evidence.app_server;
  if(!expectedAppServer || expectedAppServer.source_commit!==capture('git',['rev-parse','HEAD']).trim() || expectedAppServer.source_dirty) throw Error('native_app_server_source_provenance_mismatch');
  const appServerVersion=capture(path.join(appPath,'Contents','MacOS','agentsam-app-server'),['--version']).trim();
  if(appServerVersion!=='agentsam-app-server '+expectedAppServer.version)throw Error('native_app_server_version_mismatch');
  fs.writeFileSync(path.join(artifactDir('desktop'),'app-server-version.txt'),appServerVersion+'\n');
  // Exercise the actual packaged helper, without creating keys or registering services.
  const nativeEvidence=capture(process.execPath,[path.join(desktopShell,'scripts','apple-native-smoke.mjs'),path.join(appPath,'Contents','MacOS','agentsam-rc-helper')]);
  fs.writeFileSync(path.join(artifactDir('desktop'),'apple-native-smoke.txt'),nativeEvidence);
  const version=JSON.parse(fs.readFileSync(path.join(desktopShell,'src-tauri','tauri.conf.json'),'utf8')).version;
  const arch=process.arch==='arm64'?'aarch64':process.arch==='x64'?'x64':null;
  if(!arch || !/^\d+\.\d+\.\d+$/.test(version))throw Error('desktop_artifact_identity_invalid');
  const out=artifactDir('desktop'), name='AgentSam_'+version+'_'+arch+'.dmg';
  run('bash',[path.join(desktopShell,'scripts','package-macos-dmg.sh'),appPath,path.join(out,name)]);
  fs.writeFileSync(path.join(out,'SHA256SUMS.txt'),capture('shasum',['-a','256',name],{cwd:out}));
  exactly(out,/\.dmg$/,1);
  break;
}
default: throw Error('unknown_distribution_operation');
}
