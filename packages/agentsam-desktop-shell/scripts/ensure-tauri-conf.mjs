#!/usr/bin/env node
// src-tauri/tauri.conf.json is generated from manifests/local-studio.json and is not
// tracked. Anything that reads it calls ensureTauriConf() first; if the file is
// missing or inconsistent with the manifest it is generated config-only (no icon work, no sidecar builds).
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SHELL_ROOT = path.resolve(here, '..');
export const TAURI_CONF = path.join(SHELL_ROOT, 'src-tauri', 'tauri.conf.json');

export function ensureTauriConf({ brand = 'local-studio' } = {}) {
  if (existsSync(TAURI_CONF)) {
    try {
      const manifest = JSON.parse(readFileSync(path.join(SHELL_ROOT, 'manifests', `${brand}.json`), 'utf8'));
      const config = JSON.parse(readFileSync(TAURI_CONF, 'utf8'));
      if (config.version === manifest.version && config.identifier === manifest.bundle_identifier) return TAURI_CONF;
    } catch {
      // An invalid generated config is disposable; the canonical manifest is not.
    }
  }
  const result = spawnSync(process.execPath, [path.join(here, 'build-brand.mjs'), brand, '--config-only'], {
    cwd: SHELL_ROOT,
    encoding: 'utf8',
  });
  if (result.status !== 0 || !existsSync(TAURI_CONF)) {
    throw new Error('could not generate tauri.conf.json: ' + (result.stderr || result.stdout || 'unknown error').trim());
  }
  return TAURI_CONF;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(ensureTauriConf());
}
