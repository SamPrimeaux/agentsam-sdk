/**
 * Project context files use the existing account-owned attachment registry
 * and the existing private ARTIFACTS R2 bucket. D1 owns metadata and project
 * relationships; R2 owns bytes. Browser storage is never authoritative.
 */
import { parseOriginalByteRange } from "./work-resource-range.js";

const MAX_PROJECT_CONTEXT_FILES = 20;
const MAX_PROJECT_CONTEXT_FILE_BYTES = 20 * 1024 * 1024;
const MAX_PROJECT_CONTEXT_TOTAL_BYTES = 40 * 1024 * 1024;
// One original at a time, bounded by the largest composer media limit.
const MAX_CONVERSATION_ATTACHMENT_BYTES = 50 * 1024 * 1024;

const clean = (value) => value == null ? "" : String(value).trim();

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...headers,
    },
  });
}

function safeFileName(value) {
  const name = clean(value).split(/[\\/]/).pop() || "attachment";
  return name.replace(/[\u0000-\u001f\u007f]/g, "_").slice(0, 240) || "attachment";
}

function safeMimeType(value) {
  const mime = clean(value).toLowerCase();
  return /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(mime)
    ? mime.slice(0, 160)
    : "application/octet-stream";
}

function assetKind(fileName, mimeType) {
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("video/")) return "video";
  if (mimeType.startsWith("audio/")) return "audio";
  if (/\.(woff2?|ttf|otf|eot)$/i.test(fileName)) return "font";
  if (/\.(glb|gltf|obj|fbx|stl|blend|usdz)$/i.test(fileName)) return "model";
  return "document";
}

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("");
}

function projectContextFile(row) {
  const mimeType = clean(row.mime_type) || "application/octet-stream";
  return {
    id: clean(row.id),
    accountId: clean(row.account_id),
    name: clean(row.file_name),
    mimeType,
    size: Number(row.file_size_bytes) || 0,
    kind: mimeType.startsWith("image/") ? "image" : "file",
    source: { type: "remote", attachmentId: clean(row.id) },
    lifetime: "project",
  };
}

/** Return project-owned remote attachment references in one account-scoped query. */
export async function listProjectContextFiles(db, accountId, projectIds) {
  const ids = [...new Set((projectIds || []).map(clean).filter(Boolean))];
  const grouped = new Map(ids.map((id) => [id, []]));
  if (!ids.length) return grouped;
  const placeholders = ids.map(() => "?").join(",");
  const result = await db.prepare(
    `SELECT id, account_id, project_id, file_name, mime_type, file_size_bytes
       FROM agentsam_attachments
      WHERE account_id = ? AND project_id IN (${placeholders}) AND status = 'ready'
      ORDER BY created_at_unix ASC, id ASC`,
  ).bind(accountId, ...ids).all();
  for (const row of result.results || []) {
    const projectId = clean(row.project_id);
    if (!grouped.has(projectId)) continue;
    grouped.get(projectId).push(projectContextFile(row));
  }
  return grouped;
}

export function isProjectContextRequest(pathname) {
  return pathname === "/api/work/attachments"
    || /^\/api\/work\/projects\/[^/]+\/context-files(?:\/[^/]+)?$/.test(pathname)
    || /^\/api\/work\/attachments\/[^/]+\/file$/.test(pathname);
}

async function requireAccountProject(db, accountId, projectId) {
  return db.prepare("SELECT id FROM projects WHERE id = ? AND account_id = ?")
    .bind(projectId, accountId).first();
}

async function uploadAttachmentFiles(request, env, actorId, accountId, projectId = null) {
  const purpose = projectId ? "project_context" : "conversation_attachment";
  const maxFiles = projectId ? MAX_PROJECT_CONTEXT_FILES : 1;
  const maxBytes = projectId ? MAX_PROJECT_CONTEXT_FILE_BYTES : MAX_CONVERSATION_ATTACHMENT_BYTES;
  if (!env.ARTIFACTS || typeof env.ARTIFACTS.put !== "function") {
    return json({ ok: false, error: "project_file_storage_unavailable" }, 503);
  }
  const requestBytes = Number(request.headers.get("content-length") || 0);
  if (requestBytes > (projectId ? MAX_PROJECT_CONTEXT_TOTAL_BYTES : maxBytes) + 1024 * 1024) {
    return json({ ok: false, error: "attachment_request_too_large" }, 413);
  }
  let form;
  try {
    form = await request.formData();
  } catch {
    return json({ ok: false, error: "multipart_form_required" }, 400);
  }
  const files = form.getAll("files").filter((file) => file && typeof file.arrayBuffer === "function" && typeof file.name === "string");
  if (!files.length) return json({ ok: false, error: "files_required" }, 400);
  if (files.length > maxFiles) {
    return json({ ok: false, error: projectId ? "project_context_file_limit_exceeded" : "attachment_file_limit_exceeded", limit: maxFiles }, 413);
  }
  if (projectId) {
    const existing = await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM agentsam_attachments WHERE account_id = ? AND project_id = ? AND status = 'ready'",
    ).bind(accountId, projectId).first();
    if (Number(existing?.count || 0) + files.length > MAX_PROJECT_CONTEXT_FILES) {
      return json({ ok: false, error: "project_context_file_limit_exceeded", limit: MAX_PROJECT_CONTEXT_FILES }, 409);
    }
  }

  const totalBytes = files.reduce((sum, file) => sum + Number(file.size || 0), 0);
  if (files.some((file) => !Number.isSafeInteger(Number(file.size)) || Number(file.size) <= 0 || Number(file.size) > maxBytes)) {
    return json({ ok: false, error: projectId ? "project_context_file_size_exceeded" : "attachment_file_size_exceeded", maxBytes }, 413);
  }
  if (totalBytes > (projectId ? MAX_PROJECT_CONTEXT_TOTAL_BYTES : maxBytes)) {
    return json({ ok: false, error: "project_context_total_size_exceeded", maxBytes: MAX_PROJECT_CONTEXT_TOTAL_BYTES }, 413);
  }

  const uploaded = [];
  const attemptedKeys = [];
  try {
    for (const file of files) {
      const fileName = safeFileName(file.name);
      const mimeType = safeMimeType(file.type);
      const bytes = new Uint8Array(await file.arrayBuffer());
      const id = "ast_" + crypto.randomUUID().replace(/-/g, "");
      const key = projectId
        ? `accounts/${accountId}/projects/${projectId}/context/${id}`
        : `accounts/${accountId}/attachments/${id}`;
      attemptedKeys.push(key);
      const now = new Date().toISOString();
      const sha256 = await sha256Hex(bytes);
      const result = await env.ARTIFACTS.put(key, bytes, {
        httpMetadata: {
          contentType: mimeType,
          cacheControl: "private, no-store",
        },
        customMetadata: {
          asset_id: id,
          account_id: accountId,
          ...(projectId ? { project_id: projectId } : {}),
          uploaded_by: actorId,
          sha256,
        },
      });
      const assetRecord = {
        id,
        accountId,
        kind: assetKind(fileName, mimeType),
        originalName: fileName,
        mime: mimeType,
        bytes: bytes.byteLength,
        hashes: { sha256 },
        machineFacts: { hash: sha256, mimeSniffed: mimeType, bytes: bytes.byteLength, computedAt: now },
        representations: [{
          provider: "r2",
          ref: key,
          role: "original",
          scope: "private",
          bytes: bytes.byteLength,
          mime: mimeType,
          verified: true,
          receipt: result?.etag ? { etag: result.etag } : {},
        }],
        provenance: {
          history: [{ at: now, action: "uploaded", actorRef: actorId, detail: { ...(projectId ? { projectId } : {}), purpose } }],
        },
        createdAt: now,
        updatedAt: now,
      };
      uploaded.push({
        id,
        key,
        fileName,
        mimeType,
        bytes: bytes.byteLength,
        sha256,
        metadataJson: JSON.stringify({ source: purpose, asset: assetRecord }),
      });
    }

    const statements = uploaded.map((file) => env.DB.prepare(
      `INSERT INTO agentsam_attachments
        (id, account_id, conversation_id, message_id, uploaded_by, project_id,
         file_name, mime_type, file_size_bytes, r2_key, status, metadata_json)
       VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, 'ready', ?)`,
    ).bind(
      file.id, accountId, actorId, projectId, file.fileName, file.mimeType,
      file.bytes, file.key, file.metadataJson,
    ));
    await env.DB.batch(statements);

    return json({
      ok: true,
      files: uploaded.map((file) => ({ ...projectContextFile({
        id: file.id,
        account_id: accountId,
        file_name: file.fileName,
        mime_type: file.mimeType,
        file_size_bytes: file.bytes,
      }), ...(!projectId ? { lifetime: "conversation", sha256: file.sha256 } : {}) })),
    }, 201);
  } catch (error) {
    await Promise.allSettled(attemptedKeys.map((key) => env.ARTIFACTS.delete(key)));
    console.error("project_context_upload_failed", String(error));
    return json({ ok: false, error: projectId ? "project_context_upload_failed" : "attachment_upload_failed" }, 500);
  }
}

async function detachProjectContextFile(env, accountId, projectId, attachmentId) {
  const result = await env.DB.prepare(
    `UPDATE agentsam_attachments
        SET project_id = NULL,
            metadata_json = json_set(metadata_json, '$.projectDetachedAt', ?)
      WHERE id = ? AND account_id = ? AND project_id = ? AND status = 'ready'`,
  ).bind(new Date().toISOString(), attachmentId, accountId, projectId).run();
  if (!Number(result?.meta?.changes || 0)) return json({ ok: false, error: "project_context_file_not_found" }, 404);
  // Keep R2 bytes and the attachment record: prior conversations may still reference it.
  return json({ ok: true, detached: true });
}

export async function serveProjectAttachment(env, accountId, attachmentId, request = null) {
  if (!accountId) return json({ ok: false, error: "authenticated_account_required" }, 401);
  if (!env.ARTIFACTS || typeof env.ARTIFACTS.get !== "function") {
    return json({ ok: false, error: "project_file_storage_unavailable" }, 503);
  }
  const row = await env.DB.prepare(
    "SELECT file_name, mime_type, file_size_bytes, r2_key, metadata_json FROM agentsam_attachments WHERE id = ? AND account_id = ? AND status = 'ready'",
  ).bind(attachmentId, accountId).first();
  if (!row) return json({ ok: false, error: "attachment_not_found" }, 404);
  const bucket = env.ARTIFACTS;
  const headOnly = request?.method === "HEAD";
  const rangeHeader = !headOnly && request?.headers.get("range");
  const inspectOnly = headOnly || Boolean(rangeHeader);
  if (inspectOnly && typeof bucket.head !== "function") {
    return json({ ok: false, error: "attachment_range_unavailable" }, 503);
  }
  // Resolve metadata before reading a range; never load a whole object to
  // discover its length. All storage access follows the account-owned lookup.
  const object = inspectOnly ? await bucket.head(row.r2_key) : await bucket.get(row.r2_key);
  if (!object || (!inspectOnly && !object.body)) return json({ ok: false, error: "attachment_bytes_not_found" }, 404);
  const size = Number(row.file_size_bytes);
  if (!Number.isSafeInteger(size) || size < 0 || object.size !== size) {
    await object.body?.cancel().catch(() => {});
    return json({ ok: false, error: "attachment_size_mismatch" }, 409);
  }
  let sha256;
  try { sha256 = JSON.parse(row.metadata_json || "{}").asset?.hashes?.sha256; } catch { /* historical record */ }
  const fileName = safeFileName(row.file_name);
  const asciiName = fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const mimeType = safeMimeType(row.mime_type || object.httpMetadata?.contentType);
  const headers = new Headers({
    "content-type": mimeType,
    "content-length": String(size),
    "content-disposition": `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
    "accept-ranges": "bytes",
    ...(/^[a-f0-9]{64}$/.test(sha256 || "") ? { "x-agentsam-attachment-sha256": sha256 } : {}),
    ...(object.httpEtag ? { etag: object.httpEtag } : {}),
  });
  if (headOnly) return new Response(null, { headers });
  if (!rangeHeader) return new Response(object.body, { headers });

  // A resume must not stitch together bytes from different object versions.
  // Unsupported/date/weak If-Range validators fall back to the complete body.
  const validator = request.headers.get("if-range");
  const range = !validator || (object.httpEtag && validator === object.httpEtag)
    ? parseOriginalByteRange(rangeHeader, size) : null;
  if (range === false) return json({ ok: false, error: "attachment_range_unsatisfiable" }, 416, {
    "content-range": `bytes */${size}`, "accept-ranges": "bytes",
  });
  if (!object.etag) return json({ ok: false, error: "attachment_version_unavailable" }, 409);
  const selected = await bucket.get(row.r2_key, {
    onlyIf: { etagMatches: object.etag },
    ...(range ? { range } : {}),
  });
  if (!selected?.body || selected.etag !== object.etag || selected.size !== size ||
      (range && (selected.range?.offset !== range.offset || selected.range?.length !== range.length))) {
    await selected?.body?.cancel().catch(() => {});
    return json({ ok: false, error: "attachment_version_or_range_changed" }, 409);
  }
  if (!range) return new Response(selected.body, { headers });
  headers.set("content-length", String(range.length));
  headers.set("content-range", `bytes ${range.offset}-${range.offset + range.length - 1}/${size}`);
  return new Response(selected.body, { status: 206, headers });
}

export async function handleProjectContextRequest(request, env, actorId, accountId, url = new URL(request.url)) {
  if (url.pathname === "/api/work/attachments") {
    return request.method === "POST"
      ? uploadAttachmentFiles(request, env, actorId, accountId)
      : json({ ok: false, error: "method_not_allowed" }, 405, { allow: "POST" });
  }
  const attachmentMatch = url.pathname.match(/^\/api\/work\/attachments\/([^/]+)\/file$/);
  if (attachmentMatch) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return json({ ok: false, error: "method_not_allowed" }, 405, { allow: "GET, HEAD" });
    }
    return serveProjectAttachment(env, accountId, decodeURIComponent(attachmentMatch[1]), request);
  }

  const projectMatch = url.pathname.match(/^\/api\/work\/projects\/([^/]+)\/context-files(?:\/([^/]+))?$/);
  if (!projectMatch) return null;
  const projectId = decodeURIComponent(projectMatch[1]);
  const attachmentId = projectMatch[2] ? decodeURIComponent(projectMatch[2]) : "";
  const project = await requireAccountProject(env.DB, accountId, projectId);
  if (!project) return json({ ok: false, error: "project_not_found" }, 404);

  if (request.method === "POST" && !attachmentId) {
    return uploadAttachmentFiles(request, env, actorId, accountId, projectId);
  }
  if (request.method === "DELETE" && attachmentId) {
    return detachProjectContextFile(env, accountId, projectId, attachmentId);
  }
  return json({ ok: false, error: "method_not_allowed" }, 405, { allow: "POST, DELETE" });
}
