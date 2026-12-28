'use strict';
// Main script embedded in the AgentSam single executable. SEA can only require
// builtins, so this stays one dependency-free file: it unpacks the embedded
// package tree once per version, then runs the ordinary (unbundled) CLI from
// disk, so SDK code needs no SEA-specific paths.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

/** Payload: gzip([4-byte header length][JSON [[relPath, size, mode]]][file bytes]). */
function unpack(payload, dest) {
  const raw = zlib.gunzipSync(payload);
  const headerLength = raw.readUInt32BE(0);
  const entries = JSON.parse(raw.subarray(4, 4 + headerLength).toString('utf8'));
  let offset = 4 + headerLength;
  for (const [rel, size, mode] of entries) {
    const file = path.resolve(dest, rel);
    if (!file.startsWith(path.resolve(dest) + path.sep)) throw new Error(`unsafe payload path: ${rel}`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, raw.subarray(offset, offset + size), { mode });
    offset += size;
  }
}

function ensureRuntime(sea, manifest) {
  const home = process.env.AGENTSAM_HOME || path.join(os.homedir(), '.agentsam');
  const root = path.join(home, 'runtime', manifest.bin);
  const dir = path.join(root, `${manifest.version}-${manifest.sha256.slice(0, 12)}`);
  const marker = path.join(dir, '.ready');
  if (fs.existsSync(marker)) return { root, dir };

  const payload = Buffer.from(sea.getRawAsset('payload'));
  if (crypto.createHash('sha256').update(payload).digest('hex') !== manifest.sha256) {
    throw new Error('embedded payload failed its sha256 check; download the executable again');
  }
  const staging = `${dir}.tmp-${process.pid}`;
  fs.rmSync(staging, { recursive: true, force: true });
  try {
    unpack(payload, staging);
    fs.writeFileSync(path.join(staging, '.ready'), `${manifest.sha256}\n`);
    fs.rmSync(dir, { recursive: true, force: true }); // left by an interrupted run
    fs.renameSync(staging, dir);
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true });
    if (!fs.existsSync(marker)) throw error; // otherwise a parallel first run won
  }
  return { root, dir };
}

/** Keep this version and the one before it; older unpacked runtimes are dead weight. */
function prune(root, keep) {
  try {
    fs.readdirSync(root)
      .map((name) => path.join(root, name))
      .filter((dir) => dir !== keep && fs.existsSync(path.join(dir, '.ready')))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
      .slice(1)
      .forEach((dir) => fs.rmSync(dir, { recursive: true, force: true }));
  } catch { /* cleanup is never fatal */ }
}

function importFromDisk(file) {
  const emitWarning = process.emitWarning;
  process.emitWarning = () => {}; // the loader constant is flagged experimental on Node 22
  let load;
  try {
    load = new vm.Script('(url) => import(url)', {
      importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
    }).runInThisContext();
    return load(pathToFileURL(file).href);
  } finally {
    process.emitWarning = emitWarning;
  }
}

async function main(sea) {
  const manifest = JSON.parse(sea.getAsset('manifest', 'utf8'));
  const { root, dir } = ensureRuntime(sea, manifest);

  // The CLI re-runs itself with `process.execPath <script>`. Inside a SEA that is
  // this binary, so act as `node` for scripts that live in the unpacked runtime.
  const first = process.argv[2];
  const asNode = first && path.isAbsolute(first) && path.resolve(first).startsWith(root + path.sep)
    && fs.existsSync(first);
  const entry = asNode ? first : path.join(dir, manifest.entry);
  process.argv.splice(1, asNode ? 2 : 1, entry);
  if (!asNode) prune(root, dir);
  await importFromDisk(entry);
}

const sea = require('node:sea');
if (sea.isSea()) {
  main(sea).catch((error) => {
    console.error(`error: ${error.message}`);
    process.exit(1);
  });
} else {
  module.exports = { unpack };
}
