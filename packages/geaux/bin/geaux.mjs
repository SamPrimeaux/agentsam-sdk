#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = path.resolve(fileURLToPath(new URL('../',import.meta.url)));
const args = process.argv.slice(2);
const core = path.join(root,'skills/agentsam-geaux');
const references = path.join(core,'references');
const SDK = '@inneranimalmedia/agentsam-sdk';
const help = 'Geaux — your senior engineering partner\nUsage:\n  geaux skills [discipline | --list | --references]   works anywhere\n  geaux companion                                      works anywhere\n  geaux plugin-path                                    works anywhere\n  geaux doctor\n  geaux --prompt "task" [SDK exec options]             needs '+SDK+'\n  geaux exec --prompt "task"                           needs '+SDK+'\n  geaux run <ACP command> [options]                    needs '+SDK+'\n';
async function loadSdk() {
  try { return await import(SDK+'/skills'); }
  catch (err) {
    if (['ERR_MODULE_NOT_FOUND','ERR_PACKAGE_PATH_NOT_EXPORTED'].includes(err?.code) && String(err.message).includes("package '"+SDK+"'")) return null;
    throw err;
  }
}
async function main() {
  if (!args.length || ['--help','-h','help'].includes(args[0])) return console.log(help);
  if (args[0] === 'plugin-path') return console.log(root);
  if (args[0] === 'companion') {
    const companion = JSON.parse(fs.readFileSync(path.join(root, 'companion.json'), 'utf8'));
    const manifest = path.join(root, companion.artwork.manifest);
    if (!fs.existsSync(manifest)) throw new Error('companion artwork missing; reinstall @inneranimalmedia/geaux');
    const states = Object.keys(JSON.parse(fs.readFileSync(manifest, 'utf8')).states);
    return console.log(JSON.stringify({ ...companion.companion, states, artwork: { manifest, avatar: path.join(root, companion.artwork.avatar) } }, null, 2));
  }
  if (args[0] === 'skills') {
    if (args[1]==='--list' && args.length===2) {
      const found=[];
      const skillRoot=path.join(root,'skills');
      for (const dir of fs.readdirSync(skillRoot).sort()) {
        const source=path.join(skillRoot,dir,'SKILL.md');
        if(!fs.existsSync(source)) continue;
        const lines=fs.readFileSync(source,'utf8').split('\n');
        if(lines[0]!=='---') throw new Error('invalid skill frontmatter: '+dir);
        const end=lines.indexOf('---',1);
        const metadata=lines.slice(1,end);
        const name=metadata.find(l=>l.startsWith('name: '))?.slice(6);
        let description=metadata.find(l=>l.startsWith('description: '))?.slice(13);
        if(description?.startsWith('"')) description=JSON.parse(description);
        if(name!==dir || !description) throw new Error('invalid skill discovery metadata: '+dir);
        found.push({name,description});
      }
      return console.log(JSON.stringify(found,null,2));
    }
    if (args.length > 1 && args[1] !== '--references') {
      const name=args[1];
      if (args.length !== 2 || !/^[a-z0-9-]+$/.test(name)) throw new Error('invalid skill selector');
      const file=path.join(references,name+'.md');
      if (!fs.existsSync(file)) throw new Error('unknown Geaux reference: '+name);
      process.stdout.write(fs.readFileSync(file,'utf8'));
      return;
    }
    process.stdout.write(fs.readFileSync(path.join(core,'SKILL.md'),'utf8'));
    if (args.includes('--references')) for(const name of fs.readdirSync(references).sort()) {
      console.log('\n--- '+name+' ---\n');
      process.stdout.write(fs.readFileSync(path.join(references,name),'utf8'));
    }
    return;
  }
  // Geaux's skills, companion and plugin manifests stand alone. Running a coding
  // turn is the one thing that needs the AgentSam SDK, which is an optional peer:
  // projects that only want the plugin or the companion never have to install it.
  const expected = new Map(fs.readdirSync(references).map(name=>[name,fs.readFileSync(path.join(references,name),'utf8')]));
  const sdk = await loadSdk();
  if (!sdk) {
    if (args[0]==='doctor') return console.log(JSON.stringify({skill:'agentsam-geaux',referenceCount:expected.size,sdk:{installed:false,install:'npm install '+SDK},canRunTasks:false,liveRuntimeVerified:false},null,2));
    throw new Error('running Geaux tasks needs the AgentSam SDK. Install it with: npm install '+SDK);
  }
  // Use the SDK's own Geaux skill and runner; never inject a second runner or
  // replace a user-curated skill registry entry. A different skill revision is
  // reported by doctor but is not an error: the SDK and Geaux release independently.
  let selected;
  try { selected = sdk.loadSkill('geaux',{references:true}); }
  catch { throw new Error('the installed AgentSam SDK does not include the Geaux skill. Update it with: npm install '+SDK+'@latest'); }
  const actual = new Map(selected.references.map(ref=>[path.basename(ref.path),ref.content]));
  const skillMatchesSdk = selected.instructions === fs.readFileSync(path.join(core,'SKILL.md'),'utf8')
    && expected.size===actual.size && [...expected].every(([name,body])=>actual.get(name)===body);
  const sdkRoot=path.resolve(path.dirname(fileURLToPath(import.meta.resolve(SDK+'/skills'))),'../..');
  const sdkPackage=JSON.parse(fs.readFileSync(path.join(sdkRoot,'package.json'),'utf8'));
  const sdkBin=path.resolve(sdkRoot,sdkPackage.bin.agentsam);
  if (!sdkBin.startsWith(sdkRoot+path.sep) || !fs.existsSync(sdkBin)) throw new Error('AgentSam CLI missing from the installed SDK');
  if (args[0]==='doctor') return console.log(JSON.stringify({skill:'agentsam-geaux',referenceCount:expected.size,sdk:{installed:true,version:sdkPackage.version},skillMatchesSdk,canRunTasks:true,liveRuntimeVerified:false},null,2));
  let forwarded;
  if(args[0]==='run') forwarded=args;
  else {
    const input=args[0]==='exec'?args.slice(1):args;
    if(input.some(arg=>arg==='--skill'||arg.startsWith('--skill='))) throw new Error('Geaux selects its own skill; use the SDK directly to choose a different skill.');
    forwarded=['exec','--skill','geaux',...(input.includes('--approval-mode') ? [] : ['--approval-mode','owner']),...input];
  }
  const result=spawnSync(process.execPath,[sdkBin,...forwarded],{stdio:'inherit',env:process.env,cwd:process.cwd()});
  if(result.error) throw result.error;
  if (result.signal) { process.exitCode=1; console.error('AgentSam terminated by '+result.signal); }
  else process.exitCode=result.status??1;
}
main().catch(err=>{console.error('Geaux: '+err.message);process.exitCode=1;});
