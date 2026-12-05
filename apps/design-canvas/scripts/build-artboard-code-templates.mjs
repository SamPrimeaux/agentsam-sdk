#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '../../..');
const sourceRoot = path.join(repoRoot, 'apps/design-canvas/public/sources');
const uploadedRoot = path.join(sourceRoot, 'uploaded-artboards');
const catalogPath = path.join(uploadedRoot, 'catalog.json');
const publish = process.argv.includes('--publish');
const keepOutput = process.argv.includes('--keep-output');
const limitArg = process.argv.find((arg) => arg.startsWith('--limit='));
const limit = limitArg ? Math.max(1, Number(limitArg.split('=')[1]) || 1) : Infinity;
const packSlug = 'agentsam-artboards';
const packTitle = 'AgentSam Artboards';
const bucketName = 'theme-store';
const bucketId = 'r2_platform_theme_store';
const platformOwnerSql = "(SELECT id FROM auth_users WHERE is_superadmin = 1 AND status = 'active' ORDER BY id LIMIT 1)";
const platformStorageAccountSql = `(SELECT g.provider_account_id FROM agentsam_plugin_oauth_grants g JOIN agentsam_plugin_installations i ON i.id = g.installation_id JOIN agentsam_plugins p ON p.id = i.plugin_id WHERE i.account_id = ${platformOwnerSql} AND p.plugin_key = 'cloudflare' AND p.provider_key = 'cloudflare' AND i.enabled = 1 AND i.setup_status = 'connected' AND g.provider_key = 'cloudflare' AND g.revoked_at IS NULL ORDER BY g.updated_at DESC LIMIT 1)`;
const platformStorageInstallationSql = `(SELECT i.id FROM agentsam_plugin_installations i JOIN agentsam_plugins p ON p.id = i.plugin_id JOIN agentsam_plugin_oauth_grants g ON g.installation_id = i.id WHERE i.account_id = ${platformOwnerSql} AND p.plugin_key = 'cloudflare' AND p.provider_key = 'cloudflare' AND i.enabled = 1 AND i.setup_status = 'connected' AND g.provider_key = 'cloudflare' AND g.provider_account_id = ${platformStorageAccountSql} AND g.revoked_at IS NULL ORDER BY g.updated_at DESC LIMIT 1)`;
const payloadSchemaUri = 'urn:agentsam:design-canvas:code-document:v1';
const rendererKey = 'design-canvas.code-document';

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}
function sql(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') return String(value);
  return "'" + String(value).replace(/'/g, "''") + "'";
}
function jsonSql(value) {
  return sql(JSON.stringify(value));
}
function readText(filePath) {
  return fs.readFileSync(filePath, 'utf8');
}
function parseImports(html) {
  return Array.from(html.matchAll(/<dc-import[^>]*\bname=["']([^"']+)["']/gi), (match) => match[1]);
}
function rewriteRuntimePaths(html) {
  return html
    .replace(/src=["']\.\.\/agentsam\/support\.js["']/g, 'src="./support.js"')
    .replace(/src=["']\.\/support\.js["']/g, 'src="./support.js"')
    .replace(/src=["']\.\.\/agentsam\/vendor\/react\.js["']/g, 'src="./vendor/react.js"')
    .replace(/src=["']\.\/vendor\/react\.js["']/g, 'src="./vendor/react.js"')
    .replace(/src=["']\.\.\/agentsam\/vendor\/react-dom\.js["']/g, 'src="./vendor/react-dom.js"')
    .replace(/src=["']\.\/vendor\/react-dom\.js["']/g, 'src="./vendor/react-dom.js"');
}
function languageFor(name) {
  const ext = path.extname(name).toLowerCase();
  if (ext === '.html' || name.endsWith('.dc.html')) return 'html';
  if (ext === '.css') return 'css';
  if (ext === '.js' || ext === '.mjs') return 'javascript';
  if (ext === '.json') return 'json';
  if (ext === '.svg') return 'svg';
  return 'markdown';
}
function findChrome() {
  const candidates = [
    process.env.CHROME_BIN,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ].filter(Boolean);
  for (const candidate of candidates) if (fs.existsSync(candidate)) return candidate;
  for (const command of ['google-chrome', 'chromium', 'chromium-browser']) {
    try {
      return execFileSync('which', [command], { encoding: 'utf8' }).trim();
    } catch {}
  }
  throw new Error('Google Chrome or Chromium is required for real artboard cover rendering.');
}
function contentType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return ({
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
  })[ext] || 'application/octet-stream';
}
async function startServer() {
  const server = http.createServer((request, response) => {
    try {
      const url = new URL(request.url || '/', 'http://127.0.0.1');
      const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '');
      const target = path.resolve(sourceRoot, relative);
      const rootPrefix = sourceRoot.endsWith(path.sep) ? sourceRoot : sourceRoot + path.sep;
      if (target !== sourceRoot && !target.startsWith(rootPrefix)) {
        response.writeHead(403).end('forbidden');
        return;
      }
      if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
        response.writeHead(404).end('not found');
        return;
      }
      response.writeHead(200, {
        'content-type': contentType(target),
        'cache-control': 'no-store',
        'access-control-allow-origin': '*',
      });
      fs.createReadStream(target).pipe(response);
    } catch {
      response.writeHead(400).end('bad request');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, port: server.address().port };
}
function runChrome(chrome, args, timeoutMs = 60000) {
  return new Promise((resolve, reject) => {
    const child = spawn(chrome, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('Chrome timed out after ' + timeoutMs + 'ms: ' + stderr.slice(-1200)));
    }, timeoutMs);
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) reject(new Error('Chrome exited ' + code + ': ' + stderr.slice(-1600) + stdout.slice(-500)));
      else resolve({ stdout, stderr });
    });
  });
}
async function renderCover(chrome, baseUrl, board, outputDir) {
  const width = Math.max(320, Math.min(1920, Number(board.width) || 1440));
  const height = Math.max(480, Math.min(1440, Number(board.height) || 900));
  const pngPath = path.join(outputDir, board.slug + '.png');
  const webpPath = path.join(outputDir, board.slug + '.webp');
  const url = baseUrl + '/uploaded-artboards/' + encodeURIComponent(board.filename);
  await runChrome(chrome, [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--hide-scrollbars',
    '--disable-dev-shm-usage',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--run-all-compositor-stages-before-draw',
    '--virtual-time-budget=6500',
    '--force-device-scale-factor=1',
    '--window-size=' + width + ',' + height,
    '--screenshot=' + pngPath,
    url,
  ]);
  if (!fs.existsSync(pngPath) || fs.statSync(pngPath).size < 2048) {
    throw new Error('Rendered screenshot is missing or too small for ' + board.filename);
  }
  const stats = await sharp(pngPath).stats();
  const variation = stats.channels.slice(0, 3).reduce((sum, channel) => sum + channel.stdev, 0) / 3;
  if (variation < 1.4) throw new Error('Rendered preview appears blank for ' + board.filename);
  await sharp(pngPath)
    .resize(1200, 750, {
      fit: 'contain',
      background: { r: 23, g: 25, b: 29, alpha: 1 },
    })
    .webp({ quality: 86, effort: 6 })
    .toFile(webpPath);
  const metadata = await sharp(webpPath).metadata();
  return { path: webpPath, width: metadata.width, height: metadata.height, bytes: fs.statSync(webpPath).size, variation };
}
function resolveArtboardFile(filename) {
  const families = ['uploaded-artboards', 'agentsam', 'onboarding', 'onboarding-exports', 'reference', 'media'];
  for (const family of families) {
    const candidate = path.join(sourceRoot, family, filename);
    if (fs.existsSync(candidate)) return { family, path: candidate };
  }
  return null;
}
function collectDependencyFiles(board) {
  const files = new Map();
  const pending = [board.filename];
  while (pending.length) {
    const filename = pending.shift();
    if (files.has(filename)) continue;
    const resolved = resolveArtboardFile(filename);
    if (!resolved) throw new Error('Missing linked artboard dependency ' + filename + ' for ' + board.filename);
    const html = readText(resolved.path);
    files.set(filename, { ...resolved, content: html });
    for (const name of parseImports(html)) {
      const dependency = name.endsWith('.dc.html') ? name : name + '.dc.html';
      if (!files.has(dependency)) pending.push(dependency);
    }
  }
  return files;
}
function makeCodeDocument(board, dependencyFiles) {
  const files = [];
  const idFor = (name) => 'file_' + sha256(board.slug + ':' + name).slice(0, 18);
  const main = dependencyFiles.get(board.filename);
  files.push({
    id: idFor('index.html'),
    name: 'index.html',
    language: 'html',
    content: rewriteRuntimePaths(main.content),
  });
  for (const [filename, entry] of dependencyFiles.entries()) {
    if (filename === board.filename) continue;
    files.push({
      id: idFor(filename),
      name: filename,
      language: languageFor(filename),
      content: rewriteRuntimePaths(entry.content),
    });
  }
  const supportPath = path.join(sourceRoot, 'agentsam/support.js');
  const reactPath = path.join(sourceRoot, 'agentsam/vendor/react.js');
  const reactDomPath = path.join(sourceRoot, 'agentsam/vendor/react-dom.js');
  for (const [name, filePath] of [
    ['support.js', supportPath],
    ['vendor/react.js', reactPath],
    ['vendor/react-dom.js', reactDomPath],
  ]) {
    if (!fs.existsSync(filePath)) throw new Error('Missing shared runtime file: ' + filePath);
    files.push({ id: idFor(name), name, language: languageFor(name), content: readText(filePath) });
  }
  const readme = [
    '# ' + board.title,
    '',
    'Editable AgentSam Design Canvas artboard project.',
    '',
    '- Source artboard: ' + board.filename,
    '- Source archive: ' + board.sourceArchive,
    '- Original viewport: ' + board.width + ' × ' + board.height,
    '- Linked artboards: ' + (board.dependencies || []).join(', '),
    '- Runtime: shared AgentSam Design Component runtime bundled in this project.',
    '',
    'Edit index.html and the linked .dc.html files. The original source artboard remains available in Design Canvas Reference Library.',
  ].join('\n');
  files.push({ id: idFor('README.md'), name: 'README.md', language: 'markdown', content: readme });
  return {
    files,
    activeFileId: idFor('index.html'),
    previewOpen: true,
  };
}
async function uploadObject(key, filePath, mime) {
  execFileSync('wrangler', [
    'r2', 'object', 'put', bucketName + '/' + key,
    '--file', filePath,
    '--content-type', mime,
    '--remote',
    '--force',
  ], { cwd: repoRoot, stdio: 'inherit' });
}
function makeObjectSql(templateId, key, displayName, mime, bytes, checksum, role) {
  const objectId = 'r2obj_' + templateId + '_' + role;
  const metadata = {
    studio_template_id: templateId,
    resource_kind: 'code_template',
    app_id: 'design-canvas',
    role,
    source_family: 'uploaded-artboards',
  };
  return [
    'INSERT INTO r2_objects (id, tenant_id, bucket_id, object_key, display_name, content_type, file_size, etag, checksum, metadata_json, r2_metadata_json, is_public, public_url, version, storage_class, tags, category, uploaded_by, is_active, created_at, updated_at, inventory_source, verified_at)',
    'VALUES (' + [
      sql(objectId), 'NULL', sql(bucketId), sql(key), sql(displayName), sql(mime), String(bytes),
      'NULL', sql(checksum), jsonSql(metadata), sql('{}'), '0', 'NULL', sql('v1'), sql('STANDARD'),
      sql('design-canvas,studio-template,creative-template,code,artboard,' + role), sql('creative-template'),
      sql('agent_sam'), '1', 'unixepoch()', 'unixepoch()', sql('catalog_reference'), 'unixepoch()',
    ].join(', ') + ')',
    'ON CONFLICT(bucket_id, object_key) DO UPDATE SET display_name=excluded.display_name, content_type=excluded.content_type, file_size=excluded.file_size, checksum=excluded.checksum, metadata_json=excluded.metadata_json, r2_metadata_json=excluded.r2_metadata_json, version=excluded.version, tags=excluded.tags, category=excluded.category, uploaded_by=excluded.uploaded_by, is_active=1, updated_at=unixepoch(), inventory_source=excluded.inventory_source, verified_at=unixepoch();',
  ].join(' ');
}
function makeTemplateSql(board, payloadKey, payloadHash, previewKey, previewHash, payloadBytes, previewBytes) {
  const templateId = 'tpl_dc_code_artboard_' + board.slug.replace(/-/g, '_') + '_v1';
  const sku = 'DC-CODE-ARTBOARD-' + board.slug.toUpperCase();
  const tags = ['design-canvas', 'code', 'artboard', 'editable', 'agentsam'];
  const specs = {
    document_type: 'code',
    document_engine: 'CodeDocument',
    template_role: 'editable_artboard',
    source_family: 'uploaded-artboards',
    source_filename: board.filename,
    source_archive: board.sourceArchive,
    viewport: { width: board.width, height: board.height },
    entry_file: 'index.html',
    linked_artboards: board.dependencies || [],
    editable: true,
    preview: { format: 'webp', width: 1200, height: 750, rendered: true },
    runtime: 'agentsam-design-component',
  };
  const sourceRefs = [{
    type: 'source_artboard',
    family: 'uploaded-artboards',
    filename: board.filename,
    archive: board.sourceArchive,
    sha256: board.sourceSha256,
  }];
  const columns = 'id, sku, app_id, resource_kind, pack_slug, pack_title, category, title, description, use_case, tags_json, specs_json, payload_storage_provider, payload_storage_account_id, payload_storage_bucket, payload_storage_access_mode, payload_storage_binding_name, payload_storage_installation_id, payload_r2_key, payload_sha256, payload_schema_uri, preview_storage_provider, preview_storage_account_id, preview_storage_bucket, preview_storage_access_mode, preview_storage_binding_name, preview_storage_installation_id, preview_r2_key, renderer_key, compatible_apps_json, source_refs_json, version, status, sort_order, created_at, updated_at';
  const values = [
    sql(templateId), sql(sku), sql('design-canvas'), sql('code_template'), sql(packSlug), sql(packTitle),
    sql(board.category), sql(board.title), sql(board.description),
    sql('Start from this editable artboard project and customize its HTML and linked source files in AgentSam Work.'),
    jsonSql(tags), jsonSql(specs), sql('cloudflare_r2'), platformStorageAccountSql, sql(bucketName), sql('plugin_oauth'),
    sql(null), platformStorageInstallationSql, sql(payloadKey), sql(payloadHash), sql(payloadSchemaUri),
    sql('cloudflare_r2'), platformStorageAccountSql, sql(bucketName), sql('plugin_oauth'), sql(null),
    platformStorageInstallationSql, sql(previewKey), sql(rendererKey), jsonSql(['design-canvas']), jsonSql(sourceRefs),
    '1', sql('active'), String(20000 + Number(board.sortOrder || 0)), 'unixepoch()', 'unixepoch()',
  ];
  const updates = [
    'sku=excluded.sku', 'app_id=excluded.app_id', 'resource_kind=excluded.resource_kind',
    'pack_slug=excluded.pack_slug', 'pack_title=excluded.pack_title', 'category=excluded.category',
    'title=excluded.title', 'description=excluded.description', 'use_case=excluded.use_case',
    'tags_json=excluded.tags_json', 'specs_json=excluded.specs_json',
    'payload_storage_provider=excluded.payload_storage_provider', 'payload_storage_account_id=excluded.payload_storage_account_id',
    'payload_storage_bucket=excluded.payload_storage_bucket', 'payload_storage_access_mode=excluded.payload_storage_access_mode',
    'payload_storage_binding_name=excluded.payload_storage_binding_name', 'payload_storage_installation_id=excluded.payload_storage_installation_id',
    'payload_r2_key=excluded.payload_r2_key', 'payload_sha256=excluded.payload_sha256', 'payload_schema_uri=excluded.payload_schema_uri',
    'preview_storage_provider=excluded.preview_storage_provider', 'preview_storage_account_id=excluded.preview_storage_account_id',
    'preview_storage_bucket=excluded.preview_storage_bucket', 'preview_storage_access_mode=excluded.preview_storage_access_mode',
    'preview_storage_binding_name=excluded.preview_storage_binding_name', 'preview_storage_installation_id=excluded.preview_storage_installation_id',
    'preview_r2_key=excluded.preview_r2_key',
    'renderer_key=excluded.renderer_key', 'compatible_apps_json=excluded.compatible_apps_json',
    'source_refs_json=excluded.source_refs_json', 'version=excluded.version', 'status=excluded.status',
    'sort_order=excluded.sort_order', 'updated_at=unixepoch()',
  ];
  return [
    'INSERT INTO studio_templates (' + columns + ') VALUES (' + values.join(', ') + ') ON CONFLICT(id) DO UPDATE SET ' + updates.join(', ') + ';',
    makeObjectSql(templateId, payloadKey, board.title + ' editable project', 'application/json', payloadBytes, payloadHash, 'payload'),
    makeObjectSql(templateId, previewKey, board.title + ' cover preview', 'image/webp', previewBytes, previewHash, 'preview'),
  ].join('\n');
}

if (!fs.existsSync(catalogPath)) {
  throw new Error('Missing imported artboard catalog. Run import-artboards.mjs first.');
}
const catalog = JSON.parse(readText(catalogPath));
if (!Array.isArray(catalog.boards) || !catalog.boards.length) throw new Error('Imported artboard catalog is empty.');
const boards = catalog.boards.slice(0, limit);
const chrome = findChrome();
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-code-artboards-'));
const outputDir = path.join(tempRoot, 'output');
fs.mkdirSync(outputDir, { recursive: true });
let server;
try {
  const started = await startServer();
  server = started.server;
  const baseUrl = 'http://127.0.0.1:' + started.port;
  const results = [];
  const sqlStatements = [];

  for (const board of boards) {
    const dependencies = collectDependencyFiles(board);
    const codeDocument = makeCodeDocument(board, dependencies);
    const payload = { type: 'code', data: codeDocument };
    const payloadPath = path.join(outputDir, board.slug + '.project.json');
    const payloadText = JSON.stringify(payload);
    fs.writeFileSync(payloadPath, payloadText);
    const payloadHash = sha256(payloadText);
    const cover = await renderCover(chrome, baseUrl, board, outputDir);
    const previewHash = sha256(fs.readFileSync(cover.path));
    const templateId = 'tpl_dc_code_artboard_' + board.slug.replace(/-/g, '_') + '_v1';
    const payloadKey = 'templates/creative/design-canvas/code/' + board.slug + '/v1/project.json';
    const previewKey = 'previews/templates/creative/design-canvas/code/' + board.slug + '/v1/cover.webp';

    if (publish) {
      await uploadObject(payloadKey, payloadPath, 'application/json');
      await uploadObject(previewKey, cover.path, 'image/webp');
      sqlStatements.push(makeTemplateSql(
        board, payloadKey, payloadHash, previewKey, previewHash,
        fs.statSync(payloadPath).size, cover.bytes,
      ));
    }

    results.push({
      id: templateId,
      title: board.title,
      category: board.category,
      source: board.filename,
      dependencies: dependencies.size - 1,
      payloadBytes: fs.statSync(payloadPath).size,
      previewBytes: cover.bytes,
      preview: cover.width + 'x' + cover.height,
      variation: Number(cover.variation.toFixed(2)),
      published: publish,
    });
    console.log((publish ? 'PUBLISHED ' : 'RENDERED ') + board.title + ' · ' + board.filename);
  }

  if (publish) {
    const sqlPath = path.join(outputDir, 'register-artboard-templates.sql');
    fs.writeFileSync(sqlPath, sqlStatements.join('\n'));
    execFileSync('wrangler', [
      'd1', 'execute', 'inneranimalmedia-business',
      '--remote', '--file', sqlPath,
    ], { cwd: repoRoot, stdio: 'inherit' });
  }

  const summary = {
    mode: publish ? 'published' : 'dry-run',
    pack: packSlug,
    requested: boards.length,
    rendered: results.length,
    publishedTemplates: publish ? results.length : 0,
    uploadedR2Objects: publish ? results.length * 2 : 0,
    failures: 0,
    results,
  };
  console.log(JSON.stringify(summary, null, 2));

  if (keepOutput) {
    const retained = path.join(repoRoot, 'apps/design-canvas/.cache/artboard-template-build');
    fs.mkdirSync(path.dirname(retained), { recursive: true });
    fs.rmSync(retained, { recursive: true, force: true });
    fs.cpSync(outputDir, retained, { recursive: true });
    console.log('Kept generated payloads and previews at ' + path.relative(repoRoot, retained));
  }
} finally {
  if (server) await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
