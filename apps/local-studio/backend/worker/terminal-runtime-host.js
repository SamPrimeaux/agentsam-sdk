import { createRuntimeClient, selectRuntimeConnection } from '../../../../packages/runtime-protocol/src/client.js';
import { ADAPTERS } from '../../../../packages/runtime-protocol/src/dispatch.js';
import { createAccountProviderCredentialResolver } from './provider-credential-runtime.js';
import { parseVaultMasterKeyBytes } from '@inneranimalmedia/agentsam-vault';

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

function connectionStore(env, accountId) {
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
          i.platform, i.arch, i.capabilities_json, i.last_seen_at
        FROM terminal_connections c
        JOIN terminal_instances i
          ON i.id = c.instance_id AND i.account_id = c.account_id
        WHERE c.account_id = ? AND c.is_active = 1
        ORDER BY c.priority ASC, c.is_default DESC, c.name ASC, c.id ASC
      `).bind(accountId).all();
      return (result?.results || []).map((row) => {
        const metadata = parseObject(row.metadata_json);
        return {
          ...row,
          execution_lane: clean(metadata.execution_lane || metadata.lane) || null,
          credential_provider: clean(metadata.credential_provider || metadata.credential_service) || null,
          capabilities: parseObject(row.capabilities_json),
        };
      });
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

function runtimeClient(env, accountId) {
  if (!env?.DB) throw fail('terminal_registry_unavailable');
  return createRuntimeClient({
    connectionStore: connectionStore(env, accountId),
    credentialResolver: runtimeCredentialResolver(env, accountId),
    adapters: ADAPTERS,
    fetch: env.RUNTIME_FETCH || fetch,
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

function terminalOutputStorage(env) {
  const bucket = env?.ARTIFACTS;
  if (typeof bucket?.put !== 'function' || typeof bucket?.get !== 'function') {
    throw fail('terminal_artifact_storage_unavailable');
  }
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

async function executeTerminalCommand(env, entry) {
  const accountId = accountFrom(entry);
  const { tool, args = {}, context = {} } = entry;
  const config = parseObject(tool?.handler_config);
  const lane = clean(config.execution_lane || config.lane).toLowerCase();
  if (!['local', 'remote', 'sandbox'].includes(lane)) throw fail('terminal_execution_lane_not_configured');
  const command = clean(args.command);
  if (!command) throw fail('terminal_command_required');
  const connectionId = clean(args.connection_id || args.connectionId) || null;
  const cwd = clean(args.cwd) || null;
  const timeoutMs = Number.isInteger(args.timeout_ms) && args.timeout_ms > 0
    ? Math.min(args.timeout_ms, 30 * 60 * 1000)
    : null;
  const outputPrefix = terminalOutputPrefix(env);
  const outputRetentionDays = terminalOutputRetentionDays(env);
  const outputStorage = terminalOutputStorage(env);
  const client = runtimeClient(env, accountId);
  const candidates = await client.list({ accountId, lane });
  const selected = selectRuntimeConnection(candidates, { accountId, lane, connectionId });
  const instanceId = selected?.instance_id || null;
  const jobId = `tjob_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  const now = Math.floor(Date.now() / 1000);
  const idempotencyKey = clean(context.idempotencyKey || context.idempotency_key) || null;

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

  try {
    const result = await client.execute({
      accountId,
      lane,
      connectionId: selected.id,
      job: { command, cwd, timeout_ms: timeoutMs || undefined },
    });
    let outputRef = null;
    let outputPersistError = null;
    try {
      outputRef = await writeJobOutput(env, outputStorage, outputPrefix, accountId, jobId, result);
    } catch (error) {
      outputPersistError = clean(error?.code || error?.message || 'output_persist_failed').slice(0, 160);
    }
    const finishedAt = Math.floor(Date.now() / 1000);
    await env.DB.prepare(`
      UPDATE terminal_jobs
         SET status = 'completed', exit_code = ?, failure_code = ?, output_artifact_ref = ?,
             runtime_run_id = ?, finished_at = ?, updated_at = ?
       WHERE id = ? AND account_id = ?
    `).bind(
      Number.isInteger(result.exit_code) ? result.exit_code : null,
      outputPersistError,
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
      stdout_truncated: stdout.length > MAX_INLINE_OUTPUT_CHARS,
      stderr_truncated: stderr.length > MAX_INLINE_OUTPUT_CHARS,
      output_available: Boolean(outputRef),
      output_retention_days: outputRetentionDays,
      timed_out: Boolean(result.timed_out),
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
    throw error;
  }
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

export function createTerminalRuntimeHandlers(env) {
  return Object.freeze({
    'terminal.execute': (entry) => executeTerminalCommand(env, entry),
    'terminal.output.get': (entry) => getTerminalOutput(env, entry),
  });
}
