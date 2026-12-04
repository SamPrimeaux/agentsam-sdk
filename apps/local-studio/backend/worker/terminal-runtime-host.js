import { createRuntimeClient, selectRuntimeConnection } from '../../../../packages/runtime-protocol/src/client.js';
import { ADAPTERS } from '../../../../packages/runtime-protocol/src/dispatch.js';
import { createAccountProviderCredentialResolver } from './provider-credential-runtime.js';

const MAX_OUTPUT_BYTES = 1024 * 1024;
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
          oauth_scope: clean(metadata.oauth_scope || metadata.required_oauth_scope) || null,
          capabilities: parseObject(row.capabilities_json),
        };
      });
    },
  };
}

async function refreshGoogleCloudOAuth(env, input) {
  const clientId = clean(env.GOOGLE_CLIENT_ID);
  const clientSecret = clean(env.GOOGLE_CLIENT_SECRET);
  if (!clientId || !clientSecret || !clean(input?.refreshToken)) throw fail('google_cloud_oauth_refresh_not_configured');
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: input.refreshToken,
    grant_type: 'refresh_token',
  });
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body,
  });
  const tokens = await response.json().catch(() => ({}));
  if (!response.ok || !clean(tokens.access_token) || !Number(tokens.expires_in)) throw fail('google_cloud_oauth_refresh_failed');
  return tokens;
}

async function refreshCloudflareOAuth(env, input) {
  const row = await env.DB.prepare(`
    SELECT config_json FROM agentsam_plugins
     WHERE plugin_key = 'cloudflare' AND provider_key = 'cloudflare' AND plugin_kind = 'oauth'
     LIMIT 1
  `).first();
  const config = parseObject(row?.config_json);
  const tokenEndpoint = clean(config.token_endpoint || config.token_url);
  const clientId = clean(input?.metadata?.oauth_client_id || config.oauth_client_id);
  if (!tokenEndpoint || !clientId || !clean(input?.refreshToken)) throw fail('cloudflare_oauth_refresh_not_configured');
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: input.refreshToken,
    client_id: clientId,
  });
  const response = await fetch(tokenEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body,
  });
  const tokens = await response.json().catch(() => ({}));
  if (!response.ok || !clean(tokens.access_token) || !Number(tokens.expires_in)) throw fail('cloudflare_oauth_refresh_failed');
  return tokens;
}

function runtimeClient(env, accountId) {
  if (!env?.DB) throw fail('terminal_registry_unavailable');
  return createRuntimeClient({
    connectionStore: connectionStore(env, accountId),
    credentialResolver: createAccountProviderCredentialResolver(env, accountId, {
      actor: 'agentsamrc:terminal-runtime',
      oauthOwner: 'local-studio',
      oauthRefreshers: {
        google_cloud: (input) => refreshGoogleCloudOAuth(env, input),
        cloudflare: (input) => refreshCloudflareOAuth(env, input),
      },
    }),
    adapters: ADAPTERS,
    fetch: env.RUNTIME_FETCH || fetch,
    maxAttempts: 1,
  });
}

function outputBucketName(env) {
  const name = clean(env.TERMINAL_OUTPUTS_BUCKET);
  if (!name) throw fail('terminal_output_bucket_not_configured');
  return name;
}

function outputKey(accountId, jobId) {
  return `terminal-jobs/v1/${accountId}/${jobId}/output.json`;
}

async function writeJobOutput(env, accountId, jobId, result) {
  if (!env.TERMINAL_OUTPUTS?.put) throw fail('terminal_output_storage_unavailable');
  const bucket = outputBucketName(env);
  const key = outputKey(accountId, jobId);
  const body = JSON.stringify({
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
  await env.TERMINAL_OUTPUTS.put(key, body, {
    httpMetadata: { contentType: 'application/json; charset=utf-8' },
    customMetadata: { account_id: accountId, job_id: jobId, runtime_adapter: result.runtime_adapter || '' },
  });
  return `r2://${bucket}/${key}`;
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
      outputRef = await writeJobOutput(env, accountId, jobId, result);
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
    return {
      job_id: jobId,
      connection_id: result.connection_id,
      connection_name: result.connection_name,
      runtime_adapter: result.runtime_adapter,
      exit_code: result.exit_code,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
      timed_out: Boolean(result.timed_out),
      duration_ms: result.duration_ms ?? null,
      output_ref: outputRef,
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
  const jobId = clean(entry?.args?.job_id || entry?.args?.jobId);
  if (!/^tjob_[A-Za-z0-9_-]{8,80}$/.test(jobId)) throw fail('terminal_job_id_invalid');
  const row = await env.DB.prepare(`
    SELECT id, account_id, instance_id, connection_id, runtime_run_id, status,
           exit_code, failure_code, cwd, timeout_ms, output_artifact_ref,
           created_at, started_at, finished_at
      FROM terminal_jobs
     WHERE id = ? AND account_id = ?
     LIMIT 1
  `).bind(jobId, accountId).first();
  if (!row) throw fail('terminal_job_not_found');
  const ref = clean(row.output_artifact_ref);
  if (!ref) return { ...row, output_available: false };
  const bucket = outputBucketName(env);
  const prefix = `r2://${bucket}/`;
  if (!ref.startsWith(prefix)) throw fail('terminal_output_storage_unsupported');
  const key = ref.slice(prefix.length);
  if (key !== outputKey(accountId, jobId)) throw fail('terminal_output_reference_invalid');
  if (!env.TERMINAL_OUTPUTS?.get) throw fail('terminal_output_storage_unavailable');
  const object = await env.TERMINAL_OUTPUTS.get(key);
  if (!object) throw fail('terminal_output_not_found');
  if (Number(object.size || 0) > MAX_OUTPUT_BYTES) throw fail('terminal_output_too_large');
  const raw = await object.text();
  let output;
  try { output = JSON.parse(raw); } catch { output = { text: raw }; }
  return { ...row, output_available: true, output };
}

export function createTerminalRuntimeHandlers(env) {
  return Object.freeze({
    'terminal.execute': (entry) => executeTerminalCommand(env, entry),
    'terminal.output.get': (entry) => getTerminalOutput(env, entry),
  });
}
