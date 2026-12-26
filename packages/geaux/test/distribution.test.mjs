import { firstPack } from '../../../scripts/lib/npm-pack-json.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const skills=path.join(root,'skills');
test('plugin ships one canonical core plus fifty-two discipline and executive projections',()=>{
  const entries=fs.readdirSync(skills).sort();
  assert.equal(entries.length,53);
  assert.ok(!entries.includes('release-acceptance'));
  const core=path.join(skills,'agentsam-geaux');
  assert.equal(fs.readdirSync(path.join(core,'references')).length,59);
  for(const name of entries.filter(x=>x!=='agentsam-geaux')){
    assert.equal(fs.readFileSync(path.join(skills,name,'SKILL.md'),'utf8'),fs.readFileSync(path.join(core,'references',name+'.md'),'utf8'));
  }
  const index=fs.readFileSync(path.join(core,'references','executive-skill-index.md'),'utf8');
  const business=[...index.matchAll(/\]\(([a-z0-9-]+)\.md\)/g)].map(m=>m[1]);
  assert.equal(business.length,36);
  assert.equal(new Set(business).size,36);
  for(const name of business){
    const body=fs.readFileSync(path.join(skills,name,'SKILL.md'),'utf8');
    assert.match(body,/^---\nname: [a-z0-9-]+\ndescription: .+\n---\n/);
    assert.match(body,/## Procedure/);
    assert.match(body,/## Deliver/);
    assert.match(body,/## Reference/);
    assert.ok(Buffer.byteLength(body)<4000);
  }
  const manifest=JSON.parse(fs.readFileSync(path.join(core,'agentsam.skill.json'),'utf8'));
  assert.deepEqual(manifest.execution,{mode:'turn',tools:[],operations:[],capabilities:[]});
});
test('CLI help and reference library work without network or runtime credentials',()=>{
  const run=(...args)=>spawnSync(process.execPath,[path.join(root,'bin/geaux.mjs'),...args],{encoding:'utf8'});
  const help=run('--help');assert.equal(help.status,0);assert.match(help.stdout,/Geaux/);
  const docs=run('skills','--references');assert.equal(docs.status,0);assert.match(docs.stdout,/Distribution integrity/);assert.match(docs.stdout,/Principal Systems Engineer/);
  const list=run('skills','--list');assert.equal(list.status,0);
  const discovered=JSON.parse(list.stdout);assert.equal(discovered.length,53);
  assert.ok(discovered.some(x=>x.name==='cash-flow-management'));
  assert.ok(discovered.every(x=>Object.keys(x).sort().join(',')==='description,name'));
  const finance=run('skills','unit-economics');assert.equal(finance.status,0);assert.match(finance.stdout,/Break-even volume/);assert.doesNotMatch(finance.stdout,/Capital allocation/);
  const selected=run('skills','engineering-delegation');assert.equal(selected.status,0);assert.match(selected.stdout,/Engineering delegation/);assert.doesNotMatch(selected.stdout,/Computer architecture\n/);
  assert.notEqual(run('skills','../package').status,0);
  assert.equal(run('plugin-path').stdout.trim(),root.replace(/\/$/,''));
});
test('Claude, Codex and AgentSam host manifests are generated from the one root plugin.json', async () => {
  const { syncHostManifests } = await import('../../../src/plugins/host-manifests.js');
  const result = syncHostManifests(root, { check: true });
  assert.equal(result.ok, true, JSON.stringify(result.hosts));
  assert.deepEqual(result.hosts.map(h => h.host).sort(), ['agentsam', 'claude', 'codex']);
  const source = JSON.parse(fs.readFileSync(path.join(root, 'plugin.json'), 'utf8'));
  for (const dir of ['.claude-plugin', '.codex-plugin', '.agentsam-plugin']) {
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, dir, 'plugin.json'), 'utf8')).name, source.name);
    assert.deepEqual(fs.readdirSync(path.join(root, dir)), ['plugin.json']);
  }
});
test('the companion ships with Geaux: manifest, avatar and every animated state', () => {
  const run = spawnSync(process.execPath, [path.join(root, 'bin/geaux.mjs'), 'companion'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const info = JSON.parse(run.stdout);
  assert.equal(info.name, 'Geaux');
  const art = JSON.parse(fs.readFileSync(info.artwork.manifest, 'utf8'));
  assert.ok(fs.existsSync(info.artwork.avatar));
  for (const state of Object.values(art.states)) assert.ok(fs.existsSync(path.join(path.dirname(info.artwork.manifest), state.src)), state.src);
});
test('the packed tarball carries all three host manifests, skills and the companion', () => {
  const pack = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: root, encoding: 'utf8' });
  assert.equal(pack.status, 0, pack.stderr);
  const files = new Set(firstPack(JSON.parse(pack.stdout)).files.map(f => f.path));
  for (const required of ['.claude-plugin/plugin.json', '.codex-plugin/plugin.json', '.agentsam-plugin/plugin.json', 'plugin.json', 'companion.json', 'bin/geaux.mjs', 'assets/companion/manifest.json', 'assets/companion/avatar.png', 'skills/agentsam-geaux/SKILL.md']) {
    assert.ok(files.has(required), required);
  }
});
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
test('Geaux is branded: logo, listing copy and starter prompts meet host limits', () => {
  const listing = readJson('plugin.json').extensions['com.openai'].interface;
  assert.deepEqual(readJson('.codex-plugin/plugin.json').interface, listing);
  assert.equal(listing.displayName, 'Geaux');
  assert.ok(listing.shortDescription.length <= 30, listing.shortDescription);
  assert.equal(listing.defaultPrompt.length, 3);
  assert.ok(listing.capabilities.length >= 10 && listing.capabilities.length <= 20);
  for (const [items, limit] of [[listing.capabilities, 120], [listing.defaultPrompt, 128]]) {
    assert.equal(new Set(items.map(item => item.trim().toLowerCase())).size, items.length);
    for (const item of items) { assert.ok(item.trim() && item.length <= limit, item); assert.doesNotMatch(item, /[\r\n]/); }
  }
  for (const key of ['logo', 'logoDark', 'composerIcon', 'composerIconDark']) {
    const file = path.join(root, listing[key]);
    assert.ok(fs.existsSync(file), key + ' -> ' + listing[key]);
    assert.deepEqual([...fs.readFileSync(file).subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  }
});
test('one version everywhere, and no unverified MCP service is advertised', () => {
  const version = readJson('package.json').version;
  assert.equal(readJson('plugin.json').version, version);
  assert.equal(readJson('companion.json').plugin.version, version);
  for (const dir of ['.claude-plugin', '.codex-plugin', '.agentsam-plugin']) assert.equal(readJson(dir + '/plugin.json').version, version);
  assert.equal(fs.existsSync(path.join(root, 'mcp.json')), false);
  assert.equal(fs.existsSync(path.join(root, '.mcp.json')), false);
});
test('the SDK is an optional peer, so Geaux installs anywhere', () => {
  const pkg = readJson('package.json');
  assert.equal(pkg.dependencies, undefined);
  assert.ok(pkg.peerDependencies['@inneranimalmedia/agentsam-sdk']);
  assert.deepEqual(pkg.peerDependenciesMeta['@inneranimalmedia/agentsam-sdk'], { optional: true });
});
test('without the SDK the content commands still work and task commands say how to fix it', () => {
  const solo = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'geaux-solo-'));
  try {
    fs.mkdirSync(path.join(solo, 'bin'));
    fs.copyFileSync(path.join(root, 'bin/geaux.mjs'), path.join(solo, 'bin/geaux.mjs'));
    fs.cpSync(path.join(root, 'skills'), path.join(solo, 'skills'), { recursive: true });
    const run = (...args) => spawnSync(process.execPath, [path.join(solo, 'bin/geaux.mjs'), ...args], { encoding: 'utf8', cwd: solo });
    assert.equal(run('skills', '--list').status, 0);
    const doctor = run('doctor');
    assert.equal(doctor.status, 0, doctor.stderr);
    const report = JSON.parse(doctor.stdout);
    assert.equal(report.sdk.installed, false);
    assert.equal(report.canRunTasks, false);
    for (const args of [['--prompt', 'hello'], ['run', 'tree']]) {
      const task = run(...args);
      assert.equal(task.status, 1);
      assert.match(task.stderr, /npm install @inneranimalmedia\/agentsam-sdk/);
    }
  } finally { fs.rmSync(solo, { recursive: true, force: true }); }
});
test('geaux companion lists every animated state from the canonical manifest', () => {
  const run = spawnSync(process.execPath, [path.join(root, 'bin/geaux.mjs'), 'companion'], { encoding: 'utf8' });
  const info = JSON.parse(run.stdout);
  const art = JSON.parse(fs.readFileSync(info.artwork.manifest, 'utf8'));
  assert.deepEqual(info.states, Object.keys(art.states));
  assert.ok(info.states.length >= 12);
});
