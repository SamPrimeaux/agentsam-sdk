import { resolveCloudflareProviderClient } from './cloudflare-plugin-oauth.js';
import { handleWorkersAIMarkdownRequest, isWorkersAIMarkdownRequest } from "./work-workers-ai-markdown.js";
import { normalizePluginOAuthScopes, resolvePluginOAuthGrant } from "./plugin-oauth-store.js";
/**
 * Hosted WorkHost API — real account-owned snapshot for Artifacts / Projects / Tickets.
 */

import { listAccountLibraryResources, serveAccountLibraryFile, serveAccountLibraryMediaFile, mutateAccountLibraryArtifact, mutateAccountLibraryMediaAsset } from './work-library-resources.js';
import { handleWorkCadRequest, isWorkCadRequest } from './work-cad-models.js';
import { handleWorkCadCatalogRequest, isWorkCadCatalogRequest } from './work-cad-catalog.js';
import { handleCanvasRequest, isCanvasRequest } from './work-canvas.js';
import { handleWorkflowCanvasRequest, isWorkflowCanvasRequest } from './work-workflows.js';
import { workflowScope, WORKFLOW_ACCOUNT_HEADER } from './workflow-account.js';
import { handleCanvasCms } from './work-canvas-cms.js';
import { handleSamSketchSceneRequest, isSamSketchSceneRequest } from './work-samsketch-scenes.js';
import { readProjectInsights } from './work-project-insights.js';
import { handleProjectTimer } from './work-project-metrics.js';
import { handleProjectContextRequest, isProjectContextRequest } from './work-project-context.js';
import { handleWorkData, isWorkDataRequest, listEvents, listProjects, listTickets, ticketAnalytics } from './work-data.js';
import { handleConnectorWorkRequest, isConnectorWorkRequest } from './connector-oauth.js';
import { handleIdeSourceRequest, isIdeSourceRequest } from './ide-source-service.js';
import { beginGmailOAuth, disconnectGmail, listGmailConnections, loadGmailMessages, mutateGmailMessage, selectReadableGmailConnection, sendGmailMessage } from './gmail-service.js';

const DEFAULT_NAV = Object.freeze([
  { id: 'calendar', label: 'Calendar', href: '/admin/collaborate', group: 'work' },
  { id: 'tickets', label: 'Tickets', href: '/admin/tickets', group: 'work' },
  { id: 'mail', label: 'Mail', href: '/admin/mail', group: 'work' },
  { id: 'projects', label: 'Projects', href: '/admin/projects', group: 'work' },
  { id: 'artifacts', label: 'Library', href: '/admin/artifacts', group: 'files' },
]);

const WORK_CAPABILITIES = Object.freeze({
  tickets: { create: true, update: true, delete: true },
  projects: { create: true, update: true, delete: true },
  calendar: { create: true, update: true, delete: true },
});

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function clean(value) {
  return value == null ? '' : String(value).trim();
}

const CLOUDFLARE_MAIL_SCOPES = Object.freeze({
  sending: ['email-sending.read', 'email-sending.write'],
  routing: [
    'email-routing-address.read',
    'email-routing-address.write',
    'email-routing-rule.read',
    'email-routing-rule.write',
    'zone-settings.read',
    'zone-settings.write',
  ],
  security: [
    'cloud-email-security.read',
    'cloud-email-security.write',
    'email-security-dmarcreports.write',
  ],
});

function parseScopeSet(...values) {
  const out = new Set();
  for (const value of values) {
    if (!value) continue;
    let items = [];
    if (Array.isArray(value)) items = value;
    else {
      const raw = clean(value);
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) items = parsed;
        else items = raw.split(/[\s,]+/);
      } catch {
        items = raw.split(/[\s,]+/);
      }
    }
    for (const item of items) {
      for (const normalized of clean(item).toLowerCase().split(/[\s,]+/).filter(Boolean)) {
        out.add(normalized);
      }
    }
  }
  return out;
}

async function loadCloudflareMailConnection(env, userId) {
  if (!env.DB?.prepare) return null;
  try {
    // Shared OAuth store resolver owns grant selection (explicit, single, or
    // the one preferred connection); ambiguous or disabled grants resolve to
    // no connection here instead of a guessed provider account.
    const clientId=(await resolveCloudflareProviderClient(env))?.clientId;
    if (!clientId) return null;
    const row = await resolvePluginOAuthGrant(env,userId,"cloudflare","",{
      pluginKey:"cloudflare",grantKind:"provider",clientId,
    }).catch(()=>null);
    if (!row) return null;
    const scopeSet = parseScopeSet(normalizePluginOAuthScopes(row.scopes_json || []));
    const capabilities = [];
    const hasSending = CLOUDFLARE_MAIL_SCOPES.sending.every(scope=>scopeSet.has(scope));
    const hasRouting = CLOUDFLARE_MAIL_SCOPES.routing.every(scope=>scopeSet.has(scope));
    if (hasSending) capabilities.push("email.sending");
    if (hasRouting) capabilities.push("email.routing");
    if (CLOUDFLARE_MAIL_SCOPES.security.every(scope=>scopeSet.has(scope))) capabilities.push("email.security");
    return {
      id:"cloudflare:"+String(row.provider_account_id || ""),
      provider:"cloudflare",
      label:"Cloudflare Email",
      kind:"infrastructure",
      status:row.health_status==="auth_error"?"reconnect_required":(hasSending && hasRouting ? "connected" : "needs_scope"),
      accountIdentifier:String(row.provider_account_id || ""),
      scopes:[...scopeSet],
      capabilities,
      connection_id:row.installation_id,
    };
  } catch {
    return null;
  }
}

function gmailAccountFromConnectionId(connectionId) {
  const raw = clean(connectionId);
  const prefix = 'google_gmail:';
  return raw.startsWith(prefix) ? raw.slice(prefix.length) : '';
}

function kindFromName(name, mime) {
  const lower = `${clean(name)} ${clean(mime)}`.toLowerCase();
  if (/\.(png|jpe?g|gif|webp|svg|avif)(\?|$)/.test(lower) || lower.includes('image/')) {
    return 'image';
  }
  if (/\.(mp4|webm|mov|m4v|mkv)(\?|$)/.test(lower) || lower.includes('video/')) {
    return 'video';
  }
  if (/\.(mp3|wav|flac|aac|ogg|m4a)(\?|$)/.test(lower) || lower.includes('audio/')) {
    return 'audio';
  }
  if (/\.(glb|gltf|obj|fbx|stl|3mf|usd|usda|usdc)(\?|$)/.test(lower) || lower.includes('model/')) {
    return 'model';
  }
  if (/\.(zip|tar|gz|tgz|7z|rar)(\?|$)/.test(lower) || lower.includes('zip') || lower.includes('archive')) {
    return 'archive';
  }
  if (/\.(js|ts|tsx|jsx|mjs|cjs|py|rs|go|java|css|html|json|yaml|yml)(\?|$)/.test(lower)) {
    return 'code';
  }
  return 'document';
}

function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function relativeLabel(unixSeconds) {
  const ts = Number(unixSeconds);
  if (!Number.isFinite(ts) || ts <= 0) return null;
  const ms = ts > 1e12 ? ts : ts * 1000;
  const diff = Date.now() - ms;
  if (diff < 60_000) return 'Just now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)}d ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** Read a registered private drawing only through its owning project and
 * its matching R2 storage registration. No raw bucket key in the client URL. */
export async function readProjectDrawingFile(env, accountId, projectId, drawingId) {
  if(!env.DB?.prepare || !env.CAD_PROJECT_ASSETS?.get || !clean(accountId) ||
     !/^\d+$/.test(String(drawingId))) {
    return json({ok:false,error:'drawing_unavailable'},404);
  }
  const row=await env.DB.prepare(
    "SELECT d.r2_key,d.filename,d.title FROM project_draws d " +
    "JOIN projects p ON p.id=d.project_id " +
    "JOIN project_storage s ON s.id=d.storage_id AND s.project_id=p.id " +
    "WHERE d.id=? AND d.project_id=? AND p.account_id=? " +
    "AND LOWER(s.storage_type)='r2' AND s.storage_name='cad' AND s.status='active' LIMIT 1"
  ).bind(Number(drawingId),projectId,accountId).first();
  if(!row || !clean(row.r2_key))return json({ok:false,error:'drawing_not_found'},404);
  const file=await env.CAD_PROJECT_ASSETS.get(clean(row.r2_key));
  if(!file)return json({ok:false,error:'drawing_file_missing'},404);
  const name=(clean(row.filename)||clean(row.title)||('drawing-'+drawingId))
    .replace(/[\r\n"\\]/g,'_').slice(0,120);
  const lower=name.toLowerCase();
  const inline= /\.(pdf|png|jpe?g|webp|gif)$/i.test(lower);
  const type=/\.pdf$/i.test(lower)?'application/pdf':
    /\.png$/i.test(lower)?'image/png':
    /\.jpe?g$/i.test(lower)?'image/jpeg':
    /\.webp$/i.test(lower)?'image/webp':
    /\.gif$/i.test(lower)?'image/gif':'application/octet-stream';
  return new Response(file.body,{status:200,headers:{
    'content-type':type,
    'content-disposition':(inline?'inline':'attachment')+'; filename="'+name+'"',
    'cache-control':'private, no-store',
    'x-content-type-options':'nosniff',
    'x-frame-options':'SAMEORIGIN',
    'content-security-policy':"default-src 'none'; frame-ancestors 'self'",
  }});
}

/** Registered CAD drawings are still first-class project files, even before
 * they are reindexed into media_assets. Require both the canonical project owner
 * and an existing matching project_storage registration. Never expose R2 keys. */
export async function loadProjectDraws(db,accountId) {
  if (!db?.prepare || !clean(accountId)) return [];
  try {
    const result = await db.prepare(
      "SELECT d.id,d.project_id,d.title,d.filename,d.generation_type,d.created_at,d.sha256 " +
      "FROM project_draws d JOIN projects p ON p.id=d.project_id " +
      "JOIN project_storage s ON s.id=d.storage_id AND s.project_id=d.project_id " +
      "WHERE p.account_id=? ORDER BY d.created_at DESC,d.id DESC LIMIT 500"
    ).bind(accountId).all();
    return (result.results||[]).map(row=>{
      const name=clean(row.title)||clean(row.filename)||('CAD drawing '+row.id);
      const when=Date.parse(clean(row.created_at).replace(' ','T')+'Z');
      return {
        id:'draw:'+row.id,
        projectId:clean(row.project_id),
        name,
        source:'artifacts',
        kind:kindFromName(clean(row.filename)||name,null),
        preview:'/api/work/projects/'+encodeURIComponent(clean(row.project_id))+'/draws/'+encodeURIComponent(String(row.id))+'/file',
        updatedAt:Number.isFinite(when)?when:null,
        updatedLabel:Number.isFinite(when)?relativeLabel(when/1000):null,
        description:clean(row.generation_type)||'CAD drawing',
      };
    });
  } catch (err) {
    console.error('work_project_draws_unavailable',String(err));
    return [];
  }
}

/** Explicit project media registrations. Project authorization comes from the
 * same owner-scoped projects table as Work, never from a bucket key prefix. */
export function isWorkRequest(pathname) {
  return (
    pathname === '/api/work/snapshot' ||
    isWorkersAIMarkdownRequest(pathname) ||
    /^\/api\/work\/library\/artifacts\/[A-Za-z0-9_-]+(?:\/file)?$/.test(pathname) ||
    /^\/api\/work\/library\/media\/[A-Za-z0-9_-]+$/.test(pathname) ||
    isCanvasRequest(pathname) ||
    isWorkflowCanvasRequest(pathname) ||
    /^\/api\/work\/canvases\/[A-Za-z0-9_-]+\/cms\/(validate|convert)$/.test(pathname) ||
    isWorkCadRequest(pathname) ||
    isWorkCadCatalogRequest(pathname) ||
    isSamSketchSceneRequest(pathname) ||
    /^\/api\/work\/projects\/[^/]+\/insights$/.test(pathname) ||
    /^\/api\/work\/projects\/[^/]+\/timer\/(start|stop)$/.test(pathname) ||
    /^\/api\/work\/projects\/[^/]+\/draws\/\d+\/file$/.test(pathname) ||
    isProjectContextRequest(pathname) ||
    pathname === '/api/work/gmail/oauth/start' ||
    pathname === '/api/work/gmail/status' ||
    pathname === '/api/work/gmail/disconnect' ||
    isConnectorWorkRequest(pathname) ||
    isIdeSourceRequest(pathname) ||
    pathname === '/api/mail/send' ||
    isWorkDataRequest(pathname) ||
    /^\/api\/mail\/email\/[^/]+$/.test(pathname)
  );
}

export async function handleWorkRequest(request, env, actorId, context = {}) {
  if (!actorId) return json({ ok: false, error: 'unauthorized' }, 401);
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const accountScopedData = isWorkDataRequest(url.pathname) && /^\/api\/(tickets|projects)(?:\/|$)/.test(url.pathname);
  const projectRoute = /^\/api\/work\/projects\/[^/]+\/(?:insights|draws\/\d+\/file|timer\/(?:start|stop))$/.test(url.pathname);
  const projectContextRoute = isProjectContextRequest(url.pathname);
  const workSnapshotRoute = url.pathname === '/api/work/snapshot';
  const markdownRoute = isWorkersAIMarkdownRequest(url.pathname);
  const canvasCmsRoute = /^\/api\/work\/canvases\/([A-Za-z0-9_-]+)\/cms\/(validate|convert)$/.test(url.pathname);
  const canvasRoute = isCanvasRequest(url.pathname) || canvasCmsRoute;
  const cadRoute = isWorkCadRequest(url.pathname);
  const catalogRoute = isWorkCadCatalogRequest(url.pathname);
  const libraryRoute = url.pathname.startsWith('/api/work/library/');
  let workAccountId = actorId;
  let workAccountRole = '';
  if (accountScopedData || projectRoute || projectContextRoute || workSnapshotRoute || markdownRoute || canvasRoute || cadRoute || catalogRoute || libraryRoute) {
    const scope = await workflowScope(env.DB, actorId, request.headers.get(WORKFLOW_ACCOUNT_HEADER));
    if (scope.error) return json({ ok: false, error: scope.error }, scope.status || 403);
    if (!scope.account) return json({ ok: false, error: 'account_required', accounts: scope.accounts || [] }, 409);
    workAccountId = scope.account.accountId;
    workAccountRole = scope.account.role;
  }

  try {
    if (markdownRoute) return handleWorkersAIMarkdownRequest(request, env, workAccountId);
    const canvasCms = /^\/api\/work\/canvases\/([A-Za-z0-9_-]+)\/cms\/(validate|convert)$/.exec(url.pathname);
    if (canvasCms) return handleCanvasCms(request, env, actorId, workAccountId, workAccountRole, canvasCms[1], canvasCms[2]);
    if (canvasRoute) return handleCanvasRequest(request, env, actorId, { ...context, accountId: workAccountId, accountRole: workAccountRole });
    if (isWorkflowCanvasRequest(url.pathname)) return handleWorkflowCanvasRequest(request, env, actorId);
    if (cadRoute) return handleWorkCadRequest(request, env, actorId, workAccountId);
    if (catalogRoute) return handleWorkCadCatalogRequest(request, env, actorId, { accountId: workAccountId, accountRole: workAccountRole });
    if (isSamSketchSceneRequest(url.pathname)) return handleSamSketchSceneRequest(request, env, actorId);
    if (projectContextRoute) return handleProjectContextRequest(request, env, actorId, workAccountId, url);
    const privateAsset = /^\/api\/work\/library\/artifacts\/([A-Za-z0-9_-]+)\/file$/.exec(url.pathname);
    if (privateAsset && method === 'GET') return serveAccountLibraryFile(env, workAccountId, privateAsset[1], url.searchParams.get('preview') === '1', { accountId: url.searchParams.get('account') || '' });
    const originalMedia = /^\/api\/work\/library\/media\/([A-Za-z0-9_-]+)\/file$/.exec(url.pathname);
    if (originalMedia && method === 'GET') return serveAccountLibraryMediaFile(env, workAccountId, originalMedia[1]);
    const artifactPatch = /^\/api\/work\/library\/artifacts\/([A-Za-z0-9_-]+)$/.exec(url.pathname);
    if (artifactPatch && method === 'PATCH') return mutateAccountLibraryArtifact(request, env, workAccountId, artifactPatch[1]);
    const mediaPatch = /^\/api\/work\/library\/media\/([A-Za-z0-9_-]+)$/.exec(url.pathname);
    if (mediaPatch && method === 'PATCH') return mutateAccountLibraryMediaAsset(request, env, workAccountId, mediaPatch[1]);
    const dataResponse = await handleWorkData(request, env.DB, actorId, url, workAccountId);
    if (dataResponse) return dataResponse;
    const insightsRoute = /^\/api\/work\/projects\/([^/]+)\/insights$/.exec(url.pathname);
    if (insightsRoute && method === 'GET') {
      const id = decodeURIComponent(insightsRoute[1]);
      const insights = await readProjectInsights(env.DB, workAccountId, id, { actorId });
      return insights ? json({ ok: true, insights }) : json({ ok: false, error: 'project_not_found' }, 404);
    }

    const fileRoute = /^\/api\/work\/projects\/([^/]+)\/draws\/(\d+)\/file$/.exec(url.pathname);
    if(fileRoute && method==='GET'){
      return readProjectDrawingFile(env,workAccountId,decodeURIComponent(fileRoute[1]),fileRoute[2]);
    }
    const timerRoute = /^\/api\/work\/projects\/([^/]+)\/timer\/(start|stop)$/.exec(url.pathname);
    if (timerRoute && method === 'POST') {
      const id = decodeURIComponent(timerRoute[1]);
      return handleProjectTimer(request, env.DB, workAccountId, actorId, id, timerRoute[2]);
    }

    if (url.pathname === '/api/work/snapshot' && method === 'GET') {
      const surface = clean(url.searchParams.get('surface'));
      const needsTickets = !surface || ['tickets', 'projects', 'project-detail', 'artifact-tickets', 'calendar'].includes(surface);
      const needsArtifacts = !surface || ['artifacts', 'artifact-tickets', 'projects', 'project-detail'].includes(surface);
      const needsProjects = !surface || ['projects', 'project-detail', 'tickets', 'calendar', 'artifact-tickets'].includes(surface);
      const needsCalendar = !surface || ['calendar', 'project-detail'].includes(surface);
      const needsMail = surface === 'mail';

      const [tickets, registeredLibrary, projectDraws, gmailConnections, cloudflareMail] = await Promise.all([
        needsTickets ? listTickets(env.DB, workAccountId) : Promise.resolve([]),
        needsArtifacts ? listAccountLibraryResources(env.DB, workAccountId) : Promise.resolve([]),
        needsArtifacts ? loadProjectDraws(env.DB, workAccountId) : Promise.resolve([]),
        needsMail ? listGmailConnections(env, workAccountId) : Promise.resolve([]),
        needsMail ? loadCloudflareMailConnection(env, workAccountId) : Promise.resolve(null),
      ]);
      // Prefer registered project metadata without losing the existing R2 view.
      const artifacts = [...registeredLibrary, ...projectDraws];
      const mailConnections = needsMail
        ? [...gmailConnections, ...(cloudflareMail ? [cloudflareMail] : [])]
        : [];
      const requestedMailConnectionId = clean(url.searchParams.get('mail_connection'));
      const selectedGmailId = selectReadableGmailConnection(gmailConnections, requestedMailConnectionId);
      const selectedGmailAccount = gmailAccountFromConnectionId(selectedGmailId);
      const [projects, mail, calendar] = await Promise.all([
        needsProjects ? listProjects(env.DB, workAccountId, tickets) : Promise.resolve([]),
        needsMail && selectedGmailAccount
          ? loadGmailMessages(env, workAccountId, selectedGmailAccount)
          : Promise.resolve([]),
        needsCalendar
          ? listEvents(env.DB, actorId, { from: url.searchParams.get('from'), to: url.searchParams.get('to') })
          : Promise.resolve([]),
      ]);
      const snapshot = {
        fixtureName: 'live',
        nav: [...DEFAULT_NAV],
        tickets,
        artifacts,
        projects,
        mail,
        ...(needsMail ? {
          mailConnections,
          activeMailConnectionId: selectedGmailId || null,
        } : {}),
        calendar,
        source: 'hosted',
        capabilities: WORK_CAPABILITIES,
        currentProjectId: projects[0]?.id || '',
        ticketAnalytics: ticketAnalytics(tickets),
      };
      return json({ ok: true, snapshot });
    }

    if (isIdeSourceRequest(url.pathname)) return handleIdeSourceRequest(request, env, actorId);
    if (isConnectorWorkRequest(url.pathname)) return handleConnectorWorkRequest(request, env, actorId);

    if (url.pathname === '/api/work/gmail/oauth/start' && method === 'POST') {
      return beginGmailOAuth(request, env, actorId);
    }

    if (url.pathname === '/api/work/gmail/status' && method === 'GET') {
      return json({ ok: true, connections: await listGmailConnections(env, actorId) });
    }

    if (url.pathname === '/api/work/gmail/disconnect' && method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const accountIdentifier = gmailAccountFromConnectionId(body.connection_id || body.connectionId);
      return json(await disconnectGmail(env, actorId, accountIdentifier));
    }

    if (url.pathname === '/api/mail/send' && method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const accountIdentifier = gmailAccountFromConnectionId(body.connection_id || body.connectionId);
      return json(await sendGmailMessage(env, actorId, body, accountIdentifier));
    }

    const mailMatch = url.pathname.match(/^\/api\/mail\/email\/([^/]+)$/);
    if (mailMatch && method === 'PATCH') {
      const messageId = decodeURIComponent(mailMatch[1]);
      const body = await request.json().catch(() => ({}));
      const accountIdentifier = gmailAccountFromConnectionId(body.connection_id || body.connectionId);
      return json(await mutateGmailMessage(env, actorId, messageId, body, accountIdentifier));
    }

    return json({ ok: false, error: 'not_found' }, 404);
  } catch (err) {
    console.error('work_service_error', String(err));
    return json({ ok: false, error: String(err?.message || err) }, 500);
  }
}
