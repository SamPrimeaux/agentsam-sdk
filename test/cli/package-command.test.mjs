import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { getCliCommand } from '../../src/cli/command-catalog.js';
import {
  auditPackages,
  collectPackageManifests,
  buildPublishPlan,
  orderPublicPackageVerification,
  resolvePackageRoot,
  verifyPackage,
} from '../../src/commands/package.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('package command resolves the repository it is invoked from instead of the installed SDK root', () => {
  assert.equal(resolvePackageRoot(path.join(root, 'packages/agentsam-settings')), root);
});

test('package command is catalogued as package.audit', () => {
  const entry = getCliCommand('package');
  assert.equal(entry?.id, 'package');
  assert.equal(entry?.operation, 'package.audit');
});

test('package audit discovers explicit public package intent offline', async () => {
  const report = await auditPackages({ root, publicOnly: true, offline: true });
  const ide = report.packages.find((pkg) => pkg.name === '@inneranimalmedia/agentsam-ide');
  const goap = report.packages.find((pkg) => pkg.name === '@inneranimalmedia/agentsam-goap');

  assert.ok(ide);
  assert.equal(ide.public_intent, true);
  assert.equal(ide.registry.checked, false);
  assert.equal(ide.state, 'public_candidate_unchecked');

  assert.ok(goap);
  assert.equal(goap.public_intent, true);

  const settings = report.packages.find((pkg) => pkg.name === '@inneranimalmedia/agentsam-settings');
  assert.ok(settings);
  assert.equal(settings.state, 'public_candidate_unchecked');
  assert.deepEqual(settings.raw_typescript_entrypoints, []);
  assert.deepEqual(settings.structural_blockers, []);
  // Key Manager deliberately ships React JSX/TSX source for the consumer bundler.
  const keyManager = report.packages.find((pkg) => pkg.name === '@inneranimalmedia/agentsam-key-manager');
  assert.ok(keyManager);
  assert.equal(keyManager.state, 'public_candidate_unchecked');
  assert.deepEqual(keyManager.raw_typescript_entrypoints, ['./src/pages/SettingsKeysPage.tsx']);
  assert.deepEqual(keyManager.structural_blockers, []);
});

test('complete offline verification is distinct from registry-authorized publication', async () => {
  const audit = await auditPackages({ root, publicOnly: true, offline: true });
  const ordered = orderPublicPackageVerification(audit);
  const order = new Map(ordered.map((row, index) => [row.name, index]));
  assert.equal(ordered.length, audit.total);
  assert.equal(order.size, audit.total);
  assert.ok(order.get('@inneranimalmedia/agentsam-assets-core') < order.get('@inneranimalmedia/agentsam-content'));
  assert.ok(order.get('@inneranimalmedia/agentsam-key-manager') < order.get('@inneranimalmedia/agentsam-settings'));
  const publish = await buildPublishPlan({ root, offline: true });
  assert.equal(publish.publish_order.length, 0);
  assert.ok(publish.blocked.some(row => row.state === 'blocked_registry_unchecked'));
  assert.throws(() => orderPublicPackageVerification({...audit, total: audit.total + 1}), /inventory_invalid/);
  const duplicate = [...audit.packages, audit.packages[0]];
  assert.throws(() => orderPublicPackageVerification({...audit, total: duplicate.length, packages: duplicate}), /inventory_invalid/);
  const blocked = audit.packages.map((p,i) => i ? p : {...p, structural_blockers:['invalid']});
  assert.throws(() => orderPublicPackageVerification({...audit, packages: blocked}), /inventory_invalid/);
});

test('publish plan orders public internal dependencies before dependents', async () => {
  const plan = await buildPublishPlan({ root, offline: true });
  const byName = new Map(plan.publish_order.map((row) => [row.name, row.order]));

  if (byName.has('@inneranimalmedia/agentsam-assets-core') && byName.has('@inneranimalmedia/agentsam-content')) {
    assert.ok(
      byName.get('@inneranimalmedia/agentsam-assets-core') <
      byName.get('@inneranimalmedia/agentsam-content')
    );
  }
});

test('package verify proves the graduated agentsam-ide package', async () => {
  const report = await verifyPackage('@inneranimalmedia/agentsam-ide', {
    root,
    offline: true,
  });

  assert.equal(report.package.public_intent, true);
  assert.ok(report.gates.some((gate) => gate.gate === 'build'));
  assert.ok(report.gates.some((gate) => gate.gate === 'typecheck'));
  assert.ok(report.gates.some((gate) => gate.gate === 'test'));
  assert.ok(report.gates.some((gate) => gate.gate === 'pack'));
  assert.equal(report.ok, true);
  assert.deepEqual(report.blockers, []);
});

test('package discovery excludes hidden and nested Git worktrees', () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-package-discovery-'));
  try {
    for (const dir of ['packages/live', '.muse/worktrees/copy/packages/live', 'nested/packages/live']) {
      const target = path.join(fixture, dir);
      fs.mkdirSync(target, { recursive: true });
      fs.writeFileSync(path.join(target, 'package.json'), JSON.stringify({ name: '@inneranimalmedia/live', version: '1.0.0' }));
    }
    fs.writeFileSync(path.join(fixture, 'nested/.git'), 'gitdir: elsewhere');
    assert.deepEqual(collectPackageManifests(fixture).map(row => row.relativeDir), ['packages/live']);
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});
