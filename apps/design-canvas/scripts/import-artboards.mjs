#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

// Project exports use canvas.json (or HTML preview metadata), not the legacy catalog.
if (process.argv.includes('--collection')) {
  await import('./import-project-collection.mjs');
  process.exit(0);
}

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '../../..');
const appRoot = path.join(repoRoot, 'apps/design-canvas');
const sourceRoot = path.join(appRoot, 'public/sources');
const defaultArchive = path.join(os.homedir(), 'Downloads', 'agentsam-artboards-import.zip');
const archiveArg = process.argv.slice(2).find((arg) => !arg.startsWith('--'));
const archivePath = path.resolve(archiveArg || defaultArchive);
const dryRun = process.argv.includes('--dry-run');

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function assertInside(root, candidate) {
  const relative = path.relative(root, candidate);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`Refusing path outside import root: ${candidate}`);
  }
}

if (!fs.existsSync(archivePath)) {
  throw new Error(`Import bundle not found: ${archivePath}\nDownload agentsam-artboards-import.zip to ~/Downloads, then rerun this command.`);
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-artboards-'));
try {
  execFileSync('unzip', ['-q', archivePath, '-d', tempRoot], { stdio: 'inherit' });
  const bundleRoot = path.join(tempRoot, 'uploaded-artboards');
  const catalogPath = path.join(bundleRoot, 'catalog.json');
  if (!fs.existsSync(catalogPath)) throw new Error('Bundle is missing uploaded-artboards/catalog.json');

  const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
  if (catalog.schemaVersion !== 1 || !Array.isArray(catalog.boards) || catalog.boards.length !== 48) {
    throw new Error(`Expected catalog schema v1 with 48 boards; received ${catalog.boards?.length ?? 'no'}`);
  }

  const destination = path.join(sourceRoot, 'uploaded-artboards');
  const manifestPath = path.join(sourceRoot, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!Array.isArray(manifest.sets) || !Array.isArray(manifest.boards)) {
    throw new Error('Source manifest does not match the expected sets/boards contract.');
  }

  const additions = [];
  for (const board of catalog.boards) {
    if (!/^[a-z0-9-]+\.dc\.html$/i.test(board.filename)) throw new Error(`Unsafe artboard filename: ${board.filename}`);
    const source = path.join(bundleRoot, board.filename);
    assertInside(bundleRoot, source);
    if (!fs.existsSync(source)) throw new Error(`Missing artboard source: ${board.filename}`);
    const bytes = fs.readFileSync(source);
    if (sha256(bytes) !== board.importSha256) throw new Error(`Checksum mismatch: ${board.filename}`);
    const target = path.join(destination, board.filename);
    assertInside(destination, target);
    if (fs.existsSync(target) && sha256(fs.readFileSync(target)) !== board.importSha256) {
      throw new Error(`Existing uploaded-artboards file differs; refusing to overwrite: ${target}`);
    }
    additions.push({
      id: `uploaded-artboards:${board.filename}`,
      family: 'uploaded-artboards',
      filename: board.filename,
      title: board.title,
      category: board.category,
      page: board.slug,
      width: board.width,
      height: board.height,
      x: 0,
      y: 0,
      interactive: true,
      description: board.description,
    });
  }

  const nextManifest = {
    ...manifest,
    sets: manifest.sets.includes('uploaded-artboards') ? manifest.sets : [...manifest.sets, 'uploaded-artboards'],
    boards: [...manifest.boards.filter((item) => item.family !== 'uploaded-artboards'), ...additions],
  };

  if (dryRun) {
    console.log(JSON.stringify({
      mode: 'dry-run',
      archivePath,
      boards: additions.length,
      categories: [...new Set(additions.map((item) => item.category))],
      destination,
      manifestPath,
    }, null, 2));
  } else {
    fs.mkdirSync(destination, { recursive: true });
    for (const board of catalog.boards) {
      const source = path.join(bundleRoot, board.filename);
      const target = path.join(destination, board.filename);
      if (!fs.existsSync(target)) fs.copyFileSync(source, target);
    }
    fs.copyFileSync(catalogPath, path.join(destination, 'catalog.json'));
    const readmePath = path.join(bundleRoot, 'README.md');
    if (fs.existsSync(readmePath)) fs.copyFileSync(readmePath, path.join(destination, 'README.md'));
    fs.writeFileSync(manifestPath, JSON.stringify(nextManifest, null, 2) + '\n');

    execFileSync(process.execPath, [path.join(scriptDir, 'generate-documents.mjs')], {
      cwd: repoRoot,
      stdio: 'inherit',
    });

    console.log(`Imported ${additions.length} editable source artboards into ${path.relative(repoRoot, destination)}.`);
    console.log('Updated the source manifest and regenerated sourceDocuments.generated.json.');
  }
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
