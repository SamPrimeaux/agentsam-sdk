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
  const result = await runTerminal(['enroll', '--instance', 'tinst_sams_imac', '--pair'], {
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

test('terminal sessions list/close/record use the account spine routes', async () => {
  const calls = [];
  const api = {
    getJson: async (path) => { calls.push(['GET', path]); return { ok: true, sessions: [{ id: 'term_1', status: 'active', surface: 'desktop', daemon_session_id: 'pty_b710', connection_id: 'conn_live', cwd: '/home/sam' }] }; },
    postJson: async (path, body) => { calls.push(['POST', path, body]); return { ok: true, state: 'recorded', terminal_session_id: 'term_2' }; },
    deleteJson: async (path, body) => { calls.push(['DELETE', path, body]); return { ok: true, session_id: 'term_1', close_reason: 'user_closed' }; },
  };
  const lines = [];
  const listed = await runTerminal(['sessions', '--status', 'active'], { write: (l) => lines.push(l), api });
  assert.equal(listed.ok, true);
  assert.match(lines.join('\n'), /term_1\s+active\s+desktop\s+pty_b710/);
  const recorded = await runTerminal(['sessions', 'record', 'pty_cli1', '--connection', 'conn_live'], { write: (l) => lines.push(l), api });
  assert.equal(recorded.terminal_session_id, 'term_2');
  const closed = await runTerminal(['sessions', 'close', 'term_1'], { write: (l) => lines.push(l), api });
  assert.equal(closed.ok, true);
  assert.deepEqual(calls.map((c) => c.slice(0, 2)), [
    ['GET', '/api/agent/terminal/sessions?status=active'],
    ['POST', '/api/agent/terminal/sessions/record'],
    ['DELETE', '/api/agent/terminal/sessions/term_1'],
  ]);
  assert.equal(calls[1][2].surface, 'cli');
  assert.equal(calls[1][2].daemon_session_id, 'pty_cli1');
});
