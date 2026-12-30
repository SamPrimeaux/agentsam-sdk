import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { buildAppInventory, buildDeliveryInventory, formatAppInventory } from '../../src/commands/app-inventory.js';
import { runApp } from '../../src/commands/app.js';
import { parseWranglerJsoncBindings } from '../../src/knowledge/wrangler-binding-discovery.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('source inventory distinguishes app identities from modules, providers, and SDK packages', () => {
  const inventory = buildAppInventory(ROOT);

  assert.equal(inventory.counts.applications, 7);
  assert.equal(inventory.counts.modules, 4);
  assert.equal(inventory.counts.providers, 2);
  assert.equal(inventory.counts.appScopedSupportingPackages, 4);
  assert.equal(inventory.appScopedSupportingPackages.find(row => row.id === 'agentsamd').kind, 'daemon');
  assert.equal(inventory.appScopedSupportingPackages.find(row => row.id === 'agentsam-go-worker').kind, 'service');
  assert.equal(inventory.sdkPackages.find(row => row.id === 'agentsam-rc').kind, 'plugin');
  assert.equal(inventory.sdkPackages.find(row => row.id === 'agentsam-connector-cloudflare').kind, 'provider-connector');
  assert.equal(inventory.sdkPackages.find(row => row.id === 'iamscene').kind, 'engine');
  assert.equal(inventory.sdkPackages.find(row => row.id === 'agentsam-contracts').kind, 'contracts-package');
  assert.equal(inventory.sdk.kind, 'sdk-cli');
  assert.equal(inventory.modules.find(row => row.id === 'product-studio').missingImplementationPaths.length, 0);
  assert.equal(inventory.counts.nativeApplications, 3);
  const native = inventory.nativeApplications.find(row => row.appId === 'local-studio');
  assert.equal(native.name, 'AgentSam');
  assert.equal(native.id, 'com.inneranimalmedia.local-studio');
  assert.equal(native.installation.status, 'not-probed');
  assert.equal(native.sidecars.find(row => row.id === 'agentsamd-rust').role, 'runtime-implementation');
  assert.ok(native.includedApps.includes('moviemode'));
  assert.ok(inventory.hostedApplications.some(row => row.appId === 'local-studio' && row.origin === 'https://agentsam.inneranimalmedia.com' && row.deployment.status === 'not-verified'));
  assert.ok(inventory.infrastructureResources.some(row => row.driver === 'd1' && row.binding === 'DB' && row.selectable === false));
  assert.equal(
    inventory.appScopedSupportingPackages.find((item) => item.id === 'agentsam-sandbox-worker')?.sourceDirectory,
    'apps/agentsam-sandbox-worker',
  );

  assert.deepEqual(
    inventory.applications.map((item) => item.id).sort(),
    ['cad-creator', 'design-canvas', 'ecommerce-cms-agentsam', 'goalguru', 'local-studio', 'moviemode', 'samsketch'],
  );

  const moviemode = inventory.applications.find((item) => item.id === 'moviemode');
  assert.equal(moviemode.sourceDirectory, 'apps/agentsam-copro-studio');
  assert.equal(moviemode.package.nameMatch, true);
  assert.equal(moviemode.directoryIdMatch, 'declared-exception');
  assert.ok(moviemode.declaredModules.some((item) => item.id === 'copro'));

  const goalguru = inventory.applications.find((item) => item.id === 'goalguru');
  assert.equal(goalguru.sourceDirectory, 'packages/agentsam-goalguru');
  assert.equal(goalguru.installDeclaration, 'install-supported-declared');

  const forms = inventory.modules.find((item) => item.id === 'agentsamforms');
  assert.equal(forms.ownerAppId, 'ecommerce-cms-agentsam');
  assert.equal(forms.declaredRuntimeHostAppId, 'local-studio');
  assert.equal(forms.runtimeHostAppId, 'local-studio');
  assert.equal(forms.implementationRoot, 'apps/local-studio');
  assert.equal(forms.missingImplementationPaths.length, 0);

  const samspeaks = inventory.modules.find((item) => item.id === 'samspeaks');
  assert.equal(samspeaks.ownerAppId, 'moviemode');
  assert.equal(samspeaks.installable, false);

  assert.equal(inventory.providers.find((item) => item.id === 'completeful').ownerAppId, 'ecommerce-cms-agentsam');
  assert.equal(inventory.providers.find((item) => item.id === 'resend').ownerAppId, 'ecommerce-cms-agentsam');

  assert.equal(inventory.implementationFamilies.copro.length, 10);
  assert.equal(inventory.implementationFamilies.iamscene[0].sourceDirectory, 'packages/iamscene');
  assert.equal(inventory.implementationFamilies.databaseEditor[0].sourceDirectory, 'packages/agentsam-database-editor');
  assert.equal(moviemode.declaredModules.find(item => item.id === 'copro').packageRelationship, 'host-package');
  assert.equal(inventory.warnings.some(warning => warning.includes('module copro using the same npm package')), false);
  assert.equal(inventory.unclassifiedWorkspaces.length, 0);
  assert.ok(inventory.examples.some(row => row.sourceDirectory === 'examples/hyperspace-demo'));
  assert.equal(inventory.sdkPackages.find(row => row.id === 'runtime-protocol').kind, 'runtime-contract');
  assert.equal(inventory.warnings.some((warning) => warning.includes('moviemode uses the declared directory_id_exception')), false);
  assert.equal(inventory.warnings.some((warning) => warning.includes('goalguru uses the declared directory_id_exception')), false);
});

test('inventory reports unreadable package manifests through the canonical AgentSam error envelope', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-app-inventory-'));
  try {
    const appDir = path.join(tempRoot, 'apps', 'local-studio');
    fs.mkdirSync(appDir, { recursive: true });
    fs.copyFileSync(
      path.join(ROOT, 'apps', 'local-studio', 'agentsam.app.json'),
      path.join(appDir, 'agentsam.app.json'),
    );
    fs.writeFileSync(path.join(appDir, 'package.json'), '{ invalid json');

    assert.throws(() => buildAppInventory(tempRoot), (error) => {
      assert.equal(error.envelope?.reason, 'execution_failed');
      assert.equal(error.envelope?.domain, 'tool');
      assert.match(error.message, /Unable to read .*package\.json/);
      return true;
    });
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('inventory CLI supports JSON and human-readable output without changing app list semantics', async () => {
  let jsonOutput = '';
  await runApp(['inventory', '--json'], {
    root: ROOT,
    noExit: true,
    write: (value) => { jsonOutput += value; },
  });
  const parsed = JSON.parse(jsonOutput);
  assert.equal(parsed.counts.applications, 7);
  assert.equal(parsed.counts.modules, 4);

  const human = formatAppInventory(parsed);
  assert.match(human, /APPLICATION IDENTITIES/);
  assert.match(human, /EMBEDDED MODULES/);
  assert.match(human, /PROVIDER INTEGRATIONS/);
  assert.match(human, /not proof of installability/);

  let listOutput = '';
  const listed = await runApp(['list'], {
    root: ROOT,
    noExit: true,
    write: (value) => { listOutput += value; },
  });
  assert.equal(listed.length, 7);
  assert.match(listOutput, /manifest-registered identities/);
  assert.match(listOutput, /not an installability or release check/);
});

test('bundle inventory option displays actual composition and rejects unknown options instead of ignoring them', async () => {
  let output = '';
  await runApp(['inventory', '--bundles'], { root: ROOT, noExit: true, write: value => { output += value; } });
  assert.match(output, /Included apps:.*moviemode/);
  assert.match(output, /runtime-implementation: agentsamd-rust/);
  await assert.rejects(runApp(['inventory', '--fake'], { root: ROOT, noExit: true }), /Unknown app inventory option/);
  await assert.rejects(runApp(['list', '--deployed'], { root: ROOT, noExit: true }), /Unknown app list option/);
});

test('macOS installation evidence uses the native bundle ID and does not imply a verified release', () => {
  const apps = buildAppInventory(ROOT).applications;
  const options = { installed: true, platform: 'darwin', find: ({ bundleId }) => bundleId === 'com.inneranimalmedia.local-studio' ? '/Applications/AgentSam.app' : null,
    exec: () => JSON.stringify({ CFBundleIdentifier: 'com.inneranimalmedia.local-studio', CFBundleShortVersionString: '2.6.23' }) };
  const delivery = buildDeliveryInventory(ROOT, apps, options);
  const native = delivery.nativeApplications.find(row => row.appId === 'local-studio');
  assert.equal(native.installation.status, 'observed');
  assert.equal(native.installation.version, '2.6.23');
  assert.equal(native.release.status, 'not-verified');
  const wrong = buildDeliveryInventory(ROOT, apps, { ...options, exec: () => JSON.stringify({ CFBundleIdentifier: 'unrelated' }) });
  assert.equal(wrong.nativeApplications.find(row => row.appId === 'local-studio').installation.status, 'unverified');
});

test('Wrangler JSONC storage inventory handles environments and does not return credential vars', () => {
  const rows = parseWranglerJsoncBindings(`{
    // A config is a declaration, not a live provider resource.
    "d1_databases":[{"binding":"DB","database_name":"test"}],
    "vars":{"SECRET":"never-return"},
    "env":{"preview":{"kv_namespaces":[{"binding":"CACHE","id":"preview"}]}},
  }`, 'wrangler.jsonc');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].driver, 'd1');
  assert.equal(rows[1].environment, 'preview');
  assert.equal(rows[1].driver, 'kv');
  assert.equal(JSON.stringify(rows).includes('never-return'), false);
  assert.throws(() => parseWranglerJsoncBindings('{invalid', 'broken.jsonc'), /invalid_wrangler_config/);
});
