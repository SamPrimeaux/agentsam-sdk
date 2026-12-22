import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { writeGoogleCloudConnection } from '../../src/lib/google-cloud-connection.js';
import { resolveGoogleCloudComputeListArgs, runGcloudJson } from '../../src/lib/google-cloud-inventory.js';

function fixture(t, connection) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-gcp-inventory-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  if (connection) writeGoogleCloudConnection(connection, { home });
  return { home, env: { ...process.env, HOME: home } };
}

test('compute inventory uses saved project and identity, not ambient gcloud', async (t) => {
  const options = fixture(t, { project: 'customer-project', identity: 'customer@example.com' });
  const result = await resolveGoogleCloudComputeListArgs({ ...options, json: true });
  assert.deepEqual(result, {
    project: 'customer-project', identity: 'customer@example.com',
    args: ['compute', 'instances', 'list', '--quiet', '--project=customer-project', '--format=json', '--account=customer@example.com'],
  });
});

test('explicit project uses its saved identity mapping and explicit account overrides', async (t) => {
  const options = fixture(t, {
    project: 'primary-project', identity: 'primary@example.com',
    always_use_for_projects: { 'other-project': 'other@example.com' },
  });
  const mapped = await resolveGoogleCloudComputeListArgs({ ...options, projectId: 'other-project' });
  assert.equal(mapped.identity, 'other@example.com');
  assert.ok(mapped.args.includes('--project=other-project'));
  assert.ok(mapped.args.includes('--account=other@example.com'));
  assert.ok(mapped.args.includes('--format=table(name,zone,status,machineType)'));
  const explicit = await resolveGoogleCloudComputeListArgs({ ...options, projectId: 'other-project', account: 'explicit@example.com' });
  assert.equal(explicit.identity, 'explicit@example.com');
  assert.ok(explicit.args.includes('--account=explicit@example.com'));
});

test('unconfigured connection preserves selection of explicit project without inventing an account', async (t) => {
  const options = fixture(t);
  const result = await resolveGoogleCloudComputeListArgs({ ...options, projectId: 'explicit-project', json: true });
  assert.equal(result.identity, null);
  assert.ok(result.args.includes('--project=explicit-project'));
  assert.ok(!result.args.some((arg) => arg.startsWith('--account=')));
});

test('selected account is passed to gcloud subprocess and failure is not retried with another account', { skip: process.platform === 'win32' }, async (t) => {
  const options = fixture(t, { project: 'customer-project', identity: 'customer@example.com' });
  const bin = path.join(options.home, 'gcloud');
  fs.writeFileSync(bin, '#!/bin/sh\nprintf "%s\\n" "$@" >> "$HOME/argv.log"\nexit 7\n', { mode: 0o700 });
  options.env.PATH = options.home + path.delimiter + (options.env.PATH || '');
  const selection = await resolveGoogleCloudComputeListArgs({ ...options, json: true });
  const result = await runGcloudJson(selection.args, options.env);
  assert.equal(result.ok, false);
  assert.equal(result.code, 7);
  assert.deepEqual(fs.readFileSync(path.join(options.home, 'argv.log'), 'utf8').trim().split('\n'), selection.args);
});

