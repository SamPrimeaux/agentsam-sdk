import { cpSync, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const image = 'donalffons/opencascade.js@sha256:3069f4c2e3ab62bb82d81843bad2c0f8552ee92373208f8f655ef9bf71c0524d';
const output = path.join(root, 'src/vendor/occt');
const temp = mkdtempSync(path.join(os.tmpdir(), 'samsketch-occt-'));
const config = path.join(root, 'scripts/occt-browser.yml');

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command}_failed:${result.status ?? result.signal}`);
}

try {
  cpSync(config, path.join(temp, 'occt-browser.yml'));
  run('docker', ['image', 'inspect', image], { stdio: 'ignore' });
  run('docker', [
    'run', '--rm', '--platform', 'linux/amd64',
    '-e', 'threading=single-threaded',
    '-v', `${temp}:/src`, '-w', '/src', image, 'occt-browser.yml',
  ]);

  const generated = [
    'opencascade.samsketch.js',
    'opencascade.samsketch.wasm',
  ];
  for (const name of generated) {
    const source = path.join(temp, name);
    if (!existsSync(source)) throw new Error(`occt_build_output_missing:${name}`);
  }
  const wasmBytes = statSync(path.join(temp, 'opencascade.samsketch.wasm')).size;
  if (wasmBytes > 8 * 1024 * 1024) throw new Error(`occt_browser_wasm_budget_exceeded:${wasmBytes}`);
  for (const name of generated) {
    cpSync(path.join(temp, name), path.join(output, name));
  }
  const compressedBytes = Number(spawnSync('gzip', ['-9', '-c', path.join(output, 'opencascade.samsketch.wasm')], { encoding: 'buffer' }).stdout?.length ?? 0);
  console.log(`SamSketch browser OCCT built: ${(wasmBytes / 1024 / 1024).toFixed(2)} MiB raw, ${(compressedBytes / 1024 / 1024).toFixed(2)} MiB gzip.`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
