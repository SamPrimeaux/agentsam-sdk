import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  LocalEngineRegistry,
  adoptAsset,
  auditAssets,
  auditLocalCompute,
  auditHost,
  createLlamaCppEngine,
  createLocalEngineRegistry,
  discoverOllamaAssets,
  createMlxLmEngine,
  createOllamaEngine,
  validateStructuredOutput,
} from '../../src/local-engine/index.js';
import { resolveEngineCommand, checkDiskAdmission } from '../../src/local-engine/runtime.js';

test('local engine registry exposes the portable engine contract', () => {
  const registry = new LocalEngineRegistry([createOllamaEngine({ env: {}, fetchImpl: async () => new Response('{}', { status: 500 }) })]);
  assert.deepEqual(registry.list(), ['ollama']);
  for (const method of ['discover', 'capabilities', 'chat', 'embed', 'unload']) assert.equal(typeof registry.get('ollama')[method], 'function');
});

test('local engine adapters are capability-shaped and portable', () => {
  assert.equal(createMlxLmEngine({ endpoint: 'http://127.0.0.1:9999' }).id, 'mlx-lm');
  assert.equal(createLlamaCppEngine({ endpoint: 'http://127.0.0.1:9998' }).id, 'llama.cpp');
});

test('structured output validation reports parse and schema validity separately', () => {
  assert.equal(validateStructuredOutput('{"answer":"ok"}', { type: 'object', required: ['answer'] }).valid, true);
  assert.equal(validateStructuredOutput('{"wrong":true}', { type: 'object', required: ['answer'] }).schema_error, 'missing_required:answer');
  assert.equal(validateStructuredOutput('{bad}', { type: 'object' }).parse_error !== null, true);
});

test('compute audit is read-only and honest on non-Apple hosts', () => {
  const result = auditLocalCompute({ platform: 'linux', arch: 'x64' });
  assert.equal(result.schema_version, 'agentsam.compute.audit.v1');
  assert.equal(result.hardware.memory.vram_bytes, null);
  assert.equal(result.hardware.apple_silicon, false);
  assert.equal(Array.isArray(result.hardware.shells), true);
});

test('host audit dispatches without Apple assumptions', () => {
  const windows = auditHost({ platform: 'win32', arch: 'x64', env: {} });
  assert.equal(windows.host.platform, 'windows');
  assert.equal(windows.memory.vram_bytes, null);
  const linux = auditHost({ platform: 'linux', arch: 'x64', env: {} });
  assert.equal(linux.host.platform, 'linux');
  assert.equal(linux.memory.unified_memory_bytes, null);
});

test('asset adoption records an external reference without copying weights', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-assets-'));
  const env = { ...process.env, AGENTSAM_HOME: path.join(root, '.agentsam') };
  const model = path.join(root, 'model.gguf');
  fs.writeFileSync(model, 'fixture-weight');
  const result = adoptAsset(model, { engine_id: 'llama.cpp', model: 'fixture' }, { env });
  assert.equal(result.copied, false);
  assert.equal(result.asset.reference, 'external');
  assert.equal(auditAssets({ env }).assets[0].exists, true);
});

test('engine errors use the canonical AgentSam error contract', async () => {
  const engine = createLlamaCppEngine({
    endpoint: 'http://127.0.0.1:9998',
    fetchImpl: async () => new Response('{}', { status: 503 }),
  });
  await assert.rejects(
    () => engine.chat({ model: 'fixture', messages: [] }),
    (error) => error?.code === 'UNAVAILABLE' && error?.envelope?.reason === 'provider_unavailable',
  );
});

test('declared streaming support stays false until adapters actually stream tokens', async () => {
  const mlx = createMlxLmEngine({ endpoint: 'http://127.0.0.1:9999' });
  const llama = createLlamaCppEngine({ endpoint: 'http://127.0.0.1:9998' });
  const mlxCaps = await mlx.capabilities({ model: 'fixture' });
  const llamaCaps = await llama.capabilities({ model: 'fixture' });
  assert.equal(mlxCaps.capabilities['chat.streaming'], false);
  assert.equal(llamaCaps.capabilities['chat.streaming'], false);
});


test('managed engine executable takes precedence over system PATH', (t) => {
  if (process.platform === 'win32') return t.skip('POSIX executable fixture');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-managed-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, AGENTSAM_HOME: root };
  const python = path.join(root, 'runtimes', 'mlx', 'bin', 'python');
  const llama = path.join(root, 'runtimes', 'llama.cpp', 'bin', 'llama-server');
  for (const executable of [python, llama]) {
    fs.mkdirSync(path.dirname(executable), { recursive: true });
    fs.writeFileSync(executable, '#!/bin/sh\nprintf "fixture-version"\n', { mode: 0o700 });
  }
  assert.equal(resolveEngineCommand('mlx-lm', { env }), python);
  assert.equal(resolveEngineCommand('llama.cpp', { env }), llama);
  assert.equal(resolveEngineCommand('mlx-lm', { env: { ...env, AGENTSAM_MLX_PYTHON: '/missing/explicit' } }), '/missing/explicit');
  return createMlxLmEngine({ env, fetchImpl: async () => new Response('{}', { status: 503 }) }).discover().then(result => {
    assert.equal(result.installed, true);
    assert.equal(result.reachable, false);
    assert.equal(result.status, 'installed');
    assert.equal(result.version, 'fixture-version');
  });
});

test('engine registry fails closed on ambiguous shared OpenAI-compatible endpoint', async () => {
  let calls = 0;
  const registry = createLocalEngineRegistry({ env: {}, mlx: { endpoint: 'http://localhost:8080', command: '/missing/python' },
    llamaCpp: { endpoint: 'http://127.0.0.1:8080', command: '/missing/llama' },
    fetchImpl: async () => { calls++; return new Response('{"data":[{"id":"fixture"}]}'); } });
  for (const id of ['mlx-lm', 'llama.cpp']) {
    const engine = registry.get(id);
    const result = await engine.discover();
    assert.equal(result.reachable, false);
    assert.deepEqual(result.models, []);
    assert.match(result.warnings[0], /Ambiguous/);
    await assert.rejects(() => engine.chat({ model: 'fixture' }), /Configure distinct/);
  }
  assert.equal(calls, 0);
  const separate = createLocalEngineRegistry({ env: {}, mlx: { command: '/missing/python' }, llamaCpp: { command: '/missing/llama' }, fetchImpl: async () => new Response('{"data":[]}') });
  const mlx = await separate.get('mlx-lm').discover();
  const llama = await separate.get('llama.cpp').discover();
  assert.notEqual(mlx.endpoint, llama.endpoint);
  assert.equal(mlx.evidence[1].engine_identity_verified, false);
});

test('offline Ollama model discovery validates retained GGUF size and manifest references', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-offline-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, AGENTSAM_HOME: path.join(root,'agent'), OLLAMA_MODELS: root };
  const digest = 'sha256:' + 'a'.repeat(64);
  const config = 'sha256:' + 'b'.repeat(64);
  const blob = path.join(root,'blobs',digest.replace(':','-'));
  const manifest = path.join(root,'manifests','registry.ollama.ai','library','fixture','latest');
  fs.mkdirSync(path.dirname(blob), { recursive: true });
  fs.mkdirSync(path.dirname(manifest), { recursive: true });
  fs.writeFileSync(blob, 'GGUF12345678');
  fs.writeFileSync(path.join(root,'blobs',config.replace(':','-')), 'abc');
  fs.writeFileSync(manifest, JSON.stringify({ config: { digest: config, size: 3 }, layers: [{ digest, size: 12, mediaType: 'application/vnd.ollama.image.model' }] }));
  const assets = discoverOllamaAssets({ env });
  assert.equal(assets.length, 1);
  assert.equal(assets[0].validation, 'manifest_sizes_and_gguf_header');
  assert.equal(assets[0].runtime_compatible, null);
  assert.equal(assets[0].digest_verified, false);
  assert.equal(auditAssets({ env }).assets.length, 0);
  assert.equal(auditAssets({ env }).discovered.some(a => a.canonical_path === blob), true);
  fs.truncateSync(blob, 4);
  assert.equal(discoverOllamaAssets({ env })[0].validation, 'incomplete_or_unrecognized');
});

test('disk admission reports missing storage and configurable floor without inventing measurements', () => {
  const missing = checkDiskAdmission(path.join(os.tmpdir(), 'no-such-volume-' + process.pid), {});
  assert.equal(missing.available_bytes, null);
  assert.equal(missing.allowed, false);
  assert.ok(missing.reason);
  const denied = checkDiskAdmission(os.tmpdir(), { AGENTSAM_LOCAL_MIN_FREE_BYTES: String(Number.MAX_SAFE_INTEGER) });
  assert.equal(denied.allowed, false);
  assert.throws(() => checkDiskAdmission(os.tmpdir(), { AGENTSAM_LOCAL_MIN_FREE_BYTES: 'invalid' }));
});


test('HTTP success alone does not prove a valid engine model inventory', async () => {
  const engine = createLlamaCppEngine({ command: '/missing/llama', fetchImpl: async () => new Response('<html>not an inference API</html>') });
  const row = await engine.discover();
  assert.equal(row.reachable, false);
  assert.equal(row.status, 'unavailable');
  assert.match(row.warnings[0], /valid model inventory/);
});
