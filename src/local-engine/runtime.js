import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { agentsamHome } from './assets.js';
import { engineError } from './contracts.js';

export function executable(command, env = process.env) {
  if (!command) return null;
  if (path.isAbsolute(command)) {
    try { fs.accessSync(command, fs.constants.X_OK); return fs.statSync(command).isFile() ? command : null; } catch { return null; }
  }
  const finder = process.platform === 'win32' ? 'where' : 'which';
  const result = spawnSync(finder, [command], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env });
  return result.status === 0 ? String(result.stdout || '').split(/\r?\n/).map((x) => x.trim()).find(Boolean) || null : null;
}

// Resolve the managed installation before the system interpreter. Explicit
// overrides are authoritative, including when unavailable.
export function resolveEngineCommand(id, options = {}) {
  const env = options.env || process.env;
  const root = agentsamHome(env);
  const platform = options.platform || process.platform;
  const bin = platform === 'win32' ? 'Scripts' : 'bin';
  const python = platform === 'win32' ? 'python.exe' : 'python';
  const override = options.command || (id === 'mlx-lm' ? env.AGENTSAM_MLX_PYTHON : id === 'llama.cpp' ? env.AGENTSAM_LLAMA_CPP_SERVER : null);
  if (override) return override;
  const candidates = id === 'mlx-lm'
    ? [path.join(root, 'runtimes', 'mlx', bin, python), 'python3']
    : id === 'llama.cpp'
      ? [path.join(root, 'runtimes', 'llama.cpp', bin, 'llama-server'), path.join(root, 'runtimes', 'llama-cpp', bin, 'llama-server'), 'llama-server', ...(platform === 'darwin' ? ['/opt/homebrew/bin/llama-server', '/usr/local/bin/llama-server'] : [])]
      : ['ollama'];
  return candidates.find(candidate => executable(candidate, env)) || candidates.at(-1);
}

export function probeEngineBinary(id, options = {}) {
  const command = resolveEngineCommand(id, options);
  const args = options.versionArgs || (id === 'mlx-lm'
    ? ['-c', 'import importlib.metadata as m; print(m.version("mlx-lm"))']
    : ['--version']);
  const result = runCommand(command, args, options);
  // A Python executable alone is not evidence of MLX-LM being installed.
  return { ...result, installed: id === 'mlx-lm' ? result.ok : result.installed };
}

export function diskAvailability(target) {
  try {
    const stat = fs.statfsSync(target, { bigint: true });
    return { path: target, available_bytes: Number(stat.bavail * stat.bsize), reason: null };
  } catch (error) {
    return { path: target, available_bytes: null, reason: error.code || 'measurement_unavailable' };
  }
}

export function checkDiskAdmission(target, env = process.env) {
  const disk = diskAvailability(target);
  const raw = env.AGENTSAM_LOCAL_MIN_FREE_BYTES;
  const minimum = raw == null || raw === '' ? 0 : Number(raw);
  if (!Number.isSafeInteger(minimum) || minimum < 0) throw new Error('AGENTSAM_LOCAL_MIN_FREE_BYTES must be a nonnegative integer');
  return { ...disk, minimum_bytes: minimum, allowed: disk.available_bytes !== null && disk.available_bytes >= minimum };
}

export function runCommand(command, args = [], options = {}) {
  const binary = options.binary || executable(command, options.env || process.env);
  if (!binary) return { ok: false, installed: false, command, args, stdout: '', stderr: '', status: null };
  const result = spawnSync(binary, args, {
    encoding: 'utf8',
    env: options.env || process.env,
    timeout: options.timeout || 3000,
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: options.maxBuffer || 4 * 1024 * 1024,
  });
  return { ok: result.status === 0, installed: true, command, args, binary, stdout: String(result.stdout || ''), stderr: String(result.stderr || ''), status: result.status, error: result.error || null };
}

export async function fetchJson(url, init = {}, fetchImpl = fetch) {
  try {
    const response = await fetchImpl(url, { ...init, signal: init.signal || AbortSignal.timeout(3000) });
    const text = await response.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = null; }
    if (!response.ok) return { ok: false, status: response.status, body, error: `HTTP ${response.status}` };
    return { ok: true, status: response.status, body };
  } catch (error) {
    return { ok: false, status: null, body: null, error: error?.message || String(error) };
  }
}

export function unsupported(engineId, operation) {
  return engineError('LOCAL_ENGINE_UNSUPPORTED', `${engineId} does not support ${operation}`, { engine_id: engineId, operation });
}
