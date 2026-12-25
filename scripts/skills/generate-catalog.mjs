#!/usr/bin/env node
/**
 * Generate skills/catalog.json (full offer catalog) from skill folders and
 * keep package.json `files` aligned so every bundled skill ships.
 * No network, no account, no machine state: repo folders in, artifacts out.
 *
 *   node scripts/skills/generate-catalog.mjs --write   regenerate
 *   node scripts/skills/generate-catalog.mjs --check   fail on drift
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSkillCatalog, desiredPackageFiles } from '../../src/skills/catalog-generator.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const check = process.argv.includes('--check');
const write = process.argv.includes('--write');
if (check && write) throw new Error('choose --check OR --write');
if (!check && !write) throw new Error('usage: generate-catalog.mjs --write | --check');

const catalog = buildSkillCatalog(root);
const catalogText = `${JSON.stringify(catalog, null, 2)}\n`;

const pkgPath = path.join(root, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
const desiredFiles = desiredPackageFiles(root, catalog);
const filesDrift = JSON.stringify(pkg.files) !== JSON.stringify(desiredFiles);
const pkgText = filesDrift
  ? `${JSON.stringify({ ...pkg, files: desiredFiles }, null, 2)}\n`
  : fs.readFileSync(pkgPath, 'utf8');

const targets = [
  { name: 'skills/catalog.json', file: path.join(root, 'skills/catalog.json'), content: catalogText },
  { name: 'package.json (files)', file: pkgPath, content: pkgText },
];

if (write) {
  for (const target of targets) fs.writeFileSync(target.file, target.content, 'utf8');
} else {
  const drifted = targets.filter((t) => !fs.existsSync(t.file) || fs.readFileSync(t.file, 'utf8') !== t.content);
  if (drifted.length) {
    console.error(`[skills-catalog] drift in: ${drifted.map((t) => t.name).join(', ')}`);
    console.error('[skills-catalog] skill folders are the truth; run: npm run skills:catalog');
    process.exit(1);
  }
}

// Lifecycle hooks must never contaminate stdout (npm pack --json).
console.error(`[skills-catalog] ${write ? 'wrote' : 'checked'} ${catalog.counts.total} skills `
  + `(${catalog.counts.bundled} bundled, ${catalog.counts.package} package)`);
for (const collision of catalog.alias_collisions) {
  console.error(`[skills-catalog] alias collision: "${collision.alias}" resolves to ${collision.resolves_to}, also claimed by ${collision.also_claimed_by}`);
}
