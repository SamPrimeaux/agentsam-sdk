import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { computeBuildFingerprint, isBuildCacheCurrent, DEFAULT_MANIFEST, LOCAL_STUDIO, REPO_ROOT, planIncludedApps } from './build-included-apps.mjs';

function fakeRepo(apps, included) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'included-apps-'));
  for (const [dir, manifest] of Object.entries(apps)) {
    fs.mkdirSync(path.join(root, 'apps', dir), { recursive: true });
    fs.writeFileSync(path.join(root, 'apps', dir, 'agentsam.app.json'), JSON.stringify(manifest));
  }
  const manifestPath = path.join(root, 'desktop.json');
  fs.writeFileSync(manifestPath, JSON.stringify({ included_apps: included }));
  return { root, manifestPath };
}
const embed = (stage, extra = {}) => ({ stage, build: { command: ['npm', 'run', 'build', '--', '--base={base}'], output: 'dist', ...extra } });
const plan = (apps, included) => {
  const { root, manifestPath } = fakeRepo(apps, included);
  return planIncludedApps({ repoRoot: root, manifestPath });
};

test('real repo: included apps resolve from their own manifests', () => {
  const { plans } = planIncludedApps();
  const manifest = JSON.parse(fs.readFileSync(DEFAULT_MANIFEST, 'utf8'));
  assert.deepEqual(
    [...plans.filter((p) => p.kind === 'app').map((p) => p.id), ...planIncludedApps().hostApps.map((p) => p.id)].sort(),
    [...manifest.included_apps].sort(),
  );
  assert.deepEqual(planIncludedApps().hostApps.map((p) => p.id), ['goalguru']);
  assert.deepEqual(plans.filter((p) => p.kind === 'module').map((p) => p.id),
    manifest.included_modules.map((m) => m.id));
  const cad = plans.find((p) => p.id === 'cad-creator');
  assert.ok(cad, 'cad-creator must stay included');
  assert.equal(cad.base, '/cad-creator/');
  assert.ok(cad.command.includes('--base=/cad-creator/'));
  assert.ok(cad.cwd.endsWith(path.join('apps', 'cad-creator')));
  assert.ok(cad.output.endsWith(path.join('frontend', 'dist')));
  assert.ok(cad.publicDir.endsWith(path.join('frontend', 'public', 'cad-creator')));
  const movie = plans.find((p) => p.id === 'moviemode');
  assert.ok(movie, 'MovieMode must be an included application');
  assert.equal(movie.base, '/moviemode/');
  assert.equal(movie.kind, 'app');
  assert.equal(plans.find(p => p.id === 'samspeaks')?.owner_app_id, 'moviemode');
  assert.deepEqual(movie.command.slice(-1), ['--base=/moviemode/']);
  assert.ok(movie.output.endsWith(path.join('agentsam-copro-studio', 'dist')));
  assert.equal(movie.publicMounts.length, 1);
  assert.equal(movie.publicMounts[0].url, '/primetech/experience/');
});

test('a new app needs only an embed block — no host code change', () => {
  const { plans } = plan({ foo: { schema: 'agentsam.app.v1', id: 'foo', name: 'Foo', kind: 'app', embed: embed('foo-ui') } }, ['foo']);
  assert.equal(plans[0].base, '/foo-ui/');
  assert.deepEqual(plans[0].command.slice(-1), ['--base=/foo-ui/']);
});

test('unknown id fails and names the known ids', () => {
  assert.throws(
    () => plan({ foo: { schema: 'agentsam.app.v1', id: 'foo', name: 'Foo', kind: 'app', embed: embed('foo') } }, ['nope']),
    /matches no agentsam\.app\.json \(known: foo\)/,
  );
});

test('host-component-only apps are compiled by Local Studio and need no duplicate embed build', () => {
  const { plans, hostApps } = plan({
    foo: {
      schema: 'agentsam.app.v1', id: 'foo', name: 'Foo', kind: 'app',
      screens: [{ id: 'foo.workspace', mount: { type: 'host-component', scope: 'host' } }],
    },
  }, ['foo']);
  assert.deepEqual(plans, []);
  assert.deepEqual(hostApps, [{ id: 'foo', kind: 'app', screens: ['foo.workspace'] }]);
});

test('an included app without embed.build or a host-component screen is rejected', () => {
  assert.throws(
    () => plan({ foo: { schema: 'agentsam.app.v1', id: 'foo', name: 'Foo', kind: 'app' } }, ['foo']),
    /declares no embed\.build or host-component screen/,
  );
});

test('embed paths cannot escape the app directory', () => {
  assert.throws(
    () => plan({ foo: { schema: 'agentsam.app.v1', id: 'foo', name: 'Foo', kind: 'app', embed: embed('foo', { output: '../../etc' }) } }, ['foo']),
    /escapes its directory/,
  );
});

test('public experiences cannot publish root files or reserved application routes', () => {
  const app = (from, to) => ({
    schema: 'agentsam.app.v1', id: 'foo', name: 'Foo', kind: 'app',
    embed: { ...embed('foo-ui'), public_mounts: [{ from, to }] },
  });
  for (const [from, to] of [['.', 'primetech'], ['assets/../../private', 'primetech'], ['tour', 'admin/tools'], ['tour', '../unsafe']]) {
    assert.throws(() => plan({ foo: app(from, to) }, ['foo']), /invalid embed.public_mounts/);
  }
});

test('two apps cannot claim the same stage', () => {
  assert.throws(
    () => plan({
      a: { schema: 'agentsam.app.v1', id: 'aa', name: 'A', kind: 'app', embed: embed('same') },
      b: { schema: 'agentsam.app.v1', id: 'bb', name: 'B', kind: 'app', embed: embed('same') },
    }, ['aa', 'bb']),
    /both declare embed\.stage "same"/,
  );
});

test('no per-app build logic is hardcoded in Local Studio build tooling', () => {
  const scripts = path.join(LOCAL_STUDIO, 'scripts');
  assert.equal(fs.existsSync(path.join(scripts, 'build-cad-frontend.mjs')), false, 'per-app builder must stay deleted');
  const builder = fs.readFileSync(path.join(scripts, 'build-included-apps.mjs'), 'utf8').replace(/\/\*\*[\s\S]*?\*\//, '');
  assert.doesNotMatch(builder, /BUILDERS|cad-creator|cad-frontend/);
  const verify = fs.readFileSync(path.join(scripts, 'verify-cloudflare-output.mjs'), 'utf8');
  assert.doesNotMatch(verify, /cad-creator/);
  const pkg = fs.readFileSync(path.join(LOCAL_STUDIO, 'package.json'), 'utf8');
  assert.doesNotMatch(pkg, /build-cad-frontend/);
});

test('every included stage is gitignored (generated output never gets committed)', () => {
  const ignore = fs.readFileSync(path.join(LOCAL_STUDIO, '.gitignore'), 'utf8');
  for (const p of planIncludedApps().plans) {
    assert.ok(ignore.includes(`frontend/public/${p.stage}/`), `.gitignore must list frontend/public/${p.stage}/`);
  }
  assert.ok(REPO_ROOT.length > 0);
});

test('app build fingerprints include local workspace dependency source but ignore generated outputs', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'included-app-fingerprint-'));
  try {
    const appDir = path.join(root, 'apps/foo');
    const sharedDir = path.join(root, 'packages/shared');
    fs.mkdirSync(path.join(appDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(sharedDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(appDir, 'agentsam.app.json'), JSON.stringify({
      schema: 'agentsam.app.v1', id: 'foo', name: 'Foo', kind: 'app', embed: embed('foo-ui'),
    }));
    fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({ name: 'foo', dependencies: { '@test/shared': '1.0.0' } }));
    fs.writeFileSync(path.join(appDir, 'src/index.js'), 'export const app = true;');
    fs.writeFileSync(path.join(sharedDir, 'package.json'), JSON.stringify({ name: '@test/shared', version: '1.0.0' }));
    fs.writeFileSync(path.join(sharedDir, 'src/index.js'), 'export const shared = 1;');
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'fixture', workspaces: ['packages/*'] }));
    fs.writeFileSync(path.join(root, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: {
      '': { name: 'fixture' }, 'packages/shared': { name: '@test/shared', version: '1.0.0' },
    } }));
    const manifestPath = path.join(root, 'desktop.json');
    fs.writeFileSync(manifestPath, JSON.stringify({ included_apps: ['foo'] }));
    const plan = planIncludedApps({ repoRoot: root, manifestPath }).plans[0];
    const initial = computeBuildFingerprint(plan, { repoRoot: root });
    fs.mkdirSync(path.join(appDir, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(appDir, 'dist/generated.js'), 'ignored output');
    assert.equal(computeBuildFingerprint(plan, { repoRoot: root }), initial);
    fs.writeFileSync(path.join(sharedDir, 'src/index.js'), 'export const shared = 2;');
    const changed = computeBuildFingerprint(plan, { repoRoot: root });
    assert.notEqual(changed, initial);
    fs.mkdirSync(plan.publicDir, { recursive: true });
    fs.writeFileSync(path.join(plan.publicDir, 'index.html'), 'built');
    assert.equal(isBuildCacheCurrent(plan, { apps: { foo: { fingerprint: changed } } }, { repoRoot: root }).current, true);
    fs.writeFileSync(path.join(appDir, 'src/index.js'), 'export const app = false;');
    assert.equal(isBuildCacheCurrent(plan, { apps: { foo: { fingerprint: changed } } }, { repoRoot: root }).current, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('apps without package.json still fingerprint their own source files', () => {
  const { root, manifestPath } = fakeRepo({
    foo: { schema: 'agentsam.app.v1', id: 'foo', name: 'Foo', kind: 'app', embed: embed('foo-ui') },
  }, ['foo']);
  try {
    const appDir = path.join(root, 'apps/foo');
    fs.mkdirSync(path.join(appDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(appDir, 'src/main.js'), 'export const version = 1;');
    const appPlan = planIncludedApps({ repoRoot: root, manifestPath }).plans[0];
    const first = computeBuildFingerprint(appPlan, { repoRoot: root });
    fs.writeFileSync(path.join(appDir, 'src/main.js'), 'export const version = 2;');
    assert.notEqual(computeBuildFingerprint(appPlan, { repoRoot: root }), first);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('manifest-declared build inputs participate in incremental fingerprints', () => {
  const { root, manifestPath } = fakeRepo({
    foo: { schema: 'agentsam.app.v1', id: 'foo', name: 'Foo', kind: 'app', embed: embed('foo-ui', { inputs: ['packages/shared-ui'] }) },
  }, ['foo']);
  try {
    const shared = path.join(root, 'packages/shared-ui');
    fs.mkdirSync(path.join(shared, 'src'), { recursive: true });
    fs.writeFileSync(path.join(shared, 'package.json'), JSON.stringify({ name: '@test/shared-ui', version: '1.0.0' }));
    fs.writeFileSync(path.join(shared, 'src/index.js'), 'export const shared = 1;');
    const appPlan = planIncludedApps({ repoRoot: root, manifestPath }).plans[0];
    assert.equal(appPlan.inputs.length, 1);
    const first = computeBuildFingerprint(appPlan, { repoRoot: root });
    fs.writeFileSync(path.join(shared, 'src/index.js'), 'export const shared = 2;');
    assert.notEqual(computeBuildFingerprint(appPlan, { repoRoot: root }), first);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('generic --only flag stages one registered application without building other apps', () => {
  const command = path.join(LOCAL_STUDIO, 'scripts', 'build-included-apps.mjs');
  const output = execFileSync(process.execPath, [command, '--dry-run', '--only', 'moviemode'], { encoding: 'utf8' });
  const plans = JSON.parse(output);
  assert.deepEqual(plans.map((plan) => plan.id), ['moviemode', 'samspeaks']);
  assert.equal(plans[1].kind, 'module');
  assert.equal(plans[1].owner_app_id, 'moviemode');
  assert.equal(plans[0].base, '/moviemode/');
});

test('an unscoped included app invocation refuses a broad rebuild', () => {
  const command = path.join(LOCAL_STUDIO, 'scripts', 'build-included-apps.mjs');
  assert.throws(() => execFileSync(process.execPath, [command], {encoding:'utf8', stdio:['ignore','pipe','pipe']}), /Refusing an implicit all-product rebuild/);
  const all = JSON.parse(execFileSync(process.execPath,[command,'--dry-run','--all'],{encoding:'utf8'}));
  assert.deepEqual(all.map(p=>p.id),planIncludedApps().plans.map(p=>p.id));
});
test('production host builds rebuild changed app bundles and stage the complete bootstrap set',()=>{
  const scripts=JSON.parse(fs.readFileSync(path.join(LOCAL_STUDIO,'package.json'),'utf8')).scripts;
  assert.match(scripts.build,/node scripts\/build-included-apps\.mjs --changed && node scripts\/build-included-apps\.mjs --stage/);
  assert.doesNotMatch(scripts['build:dev'],/node scripts\/build-included-apps\.mjs/);
  assert.match(scripts['build:desktop'],/node scripts\/build-included-apps\.mjs --changed/);
  assert.doesNotMatch(scripts['build:desktop'],/node scripts\/build-included-apps\.mjs --all/);
  assert.match(scripts['build:included:all'],/node scripts\/build-included-apps\.mjs --all/);
});

test('console staging generates only the required identity portal assets before existing build steps', () => {
  const stage = fs.readFileSync(path.join(LOCAL_STUDIO, 'scripts', 'stage-console-host.mjs'), 'utf8');
  const themeSync = stage.indexOf("execFileSync('npm', ['run', 'sync:theme-contract']");
  const sync = stage.indexOf("execFileSync('npm', ['run', 'sync:identity-portals']");
  const frontend = stage.indexOf("execFileSync('npm', ['run', 'build:frontend']");
  const assets = stage.indexOf("path.join(app, 'bin/build-assets.mjs')");
  assert.ok(themeSync >= 0 && sync > themeSync && frontend > sync && assets > frontend,
    'canonical theme contracts and identity assets must sync before frontend and asset packaging');
  assert.match(stage, /removeLegacyReviseAssets/);
  assert.doesNotMatch(stage, /execFileSync\('npm', \['run', 'build'\], \{ cwd: app/, 'avoid unrelated Ecommerce prebuild and CMS synchronization');
  assert.doesNotMatch(stage, /section-library|revise-theme|npm', \['ci', '--ignore-scripts'/,
    'Local Studio staging must not install the Ecommerce application dependency tree or excluded theme UI packages');
});

test('production host builds do not trigger unrelated website sync or broad theme suites',()=>{
  const scripts=JSON.parse(fs.readFileSync(path.join(LOCAL_STUDIO,'package.json'),'utf8')).scripts;
  assert.doesNotMatch(scripts.build,/sync-public-site|smoke:themes|smoke:cms-site-fidelity|smoke:creator-suite/);
  assert.doesNotMatch(scripts['verify:desktop'],/smoke:themes|smoke:cms-site-fidelity|smoke:creator-suite/);
  assert.match(scripts['verify:desktop:all'],/smoke:themes/);
});

test('Cloudflare release reuses unchanged app bundles, stages all bootstrap assets and verifies the shipped bundle',()=>{
  const scripts=JSON.parse(fs.readFileSync(path.join(LOCAL_STUDIO,'package.json'),'utf8')).scripts;
  assert.match(scripts.build,/node scripts\/build-included-apps\.mjs --changed && node scripts\/build-included-apps\.mjs --stage/);
  assert.match(scripts['cf:build'],/^node scripts\/stage-asrust-vault-codec\.mjs && npm run build && npm run cf:verify-output && npm run test --workspace @inneranimalmedia\/agentsam-local-studio-backend && npm run cf:smoke:worker && cd backend && cf build && node \.\.\/scripts\/verify-asrust-vault-bundle\.mjs$/);
  assert.doesNotMatch(scripts['cf:build'],/build:included:all|build-included-apps\.mjs/,'avoid rebuilding every included app twice');
  assert.match(scripts['cf:dry-run'],/npm run cf:build/);
  assert.match(scripts['cf:deploy'],/npm run cf:build/);
  assert.doesNotMatch(scripts['build:desktop'],/build:included:all/,'desktop builds remain scoped');
});
