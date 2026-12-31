import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { runShell } from '../../src/commands/terminal.js';
import { ensureShellSession, runInShellSession } from '../../src/lib/terminal/shell-session.js';

// A stand-in for agentsamd's /v1/pty/sessions API: same routes, same request and
// response shapes, one fake shell that echoes what it is typed like a real PTY.
function fakeDaemon({ output = () => ({ text: '', status: 0 }), shellOverride } = {}) {
  const sessions = new Map();
  const calls = [];
  let n = 0;
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : {};
    calls.push(`${init.method || 'GET'} ${u.pathname}`);
    assert.equal(init.headers?.['X-Agentsamd-Token'] ?? init.headers?.get?.('X-Agentsamd-Token'), 'test-token', 'every call is authenticated');
    if (u.pathname === '/v1/pty/sessions' && (init.method || 'GET') === 'GET') return json(200, { ok: true, sessions: [...sessions.values()].map((s) => s.snap) });
    if (u.pathname === '/v1/pty/sessions' && init.method === 'POST') {
      const shell = shellOverride || (body.shell?.startsWith('/') ? body.shell : `/usr/bin/${body.shell || 'bash'}`);
      const found = body.reuse && [...sessions.values()].find((s) => s.snap.shell === shell && s.snap.cwd === body.cwd && s.snap.state === 'running');
      if (found) return json(200, { ok: true, session: found.snap, reused: true });
      const id = `pty_${++n}`;
      const session = { snap: { id, state: 'running', cwd: body.cwd, shell, pid: 100 + n, created_at: 'now' }, out: '' };
      sessions.set(id, session);
      return json(201, { ok: true, session: session.snap, reused: false });
    }
    const m = u.pathname.match(/^\/v1\/pty\/sessions\/([^/]+)(?:\/(\w+))?$/);
    const session = m && sessions.get(m[1]);
    if (!session) return json(404, { ok: false, error: 'pty_session_not_found' });
    if (!m[2]) return init.method === 'DELETE' ? (sessions.delete(m[1]), json(200, { ok: true, closed: true })) : json(200, { ok: true, session: session.snap });
    if (m[2] === 'input') {
      const [command, finish] = body.data.split('\n');
      const marker = finish.match(/(__AGSAM_[0-9a-f]+__)/)[1];
      const result = output(command);
      session.out += `prompt$ ${command}\r\n${result.text ? `${result.text}\r\n` : ''}prompt$ ${finish}\r\n\r\n${marker}${result.status}${marker}\r\n`;
      return json(200, { ok: true });
    }
    if (m[2] === 'output') {
      const offset = u.searchParams.has('offset') ? Number(u.searchParams.get('offset')) : session.out.length;
      return json(200, { ok: true, data: session.out.slice(offset), offset, next_offset: session.out.length, total: session.out.length });
    }
    return json(404, { ok: false });
  };
  return { fetchImpl, calls, sessions };
}

function home() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agsam-shell-'));
  fs.writeFileSync(path.join(dir, 'agentsamd.token'), 'test-token\n', { mode: 0o600 });
  return { dir, env: { AGENTSAM_HOME: dir, HOME: dir } };
}

test('asking for the same shell in the same directory starts once, then reuses', async () => {
  const { dir, env } = home();
  const daemon = fakeDaemon();
  const first = await ensureShellSession({ shell: 'bash', cwd: dir, home: dir, env, fetchImpl: daemon.fetchImpl });
  const second = await ensureShellSession({ shell: 'bash', cwd: dir, home: dir, env, fetchImpl: daemon.fetchImpl });
  const fresh = await ensureShellSession({ shell: 'bash', cwd: dir, reuse: false, home: dir, env, fetchImpl: daemon.fetchImpl });
  assert.equal(first.reused, false);
  assert.equal(second.reused, true);
  assert.equal(second.id, first.id);
  assert.notEqual(fresh.id, first.id);
  assert.equal(first.shell_name, 'bash');
});

test('a command runs in the existing session and returns its output and exit status without the terminal echo', async () => {
  const { dir, env } = home();
  const daemon = fakeDaemon({ output: (command) => (command === 'false' ? { text: '', status: 1 } : { text: 'two\nlines', status: 0 }) });
  const session = await ensureShellSession({ cwd: dir, home: dir, env, fetchImpl: daemon.fetchImpl });
  const ok = await runInShellSession({ sessionId: session.id, command: 'printf "two\\nlines\\n"', home: dir, env, fetchImpl: daemon.fetchImpl, pollMs: 1 });
  assert.deepEqual({ exit: ok.exit_code, out: ok.output, timed_out: ok.timed_out }, { exit: 0, out: 'two\nlines', timed_out: false });
  const bad = await runInShellSession({ sessionId: session.id, command: 'false', home: dir, env, fetchImpl: daemon.fetchImpl, pollMs: 1 });
  assert.equal(bad.exit_code, 1);
  assert.equal(bad.output, '');
});

test('a command that never finishes reports a timeout instead of hanging', async () => {
  const { dir, env } = home();
  const daemon = fakeDaemon();
  const session = await ensureShellSession({ cwd: dir, home: dir, env, fetchImpl: daemon.fetchImpl });
  daemon.sessions.get(session.id).snap.state = 'running';
  const original = daemon.fetchImpl;
  const silent = async (url, init) => {
    const response = await original(url, init);
    if (String(url).endsWith('/input')) daemon.sessions.get(session.id).out = '';
    return response;
  };
  const out = await runInShellSession({ sessionId: session.id, command: 'sleep 999', timeoutMs: 60, pollMs: 5, home: dir, env, fetchImpl: silent });
  assert.equal(out.timed_out, true);
  assert.equal(out.exit_code, null);
});

test('as a hook, the shell metadata is printed and a missing runtime never fails the session', async () => {
  const { dir, env } = home();
  const daemon = fakeDaemon();
  const lines = [];
  const started = await runShell(['--hook', '--cwd', dir, '--shell', 'bash'], { home: dir, env, fetchImpl: daemon.fetchImpl, write: (l) => lines.push(l) });
  assert.equal(started.ok, true);
  const meta = JSON.parse(lines[0]).metadata.shell_session;
  assert.equal(meta.shell_name, 'bash');
  assert.equal(meta.reused, false);
  await runShell(['--hook', '--cwd', dir], { home: dir, env, fetchImpl: daemon.fetchImpl, write: (l) => lines.push(l) });
  assert.equal(JSON.parse(lines[1]).metadata.shell_session.reused, true, 'the second hook reuses the first shell');

  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'agsam-shell-none-'));
  const down = [];
  const result = await runShell(['--hook'], { home: empty, env: { AGENTSAM_HOME: empty, HOME: empty }, stdin: Readable.from([]), write: (l) => down.push(l) });
  assert.equal(result.ok, true, 'a hook does not fail the session');
  assert.deepEqual(JSON.parse(down[0]), { metadata: { shell_session: null, error: 'runtime_token_missing' } });
});

test('outside a hook a missing runtime is a clear, failing error', async () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'agsam-shell-none-'));
  const lines = [];
  const result = await runShell(['--json'], { home: empty, env: { AGENTSAM_HOME: empty, HOME: empty }, write: (l) => lines.push(l) });
  assert.equal(result.ok, false);
  assert.equal(JSON.parse(lines[0]).error, 'runtime_token_missing');
});

test('as a hook, the project directory comes from the hook envelope on stdin', async () => {
  const { dir, env } = home();
  const daemon = fakeDaemon();
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'agsam-shell-project-'));
  const lines = [];
  await runShell(['--hook'], {
    home: dir, env, fetchImpl: daemon.fetchImpl, write: (l) => lines.push(l),
    stdin: Readable.from([JSON.stringify({ schema: 'agentsam.hook.v1', hook: 'session_start', cwd: project })]),
  });
  assert.equal(JSON.parse(lines[0]).metadata.shell_session.cwd, project);
});

test("explicit shell selection refuses obsolete daemon's silent fallback and closes a proven new PTY", async () => {
  const { dir, env } = home();
  const daemon = fakeDaemon({ shellOverride: "/bin/zsh" });
  await assert.rejects(ensureShellSession({ shell: "/opt/homebrew/bin/nu", cwd: dir, home: dir, env, fetchImpl: daemon.fetchImpl }),
    error => error.code === "terminal_shell_mismatch");
  assert.equal(daemon.sessions.size, 0);
});

test("interactive Nu sessions do not receive incompatible POSIX command markers", async () => {
  const { dir, env } = home();
  const daemon = fakeDaemon();
  const session = await ensureShellSession({ shell: "nu", cwd: dir, home: dir, env, fetchImpl: daemon.fetchImpl });
  await assert.rejects(runInShellSession({ sessionId: session.id, command: "ls", home: dir, env, fetchImpl: daemon.fetchImpl }),
    error => error.code === "terminal_command_status_unsupported");
  assert.equal(daemon.calls.some(call => call.includes('/input')), false);
});
