import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
// tauri.conf.json is generated, not tracked: make sure it exists before reading it.
spawnSync(process.execPath, [path.join(root, 'packages/agentsam-desktop-shell/scripts/ensure-tauri-conf.mjs')], { cwd: root });
const installScript = path.join(root, 'scripts/install.sh');

test('install.sh is a bash npm bootstrap with platform detection', () => {
  const source = fs.readFileSync(installScript, 'utf8');
  assert.match(source, /AgentSam installer/);
  assert.match(source, /npm install --global/);
  assert.match(source, /Darwin-arm64/);
  assert.match(source, /--version/);
  assert.match(source, /--app-id/);
  assert.match(source, /--app/);
  assert.doesNotMatch(source, /APP_SELECTOR=\"\\$\\{AGENTSAM_DEFAULT_APP/);
  assert.match(source, /@inneranimalmedia\/agentsam-local-studio/);
  assert.match(source, /@inneranimalmedia\/agentsam-cad-creator/);
  assert.match(source, /@inneranimalmedia\/ecommerce-cms-agentsam/);
  assert.match(source, /@inneranimalmedia\/agentsam-database-editor/);
  assert.match(source, /agentsam\.install\.v2/);
  assert.match(source, /resolved_version/);
  assert.match(source, /executable/);
  assert.match(source, /standalone_ready/);
  assert.match(source, /checksum_contract/);
});

test('install.sh passes bash syntax validation', () => {
  const result = spawnSync('bash', ['-n', installScript], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('install.sh installs selected app packages directly instead of manufacturing SDK wrappers', () => {
  const cases = [
    ['cad', 'cad-creator', 'agentsam-cad-creator', '@inneranimalmedia/agentsam-cad-creator'],
    ['cms', 'ecommerce-cms-agentsam', 'agentsam-ecommerce', '@inneranimalmedia/ecommerce-cms-agentsam'],
    ['commerce', 'ecommerce-cms-agentsam', 'agentsam-ecommerce', '@inneranimalmedia/ecommerce-cms-agentsam'],
    ['studio', 'local-studio', 'agentsam-studio', '@inneranimalmedia/agentsam-local-studio'],
    ['ecommerce', 'ecommerce-cms-agentsam', 'agentsam-ecommerce', '@inneranimalmedia/ecommerce-cms-agentsam'],
    ['database', 'database-editor', 'agentsam-database-editor', '@inneranimalmedia/agentsam-database-editor'],
  ];

  for (const [alias, appId, executable, packageName] of cases) {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), `agentsam-install-${alias}-`));
    const fakeBin = path.join(temp, 'fake-bin');
    const installRoot = path.join(temp, 'home');
    const binDir = path.join(temp, 'bin');
    const npmLog = path.join(temp, 'npm.log');
    fs.mkdirSync(fakeBin, { recursive: true });

    fs.writeFileSync(
      path.join(fakeBin, 'uname'),
      '#!/usr/bin/env bash\ncase "$1" in -s) echo Darwin ;; -m) echo arm64 ;; esac\n',
      { mode: 0o755 },
    );
    fs.writeFileSync(
      path.join(fakeBin, 'node'),
      '#!/usr/bin/env bash\ncase "$*" in *split*) echo 22 ;; -p*) echo 22.14.0 ;; *) cat >/dev/null; echo 2.6.10 ;; esac\n',
      { mode: 0o755 },
    );
    fs.writeFileSync(
      path.join(fakeBin, 'npm'),
      '#!/usr/bin/env bash\necho "$*" >> "$NPM_LOG"\nif [ "$1" = "list" ]; then echo "{\\"dependencies\\":{}}"; fi\nexit 0\n',
      { mode: 0o755 },
    );

    try {
      const result = spawnSync('bash', [installScript, '--app', alias, '--prefix', binDir], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${fakeBin}:/usr/bin:/bin`,
          HOME: temp,
          AGENTSAM_HOME: installRoot,
          NPM_LOG: npmLog,
        },
      });
      assert.equal(result.status, 0, result.stderr);

      const npmCalls = fs.readFileSync(npmLog, 'utf8');
      assert.match(npmCalls, new RegExp(`install --global ${packageName.replaceAll('/', '\\/')}@latest`));

      const launcherPath = path.join(binDir, executable);
      assert.equal(fs.existsSync(launcherPath), false, `${appId} should use its package bin, not a generated SDK wrapper`);

      const receipt = JSON.parse(fs.readFileSync(path.join(installRoot, 'install-receipt.json'), 'utf8'));
      assert.equal(receipt.schema, 'agentsam.install.v2');
      assert.equal(receipt.app_id, appId);
      assert.equal(receipt.package, packageName);
      assert.equal(receipt.distribution, 'npm-global');
      assert.equal(receipt.requested_channel, 'latest');
      assert.equal(receipt.requested_version, null);
      assert.equal(receipt.executable, executable);
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }
});

test('install.sh rejects unknown --app-id values before installation', () => {
  const result = spawnSync('bash', [installScript, '--app-id', 'unknown'], { encoding: 'utf8' });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /unknown app/);
});

test('Local Studio Worker serves installer without AGENTSAM_DEFAULT_APP mutation', () => {
  const worker = fs.readFileSync(
    path.join(root, 'apps/local-studio/backend/worker/index.js'),
    'utf8',
  );
  const wrangler = fs.readFileSync(
    path.join(root, 'apps/local-studio/backend/wrangler.jsonc'),
    'utf8',
  );

  assert.match(worker, /import installScript from "\.\.\/\.\.\/\.\.\/\.\.\/scripts\/install\.sh"/);
  assert.doesNotMatch(worker, /APP_SELECTOR=\"\\\\\\$\\{AGENTSAM_DEFAULT_APP/);
  assert.match(worker, /text\/x-shellscript/);
  assert.match(wrangler, /\"type\": \"Text\"/);
  assert.match(wrangler, /"\*\*\/\*\.sh"/);
});

test('desktop updater uses the InnerAnimalMedia update authority and has no active agentsam.dev endpoint', () => {
  const tauri = fs.readFileSync(
    path.join(root, 'packages/agentsam-desktop-shell/src-tauri/tauri.conf.json'),
    'utf8',
  );
  const updater = fs.readFileSync(
    path.join(root, 'packages/agentsam-desktop-shell/src-tauri/src/commands/updater.rs'),
    'utf8',
  );
  const brandBuilder = fs.readFileSync(
    path.join(root, 'packages/agentsam-desktop-shell/scripts/build-brand.mjs'),
    'utf8',
  );

  assert.match(tauri, /https:\/\/updates\.inneranimalmedia\.com\/updates\/local-studio/);
  assert.doesNotMatch(tauri, /updates\.agentsam\.dev/);
  assert.match(brandBuilder, /https:\/\/updates\.inneranimalmedia\.com/);
  assert.doesNotMatch(brandBuilder, /updates\.agentsam\.dev/);
  assert.doesNotMatch(updater, /isn't configured yet|isn't set in tauri\.conf\.json/);
});

test('install.sh puts AgentSam.app in place from a release, and refuses a bad checksum', () => {
  for (const good of [true, false]) {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-desktop-'));
    try {
      const fakeBin = path.join(temp, 'fake-bin');
      const release = path.join(temp, 'releases/download/local-studio-v9.0.0');
      const apps = path.join(temp, 'Applications');
      fs.mkdirSync(path.join(temp, 'build/AgentSam.app/Contents'), { recursive: true });
      fs.mkdirSync(path.join(apps, 'AgentSam.app/stale'), { recursive: true });
      fs.mkdirSync(release, { recursive: true });
      fs.mkdirSync(fakeBin);
      const name = 'AgentSam_9.0.0_aarch64.app.tar.gz';
      assert.equal(spawnSync('tar', ['-czf', path.join(release, name), '-C', path.join(temp, 'build'), 'AgentSam.app']).status, 0);
      const sha = good ? createHash('sha256').update(fs.readFileSync(path.join(release, name))).digest('hex') : '0'.repeat(64);
      fs.writeFileSync(path.join(release, 'SHA256SUMS.txt'), `${sha}  ${name}\n`);
      fs.writeFileSync(path.join(temp, 'releases.json'), JSON.stringify([{ assets: [{ browser_download_url: `https://example.test/releases/download/local-studio-v9.0.0/${name}` }] }]));
      const script = (file, body) => fs.writeFileSync(path.join(fakeBin, file), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
      script('uname', 'case "$1" in -s) echo Darwin ;; -m) echo arm64 ;; esac');
      script('codesign', 'exit 0');
      script('shasum', 'sha256sum "${@: -1}"');
      script('curl', `out=""; url=""\nwhile [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift ;; http*) url="$1" ;; esac; shift; done\ncase "$url" in *api*) src="${temp}/releases.json" ;; *) src="${temp}/\${url#https://example.test/}" ;; esac\nif [ -n "$out" ]; then cp "$src" "$out"; else cat "$src"; fi`);

      const result = spawnSync('bash', [installScript, '--app', 'desktop'], {
        encoding: 'utf8',
        env: { PATH: `${fakeBin}:/usr/bin:/bin`, HOME: temp, AGENTSAM_APPLICATIONS_DIR: apps, AGENTSAM_RELEASES_API: 'https://api.example.test/releases' },
      });
      assert.equal(result.status, good ? 0 : 1, result.stderr);
      assert.equal(fs.existsSync(path.join(apps, 'AgentSam.app/Contents')), good);
      assert.equal(fs.existsSync(path.join(apps, 'AgentSam.app/stale')), !good);
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }
});
