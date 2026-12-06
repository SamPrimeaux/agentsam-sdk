import assert from 'node:assert/strict';
import test from 'node:test';

import { runTerminal } from '../src/commands/terminal.js';
import { normalizeTerminalArch, normalizeTerminalPlatform } from '../src/lib/terminal/machine-identity.js';

test('identity command prints this host vocabulary without calling the network', async () => {
  const lines = [];
  const result = await runTerminal(['identity'], {
    write: (line) => lines.push(line),
    collectIdentity: async () => ({ hostname: 'dev-machine', platform: 'macos', arch: 'arm64', model: 'Mac16,2' }),
    postJson: async () => { throw new Error('identity must not post'); },
  });
  assert.equal(result.ok, true);
  assert.equal(result.arch, 'arm64');
  assert.match(lines.join('\n'), /arch:\s+arm64/);
  assert.match(lines.join('\n'), /hw_model:\s+Mac16,2/);
});

test('legacy terminal enroll fails closed and points to the agentsamd pairing flow', async () => {
  let collected = false;
  let posted = false;
  let paired = false;
  const lines = [];
  const result = await runTerminal(['enroll', '--instance', 'tinst_example_workstation', '--pair'], {
    write: line => lines.push(String(line)),
    collectIdentity: async () => { collected = true; return {}; },
    postJson: async () => { posted = true; return {}; },
    pairImpl: async () => { paired = true; return { ok: true }; },
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'terminal_enroll_retired');
  assert.equal(result.replacement, 'agentsam runtime connect');
  assert.equal(collected, false);
  assert.equal(posted, false);
  assert.equal(paired, false);
  assert.match(lines.join('\n'), /agentsam runtime connect/);
  assert.doesNotMatch(lines.join('\n'), /ExecOS/);
});

test('normalizer matches the worker vocabulary', () => {
  assert.equal(normalizeTerminalPlatform('darwin'), 'macos');
  assert.equal(normalizeTerminalPlatform('win32'), 'windows');
  assert.equal(normalizeTerminalArch('x64'), 'x86_64');
  assert.equal(normalizeTerminalArch('aarch64'), 'arm64');
});

test('terminal --help is help-only and does not collect machine identity', async () => {
  const lines = [];
  let collected = false;
  const result = await runTerminal(['--help'], {
    write: line => lines.push(String(line)),
    collectIdentity: async () => { collected = true; throw new Error('identity should not be collected for help'); },
  });
  assert.equal(result.ok, true);
  assert.equal(result.help, true);
  assert.equal(collected, false);
  assert.match(lines.join('\n'), /agentsam terminal identity/);
  assert.match(lines.join('\n'), /agentsam runtime connect/);
  assert.doesNotMatch(lines.join('\n'), /ExecOS/);
});
