#!/usr/bin/env node
/**
 * Remote Control live acceptance.
 *
 * Runs the PACKED npm tarball, installed outside the monorepo, against:
 *   - the real agentsamd (built from apps/agentsam-go-worker/runtime), and
 *   - an HTTP Studio authority serving the real machine-pairing code over SQLite
 *     built from the real migrations (see studio-harness.mjs).
 * with an isolated HOME/AGENTSAM_HOME per scenario. Eight transcripts are written
 * to --out. Exit status is non-zero if any assertion fails.
 *
 * Not covered here, by construction: the browser OAuth sign-in (a session id is
 * seeded through the package's own session writer) and the deployed Cloudflare
 * Worker. See the report for the one founder-run live pass those need.
 *
 *   node test/acceptance/rc-acceptance.mjs [--out DIR] [--keep] [--tarball FILE]
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createStudio } from './studio-harness.mjs';
import { rotateMachineCredential, redeemMachineEnrollment, authenticateMachine } from '../../apps/local-studio/backend/worker/machine-pairing.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const argv = process.argv.slice(2);
const flag = (name, fallback = '') => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : fallback; };
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-acceptance-'));
const outDir = path.resolve(flag('--out', path.join(root, 'transcripts')));
fs.mkdirSync(outDir, { recursive: true });

const results = [];
const transcripts = [];
const secrets = new Set();
const strip = (text) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
function check(name, condition, detail = '') {
  results.push({ name, ok: Boolean(condition), detail: condition ? '' : String(detail).slice(0, 400) });
  process.stdout.write(`${condition ? '  PASS' : '  FAIL'}  ${name}${condition ? '' : `\n        ${String(detail).slice(0, 400)}`}\n`);
}
const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---- candidate: pack, install outside the monorepo -------------------------
function installCandidate() {
  const given = flag('--tarball');
  let tarball = given;
  if (!tarball) {
    const dest = path.join(root, 'pack');
    fs.mkdirSync(dest, { recursive: true });
    const out = execFileSync('npm', ['pack', '--pack-destination', dest], { cwd: path.join(repo, 'packages/agentsam-rc'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    tarball = path.join(dest, out.trim().split('\n').filter((line) => line.endsWith('.tgz')).pop());
  }
  const consumer = path.join(root, 'consumer');
  fs.mkdirSync(consumer, { recursive: true });
  fs.writeFileSync(path.join(consumer, 'package.json'), '{"name":"rc-consumer","private":true}\n');
  execFileSync('npm', ['install', '--no-audit', '--no-fund', '--silent', tarball], { cwd: consumer, stdio: 'pipe' });
  const pkgDir = path.join(consumer, 'node_modules/@inneranimalmedia/agentsam-rc');
  return { tarball, consumer, pkgDir, bin: path.join(consumer, 'node_modules/.bin/agentsam-rc') };
}

function buildDaemon() {
  if (process.env.AGENTSAMD_BIN) return process.env.AGENTSAMD_BIN;
  const out = path.join(root, 'build', 'agentsamd');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const go = fs.existsSync('/usr/local/go/bin/go') ? '/usr/local/go/bin/go' : 'go';
  execFileSync(go, ['build', '-o', out, './cmd/agentsamd'], { cwd: path.join(repo, 'apps/agentsam-go-worker/runtime'), env: { ...process.env, CGO_ENABLED: '0' }, stdio: 'pipe' });
  return out;
}

// The daemon a customer already has installed: built from the parent of the
// commit that introduced runtime.verify self-verification, so it genuinely
// predates the capability the CLI checks for. (The merge-base with
// origin/main is HEAD itself on main, which would build the current runtime.)
function buildPriorDaemon() {
  try {
    const findIntroduced = () => execFileSync('git', ['log', '--reverse', '--format=%H', '-S', 'runtime.verify', '--', 'apps/agentsam-go-worker/runtime'], { cwd: repo, encoding: 'utf8' }).trim().split('\n').filter(Boolean)[0];
    // Shallow CI checkouts have no history to search (and -S reports the
    // shallow boundary commit itself); deepen in place first. Checkout
    // persists credentials, so the fetch is authenticated.
    const shallow = execFileSync('git', ['rev-parse', '--is-shallow-repository'], { cwd: repo, encoding: 'utf8' }).trim() === 'true';
    if (shallow) {
      try { execFileSync('git', ['fetch', '--unshallow', 'origin'], { cwd: repo, stdio: 'pipe' }); } catch { /* reported below */ }
    }
    const introduced = findIntroduced();
    if (!introduced) throw new Error('runtime.verify introduction commit not found (full history required)');
    const base = execFileSync('git', ['rev-parse', `${introduced}^`], { cwd: repo, encoding: 'utf8' }).trim();
    const dir = path.join(root, 'prior-src'); fs.mkdirSync(dir, { recursive: true });
    execFileSync('sh', ['-c', `git archive ${base} apps/agentsam-go-worker/runtime | tar -x -C ${JSON.stringify(dir)}`], { cwd: repo });
    const out = path.join(root, 'build', 'agentsamd-prior');
    const go = fs.existsSync('/usr/local/go/bin/go') ? '/usr/local/go/bin/go' : 'go';
    execFileSync(go, ['build', '-o', out, './cmd/agentsamd'], { cwd: path.join(dir, 'apps/agentsam-go-worker/runtime'), env: { ...process.env, CGO_ENABLED: '0' }, stdio: 'pipe' });
    return { bin: out, base };
  } catch (error) { return { bin: null, reason: String(error.message || error).slice(0, 200) }; }
}

// ---- an isolated computer ---------------------------------------------------
async function newComputer(name, { daemonBin, studioOrigin, session }) {
  const home = path.join(root, `computer-${name}`);
  const state = path.join(home, '.agentsam');
  fs.mkdirSync(path.join(state, 'bin'), { recursive: true });
  fs.copyFileSync(daemonBin, path.join(state, 'bin', 'agentsamd'));
  fs.chmodSync(path.join(state, 'bin', 'agentsamd'), 0o755);
  const port = await freePort();
  const env = {
    PATH: process.env.PATH, HOME: home, AGENTSAM_HOME: state, AGENTSAMD_LISTEN: `127.0.0.1:${port}`,
    TERM: 'xterm-256color', LANG: 'C.UTF-8',
  };
  return { name, home, state, port, env, get daemon() { return `http://127.0.0.1:${profileFor(this)?.port || port}`; }, studioOrigin, session };
}

async function seedSession(computer, candidate) {
  const mod = await import(pathToFileURL(path.join(candidate.pkgDir, 'dist/src/lib/account-session.js')).href);
  mod.saveAccountSession({ session_id: computer.session, host_origin: computer.studioOrigin }, { home: computer.home, env: {} });
}

// The packed RC now allocates an account/device-scoped daemon and token.
// Resolve that profile dynamically, including before the first hosted call.
function profileFor(c) {
  const root = path.join(c.state, 'remote-controller', 'profiles');
  try {
    const profiles = fs.readdirSync(root).filter(name => /^[a-f0-9]{24}$/.test(name)).map(name => {
      const dir = path.join(root, name);
      try { return { ...JSON.parse(fs.readFileSync(path.join(dir, 'profile.json'), 'utf8')), dir }; } catch { return null; }
    }).filter(Boolean);
    const paired = profiles.filter(p => fs.existsSync(path.join(p.dir, 'machine.json')));
    if (paired.length > 1) throw new Error('fixture expected one active pairing');
    return paired[0] || (profiles.length === 1 ? profiles[0] : null);
  } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
const profileState = c => profileFor(c)?.dir || c.state;
const machineJson = (c) => { try { return JSON.parse(fs.readFileSync(path.join(profileState(c), 'machine.json'), 'utf8')); } catch { return null; } };
const runtimeToken = (c) => { try { return fs.readFileSync(path.join(profileState(c), 'agentsamd.token'), 'utf8').trim(); } catch { return ''; } };
function rememberSecrets(c) {
  const cfg = machineJson(c); if (cfg?.credential) secrets.add(cfg.credential);
  const token = runtimeToken(c); if (token) secrets.add(token);
}

// ---- run the packed CLI on a real terminal -----------------------------------
let ordinal = 0;
async function cli(label, computer, candidate, args, { answers = [], timeout = 120, title = null } = {}) {
  const started = Date.now();
  // Asynchronous on purpose: the Studio authority lives in this process and must keep serving.
  const result = await new Promise((resolve) => {
    const child = spawn('python3', ['-I', path.join(repo, 'test/acceptance/pty_run.py'), '--timeout', String(timeout), '--answers', JSON.stringify(answers), '--', process.execPath, candidate.bin, 'remote', ...args], { env: computer.env, cwd: os.tmpdir(), stdio: ['ignore', 'pipe', 'pipe'] });
    const out = []; const err = [];
    child.stdout.on('data', (d) => out.push(d)); child.stderr.on('data', (d) => err.push(d));
    child.on('close', (status) => resolve({ status, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') }));
  });
  const raw = result.stdout || '';
  const text = strip(raw);
  rememberSecrets(computer);
  const header = `$ HOME=<isolated> agentsam-rc remote ${args.map((arg, i) => args[i-1] === '--pair-code' ? '[redacted]' : arg).join(' ')}   # packed candidate installed from the branch tarball`.trimEnd();
  transcripts.push({ label, title, header, text, exit: result.status, seconds: ((Date.now() - started) / 1000).toFixed(1), raw });
  return { text, exit: result.status, raw };
}

function writeTranscript(file, title, notes, bodies) {
  const lines = [`# ${title}`, '', ...notes.map((n) => `- ${n}`), ''];
  for (const body of bodies) lines.push(`## ${body.label}`, '', '```', body.header, '', body.text.trimEnd(), '', `[exit ${body.exit} · ${body.seconds}s]`, '```', '');
  fs.writeFileSync(path.join(outDir, file), lines.join('\n'));
}

// ---- daemon / filesystem clients ---------------------------------------------
const api = async (c, route, { method = 'GET', body, token = runtimeToken(c) } = {}) => {
  const response = await fetch(`${c.daemon}${route}`, { method, headers: { 'X-Agentsamd-Token': token, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
  return { status: response.status, json: await response.json().catch(() => ({})) };
};
const health = async (c) => { try { return (await fetch(`${c.daemon}/health`, { signal: AbortSignal.timeout(2000) })).ok; } catch { return false; } };
const counts = (studio) => ({
  instances: studio.sqlite.prepare('SELECT COUNT(*) n FROM terminal_instances').get().n,
  connections: studio.sqlite.prepare('SELECT COUNT(*) n FROM terminal_connections').get().n,
  liveCredentials: studio.live(),
  allCredentials: studio.sqlite.prepare('SELECT COUNT(*) n FROM terminal_connection_credentials').get().n,
});
const mutations = (studio, from) => studio.requests.slice(from).filter((r) => /^(POST|DELETE|PATCH|PUT) \/api\/machines(?!\/report)/.test(r));

// =============================================================================
async function main() {
  process.stdout.write(`Remote Control live acceptance · working in ${root}\n\n`);
  const candidate = installCandidate();
  const daemonBin = buildDaemon();
  const version = JSON.parse(fs.readFileSync(path.join(candidate.pkgDir, 'package.json'), 'utf8')).version;
  process.stdout.write(`Candidate ${path.basename(candidate.tarball)} (${version}) · agentsamd ${daemonBin}\n\n`);

  // Tarball verification -------------------------------------------------------
  process.stdout.write('Tarball\n');
  const listing = execFileSync('tar', ['-tzf', candidate.tarball], { encoding: 'utf8' }).split('\n').filter(Boolean);
  check('tarball ships bin and dist only (plus manifest/readme/license)', listing.every((f) => /^package\/(bin\/|dist\/|package\.json$|README\.md$|LICENSE$)/.test(f)), listing.filter((f) => !/^package\/(bin\/|dist\/|package\.json$|README\.md$|LICENSE$)/.test(f)).join(', '));
  for (const needed of ['dist/src/commands/remote.js', 'dist/src/remote-control/readiness.js', 'dist/src/remote-control/recovery-lock.js', 'dist/src/remote-control/remote-boot.js', 'dist/src/remote-control/presentation.js']) {
    check(`tarball contains ${needed}`, listing.includes(`package/${needed}`));
  }
  check('tarball carries no env files, secrets or test fixtures', !listing.some((f) => /\.env|secret|\.pem|fixture|\.test\./i.test(f)), listing.filter((f) => /\.env|secret|\.pem|fixture|\.test\./i.test(f)).join(', '));
  const version1 = spawnSync(process.execPath, [candidate.bin, '--version'], { cwd: os.tmpdir(), encoding: 'utf8' });
  check('installed outside the monorepo: bin runs and reports the packed version', version1.status === 0 && version1.stdout.trim() === version, version1.stderr);
  const unresolved = [];
  for (const file of listing.filter((f) => f.endsWith('.js'))) {
    const source = fs.readFileSync(path.join(candidate.pkgDir, file.replace(/^package\//, '')), 'utf8');
    for (const match of source.matchAll(/(?:from|import\()\s*['"](\.[^'"]+)['"]/g)) {
      const target = path.resolve(path.dirname(path.join(candidate.pkgDir, file.replace(/^package\//, ''))), match[1]);
      if (!fs.existsSync(target)) unresolved.push(`${file} → ${match[1]}`);
    }
  }
  check('every relative import in the tarball resolves inside the package', unresolved.length === 0, unresolved.slice(0, 5).join('; '));

  const studio = createStudio();
  await studio.listen();
  const world = { daemonBin, studioOrigin: studio.origin };
  const A = await newComputer('a', { ...world, session: 'sess-a' });
  await seedSession(A, candidate);
  // Each computer registers its own public address (--via url). The address is the external tunnel;
  // the harness maps it to that computer's real daemon, and the hosted Worker code does the rest.
  const publicAddress = (c) => `https://${c.name}.accept.example.test`;
  const serverFor = (c) => { studio.tunnels.set(`${c.name}.accept.example.test`, () => c.daemon); return ['--server', studio.origin, '--via', 'url', '--address', publicAddress(c)]; };
  const server = serverFor(A);

  // ---- 1. new enrollment -------------------------------------------------------
  process.stdout.write('\n1. New enrollment\n');
  let mark = studio.requests.length;
  const t1 = await cli('first run', A, candidate, server, { answers: [['Allow AgentSam to connect to', 'y'], ['Where will you use this machine from', '\r']], timeout: 180 });
  const c1 = counts(studio);
  const cfg1 = machineJson(A);
  check('exit 0', t1.exit === 0, t1.text.slice(-600));
  check('compact AgentSam banner is shown', /AgentSam/.test(t1.text) && /Remote Control/.test(t1.text) && /\x1b\[38;2;/.test(t1.raw));
  check('reports the restored account session', /Signed in — Acceptance A · session restored/.test(t1.text));
  check('reports a new device, not a recognized one', /New device/.test(t1.text) && !/Device recognized/.test(t1.text));
  check('first enrollment asks for consent (and was answered)', /Allow AgentSam to connect to/.test(t1.text));
  check('presence confirmed by the server', /Presence confirmed/.test(t1.text));
  check('local execution, credential acceptance and HOSTED remote execution are each verified', /Local execution verified — a real command ran on this computer/.test(t1.text) && /AgentSam accepts this computer/.test(t1.text) && /Remote execution verified — AgentSam ran a command on this computer through the hosted path/.test(t1.text));
  check('summary shows device id, name, account, version and next steps', /Device\s+\S+/.test(t1.text) && /Device ID\s+tinst_/.test(t1.text) && /Account\s+Acceptance A/.test(t1.text) && new RegExp(`Version\\s+agentsam-rc ${version.replace(/\./g, '\\.')}`).test(t1.text) && /Next/.test(t1.text) && /Ctrl\+C to disconnect/.test(t1.text));
  check('server holds exactly one device, one connection, one live credential', c1.instances === 1 && c1.connections === 1 && c1.liveCredentials === 1, JSON.stringify(c1));
  check('local pairing state exists with private file modes', Boolean(cfg1?.credential) && (fs.statSync(path.join(profileState(A), 'machine.json')).mode & 0o077) === 0 && (fs.statSync(path.join(profileState(A), 'agentsamd.token')).mode & 0o077) === 0);
  check('daemon is running and rejects a wrong token', (await health(A)) && (await api(A, '/v1/exec', { method: 'POST', body: { command: 'true' }, token: 'f'.repeat(64) })).status === 401);
  writeTranscript('01-new-enrollment.md', 'Transcript 1 — new enrollment', ['Candidate: packed tarball installed outside the repository', 'Computer: isolated HOME and AGENTSAM_HOME; real agentsamd; account session seeded with the package\'s own session writer', `Studio requests: ${studio.requests.slice(mark).join(' | ')}`, `Server state after: ${JSON.stringify(c1)}`], transcripts.filter((t) => t.label === 'first run'));
  const connectionId = cfg1?.connectionId; const instanceId = cfg1?.instanceId; const firstCredential = cfg1?.credential;

  // ---- 2. returning session restoration ---------------------------------------
  process.stdout.write('\n2. Returning customer: one command, nothing repeated\n');
  mark = studio.requests.length;
  const reruns = [];
  for (let i = 1; i <= 3; i += 1) reruns.push(await cli(`return ${i}`, A, candidate, ['--server', studio.origin], { timeout: 90 }));
  const c2 = counts(studio);
  check('three consecutive runs exit 0 with no scripted answers (no prompt appeared)', reruns.every((r) => r.exit === 0), reruns.map((r) => r.exit).join(','));
  check('each run restores the session and recognizes the device', reruns.every((r) => /session restored/.test(r.text) && /Device recognized/.test(r.text)));
  check('each run verifies the runtime credential and the transport choice is remembered', reruns.every((r) => /Runtime credential verified/.test(r.text) && /Restoring url for this paired device/.test(r.text)));
  check('no enrollment or consent prompt on any rerun', reruns.every((r) => !/Allow AgentSam to connect|Add as a new device|Where will you use/.test(r.text)));
  check('repeated startup issued nothing: zero enrollment/rotation/revoke calls', mutations(studio, mark).length === 0, mutations(studio, mark).join(' | '));
  check('still one device, one connection, one live credential, same credential row', c2.instances === 1 && c2.connections === 1 && c2.liveCredentials === 1 && c2.allCredentials === c1.allCredentials && machineJson(A).credential === firstCredential, JSON.stringify(c2));
  check('every run proves execution readiness', reruns.every((r) => /Remote execution verified/.test(r.text)));
  writeTranscript('02-returning-session-restoration.md', 'Transcript 2 — returning customer, session restoration', ['Same computer as transcript 1; three runs of the same single command; no answers scripted', `Mutating machine calls across all three runs: ${mutations(studio, mark).length}`, `Studio requests: ${studio.requests.slice(mark).join(' | ')}`], transcripts.filter((t) => t.label.startsWith('return ')));

  // ---- 3. credential drift -----------------------------------------------------
  process.stdout.write('\n3. Recovery after confirmed credential drift\n');
  const stale = machineJson(A).credential;
  // The credential is rotated elsewhere (another process, or an earlier recovery on another path).
  const rotation = await rotateMachineCredential(studio.env, 'acct-a', connectionId);
  await redeemMachineEnrollment(studio.env, { code: rotation.code });
  check('precondition: the server now refuses this computer\'s saved credential', (await authenticateMachine(studio.env, stale)) === null);
  mark = studio.requests.length;
  const t3 = await cli('drift recovery', A, candidate, server, { timeout: 180 });
  const cfg3 = machineJson(A);
  const c3 = counts(studio);
  check('exit 0', t3.exit === 0, t3.text.slice(-600));
  check('reports the rejected credential and the same-device renewal', /replaced elsewhere/.test(t3.text) && /Credential renewed — same device, same connection/.test(t3.text));
  check('same device and connection; credential replaced; exactly one live credential', cfg3?.connectionId === connectionId && cfg3?.instanceId === instanceId && cfg3?.credential !== stale && c3.liveCredentials === 1 && c3.connections === 1 && c3.instances === 1, JSON.stringify(c3));
  check('no new account, machine or connection was created (no POST /api/machines)', !studio.requests.slice(mark).some((r) => r.startsWith('POST /api/machines →')), studio.requests.slice(mark).join(' | '));
  check('recovered computer is ready to execute with the renewed pairing', /Remote execution verified/.test(t3.text) && /Presence confirmed/.test(t3.text));
  writeTranscript('03-drift-recovery.md', 'Transcript 3 — recovery after confirmed credential drift', ['Server-side rotation was performed with the real rotate/redeem functions to make this computer\'s saved credential stale', `Studio requests during recovery: ${studio.requests.slice(mark).join(' | ')}`, `Server state after: ${JSON.stringify(c3)}`], transcripts.filter((t) => t.label === 'drift recovery'));

  // ---- 4. remote terminal and persistent shell -------------------------------
  process.stdout.write('\n4. Remote terminal and persistent shell (agentsamd execution surface)\n');
  const body4 = [];
  const marker = crypto.randomBytes(4).toString('hex');
  const exec1 = await api(A, '/v1/exec', { method: 'POST', body: { command: '/bin/sh', args: ['-c', `echo hello-${marker} && uname -s && exit 3`] } });
  check('one-shot command returns stdout and the true exit code', exec1.json.stdout?.includes(`hello-${marker}`) && exec1.json.exit_code === 3 && exec1.json.ok === false, JSON.stringify(exec1.json).slice(0, 300));
  const created = await api(A, '/v1/pty/sessions', { method: 'POST', body: { cwd: os.tmpdir(), cols: 100, rows: 30 } });
  const sid = created.json.session?.id;
  check('persistent shell session starts', created.status === 201 && /^pty_/.test(sid || ''), JSON.stringify(created.json));
  let offset = 0; let seen = '';
  const workdir = path.join(fs.realpathSync(os.tmpdir()), `rc-acc-${marker}`);
  const waitFor = async (needle) => {
    for (let i = 0; i < 40 && !seen.includes(needle); i += 1) {
      await sleep(120);
      const out = await api(A, `/v1/pty/sessions/${sid}/output?offset=${offset}`);
      offset = out.json.next_offset ?? offset;
      seen += out.json.data || '';
    }
  };
  const input = (data) => api(A, `/v1/pty/sessions/${sid}/input`, { method: 'POST', body: { data, enter: true } });
  // Two separate inputs: the second only succeeds if the first one's shell state survived.
  await input(`export AS_STATE=kept-${marker}; mkdir -p '${workdir}' && cd '${workdir}'`);
  await input('echo "state=$AS_STATE cwd=$(pwd)"');
  await waitFor(`state=kept-${marker} cwd=${workdir}`);
  check('shell state (env var and working directory) persists across separate inputs', seen.includes(`state=kept-${marker} cwd=${workdir}`), seen.slice(-300));
  const listed = await api(A, '/v1/pty/sessions');
  check('session is listed as running and attachable later', listed.json.sessions?.some((s) => s.id === sid && s.state === 'running'));
  await api(A, `/v1/pty/sessions/${sid}`, { method: 'DELETE' });
  check('session closes cleanly', (await api(A, `/v1/pty/sessions/${sid}`)).status === 404);
  fs.rmSync(workdir, { recursive: true, force: true });
  const unauth = await api(A, '/v1/pty/sessions', { token: '' });
  check('the execution surface refuses an unauthenticated caller', unauth.status === 401);
  body4.push({ label: 'daemon API', header: `agentsamd ${A.daemon} (runtime token supplied as header; never printed)`, text: [`POST /v1/exec  /bin/sh -c "echo hello-${marker} && uname -s && exit 3"`, JSON.stringify({ ok: exec1.json.ok, exit_code: exec1.json.exit_code, stdout: exec1.json.stdout }), '', `POST /v1/pty/sessions → ${created.status} ${sid}`, 'PTY output (tail):', ...seen.split('\n').slice(-12), '', `GET /v1/pty/sessions → ${JSON.stringify(listed.json.sessions?.map((s) => ({ id: s.id, state: s.state })))}`, `no token → ${unauth.status}`].join('\n'), exit: 0, seconds: '—' });
  writeTranscript('04-remote-terminal-persistent-shell.md', 'Transcript 4 — remote terminal and persistent shell', ['Executed through the real agentsamd the RC CLI started in transcript 1, using its runtime token', 'Reaching the daemon through the hosted Worker relay needs the deployed Worker and is not exercised here'], body4);

  // ---- 5. remote filesystem ----------------------------------------------------
  process.stdout.write('\n5. Remote filesystem operations\n');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-fs-'));
  const fsCall = (route, opts) => api(A, `/v1/fs/${route}`, opts);
  const out5 = [];
  const step = async (label, promise, ok) => { const r = await promise; out5.push(`${label} → ${r.status} ${JSON.stringify(r.json).slice(0, 160)}`); check(label, ok(r), JSON.stringify(r.json).slice(0, 300)); return r; };
  await step('mkdir -p', fsCall('mkdir', { method: 'POST', body: { path: 'project/src', base, recursive: true } }), (r) => r.status === 201);
  const created5 = await step('create file', fsCall('create', { method: 'POST', body: { path: 'project/src/app.txt', base, content: 'alpha\nbeta\n' } }), (r) => r.status === 201 || r.status === 200);
  const stat = await step('stat', fsCall(`stat?path=${encodeURIComponent(path.join(base, 'project/src/app.txt'))}`), (r) => r.status === 200 && r.json.entry?.bytes === 11);
  const sha = stat.json.entry?.content_hash || crypto.createHash('sha256').update('alpha\nbeta\n').digest('hex');
  await step('list', fsCall(`list?path=${encodeURIComponent(path.join(base, 'project/src'))}`), (r) => r.status === 200 && JSON.stringify(r.json).includes('app.txt'));
  await step('read', fsCall(`read?path=${encodeURIComponent(path.join(base, 'project/src/app.txt'))}`), (r) => r.status === 200 && JSON.stringify(r.json).includes('alpha'));
  await step('patch with expected hash', fsCall('patch', { method: 'PATCH', body: { path: 'project/src/app.txt', base, expected_sha256: sha, old_text: 'beta', new_text: 'gamma' } }), (r) => r.status === 200);
  check('patched bytes on disk', fs.readFileSync(path.join(base, 'project/src/app.txt'), 'utf8') === 'alpha\ngamma\n');
  await step('stale patch is refused (version conflict)', fsCall('patch', { method: 'PATCH', body: { path: 'project/src/app.txt', base, expected_sha256: sha, old_text: 'alpha', new_text: 'x' } }), (r) => r.status === 409);
  await step('write (overwrite)', fsCall('write', { method: 'PUT', body: { path: 'project/src/app.txt', base, content: 'final needle\n', overwrite: true } }), (r) => r.status === 200 || r.status === 201);
  await step('search content', fsCall(`search?path=${encodeURIComponent(base)}&q=needle&mode=content`), (r) => r.status === 200 && JSON.stringify(r.json).includes('app.txt'));
  await step('rename', fsCall('rename', { method: 'POST', body: { path: 'project/src/app.txt', new_path: 'project/src/main.txt', base } }), (r) => r.status === 200);
  check('renamed on disk', fs.existsSync(path.join(base, 'project/src/main.txt')) && !fs.existsSync(path.join(base, 'project/src/app.txt')));
  await step('remove directory (recursive)', fsCall('remove', { method: 'DELETE', body: { path: 'project', base, recursive: true } }), (r) => r.status === 200);
  check('removed on disk', !fs.existsSync(path.join(base, 'project')));
  await step('filesystem refuses an unauthenticated caller', fsCall('list?path=/tmp', { token: '' }), (r) => r.status === 401);
  fs.rmSync(base, { recursive: true, force: true });
  writeTranscript('05-remote-filesystem.md', 'Transcript 5 — remote filesystem operations', ['Real agentsamd /v1/fs/* surface, reached with the runtime token installed by transcript 1', 'A scratch directory under the temp dir; removed afterwards'], [{ label: 'daemon API', header: `agentsamd ${A.daemon} /v1/fs/*`, text: out5.join('\n'), exit: 0, seconds: '—' }]);

  // ---- 6. network interruption -------------------------------------------------
  process.stdout.write('\n6. Network interruption and reconnect\n');
  const credentialBefore = machineJson(A).credential;
  const liveBefore = counts(studio).liveCredentials;
  await studio.interrupt();
  mark = studio.requests.length;
  const down = await cli('during interruption', A, candidate, server, { timeout: 120 });
  const status6 = await cli('status during interruption', A, candidate, ['status'], { timeout: 60 });
  check('while the authority is unreachable: the failure is reported, never silent success', down.exit !== 0 && !/Remote execution verified/.test(down.text), `exit ${down.exit}\n${down.text.slice(-400)}`);
  check('local runtime is untouched and still serves commands', (await health(A)) && (await api(A, '/v1/exec', { method: 'POST', body: { command: '/bin/sh', args: ['-c', 'echo still-up'] } })).json.stdout?.includes('still-up'));
  check('status stays usable offline and reports the server check as unavailable', status6.exit === 0 && /Local runtime\s+running/.test(status6.text) && /unavailable/.test(status6.text), status6.text);
  check('interruption did not rotate or discard the credential', machineJson(A).credential === credentialBefore);
  // The local runtime owns its own readiness and works with no Studio at all.
  const verifyDown = await api(A, '/v1/runtime/invoke', { method: 'POST', body: { operation: 'runtime.verify', input: {} } });
  const vd = verifyDown.json.result || {};
  check('runtime.verify (authenticated, canonical) separates the layers with the Studio down: execution ok, connectivity unreachable', verifyDown.status === 200 && vd.liveness?.ok && vd.authentication?.ok && vd.execution?.ok === true && vd.connectivity?.state === 'unreachable' && vd.ready_local === true && !('ready_remote' in vd), JSON.stringify(vd));
  const verifyLocal = await api(A, '/v1/runtime/invoke', { method: 'POST', body: { operation: 'runtime.verify', input: { skip_connectivity: true } } });
  check('local-only verification never contacts the control plane and reports the machine ready', verifyLocal.json.result?.connectivity?.state === 'skipped' && verifyLocal.json.result?.ready_local === true, JSON.stringify(verifyLocal.json));
  check('runtime.verify refuses an unauthenticated caller and never returns a credential', (await api(A, '/v1/runtime/invoke', { method: 'POST', token: '', body: { operation: 'runtime.verify', input: {} } })).status === 401 && !JSON.stringify(verifyDown.json).includes(machineJson(A).credential));
  const downFs = await api(A, `/v1/fs/list?path=${encodeURIComponent(os.tmpdir())}`);
  const downPty = await api(A, '/v1/pty/sessions', { method: 'POST', body: { cwd: os.tmpdir(), cols: 100, rows: 30 } });
  if (downPty.json?.session?.id || downPty.json?.id) await api(A, `/v1/pty/sessions/${downPty.json.session?.id || downPty.json.id}`, { method: 'DELETE' });
  check('local filesystem and terminal keep working with the Studio down (no R2, no Worker)', downFs.status === 200 && downPty.status === 201, `fs ${downFs.status} pty ${downPty.status}`);
  await studio.resume();
  mark = studio.requests.length;
  const up = await cli('after reconnect', A, candidate, server, { timeout: 120 });
  check('after the network returns: one command reconnects', up.exit === 0 && /Runtime credential verified/.test(up.text) && /Remote execution verified/.test(up.text), up.text.slice(-500));
  const verifyUp = await api(A, '/v1/runtime/invoke', { method: 'POST', body: { operation: 'runtime.verify', input: {} } });
  check('after reconnect the runtime reports the credential accepted, and never claims remote readiness itself', verifyUp.json.result?.connectivity?.state === 'valid' && !('ready_remote' in (verifyUp.json.result || {})), JSON.stringify(verifyUp.json.result));
  check('reconnect reused the same credential: no rotation, no new records', machineJson(A).credential === credentialBefore && mutations(studio, mark).length === 0 && counts(studio).liveCredentials === liveBefore, mutations(studio, mark).join(' | '));
  writeTranscript('06-network-interruption-reconnect.md', 'Transcript 6 — network interruption and reconnect', ['The Studio authority is shut down (connections dropped), then restored on the same address', 'Credential is compared before and after: same value, no rotation, no new rows'], transcripts.filter((t) => ['during interruption', 'status during interruption', 'after reconnect'].includes(t.label)));

  // ---- 7. revocation and account isolation ---------------------------------------
  process.stdout.write('\n7. Credential revocation and account isolation\n');
  const asB = (route, method = 'GET', body) => fetch(`${studio.origin}${route}`, { method, headers: { authorization: 'Bearer sess-b', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => ({})) }));
  const listB = await asB('/api/machines');
  const rotB = await asB(`/api/machines/${connectionId}/rotate`, 'POST', {});
  const revB = await asB(`/api/machines/${connectionId}/revoke`, 'POST', {});
  check('another account cannot see this account\'s machine', listB.status === 200 && listB.json.machines.length === 0, JSON.stringify(listB.json));
  check('another account cannot rotate or revoke it (404, not found)', rotB.status === 404 && revB.status === 404, `${rotB.status} ${revB.status}`);
  check('this account\'s credential is unaffected by those attempts', counts(studio).liveCredentials === 1 && (await authenticateMachine(studio.env, machineJson(A).credential)) !== null);
  const bDevice = await newComputer('b', { ...world, session: 'sess-b' });
  await seedSession(bDevice, candidate);
  const tB = await cli('account B enrolls', bDevice, candidate, serverFor(bDevice), { answers: [['Allow AgentSam to connect to', 'y'], ['Where will you use this machine from', '\r']], timeout: 180 });
  const ownerOf = (id) => studio.sqlite.prepare('SELECT account_id FROM terminal_connections WHERE id=?').get(id)?.account_id;
  check('account B enrolls its own computer under account B', tB.exit === 0 && ownerOf(machineJson(bDevice)?.connectionId) === 'acct-b', tB.text.slice(-400));
  check('account A\'s device list does not include account B\'s computer', (await (await fetch(`${studio.origin}/api/machines`, { headers: { authorization: 'Bearer sess-a' } })).json()).machines.every((m) => m.instanceId !== machineJson(bDevice)?.instanceId));
  const staleCredential = machineJson(A).credential;
  const logout = await cli('logout (revoke)', A, candidate, ['--logout'], { timeout: 120 });
  check('logout revokes the device server-side and removes local credentials', logout.exit === 0 && /Logged out.*credentials.*removed/i.test(logout.text) && !machineJson(A) && counts(studio).liveCredentials === 1 /* only B's */, logout.text);
  check('the revoked credential is dead', (await authenticateMachine(studio.env, staleCredential)) === null);
  const autoRecover = await fetch(`${studio.origin}/api/machines/${connectionId}/rotate`, { method: 'POST', headers: { authorization: 'Bearer sess-a', 'content-type': 'application/json' }, body: JSON.stringify({ recover: true }) });
  check('automatic recovery cannot rotate a revoked device back to life (409/400 machine_connection_revoked)', autoRecover.status >= 400 && (await autoRecover.json()).error === 'machine_connection_revoked', `status ${autoRecover.status}`);
  check('account B\'s computer is unaffected by A\'s revocation', (await health(bDevice)) && (await authenticateMachine(studio.env, machineJson(bDevice).credential)) !== null);
  mark = studio.requests.length;
  // A revoked credential must not auto-recover. Account owner explicitly
  // issues a new one-time code for the same connection in Machines & Runtimes.
  const renewed = await fetch(`${studio.origin}/api/machines/${connectionId}/rotate`, { method: 'POST', headers: { authorization: 'Bearer sess-a', 'content-type': 'application/json' }, body: '{}' });
  const enrollment = await renewed.json();
  check('explicit account-authorized enrollment code can reconnect the revoked device', renewed.ok && Boolean(enrollment.code));
  if (!renewed.ok || !enrollment.code) throw new Error('fixture could not issue explicit enrollment');
  secrets.add(enrollment.code);
  const re = await cli('re-enroll after revocation', A, candidate, [...server, '--account', 'acct-a', '--instance-id', instanceId, '--connection', connectionId, '--pair-code', enrollment.code], { answers: [['Reconnect', 'y'], ['Where will you use this machine from', '\r']], timeout: 180 });
  check('after revocation the customer re-enrolls through a normal approval (a prompt was shown)', re.exit === 0 && /Reconnect/.test(re.text) && machineJson(A)?.connectionId === connectionId, re.text.slice(-500));
  check('the previously revoked credential stays dead after re-enrollment', (await authenticateMachine(studio.env, staleCredential)) === null && Boolean(machineJson(A)?.credential) && machineJson(A).credential !== staleCredential);
  writeTranscript('07-revocation-and-account-isolation.md', 'Transcript 7 — credential revocation and account isolation', ['Account B uses its own session on its own isolated computer', `Isolation probes from account B against account A's connection: list → ${listB.status} (${listB.json.machines?.length} machines), rotate → ${rotB.status}, revoke → ${revB.status}`], transcripts.filter((t) => ['account B enrolls', 'logout (revoke)', 're-enroll after revocation'].includes(t.label)));

  // ---- 7b. everything the computer can see is fine, but AgentSam cannot reach it ---------
  process.stdout.write('\n7b. Outbound works, inbound is broken: the failure that "connected" used to hide\n');
  const host = `${A.name}.accept.example.test`;
  studio.tunnels.delete(host);
  const broken = await cli('doctor while AgentSam cannot reach the computer', A, candidate, ['doctor'], { timeout: 120 });
  check('local execution and outbound credential acceptance still pass', /✓ Local execution verified/.test(broken.text) && /✓ AgentSam accepts this computer's credential/.test(broken.text), broken.text.slice(-500));
  check('remote execution is reported NOT verified, never ready, and the exit is non-zero', /✕ Remote execution NOT verified/.test(broken.text) && !/✓ Remote execution verified/.test(broken.text) && broken.exit !== 0, `exit ${broken.exit}\n${broken.text.slice(-500)}`);
  studio.tunnels.set(host, () => A.daemon);
  const mended = await cli('doctor after the address is reachable again', A, candidate, ['doctor'], { timeout: 120 });
  check('once AgentSam can reach the computer the same command verifies remote execution and exits 0', mended.exit === 0 && /✓ Remote execution verified — AgentSam ran a command on this computer through the hosted path/.test(mended.text), `exit ${mended.exit}\n${mended.text.slice(-500)}`);
  writeTranscript('09-inbound-broken-outbound-fine.md', 'Transcript 9 — outbound fine, inbound broken', ['The registered public address stops reaching the computer while the daemon, local execution and the outbound credential all stay healthy', 'The hosted path is the real Worker code (connection selection, vault credential retrieval, Runtime Protocol adapter); only the external tunnel is emulated', 'remote doctor must refuse to call this "ready", then pass when reachability returns'], transcripts.filter((t) => /doctor/.test(t.label)));

  // ---- 8. graceful shutdown ------------------------------------------------------
  process.stdout.write('\n8. Graceful shutdown without disturbing unrelated runtimes\n');
  const other = await newComputer('unrelated', { ...world, session: 'sess-b' });
  const unrelated = spawn(other.env.AGENTSAM_HOME + '/bin/agentsamd', ['--listen', other.env.AGENTSAMD_LISTEN.replace('127.0.0.1:', '127.0.0.1:')], { env: other.env, stdio: 'ignore', detached: true });
  unrelated.unref();
  const bystander = spawn('sleep', ['600'], { stdio: 'ignore', detached: true }); bystander.unref();
  await sleep(800);
  check('precondition: an unrelated agentsamd (other home, other port) and an unrelated process are running', (await health(other)) && (await health(A)) && process.kill(bystander.pid, 0));
  const stop1 = await cli('stop', A, candidate, ['stop'], { timeout: 60 });
  const stop2 = await cli('stop again', A, candidate, ['stop'], { timeout: 60 });
  check('stop ends this computer\'s runtime', stop1.exit === 0 && !(await health(A)), stop1.text);
  check('stop is idempotent: running it again succeeds and changes nothing', stop2.exit === 0 && !(await health(A)), stop2.text);
  check('the unrelated agentsamd is still serving', await health(other));
  check('the unrelated process is still alive', (() => { try { process.kill(bystander.pid, 0); return true; } catch { return false; } })());
  check('stopping did not revoke or alter the device pairing', Boolean(machineJson(A)?.credential) && (await authenticateMachine(studio.env, machineJson(A).credential)) !== null);
  const afterStop = await cli('status after stop', A, candidate, ['status'], { timeout: 60 });
  check('status afterwards reports the stopped runtime and the retained pairing', /Local runtime\s+stopped/.test(afterStop.text) && /Pairing\s+conn_/.test(afterStop.text), afterStop.text);
  const restart = await cli('start again', A, candidate, server, { timeout: 120 });
  check('one command brings it back with the same credential, no prompts', restart.exit === 0 && /Remote execution verified/.test(restart.text) && !/Allow AgentSam|Where will you use/.test(restart.text), restart.text.slice(-500));
  writeTranscript('08-graceful-shutdown.md', 'Transcript 8 — graceful, idempotent shutdown', ['A second, unrelated agentsamd (separate AGENTSAM_HOME and port) and an unrelated `sleep` process run throughout', 'They are checked after the stop and after the repeated stop'], transcripts.filter((t) => ['stop', 'stop again', 'status after stop', 'start again'].includes(t.label)));

  // ---- 8b. upgrade and rollback of an installed runtime ---------------------------
  process.stdout.write('\n8b. A customer with an older installed runtime: upgrade, then rollback\n');
  const prior = buildPriorDaemon();
  check('precondition: a runtime predating runtime.verify is available', Boolean(prior.bin), prior.reason || '');
  if (prior.bin) {
    const U = await newComputer('upgrade', { ...world, session: 'sess-a' });
    fs.copyFileSync(prior.bin, path.join(U.state, 'bin', 'agentsamd'));
    await seedSession(U, candidate);
    const uServer = serverFor(U);
    // Another computer already carries this hostname on the account, so the CLI offers existing vs new.
    const old1 = await cli('connect with the older runtime installed', U, candidate, uServer, { answers: [['Connect this computer', '\x1b[B\r'], ['Allow AgentSam to connect to', 'y'], ['Where will you use this machine from', '\r']], timeout: 180 });
    const credentialOld = machineJson(U)?.credential;
    check('the older runtime is paired, and the CLI says exactly what is missing instead of claiming readiness', Boolean(credentialOld) && old1.exit !== 0 && /remote upgrade-runtime/.test(old1.text) && !/✓ Remote execution verified/.test(old1.text), old1.text.slice(-600));
    const up = await cli('upgrade-runtime', U, candidate, ['upgrade-runtime'], { timeout: 240 });
    check('upgrade-runtime rebuilds the runtime from the package source and exits 0', up.exit === 0 && /Runtime updated/.test(up.text), up.text.slice(-600));
    const up2 = await cli('reconnect after the upgrade', U, candidate, uServer, { timeout: 180 });
    check('after the upgrade the same command verifies local, credential and hosted remote execution', up2.exit === 0 && /✓ Local execution verified/.test(up2.text) && /✓ Remote execution verified/.test(up2.text), up2.text.slice(-600));
    check('the upgrade did not re-enroll or rotate: same credential, one device, no prompt', machineJson(U)?.credential === credentialOld && !/Allow AgentSam to connect to/.test(up2.text) && counts(studio).liveCredentials >= 2);
    // Rollback: put the previous binary back. State on disk is compatible with it; nothing is rotated.
    await cli('stop before rollback', U, candidate, ['stop'], { timeout: 60 });
    fs.copyFileSync(prior.bin, path.join(profileState(U), 'bin', 'agentsamd'));
    const back = await cli('start with the previous runtime restored', U, candidate, uServer, { timeout: 180 });
    check('rollback: the previous runtime starts against the upgraded state and keeps the same credential', machineJson(U)?.credential === credentialOld && (await health(U)), back.text.slice(-500));
    check('rollback reports the outdated runtime honestly rather than claiming readiness', back.exit !== 0 && /remote upgrade-runtime/.test(back.text) && !/✓ Remote execution verified/.test(back.text), back.text.slice(-500));
    writeTranscript('10-runtime-upgrade-and-rollback.md', 'Transcript 10 — upgrade and rollback of an installed runtime', [`The computer starts with a runtime built from ${prior.base.slice(0, 12)} (the parent of the commit that introduced runtime.verify)`, 'The packed candidate is used for every command; the runtime is rebuilt from the Go source shipped inside the package', 'Rollback restores the previous binary over the upgraded state'], transcripts.filter((t) => /older runtime|upgrade-runtime|after the upgrade|before rollback|previous runtime/.test(t.label)));
    await cli('cleanup upgrade fixture', U, candidate, ['stop'], { timeout: 30 });
  }

  // ---- leak check across every transcript ----------------------------------------
  const leaked = [...secrets].filter((value) => value && transcripts.some((t) => t.text.includes(value) || t.raw.includes(value)));
  check(`no credential or token value (of ${secrets.size} collected) appears in any transcript`, leaked.length === 0, `${leaked.length} leaked`);

  // cleanup: only processes this run started
  for (const c of [A, bDevice]) try { await api(c, '/health'); } catch { /* ignore */ }
  try { process.kill(unrelated.pid); } catch { /* ignore */ }
  try { process.kill(bystander.pid); } catch { /* ignore */ }
  for (const c of [A, bDevice]) await cli('cleanup fixture', c, candidate, ['stop'], { timeout: 30 });
  await studio.close();

  const failed = results.filter((r) => !r.ok);
  fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify({ candidate: path.basename(candidate.tarball), version, passed: results.length - failed.length, failed: failed.length, results }, null, 2));
  process.stdout.write(`\n${results.length - failed.length}/${results.length} checks passed · transcripts in ${outDir}\n`);
  if (!argv.includes('--keep')) fs.rmSync(path.join(root, 'consumer'), { recursive: true, force: true });
  process.exit(failed.length ? 1 : 0);
}

main().catch((error) => { console.error(error); process.exit(2); });
