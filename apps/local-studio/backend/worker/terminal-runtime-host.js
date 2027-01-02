import { notifyDeviceConnected } from './device-notifications.js';
import { createRuntimeClient } from '../../../../packages/runtime-protocol/src/client.js';
import { ADAPTERS } from '../../../../packages/runtime-protocol/src/dispatch.js';
import { discoverAgentsamdOperations, readLiveDaemonReport } from '../../../../packages/runtime-protocol/src/adapters/agentsamd.js';
import { normalizeTerminalRuntime } from '../../../../packages/runtime-protocol/src/candidates.js';
import { isActiveConnection, isReadyConnection } from '../../../../packages/runtime-protocol/src/eligibility.js';
import { runtimeLane } from '../../../../packages/runtime-protocol/src/client.js';
import { RUNTIME_OPERATION_IDS, RUNTIME_PROVIDER_OPERATION_ALIASES } from '../../../../packages/runtime-protocol/src/operations.js';
import { createAccountProviderCredentialResolver } from './provider-credential-runtime.js';
import { parseVaultMasterKeyBytes } from '@inneranimalmedia/agentsam-vault';
import { createLocalStudioPluginRuntime } from './plugin-registry.js';
import { listMachines, mintMachineEnrollment, updateMachine, rotateMachineCredential, revokeMachineCredentials, removeMachine, setMachineTunnel } from './machine-pairing.js';
import { createTerminalSession, listTerminalSessions, closeTerminalSession, writeTerminalSessionInput, readTerminalSessionOutput, signalTerminalSession, recordTerminalSession } from './terminal-sessions.js';
import { reconcileContainerInstances } from './container-instances.js';
import { emitRuntimeProbeFact } from './analytics-service.js';
import { canonicalCodeFromHttpStatus, grpcStatusForCode } from '@inneranimalmedia/agentsam-errors';

import { boundedTimeoutMs } from '../../../../packages/runtime-protocol/src/timeouts.js';
import { terminalProcessStatus } from '../../../../packages/runtime-protocol/src/result.js';
import { SUPERBASH_TOOL_KEY, validateSuperbashInput, hashSuperbash, assertSuperbashTarget } from '../../../../packages/agentsam-rc/src/superbash.js';
import { daemonQualification, isProtocolDaemon } from '../../../../packages/runtime-protocol/src/daemon.js';

const MAX_OUTPUT_BYTES = 1024 * 1024;
const MAX_INLINE_OUTPUT_CHARS = 4000;
const DEFAULT_OUTPUT_PAGE_CHARS = 12000;
const MAX_OUTPUT_PAGE_CHARS = 16000;
const OUTPUT_MAGIC = new Uint8Array([0x41, 0x53, 0x54, 0x4f, 0x01]);
const OUTPUT_IV_BYTES = 12;
const outputEncoder = new TextEncoder();
const outputDecoder = new TextDecoder();
const clean = (value) => String(value ?? '').trim();

function parseObject(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function fail(code, message = code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function accountFrom(entry) {
  const accountId = clean(entry?.context?.accountId || entry?.context?.account_id);
  if (!accountId) throw fail('authenticated_account_required');
  return accountId;
}

// Runtime health and capability probes are internal observations, not IDE actions.
const IDE_RUNTIME_OPERATIONS = new Set([
  ...RUNTIME_OPERATION_IDS.filter(name => name !== 'runtime.health' && name !== 'filesystem.capabilities'),
  ...RUNTIME_PROVIDER_OPERATION_ALIASES,
]);

// Runtime operations come from the registered tool mapping. A capability grants
// permission; it does not imply which operations a tool implements.
function parseStringArray(value) {
  if (Array.isArray(value)) return value.map(clean).filter(Boolean);
  if (typeof value !== 'string' || !value.trim()) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(clean).filter(Boolean) : [];
  } catch {
    return [];
  }
}

export function runtimeToolsFromPluginMappings(rows, pluginRuntime) {
  const tools = {};
  for (const row of Array.isArray(rows) ? rows : []) {
    const toolKey = clean(row?.tool_key);
    if (!toolKey || !pluginRuntime?.resolveTool?.(toolKey)) continue;
    const operations = parseStringArray(row.operations_json);
    for (const operation of operations) {
      if (IDE_RUNTIME_OPERATIONS.has(operation) && !tools[operation]) tools[operation] = toolKey;
    }
  }
  return tools;
}

export function resolveRuntimeAdapterForConnection(row = {}, pluginInstallationId = '') {
  const declared = clean(row.runtime_adapter).toLowerCase();
  if (declared) return declared;
  // Compatibility only for pre-protocol records. Never rewrite an explicit
  // adapter because a plugin happens to be installed on the account.
  if (clean(row.transport) === 'container') return 'provider_native';
  if (clean(row.provider) === 'agentsam') return 'agentsamd';
  if (clean(pluginInstallationId)) return 'provider_native';
  return null;
}

async function runtimeToolsForPlugin(env, pluginRuntime, accountId, pluginId, installationId) {
  if (!pluginId || !installationId) return {};
  const installation = await env.DB.prepare(`
    SELECT i.id, i.plugin_id, i.enabled, i.setup_status
      FROM agentsam_plugin_installations i
      JOIN agentsam_plugins p ON p.id = i.plugin_id
     WHERE i.id = ? AND i.account_id = ? AND i.plugin_id = ?
     LIMIT 1
  `).bind(installationId, accountId, pluginId).first();
  if (!installation || Number(installation.enabled) !== 1 || !["connected", "configured"].includes(installation.setup_status)) return {};

  const result = await env.DB.prepare(`
    SELECT t.tool_key, t.plugin_id, tc.capability_key, tc.is_primary, tc.operations_json
      FROM agentsam_tools t
      JOIN agentsam_tool_capabilities tc ON tc.tool_id = t.id
      JOIN agentsam_capabilities c ON c.capability_key = tc.capability_key AND c.is_active = 1
     WHERE t.plugin_id = ? AND t.is_active = 1
       AND (t.account_id IS NULL OR t.account_id = ?)
     ORDER BY tc.is_primary DESC, t.updated_at DESC, t.tool_key ASC
  `).bind(pluginId, accountId).all();
  return runtimeToolsFromPluginMappings(result?.results || [], pluginRuntime);
}

// Enrollment metadata is an inventory hint, not the running daemon's
// operation contract. Refresh only the container declarations, from the
// exact account-owned endpoint and exact registered Vault credential.
// Never make a failed or older daemon appear container-capable.
export async function discoverLiveContainerOperations(env, accountId, row, {
  resolve = (query, connection) => runtimeCredentialResolver(env, accountId).resolveById(query, connection),
  fetchImpl = env?.RUNTIME_FETCH || fetch,
} = {}) {
  const capabilities = parseObject(row?.capabilities);
  const operations = Array.isArray(capabilities.operations)
    ? capabilities.operations.filter((name) => typeof name === 'string' && !name.startsWith('container.')) : [];
  const withoutContainers = { ...row, capabilities: { ...capabilities, operations } };
  if (!accountId || row?.account_id !== accountId || row.runtime_adapter !== 'agentsamd'
    || !isActiveConnection(row) || !isReadyConnection(row) || row.auth_mode !== 'connection_token') return withoutContainers;
  const report = await readLiveDaemonReport(accountId, row, '/v1/capabilities', { resolve, fetchImpl });
  if (report?.schema !== 'agentsam.runtime.v1' || !Array.isArray(report?.capabilities?.operations)) return withoutContainers;
  const declared = report.capabilities.operations.filter(name => typeof name === 'string'
    && name.startsWith('container.') && RUNTIME_OPERATION_IDS.includes(name));
  return { ...row, capabilities: { ...capabilities, operations: [...new Set([...operations, ...declared])] } };
}

// File operations are likewise the running daemon's contract. Enrollment never
// records them, so without this probe every filesystem call was refused as
// unsupported before it reached the machine.
export async function discoverLiveFilesystemOperations(env, accountId, row, {
  resolve = (query, connection) => runtimeCredentialResolver(env, accountId).resolveById(query, connection),
  fetchImpl = env?.RUNTIME_FETCH || fetch,
} = {}) {
  const { filesystem_capabilities: _stale, ...bare } = row || {};
  const report = await readLiveDaemonReport(accountId, row, '/v1/fs/capabilities', { resolve, fetchImpl });
  if (report?.schema !== 'agentsam.machine-fs.v1' || !Array.isArray(report.operations)) return bare;
  return { ...bare, filesystem_capabilities: { schema: report.schema, operations: report.operations } };
}


function connectionStore(env, accountId, pluginRuntime) {
  return {
    async list(query = {}) {
      if (clean(query.accountId) !== accountId) throw fail('runtime_connection_account_mismatch');
      const result = await env.DB.prepare(`
        SELECT
          c.id, c.account_id, c.name, c.runtime_adapter, c.transport, c.auth_mode,
          c.endpoint_url, c.endpoint_ref, c.credential_ref, c.access_credential_ref,
          c.is_active, c.is_default, c.priority, c.health_status,
          c.provider_metadata_json AS metadata_json,
          i.id AS instance_id, i.provider AS provider, i.substrate AS substrate,
          i.provider_product, i.provider_connection_id, i.provider_resource_id, i.provider_location,
          i.lifecycle, i.status AS status, i.hostname,
          i.platform, i.arch, i.default_cwd, i.capabilities_json, i.metadata_json AS instance_metadata_json, i.last_seen_at
        FROM terminal_connections c
        JOIN terminal_instances i
          ON i.id = c.instance_id AND i.account_id = c.account_id
        WHERE c.account_id = ? AND c.is_active = 1
        ORDER BY c.priority ASC, c.is_default DESC, c.name ASC, c.id ASC
      `).bind(accountId).all();
      return await Promise.all((result?.results || []).map(async (row) => {
        const metadata = { ...parseObject(row.instance_metadata_json), ...parseObject(row.metadata_json) };
        const pluginId = clean(metadata.plugin_id || metadata.plugin?.id || metadata.pluginId);
        const pluginInstallationId = clean(metadata.plugin_installation_id || metadata.plugin?.installation_id || metadata.installation_id);
        const runtimeTools = await runtimeToolsForPlugin(env, pluginRuntime, accountId, pluginId, pluginInstallationId);
        const runtimeAdapter = resolveRuntimeAdapterForConnection(row, pluginInstallationId);
        const retiredRelay = clean(row.transport).toLowerCase() === 'cloudflare_relay';
        const record = {
          ...row,
          // No fabricated endpoint or credential bypass. Stale relay-only
          // connections remain unselectable until the transport is configured.
          ...(retiredRelay ? { is_active: 0, active: false, health_status: 'unreachable' } : {}),
          runtime_adapter: runtimeAdapter,
          substrate: clean(metadata.substrate) || row.substrate,
          metadata_json: metadata,
          execution_lane: clean(metadata.execution_lane || metadata.lane) || null,
          credential_provider: clean(metadata.credential_provider || metadata.credential_service) || null,
          plugin_id: pluginId || null,
          plugin_installation_id: pluginInstallationId || null,
          default_root: clean(metadata.default_root || metadata.root || metadata.working_directory || row.default_cwd) || null,
          runtime_tools: runtimeTools,
          capabilities: parseObject(metadata.capabilities ?? row.capabilities_json),
        };
        const wantsContainers = query.discoverCapabilities === true || clean(query.operation).startsWith('container.');
        const addressed = (!query.connectionId || clean(query.connectionId) === record.id)
          && (!query.lane || runtimeLane(record) === query.lane);
        const wantsFiles = clean(query.operation).startsWith('filesystem.')
          && query.operation !== 'filesystem.capabilities';
        if (!addressed || runtimeAdapter !== 'agentsamd') return record;
        if (wantsFiles) return discoverLiveFilesystemOperations(env, accountId, record);
        return wantsContainers ? discoverLiveContainerOperations(env, accountId, record) : record;
      }));
    },
  };
}

function runtimeCredentialResolver(env, accountId) {
  const vault = createAccountProviderCredentialResolver(env, accountId, {
    actor: 'agentsamrc:terminal-runtime',
  });
  const platformBridgeCredential = (connection) => {
    if (clean(connection?.auth_mode).toLowerCase() !== 'platform_bridge') return null;
    if (clean(connection?.credential_ref) !== 'AGENTSAM_BRIDGE_KEY') {
      throw fail('runtime_platform_bridge_credential_invalid');
    }
    const value = clean(env.AGENTSAM_BRIDGE_KEY);
    if (!value) throw fail('runtime_platform_bridge_credential_missing');
    return { value, source: 'platform_binding' };
  };
  return Object.freeze({
    async resolveById(query, connection) {
      return platformBridgeCredential(connection) || vault.resolveById(query, connection);
    },
    async resolve(query, connection) {
      return platformBridgeCredential(connection) || vault.resolve(query, connection);
    },
  });
}

/**
 * Account-scoped Runtime Protocol bindings for the AgentSam Remote Control product.
 * The connection list and credential resolution both take the account from the
 * authenticated token, never from tool input, and use the same account vault as the Studio.
 */
export function createRcRuntimeBindings(env) {
  if (!env?.DB) throw fail('terminal_registry_unavailable');
  return Object.freeze({
    connectionStore: Object.freeze({
      list: (query = {}) => {
        const owner = clean(query.accountId);
        if (!owner) throw fail('authenticated_account_required');
        return connectionStore(env, owner, null).list({ ...query, accountId: owner });
      },
    }),
    credentialResolver: Object.freeze({
      resolveById: (query, connection) => runtimeCredentialResolver(env, clean(query?.accountId)).resolveById(query, connection),
      resolve: (query, connection) => runtimeCredentialResolver(env, clean(query?.accountId)).resolve(query, connection),
    }),
  });
}

async function runtimeClient(env, accountId) {
  if (!env?.DB) throw fail('terminal_registry_unavailable');
  const pluginRuntime = await createLocalStudioPluginRuntime(env, accountId, {
    // The machine authorization binding owns the outer action approval; do not
    // require a second approval from its provider adapter. Account kill switches
    // and installation/resource checks remain enforced.
    enforceAccountPolicy: true, internalMachineDispatch:true, materializeCloudflare: false, mcpFetch: env.RUNTIME_FETCH,
  });
  const pluginToolExecutor = async ({ accountId: owner, pluginId, installationId, toolKey, args, connection }) => {
    const installation = await env.DB.prepare(`
      SELECT i.id, i.plugin_id, i.enabled, i.setup_status
        FROM agentsam_plugin_installations i
       WHERE i.id = ? AND i.account_id = ? AND i.plugin_id = ?
       LIMIT 1
    `).bind(installationId, owner, pluginId).first();
    if (!installation || Number(installation.enabled) !== 1 || !["connected", "configured"].includes(installation.setup_status)) {
      return { ok: false, error: { code: "plugin_installation_not_connected", message: "The selected provider plugin is not connected." } };
    }
    const tool = pluginRuntime.resolveTool(toolKey);
    if (!tool || clean(tool.plugin_id) !== pluginId || !tool.is_active) {
      return { ok: false, error: { code: "plugin_runtime_tool_unavailable", message: "The selected provider plugin does not expose this runtime tool." } };
    }
    const properties = tool.input_schema?.properties || {};
    const fields = ['resource_id', 'container_id', 'sandbox_id', 'vm_id', 'machine_id', 'instance_id']
      .filter((field) => Object.hasOwn(properties, field));
    const resourceId = clean(connection.provider_resource_id);
    if ((resourceId && fields.length !== 1) || (!resourceId && fields.length > 0)) {
      return { ok: false, error: { code: 'runtime_provider_target_unresolved', message: 'The selected connection does not identify the provider resource required by this tool.' } };
    }
    const boundArgs = fields.length === 1 ? { ...args, [fields[0]]: resourceId } : args;
    return pluginRuntime.execute(toolKey, boundArgs, {
      accountId: owner,
      sourceClient: 'terminal-runtime',
      pluginInstallationId: installationId,
    });
  };
  const runtimeFetch = env.RUNTIME_FETCH || fetch;
  return createRuntimeClient({
    connectionStore: connectionStore(env, accountId, pluginRuntime),
    credentialResolver: runtimeCredentialResolver(env, accountId),
    pluginToolExecutor,
    adapters: ADAPTERS,
    fetch: runtimeFetch,
    maxAttempts: 1,
  });
}

function terminalOutputPrefix(env) {
  const prefix = clean(env?.TERMINAL_OUTPUT_STORAGE_PREFIX);
  const segments = prefix.split('/');
  if (!/^[a-z0-9][a-z0-9/_-]*\/$/i.test(prefix)
    || segments.some((segment, index) => segment === '..' || (segment === '' && index !== segments.length - 1))) {
    throw fail('terminal_output_storage_config_invalid');
  }
  return prefix;
}

function terminalOutputRetentionDays(env) {
  const days = Number(env?.TERMINAL_OUTPUT_RETENTION_DAYS);
  if (!Number.isSafeInteger(days) || days < 1 || days > 30) {
    throw fail('terminal_output_storage_config_invalid');
  }
  return days;
}

function outputKey(prefix, accountId, jobId) {
  return `${prefix}v1/${accountId}/${jobId}/output.bin.enc`;
}

function optionalTerminalOutputStorage(env) {
  const bucket = env?.ARTIFACTS;
  return typeof bucket?.put === 'function' && typeof bucket?.get === 'function' ? bucket : null;
}

// Reading a persisted output is an explicit durable-storage request and fails
// when storage is unavailable. Execution itself never requires it.
function terminalOutputStorage(env) {
  const bucket = optionalTerminalOutputStorage(env);
  if (!bucket) throw fail('terminal_artifact_storage_unavailable');
  return bucket;
}

function outputAad(accountId, jobId) {
  return `agentsam:terminal-output:v1:${accountId}:${jobId}`;
}

async function terminalOutputCryptoKey(env) {
  let rawMasterKey;
  try {
    rawMasterKey = parseVaultMasterKeyBytes(env?.VAULT_MASTER_KEY);
    const material = await crypto.subtle.importKey('raw', rawMasterKey, 'HKDF', false, ['deriveKey']);
    return await crypto.subtle.deriveKey({
      name: 'HKDF',
      hash: 'SHA-256',
      salt: outputEncoder.encode('agentsam:terminal-output:hkdf-salt:v1'),
      info: outputEncoder.encode('agentsam:terminal-output:aes-256-gcm:v1'),
    }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  } catch {
    throw fail('terminal_output_encryption_unavailable');
  } finally {
    rawMasterKey?.fill(0);
  }
}

async function sealTerminalOutput(env, accountId, jobId, payload) {
  const plaintext = outputEncoder.encode(JSON.stringify(payload));
  if (plaintext.byteLength > MAX_OUTPUT_BYTES) throw fail('terminal_output_too_large');
  const key = await terminalOutputCryptoKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(OUTPUT_IV_BYTES));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({
    name: 'AES-GCM',
    iv,
    additionalData: outputEncoder.encode(outputAad(accountId, jobId)),
  }, key, plaintext));
  const envelope = new Uint8Array(OUTPUT_MAGIC.byteLength + iv.byteLength + ciphertext.byteLength);
  envelope.set(OUTPUT_MAGIC, 0);
  envelope.set(iv, OUTPUT_MAGIC.byteLength);
  envelope.set(ciphertext, OUTPUT_MAGIC.byteLength + iv.byteLength);
  return envelope;
}

async function openTerminalOutput(env, accountId, jobId, envelope) {
  const bytes = envelope instanceof Uint8Array ? envelope : new Uint8Array(envelope);
  const minimumSize = OUTPUT_MAGIC.byteLength + OUTPUT_IV_BYTES + 16;
  if (bytes.byteLength < minimumSize || OUTPUT_MAGIC.some((value, index) => bytes[index] !== value)) {
    throw fail('terminal_output_envelope_invalid');
  }
  const ivStart = OUTPUT_MAGIC.byteLength;
  const ciphertextStart = ivStart + OUTPUT_IV_BYTES;
  const key = await terminalOutputCryptoKey(env);
  let plaintext;
  try {
    plaintext = await crypto.subtle.decrypt({
      name: 'AES-GCM',
      iv: bytes.slice(ivStart, ciphertextStart),
      additionalData: outputEncoder.encode(outputAad(accountId, jobId)),
    }, key, bytes.slice(ciphertextStart));
  } catch {
    throw fail('terminal_output_decryption_failed');
  }
  try {
    return JSON.parse(outputDecoder.decode(plaintext));
  } catch {
    throw fail('terminal_output_payload_invalid');
  }
}

async function writeJobOutput(env, bucket, prefix, accountId, jobId, result) {
  const key = outputKey(prefix, accountId, jobId);
  const body = await sealTerminalOutput(env, accountId, jobId, {
    schema: 'agentsam.terminal-output.v1',
    job_id: jobId,
    account_id: accountId,
    connection_id: result.connection_id,
    runtime_adapter: result.runtime_adapter,
    exit_code: result.exit_code,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    timed_out: Boolean(result.timed_out),
    duration_ms: result.duration_ms ?? null,
  });
  await bucket.put(key, body, {
    httpMetadata: {
      contentType: 'application/octet-stream',
      cacheControl: 'private, no-store, max-age=0',
    },
    customMetadata: { artifact_type: 'agentsam-terminal-output', version: '1' },
  });
  return key;
}

export function isRcExecutionTarget(connection, lane = runtimeLane(connection)) {
  if (!connection) return false;
  const executionLane = runtimeLane(connection);
  const expectedLane = clean(lane).toLowerCase();
  // Product surfaces do not own adapter allowlists. Adapter availability and
  // operation support are evaluated by the runtime-protocol registry.
  return Boolean(clean(connection.runtime_adapter) && executionLane && (!expectedLane || executionLane === expectedLane));
}

async function executeTerminalCommand(env, entry, { remoteControl = false } = {}) {
  const accountId = accountFrom(entry);
  const { tool, args = {}, context = {} } = entry;
  const config = parseObject(tool?.handler_config);
  const isSuperbash = tool?.tool_key === SUPERBASH_TOOL_KEY;
  if (isSuperbash && (config.script_mode !== 'superbash' || config.connection_selection !== 'explicit' || config.operation !== 'terminal.execute')) throw fail('superbash_registry_contract_mismatch');
  let lane = clean(config.execution_lane || config.lane).toLowerCase();
  if (!isSuperbash && !['local', 'remote', 'sandbox'].includes(lane)) throw fail('terminal_execution_lane_not_configured');
  const command = isSuperbash ? validateSuperbashInput(args).command : clean(args.command);
  if (!command) throw fail('terminal_command_required');
  const connectionId = clean(args.connection_id || args.connectionId) || null;
  if (isSuperbash && !connectionId) throw fail('machine_connection_id_required');
  const cwd = clean(args.cwd) || null;
  const timeoutMs = boundedTimeoutMs(args.timeout_ms);
  // Durable output persistence is optional; ordinary execution never depends on it.
  // Its configuration is therefore validated only when a bucket exists to be
  // written to, and an invalid configuration still refuses before any command runs.
  const outputStorage = optionalTerminalOutputStorage(env);
  const outputPrefix = outputStorage ? terminalOutputPrefix(env) : null;
  const outputRetentionDays = outputStorage ? terminalOutputRetentionDays(env) : null;
  const client = await runtimeClient(env, accountId);
  const requiredRuntimeAdapter = clean(context.require_runtime_adapter || context.requireRuntimeAdapter).toLowerCase();
  const selected = await client.select({
    accountId,
    lane: isSuperbash ? null : lane,
    connectionId,
    operation: 'terminal.execute',
    runtimeAdapter: requiredRuntimeAdapter || null,
  });
  if (isSuperbash) {
    assertSuperbashTarget(selected);
    lane = runtimeLane(selected);
    if (!['local', 'remote', 'sandbox'].includes(lane)) throw fail('runtime_lane_unresolved');
  }
  const scriptHash = isSuperbash ? await hashSuperbash(args.script) : null;
  const instanceId = selected?.instance_id || null;
  const requestedJobId = clean(context.terminalJobId || context.terminal_job_id || (!isSuperbash ? args.job_id || args.jobId : null));
  const jobId = requestedJobId || `tjob_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  const now = Math.floor(Date.now() / 1000);
  const idempotencyKey = clean(context.idempotencyKey || context.idempotency_key) || null;

  if (requestedJobId) {
    const existingJob = await env.DB.prepare(
      'SELECT id, account_id, instance_id, connection_id, tool_call_id, status FROM terminal_jobs WHERE id=? AND account_id=? LIMIT 1'
    ).bind(jobId, accountId).first();
    if (!existingJob || existingJob.status !== 'running'
      || existingJob.connection_id !== selected.id
      || existingJob.instance_id !== instanceId
      || (clean(context.toolCallId) && existingJob.tool_call_id !== clean(context.toolCallId))) {
      throw fail('terminal_job_not_claimed');
    }
  } else {
    await env.DB.prepare(`
      INSERT INTO terminal_jobs (
        id, account_id, instance_id, connection_id, tool_call_id, status,
        cwd, timeout_ms, idempotency_key, attempt, max_attempts,
        created_at, started_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?, 1, 1, ?, ?, ?)
    `).bind(
      jobId, accountId, instanceId, selected.id, clean(context.toolCallId) || null,
      cwd, timeoutMs, idempotencyKey, now, now, now,
    ).run();
  }

  try {
    const result = await client.execute({
      accountId,
      lane,
      connectionId: selected.id,
      job: { command, cwd, timeout_ms: timeoutMs || undefined },
      authorizeConnection: (connection) => client.supports(connection, 'terminal.execute') === true && runtimeLane(connection) === lane,
    });
    let outputRef = null;
    let outputPersistError = null;
    if (!outputStorage) {
      outputPersistError = 'terminal_artifact_storage_unavailable';
    } else {
      try {
        outputRef = await writeJobOutput(env, outputStorage, outputPrefix, accountId, jobId, result);
      } catch (error) {
        outputPersistError = clean(error?.code || error?.message || 'output_persist_failed').slice(0, 160);
      }
    }
    const processStatus = terminalProcessStatus(result);
    const processFailed = processStatus !== 'completed';
    const failureCode = processFailed ? (isSuperbash ? 'superbash_' : 'terminal_') + processStatus : outputPersistError;
    const finishedAt = Math.floor(Date.now() / 1000);
    await env.DB.prepare(`
      UPDATE terminal_jobs
         SET status = ${processFailed ? "'failed'" : "'completed'"}, exit_code = ?, failure_code = ?, output_artifact_ref = ?,
             runtime_run_id = ?, finished_at = ?, updated_at = ?
       WHERE id = ? AND account_id = ?
    `).bind(
      Number.isInteger(result.exit_code) ? result.exit_code : null,
      failureCode,
      outputRef,
      clean(result.runtime_run_id || result.run_id) || null,
      finishedAt,
      finishedAt,
      jobId,
      accountId,
    ).run();
    const stdout = String(result.stdout ?? '');
    const stderr = String(result.stderr ?? '');
    return {
      job_id: jobId,
      connection_id: result.connection_id,
      connection_name: result.connection_name,
      runtime_adapter: result.runtime_adapter,
      exit_code: result.exit_code,
      stdout: stdout.slice(0, MAX_INLINE_OUTPUT_CHARS),
      stderr: stderr.slice(0, MAX_INLINE_OUTPUT_CHARS),
      stdout_truncated: Boolean(result.stdout_truncated) || stdout.length > MAX_INLINE_OUTPUT_CHARS,
      stderr_truncated: Boolean(result.stderr_truncated) || stderr.length > MAX_INLINE_OUTPUT_CHARS,
      output_available: Boolean(outputRef),
      output_retention_days: outputRetentionDays,
      timed_out: Boolean(result.timed_out),
      status: processStatus,
      ok: !processFailed,
      signal: result.signal || null,
      ...(isSuperbash ? { operation: 'sam.superbash', script_sha256: scriptHash } : {}),
      duration_ms: result.duration_ms ?? null,
      ...(outputPersistError ? { output_warning: outputPersistError } : {}),
    };
  } catch (error) {
    const finishedAt = Math.floor(Date.now() / 1000);
    await env.DB.prepare(`
      UPDATE terminal_jobs
         SET status = 'failed', failure_code = ?, finished_at = ?, updated_at = ?
       WHERE id = ? AND account_id = ?
    `).bind(clean(error?.code || error?.message || 'terminal_execution_failed').slice(0, 160), finishedAt, finishedAt, jobId, accountId).run().catch(() => {});
    throw await classifyRuntimeFailure(env, accountId, selected, error);
  }
}

/**
 * A daemon that answers 401 holds a different runtime token than the account
 * Vault copy this connection points at. That is credential drift, not a
 * generic failure: persist it on the connection (so every surface stops
 * reporting it healthy) and say exactly how to re-pair.
 */
function isRuntimeTokenRejection(connection, error) {
  // Any daemon speaking agentsam.runtime.v1 with a connection token, in
  // whatever language it is implemented — not only the Go binary.
  if (!isProtocolDaemon(connection || {})) return false;
  if (clean(connection?.auth_mode).toLowerCase() !== 'connection_token') return false;
  const code = clean(error?.code).toUpperCase();
  return Number(error?.status) === 401 || code === 'UNAUTHENTICATED' || code === 'HTTP_401';
}

export async function classifyRuntimeFailure(env, accountId, connection, error) {
  if (!isRuntimeTokenRejection(connection, error)) return error;
  const connectionId = clean(connection?.id || connection?.connection_id);
  const checkedAt = Math.floor(Date.now() / 1000);
  if (connectionId) {
    await env.DB.prepare(`
      UPDATE terminal_connections
         SET health_status = 'degraded', health_checked_at = ?, health_error = 'runtime_token_rejected', updated_at = ?
       WHERE account_id = ? AND id = ?
    `).bind(checkedAt, checkedAt, accountId, connectionId).run().catch(() => {});
  }
  const rejected = new Error('The machine is online but rejected its runtime token, so the account copy is out of sync with the daemon. '
    + `Re-pair it: agentsam rc machines rotate --connection ${connectionId || '<conn_id>'}, then run the printed agentsam runtime connect command on that machine.`);
  rejected.code = 'UNAUTHENTICATED';
  rejected.reason = 'device_credential_invalid';
  rejected.remediation = 'reenroll_device';
  rejected.status = 401;
  rejected.connectionId = connectionId || null;
  rejected.cause = error;
  return rejected;
}

/**
 * Truthful failure taxonomy for runtime probes (Check connection) and runtime
 * operations generally. Every failure the hosted route returns is classified
 * into one reason with a plain remediation, a retryable flag and a truthful
 * HTTP status, instead of collapsing to a generic 403. Codes are sanitized;
 * upstream messages are never forwarded (they can carry endpoints or other
 * internals), only the upstream HTTP status when the daemon answered.
 *
 * health_status is the stored evidence this failure justifies:
 * 'unreachable'/'degraded' only on daemon/transport evidence, 'unknown' when
 * the failure is on our side (session, Vault, selection) and says nothing
 * about the machine itself.
 */
const PROBE_REASONS = new Set([
  'session_expired', 'connection_not_found', 'connection_disabled',
  'connection_not_selectable', 'credential_missing', 'device_credential_invalid',
  'endpoint_unreachable', 'daemon_timeout', 'daemon_error', 'daemon_not_found',
  'unknown',
]);

export function sanitizeRuntimeErrorCode(value) {
  const code = clean(value);
  return /^[a-z0-9_.:-]{1,80}$/i.test(code) ? code : 'runtime_operation_failed';
}

export function classifyRuntimeProbeFailure(error, connection = null) {
  const code = sanitizeRuntimeErrorCode(error?.code || error?.message);
  const lower = code.toLowerCase();
  const upstream = Number(error?.upstream_status ?? error?.status);
  const upstreamStatus = Number.isInteger(upstream) && upstream >= 100 && upstream <= 599 ? upstream : null;
  const declaredReason = clean(error?.reason);
  const base = { code, retryable: error?.retryable === true, upstream_status: upstreamStatus };
  const make = (reason, status, remediation, healthStatus, extra = {}) => ({
    ...base, reason, status, remediation, health_status: healthStatus,
    health_error: reason, ...extra,
  });

  if (declaredReason && PROBE_REASONS.has(declaredReason) && error?.classified === true) {
    return make(declaredReason, Number(error.http_status) || 502,
      clean(error.remediation) || 'retry', clean(error.health_status) || 'unknown',
      { retryable: error.retryable === true });
  }
  if (['authenticated_account_required', 'unauthorized', 'session_expired'].includes(lower)
      || lower.includes('session_expired')) {
    return make('session_expired', 401, 'sign_in', 'unknown', { retryable: false });
  }
  if (lower.includes('connection_not_found') || lower === 'machine_connection_not_found' || lower === 'agentsamd_machine_not_found'
      || lower === 'machine_not_found') {
    return make('connection_not_found', 404, 'refresh_devices', 'unknown', { retryable: false });
  }
  if (declaredReason === 'connection_disabled' || lower.includes('connection_disabled')) {
    return make('connection_disabled', 409, 'enable_connection', 'unknown', { retryable: false });
  }
  if (isRuntimeTokenRejection(connection, error) || upstreamStatus === 401
      || lower === 'unauthenticated' || lower === 'http_401'
      || declaredReason === 'device_credential_invalid') {
    // The daemon answered and rejected the token we hold: credential drift
    // between the account Vault copy and the machine, not a dead machine and
    // not an expired browser session (hence 409, with upstream 401 preserved).
    return make('device_credential_invalid', 409, 'reenroll_device', 'degraded', {
      retryable: false, health_error: 'runtime_token_rejected',
      upstream_status: upstreamStatus || 401,
    });
  }
  if (declaredReason === 'credential_missing'
      || ['runtime_credential_missing', 'runtime_credential_reference_required',
        'runtime_platform_bridge_credential_missing', 'runtime_platform_bridge_credential_invalid',
        'runtime_credential_resolver_unavailable', 'runtime_auth_mode_required',
        'runtime_auth_mode_unsupported'].includes(lower)
      || lower.includes('vault')) {
    return make('credential_missing', 409, 'reenroll_device', 'unknown', { retryable: false });
  }
  if (declaredReason === 'daemon_timeout' || lower === 'runtime_timeout'
      || lower.includes('timeout') || error?.name === 'TimeoutError' || error?.name === 'AbortError') {
    return make('daemon_timeout', 504, 'retry', 'unreachable', { retryable: true });
  }
  if (lower === 'transport_error' || lower.includes('fetch_failed')
      || /econnrefused|enotfound|econnreset|network/.test(lower)) {
    return make('endpoint_unreachable', 502, 'check_device_online', 'unreachable', { retryable: true });
  }
  if (upstreamStatus === 404) {
    // The endpoint answered but has no such route: an old daemon that predates
    // runtime.verify, or a wrong endpoint. Either way the machine answered.
    return make('daemon_not_found', 502, 'update_device', 'degraded', { retryable: false });
  }
  if (['runtime_connection_not_selectable', 'runtime_adapter_mismatch',
       'runtime_operation_unsupported', 'runtime_operation_unavailable',
       'runtime_adapter_unsupported', 'runtime_adapter_unavailable',
       'runtime_endpoint_missing', 'connection_incomplete',
       'runtime_connection_missing', 'runtime_connection_ambiguous'].includes(lower)
      || declaredReason === 'connection_not_selectable') {
    return make('connection_not_selectable', 409, 'setup_device', 'unknown', { retryable: false });
  }
  if (upstreamStatus !== null && upstreamStatus >= 400) {
    return make('daemon_error', 502, upstreamStatus >= 500 ? 'retry' : 'setup_device', 'degraded', {
      retryable: upstreamStatus >= 500 || error?.retryable === true,
    });
  }
  if (lower === 'runtime_result_invalid' || lower.startsWith('runtime_verify')) {
    return make('daemon_error', 502, 'retry', 'degraded', { retryable: error?.retryable === true });
  }
  if (/_invalid$|_not_allowed$|_required$/.test(lower)) {
    return make('unknown', 400, 'refresh_devices', 'unknown', { retryable: false });
  }
  return make('unknown', 502, 'retry', 'unknown', { retryable: error?.retryable === true });
}

function classifiedProbeError(classification, connectionId, cause) {
  const error = new Error(classification.reason);
  error.code = classification.code;
  error.reason = classification.reason;
  error.remediation = classification.remediation;
  error.retryable = classification.retryable === true;
  error.http_status = classification.status;
  error.upstream_status = classification.upstream_status;
  error.health_status = classification.health_status;
  error.health_error = classification.health_error;
  error.connectionId = connectionId || null;
  error.checked_at = Math.floor(Date.now() / 1000);
  error.classified = true;
  if (cause) error.cause = cause;
  return error;
}

/** Sanitized error envelope for the hosted runtime-operation route. */
export function runtimeErrorEnvelope(error, { connectionId = null } = {}) {
  const classification = classifyRuntimeProbeFailure(error);
  return {
    status: classification.status,
    body: {
      ok: false,
      error: {
        code: classification.code,
        reason: classification.reason,
        retryable: classification.retryable === true,
        grpc_status: grpcStatusForCode(canonicalCodeFromHttpStatus(classification.status)),
        ...(error?.analytics ? { analytics: error.analytics } : {}),
        remediation: classification.remediation,
        connection_id: clean(error?.connectionId || connectionId) || null,
        checked_at: Number(error?.checked_at) || Math.floor(Date.now() / 1000),
        ...(classification.upstream_status ? { upstream_status: classification.upstream_status } : {}),
      },
    },
  };
}

async function persistProbeFailure(env, accountId, connectionId, classification) {
  if (!connectionId) return;
  const checkedAt = Math.floor(Date.now() / 1000);
  await env.DB.prepare(`
    UPDATE terminal_connections
       SET health_status = ?, health_checked_at = ?, health_error = ?, updated_at = ?
     WHERE account_id = ? AND id = ?
  `).bind(
    classification.health_status || 'unknown', checkedAt,
    classification.health_error || classification.reason, checkedAt,
    accountId, connectionId,
  ).run().catch(() => {});
}

async function explicitConnectionRow(env, accountId, connectionId) {
  if (!connectionId) return null;
  return env.DB.prepare(`
    SELECT c.id, c.account_id, c.name, c.runtime_adapter, c.transport, c.auth_mode,
           c.endpoint_url, c.is_active, c.health_status, i.id AS instance_id, i.status
      FROM terminal_connections c
      JOIN terminal_instances i ON i.id = c.instance_id AND i.account_id = c.account_id
     WHERE c.account_id = ? AND c.id = ?
     LIMIT 1
  `).bind(accountId, connectionId).first().catch(() => null);
}

async function getMachineTerminalOutput(env, entry) {
  const accountId = accountFrom(entry);
  const args = entry?.args || {};
  const jobId = clean(args.job_id || args.jobId);
  if (!/^tjob_[A-Za-z0-9_-]{8,80}$/.test(jobId)) throw fail('terminal_job_id_invalid');
  const connection = await env.DB.prepare(`
    SELECT c.runtime_adapter,c.transport,c.provider_metadata_json AS metadata_json,
           i.metadata_json AS instance_metadata_json,i.substrate
      FROM terminal_jobs j
      JOIN terminal_connections c ON c.id=j.connection_id AND c.account_id=j.account_id
      JOIN terminal_instances i ON i.id=c.instance_id AND i.account_id=c.account_id
     WHERE j.id=? AND j.account_id=? LIMIT 1
  `).bind(jobId, accountId).first();
  if (!connection || clean(connection.runtime_adapter).toLowerCase() === 'execos_legacy') throw fail('terminal_job_not_found');
  const metadata = { ...parseObject(connection.instance_metadata_json), ...parseObject(connection.metadata_json) };
  const installationId = clean(metadata.plugin_installation_id || metadata.plugin?.installation_id || metadata.installation_id);
  const adapter = resolveRuntimeAdapterForConnection(connection, installationId);
  if (!isProtocolDaemon({ runtime_adapter: adapter, metadata }) && !(adapter === 'provider_native' && installationId
    && ['remote', 'sandbox'].includes(runtimeLane({ ...connection, metadata_json: metadata })))) {
    throw fail('terminal_job_not_found');
  }
  return getTerminalOutput(env, entry);
}

async function getTerminalOutput(env, entry) {
  const accountId = accountFrom(entry);
  const args = entry?.args || {};
  const jobId = clean(args.job_id || args.jobId);
  if (!/^tjob_[A-Za-z0-9_-]{8,80}$/.test(jobId)) throw fail('terminal_job_id_invalid');
  const stream = clean(args.stream || 'stdout').toLowerCase();
  if (!['stdout', 'stderr'].includes(stream)) throw fail('terminal_output_stream_invalid');
  const offset = args.offset == null ? 0 : Number(args.offset);
  if (!Number.isSafeInteger(offset) || offset < 0) throw fail('terminal_output_offset_invalid');
  const requestedLimit = args.limit == null ? DEFAULT_OUTPUT_PAGE_CHARS : Number(args.limit);
  if (!Number.isSafeInteger(requestedLimit) || requestedLimit < 1) throw fail('terminal_output_limit_invalid');
  const limit = Math.min(requestedLimit, MAX_OUTPUT_PAGE_CHARS);
  const row = await env.DB.prepare(`
    SELECT id, account_id, instance_id, connection_id, runtime_run_id, status,
           exit_code, failure_code, cwd, timeout_ms, output_artifact_ref,
           created_at, started_at, finished_at
      FROM terminal_jobs
     WHERE id = ? AND account_id = ?
     LIMIT 1
  `).bind(jobId, accountId).first();
  if (!row) throw fail('terminal_job_not_found');
  const { output_artifact_ref: ref, account_id: _accountId, ...job } = row;
  if (!ref) return { ...job, output_available: false };
  if (String(ref).startsWith('r2://')) return { ...job, output_available: false, output_legacy: true };
  const key = String(ref);
  const prefix = terminalOutputPrefix(env);
  if (key !== outputKey(prefix, accountId, jobId)) throw fail('terminal_output_reference_invalid');
  const bucket = terminalOutputStorage(env);
  const object = await bucket.get(key);
  if (!object) return { ...job, output_available: false, output_expired: true };
  if (Number(object.size || 0) > MAX_OUTPUT_BYTES + OUTPUT_MAGIC.byteLength + OUTPUT_IV_BYTES + 16) {
    throw fail('terminal_output_too_large');
  }
  const output = await openTerminalOutput(env, accountId, jobId, await object.arrayBuffer());
  if (output.account_id !== accountId || output.job_id !== jobId) throw fail('terminal_output_owner_mismatch');
  const content = String(output[stream] ?? '');
  const start = Math.min(offset, content.length);
  const text = content.slice(start, start + limit);
  const nextOffset = start + text.length;
  return {
    ...job,
    output_available: true,
    stream,
    offset: start,
    next_offset: nextOffset,
    total_chars: content.length,
    has_more: nextOffset < content.length,
    text,
  };
}


export async function listAcpRuntimeCandidates(env, accountId) {
  if (!accountId) throw fail('authenticated_account_required');
  const pluginRuntime = await createLocalStudioPluginRuntime(env, accountId, { enforceAccountPolicy: true, materializeCloudflare: false });
  const rows = await connectionStore(env, accountId, pluginRuntime).list({ accountId });
  return rows.map(row => {
    const runtime = normalizeTerminalRuntime({ ...row, id: row.instance_id }, row);
    const lane = runtimeLane(row);
    if (!runtime || !lane || !row.default_root) return null;
    return { ...runtime, execution_lane: lane, default_root: row.default_root };
  }).filter(Boolean);
}

export async function listRuntimeConnections(env, accountId, lane = null) {
  const owner = clean(accountId);
  if (!owner) throw fail('authenticated_account_required');
  const client = await runtimeClient(env, owner);
  const rows = await client.list({ accountId: owner, lane: clean(lane) || null, discoverCapabilities: true });
  const connections = await Promise.all(rows.map(async row => {
    const lane = clean(row.execution_lane || row.lane).toLowerCase();
    if (!["local", "remote", "sandbox"].includes(lane)) return null;
    const capabilities = { ...row.capabilities };
    let operations = new Set(Object.keys(row.runtime_tools || {}).filter(name => IDE_RUNTIME_OPERATIONS.has(name)));
    if (row.runtime_adapter === "agentsamd") {
      // Native adapters dispatch their own operations, not provider-tool
      // metadata from enrollment. Intersect the live daemon contract with
      // the adapter implementation before exposing filesystem capabilities.
      const files = await client.invoke({
        accountId: owner,
        lane,
        connectionId: row.id,
        operation: "filesystem.capabilities",
      }).catch(() => null);
      operations = new Set(discoverAgentsamdOperations(files, capabilities)
        .filter(name => IDE_RUNTIME_OPERATIONS.has(name)));
      capabilities.filesystem = operations.has("filesystem.list") && operations.has("filesystem.read");
    }
    return {
      id: row.id,
      name: row.name,
      execution_lane: lane,
      provider: row.provider || null,
      provider_product: row.provider_product || row.product || null,
      substrate: row.substrate || null,
      runtime_adapter: row.runtime_adapter,
      daemon: daemonQualification(row).daemon,
      transport: row.transport,
      status: row.status,
      health_status: row.health_status,
      capabilities,
      plugin_id: row.plugin_id || null,
      plugin_installation_id: row.plugin_installation_id || null,
      default_root: row.default_root || null,
      operations: [...operations],
    };
  }));
  return connections.filter(Boolean);
}

// Read-only operations an explicit Check connection may use as a probe. A
// probe bypasses only the stored-health deny-list for the named connection
// (see runtime-protocol selection); execution stays strict.
const RUNTIME_PROBE_OPERATIONS = new Set(['runtime.verify', 'terminal.sessions.list']);

export async function invokeRuntimeOperation(env, accountId, input = {}) {
  const owner = clean(accountId);
  if (!owner) throw fail('authenticated_account_required');
  const operation = clean(input.operation);
  if (!IDE_RUNTIME_OPERATIONS.has(operation)) throw fail('runtime_operation_not_allowed');
  const lane = clean(input.lane).toLowerCase();
  if (!['local', 'remote', 'sandbox'].includes(lane)) throw fail('runtime_execution_lane_invalid');
  const connectionId = clean(input.connection_id || input.connectionId) || null;
  const payload = input.input && typeof input.input === 'object' && !Array.isArray(input.input) ? input.input : {};
  // Approval gate: creating or deleting a container on the user's machine
  // needs the explicit confirmation the UI collects; the session alone
  // (or an agent replaying this route) is not that approval.
  if (['container.create', 'container.delete'].includes(operation) && payload.confirm !== true) {
    throw fail('container_confirmation_required');
  }
  const probe = Boolean(connectionId) && RUNTIME_PROBE_OPERATIONS.has(operation);
  const started = Date.now();
  const recordProbe = (report, errorCode) => operation === 'runtime.verify' && probe
    ? emitRuntimeProbeFact(env, owner, {connectionId, lane, report, errorCode, elapsedMs: Date.now() - started}) : Promise.resolve(undefined);
  // The connection store lists only active rows, so an explicit probe first
  // distinguishes "gone" and "disabled" from "unreachable" against the
  // account-owned row itself. The same row grounds failure classification
  // (adapter/auth mode) and probe-evidence persistence.
  const explicitRow = connectionId ? await explicitConnectionRow(env, owner, connectionId) : null;
  if (probe && !explicitRow) {
    throw classifiedProbeError(
      classifyRuntimeProbeFailure(fail('runtime_connection_not_found')), connectionId);
  }
  if (probe && Number(explicitRow.is_active) !== 1) {
    throw classifiedProbeError(
      classifyRuntimeProbeFailure(Object.assign(fail('runtime_connection_disabled'), { reason: 'connection_disabled' })),
      connectionId);
  }
  const client = await runtimeClient(env, owner);
  let result;
  try {
    result = await client.invoke({
      accountId: owner,
      lane,
      connectionId,
      operation,
      input: payload,
      probe,
    });
  } catch (error) {
    const selected = explicitRow
      || await client.select({ accountId: owner, lane, connectionId, operation }).catch(() => null);
    const classification = classifyRuntimeProbeFailure(error, selected);
    if (probe) {
      await persistProbeFailure(env, owner, connectionId, classification);
    } else if (classification.reason === 'device_credential_invalid') {
      // Legacy behavior for non-probe operations: credential drift is still
      // persisted so no surface keeps reporting the machine healthy.
      await classifyRuntimeFailure(env, owner, selected, error).catch(() => null);
    }
    const classified = classifiedProbeError(classification, connectionId || clean(selected?.id) || null, error);
    if (explicitRow) classified.analytics = await recordProbe(null, classification.code);
    throw classified;
  }

  // runtime.verify is evidence, not a transport success: the daemon must
  // report a real execution probe, and a connectivity stage that says the
  // control plane rejects/superseded this machine's credential is credential
  // drift even though the daemon itself answered.
  if (operation === 'runtime.verify') {
    // The daemon's /v1/runtime/invoke envelope is {ok, operation, result:{...stages}};
    // the adapter/client preserve it, so stages live under result.result. Bare
    // stage objects (other adapters) are accepted as-is.
    const report = result?.result && typeof result.result === 'object' && result.result.execution
      ? result.result : result;
    const connectivityState = clean(report?.connectivity?.state).toLowerCase();
    const verifyFailure = report?.execution?.ok !== true
      ? Object.assign(fail('runtime_verify_execution_failed'), { retryable: true })
      : ['rejected', 'superseded'].includes(connectivityState)
        ? Object.assign(fail('runtime_verify_credential_rejected'), {
            reason: 'device_credential_invalid', status: 401,
          })
        : null;
    if (verifyFailure) {
      const classification = classifyRuntimeProbeFailure(verifyFailure, explicitRow);
      if (probe) await persistProbeFailure(env, owner, connectionId, classification);
      const classified = classifiedProbeError(classification, connectionId, verifyFailure);
      classified.analytics = await recordProbe(report, classification.code);
      throw classified;
    }
  }

  // Any successful operation against the explicitly selected connection is
  // live reachability evidence, whatever adapter served it. Persist it so the
  // device panel and execution-provider projection consume the same
  // account-owned status.
  const verifiedConnectionId = clean(result?.connection_id);
  const checkedAt = Math.floor(Date.now() / 1000);
  if (verifiedConnectionId && (!connectionId || verifiedConnectionId === connectionId)) {
    const written = await env.DB.prepare(`
      UPDATE terminal_connections
         SET health_status = 'healthy',
             health_checked_at = ?,
             health_error = NULL,
             updated_at = ?
       WHERE account_id = ?
         AND id = ?
         AND is_active = 1
    `).bind(checkedAt, checkedAt, owner, verifiedConnectionId).run();
    if (!(written?.meta?.changes > 0)) {
      throw classifiedProbeError(
        classifyRuntimeProbeFailure(fail('runtime_connection_not_found')), verifiedConnectionId);
    }
    await notifyDeviceConnected(env, owner, verifiedConnectionId);
  }
  if (operation.startsWith('container.') && verifiedConnectionId) {
    await reconcileContainerInstances(env, {
      accountId: owner,
      connection: { id: verifiedConnectionId },
      operation,
      input: payload,
      result,
    });
  }
  // container.connect mints a daemon PTY: record it on the same
  // terminal_sessions spine as every other surface. A record failure is
  // reported on the result, never hidden behind the connect success.
  if (operation === 'container.connect' && verifiedConnectionId && result?.session?.id) {
    try {
      const recorded = await recordTerminalSession(env, owner, {
        surface: clean(input.surface) || 'web',
        connection_id: verifiedConnectionId,
        daemon_session_id: result.session.id,
        client_id: payload.client_id || payload.id,
        cwd: payload.cwd,
        shell: payload.shell,
        cols: payload.cols,
        rows: payload.rows,
        // The PTY lives inside a container the host daemon spawned; the
        // daemon implementation is whichever daemon served the connect
        // (result evidence first, then the connection's enrolled metadata
        // inside recordTerminalSession).
        spawn_level: 'container',
        daemon_implementation: result.daemon_implementation
          || result.session.daemon_implementation
          || payload.daemon_implementation
          || undefined,
      });
      return {
        ...result, checked_at: checkedAt,
        terminal_session_id: recorded.session?.id || null,
        session_record: { state: recorded.created ? 'recorded' : 'reattached', terminal_session_id: recorded.session?.id || null },
      };
    } catch (error) {
      return {
        ...result, checked_at: checkedAt, terminal_session_id: null,
        session_record: { state: 'unavailable', error: clean(error?.code || error?.message) || 'terminal_session_record_failed' },
      };
    }
  }
  const analytics = await recordProbe(result?.result || result, null);
  return { ...result, checked_at: checkedAt, ...(analytics ? { analytics } : {}) };
}

export function createTerminalRuntimeHandlers(env, { accountId: boundAccountId, sourceClient, remoteControl = false } = {}) {
  const ownerFor = (entry) => {
    const owner = clean(boundAccountId || accountFrom(entry));
    if (!owner) throw fail('authenticated_account_required');
    return owner;
  };
  const isAgentSamRc = remoteControl === true;
  const connectionFor = (args = {}) => {
    const id = clean(args.connection_id || args.connectionId);
    if (!/^conn_[a-z0-9]+$/i.test(id)) throw fail('machine_connection_id_required');
    return id;
  };
  // Behavior gates, not name gates. A daemon qualifies by what it is and
  // what it can prove — protocol, credential, capabilities — never by
  // being the Go binary specifically. Management (rename/remove) is an
  // account-record operation open to any owned connection (ExecOS and
  // sandbox connections included); credential rotation/revocation and
  // tunnel reporting require a credential-bearing daemon connection; PTY
  // session creation requires a proven pty.sessions capability.
  const requireMachineConnection = async (entry, gate = 'manageable') => {
    const accountId = ownerFor(entry);
    const connectionId = connectionFor(entry?.args);
    const machines = await listMachines(env, accountId);
    const machine = machines.flatMap((candidate) => candidate.connections).find(
      (connection) => connection.connectionId === connectionId,
    );
    if (!machine) throw fail('machine_connection_not_found');
    const qualification = daemonQualification(machine);
    if (!qualification[gate]) {
      const error = fail('machine_capability_unavailable');
      error.daemon = qualification.daemon?.id || null;
      error.gate = gate;
      throw error;
    }
    return { accountId, connectionId, machine, qualification };
  };
  return Object.freeze({
    'terminal.execute': (entry) => executeTerminalCommand(env, entry, { remoteControl: isAgentSamRc }),
    'terminal.output.get': (entry) => isAgentSamRc
      ? getMachineTerminalOutput(env, entry)
      : getTerminalOutput(env, entry),
    'terminal.machine.list': async (entry) => {
      const accountId = ownerFor(entry);
      const client = await runtimeClient(env, accountId);
      const [machines, candidates] = await Promise.all([
        listMachines(env, accountId), client.list({ accountId }),
      ]);
      const runtimeTargets = new Map(candidates.map((candidate) => [candidate.id, candidate]));
      return machines.map((machine) => {
        const connections = machine.connections.map((connection) => {
          const candidate = runtimeTargets.get(connection.connectionId);
          return candidate
            ? { ...connection, runtimeAdapter: candidate.runtime_adapter, executionLane: candidate.lane }
            : connection;
        });
        // Keep the legacy top-level route projection, but expose every route
        // under its own instance exactly once. A route must never replace
        // the machine's identity, capabilities, or authoritative rollup.
        const primary = connections.find((connection) => connection.connectionId === machine.connectionId);
        return {
          ...machine,
          connections,
          runtimeAdapter: primary?.runtimeAdapter ?? machine.runtimeAdapter,
          executionLane: primary?.executionLane ?? machine.executionLane,
          runtimeName: primary?.runtimeName ?? null,
          authMode: primary?.authMode ?? null,
          daemon: primary?.daemon ?? null,
          connectionStatus: primary?.connectionStatus ?? null,
        };
      });
    },
    'terminal.machine.pair': (entry) => {
      const args = entry?.args || {};
      return mintMachineEnrollment(env, ownerFor(entry), {
        ...(args.name !== undefined ? { name: args.name } : {}),
        ...(args.instance_id !== undefined ? { instanceId: args.instance_id } : {}),
        ...(args.runtime_name !== undefined ? { runtimeName: args.runtime_name } : {}),
        ...(args.execution_lane !== undefined ? { executionLane: args.execution_lane } : {}),
        ...(args.substrate !== undefined ? { substrate: args.substrate } : {}),
      });
    },
    'terminal.machine.update': async (entry) => {
      const { accountId, connectionId } = await requireMachineConnection(entry, 'manageable');
      const args = entry?.args || {};
      return updateMachine(env, accountId, connectionId, {
        ...(args.name !== undefined ? { name: args.name } : {}),
        ...(args.execution_lane !== undefined ? { executionLane: args.execution_lane } : {}),
        ...(args.priority !== undefined ? { priority: args.priority } : {}),
        ...(args.endpoint_url !== undefined ? { endpointUrl: args.endpoint_url } : {}),
        ...(args.is_active !== undefined ? { isActive: args.is_active } : {}),
        ...(args.is_default !== undefined ? { isDefault: args.is_default } : {}),
      });
    },
    'terminal.machine.rotate': async (entry) => {
      const { accountId, connectionId } = await requireMachineConnection(entry, 'credentialBearing');
      return rotateMachineCredential(env, accountId, connectionId);
    },
    'terminal.machine.revoke': async (entry) => {
      const { accountId, connectionId } = await requireMachineConnection(entry, 'credentialBearing');
      return revokeMachineCredentials(env, accountId, connectionId);
    },
    'terminal.machine.remove': async (entry) => {
      const { accountId, connectionId } = await requireMachineConnection(entry, 'manageable');
      return removeMachine(env, accountId, connectionId);
    },
    'terminal.machine.tunnel': async (entry) => {
      const { accountId, connectionId } = await requireMachineConnection(entry, 'tunnelReporting');
      const args = entry?.args || {};
      return setMachineTunnel(env, accountId, connectionId, args.public_url || args.publicUrl ? {
        provider: args.provider,
        publicUrl: args.public_url || args.publicUrl,
      } : null);
    },
    'terminal.sessions.create': async (entry) => {
      const accountId = ownerFor(entry);
      const args = entry?.args || {};
      const connection = await requireMachineConnection({ ...entry, args: { ...args, connection_id: args.connection_id || args.connectionId } }, 'ptySessions');
      return createTerminalSession(env, accountId, {
        surface: clean(args.surface) || (isAgentSamRc ? 'rc' : 'web'),
        connection_id: connection.connectionId,
        cwd: args.cwd,
        shell: args.shell,
        cols: args.cols,
        rows: args.rows,
        pty_slot: args.pty_slot || args.ptySlot,
        client_id: args.client_id || args.clientId,
        ttl_seconds: args.ttl_seconds || args.ttlSeconds,
      });
    },
    'terminal.sessions.list': async (entry) => {
      const accountId = ownerFor(entry);
      const args = entry?.args || {};
      return listTerminalSessions(env, accountId, {
        connection_id: args.connection_id || args.connectionId,
        status: args.status,
      });
    },
    'terminal.sessions.input': async (entry) => {
      const args = entry?.args || {};
      return writeTerminalSessionInput(env, ownerFor(entry), args.session_id || args.sessionId, { data: args.data, enter: args.enter });
    },
    'terminal.sessions.output': async (entry) => {
      const args = entry?.args || {};
      return readTerminalSessionOutput(env, ownerFor(entry), args.session_id || args.sessionId, { offset: args.offset, limit: args.limit });
    },
    'terminal.sessions.signal': async (entry) => {
      const args = entry?.args || {};
      return signalTerminalSession(env, ownerFor(entry), args.session_id || args.sessionId, { signal: args.signal });
    },
    'terminal.sessions.close': async (entry) => {
      const accountId = ownerFor(entry);
      const args = entry?.args || {};
      if (!clean(args.session_id || args.sessionId)) fail('terminal_session_id_required');
      return closeTerminalSession(env, accountId, args.session_id || args.sessionId, { reason: args.reason });
    },
  });
}
