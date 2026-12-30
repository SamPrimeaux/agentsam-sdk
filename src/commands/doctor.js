/**
 * agentsam doctor — one dependable platform diagnostic.
 * Every section performs a real check; nothing reports healthy without evidence.
 * Exit 0 = all blocking checks pass, 2 = something needs repair.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveAccountAuthority } from '../lib/auth.js';
import { describeAccountSession, resolveAccountApiKey } from '../lib/account-session.js';
import { probeAgentsamd } from './runtime.js';

function clean(v) { return v == null ? '' : String(v).trim(); }
function writeLine(write, v = '') { write(`${v}\n`); }

async function checkRuntime(env) {
  const addr = clean(env.AGENTSAMD_LISTEN || '127.0.0.1:18765');
  const url = addr.startsWith('http') ? addr + '/health' : 'http://' + addr + '/health';
  const probe = await probeAgentsamd({ env });
  const body = probe.body || {};
  return {
    ok: probe.ok,
    endpoint: url,
    detail: probe.ok ? (body.status || body.version || 'responded') : (probe.error || body.error || 'runtime_unavailable'),
  };
}

function checkAgentsamdBinary(home, env) {
  const candidates = [
    env.AGENTSAMD_PATH,
    path.join(home, '.agentsam', 'bin', 'agentsamd'),
    path.join(home, '.local', 'bin', 'agentsamd'),
  ].filter(Boolean);
  for (const p of candidates) {
    try { if (fs.existsSync(p)) return { ok: true, path: p }; } catch { /* ignore */ }
  }
  return { ok: false, path: null };
}

export async function runDoctor(argv = [], options = {}) {
  const write = options.write || ((v) => process.stdout.write(v));
  const json = argv.includes('--json');
  const verbose = argv.includes('--verbose');
  const env = options.env || process.env;
  const home = options.home || os.homedir();

  if (argv.includes('--help') || argv.includes('-h')) {
    writeLine(write, '  AgentSam · doctor\n\n    agentsam doctor [--json] [--verbose]     full platform diagnosis with next actions\n    agentsam doctor --catalog                 offline toolchain check only\n');
    return 0;
  }
  if (argv.includes('--catalog')) {
    const { runCatalogDoctor } = await import('./catalog-doctor.js');
    return runCatalogDoctor(argv.filter((a) => a !== '--catalog'));
  }

  const sections = [];

  // CLI + config
  sections.push({ id: 'cli', label: 'CLI', ok: true, detail: 'binary running', next: null });

  // Auth — real resolution, no secrets
  let authOk = false; let authNext = 'Run: agentsam login'; let authDetail = 'no credential';
  let authSource = null;
  try {
    const authority = await resolveAccountAuthority({ env, home });
    authSource = authority.source || null;
    if (authority.value) { authOk = true; authDetail = `${authority.kind} via ${authority.source}`; authNext = null; }
    else {
      authDetail = authority.error || authority.fallback_error || 'no credential resolved';
      authNext = /expired|refresh/i.test(authDetail) ? 'Run: agentsam login' : (authority.fallback_error ? 'Check: agentsam auth inspect' : 'Run: agentsam login');
    }
  } catch (e) { authDetail = e?.message || String(e); }
  sections.push({ id: 'auth', label: 'Credential resolution', ok: authOk, state: 'unverified', detail: `${authDetail} (live authentication unverified)`, source: authSource, next: authNext });

  const sessionInfo = describeAccountSession({ env, home });
  const accountKey = resolveAccountApiKey({ env, home });
  sections.push({
    id: 'account', label: 'Account', ok: Boolean(sessionInfo.configured || accountKey.value),
    detail: sessionInfo.email || sessionInfo.account_id || (accountKey.value ? `API key configured · ${accountKey.source}; unverified` : 'no account resolved'),
    next: sessionInfo.configured || accountKey.value ? null : 'Run: agentsam login',
  });

  // Runtime
  const bin = checkAgentsamdBinary(home, env);
  sections.push({ id: 'runtime-binary', label: 'agentsamd installed', ok: bin.ok, detail: bin.path || 'not found in ~/.agentsam/bin', next: bin.ok ? null : 'Run: agentsam runtime install' });
  const probe = await checkRuntime(env);
  sections.push({ id: 'runtime-running', label: 'Daemon running', ok: probe.ok, detail: probe.ok ? `${probe.endpoint} (${probe.detail})` : `${probe.endpoint}: ${probe.detail}`, next: probe.ok ? null : 'Run: agentsam runtime start, then agentsam runtime doctor' });

  // Machine pairing (local non-authoritative cache only; never a competing registry)
  let machineOk = false; let machineDetail = 'no local pairing cache'; let machineNext = 'Run: agentsam runtime connect';
  try {
    const { readMachineConfig, listMachineConfigs } = await import('../remote-control/machine-connection.js');
    const cfg = readMachineConfig(home, env);
    const pairingCount = listMachineConfigs(home, env).length;
    if (cfg?.connectionId || cfg?.instanceId) { machineOk = true; machineDetail = `paired cache: ${cfg.instanceId || '?'} / ${cfg.connectionId || '?'}${pairingCount > 1 ? ` (${pairingCount} pairings on this computer)` : ''}`; machineNext = null; }
  } catch (e) { machineDetail = `pairing cache unreadable: ${e?.message || String(e)}`; }
  sections.push({ id: 'machine', label: 'Machine pairing', ok: machineOk, detail: machineDetail, next: machineNext });

  // These are separate authorities with their own explicit live checks.
  // Config presence or local daemon health is never remote execution proof.
  const tunnelHint = Boolean(clean(env.CLOUDFLARE_TUNNEL_TOKEN || env.TUNNEL_URL));
  sections.push({
    id: 'remote', label: 'Remote access', ok: false, state: 'unverified',
    detail: tunnelHint ? 'tunnel configuration present; endpoint not verified' :
      probe.ok ? 'local daemon reachable; remote endpoint not verified' : 'daemon unreachable; remote not verified',
    next: 'Run: agentsam remote doctor',
  });
  sections.push({ id: 'mcp', label: 'MCP', ok: false, state: 'unverified',
    detail: 'not checked by this command', next: 'Run: agentsam mcp doctor' });

  const blocking = sections.filter((s) => ['auth', 'runtime-running'].includes(s.id) && !s.ok);
  const overallOk = blocking.length === 0;
  const failed = sections.filter((s) => !s.ok && s.state !== 'unverified');
  const unverified = sections.filter((s) => s.state === 'unverified');
  const recommended = failed.length ? (failed[0].next || `Repair ${failed[0].label}`) :
    unverified.length ? `Local checks passed. ${unverified[0].next} for live verification.` : 'All blocking checks pass.';

  const report = {
    schema: 'agentsam.doctor.v1',
    ok: overallOk,
    sections: sections.map((s) => ({ id: s.id, label: s.label, ok: s.ok, state: s.state || (s.ok ? 'passed' : 'failed'), detail: s.detail, ...(s.source ? { source: s.source } : {}), ...(s.next ? { next: s.next } : {}) })),
    failed: failed.map((s) => s.id),
    unverified: unverified.map((s) => s.id),
    recommended_action: recommended,
  };

  if (json) {
    writeLine(write, JSON.stringify(report, null, 2));
  } else {
    writeLine(write, '');
    writeLine(write, '  AgentSam System Diagnostics');
    writeLine(write, '');
    const groups = [['CLI', ['cli']], ['Authentication', ['auth', 'account']], ['Runtime', ['runtime-binary', 'runtime-running']], ['Machine', ['machine']], ['Remote access', ['remote']], ['MCP', ['mcp']]];
    for (const [group, ids] of groups) {
      writeLine(write, `  ${group}`);
      for (const id of ids) {
        const s = sections.find((x) => x.id === id);
        if (s) writeLine(write, `    ${s.state === 'unverified' ? '○' : s.ok ? '✓' : '✗'} ${s.label} — ${s.detail}`);
      }
      writeLine(write, '');
    }
    writeLine(write, `  Recommended action: ${recommended}`);
    if (verbose) {
      writeLine(write, '');
      for (const s of sections) if (!s.ok && s.next) writeLine(write, `  ${s.id}: ${s.next}`);
    }
    writeLine(write, '');
  }
  return overallOk ? 0 : 2;
}
