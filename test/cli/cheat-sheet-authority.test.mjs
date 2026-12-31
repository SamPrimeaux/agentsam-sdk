import test from 'node:test';
import assert from 'node:assert/strict';

import { getCliCommand } from '../../src/cli/command-catalog.js';
import {
  listCheatSheetGroups,
  renderCheatSheet,
  runCheatSheet,
} from '../../src/commands/cheat-sheet.js';

test('cheat-sheet top-level commands resolve through the canonical CLI catalog', () => {
  const seen = new Set();
  for (const group of listCheatSheetGroups()) {
    for (const command of group.commands) {
      for (const invocation of command.invocations) {
        assert.match(invocation, /^agentsam\s+\S+/);
        const root = invocation.split(/\s+/)[1];
        assert.ok(getCliCommand(root), `unregistered cheat-sheet command: ${invocation}`);
        seen.add(root);
      }
    }
  }
  for (const required of ['capabilities', 'setup', 'runtime', 'app', 'plan', 'machine', 'brand', 'db', 'plugins']) {
    assert.ok(seen.has(required), `missing production surface: ${required}`);
  }
});

test('cheat-sheet distinguishes install recipes, runtime, declarations, and app distribution hints', () => {
  const displayed = renderCheatSheet('2.6.12');
  assert.match(displayed, /agentsam setup runtime --dry-run/);
  assert.match(displayed, /agentsam capabilities --inventory --json/);
  assert.match(displayed, /agentsam app install <id>\s+Install and verify the declared npm app package/);
  assert.doesNotMatch(displayed, /agentsam project\s/);
  assert.doesNotMatch(displayed, /agentsam artifacts\s/);
  let json = '';
  const code = runCheatSheet(['--json'], { version: '2.6.12', write: text => { json += text; } });
  assert.equal(code, 0);
  const parsed = JSON.parse(json);
  assert.equal(parsed.schema_version, 'agentsam-cheat-sheet-v1');
  assert.ok(parsed.groups.find(group => group.id === 'capabilities'));
});


test('quick guide uses canonical summaries and presents each invocation once', () => {
  const groups = listCheatSheetGroups();
  const invocations = groups.flatMap(group => group.commands.flatMap(command => command.invocations));
  assert.equal(new Set(invocations).size, invocations.length);
  const commands = groups.flatMap(group => group.commands);
  for (const command of commands) {
    if (!command.cmd.includes(' ')) {
      assert.equal(command.summary, getCliCommand(command.cmd).summary);
    }
  }
  const displayed = renderCheatSheet();
  assert.match(displayed, /agentsam open\s+Launch AgentSam\.app/);
  assert.match(displayed, /agentsam open \.\s+Open the current project/);
  assert.match(displayed, /agentsam compute\s+Provider-neutral runtime inventory/);
  assert.match(displayed, /agentsam mcp connection list/);
  assert.match(displayed, /agentsam mcp tools list <server>/);
  assert.match(displayed, /agentsam session\s+List and resume/);
  assert.doesNotMatch(displayed, /agentsam open (studio|local-studio)\b/);
  assert.doesNotMatch(displayed, /ExecOS terminal identity/);
  assert.equal(commands.filter(command => command.cmd === 'models').length, 1);
});
