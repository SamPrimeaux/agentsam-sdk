/**
 * AgentSam runtime setup: one portable native daemon, one account-owned
 * machine/connection lifecycle, one GOAP execution receipt. Provider-specific
 * VM/container/sandbox provisioning belongs to connected plugins, not this CLI.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { planGoap, GOAP_ENGINE } from '../../sam/planning/goap.js';
import {
  RUNTIME_PROTOCOL_SCHEMA,
  RUNTIME_ADAPTERS,
  RUNTIME_TRANSPORTS,
  capabilitiesSatisfy,
} from '../../../packages/runtime-protocol/src/index.js';
import { discoverEnvironment } from './discover.js';

export const RUNTIME_SETUP_SCHEMA = 'agentsam.runtime-setup.v1';

/** The same agentsamd binary runs on a workstation, server, VM, or container. */
export const RUNTIME_PROFILES = Object.freeze([
  {
    id: 'native_host',
    label: 'Native Host Runtime',
    description: 'Install and pair agentsamd on the machine where this command runs. The target may be a workstation, server, VM, or already-provisioned container; its provider is managed separately.',
    provider: 'agentsam',
    substrate: 'host',
    lifecycle: 'persistent',
    runtime_adapter: 'agentsamd',
    transport: 'loopback_http',
    required_capabilities: { exec: true, pty: true, filesystem: true, process: true },
    utility: 100,
  },
]);

/** Compatibility aliases only; new receipts and help use native_host. */
export const RUNTIME_PROFILE_ALIASES = Object.freeze({
  my_computer: 'native_host',
});

function clean(value) {
  return value == null ? '' : String(value).trim();
}

export function agentsamHomeDir(home = os.homedir(), env = process.env) {
  const override = String(env?.AGENTSAM_HOME || '').trim();
  return override ? path.resolve(override) : path.join(home, '.agentsam');
}

export function preferredAgentsamdPath(home = os.homedir(), env = process.env, platform = process.platform) {
  const executable = platform === 'win32' ? 'agentsamd.exe' : 'agentsamd';
  const bin = env.AGENTSAM_HOME || platform === 'win32' ? path.join(agentsamHomeDir(home, env), 'bin') : path.join(home, '.local', 'bin');
  return path.join(bin, executable);
}

export function legacyAgentsamdPath(home = os.homedir(), env = process.env, platform = process.platform) {
  return path.join(agentsamHomeDir(home, env), 'bin', platform === 'win32' ? 'agentsamd.exe' : 'agentsamd');
}

export function installedAgentsamdPath(home = os.homedir(), env = process.env) {
  const candidates = [preferredAgentsamdPath(home, env), legacyAgentsamdPath(home, env)];
  // A new pairing can reuse an installed daemon executable. Discovery and
  // startup must agree about it; otherwise setup silently upgrades a runtime
  // instead of reporting its actual capabilities. No credentials, service
  // records, or listeners are borrowed from the base home.
  if (env.AGENTSAM_RC_PROFILE) {
    const baseEnv = { ...env, AGENTSAM_HOME: env.AGENTSAM_RC_BASE_HOME || '' };
    candidates.push(preferredAgentsamdPath(home, baseEnv), legacyAgentsamdPath(home, baseEnv));
  }
  return candidates.find(file => fs.existsSync(file)) || null;
}

export function runtimeStateDir(home = os.homedir(), env = process.env) {
  return path.join(agentsamHomeDir(home, env), 'runtime');
}

export function ensureRuntimeStateDir(home = os.homedir(), env = process.env) {
  const dir = runtimeStateDir(home, env);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

async function whichBinary(bin) {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const execFileAsync = promisify(execFile);
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    const { stdout } = await execFileAsync(cmd, [bin], { timeout: 4000 });
    return String(stdout || '').trim().split(/\r?\n/)[0] || null;
  } catch {
    return null;
  }
}

/** Discover host facts only. It never chooses a database or cloud provider. */
export async function discoverRuntimeFacts(options = {}) {
  const env = await discoverEnvironment(options);
  const home = options.home || os.homedir();
  const stateDir = runtimeStateDir(home, options.env || process.env);
  const receiptPath = path.join(stateDir, 'latest.install-receipt.json');
  let prior = null;
  try {
    if (fs.existsSync(receiptPath)) prior = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
  } catch {
    prior = null;
  }

  const agentsamdBin = installedAgentsamdPath(home, options.env || process.env) || await whichBinary('agentsamd');

  return {
    schema: RUNTIME_SETUP_SCHEMA,
    discovered_at: new Date().toISOString(),
    protocol: RUNTIME_PROTOCOL_SCHEMA,
    host: {
      hostname: env.hostname,
      platform: env.platform,
      arch: env.arch,
      label: env.host_label,
    },
    tools: {
      docker: Boolean(env.tools?.docker),
      gcloud: Boolean(env.tools?.gcloud),
      wrangler: Boolean(env.tools?.wrangler),
      go: Boolean(await whichBinary('go')),
    },
    agentsamd: {
      binary: agentsamdBin,
      installed: Boolean(agentsamdBin),
      prior_receipt: prior?.product || prior?.profile_id || null,
    },
    available_capabilities: {
      exec: true,
      pty: env.platform !== 'win32',
      filesystem: true,
      process: true,
      git: Boolean(env.tools?.git),
      gpu: false,
      browser: false,
      gui: env.platform === 'darwin',
      ports: true,
      snapshot: false,
      persistent_filesystem: true,
    },
  };
}

function hardConstraintsOk(profile, facts) {
  const caps = capabilitiesSatisfy(profile.required_capabilities || {}, facts.available_capabilities || {});
  const missingTools = [];
  if (profile.runtime_adapter === 'agentsamd' && !facts.tools.go && !facts.agentsamd.installed) {
    missingTools.push('go_toolchain_or_existing_agentsamd_binary');
  }
  return {
    ok: caps.ok && missingTools.length === 0,
    missing_capabilities: caps.missing,
    missing_tools: missingTools,
  };
}

/** GOAP actions correspond to real API/runtime operations, not pretend steps. */
function goapCatalogFor() {
  return [
    {
      id: 'create_instance_record',
      cost: 1,
      preconditions: { has_plan: true },
      effects: { instance_planned: true },
    },
    {
      id: 'create_connection_record',
      cost: 1,
      preconditions: { instance_planned: true },
      effects: { connection_planned: true },
    },
    {
      id: 'configure_transport',
      cost: 1,
      preconditions: { connection_planned: true },
      effects: { transport_ready: true },
    },
    {
      id: 'enroll_runtime',
      cost: 1,
      preconditions: { transport_ready: true },
      effects: { enrolled: true },
    },
    {
      id: 'ensure_agentsamd_binary',
      cost: 2,
      preconditions: { need_agentsamd: true, has_agentsamd: false, enrolled: true },
      effects: { has_agentsamd: true },
    },
    {
      id: 'install_runtime_service',
      cost: 2,
      preconditions: { has_agentsamd: true, enrolled: true },
      effects: { runtime_service_installed: true },
    },
    {
      id: 'health_probe',
      cost: 1,
      preconditions: { enrolled: true, runtime_service_installed: true },
      effects: { healthy: true },
    },
  ];
}

function utilityScore(profile, facts, constraints) {
  let score = Number(profile.utility || 50);
  if (constraints.ok) score += 40;
  else score -= 30;
  if (facts.agentsamd.installed) score += 15;
  if (!constraints.ok) score -= constraints.missing_capabilities.length * 5;
  return score;
}

/** Rank the portable runtime profile and create its executable GOAP plan. */
export async function planRuntimeSetup(options = {}) {
  const facts = options.facts || (await discoverRuntimeFacts(options));
  const requested = clean(options.profileId || options.profile);
  const profileId = requested ? (RUNTIME_PROFILE_ALIASES[requested] || requested) : null;
  const profiles = profileId
    ? RUNTIME_PROFILES.filter((profile) => profile.id === profileId)
    : [...RUNTIME_PROFILES];

  const candidates = [];
  for (const profile of profiles) {
    const constraints = hardConstraintsOk(profile, facts);
    const initialState = {
      has_plan: true,
      need_agentsamd: true,
      has_agentsamd: Boolean(facts.agentsamd.installed),
      instance_planned: false,
      connection_planned: false,
      transport_ready: false,
      runtime_service_installed: false,
      enrolled: false,
      healthy: false,
    };
    const goap = planGoap({
      initialState,
      goal: { has_agentsamd: true, runtime_service_installed: true, enrolled: true, healthy: true },
      actions: goapCatalogFor(profile),
      maxExpansions: 200,
    });
    const score = utilityScore(profile, facts, constraints);
    candidates.push({
      profile,
      eligible: constraints.ok,
      constraints,
      utility: score,
      goap: {
        engine: goap.engine || GOAP_ENGINE,
        ok: goap.ok,
        status: goap.status,
        action_ids: goap.action_ids || [],
        total_cost: goap.total_cost || 0,
        error: goap.error || null,
      },
      target: {
        protocol: RUNTIME_PROTOCOL_SCHEMA,
        provider: profile.provider,
        substrate: options.substrate || profile.substrate,
        execution_lane: options.executionLane || 'local',
        lifecycle: profile.lifecycle,
        provider_product: profile.provider_product || null,
        runtime_adapter: profile.runtime_adapter,
        transport: profile.transport,
        auth_mode: 'connection_token',
      },
    });
  }

  candidates.sort((a, b) => {
    if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
    return b.utility - a.utility;
  });

  return {
    schema: RUNTIME_SETUP_SCHEMA,
    protocol: RUNTIME_PROTOCOL_SCHEMA,
    facts,
    candidates,
    recommended: candidates.find((candidate) => candidate.eligible) || candidates[0] || null,
    adapters: RUNTIME_ADAPTERS,
    transports: RUNTIME_TRANSPORTS,
  };
}

export function writeRuntimePlanReceipt(plan, home = os.homedir(), env = process.env) {
  const dir = ensureRuntimeStateDir(home, env);
  const file = path.join(dir, 'latest.plan.json');
  const body = { ...plan, written_at: new Date().toISOString() };
  fs.writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`);
  return file;
}

export function writeRuntimeInstallReceipt(receipt, home = os.homedir(), env = process.env) {
  const dir = ensureRuntimeStateDir(home, env);
  const file = path.join(dir, 'latest.install-receipt.json');
  const body = {
    schema: 'agentsam.runtime-install-receipt.v1',
    written_at: new Date().toISOString(),
    ...receipt,
  };
  fs.writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`);
  return file;
}

export function renderRuntimePlan(plan) {
  const lines = [
    '',
    '  AgentSam · setup runtime',
    '  ────────────────────────────────────────',
    '',
    `  Host     ${plan.facts.host.label} · ${plan.facts.host.hostname} · ${plan.facts.host.platform}/${plan.facts.host.arch}`,
    `  Protocol ${plan.protocol}`,
    `  agentsamd ${plan.facts.agentsamd.installed ? `✓ ${plan.facts.agentsamd.binary}` : '○ not installed'}`,
    '',
    '  Runtime target (provider provisioning remains with connected plugins)',
    '',
  ];
  for (const candidate of plan.candidates) {
    const mark = candidate.eligible ? '✓' : '✕';
    lines.push(`  ${mark} ${candidate.profile.label}  ${candidate.target.runtime_adapter} · ${candidate.target.provider}/${candidate.target.substrate}`);
    if (!candidate.eligible) {
      if (candidate.constraints.missing_capabilities.length) lines.push(`      missing caps: ${candidate.constraints.missing_capabilities.join(', ')}`);
      if (candidate.constraints.missing_tools.length) lines.push(`      missing tools: ${candidate.constraints.missing_tools.join(', ')}`);
    } else if (candidate.goap.action_ids.length) {
      lines.push(`      plan: ${candidate.goap.action_ids.join(' → ')}`);
    }
  }
  lines.push('');
  if (plan.recommended) {
    lines.push(`  Recommended  ${plan.recommended.profile.label} (${plan.recommended.profile.id})`);
    lines.push(`  Next         agentsam setup runtime --profile ${plan.recommended.profile.id} --yes`);
    lines.push('  Requires     an AgentSam account session or AGENTSAM_API_KEY with terminal.manage');
    lines.push('               use --substrate host|vm|container|sandbox and --lane local|remote|sandbox for machine metadata');
  }
  lines.push('');
  return `${lines.join('\n')}\n`;
}
