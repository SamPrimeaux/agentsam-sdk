import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { CLI_COMMAND_CATALOG, CLI_COMMAND_GROUPS, getCliCommand, listCliCommands } from '../../src/cli/command-catalog.js';
import { CATALOG_SLASH_COMMANDS, SLASH_COMMANDS, skillSlashCommands } from '../../src/lib/slash-commands.js';
import { runSession } from '../../src/commands/resume.js';
import { runShell, dispatchShellLine } from '../../src/commands/shell.js';
import { createLocalSession, loadLocalSession, loadScopedLocalSession } from '../../src/lib/local-sessions.js';
import { attachShellSession } from '../../src/lib/terminal/shell-session.js';
import { EventEmitter } from 'node:events';
import { parseGlobalFlags, forwardCommandArgs } from '../../src/cli/global-flags.js';

const cli = (...args) => spawnSync(process.execPath, ['src/cli.js', ...args], { cwd: path.resolve(new URL('../..', import.meta.url).pathname), encoding: 'utf8' });
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-cli-remaster-'));
  const home = path.join(root,'home');
  const a = path.join(root,'a');
  const b = path.join(root,'b');
  for (const dir of [home,a,b]) fs.mkdirSync(dir);
  for (const dir of [a,b]) fs.mkdirSync(path.join(dir,'.git'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { home,a,b };
}

test('catalog command groups cover every canonical entry exactly once; aliases remain unique', () => {
  assert.equal(new Set(CLI_COMMAND_CATALOG.map(r => r.id)).size, CLI_COMMAND_CATALOG.length);
  const grouped = CLI_COMMAND_GROUPS.flatMap(g => listCliCommands({ group: g.id }));
  assert.equal(grouped.length, CLI_COMMAND_CATALOG.length);
  assert.equal(new Set(grouped.map(r=>r.id)).size, grouped.length);
  const names = CLI_COMMAND_CATALOG.flatMap(r => [r.id, ...(r.aliases || [])]);
  assert.equal(new Set(names).size, names.length);
  assert.equal(getCliCommand('sessions').id, 'session');
  assert.equal(getCliCommand('desktop').id, 'open');
  assert.equal(getCliCommand('cf').id, 'cloudflare');
  assert.equal(getCliCommand('runs').id, 'run');
  assert.equal(CATALOG_SLASH_COMMANDS.length, CLI_COMMAND_CATALOG.length);
  assert.ok(SLASH_COMMANDS.some(r => r.cmd === '/acp'));
  assert.deepEqual(skillSlashCommands([{ trigger:'/setup', description:'collision' }]), []);
});

test('help group and search output is focused, and JSON contains only machine-readable data', () => {
  const group = cli('help','--group','integrations');
  assert.equal(group.status, 0, group.stderr);
  assert.match(group.stdout, /agentsam mcp/);
  assert.match(group.stdout, /agentsam acp/);
  assert.doesNotMatch(group.stdout, /agentsam doctor/);
  const json = cli('help','--search','session','--json');
  assert.equal(json.status, 0, json.stderr);
  assert.equal(json.stderr, '');
  const parsed = JSON.parse(json.stdout);
  assert.ok(parsed.commands.some(r => r.id === 'session'));
  assert.ok(parsed.commands.some(r => r.id === 'terminal'));
  assert.equal(cli('help','--group','nonexistent').status, 1);
  assert.equal(cli('__unknown_cli_command__').status, 2);
});

test('catalog shell actions preserve exact argv/cwd and terminate locally (never model)', async t => {
  const { home,a } = fixture(t);
  const invoked = [];
  let out = '';
  let err = '';
  const state = { home,cwd:a,write: s=>{out += s;},errorWrite: s=>{err += s;},interactive:false,
    providerFetchImpl: async () => assert.fail('model must not execute'),
    runCliCommand(argv, options) { invoked.push([argv,options]); return {status:0,stdout:'{"ok":true}\n'}; } };
  for (const line of ['agentsam setup --list', 'agentsam session list --json', '/mcp connection list --json', '/acp registry --json', 'agentsam agent run --prompt "mixed quoted text"']) {
    const result = await dispatchShellLine(line,state);
    assert.equal(result.handled,true);
  }
  assert.deepEqual(invoked.map(([argv])=>argv), [
    ['setup','--list'], ['session','list','--json'], ['mcp','connection','list','--json'],
    ['acp','registry','--json'], ['agent','run','--prompt','mixed quoted text'],
  ]);
  for (const [,options] of invoked) { assert.equal(options.cwd,a); assert.equal(options.shell,false); }
  assert.equal(err,'');
  state.runCliCommand = () => ({status:7,stdout:'',stderr:'native failure'});
  const failed = await dispatchShellLine('agentsam setup --list',state);
  assert.equal(failed.exitCode,7);
  assert.equal(err,'native failure');
  assert.doesNotMatch(out,/native failure/);
  const unknown = await dispatchShellLine('/unknown_agent_command_xyz',state);
  assert.equal(unknown.handled,false);
  assert.equal(unknown.exitCode,2);
});

test('session list uses existing local authority, never lists other projects; exec scope gate rejects before provider', async t => {
  const { home,a,b } = fixture(t);
  const s = createLocalSession({cwd:a, project_root:a, title:'First workspace'},{home,projectRoot:a});
  const other = createLocalSession({cwd:b, project_root:b, title:'Other workspace'},{home,projectRoot:b});
  const accountOwned = createLocalSession({cwd:a, project_root:a, account_id:'acct_other', title:'Other account'},{home,projectRoot:a});
  const events = [];
  const sessions = await runSession(['list','--json'], {home,cwd:a,write:x=>events.push(x)});
  assert.deepEqual(sessions.map(x=>x.id),[s.id]);
  assert.deepEqual(JSON.parse(events.join('')).map(x=>x.id),[s.id]);
  assert.equal(loadLocalSession(s.id,{home,projectRoot:a,accountId:null,strictLocal:true}).id,s.id);
  assert.equal(loadLocalSession(s.id,{home,projectRoot:b,accountId:null,strictLocal:true}),null);
  assert.equal(loadScopedLocalSession(s.id,{home,cwd:a,accountId:null}).id,s.id);
  assert.equal(loadScopedLocalSession(s.id,{home,cwd:b,projectRoot:a,accountId:null}),null);
  assert.equal(loadScopedLocalSession(accountOwned.id,{home,cwd:a,accountId:null}),null);
  assert.throws(()=>loadScopedLocalSession(s.id,{home,cwd:a}),/explicit account scope/);
  for (const id of [other.id,accountOwned.id]) {
    await assert.rejects(runShell(['--exec','--prompt','test','--session-id',id,'--approval-mode','pending','--json'], {
      cwd:a,home,interactive:false,write:()=>{},providerFetchImpl:async()=>assert.fail('must reject before model'),
    }), /session_not_found_or_scope_mismatch/);
  }
  assert.equal(cli('shell','--once','/unknown_agent_command_xyz').status,2);
});

test('terminal attach uses canonical token-authenticated PTY I/O, detaches without closing, restores raw mode', async t => {
  const { home } = fixture(t);
  fs.writeFileSync(path.join(home,'agentsamd.token'),'fixture-token\n',{mode:0o600});
  const input = new EventEmitter();
  Object.assign(input,{isTTY:true,isRaw:false,readableFlowing:null,
    setRawMode(value){this.isRaw=value;},pause(){this.readableFlowing=false;},resume(){this.readableFlowing=true;}});
  let output = '';
  const stdout = { isTTY:true,write:s=>{output += s;} };
  const requests = [];
  let polls = 0;
  const fake = async (url, init={}) => {
    const u = new URL(url);
    requests.push([u.pathname,init.method || 'GET']);
    assert.equal(init.headers['X-Agentsamd-Token'] ?? init.headers.get?.('X-Agentsamd-Token'),'fixture-token');
    const reply = body => new Response(JSON.stringify(body),{status:200,headers:{'content-type':'application/json'}});
    if(u.pathname.endsWith('/pty/local')) assert.fail('unexpected path');
    if(u.pathname.endsWith('/pty_1')) return reply({ok:true,session:{id:'pty_1',state:'running'}});
    if(u.pathname.endsWith('/output')) {
      if (++polls === 1) {
        queueMicrotask(()=>input.emit('data',Buffer.from('echo ok\\r\\x1d'.replace(/\\r/g,'\r').replace(/\\x1d/g,'\x1d'))));
        return reply({ok:true,state:'running',data:'prior output',offset:0,next_offset:12,total:12});
      }
      return reply({ok:true,state:'running',data:'',offset:12,next_offset:12,total:12});
    }
    if(u.pathname.endsWith('/input')) {
      assert.equal(JSON.parse(init.body).data,'echo ok\r');
      return reply({ok:true});
    }
    assert.fail('must never close a detached PTY');
  };
  const result = await attachShellSession({sessionId:'pty_1',home,env:{HOME:home,AGENTSAM_HOME:home},fetchImpl:fake,input,output:stdout,pollMs:1});
  assert.equal(result.state,'detached');
  assert.equal(input.isRaw,false);
  assert.equal(input.listenerCount('data'),0);
  assert.ok(requests.some(([u])=>u.endsWith('/input')));
  assert.ok(requests.every(([,method])=>method!=='DELETE'));
  assert.match(output,/prior output/);
});

test('global flags are forwarded before ACP passthrough delimiters without treating child flags as CLI input', () => {
  const raw = ['--json','acp','connect','--trust-agent','--prompt','quoted text','--','node','--help','--json'];
  const { args, ...parsed } = parseGlobalFlags(raw);
  const commandArgs = forwardCommandArgs({args,...parsed});
  assert.deepEqual(commandArgs, ['connect','--trust-agent','--prompt','quoted text','--json','--','node','--help','--json']);
  assert.deepEqual(forwardCommandArgs(parseGlobalFlags(['--help','acp','connect','--','node','--help'])), ['connect','--help','--','node','--help']);
});
