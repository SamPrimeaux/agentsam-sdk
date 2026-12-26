import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const repoRoot = path.resolve(new URL('../..', import.meta.url).pathname);

function run(...args) {
  return spawnSync(process.execPath, ['src/cli.js', ...args], { cwd: repoRoot, encoding: 'utf8' });
}

test('agentsam help is concise, grouped, topic-compatible and deterministic outside a TTY', () => {
  const help = run('help');
  assert.equal(help.status, 0, help.stderr);
  assert.doesNotMatch(help.stderr, /Unknown command/);
  assert.match(help.stdout, /Agent Sam/);
  assert.match(help.stdout, /SAM = Systematic Autonomous Machinery/);
  assert.match(help.stdout, /agentsam help --group <group>/);
  assert.match(help.stdout, /agentsam help --search <query>/);
  assert.match(help.stdout, /Command groups/);
  assert.match(help.stdout, /Agent & sessions/);
  assert.match(help.stdout, /Runtime & machines/);
  assert.doesNotMatch(help.stdout, /Every command prints/);
  assert.doesNotMatch(help.stdout, /^\s+agentsam codebaseindex\s+/m); // no flat full command list

  const grouped = run('help', '--group', 'runtime');
  assert.equal(grouped.status, 0, grouped.stderr);
  assert.match(grouped.stdout, /Runtime & machines/);
  assert.match(grouped.stdout, /agentsam connections/);
  assert.match(grouped.stdout, /agentsam terminal/);
  assert.doesNotMatch(grouped.stdout, /agentsam deploy/);
  assert.match(help.stdout, /press \/ for the command picker/i);
  assert.doesNotMatch(help.stdout, /Inspect options:/);

  const topic = run('help', 'runtime');
  assert.equal(topic.status, 0, topic.stderr);
  assert.match(topic.stdout, /Runtime \/ terminal/);
  assert.match(topic.stdout, /agentsam connections/);
  assert.match(topic.stdout, /agentsam deploy/);

  const all = run('help', '--all');
  assert.equal(all.status, 0, all.stderr);
  assert.match(all.stdout, /Build \/ inspect/);
  assert.match(all.stdout, /Create \/ extend/);

  const allAlias = run('help', 'all');
  assert.equal(allAlias.status, 0, allAlias.stderr);
  assert.equal(allAlias.stdout, all.stdout);

  const flag = run('--help');
  assert.equal(flag.status, 0, flag.stderr);
  assert.equal(flag.stdout.trimEnd(), help.stdout.trimEnd());
  assert.doesNotMatch(flag.stdout, /Inspect options:/);
});


test('AgentSam RC and API-key help expose the actual CRUD and provisioning contracts', () => {
  const rc = run('rc', '--help');
  assert.equal(rc.status, 0, rc.stderr);
  for (const action of ['list', 'create', 'update', 'rotate', 'revoke', 'remove', 'tunnel']) {
    assert.match(rc.stdout, new RegExp(`agentsam rc machines ${action}`));
  }
  assert.match(rc.stdout, /--substrate host\|vm\|container\|sandbox/);

  const keys = run('api-key', '--help');
  assert.equal(keys.status, 0, keys.stderr);
  for (const action of ['create', 'scopes', 'list', 'rotate', 'revoke']) {
    assert.match(keys.stdout, new RegExp(`agentsam api-key ${action}`));
  }
  assert.match(keys.stdout, /--scope <capability>/);
  assert.match(keys.stdout, /--subject-type account\|repo\|instance\|connection/);
  assert.match(keys.stdout, /AGENTSAM_API_KEY|--store keychain/);
});
