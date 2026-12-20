import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

test('hosted PrimeTech bundles its portable export without the optional Node entry point', async () => {
  const entry = fileURLToPath(new URL('../../../../src/plugins/primetech-hosted.js', import.meta.url));
  const result = await build({ entryPoints: [entry], platform: 'browser', format: 'esm', target: 'es2022', bundle: true, write: false, metafile: true });
  const inputs = Object.keys(result.metafile.inputs);
  assert.ok(inputs.some(file => /primetech-procedures\/src\/hosted\.js$/.test(file)));
  assert.ok(!inputs.some(file => /primetech-optional\.js$|primetech-procedures\/src\/index\.js$/.test(file)), 'the Node companion must not enter the Worker graph');
  const output = result.outputFiles[0].text;
  const hosted = await import('data:text/javascript;base64,' + Buffer.from(output).toString('base64'));
  assert.ok((await hosted.listHostedPrimeTechProcedures()).length > 0, 'the bundled hosted catalog must remain available');
});

test('hosted PrimeTech remains optional for standalone Node SDK consumers', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'agentsam-optional-hosted-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  for (const relative of ['src/plugins/primetech-hosted.js', 'packages/agentsam-architectural-intelligence/mcp/assembly.mjs']) {
    const destination = path.join(root, relative);
    mkdirSync(path.dirname(destination), { recursive: true });
    cpSync(fileURLToPath(new URL('../../../../' + relative, import.meta.url)), destination);
  }
  const hosted = await import(pathToFileURL(path.join(root, 'src/plugins/primetech-hosted.js')).href);
  assert.deepEqual(await hosted.listHostedPrimeTechProcedures(), []);
  assert.deepEqual(await hosted.executeHostedPrimeTechProcedure({}, 'account', {}), { ok: false, error: { code: 'primetech_procedures_not_installed' } });
});
