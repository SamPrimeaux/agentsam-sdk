#!/usr/bin/env node
/**
 * Exercise the compiled Cloudflare Worker through real HTTP before deploying.
 * This catches runtime route errors that TypeScript, Vite and Wrangler dry-run
 * cannot catch, including unresolved symbols in backend/worker/index.js.
 *
 * Uses isolated local Wrangler bindings: no production D1/R2 writes or remote
 * secret access. The Hyperdrive URL is deliberately a non-connected local stub.
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const workerBin = resolve(root, 'node_modules/.bin/wrangler');
const port = await new Promise((ok, fail) => {
  const server = createServer();
  server.once('error', fail);
  server.listen(0, '127.0.0.1', () => {
    const address = server.address();
    const selectedPort = typeof address === 'object' && address ? address.port : null;
    server.close(() => selectedPort ? ok(selectedPort) : fail(new Error('no_ephemeral_port')));
  });
});
const base = `http://127.0.0.1:${port}`;
let logs = '';
const child = spawn(workerBin, [
  'dev', '-c', 'backend/wrangler.jsonc', '--local', '--ip', '127.0.0.1',
  '--port', String(port), '--inspector-port', '0',
], {
  cwd: root,
  detached: process.platform !== 'win32',
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env,
    CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE:
      process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ||
      'postgres://localhost:localhost@127.0.0.1:5432/studio_smoke_unconnected',
  },
});
for (const stream of [child.stdout, child.stderr]) {
  stream.on('data', (chunk) => { logs = (logs + String(chunk)).slice(-14000); });
}
function shutdown() {
  try {
    if (process.platform !== 'win32') process.kill(-child.pid, 'SIGTERM');
    else child.kill('SIGTERM');
  } catch { /* already stopped */ }
}
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
const request = async (pathname) => fetch(base + pathname, {
  redirect: 'manual',
  signal: AbortSignal.timeout(5000),
});
const send = async (pathname, { method = 'GET', headers = {}, body } = {}) => fetch(base + pathname, {
  method, redirect: 'manual', signal: AbortSignal.timeout(5000),
  headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
  body: body === undefined ? undefined : JSON.stringify(body),
});
try {
  let ready = false;
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('local_worker_exited_early');
    try {
      const response = await request('/health');
      if (response.status === 200) { ready = true; break; }
    } catch { /* starting */ }
    await pause(500);
  }
  if (!ready) throw new Error('local_worker_not_ready');
  // Merchant first-run is deliberately public, while identity and store writes
  // continue to use the existing signed-in account authority.
  {
    const canonical = await request('/start');
    if (canonical.status !== 308 || new URL(canonical.headers.get('location'),base).pathname !== '/start/')
      throw new Error('merchant entry must resolve its host-owned canonical mount');
    const response = await request('/start/');
    const text = await response.text();
    if (response.status !== 200 || !text.includes('id="start-signup"') ||
        !text.includes('id="start-create"') ||
        response.headers.get('cache-control') !== 'private, no-store') {
      throw new Error('merchant entry must serve the portable Ecommerce CMS setup document');
    }
    for (const assetPath of ['/start/store-start.js','/start/store-start.css']) {
      const asset = await request(assetPath);
      if (asset.status !== 200) throw new Error(assetPath + ' missing from deployed Worker assets');
    }
    const routes = await request('/start/config');
    const projected = await routes.json();
    if (routes.status !== 200 || projected.identity.login !== '/auth/login' ||
        projected.sites.create !== '/api/cms/sites' || projected.destinations.store !== '/admin/store?site_id={site_id}')
      throw new Error('merchant setup route projection does not match host identity and CMS authorities');
    const sites = await request('/api/cms/sites');
    if (sites.status !== 401) throw new Error('/api/cms/sites must reject anonymous store inventory');
    const signin = await request('/auth/login?next=%2Fstart');
    const signup = await request('/auth/signup?next=%2Fstart');
    if (signin.status !== 200 || signup.status !== 200)
      throw new Error('first-run Sign in/Sign up destinations must resolve through the owned identity portal');
    console.log('PASS /start: visitor signup/login, protected store API and staged assets');
  }

  // Every anonymous /admin document AND /admin script is identity-gated.
  // A redirect is the expected success case; serving HTML or JS anonymously
  // would expose the admin boundary and must fail the deployment smoke test.
  const protectedAdminRoutes = [
    '/admin', '/admin/', '/admin/cad', '/admin/agentsam',
    '/admin/products', '/admin/products?view=collections',
    '/admin/products?view=platform', '/admin/products/create',
    '/admin/inventory', '/admin/orders', '/admin/discounts',
    '/admin/content', '/admin/content?kind=image', '/admin/content?kind=video',
    '/admin/moviemode', '/admin/moviemode/edit',
    '/admin/moviemode/edit?project=smoke',
    '/admin/store', '/admin/pages', '/admin/theme-editor?slug=home',
    '/admin/theme-editor?new=1&site_id=site-a',
    '/admin/sites/site-a/pages/page-home/editor',
    '/admin/sites/site-a/themes/theme_plain-jane/editor/home',
    '/admin/sites/site-a/settings/editor',
    '/admin/preferences', '/admin/subscribers', '/admin/products.html',
    '/admin/theme-project-editor?site_id=site-a&project=theme_plain-jane',
    '/admin/theme-code-editor?site_id=site-a&project=theme_plain-jane',
    '/admin/js/theme-studio-bootstrap.mjs', '/admin/js/theme-editor-entry-resolution.mjs',
    '/admin/js/agentsam-nav.js', '/admin/host-config.js',
    '/media', '/media/images', '/media/videos', '/media/models', '/media/files',
    '/admin/media', '/admin/media/images', '/admin/media/videos', '/admin/media/models', '/admin/media/files',
    '/admin/forms', '/admin/chats', '/admin/settings/general',
    '/admin/analytics', '/admin/themes', '/admin/projects',
    '/admin/library', '/admin/samsketch', '/admin/samspeaks',
    '/admin/apps/ecommerce-cms-agentsam',
  ];
  for (const pathname of protectedAdminRoutes) {
    const response = await request(pathname);
    const destination = response.headers.get('location');
    const target = destination ? new URL(destination, base) : null;
    if (response.status !== 302 || target?.pathname !== '/auth/login' ||
        target.searchParams.get('next') !== pathname ||
        response.headers.get('cache-control') !== 'private, no-store') {
      throw new Error(pathname + ' must require verified Identity before returning the shell or assets; got ' +
        response.status + ' -> ' + (destination || 'none'));
    }
    console.log('PASS ' + pathname + ': anonymous -> identity login');
  }
  // Trailing-slash Media Library URLs canonicalize before the public R2 asset
  // handler sees an empty key, then enforce the same identity boundary.
  for (const [path, canonicalPath] of [
    ['/media/', '/media'],
    ['/media/images/', '/media/images'],
    ['/media/videos/', '/media/videos'],
    ['/media/models/', '/media/models'],
    ['/media/files/', '/media/files'],
  ]) {
    const response = await request(path);
    const destination = response.headers.get('location');
    const target = destination ? new URL(destination, base) : null;
    if (response.status !== 301 || target?.pathname !== canonicalPath) {
      throw new Error(path + ' must canonicalize to ' + canonicalPath + ', got ' +
        response.status + ' -> ' + (destination || 'none'));
    }
    const protectedResponse = await request(canonicalPath);
    const protectedTarget = protectedResponse.headers.get('location');
    const login = protectedTarget ? new URL(protectedTarget, base) : null;
    if (protectedResponse.status !== 302 || login?.pathname !== '/auth/login' ||
        login.searchParams.get('next') !== canonicalPath) {
      throw new Error(canonicalPath + ' must require identity after canonicalization, got ' +
        protectedResponse.status + ' -> ' + (protectedTarget || 'none'));
    }
    console.log('PASS ' + path + ' -> ' + canonicalPath + ' -> identity login');
  }

  // Retired Sites URLs never render a page of their own.
  for (const path of ['/sites', '/admin/sites', '/admin/sites/?showcase=resolve']) {
    const response = await request(path);
    const login = new URL(response.headers.get('location') || '/', base);
    if (response.status !== 302 || login.pathname !== '/auth/login') {
      throw new Error(path + ' must require identity before entering the Store, got ' +
        response.status + ' -> ' + login.pathname);
    }
    console.log('PASS ' + path + ' -> identity login (retired Sites URL)');
  }

  // Retired dashboard aliases are permanent compatibility redirects, then the
  // canonical destination must enforce the same identity boundary.
  const legacyAdminRedirects = [
    ['/chats', '/admin/chats'],
    ['/forms', '/admin/forms'],
    ['/settings/general', '/admin/settings/general'],
    ['/cad', '/admin/cad'],
    ['/projects?view=active', '/admin/projects?view=active'],
    ['/apps/ecommerce-cms-agentsam?page=%2Fadmin%2Fgrowth', '/admin/apps/ecommerce-cms-agentsam?page=%2Fadmin%2Fgrowth'],
  ];
  for (const [legacyPath, canonicalPath] of legacyAdminRedirects) {
    const response = await request(legacyPath);
    const destination = response.headers.get('location');
    const target = destination ? new URL(destination, base) : null;
    const expected = new URL(canonicalPath, base);
    if (response.status !== 301 || target?.pathname !== expected.pathname ||
        target?.search !== expected.search) {
      throw new Error(legacyPath + ' must canonicalize to ' + canonicalPath + ', got ' +
        response.status + ' -> ' + (destination || 'none'));
    }
    const protectedResponse = await request(target.pathname + target.search);
    const protectedTarget = protectedResponse.headers.get('location');
    const login = protectedTarget ? new URL(protectedTarget, base) : null;
    if (protectedResponse.status !== 302 || login?.pathname !== '/auth/login' ||
        login.searchParams.get('next') !== target.pathname + target.search) {
      throw new Error(canonicalPath + ' must require identity after canonicalization, got ' +
        protectedResponse.status + ' -> ' + (protectedTarget || 'none'));
    }
    console.log('PASS ' + legacyPath + ' -> ' + canonicalPath + ' -> identity login');
  }
  for (const op of ['health','tts','script-assist','compose']) {
    const response=await request('/api/samspeaks/'+op,op==='health'?{}:{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
    if(response.status!==401)throw new Error('SamSpeaks '+op+' must require verified account; got '+response.status);
    console.log('PASS SamSpeaks '+op+': anonymous request denied');
  }
  const samSpeaksEntry=await request('/samspeaks/');
  if(!samSpeaksEntry.ok || !(await samSpeaksEntry.text()).includes('/samspeaks/assets/'))throw new Error('SamSpeaks embedded frontend not staged');
  console.log('PASS /samspeaks/: embedded application');
  const publicForm = await request('/forms/embed/form-smoke');
  if (publicForm.status === 301 ||
      (publicForm.headers.get('location') || '').includes('/admin/forms')) {
    throw new Error('published form embed must remain outside the admin namespace');
  }
  console.log('PASS /forms/embed/: public embed remains outside admin redirects');
  // The editor modules remain deployed, but admin entry modules are not
  // allowed to be fetched until a verified account session exists.
  for (const pathname of [
    '/theme-editor/project.mjs', '/theme-editor/bridge.mjs', '/theme-editor/mount.mjs',
    '/ecommerce-cms-agentsam/theme-editor/routes.mjs', '/ecommerce-cms-agentsam/theme-editor/cms-page-adapter.mjs',
    '/theme-editor/starter-project.mjs', '/theme-editor/starter-products.mjs',
    '/theme-editor/starter-chrome.mjs', '/theme-editor/system-template-registry.mjs',
  ]) {
    const response = await request(pathname);
    const type = response.headers.get('content-type') || '';
    if (response.status !== 200 || !/javascript/.test(type))
      throw new Error(`${pathname} expected public executable editor runtime, got ${response.status}: ${type}`);
    console.log(`PASS ${pathname}: installed editor runtime`);
  }
  // Protected Completeful routes must reach the JSON API, never fall through
  // to a static HTML page or an unhandled Worker exception.
  for (const pathname of [
    '/api/admin/completeful/status',
    '/api/admin/completeful/catalog?category=apparel',
    '/api/analytics/overview',
    '/api/analytics/financial',
    '/api/analytics/health',
    '/api/analytics/health-dashboard',
    '/api/analytics/tool-usage',
    '/api/analytics/logs/recent',
    '/api/settings/companions',
    '/api/apps/launcher',
    '/api/browser/history',
    '/api/widgets',
    '/api/sdk/context',
    '/api/settings/new-tab',
    '/api/settings/browser',
    '/api/admin/moviemode/storage',
    '/api/work/canvases',
    '/api/work/workflows',
    '/api/work/canvases/canvas_aaaaaaaaaaaa',
    '/api/work/canvases/canvas_aaaaaaaaaaaa/directions',
    '/api/work/canvases/canvas_aaaaaaaaaaaa/runs',
    '/api/work/canvases/canvas_aaaaaaaaaaaa/events?after=0',
    '/api/work/canvases/canvas_aaaaaaaaaaaa/runs/run_aaaaaaaaaaaa',
    '/api/work/canvases/canvas_aaaaaaaaaaaa/runs/run_aaaaaaaaaaaa/execute',
    '/api/work/canvases/canvas_aaaaaaaaaaaa/runs/run_aaaaaaaaaaaa/cancel',
    '/api/work/canvases/canvas_aaaaaaaaaaaa/cms/validate',
    '/api/work/canvases/canvas_aaaaaaaaaaaa/cms/convert',
  ]) {
    const response = await request(pathname);
    const contentType = response.headers.get('content-type') || '';
    if (response.status !== 401 || !contentType.includes('application/json')) {
      throw new Error(`${pathname} expected protected JSON 401, got ${response.status}: ${contentType}`);
    }
    console.log(`PASS ${pathname}: authenticated JSON route`);
  }

  // Remote Control and delegated-credential routes sit on the same compiled
  // Worker the CLI talks to. Each must be reachable (not an unhandled exception
  // or a static fallthrough), answer JSON, and refuse anonymous or forged callers
  // with a client-error status, never a 5xx and never a success.
  const rcProbes = [
    ['POST /api/machines/pair', '/api/machines/pair', { method: 'POST', body: { code: 'agsm-0000-0000-0000' } }],
    ['POST /api/machines/tool', '/api/machines/tool', { method: 'POST', body: { tool: 'machine_list' } }],
    ['POST /api/machines/report', '/api/machines/report', { method: 'POST', headers: { authorization: 'Bearer agsmc_smoke_forged_credential' }, body: { verify: true } }],
    ['GET /api/machines', '/api/machines', {}],
    ['POST /api/machines', '/api/machines', { method: 'POST', body: { name: 'smoke' } }],
    ['POST /api/machines/conn_smoke/rotate', '/api/machines/conn_smoke/rotate', { method: 'POST', body: { recover: true } }],
    ['POST /api/agent/credentials', '/api/agent/credentials', { method: 'POST', body: { scopes: ['terminal.read'] } }],
    ['POST /api/agent/credentials (forged brk_)', '/api/agent/credentials', { method: 'POST', headers: { authorization: 'Bearer brk_smoke_forged_credential' }, body: { scopes: ['terminal.read'] } }],
    ['POST /api/agent/credentials/x/renew', '/api/agent/credentials/brkcred_smoke/renew', { method: 'POST', body: {} }],
    ['DELETE /api/agent/credentials/x', '/api/agent/credentials/brkcred_smoke', { method: 'DELETE' }],
  ];
  for (const [label, pathname, init] of rcProbes) {
    const response = await send(pathname, init);
    const contentType = response.headers.get('content-type') || '';
    const text = await response.text();
    // The smoke Worker's local D1 has no schema, so a path that must reach the
    // store answers a retryable 503. That is still a refusal; a 2xx, an HTML
    // fallthrough or an unhandled 5xx is not.
    const storeUnavailable = response.status === 503;
    if (!(response.status >= 400 && response.status < 500) && !storeUnavailable) {
      throw new Error(`${label} expected a JSON refusal, got ${response.status}: ${contentType}`);
    }
    if (!contentType.includes('application/json')) throw new Error(`${label} expected JSON, got ${contentType}`);
    let payload = null;
    try { payload = JSON.parse(text); } catch { /* checked below */ }
    if (!payload || payload.ok !== false) throw new Error(`${label} must answer {ok:false}, got ${text.slice(0, 120)}`);
    if (storeUnavailable && payload.retryable !== true) throw new Error(`${label} 503 must be marked retryable`);
    if (/agsmc_smoke_forged_credential|brk_smoke_forged_credential/.test(text)) {
      throw new Error(`${label} echoed a presented credential`);
    }
    if (/D1_ERROR|SQLITE|no such (table|column)|stack/i.test(text)) {
      throw new Error(`${label} leaked internal error text: ${text.slice(0, 120)}`);
    }
    console.log(`PASS ${label}: ${response.status} ${payload.error || 'refused'}`);
  }
  // No anonymous account can install a native app through the shared Apps picker.
  const installProbe = await fetch(base + '/api/apps/install', {
    method:'POST', headers:{'content-type':'application/json'},
    body:JSON.stringify({key:'agentsam-app-samsketch'}), redirect:'manual',
    signal:AbortSignal.timeout(5000),
  });
  if (installProbe.status !== 401 || !(installProbe.headers.get('content-type')||'').includes('application/json'))
    throw new Error('/api/apps/install expected authenticated JSON 401, got ' + installProbe.status);
  console.log('PASS /api/apps/install: unauthenticated installation rejected');
  // An anonymous request must not fetch the Apps picker implementation.
  // Packaged artifact presence is checked by the build pipeline; its network
  // access is protected by the /admin boundary above.
  // The platform must never serve the embedded customer's legacy login
  // or send AgentSam credentials to /api/admin/login.
  for (const legacyLogin of [
    '/admin/login',
    '/admin/login.html',
    '/ecommerce-cms-agentsam/admin/login',
  ]) {
    const result = await request(legacyLogin);
    const target = result.headers.get('location');
    if (result.status !== 302 || new URL(target, base).pathname !== '/auth/login') {
      throw new Error(`legacy login ${legacyLogin} did not resolve to /auth/login: ${result.status} ${target}`);
    }
    console.log(`PASS ${legacyLogin}: redirected to canonical identity login`);
  }
  const icon = await request('/shared/app-icon.png');
  const iconRedirect = icon.status === 302 &&
    new URL(icon.headers.get('location'), base).pathname === '/__agentsam/pwa/icon-512.png';
  const iconAsset = icon.status === 200 && (icon.headers.get('content-type') || '').includes('image/png');
  if (!iconRedirect && !iconAsset) {
    throw new Error(`AgentSam login icon is unavailable: ${icon.status} ${icon.headers.get('content-type')}`);
  }
  console.log('PASS AgentSam login icon: valid hosted brand asset');
} catch (error) {
  console.error('WORKER ROUTE SMOKE FAILED:', error.message);
  console.error(logs.slice(-5500));
  process.exitCode = 1;
} finally {
  shutdown();
}
