// Assemble an independently publishable package from the canonical SDK source.
// Generated release contents are not a second implementation or a dependency on the SDK npm package.
import { cpSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
const pkg = fileURLToPath(new URL('../', import.meta.url));
const root = fileURLToPath(new URL('../../../', import.meta.url));
const dist = join(pkg, 'dist');
const files = [
  'src/commands/remote.js', 'src/commands/setup.js', 'src/commands/runtime.js', 'src/commands/runtime-connect.js',
  'src/cli/command-catalog.js', 'src/lib/auth.js', 'src/lib/account-session.js', 'src/lib/app-authority.js',
  'src/lib/studio-client.js', 'src/lib/machine-connection.js', 'src/lib/device-identity.js', 'src/lib/open-url.js', 'src/lib/remote-boot.js',
  'packages/identity/src/contracts/auth-config.js',
];
const directories = ['src/lib/setup', 'src/sam/planning', 'src/tunnel', 'packages/runtime-protocol/src', 'apps/agentsam-go-worker/runtime'];
const tracked = execFileSync('git', ['-C', root, 'ls-files', '-z', '--', ...directories], { encoding: 'utf8' }).split('\0').filter(Boolean);
rmSync(dist, { recursive: true, force: true });
for (const rel of new Set([...files, ...tracked])) {
  const to = join(dist, rel);
  mkdirSync(dirname(to), { recursive: true });
  cpSync(join(root, rel), to, { dereference: false });
}
const manifest = JSON.parse(readFileSync(join(root, 'apps/local-studio/agentsam.app.json'), 'utf8'));
const manifestPath = join(dist, 'apps/local-studio/agentsam.app.json');
mkdirSync(dirname(manifestPath), { recursive: true });
writeFileSync(manifestPath, JSON.stringify({ id: manifest.id, hosts: manifest.hosts }) + '\n');
writeFileSync(join(dist, 'package.json'), JSON.stringify({ type: 'module', private: true }) + '\n');
console.log(`Assembled ${new Set([...files, ...tracked]).size} canonical source files for AgentSam RC`);
