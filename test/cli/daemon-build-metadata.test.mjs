import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { agentsamdBuildLdflags } from '../../src/go/build-metadata.js';

test('daemon link flags identify source distribution, not containing customer repository', (t) => {
  const customer = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsamd-build-'));
  t.after(() => fs.rmSync(customer, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd: customer });
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '--allow-empty', '-qm', 'customer'], { cwd: customer });
  const root = path.join(customer, 'node_modules', '@inneranimalmedia', 'agentsam-sdk');
  const runtime = path.join(root, 'runtime');
  fs.mkdirSync(runtime, { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({name: '@inneranimalmedia/agentsam-sdk', version: '2.6.21'}));
  fs.writeFileSync(path.join(runtime, 'go.mod'), 'module test\n');
  fs.writeFileSync(path.join(runtime, 'go.sum'), 'test checksum');
  const flags = agentsamdBuildLdflags(root, runtime, '2026-01-01T00:00:00Z');
  assert.match(flags, /BuildPackage=@inneranimalmedia\/agentsam-sdk/);
  assert.match(flags, /BuildVersion=2\.6\.21/);
  assert.match(flags, /BuildCommit= /);
  assert.match(flags, /BuildSource=tree:sha256:[a-f0-9]{64}/);
  assert.match(flags, /BuildTime=2026-01-01T00:00:00Z/);
  fs.writeFileSync(path.join(runtime, 'go.sum'), 'changed checksum');
  assert.notEqual(flags, agentsamdBuildLdflags(root, runtime, '2026-01-01T00:00:00Z'));
});
