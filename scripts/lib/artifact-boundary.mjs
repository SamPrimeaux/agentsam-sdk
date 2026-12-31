/** Final-artifact exposure policy. Browser assets are public; SDK source is
 * intentionally distributable but must not contain credentials or private ABI.
 * Findings contain paths and rule names only, never matching bytes. */
import fs from 'node:fs';
import path from 'node:path';
import { scanTextForSecrets, scanAssignedSecrets } from '../../src/lib/deploy/secret-scan.js';

const PUBLIC_EXTENSIONS = new Set([
  '.html', '.css', '.js', '.mjs', '.json', '.webmanifest', '.svg', '.png',
  '.webp', '.avif', '.ico', '.jpg', '.jpeg', '.gif', '.woff2', '.woff', '.ttf',
  '.wasm', '.md', '.txt', '.glb', '.gltf', '.mp4',
]);
const PUBLIC_EXACT = new Set([
  '_headers', 'admin/workbench/mini-agentsam.d.ts',
  'ecommerce-cms-agentsam/admin/workbench/mini-agentsam.d.ts',
]);
const TEXT_EXTENSIONS = new Set([
  '.html', '.css', '.js', '.mjs', '.cjs', '.json', '.webmanifest', '.svg',
  '.md', '.txt', '.gltf', '.ts', '.tsx', '.jsx', '.yaml', '.yml', '.toml',
  '.sh', '.py', '.rs', '.swift', '.go', '.h', '.hpp', '.cpp', '.sql',
  '.xml', '.plist', '.ini', '.conf', '.proto', '.map',
]);
const MAX_SCAN_BYTES = 64 * 1024 * 1024;

export function artifactPathRule(relative, surface = 'distribution') {
  const parts = relative.toLowerCase().split('/');
  const name = parts.at(-1);
  const ext = path.extname(name);
  if (!relative || relative.includes('\\') || parts.some((p) => p === '..' || p === '.' || !p)) return 'invalid-path';
  if (parts.includes('.git') || parts.includes('.ssh') || parts.includes('.aws') ||
      parts.includes('.gnupg') || parts.includes('__pycache__')) return 'private-directory';
  if (parts.some((p, i) => p === '.agentsam' && ['data', 'cache', 'machine', 'merkle'].includes(parts[i + 1]))) return 'runtime-state';
  if (/^\.env(?:\.|$)|^\.dev\.vars(?:\.|$)/.test(name) && !(surface !== 'public' && /\.(?:example|sample|template)$/.test(name))) return 'environment-secret-file';
  if (['.npmrc', '.netrc', 'credentials.json', 'service-account.json', 'id_rsa', 'id_ed25519', 'id_ecdsa'].includes(name)) return 'credential-file';
  if (/\.(?:pem|key|p12|pfx|p8|jks|keystore|kdbx|tfstate|tfstate.backup|sqlite|sqlite3|db|dump|bak|log)(?:$|[-.])/.test(name)) return 'sensitive-file-type';
  if (/(?:^|[/.-])asrust-vault-codec(?:[./-]|$)/.test(relative.toLowerCase()) || parts.includes('asrust-proto-ts')) return 'private-asrust-codec';
  if (surface === 'public') {
    if (PUBLIC_EXACT.has(relative)) return null;
    if (parts.some((p) => p.startsWith('.') && p !== '.well-known')) return 'hidden-public-path';
    if (relative.startsWith('samsketch/stl/') && name.endsWith('.stl.gz')) return null;
    if (!PUBLIC_EXTENSIONS.has(ext)) return 'unapproved-public-file-type';
  }
  return null;
}

function contentRules(text, relative, surface) {
  const labels = new Set();
  // Real PEM blocks, not examples that merely mention the header.
  if (/-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----\s*(?:\\[rn]\s*)*[A-Za-z0-9+/=]{32,}/.test(text)) labels.add('private-key-material');
  if (/\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,}|sk-proj-[A-Za-z0-9_-]{30,}|xox[baprs]-[0-9A-Za-z-]{20,})\b/.test(text)) labels.add('provider-token');
  // The canonical private Worker artifact verifier uses this schema symbol
  // as a positive witness. It must never occur in a public client bundle.
  if (surface === 'public' && /\bCreateKeyRequestSchema\b/.test(text)) labels.add('private-asrust-codec');
  // Detect literal Cloudflare/IAM/Vault assignments in every distributed text file,
  // not just public frontend bundles and dotenv files.
  for (const finding of scanAssignedSecrets(text, { filename: relative })) labels.add(finding.label);
  if (surface === 'public' || /^\.env\.|^\.dev\.vars\./.test(path.basename(relative))) {
    for (const finding of scanTextForSecrets(text, { filename: surface === 'public' ? relative : '' })) labels.add(finding.label);
    if (/(?:\/\/[#@]|\/\*[#@])\s*sourceMappingURL\s*=\s*data:application\/json(?:;[^,\s]*)?,[^\s]{32,}/i.test(text)) labels.add('inline-source-map');
  }
  return labels;
}

/** Reads the final directory, rejects links rather than following them. */
export function inspectArtifactBoundary(root, { surface = 'public', files } = {}) {
  root = path.resolve(root);
  if (!fs.lstatSync(root).isDirectory()) throw new Error('Artifact root must be a real directory');
  const findings = [];
  let checked = 0;
  const record = (relative, rule) => findings.push({ path: relative, rule });
  const scan = (relative) => {
    const rule = artifactPathRule(relative, surface);
    if (rule) { record(relative, rule); return; }
    // Manifest-based callers must reject links in parent directories too.
    let parent = root;
    for (const part of relative.split('/').slice(0, -1)) {
      parent = path.join(parent, part);
      if (fs.lstatSync(parent).isSymbolicLink()) { record(relative, 'non-regular-file'); return; }
    }
    const file = path.join(root, relative);
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile()) { record(relative, 'non-regular-file'); return; }
    checked++;
    const ext = path.extname(relative).toLowerCase();
    if (!TEXT_EXTENSIONS.has(ext) && !PUBLIC_EXACT.has(relative) && !/^\.(?:env|dev\.vars)\./.test(path.basename(relative))) return;
    if (stat.size > MAX_SCAN_BYTES) { record(relative, 'unscanned-large-text'); return; }
    for (const label of contentRules(fs.readFileSync(file, 'utf8'), relative, surface)) record(relative, label);
  };
  if (files) {
    for (const relative of files) scan(relative);
  } else {
    const walk = (dir = '') => {
      for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
        const relative = dir ? dir + '/' + entry.name : entry.name;
        if (entry.isSymbolicLink()) record(relative, 'non-regular-file');
        else if (entry.isDirectory()) {
          // Directory names also carry policy: never traverse private state.
          const rule = artifactPathRule(relative + '/placeholder.txt', surface);
          if (rule) record(relative, rule); else walk(relative);
        } else scan(relative);
      }
    };
    walk();
  }
  return { ok: findings.length === 0, surface, checked, findings };
}

export function assertArtifactBoundary(root, options) {
  const report = inspectArtifactBoundary(root, options);
  if (!report.ok) throw new Error('Artifact exposure gate failed: ' + JSON.stringify(report));
  return report;
}
