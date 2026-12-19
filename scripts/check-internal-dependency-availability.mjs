#!/usr/bin/env node
// Release gate: every internal @inneranimalmedia/* dependency of the package being
// published must resolve on the npm registry, otherwise `npm i -g` fails with ETARGET
// for every user (this blocked agentsam-sdk@2.6.20, which pinned primetech-procedures@2.6.22
// before that version was published).
//   node scripts/check-internal-dependency-availability.mjs [package-dir] [--allow name@version]...
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const INTERNAL_SCOPE = '@inneranimalmedia/';
const FIELDS = ['dependencies', 'optionalDependencies', 'peerDependencies'];

export function internalDependencies(manifest) {
  const rows = [];
  for (const field of FIELDS) {
    for (const [name, range] of Object.entries(manifest?.[field] || {})) {
      if (!name.startsWith(INTERNAL_SCOPE)) continue;
      if (/^(workspace:|file:|link:)/.test(range)) continue;
      rows.push({ field, name, range });
    }
  }
  return rows;
}

export function npmView(name, range, run = spawnSync) {
  const result = run('npm', ['view', `${name}@${range}`, 'version', '--json'], { encoding: 'utf8' });
  if (result.status === 0) {
    try {
      const parsed = JSON.parse(result.stdout || 'null');
      const versions = Array.isArray(parsed) ? parsed : [parsed];
      return { ok: versions.filter(Boolean).length > 0, versions };
    } catch { return { ok: false, versions: [] }; }
  }
  const text = `${result.stdout || ''}${result.stderr || ''}`;
  if (/E404|ETARGET|No match found/i.test(text)) return { ok: false, versions: [] };
  return { ok: false, versions: [], transport: true, detail: text.slice(0, 200) };
}

export function checkInternalDependencies(manifest, { allow = [], view = npmView } = {}) {
  const problems = [];
  for (const dep of internalDependencies(manifest)) {
    if (allow.includes(`${dep.name}@${dep.range}`)) continue;
    const found = view(dep.name, dep.range);
    if (found.transport) problems.push({ ...dep, reason: 'registry_unreachable', detail: found.detail });
    else if (!found.ok) problems.push({ ...dep, reason: 'version_not_published' });
  }
  return problems;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const allow = [];
  let dir = '.';
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--allow') allow.push(args[++i]);
    else dir = args[i];
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const problems = checkInternalDependencies(manifest, { allow });
  for (const p of problems) console.error(`  ✗ ${manifest.name} ${p.field}: ${p.name}@${p.range} — ${p.reason}${p.detail ? ` (${p.detail})` : ''}`);
  if (problems.length) {
    console.error('Publish the dependency first (npm publish its package), or pass --allow name@version when publishing the train in order.');
    process.exit(1);
  }
  console.log(`  ✓ ${manifest.name}: internal dependencies resolve on the registry`);
}
