import { resolveOllamaConfig, probeOllama, probeOllamaModel } from '../commands/ollama.js';
import { createOllamaChatAdapter } from '../providers/ollama-chat.js';
import { discoverOllamaAssets } from './assets.js';
import { capabilityCard, engineInventory, engineError, normalizeChatResult, normalizeEmbedResult } from './contracts.js';
import { fetchJson, runCommand, probeEngineBinary, unsupported } from './runtime.js';

function modelNames(body) {
  return Array.isArray(body?.models) ? body.models.map((row) => ({ name: row.name || row.model || '', size: row.size || null, digest: row.digest || null })).filter((row) => row.name) : [];
}

export function createOllamaEngine(options = {}) {
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || fetch;
  const config = resolveOllamaConfig(options, env);
  return {
    id: 'ollama',
    async discover() {
      const api = await probeOllama(config, fetchImpl);
      const binary = runCommand('ollama', ['--version'], { env });
      return engineInventory({
        engineId: 'ollama', version: binary.ok ? String(binary.stdout || binary.stderr).trim() : null,
        installed: binary.installed, reachable: api.online, endpoint: config.baseUrl,
        models: api.models || [],
        capabilities: { chat: api.chat_ready, embed: api.embed_ready, 'chat.streaming': false, 'chat.tools': true, 'model.unload': true },
        evidence: [{ source: 'ollama', endpoint: config.baseUrl, status: api.status }, { source: 'offline-model-manifests', assets: discoverOllamaAssets({ env }) }],
        warnings: api.error ? [api.error] : [],
      });
    },
    async capabilities({ model } = {}) {
      const probe = await probeOllamaModel(model || config.model, config, fetchImpl);
      return capabilityCard({ engineId: 'ollama', model: model || config.model, status: probe.ok ? 'available' : 'unavailable', capabilities: {
        chat: probe.ok, 'chat.streaming': false, 'chat.tools': probe.capabilities?.includes('tools') === true,
        embed: false, 'output.json': true, 'output.json_schema': false, 'model.unload': true, 'metrics.ttft': true,
      }, evidence: [{ source: 'ollama/api/show', context_window: probe.context_window, capabilities: probe.capabilities || [] }], warnings: probe.error ? [probe.error] : [] });
    },
    async chat(params = {}) {
      const adapter = createOllamaChatAdapter({ endpoint: config.baseUrl, env, fetchImpl });
      const result = await adapter.create({ ...params, modelRecord: { provider: 'ollama', provider_model_id: params.model || config.model, context_window: params.context_window || 0 } });
      return normalizeChatResult({ ...result, timing: result.timing || {} }, 'ollama');
    },
    async embed({ model = config.embedModel, inputs = [] } = {}) {
      const values = Array.isArray(inputs) ? inputs : [inputs];
      const response = await fetchJson(`${config.baseUrl}/api/embed`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, input: values }) }, fetchImpl);
      if (!response.ok) throw engineError('LOCAL_ENGINE_EMBED_FAILED', response.error || 'Ollama embedding failed', { engine_id: 'ollama' });
      const embeddings = response.body?.embeddings || (response.body?.embedding ? [response.body.embedding] : []);
      return normalizeEmbedResult({ model, embeddings, dimensions: embeddings[0]?.length || 0 }, 'ollama');
    },
    async unload({ model } = {}) {
      const response = await fetchJson(`${config.baseUrl}/api/generate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: model || config.model, prompt: '', keep_alive: 0 }) }, fetchImpl);
      return { schema_version: 'agentsam.local-engine.v1', engine_id: 'ollama', model: model || config.model, unloaded: response.ok, status: response.ok ? 'completed' : 'unavailable', error: response.error || null };
    },
  };
}

function openAiEndpoint(options, defaultUrl) {
  const env = options.env || process.env;
  return String(options.endpoint || env[options.envKey] || env.AGENTSAM_LOCAL_ENGINE_ENDPOINT || defaultUrl).replace(/\/$/, '');
}

function createOpenAiCompatibleEngine({ id, endpoint, env = process.env, capabilities = {}, options = {} }) {
  const fetchImpl = options.fetchImpl || fetch;
  return {
    id,
    async discover() {
      const binary = probeEngineBinary(id, { ...options, env });
      const health = options.endpointCollision
        ? { ok: false, status: null, body: null, error: 'Ambiguous engine endpoint: configure distinct per-engine endpoints.' }
        : await fetchJson(`${endpoint}/v1/models`, {}, fetchImpl);
      const validModelList = health.ok && (Array.isArray(health.body?.data) || Array.isArray(health.body?.models));
      return engineInventory({
        engineId: id,
        version: binary.ok ? String(binary.stdout || binary.stderr).trim() : null,
        installed: binary.installed,
        reachable: validModelList,
        endpoint,
        models: modelNames(health.body?.data ? { models: health.body.data.map((row) => ({ name: row.id })) } : health.body),
        capabilities,
        evidence: [
          { source: 'binary-probe', command: binary.command, binary: binary.binary || null, ok: binary.ok, exit_status: binary.status, error_code: binary.error?.code || null },
          { source: 'openai-compatible', endpoint, ok: validModelList, status: health.status, engine_identity_verified: false },
        ],
        warnings: health.error ? [health.error] : !validModelList ? ['Endpoint did not return a valid model inventory.'] : ['OpenAI-compatible response proves API reachability, not engine identity.'],
      });
    },
    async capabilities({ model = null } = {}) { return capabilityCard({ engineId: id, model, status: 'unknown', capabilities, evidence: [{ source: 'adapter declaration', endpoint }], warnings: ['Model-specific capabilities require a live probe.'] }); },
    async chat({ model, messages = [], tools = [], responseFormat = null, onEvent, signal } = {}) {
      if (options.endpointCollision) throw engineError('LOCAL_ENGINE_ENDPOINT_AMBIGUOUS', 'Configure distinct per-engine endpoints.', { engine_id: id });
      const started = performance.now();
      const response = await fetchJson(`${endpoint}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, messages, tools: tools.length ? tools : undefined, response_format: responseFormat || undefined, stream: false }), signal }, fetchImpl);
      if (!response.ok) throw engineError('LOCAL_ENGINE_CHAT_FAILED', response.error || `${id} chat failed`, { engine_id: id });
      const choice = response.body?.choices?.[0] || {};
      const text = choice.message?.content || '';
      return normalizeChatResult({ model, output_text: text, tool_calls: choice.message?.tool_calls || [], usage: response.body?.usage || {}, timing: { elapsed_ms: performance.now() - started, ttft_ms: null } }, id);
    },
    async embed({ model, inputs = [], signal } = {}) {
      if (options.endpointCollision) throw engineError('LOCAL_ENGINE_ENDPOINT_AMBIGUOUS', 'Configure distinct per-engine endpoints.', { engine_id: id });
      const response = await fetchJson(`${endpoint}/v1/embeddings`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, input: inputs }), signal }, fetchImpl);
      if (!response.ok) throw engineError('LOCAL_ENGINE_EMBED_FAILED', response.error || `${id} embedding failed`, { engine_id: id });
      const embeddings = (response.body?.data || []).sort((a, b) => a.index - b.index).map((row) => row.embedding);
      return normalizeEmbedResult({ model, embeddings, dimensions: embeddings[0]?.length || 0, usage: response.body?.usage || {} }, id);
    },
    async unload({ model, signal } = {}) { return { schema_version: 'agentsam.local-engine.v1', engine_id: id, model, unloaded: false, status: 'unsupported', error: unsupported(id, 'unload').message, signal: Boolean(signal) }; },
  };
}

export function createMlxLmEngine(options = {}) {
  const endpoint = openAiEndpoint({ envKey: 'AGENTSAM_MLX_ENDPOINT', ...options }, 'http://127.0.0.1:8080');
  return createOpenAiCompatibleEngine({
    id: 'mlx-lm',
    endpoint,
    env: options.env || process.env,
    capabilities: {
      chat: true,
      'chat.streaming': false,
      embed: false,
      'runtime.mlx': process.platform === 'darwin' && process.arch === 'arm64',
      'runtime.metal': process.platform === 'darwin' && process.arch === 'arm64',
      'output.json': true,
    },
    options,
  });
}

export function createLlamaCppEngine(options = {}) {
  const endpoint = openAiEndpoint({ envKey: 'AGENTSAM_LLAMA_CPP_ENDPOINT', ...options }, 'http://127.0.0.1:8081');
  return createOpenAiCompatibleEngine({
    id: 'llama.cpp',
    endpoint,
    env: options.env || process.env,
    capabilities: {
      chat: true,
      'chat.streaming': false,
      'chat.tools': true,
      embed: true,
      'format.gguf': true,
      'runtime.metal': process.platform === 'darwin',
      'output.grammar': true,
      'output.json_schema': true,
      'model.unload': false,
    },
    options,
  });
}

function endpointIdentity(endpoint) {
  try {
    const url = new URL(endpoint);
    const host = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ? 'loopback' : url.hostname;
    return url.protocol + '//' + host + ':' + (url.port || (url.protocol === 'https:' ? '443' : '80'));
  } catch { return endpoint; }
}

export function defaultLocalEngines(options = {}) {
  const mlx = { ...options, ...options.mlx };
  const llama = { ...options, ...options.llamaCpp };
  const mlxEndpoint = openAiEndpoint({ envKey: 'AGENTSAM_MLX_ENDPOINT', ...mlx }, 'http://127.0.0.1:8080');
  const llamaEndpoint = openAiEndpoint({ envKey: 'AGENTSAM_LLAMA_CPP_ENDPOINT', ...llama }, 'http://127.0.0.1:8081');
  const collision = endpointIdentity(mlxEndpoint) === endpointIdentity(llamaEndpoint);
  return [createOllamaEngine(options), createMlxLmEngine({ ...mlx, endpoint: mlxEndpoint, endpointCollision: collision }), createLlamaCppEngine({ ...llama, endpoint: llamaEndpoint, endpointCollision: collision })];
}
