import test from 'node:test';
import assert from 'node:assert/strict';
import { SLASH_COMMANDS } from '../../src/lib/slash-commands.js';

test('default slash menu starts with the eight most-used, actionable commands', () => {
  assert.deepEqual(
    SLASH_COMMANDS.slice(0, 8).map((row) => row.cmd),
    ['/model', '/fast', '/providers', '/connections', '/status', '/context', '/db', '/settings'],
  );
});

test('slash command registry has unique command names and keeps secondary commands searchable', () => {
  const names = SLASH_COMMANDS.map((row) => row.cmd);
  assert.equal(new Set(names).size, names.length);
  for (const command of ['/reasoning', '/models', '/credentials', '/git', '/diff', '/help', '/exit']) {
    assert.ok(names.includes(command));
  }
});
