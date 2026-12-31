import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { runBootScene } from '../../src/ui/boot.js';
import { renderSlashMenu, renderStatusLine, stripAnsi } from '../../src/ui/cli/prompt-box.js';
import { visibleWidth } from '../../src/ui/cli/terminal.js';
import { renderRemoteBanner } from '../../src/ui/cli/remote-banner.js';
import { AGENTSAM_REMOTE_BANNER } from '../../src/ui/brand/agentsam-remote-banner.generated.js';
import { writeCliPreferences } from '../../src/lib/cli-preferences.js';
import { runInteractive } from '../../src/commands/interactive.js';
import { parseDesktopOpenArgs, validateDesktopApp, launchDesktop, DESKTOP_BUNDLE_ID } from '../../src/cli/desktop-launch.js';
import { compareVersions } from '../../src/cli/update-check.js';
import { runDoctor } from '../../src/commands/doctor.js';
import { runConnect } from '../../src/commands/runtime-connect.js';
import { runRemote } from '../../src/commands/remote.js';

function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-experience-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('trusted default startup does not run all provider or service discovery and permits the local prompt', async t => {
  const root = temporary(t);
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"fixture"}');
  writeCliPreferences(root, { trustedDirectory:true });
  let called = false;
  await runInteractive({
    cwd: root, updateTTY: false,
    renderBoot: ({ systemStatus, observationError }) => {
      assert.equal(systemStatus, null);
      assert.equal(observationError, null);
    },
    shell: async () => { called = true; },
  });
  assert.equal(called, true);
});

test('verified or unavailable status never hides the official boot mark', async () => {
  for (const observation of [{ systemStatus: { ready:true } }, { observationError:'Unavailable' }]) {
    const output = [];
    await runBootScene({ identity:{ root:'/demo', branch:'main' }, preferences:{}, ...observation,
      stream:{ isTTY:true, columns:100, rows:26 }, env:{ NO_COLOR:'' }, write:s=>output.push(s) });
    const text = output.join('');
    assert.match(text, /AgentSam/);
    assert.match(text, /[█▛▜▙▟]/);
    assert.doesNotMatch(text, /\x1b\[38;2/);
  }
  const output = [];
  await runBootScene({ identity:{ root:'/demo' }, stream:{ isTTY:true, columns:40, rows:12 },
    env:{ TERM:'dumb' }, write:s=>output.push(s) });
  assert.doesNotMatch(output.join(''), /\x1b/);
});

test('selection has a full inverse accent and narrow long labels never wrap', () => {
  const items = [{ cmd:'/very-long-command', description:'a very long command description' }];
  for (const cols of [16, 24, 40, 80]) {
    const active = renderSlashMenu({items,cols,color:true})[0];
    assert.match(active,/\x1b\[1;7m/);
    assert.ok(visibleWidth(stripAnsi(active)) < cols);
    const status = renderStatusLine({model:'a very long model description',cwd:'~/long/location',cols,color:false});
    assert.ok(visibleWidth(status) <= cols);
    assert.doesNotMatch(renderSlashMenu({items,cols,color:false})[0], /\x1b/);
  }
});

test('remote artwork is sourced from the exact supplied SVG and adapts without overflow', () => {
  const source = fs.readFileSync(new URL('../../packages/agentsam-brand/assets/iconography/v1/sources/agentsam-remote-ansi.svg', import.meta.url));
  assert.equal(createHash('sha256').update(source).digest('hex'), 'bdb61e893af7ffeaf66952a7aad1c235e100bdb5be41756ac78e650223ffd08c');
  assert.deepEqual(AGENTSAM_REMOTE_BANNER.palette, ['#000963','#0019B4','#002DFC']);
  for (const columns of [20,65,100,164]) {
    const art = renderRemoteBanner({columns,rows:24,color:true});
    for (const row of art.split('\n')) assert.ok(visibleWidth(stripAnsi(row)) <= columns);
    if (columns >= 65) assert.match(art,/\x1b\[38;2;\d+;\d+;\d+m[▀▄█]/);
  }
  const plain = renderRemoteBanner({columns:80,color:false});
  assert.match(plain,/AgentSam Remote Control/);
  assert.doesNotMatch(plain,/\x1b/);
});

test('explicit desktop path only accepts an AgentSam bundle id and leaves auto-discovery untouched', t => {
  const root = temporary(t);
  const bundle = path.join(root, 'Development AgentSam.app');
  fs.mkdirSync(path.join(bundle,'Contents'),{recursive:true});
  fs.writeFileSync(path.join(bundle,'Contents','Info.plist'),'fixture');
  const parsed = parseDesktopOpenArgs(['.','--app',bundle],{cwd:root});
  assert.equal(parsed.projectDir,fs.realpathSync(root));
  assert.equal(parsed.appPath,fs.realpathSync(bundle));
  assert.throws(()=>parseDesktopOpenArgs(['--app']));
  assert.throws(()=>parseDesktopOpenArgs(['--bad']));
  assert.throws(()=>validateDesktopApp(bundle,{exec:()=> 'wrong.bundle.id'}), e=>e.code==='invalid_app_bundle');
  const exec = (_cmd,args) => { assert.equal(args.at(-1),path.join(fs.realpathSync(bundle),'Contents','Info.plist')); return DESKTOP_BUNDLE_ID; };
  const calls = [];
  launchDesktop({...parsed, home:root, platform:'darwin', find:()=>assert.fail('explicit app must not auto discover'),
    validateApp:p=>validateDesktopApp(p,{exec}), readBundleId:p=>{ assert.equal(p,fs.realpathSync(bundle)); return DESKTOP_BUNDLE_ID; },
    run:(cmd,args)=>calls.push({cmd,args})});
  assert.equal(calls[0].args[1],fs.realpathSync(bundle));
  assert.match(calls[0].args[2],/^agentsamstudio:\/\/open\?handoff=[a-f0-9]{64}$/);
});

test('update prerelease ordering is numeric and malformed registry/cache versions are rejected', () => {
  assert.equal(compareVersions('1.0.0-preview.10','1.0.0-preview.2'),1);
  assert.equal(compareVersions('1.0.0-preview.2','1.0.0-preview.10'),-1);
  assert.equal(compareVersions('1.0.0-bad!','0.1.0'),0);
});

test('doctor exposes unchecked integrations as unverified rather than successful', async t => {
  const out=[];
  await runDoctor(['--json'],{home:temporary(t),env:{AGENTSAMD_LISTEN:'127.0.0.1:1'},write:s=>out.push(s)});
  const report=JSON.parse(out.join(''));
  for (const id of ['remote','mcp']) {
    const section=report.sections.find(s=>s.id===id);
    assert.equal(section.ok,false);
    assert.equal(section.state,'unverified');
    assert.ok(report.unverified.includes(id));
  }
});

test('remote and runtime connection machine mode always return one JSON document on required input failure', async t => {
  const home=temporary(t);
  for (const [fn,args] of [[runRemote,['start','--json']], [runConnect,['--json']]]) {
    const out=[];
    assert.equal(await fn(args,{home,env:{},interactive:true,write:s=>out.push(s)}),1);
    assert.equal(JSON.parse(out.join('')).ok,false);
  }
});
