import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const args = process.argv.slice(2);
const option = name => args[args.indexOf(name) + 1];
const family = option('--collection');
if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(family || '')) throw Error('Provide a safe --collection slug.');
const archive = path.resolve(args[0]);
const title = args.includes('--title') ? option('--title') : family;
const dryRun = args.includes('--dry-run');
const root = fileURLToPath(new URL('../', import.meta.url));
const sources = path.join(root, 'public/sources');
const destination = path.join(sources, family);
const manifestPath = path.join(sources, 'manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const archiveSha = sha(fs.readFileSync(archive));
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'primetech-collection-'));

try {
  // Validate the whole archive before extracting: no traversal, links, duplicates or zip bombs.
  execFileSync('python3', ['-c', `
import zipfile,pathlib,stat,sys
with zipfile.ZipFile(sys.argv[1]) as z:
 seen=set(); total=0
 for info in z.infolist():
  p=pathlib.PurePosixPath(info.filename)
  if p.is_absolute() or '..' in p.parts or '\\\\' in info.filename or info.filename in seen or stat.S_ISLNK(info.external_attr >> 16):
   raise ValueError('Unsafe or duplicate archive path: '+info.filename)
  seen.add(info.filename); total+=info.file_size
  if total > 100*1024*1024: raise ValueError('Collection exceeds 100 MB')
 z.extractall(sys.argv[2])
`, archive, temporary]);
  const files = fs.readdirSync(temporary, { recursive: true }).filter(name => fs.statSync(path.join(temporary, name)).isFile()).sort();
  const htmlFiles = files.filter(name => /^[\w.-]+\.html$/.test(name));
  if (!htmlFiles.length) throw Error('No root-level HTML artboards found.');
  const projectPath = path.join(temporary, 'canvas.json');
  const project = fs.existsSync(projectPath) ? JSON.parse(fs.readFileSync(projectPath, 'utf8')) : null;
  if (project && (!Array.isArray(project.artboards) || !Array.isArray(project.pages))) throw Error('Invalid canvas.json project.');
  const pages = new Map((project?.pages || []).map(page => [page.id, page.name]));
  const metadata = args.includes('--project-metadata') ? JSON.parse(fs.readFileSync(path.resolve(option('--project-metadata')), 'utf8')) : null;
  const sourceBoards = project?.artboards || htmlFiles.map(filename => {
    const html = fs.readFileSync(path.join(temporary, filename), 'utf8');
    const props = html.match(/data-props='([^']*)'/)?.[1];
    const original = metadata?.artboards?.find(board => board.file === filename);
    const preview = (props ? JSON.parse(props).$preview : null) || (original ? { width: original.w, height: original.h } : null);
    if (!preview) throw Error('Missing artboard dimensions: ' + filename);
    return { file: filename, title: html.match(/<title>([^<]*)<\/title>/i)?.[1] || filename.replace(/\.dc\.html$/, ''), w: preview.width, h: preview.height, x: 0, y: 0, page: 'export' };
  });
  const seen = new Set();
  const boards = sourceBoards.map(board => {
    if (!htmlFiles.includes(board.file) || seen.has(board.file)) throw Error('Missing or duplicate artboard: ' + board.file);
    if (![board.w, board.h].every(n => Number.isFinite(n) && n > 0)) throw Error('Invalid artboard dimensions: ' + board.file);
    seen.add(board.file);
    const page = board.page || project?.pages[0]?.id || 'export';
    return {
      id: family + ':' + board.file, filename: board.file, family,
      title: board.title || board.file.replace(/\.dc\.html$/, ''),
      category: title + ' / ' + (pages.get(page) || 'HTML export'), page,
      width: board.w, height: board.h, x: board.x || 0, y: board.y || 0,
      interactive: true, source_sha256: sha(fs.readFileSync(path.join(temporary, board.file))),
    };
  });
  const catalog = {
    schema: 'agentsam.design-canvas.collection.v1', id: family, title,
    archive: path.basename(archive), archiveSha256: archiveSha,
    project: project ? 'canvas.json' : null, pages: project?.pages || [],
    designTokens: files.filter(name => /tokens\.json$/.test(name)),
    files: files.map(name => ({ path: name, sha256: sha(fs.readFileSync(path.join(temporary, name))) })),
    boards,
  };
  // An existing collection is immutable. A revised export must get a new collection id.
  if (fs.existsSync(destination)) {
    const existing = JSON.parse(fs.readFileSync(path.join(destination, 'collection.json'), 'utf8'));
    if (existing.archiveSha256 !== archiveSha) throw Error('Collection already exists with different content; choose a new --collection.');
    for (const file of catalog.files) {
      if (sha(fs.readFileSync(path.join(destination, file.path))) !== file.sha256) throw Error('Existing file differs; refusing overwrite: ' + file.path);
    }
    const registered = manifest.boards.filter(board => board.family === family);
    if (JSON.stringify(registered) !== JSON.stringify(boards)) throw Error('Existing manifest differs; refusing overwrite.');
    console.log(JSON.stringify({ status: 'unchanged', collection: family, boards: boards.length, files: files.length }));
  } else {
    if (manifest.sets.includes(family) || manifest.boards.some(board => board.family === family)) throw Error('Collection id already registered.');
    const next = { ...manifest, sets: [...manifest.sets, family], boards: [...manifest.boards, ...boards], collections: [...(manifest.collections || []), { id: family, title, project: catalog.project, catalog: 'collection.json', archiveSha256: archiveSha }] };
    if (!dryRun) {
      // Stage alongside the destination and atomically install the complete collection.
      const stage = fs.mkdtempSync(path.join(sources, '.import-'));
      try {
        for (const entry of fs.readdirSync(temporary)) fs.cpSync(path.join(temporary, entry), path.join(stage, entry), { recursive: true, errorOnExist: true, force: false });
        fs.writeFileSync(path.join(stage, 'collection.json'), JSON.stringify(catalog, null, 2) + '\n', { flag: 'wx' });
        fs.renameSync(stage, destination);
      } finally { fs.rmSync(stage, { recursive: true, force: true }); }
      fs.writeFileSync(manifestPath, JSON.stringify(next, null, 2) + '\n');
      execFileSync(process.execPath, [path.join(root, 'scripts/generate-documents.mjs')], { stdio: 'inherit' });
    }
    console.log(JSON.stringify({ status: dryRun ? 'dry-run' : 'imported', collection: family, boards: boards.length, files: files.length, pages: pages.size, destination }));
  }
} finally { fs.rmSync(temporary, { recursive: true, force: true }); }
