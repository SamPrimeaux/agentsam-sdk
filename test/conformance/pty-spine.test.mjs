/**
 * PTY session spine conformance: Go, Rust and Python agentsamd, one spine.
 *
 * Each real daemon binary is booted on an ephemeral loopback port with a
 * throwaway AGENTSAM_HOME, then driven through the real Worker lifecycle
 * (apps/local-studio/backend/worker/terminal-sessions.js) against a real
 * SQLite database built from the checked-in migrations (1405 + 1462 +
 * 1463). The assertions are the spine_assertions in
 * protocol/runtime/pty-sessions.conformance.v1.json: the terminal_sessions
 * row is populated, attached, driven and closed identically no matter
 * which language's daemon sits behind the connection. No mocks of the
 * daemon, no second session table, no shape-only parity.
 *
 * Run: npm run test:conformance:pty
 * A missing toolchain fails the run unless AGENTSAM_CONFORMANCE_SKIP names
 * the implementation to skip (comma-separated: go,rust,python) — skipping
 * is explicit, never silent.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  attachTerminalSession,
  closeTerminalSession,
  createTerminalSession,
  readTerminalSessionOutput,
  writeTerminalSessionInput,
} from '../../apps/local-studio/backend/worker/terminal-sessions.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const FIXTURE = JSON.parse(readFileSync(join(ROOT, 'protocol/runtime/pty-sessions.conformance.v1.json'), 'utf8'));
const SKIP = new Set((process.env.AGENTSAM_CONFORMANCE_SKIP || '').split(',').map((s) => s.trim()).filter(Boolean));
const WORK = mkdtempSync(join(tmpdir(), 'agentsam-pty-spine-'));

function buildGo() {
  if (process.env.AGENTSAM_CONFORMANCE_GO_BIN) return { command: process.env.AGENTSAM_CONFORMANCE_GO_BIN, args: (port) => ['--listen', `127.0.0.1:${port}`] };
  const bin = join(WORK, 'agentsamd-go');
  execFileSync('go', ['build', '-o', bin, './cmd/agentsamd'], {
    cwd: join(ROOT, 'apps/agentsam-go-worker/runtime'),
    stdio: 'inherit',
  });
  return { command: bin, args: (port) => ['--listen', `127.0.0.1:${port}`] };
}

function buildRust() {
  if (process.env.AGENTSAM_CONFORMANCE_RUST_BIN) return { command: process.env.AGENTSAM_CONFORMANCE_RUST_BIN, args: (port) => ['daemon-serve', '--listen', `127.0.0.1:${port}`] };
  execFileSync('cargo', ['build', '--quiet', '-p', 'agentsam-machine-cli'], {
    cwd: join(ROOT, 'native/agentsam-machine'),
    stdio: 'inherit',
    env: { ...process.env, PATH: `${process.env.HOME}/.cargo/bin:${process.env.PATH}` },
  });
  const bin = join(ROOT, 'native/agentsam-machine/target/debug/agentsam-machine');
  return { command: bin, args: (port) => ['daemon-serve', '--listen', `127.0.0.1:${port}`] };
}

function buildPython() {
  return {
    command: process.env.PYTHON || 'python3',
    args: (port) => ['-m', 'agentsam_sdk.runtime.pty_daemon', '--listen', `127.0.0.1:${port}`],
    env: { PYTHONPATH: join(ROOT, 'python') },
  };
}

const IMPLEMENTATIONS = [
  { language: 'go', build: buildGo },
  { language: 'rust', build: buildRust },
  { language: 'python', build: buildPython },
];

async function freePort() {
  const { createServer } = await import('node:net');
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitForHealth(base, child, stderr) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`daemon exited early (${child.exitCode}): ${stderr()}`);
    try {
      const response = await fetch(`${base}/health`);
      if (response.ok) return response.json();
    } catch { /* not up yet */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`daemon did not answer /health: ${stderr()}`);
}

/** Real SQLite spine: checked-in migrations, account + instance + connection. */
function spineEnv(endpointUrl) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE accounts(id TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'active');
    CREATE TABLE tenants(id TEXT PRIMARY KEY);
    CREATE TABLE workspaces(id TEXT PRIMARY KEY,tenant_id TEXT,owner_tenant_id TEXT,default_tenant_id TEXT);
    CREATE TABLE cloud_provider_connections (
      id TEXT PRIMARY KEY,
      owner_account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
      ownership_mode TEXT NOT NULL CHECK(ownership_mode IN ('customer_managed','platform_managed'))
    );`);
  for (const migration of [
    '1405_local_studio_terminal_schema_alignment.sql',
    '1462_terminal_execution_tables_backfill.sql',
    '1463_terminal_sessions_daemon_link.sql',
  ]) {
    sqlite.exec(readFileSync(join(ROOT, 'apps/local-studio/backend/migrations', migration), 'utf8'));
  }
  sqlite.exec(`INSERT INTO accounts(id,status) VALUES ('acct-owner','active');`);
  sqlite.exec(`INSERT INTO terminal_instances(id,account_id,name,provider,substrate,status,hostname,capabilities_json)
    VALUES ('tinst_conf','acct-owner','conformance host','local','host','ready','localhost','{"pty.sessions":true,"pty.io":true}');`);
  sqlite.prepare(`INSERT INTO terminal_connections(id,account_id,instance_id,name,runtime_adapter,transport,endpoint_url,auth_mode,credential_ref,is_active,is_default)
    VALUES ('conn_conf','acct-owner','tinst_conf','conformance agentsamd','agentsamd','loopback_http',?,'connection_token','cred-conf',1,1)`)
    .run(endpointUrl);
  const db = {
    prepare: (sql) => {
      const stmt = sqlite.prepare(sql);
      return {
        bind: (...params) => ({
          first: () => stmt.get(...params) || null,
          all: () => ({ results: stmt.all(...params) }),
          run: () => { const info = stmt.run(...params); return { meta: { changes: Number(info.changes || 0) } }; },
        }),
        first: () => stmt.get() || null,
        all: () => ({ results: stmt.all() }),
        run: (...params) => { const info = stmt.run(...params); return { meta: { changes: Number(info.changes || 0) } }; },
      };
    },
  };
  return { env: { DB: db }, sqlite };
}

for (const impl of IMPLEMENTATIONS) {
  test(`pty spine conformance: ${impl.language} daemon populates terminal_sessions`, { skip: SKIP.has(impl.language) && `skipped via AGENTSAM_CONFORMANCE_SKIP` }, async (t) => {
    const built = impl.build();
    const home = mkdtempSync(join(WORK, `${impl.language}-home-`));
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    let stderrText = '';
    const child = spawn(built.command, built.args(port), {
      env: { ...process.env, ...(built.env || {}), AGENTSAM_HOME: home, SHELL: '/bin/sh' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stderr.on('data', (chunk) => { stderrText += chunk; });
    child.stdout.on('data', (chunk) => { stderrText += chunk; });
    t.after(() => { child.kill('SIGKILL'); });
    const health = await waitForHealth(base, child, () => stderrText);
    assert.equal(health.language, impl.language, 'health names its implementation truthfully');
    const capabilities = (await (await fetch(`${base}/v1/capabilities`)).json()).capabilities;
    for (const capability of FIXTURE.auth.capabilities_required_true) {
      assert.equal(capabilities?.[capability], true, `${impl.language} advertises ${capability}`);
    }
    const token = readFileSync(join(home, 'agentsamd.token'), 'utf8').trim();
    assert.match(token, /^[0-9a-f]{64}$/, 'pairing token file is 32-byte hex');

    // Unauthenticated requests are refused before any session exists.
    const unauthenticated = await fetch(`${base}/v1/pty/sessions`, { method: 'POST', body: '{}' });
    assert.equal(unauthenticated.status, 401);
    assert.equal((await unauthenticated.json()).error, 'auth_required');

    const { env, sqlite } = spineEnv(base);
    const options = { vaultResolveImpl: async () => ({ value: token, source: 'vault' }) };

    // A create the daemon rejects writes no row.
    await assert.rejects(
      createTerminalSession(env, 'acct-owner', { connection_id: 'conn_conf', cwd: join(WORK, 'no-such-dir') }, options),
      /daemon_session_rejected/,
    );
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM terminal_sessions').get().n, 0, 'rejected create writes no row');

    // Create through the Worker: the row is the account record of the
    // daemon session, populated from the daemon's own snapshot.
    const marker = `spine-${impl.language}-ok`;
    const { session, attach_token, daemon_session } = await createTerminalSession(
      env, 'acct-owner',
      { connection_id: 'conn_conf', cwd: WORK, cols: 100, rows: 30 },
      options,
    );
    assert.match(daemon_session.id, new RegExp(FIXTURE.session.id_pattern));
    for (const field of FIXTURE.session.required_fields) {
      assert.ok(field in daemon_session, `daemon session carries ${field}`);
    }
    assert.equal(daemon_session.state, 'running');
    assert.equal(daemon_session.cols, 100);
    assert.equal(daemon_session.rows, 30);
    assert.ok(!('exit_code' in daemon_session), 'exit_code appears only after exit');

    const row = sqlite.prepare('SELECT * FROM terminal_sessions WHERE id=?').get(session.id);
    assert.equal(row.status, 'active');
    assert.equal(row.daemon_session_id, daemon_session.id);
    assert.equal(row.shell, daemon_session.shell);
    assert.equal(row.cwd, daemon_session.cwd);
    assert.equal(row.cols, 100);
    assert.equal(row.rows, 30);
    assert.equal(row.account_id, 'acct-owner');
    assert.equal(row.connection_id, 'conn_conf');
    assert.ok(row.expires_at > Math.floor(Date.now() / 1000), 'row expires in the future');
    assert.notEqual(row.auth_token_hash, attach_token, 'raw attach token is never stored');
    assert.equal(row.auth_token_hash.length, 64);

    // Attach stamps the row; a wrong token is refused.
    const attached = await attachTerminalSession(env, 'acct-owner', session.id, attach_token, options);
    assert.equal(attached.daemon_session_id, daemon_session.id);
    await assert.rejects(
      attachTerminalSession(env, 'acct-owner', session.id, 'wrong-token', options),
      /terminal_session_forbidden/,
    );
    assert.ok(sqlite.prepare('SELECT last_attached_at FROM terminal_sessions WHERE id=?').get(session.id).last_attached_at > 0);

    // Input/output round-trip through the real shell, resolved by the
    // account session id to the daemon session id.
    await writeTerminalSessionInput(env, 'acct-owner', session.id, { data: `printf ${marker}`, enter: true }, options);
    let output = '';
    let offset = 0;
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && !output.includes(marker)) {
      const read = await readTerminalSessionOutput(env, 'acct-owner', session.id, { offset }, options);
      output += read.data || '';
      offset = read.next_offset ?? offset;
      if (!output.includes(marker)) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(output.includes(marker), `${impl.language} PTY output carried the marker, got: ${output.slice(-400)}`);

    // Close deletes the daemon session and closes the row.
    const closed = await closeTerminalSession(env, 'acct-owner', session.id, { reason: 'user_closed' }, options);
    assert.equal(closed.daemon_closed, true);
    const closedRow = sqlite.prepare('SELECT * FROM terminal_sessions WHERE id=?').get(session.id);
    assert.equal(closedRow.status, 'closed');
    assert.equal(closedRow.close_reason, 'user_closed');
    assert.ok(closedRow.closed_at > 0);
    const gone = await fetch(`${base}/v1/pty/sessions/${daemon_session.id}`, {
      headers: { 'X-Agentsamd-Token': token },
    });
    assert.equal(gone.status, 404, 'closed daemon session is gone, not kept as exited');
    assert.equal((await gone.json()).error, 'pty_session_not_found');
  });
}

test.after(() => rmSync(WORK, { recursive: true, force: true }));
