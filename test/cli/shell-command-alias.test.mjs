import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeShellCommandTokens, tokenizeShellLine } from '../../src/commands/shell.js';

test('agentsam login is normalized to the native slash-command path', () => {
  assert.deepEqual(
    normalizeShellCommandTokens(tokenizeShellLine('agentsam login')),
    ['/login'],
  );
  assert.deepEqual(
    normalizeShellCommandTokens(tokenizeShellLine('agentsam login --github')),
    ['/login', '--github'],
  );
});

test('login and logout remain deterministic aliases without a prefix', () => {
  assert.deepEqual(normalizeShellCommandTokens(['login']), ['/login']);
  assert.deepEqual(normalizeShellCommandTokens(['logout']), ['/logout']);
  assert.deepEqual(normalizeShellCommandTokens(['agentsam', 'logout']), ['/logout']);
});

test('ordinary natural-language requests remain model input', () => {
  const input = 'Please help me log in to the dashboard';
  assert.deepEqual(
    normalizeShellCommandTokens(tokenizeShellLine(input)),
    tokenizeShellLine(input),
  );
});

test('bare agentsam still opens help while unknown text remains natural language', () => {
  assert.deepEqual(normalizeShellCommandTokens(['agentsam']), ['/help']);
  assert.deepEqual(
    normalizeShellCommandTokens(['agentsam', 'please', 'help', 'me', 'plan']),
    ['please', 'help', 'me', 'plan'],
  );
});
