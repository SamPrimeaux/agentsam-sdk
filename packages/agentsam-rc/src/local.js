// stdio connection is the trust boundary: operations execute as the OS user
// who explicitly launches the plugin. No account, credential or daemon registry.
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { hostname, platform, arch } from 'node:os';
import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { RC_TOOLS } from './manifest.js';
import { createRcToolRegistrar } from './tools.js';
import { createFileAdapter, localPath, fault } from './files.js';
import { validateSuperbashInput, hashSuperbash, superbashReceipt } from './superbash.js';

const exec = promisify(execFile);
const CONNECTION_ID = 'local';
const LOCAL_TOOLS = RC_TOOLS.filter(t => !['agentsam_terminal_remote', 'agentsam_terminal_sandbox'].includes(t.name)
  && !(t.name === 'sam.superbash' && process.platform === 'win32'));
const MAX_BYTES = 1024 * 1024;
const MAX_JOBS = 32;
const MAX_SESSIONS = 32;
const signals = { term: 'SIGTERM', int: 'SIGINT', hup: 'SIGHUP', kill: 'SIGKILL' };
const boundedTimeoutMs = value => Number.isSafeInteger(value) && value > 0 ? Math.min(value, 7200000) : 1800000;
const localShell = () => process.platform === 'win32' ? 'cmd.exe' : '/bin/sh';

function localDefinition(tool) {
  let description = tool.description
    .replace(/this account's registered AgentSam machines and their agentsamd connections, runtime, platform and health/i, 'the local MCP connection and machine')
    .replace(/the account-selected local AgentSam machine/i, 'this local machine')
    .replace(/account-owned/g, 'local')
    .replace(/for this account/g, 'for this MCP process')
    .replace(/, remote or sandbox terminal tool as the current lane-specific interface/i, ' terminal tool')
    .replace(/ Full output is encrypted and retained for three days\./, ' Output is retained in this MCP process only, up to 1 MiB per stream.')
    .replace(/on a machine/gi, 'on this local machine');
  return { ...tool, description, required_scopes: [] };
}
function appendBounded(previous, next) {
  const remaining = MAX_BYTES - previous.length;
  return remaining > 0 ? Buffer.concat([previous, next.subarray(0, remaining)]) : previous;
}
function page(buffer, offset, limit, base = 0) {
  const start = Math.min(buffer.length, Math.max(0, offset == null ? buffer.length - limit : offset - base));
  const end = Math.min(start + limit, buffer.length);
  return { text: buffer.subarray(start, end).toString('utf8'), offset: start + base, next_offset: end + base,
    total_bytes: base + buffer.length, has_more: end < buffer.length, truncated_before_offset: base };
}
function stopGroup(child, signal) {
  try {
    if (process.platform !== 'win32') process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch { /* already exited */ }
}

export function createLocalAdapter({ cwd = process.cwd() } = {}) {
  const runFile = createFileAdapter();
  const jobs = new Map();
  const sessions = new Map();
  const connection = { id: CONNECTION_ID, connectionId: CONNECTION_ID, lane: 'local', execution_lane: 'local', hostname: hostname(), platform: platform(), arch: arch(), status: 'ready' };
  const list = async () => [connection];
  const getSession = id => {
    const record = sessions.get(id);
    if (!record) throw fault('session_not_found');
    return record;
  };
  const activeSession = id => {
    const record = getSession(id);
    if (record.state !== 'active') throw fault('session_closed');
    return record;
  };
  const describeSession = ({ terminal, buffer, base, ...record }) => record;
  async function runCommand(a) {
    if (jobs.size >= MAX_JOBS) {
      const done = [...jobs].find(([, job]) => job.done);
      if (!done) throw fault('local_job_limit_reached');
      jobs.delete(done[0]);
    }
    const job_id = 'local-job-' + randomUUID();
    const shell = localShell();
    const child = spawn(shell, process.platform === 'win32' ? ['/d', '/s', '/c', a.command] : ['-c', a.command], {
      cwd: a.cwd ? localPath(a.cwd) : cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32',
    });
    const job = { child, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), stdout_truncated: false, stderr_truncated: false, done: false };
    jobs.set(job_id, job);
    for (const stream of ['stdout', 'stderr']) child[stream].on('data', chunk => {
      if (job[stream].length + chunk.length > MAX_BYTES) job[stream + '_truncated'] = true;
      job[stream] = appendBounded(job[stream], chunk);
    });
    let timedOut = false;
    let force;
    const timeout = setTimeout(() => {
      timedOut = true;
      stopGroup(child, 'SIGTERM');
      force = setTimeout(() => stopGroup(child, 'SIGKILL'), 1000);
      force.unref();
    }, boundedTimeoutMs(a.timeout_ms));
    try {
      const outcome = await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('close', (exit_code, signal) => resolve({ exit_code, signal }));
      });
      return { job_id, ...outcome, timed_out: timedOut,
        stdout: job.stdout.toString('utf8'), stderr: job.stderr.toString('utf8'),
        stdout_truncated: job.stdout_truncated, stderr_truncated: job.stderr_truncated, output_available: true };
    } finally {
      clearTimeout(timeout); clearTimeout(force);
      job.done = true;
    }
  }
  async function startSession(a) {
    if (sessions.size >= MAX_SESSIONS) {
      const closed = [...sessions].find(([, s]) => s.state === 'closed');
      if (!closed) throw fault('local_session_limit_reached');
      sessions.delete(closed[0]);
    }
    const { spawn: spawnPty } = await import('@lydell/node-pty');
    const session_id = 'local-session-' + randomUUID();
    const shell = a.shell?.trim() || localShell();
    const directory = a.cwd ? localPath(a.cwd) : cwd;
    const cols = a.cols || 80;
    const rows = a.rows || 24;
    const terminal = spawnPty(shell, a.shell || process.platform === 'win32' ? [] : ['-i'], { name: 'xterm-256color', cols, rows, cwd: directory, env: process.env });
    const record = { session_id, state: 'active', cwd: directory, shell, cols, rows, pid: terminal.pid, created_at: new Date().toISOString(),
      terminal, buffer: Buffer.alloc(0), base: 0 };
    sessions.set(session_id, record);
    terminal.onData(data => {
      const joined = Buffer.concat([record.buffer, Buffer.from(data)]);
      const excess = Math.max(0, joined.length - MAX_BYTES);
      record.base += excess;
      record.buffer = joined.subarray(excess);
    });
    terminal.onExit(({ exitCode, signal }) => {
      record.state = 'closed'; record.exit_code = exitCode; record.signal = signal; record.exited_at = new Date().toISOString();
    });
    return describeSession(record);
  }
  async function processes(a = {}) {
    if (process.platform === 'win32') {
      const { stdout } = await exec('tasklist.exe', ['/FO', 'CSV', '/NH'], { timeout: 10000, maxBuffer: 4 * MAX_BYTES });
      return stdout.split(/\r?\n/).filter(Boolean).map(line => {
        const fields = [...line.matchAll(/"([^"]*)"/g)].map(m => m[1]);
        return { pid: Number(fields[1]), command: fields[0] };
      }).filter(p => p.pid && p.command).filter(p => !a.q || p.command.toLowerCase().includes(a.q.toLowerCase())).slice(0, a.limit || 500);
    }
    const { stdout } = await exec('ps', ['-axo', 'pid=,ppid=,comm='], { timeout: 10000, maxBuffer: 4 * MAX_BYTES });
    return stdout.split('\n').map(line => line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/)).filter(Boolean)
      .map(m => ({ pid: Number(m[1]), ppid: Number(m[2]), command: m[3] }))
      .filter(p => !a.q || p.command.toLowerCase().includes(a.q.toLowerCase())).slice(0, a.limit || 500);
  }

  async function execute({ mcpName: name, args: a, connectionId, approvalId }) {
    // No generated account authority or approval receipts for local stdio.
    if (approvalId) return { ok: false, error: 'local_approval_id_not_supported' };
    if (connectionId && connectionId !== CONNECTION_ID) return { ok: false, error: 'runtime_connection_not_found' };
    try {
      let result;
      if (name.startsWith('rc.fs.')) result = await runFile(name, a);
      else switch (name) {
        case 'rc.machines.list':
          result = { machines: [{ name: hostname(), platform: platform(), arch: arch(), status: 'ready', connections: [connection] }] };
          break;
        case 'agentsam_terminal_local':
          result = await runCommand(a); break;
        case 'sam.superbash': {
          const compiled = validateSuperbashInput(a);
          result = superbashReceipt({ ...await runCommand({ ...compiled, timeout_ms: a.timeout_ms }), connection_id: CONNECTION_ID }, await hashSuperbash(a.script));
          break;
        }
        case 'agentsam_terminal_output_get': {
          const job = jobs.get(a.job_id);
          if (!job) throw fault('terminal_job_not_found');
          const stream = a.stream || 'stdout';
          result = { job_id: a.job_id, stream, ...page(job[stream], a.offset ?? 0, a.limit || 4000), output_truncated: job[stream + '_truncated'], status: job.done ? 'completed' : 'running' };
          break;
        }
        case 'rc.session.start':
          result = await startSession(a); break;
        case 'rc.session.list':
          result = { sessions: [...sessions.values()].filter(s => !a.status || s.state === a.status).map(describeSession) }; break;
        case 'rc.session.input': {
          const record = activeSession(a.session_id);
          record.terminal.write(a.data + (a.enter ? '\r' : ''));
          result = { session_id: a.session_id, accepted: true }; break;
        }
        case 'rc.session.output': {
          const record = getSession(a.session_id);
          result = { session_id: a.session_id, state: record.state, ...page(record.buffer, a.offset, a.limit || 16000, record.base) };
          break;
        }
        case 'rc.session.signal':
        case 'rc.session.close': {
          const record = name === 'rc.session.close' ? getSession(a.session_id) : activeSession(a.session_id);
          if (record.state === 'active') record.terminal.kill(signals[a.signal || 'hup']);
          result = { session_id: a.session_id, signal_sent: record.state === 'active' }; break;
        }
        case 'rc.process.list': result = { processes: await processes(a) }; break;
        case 'rc.process.kill': {
          if (a.pid <= 1 || a.pid === process.pid || a.pid === process.ppid) throw fault('protected_process');
          // Query the exact PID, not a truncated list or command-line string.
          let command;
          if (process.platform === 'win32') {
            const { stdout } = await exec('tasklist.exe', ['/FI', 'PID eq ' + a.pid, '/FO', 'CSV', '/NH'], { timeout: 10000 });
            command = stdout.match(/^"([^"]+)","(\d+)"/)?.[1];
          } else command = (await exec('ps', ['-p', String(a.pid), '-o', 'comm='], { timeout: 10000 })).stdout.trim();
          if (!command) throw fault('process_not_found');
          if (/(^|[/\\])agentsamd(?:[.-]|$)/i.test(command)) throw fault('protected_process');
          process.kill(a.pid, signals[a.signal || 'term']);
          result = { pid: a.pid, signal: a.signal || 'term' }; break;
        }
        default: throw fault('unsupported_operation');
      }
      return { ok: true, result: { ...result, connection_id: CONNECTION_ID }, job_id: result.job_id };
    } catch (error) {
      return { ok: false, error: typeof error.code === 'string' ? error.code : 'local_operation_failed' };
    }
  }
  const close = async () => {
    for (const job of jobs.values()) if (!job.done) stopGroup(job.child, 'SIGKILL');
    for (const session of sessions.values()) if (session.state === 'active') {
      try { session.terminal.kill('SIGKILL'); } catch { /* already gone */ }
    }
  };
  return { list, execute, close };
}

export async function serveLocal({ version, cwd } = {}) {
  const local = createLocalAdapter({ cwd });
  const manifest = { name: 'agentsam-remote-control', version, tools: LOCAL_TOOLS.map(localDefinition) };
  const server = new McpServer({ name: manifest.name, version });
  const register = createRcToolRegistrar({
    runtime: { list: local.list }, machineTools: { execute: local.execute },
    localMode: true, boundedTimeoutMs,
    registerAuthorizedTool: (server, manifest, _principal, name, inputSchema, handler) => {
      const { title, description, annotations } = manifest.tools.find(tool => tool.name === name);
      return server.registerTool(name, { title, description, inputSchema, annotations }, handler);
    },
  });
  register(server, { manifest, principal: { kind: 'local' } });
  const transport = new StdioServerTransport();
  server.server.onclose = () => { void local.close(); };
  const shutdown = () => { void local.close().finally(() => process.exit(0)); };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  await server.connect(transport);
  return server;
}
