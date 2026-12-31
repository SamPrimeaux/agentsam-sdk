#!/usr/bin/env node
/** Verify the exact standalone RC package outside the SDK workspace.
 * Machine enrollment / revocation and daemon conformance belong to SDK/runtime gates.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const rc = path.join(repo, 'packages/agentsam-rc');
const root = mkdtempSync(path.join(tmpdir(), 'agentsam-packed-rc-'));
const args = process.argv.slice(2);
const out = args.includes('--out') ? path.resolve(args[args.indexOf('--out') + 1]) : null;
const receipt = { candidate: null, checks: [], ok: false };
const pass = (name) => { receipt.checks.push(name); console.log('PASS ' + name); };
try {
  const packedResult = JSON.parse(execFileSync('npm', ['pack', '--json', '--pack-destination', root], { cwd: rc, encoding: 'utf8' }));
  const entries = Array.isArray(packedResult) ? packedResult : Object.values(packedResult);
  assert.equal(entries.length, 1);
  const packed = entries[0];
  receipt.candidate = { filename: packed.filename, integrity: packed.integrity, version: packed.version };
  const paths = packed.files.map(f => f.path);
  assert.ok(paths.every(f => /^(bin\/|src\/|package\.json$|agentsam\.package\.json$|README\.md$|LICENSE$)/.test(f)), 'unexpected packaged file');
  for (const file of ['bin/agentsam-rc','src/index.js','src/local.js','src/remote.js','src/files.js','src/tools.js','src/manifest.js']) assert.ok(paths.includes(file), 'missing '+file);
  assert.ok(!paths.some(f => /(^|\/)(?:\.env|secrets?|fixtures?)(?:\.|\/|$)|\.pem$|\.test\./i.test(f)));
  pass('tarball contains standalone MCP source and bin only, no secrets or fixtures');
  const consumer = path.join(root, 'consumer'); mkdirSync(consumer);
  writeFileSync(path.join(consumer, 'package.json'), JSON.stringify({ name:'rc-consumer', private:true }));
  execFileSync('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', path.join(root, packed.filename)], { cwd: consumer, stdio:'inherit' });
  const manifest = JSON.parse(readFileSync(path.join(consumer,'node_modules/@inneranimalmedia/agentsam-rc/package.json'),'utf8'));
  assert.ok(!Object.keys(manifest.dependencies || {}).some(n => n.startsWith('@inneranimalmedia/')));
  const bin = path.join(consumer, 'node_modules/.bin/agentsam-rc');
  const version = execFileSync(process.execPath,[bin,'--version'],{cwd:consumer, encoding:'utf8'}).trim();
  assert.equal(version,manifest.version); pass('isolated installed bin reports exact packed version, no SDK dependency');
  const testFile=path.join(consumer,'standalone.test.mjs'); copyFileSync(path.join(rc,'tests/standalone.test.mjs'),testFile);
  const testRun = spawnSync(process.execPath,['--test',testFile],{cwd: consumer, env:{ ...process.env, RC_TEST_BIN:bin },encoding:'utf8',timeout:120000,maxBuffer:4*1024*1024});
  process.stdout.write(testRun.stdout || ''); process.stderr.write(testRun.stderr || '');
  if (out) { mkdirSync(out,{recursive:true}); writeFileSync(path.join(out,'standalone-test.log'), (testRun.stdout || '')+(testRun.stderr || '')); }
  assert.equal(testRun.status,0,testRun.error?.message || 'packed plugin acceptance failed');
  pass('installed MCP: real filesystem, process, terminal, PTY, authorization, revocation and remote forwarding');
  receipt.ok = true;
} finally {
  if (out) { mkdirSync(out,{recursive:true}); writeFileSync(path.join(out,'summary.json'), JSON.stringify(receipt,null,2)+'\n'); }
  rmSync(root,{recursive:true,force:true});
}
