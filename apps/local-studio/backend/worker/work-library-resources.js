import { renderCanvasThumbnailSvg } from './work-canvas-thumbnail.js';
import { readOauthR2Artifact } from './work-r2-read.js';

/**
 * One Library discovery adapter. Source ownership stays with existing D1
 * artifacts, CMS sites, and media records; this module owns no resources.
 */
const safe = value => String(value ?? '').trim();
const safeWebUrl = value => {
  const raw = safe(value);
  if (raw.includes('\\') || /[\u0000-\u001f\u007f]/.test(raw)) return null;
  if (raw.startsWith('/') && !raw.startsWith('//')) return raw;
  try { const parsed = new URL(raw); return parsed.protocol === 'https:' ? parsed.href : null; }
  catch { return null; }
};
const dt = value => {
  if (typeof value === 'number' && Number.isFinite(value)) return value * 1000;
  const raw = safe(value);
  if (!raw) return null;
  const date = Date.parse(raw.includes('T') ? raw : raw.replace(' ', 'T') + 'Z');
  return Number.isFinite(date) ? date : null;
};
const readableSize = value => {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1048576).toFixed(1) + ' MB';
};
function kindOf(name, mime, category) {
  const type = safe(category).toLowerCase();
  if (['theme','template','page-build','site-build','design','scene','design-canvas','samsketch-scene'].includes(type)) return 'design';
  if (['product','mockup','merchandise'].includes(type)) return 'product';
  const lower = (safe(name) + ' ' + safe(mime)).toLowerCase();
  if (/image\//.test(lower) || /\.(png|jpe?g|webp|gif|svg|avif)\b/.test(lower)) return 'image';
  if (/video\//.test(lower) || /\.(mp4|webm|mov|m4v|mkv)\b/.test(lower)) return 'video';
  if (/audio\//.test(lower) || /\.(mp3|wav|ogg|m4a)\b/.test(lower)) return 'audio';
  if (/\.(glb|gltf|obj|fbx|stl|3mf|usdz)\b/.test(lower)) return 'model';
  if (/\.(pptx|ppt)\b/.test(lower)) return 'presentation';
  if (/\.(xlsx|xls|csv)\b/.test(lower)) return 'spreadsheet';
  if (/\.(md|txt)\b/.test(lower)) return 'note';
  if (/\.(ts|tsx|js|jsx|mjs|py|rs|go|css|html|json|yaml|yml)\b/.test(lower)) return 'code';
  if (/\.(zip|tar|gz|7z|rar)\b/.test(lower)) return 'archive';
  return 'document';
}
const when = value => {
  const timestamp = dt(value);
  return { updatedAt: timestamp, updatedLabel: timestamp ? new Date(timestamp).toLocaleDateString() : null };
};
function artifactOrigin(value) {
  const origin = safe(value).toLowerCase();
  if (origin === 'canvas.editor') return { sourceKind: 'created', sourceLabel: 'Canvas' };
  if (origin === 'samsketch.editor') return { sourceKind: 'created', sourceLabel: 'SamSketch' };
  if (/(^|[._-])(upload|uploaded|import|imported|drive|dropbox|sharepoint)([._-]|$)/.test(origin))
    return { sourceKind: 'uploaded', sourceLabel: 'Uploaded' };
  if (origin === 'cad.artifact.delivery' || origin === 'sam.evidence'
    || /(^|[._-])(agent|generation|generate|generated|assistant|workflow|tool)([._-]|$)/.test(origin))
    return { sourceKind: 'generated', sourceLabel: 'Generated' };
  return { sourceKind: null, sourceLabel: null };
}

/** No cross-account queries, key guessing, or provider-auth assumptions. */
export async function listAccountLibraryResources(db, owner) {
  if (!owner || !db?.prepare) return [];
  // Files lists saved resources and provider-owned media. The reusable template catalog
  // (studio_templates) is intentionally separate and is not surfaced as user files.
  const reads = [
    db.prepare(`SELECT id,name,description,source,project_key,r2_bucket,r2_key,artifact_type,mime_type,file_size_bytes,updated_at,
        thumbnail_r2_key,preview_r2_key,public_url,thumbnail_url,preview_url,is_public,archived_at,metadata_json
      FROM agentsam_artifacts WHERE user_id=? ORDER BY updated_at DESC LIMIT 400`).bind(owner).all(),
    db.prepare(`SELECT a.id,a.filename,a.label,a.mime_type,a.category,a.size,a.thumbnail_url,a.public_url,
        a.updated_at,s.name AS site_name
      FROM cms_assets a JOIN cms_sites s ON s.id=a.site_id
      WHERE s.account_id=? ORDER BY a.updated_at DESC LIMIT 250`).bind(owner).all(),
    db.prepare(`SELECT m.id,m.filename,m.media_kind,m.content_type,m.size_bytes,m.provider,m.provider_account_id,
        m.provider_resource_id,m.bucket_id,m.object_key,m.source_uri,m.metadata_json,m.updated_at,m.status,m.duration_ms,
        b.bucket_name
      FROM media_assets m LEFT JOIN r2_buckets b ON b.id=m.bucket_id
      WHERE m.created_by_user_id=? ORDER BY m.updated_at DESC LIMIT 250`).bind(owner).all(),
    db.prepare(`SELECT id,artifact_key,artifact_type,content_mode,created_at,version,status,
        metadata_json FROM cms_artifacts WHERE account_id=? ORDER BY created_at DESC LIMIT 100`).bind(owner).all(),
  ];
  const results = await Promise.all(reads.map(async task => {
    try { return (await task)?.results ?? []; }
    catch (e) { console.warn('work_library_source_failed',String(e?.name || 'database_error')); return []; }
  }));
  const [artifacts,cmsAssets,media,cmsArtifacts] = results;

  const stored = artifacts.map(row => {
    const name = safe(row.name) || 'Untitled artifact';
    const kind = kindOf(name,row.mime_type,row.artifact_type);
    const base = '/api/work/library/artifacts/'+encodeURIComponent(row.id)+'/file';
    const richPreview = safeWebUrl(row.thumbnail_url) || safeWebUrl(row.preview_url);
    const staticPublic = row.is_public ? safeWebUrl(row.public_url) : null;
    let attributes = {};
    try { attributes = JSON.parse(row.metadata_json || '{}') || {}; } catch { /* Leave invalid legacy metadata untouched. */ }
    // A known OAuth account belongs with the artifact link, never an env
    // fallback. If unknown and multiple accounts exist, the API fails closed.
    const recordedCfAccount = safe(attributes.cloudflare_account_id || attributes.cloudflareAccountId);
    const cfAccountQuery = /^[a-f0-9]{32}$/i.test(recordedCfAccount)
      ? 'account='+encodeURIComponent(recordedCfAccount) : '';
    const privateLink = base + (cfAccountQuery ? '?'+cfAccountQuery : '');
    const privatePreview = base + '?preview=1' + (cfAccountQuery ? '&'+cfAccountQuery : '');
    const creativeType = safe(attributes.creativeType);
    const hasLegacyCanvasPreview = row.artifact_type === 'design-canvas' && (
      Number(attributes.artboardCount) > 0
      || ['page','document','spreadsheet','slides','system','whiteboard','code'].includes(creativeType)
    );
    const { sourceKind, sourceLabel } = artifactOrigin(row.source);
    const bucketName = safe(row.r2_bucket) || 'artifacts';
    return {
      starred: attributes.library?.starred === true,
      id:'artifact:'+row.id,name,kind,source:'artifacts',sourceKind,sourceLabel,provider:bucketName === 'artifacts' ? 'agentsam' : 'cloudflare-r2',
      bucketName,projectKey:safe(row.project_key)||null,description:safe(row.description)||null,creativeType,
      mime:safe(row.mime_type)||null,sizeBytes:Number(row.file_size_bytes)||0,
      original:row.r2_key ? privateLink : null,providerId:row.id,artifactType:safe(row.artifact_type)||null,sizeLabel:readableSize(row.file_size_bytes),
      ...when(row.updated_at),
      deleted: Boolean(row.archived_at),
      // Render previews by verified stored thumbnail availability, not by the
      // original artifact kind. A design or website document can have a
      // generated preview while its source file remains JSON/HTML.
      preview: richPreview || (row.thumbnail_r2_key || row.preview_r2_key || hasLegacyCanvasPreview
        ? privatePreview : (kind==='image'?privateLink:null)),
      open:row.artifact_type === 'design-canvas'
        ? '/admin/canvas?canvas='+encodeURIComponent(row.id)
        : staticPublic || privateLink,
      resourceType:'artifact',
    };
  });
  const cms = cmsAssets.map(row => {
    const name = safe(row.label || row.filename) || 'CMS asset';
    const kind = kindOf(name,row.mime_type,row.category);
    const url = safeWebUrl(row.public_url);
    const image = kind === 'image' ? safeWebUrl(row.thumbnail_url) || url : null;
    return {
      id:'cms:'+row.id,name,kind,source:'artifacts',provider:'cms',sourceKind:null,
      mime:safe(row.mime_type)||null,providerId:row.id,artifactType:safe(row.category)||null,
      sizeBytes:Number(row.size)||0,sizeLabel:readableSize(row.size),
      ...when(row.updated_at),preview:image,open:url,resourceType:'cms',
      sourceLabel:row.site_name ? 'CMS · '+row.site_name : 'CMS',
    };
  });
  const registered = media.map(row => {
    const name = safe(row.filename) || 'Media asset';
    const kind = kindOf(name,row.content_type,row.media_kind);
    let mediaMeta = {};
    try { mediaMeta = JSON.parse(row.metadata_json || '{}') || {}; } catch { /* Keep malformed legacy metadata opaque. */ }
    // Prefer the provider URI, then an explicitly registered public URL. Never
    // infer a public URL from a bucket name, object key, or provider identifier.
    const url = safeWebUrl(row.source_uri)
      || safeWebUrl(mediaMeta.public_url || mediaMeta.publicUrl || mediaMeta.url);
    const imagePreview = safeWebUrl(mediaMeta.thumbnail_url || mediaMeta.thumbnailUrl) || url;
    const source = row.provider === 'cloudflare_stream' ? 'stream'
      : row.provider === 'cloudflare_images' ? 'cf_images'
      : row.provider === 'google_drive' ? 'google-drive'
      : row.provider === 'r2' ? 'r2' : row.provider === 'local' ? 'local' : 'artifacts';
    const rawOrigin = safe(mediaMeta.sourceKind || mediaMeta.source_kind || mediaMeta.origin || mediaMeta.source).toLowerCase();
    const role = safe(mediaMeta.role).toLowerCase();
    const setKey = safe(mediaMeta.set_key || mediaMeta.setKey).toLowerCase();
    const sourceKind = ['uploaded','generated','created'].includes(rawOrigin) ? rawOrigin
      : ['agent_sam','agentsam'].includes(rawOrigin) ? 'generated' : null;
    const sourceLabel = role === 'workflow-preview' && setKey === 'responsive-interface-qa-suite'
      ? 'PrimeTech preview'
      : sourceKind === 'uploaded' ? 'Uploaded'
        : sourceKind === 'generated' ? 'Generated'
          : sourceKind === 'created' ? 'Created' : null;
    const provider = row.provider === 'cloudflare_stream' ? 'cloudflare-stream'
      : row.provider === 'cloudflare_images' ? 'cloudflare-images'
      : row.provider === 'google_drive' ? 'google-drive'
      : row.provider === 'r2' ? 'cloudflare-r2' : row.provider === 'local' ? 'local' : 'other';
    return {
      id:'media:'+row.id,name,kind,source,sourceKind,sourceLabel,provider,bucketName:safe(row.bucket_name)||null,
      providerAccountId:safe(row.provider_account_id)||null,providerResourceId:safe(row.provider_resource_id)||null,
      projectKey:safe(mediaMeta.projectKey || mediaMeta.project_key)||null,
      mime:safe(row.content_type)||null,sizeBytes:Number(row.size_bytes)||0,
      providerId:row.provider_resource_id||row.id,artifactType:safe(row.media_kind)||null,sizeLabel:readableSize(row.size_bytes),
      ...when(row.updated_at),
      preview:kind==='image'?imagePreview:null,
      original:row.provider === 'r2' && row.object_key && row.bucket_name
        ? '/api/work/library/media/'+encodeURIComponent(row.id)+'/file' : null,
      open:url,resourceType:'media',durationMs:Number(row.duration_ms)||null,
    };
  });
  const cmsArtifactItems = cmsArtifacts.map(row => {
    const name = safe(row.artifact_key).replace(/[-_]+/g,' ') || 'CMS design';
    return {
      id:'cms-artifact:'+row.id,name,kind:kindOf(name,null,row.artifact_type),
      source:'artifacts',provider:'cms',sourceKind:null,providerId:row.id,artifactType:safe(row.artifact_type)||null,
      sizeBytes:0,...when(row.created_at),preview:null,open:null,resourceType:'cms-artifact',
      sourceLabel:'CMS · '+row.artifact_type,
    };
  });
  return [...stored,...cms,...registered,...cmsArtifactItems];
}

/** Verify the artifact's owner in D1, then read the original storage authority. */
export async function serveAccountLibraryFile(env,owner,id,preview=false,options={}) {
  if (!owner || !env.DB?.prepare || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
    return Response.json({error:'not_found'},{status:404});
  }
  const row = await env.DB.prepare(
    `SELECT r2_bucket,r2_key,preview_r2_key,thumbnail_r2_key,mime_type,name,metadata_json,artifact_type,content_hash
     FROM agentsam_artifacts WHERE id=? AND user_id=? LIMIT 1`
  ).bind(id,owner).first();
  if (!row) return Response.json({error:'not_found'},{status:404});
  const bucketName = safe(row.r2_bucket || 'artifacts');
  // Only AgentSam's own artifact store is a platform Worker binding. Every
  // other bucket, including legacy InnerAnimalMedia-named buckets, is read
  // through the current user's explicit Cloudflare OAuth connection.
  const bucket = bucketName === 'artifacts' ? env.ARTIFACTS : null;
  const key = preview ? safe(row.thumbnail_r2_key || row.preview_r2_key || row.r2_key) : safe(row.r2_key);
  if (!key) return Response.json({error:'file_unavailable'},{status:404});
  // For older owned Design Canvases missing a stored thumbnail, render an inert
  // preview on demand from the verified original. This is READ ONLY: never
  // update content_hash, revision, or thumbnail key in an HTTP GET.
  const legacyCanvas = preview && !row.thumbnail_r2_key && !row.preview_r2_key
    && row.artifact_type === 'design-canvas' && row.mime_type === 'application/json'
    && bucketName === 'artifacts' && bucket?.get;
  let legacyPreview = false;
  let object;
  if (legacyCanvas) {
    const source = await bucket.get(key);
    const bytes = source && await source.arrayBuffer();
    if (bytes && bytes.byteLength <= 2_000_000 && /^[a-f0-9]{64}$/i.test(safe(row.content_hash))) {
      const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))]
        .map(value=>value.toString(16).padStart(2,'0')).join('');
      if (hash === row.content_hash) {
        try {
          const svg=renderCanvasThumbnailSvg(JSON.parse(new TextDecoder().decode(bytes)));
          if (svg) {
            object={body:new Blob([svg],{type:'image/svg+xml'}).stream(),httpMetadata:{contentType:'image/svg+xml'}};
            legacyPreview=true;
          }
        } catch { /* Corrupt or unsupported legacy document: show gallery fallback. */ }
      }
    }
    if (!legacyPreview) return Response.json({error:'preview_unavailable'},{status:404});
  } else {
    object = bucket?.get
      ? await bucket.get(key)
      : await readOauthR2Artifact(env, owner, row, key, options.accountId || '', options);
  }
  if (object instanceof Response) return object;
  if (!object) return Response.json({error:'file_unavailable'},{status:404});
  const mime = safe(object.httpMetadata?.contentType || (preview ? '' : row.mime_type)).toLowerCase();
  // Only our bounded, server-generated Canvas thumbnail may be served as inline
  // SVG. Arbitrary uploaded SVG remains a download, never executable markup.
  const trustedCanvasPreview = preview && mime === 'image/svg+xml'
    && safe(row.mime_type) === 'application/json'
    && safe(row.thumbnail_r2_key) === key
    && key.startsWith('canvas/'+encodeURIComponent(owner)+'/'+id+'/thumb-rev-');
  const inline = /^(image\/(png|jpeg|webp|gif|avif)|application\/pdf|video\/(mp4|webm)|audio\/(mpeg|wav|ogg))$/.test(mime) || trustedCanvasPreview || legacyPreview;
  const downloadName = safe(row.name || id).replace(/[\r\n"\\]/g,'_').slice(0,100);
  const headers = {
    'content-type':inline?mime:'application/octet-stream',
    'content-disposition':(inline?'inline':'attachment')+'; filename="'+downloadName+'"',
    'cache-control':'private, no-store',
    'x-content-type-options':'nosniff',
    'content-security-policy':"default-src 'none'; frame-ancestors 'self'",
    'cross-origin-resource-policy':'same-origin',
  };
  return new Response(object.body,{status:200,headers});
}

/** Resolve registered R2 media using its owner-scoped identity, never its thumbnail or public delivery URL. */
export async function serveAccountLibraryMediaFile(env, owner, id, options={}) {
  if (!owner || !env.DB?.prepare || !/^[A-Za-z0-9_-]{1,128}$/.test(id))
    return Response.json({error:'not_found'},{status:404});
  const row = await env.DB.prepare(
    `SELECT m.filename,m.content_type,m.object_key,m.provider_account_id,b.bucket_name
      FROM media_assets m JOIN r2_buckets b ON b.id=m.bucket_id
      WHERE m.id=? AND m.created_by_user_id=? AND m.provider='r2' LIMIT 1`
  ).bind(id,owner).first();
  if (!row?.object_key || !row?.bucket_name) return Response.json({error:'original_unavailable'},{status:404});
  const object = await readOauthR2Artifact(env, owner, {
    r2_bucket:row.bucket_name,
    metadata_json:JSON.stringify({cloudflare_account_id:row.provider_account_id}),
  }, row.object_key, '', options);
  if (object instanceof Response) return object;
  if (!object?.body) return Response.json({error:'original_unavailable'},{status:404});
  const name = safe(row.filename || id).replace(/[\r\n"\\]/g,'_').slice(0,100);
  return new Response(object.body,{headers:{
    'content-type':'application/octet-stream',
    'content-disposition':'attachment; filename="'+name+'"',
    'cache-control':'private, no-store',
    'x-content-type-options':'nosniff',
    'content-security-policy':"default-src 'none'",
    'cross-origin-resource-policy':'same-origin',
  }});
}

/** Rename, favorite, and archive the original artifact row. No new registry. */
export async function mutateAccountLibraryArtifact(request, env, owner, id) {
  if (!owner || !env.DB?.prepare || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
    return Response.json({error:'not_found'}, {status:404});
  }
  const existing = await env.DB.prepare('SELECT id FROM agentsam_artifacts WHERE id=? AND user_id=? LIMIT 1')
    .bind(id,owner).first();
  if (!existing) return Response.json({error:'not_found'}, {status:404});
  let body;
  try { body = await request.json(); }
  catch { return Response.json({error:'invalid_request'}, {status:400}); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return Response.json({error:'invalid_request'}, {status:400});
  const allowed = ['name','starred','archived','projectId'];
  const fields = [];
  const binds = [];
  if (Object.keys(body).some(key=>!allowed.includes(key))) return Response.json({error:'invalid_fields'}, {status:400});
  if (Object.hasOwn(body,'name')) {
    const value = safe(body.name);
    if (!value || value.length > 160) return Response.json({error:'invalid_name'}, {status:400});
    fields.push('name=?'); binds.push(value);
  }
  if (Object.hasOwn(body,'starred')) {
    if (typeof body.starred !== 'boolean') return Response.json({error:'invalid_favorite'}, {status:400});
    fields.push("metadata_json=json_set(CASE WHEN json_valid(metadata_json) THEN metadata_json ELSE '{}' END,'$.library.starred',json(?))");
    binds.push(body.starred ? 'true' : 'false');
  }
  if (Object.hasOwn(body,'archived')) {
    if (typeof body.archived !== 'boolean') return Response.json({error:'invalid_archive'}, {status:400});
    fields.push(body.archived ? 'archived_at=unixepoch()' : 'archived_at=NULL');
  }
  if (Object.hasOwn(body,'projectId')) {
    const projectId = safe(body.projectId);
    if (!projectId) {
      fields.push('project_key=NULL');
    } else {
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(projectId)) return Response.json({error:'invalid_project'}, {status:400});
      const project = await env.DB.prepare('SELECT id FROM projects WHERE id=? AND account_id=? LIMIT 1')
        .bind(projectId,owner).first();
      if (!project) return Response.json({error:'project_not_found'}, {status:404});
      fields.push('project_key=?'); binds.push(project.id);
    }
  }
  if (!fields.length) return Response.json({error:'no_changes'}, {status:400});
  await env.DB.prepare('UPDATE agentsam_artifacts SET '+fields.join(', ')+',updated_at=unixepoch() WHERE id=? AND user_id=?')
    .bind(...binds,id,owner).run();
  return Response.json({ok:true}, {headers:{'cache-control':'private, no-store'}});
}


export async function mutateAccountLibraryMediaAsset(request, env, owner, id) {
  if (request.method.toUpperCase() !== 'PATCH') return Response.json({error:'method_not_allowed'}, {status:405});
  let body;
  try { body = await request.json(); } catch { return Response.json({error:'invalid_json'}, {status:400}); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return Response.json({error:'invalid_body'}, {status:400});
  const allowed = ['name','starred','archived','projectId'];
  if (Object.keys(body).some((key) => !allowed.includes(key))) return Response.json({error:'unsupported_fields'}, {status:400});
  const row = await env.DB.prepare(`SELECT id,filename,metadata_json,status FROM media_assets
    WHERE id=? AND created_by_user_id=? LIMIT 1`).bind(id,owner).first();
  if (!row) return Response.json({error:'not_found'}, {status:404});
  let metadata = {};
  try { metadata = JSON.parse(row.metadata_json || '{}') || {}; } catch { metadata = {}; }
  metadata.library = metadata.library && typeof metadata.library === 'object' ? metadata.library : {};
  const fields = [];
  const values = [];
  if (Object.hasOwn(body,'name')) {
    const name = safe(body.name);
    if (!name || name.length > 240 || /[\/\\\u0000-\u001f]/.test(name)) return Response.json({error:'invalid_name'}, {status:400});
    fields.push('filename=?'); values.push(name);
  }
  if (Object.hasOwn(body,'starred')) {
    if (typeof body.starred !== 'boolean') return Response.json({error:'invalid_starred'}, {status:400});
    metadata.library.starred = body.starred;
  }
  if (Object.hasOwn(body,'archived')) {
    if (typeof body.archived !== 'boolean') return Response.json({error:'invalid_archive'}, {status:400});
    if (body.archived) {
      metadata.library.previousStatus = safe(row.status) || 'ready';
      fields.push("status='archived'");
    } else {
      const previous = safe(metadata.library.previousStatus) || 'ready';
      fields.push('status=?'); values.push(previous);
      delete metadata.library.previousStatus;
    }
  }
  if (Object.hasOwn(body,'projectId')) {
    const projectId = safe(body.projectId);
    if (!projectId) delete metadata.library.projectKey;
    else {
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(projectId)) return Response.json({error:'invalid_project'}, {status:400});
      const project = await env.DB.prepare('SELECT id FROM projects WHERE id=? AND account_id=? LIMIT 1')
        .bind(projectId,owner).first();
      if (!project) return Response.json({error:'project_not_found'}, {status:404});
      metadata.library.projectKey = project.id;
    }
  }
  if (Object.hasOwn(body,'starred') || Object.hasOwn(body,'projectId') || Object.hasOwn(body,'archived')) {
    fields.push('metadata_json=?'); values.push(JSON.stringify(metadata));
  }
  if (!fields.length) return Response.json({error:'no_changes'}, {status:400});
  fields.push("updated_at=datetime('now')");
  const result = await env.DB.prepare(`UPDATE media_assets SET ${fields.join(', ')} WHERE id=? AND created_by_user_id=?`)
    .bind(...values,id,owner).run();
  if (result?.meta?.changes === 0) return Response.json({error:'not_found'}, {status:404});
  return Response.json({ok:true,id:'media:'+id});
}
