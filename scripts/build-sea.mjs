#!/usr/bin/env node
/**
 * Build a standalone AgentSam executable (Node SEA) for the SDK or any package
 * with a `bin`. The payload is what `npm install` of the packed package would
 * produce, so the executable and the npm install run the same files.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SENTINEL = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';
const POSTJECT = 'postject@1.0.0-alpha.6';
const windows = process.platform === 'win32';
const npm = windows ? 'npm.cmd' : 'npm';
const npx = windows ? 'npx.cmd' : 'npx';

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const run = (command, args, options = {}) =>
  execFileSync(command, args, { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', shell: windows, maxBuffer: 1 << 28, ...options });

/** name -> directory for every package in this repository. */
function localPackages() {
  const found = new Map();
  for (const group of ['packages', 'packages/connectors', 'packages/providers', 'apps']) {
    const base = path.join(root, group);
    if (!fs.existsSync(base)) continue;
    for (const name of fs.readdirSync(base)) {
      const manifest = path.join(base, name, 'package.json');
      if (fs.existsSync(manifest)) found.set(readJson(manifest).name, path.join(base, name));
    }
  }
  return found;
}

/** The target package plus every repository package it depends on, transitively. */
export function packageClosure(dir, local = localPackages()) {
  const seen = new Set([path.resolve(dir)]);
  for (const current of seen) {
    const pkg = readJson(path.join(current, 'package.json'));
    for (const name of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) {
      if (local.has(name)) seen.add(local.get(name));
    }
  }
  return [...seen];
}

export function packTree(base) {
  const entries = [];
  const bodies = [];
  const walk = (rel) => {
    const names = fs.readdirSync(path.join(base, rel), { withFileTypes: true });
    for (const item of names.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const child = rel ? `${rel}/${item.name}` : item.name;
      if (item.name === '.bin') continue; // npm shims: symlinks nothing here needs
      if (item.isDirectory()) walk(child);
      else if (item.isSymbolicLink()) throw new Error(`unexpected symlink in payload: ${child}`);
      else {
        const body = fs.readFileSync(path.join(base, child));
        entries.push([child, body.length, fs.statSync(path.join(base, child)).mode & 0o777]);
        bodies.push(body);
      }
    }
  };
  walk('');
  const header = Buffer.from(JSON.stringify(entries));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(header.length);
  return zlib.gzipSync(Buffer.concat([length, header, ...bodies]), { level: 9 });
}

function parseArgs(argv) {
  const options = { package: root, outDir: path.join(root, 'dist/sea'), node: process.execPath };
  const flags = { '--package': 'package', '--bin': 'bin', '--out-dir': 'outDir', '--output': 'output', '--node': 'node' };
  for (let i = 0; i < argv.length; i += 2) {
    const key = flags[argv[i]];
    if (!key || !argv[i + 1]) throw new Error(`unknown or incomplete argument: ${argv[i]}`);
    options[key] = argv[i] === '--bin' || argv[i] === '--output' ? argv[i + 1] : path.resolve(argv[i + 1]);
  }
  return options;
}

export function build(options) {
  const pkg = readJson(path.join(options.package, 'package.json'));
  const bins = typeof pkg.bin === 'string' ? { [pkg.name.split('/').pop()]: pkg.bin } : pkg.bin || {};
  const bin = options.bin || Object.keys(bins)[0];
  if (!bins[bin]) throw new Error(`${pkg.name} has no bin${bin ? ` named ${bin}` : ''}; nothing to make executable`);

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-sea-'));
  try {
    const packs = path.join(work, 'packs');
    const stage = path.join(work, 'stage');
    fs.mkdirSync(packs);
    fs.mkdirSync(stage);
    for (const dir of packageClosure(options.package)) {
      run(npm, ['pack', '--pack-destination', packs], { cwd: dir });
    }
    fs.writeFileSync(path.join(stage, 'package.json'), '{"private":true}\n');
    run(npm, ['install', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund',
      ...fs.readdirSync(packs).map((name) => path.join(packs, name))], { cwd: stage });

    const payload = packTree(path.join(stage));
    const manifest = {
      bin,
      version: pkg.version,
      entry: path.posix.join('node_modules', pkg.name, bins[bin]),
      sha256: crypto.createHash('sha256').update(payload).digest('hex'),
    };
    const files = { payload: path.join(work, 'payload'), manifest: path.join(work, 'manifest'), blob: path.join(work, 'sea.blob') };
    fs.writeFileSync(files.payload, payload);
    fs.writeFileSync(files.manifest, JSON.stringify(manifest));
    fs.writeFileSync(path.join(work, 'sea-config.json'), JSON.stringify({
      main: path.join(root, 'scripts/sea/launcher.cjs'),
      output: files.blob,
      disableExperimentalSEAWarning: true,
      useSnapshot: false,
      useCodeCache: false, // keeps the blob valid when --node targets another platform
      assets: { payload: files.payload, manifest: files.manifest },
    }));
    run(process.execPath, ['--experimental-sea-config', path.join(work, 'sea-config.json')]);

    const targetWindows = options.node.endsWith('.exe');
    const mac = process.platform === 'darwin';
    const output = path.join(options.outDir,
      options.output || `${bin}-${process.platform}-${process.arch}${targetWindows ? '.exe' : ''}`);
    // Homebrew and distro builds keep Node in a shared library and cannot be injected.
    if (!fs.readFileSync(options.node).includes(SENTINEL)) {
      throw new Error(`${options.node} cannot host a SEA; use an official nodejs.org build (nvm installs those) or pass --node <binary>`);
    }
    fs.mkdirSync(options.outDir, { recursive: true });
    fs.copyFileSync(options.node, output);
    fs.chmodSync(output, 0o755);
    if (mac) run('codesign', ['--remove-signature', output]);
    run(npx, ['--yes', POSTJECT, output, 'NODE_SEA_BLOB', files.blob, '--sentinel-fuse', SENTINEL,
      ...(mac ? ['--macho-segment-name', 'NODE_SEA'] : [])]);
    if (mac) run('codesign', ['--sign', '-', output]);

    const digest = crypto.createHash('sha256').update(fs.readFileSync(output)).digest('hex');
    fs.writeFileSync(`${output}.sha256`, `${digest}  ${path.basename(output)}\n`);
    return { output, bin, version: pkg.version, bytes: fs.statSync(output).size, sha256: digest };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  if (process.argv.includes('--help')) {
    console.log('node scripts/build-sea.mjs [--package <dir>] [--bin <name>] [--out-dir <dir>] [--output <file>] [--node <target node binary>]');
  } else {
    console.log(JSON.stringify(build(parseArgs(process.argv.slice(2))), null, 2));
  }
}
