import { connectorStatus, resolveConnectorAccess } from "./connector-oauth.js";
import { CloudflareApiClient } from "@inneranimalmedia/agentsam-connector-cloudflare/api-client";
import { resolveCloudflareCredential } from "@inneranimalmedia/agentsam-connector-cloudflare/credential";
import {
  deleteCloudflareR2Object,
  listCloudflareR2Buckets,
  listCloudflareR2Objects,
  uploadCloudflareR2Object,
} from "@inneranimalmedia/agentsam-connector-cloudflare/families/media";
import { parseCoProProject, serializeCoProProject } from "@inneranimalmedia/copro-project";

const BASE = "/api/admin/moviemode/storage";
const DRIVE_API = "https://www.googleapis.com/drive/v3";
const DRIVE_UPLOAD_API = "https://www.googleapis.com/upload/drive/v3";
const DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive";
const R2_REQUIRED_SCOPES = [
  "workers-r2.read",
  "workers-r2-bucket-item.read",
  "workers-r2.write",
  "workers-r2-bucket-item.write",
];
const MAX_REMOTE_UPLOAD_BYTES = 90 * 1024 * 1024;
const PRIVATE_HEADERS = {
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
};

const json = (body, status = 200, headers = {}) => Response.json(body, {
  status,
  headers: { ...PRIVATE_HEADERS, ...headers },
});
const safeObject = value => value && typeof value === "object" && !Array.isArray(value);
const decode = value => {
  try { const parsed = JSON.parse(String(value || "{}")); return safeObject(parsed) ? parsed : {}; }
  catch { return {}; }
};
const clean = value => typeof value === "string" ? value.trim() : "";
const safeId = value => typeof value === "string" && value.length > 0 && value.length <= 512 &&
  !/[\u0000-\u001f\u007f]/.test(value) && !value.includes("..");
const safeName = value => {
  const name = String(value || "media.bin").replace(/[\\/\u0000-\u001f\u007f]/g, "_").trim().slice(0, 180);
  return name || "media.bin";
};
const safePrefix = value => {
  const prefix = String(value || "agentsam").trim().replace(/^\/+|\/+$/g, "");
  if (!prefix || prefix.split("/").some(part => !part || part === "." || part === "..") || /[\u0000-\u001f\u007f]/.test(prefix)) {
    throw new Error("moviemode_storage_prefix_invalid");
  }
  return prefix;
};
function encodeId(value) {
  const bytes = new TextEncoder().encode(String(value));
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function decodeId(value) {
  const normalized = String(value).replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
  const binary = atob(padded);
  return new TextDecoder().decode(Uint8Array.from(binary, character => character.charCodeAt(0)));
}
async function hashId(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(value)));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}
function originAllowed(request) {
  const origin = request.headers.get("origin");
  return Boolean(origin && origin === new URL(request.url).origin);
}
function driveQueryEscape(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}
function responseError(error, status = 503) {
  const code = String(error?.code || error?.message || "moviemode_storage_unavailable").slice(0, 120);
  return json({ ok: false, error: code }, status);
}

async function loadDefaultPreference(env, accountId) {
  try {
    const result = await env.DB.prepare(
      "SELECT provider,preferences_json,is_default FROM user_storage_provider_preferences " +
      "WHERE owner_user_id=? AND is_enabled=1 ORDER BY is_default DESC, updated_at DESC"
    ).bind(accountId).all();
    const rows = result?.results || [];
    if (!rows.length) return null;
    const preferred = rows.find(row => Number(row.is_default) === 1);
    if (preferred) return { provider: preferred.provider, config: decode(preferred.preferences_json) };
    if (rows.length === 1) return { provider: rows[0].provider, config: decode(rows[0].preferences_json) };
    return { provider: null, config: {}, needsSelection: true };
  } catch {
    return { provider: null, config: {}, preferencesUnavailable: true };
  }
}

async function resolveDriveTarget(env, accountId, config) {
  let connections = [];
  try { connections = await connectorStatus(env, accountId, "google_drive"); }
  catch {
    return {
      provider: "local", status: "fallback_local", requestedProvider: "google_drive",
      reason: "google_drive_connection_status_unavailable",
      warning: "Google Drive connection status could not be checked. MovieMode is saving locally until it is available again.",
    };
  }
  const configuredAccount = clean(config.accountIdentifier);
  const accountIdentifier = configuredAccount ||
    (connections.length === 1 ? connections[0].accountIdentifier : "");
  if (!accountIdentifier) {
    return {
      provider: "local", status: "fallback_local", requestedProvider: "google_drive",
      reason: connections.length ? "google_drive_account_selection_required" : "google_drive_not_connected",
      warning: connections.length
        ? "Google Drive has multiple connected accounts. Choose the account in Settings → Storage; MovieMode is saving locally until then."
        : "Google Drive is not connected. MovieMode is saving locally on this device.",
      connections: connections.map(item => ({ accountIdentifier: item.accountIdentifier, accountLabel: item.accountLabel })),
    };
  }
  let access;
  try {
    access = await resolveConnectorAccess(env, accountId, "google_drive", accountIdentifier, {
      requiredScopes: [],
    });
  } catch {
    return {
      provider: "local", status: "fallback_local", requestedProvider: "google_drive",
      reason: "google_drive_access_resolution_failed",
      warning: "Google Drive authorization could not be verified. MovieMode is saving locally for now.",
    };
  }
  if (!access.ok || !access.accessToken) {
    const reason = access.code || "google_drive_reconnect_required";
    return {
      provider: "local", status: "fallback_local", requestedProvider: "google_drive", reason,
      warning: "Google Drive needs reconnection. MovieMode is saving locally for now.",
    };
  }
  const grantedScopes = new Set(Array.isArray(access.grantedScopes) ? access.grantedScopes : []);
  if (!grantedScopes.has(DRIVE_FILE_SCOPE) && !grantedScopes.has(DRIVE_SCOPE)) {
    return {
      provider: "local", status: "fallback_local", requestedProvider: "google_drive",
      reason: "google_drive_file_write_scope_required",
      warning: "Google Drive is connected but needs drive.file or full Drive permission. Reconnect it in Settings → Plugins; MovieMode is saving locally for now.",
    };
  }
  return {
    provider: "google_drive",
    status: "ready",
    accountIdentifier,
    accessToken: access.accessToken,
    folderId: clean(config.folderId) || null,
    config,
  };
}

async function resolveR2Target(env, accountId, config, { verifyBucket = false } = {}) {
  let credential;
  try {
    credential = await resolveCloudflareCredential({
      env,
      ownerId: accountId,
      authMode: "oauth",
      explicitAccountId: clean(config.accountId) || undefined,
      fetchImpl: fetch,
    });
  } catch {
    credential = null;
  }
  if (credential?.status !== "ready" || !credential.bearerToken || !credential.accountId) {
    const reason = credential?.error || credential?.status || "cloudflare_reconnect_required";
    const accountChoices = Array.isArray(credential?.accounts)
      ? credential.accounts.map(item => ({ accountId: item.accountId || item.id || null, name: item.name || item.accountName || null })).filter(item => item.accountId)
      : [];
    return {
      provider: "local", status: "fallback_local", requestedProvider: "artifacts_r2", reason,
      availableAccounts: accountChoices,
      warning: reason === "cloudflare_account_selection_required"
        ? "More than one Cloudflare account is connected. Enter the intended account ID in Settings → Storage; MovieMode is saving locally until then."
        : "Cloudflare R2 is not currently authorized for this account. MovieMode is saving locally on this device.",
    };
  }
  const scopes = new Set(Array.isArray(credential.grantedScopes) ? credential.grantedScopes : []);
  const missing = R2_REQUIRED_SCOPES.filter(scope => !scopes.has(scope));
  if (missing.length) {
    return {
      provider: "local", status: "fallback_local", requestedProvider: "artifacts_r2",
      reason: "cloudflare_r2_write_scope_required",
      warning: "Cloudflare is connected but R2 object read/write permission is missing. Grant it in Settings → Storage; MovieMode is saving locally for now.",
    };
  }
  const client = new CloudflareApiClient({
    apiToken: credential.bearerToken,
    accountId: credential.accountId,
    authSource: "oauth",
    connectionId: credential.connectionId || null,
    grantedScopes: [...scopes],
    capabilityId: "cloudflare.r2",
    fetchImpl: fetch,
    env: {},
  });
  let bucket = clean(config.bucket);
  let prefix;
  try { prefix = safePrefix(config.prefix); }
  catch {
    return {
      provider: "local", status: "fallback_local", requestedProvider: "artifacts_r2",
      reason: "cloudflare_r2_prefix_invalid",
      warning: "The configured R2 storage prefix is invalid. Correct it in Settings → Storage; MovieMode is saving locally for now.",
    };
  }
  if (verifyBucket) {
    let inventory;
    try {
      inventory = await listCloudflareR2Buckets(client, {
        perPage: 1000,
        ...(bucket ? { nameContains: bucket } : {}),
      });
    } catch {
      return {
        provider: "local", status: "fallback_local", requestedProvider: "artifacts_r2",
        reason: "cloudflare_r2_bucket_list_unavailable",
        warning: "Cloudflare R2 bucket access could not be verified. MovieMode is saving locally for now.",
      };
    }
    if (!bucket) {
      if (inventory.buckets.length === 1 && !inventory.truncated) {
        bucket = inventory.buckets[0].name;
        const next = { ...config, bucket, accountId: credential.accountId, prefix };
        await env.DB.prepare(
          "UPDATE user_storage_provider_preferences SET preferences_json=?,updated_at=unixepoch() " +
          "WHERE owner_user_id=? AND provider='artifacts_r2'"
        ).bind(JSON.stringify(next), accountId).run().catch(() => {});
      } else {
        return {
          provider: "local", status: "fallback_local", requestedProvider: "artifacts_r2",
          reason: inventory.buckets.length || inventory.truncated ? "cloudflare_r2_bucket_selection_required" : "cloudflare_r2_bucket_required",
          availableBuckets: inventory.buckets.map(item => item.name),
          warning: inventory.buckets.length || inventory.truncated
            ? "More than one R2 bucket is available. Choose the MovieMode bucket in Settings → Storage; saving locally until then."
            : "No R2 bucket is available in this Cloudflare account. Create or select one in Settings → Storage; saving locally until then.",
        };
      }
    }
    if (!inventory.buckets.some(item => item.name === bucket)) {
      return {
        provider: "local", status: "fallback_local", requestedProvider: "artifacts_r2",
        reason: "cloudflare_r2_bucket_not_found",
        warning: "The selected R2 bucket was not found in this Cloudflare account. MovieMode is saving locally for now.",
      };
    }
    try {
      await listCloudflareR2Objects(client, bucket, {
        prefix: prefix + "/moviemode/", perPage: 1, delimiter: "",
      });
    } catch {
      return {
        provider: "local", status: "fallback_local", requestedProvider: "artifacts_r2",
        reason: "cloudflare_r2_bucket_or_read_permission_unavailable",
        warning: "The selected R2 bucket could not be read with this account's current permissions. MovieMode is saving locally for now.",
      };
    }
  } else if (!bucket) {
    return {
      provider: "local", status: "fallback_local", requestedProvider: "artifacts_r2",
      reason: "cloudflare_r2_bucket_required",
      warning: "Choose or auto-detect an R2 bucket in Settings → Storage. MovieMode is saving locally for now.",
    };
  }
  return {
    provider: "artifacts_r2",
    status: "ready",
    accountId: credential.accountId,
    client,
    bucket,
    prefix,
  };
}

async function resolveStorageTarget(env, accountId, { verifyProvider = false } = {}) {
  const preference = await loadDefaultPreference(env, accountId);
  if (!preference) return { provider: "local", status: "local", requestedProvider: null, warning: null };
  if (preference.preferencesUnavailable) {
    return {
      provider: "local", status: "fallback_local", requestedProvider: null,
      reason: "storage_preferences_unavailable",
      warning: "Cloud storage preferences could not be read. MovieMode is using local device storage until settings are available again.",
    };
  }
  if (preference.needsSelection) {
    return {
      provider: "local", status: "fallback_local", requestedProvider: null,
      reason: "storage_default_selection_required",
      warning: "More than one storage destination is enabled. Choose a default in Settings → Storage; MovieMode is saving locally until then.",
    };
  }
  if (preference.provider === "google_drive") return resolveDriveTarget(env, accountId, preference.config);
  if (preference.provider === "artifacts_r2") return resolveR2Target(env, accountId, preference.config, { verifyBucket: verifyProvider });
  if (preference.provider === "opfs") {
    return { provider: "local", status: "local", requestedProvider: "opfs", warning: null };
  }
  if (preference.provider === "device_fsa") {
    return {
      provider: "local", status: "fallback_local", requestedProvider: "device_fsa",
      reason: "device_folder_adapter_not_connected",
      warning: "A user-selected folder has not been connected to MovieMode yet. It is using persistent local browser storage on this device instead.",
    };
  }
  return {
    provider: "local", status: "fallback_local", requestedProvider: preference.provider,
    reason: "moviemode_storage_provider_not_supported",
    warning: "The selected storage provider is not yet supported by MovieMode. Saving locally on this device instead.",
  };
}

async function driveRequest(target, path, init = {}) {
  const url = path.startsWith("https://") ? path : DRIVE_API + path;
  const response = await fetch(url, {
    ...init,
    headers: {
      Authorization: "Bearer " + target.accessToken,
      ...(init.headers || {}),
    },
  });
  if (!response.ok) {
    const error = new Error("google_drive_http_" + response.status);
    error.status = response.status;
    error.code = response.status === 401 || response.status === 403 ? "google_drive_permission_or_reconnect_required" : "google_drive_request_failed";
    throw error;
  }
  return response;
}

async function findDriveRootFolder(target) {
  const query = "name='AgentSam CoPro' and mimeType='application/vnd.google-apps.folder' " +
    "and 'root' in parents and appProperties has { key='agentsamCoProRoot' and value='1' } and trashed=false";
  const params = new URLSearchParams({
    q: query,
    pageSize: "10",
    fields: "files(id,name,mimeType,appProperties)",
  });
  const response = await driveRequest(target, "/files?" + params);
  const data = await response.json();
  return data.files?.[0]?.id || null;
}

async function ensureDriveFolder(target, env, accountId) {
  if (target.folderId) return target.folderId;
  let folderId = await findDriveRootFolder(target);
  if (!folderId) {
    const response = await driveRequest(target, "/files?fields=id,name,mimeType", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "AgentSam CoPro",
        mimeType: "application/vnd.google-apps.folder",
        parents: ["root"],
        appProperties: { agentsamCoProRoot: "1" },
      }),
    });
    folderId = (await response.json()).id;
  }
  if (folderId && env.DB) {
    const next = { ...target.config, folderId, folderName: target.config.folderName || "AgentSam CoPro", accountIdentifier: target.accountIdentifier };
    await env.DB.prepare(
      "UPDATE user_storage_provider_preferences SET preferences_json=?,updated_at=unixepoch() " +
      "WHERE owner_user_id=? AND provider='google_drive'"
    ).bind(JSON.stringify(next), accountId).run().catch(() => {});
    target.folderId = folderId;
  }
  return folderId;
}

async function listDriveFiles(target, env, accountId, type) {
  const folderId = target.folderId || await findDriveRootFolder(target);
  if (!folderId) return [];
  const files = [];
  let pageToken = null;
  for (let page = 0; page < 20; page += 1) {
    const query = "appProperties has { key='agentsamCoProType' and value='" + driveQueryEscape(type) + "' } " +
      "and '" + driveQueryEscape(folderId) + "' in parents and trashed=false";
    const params = new URLSearchParams({
      q: query,
      pageSize: "100",
      orderBy: "modifiedTime desc",
      fields: "nextPageToken,files(id,name,mimeType,size,modifiedTime,appProperties,version)",
    });
    if (pageToken) params.set("pageToken", pageToken);
    const response = await driveRequest(target, "/files?" + params);
    const data = await response.json();
    files.push(...(Array.isArray(data.files) ? data.files : []));
    pageToken = data.nextPageToken || null;
    if (!pageToken) break;
  }
  return files;
}

async function findDriveFile(target, env, accountId, type, idHash) {
  const folderId = target.folderId || await findDriveRootFolder(target);
  if (!folderId) return null;
  const query = "appProperties has { key='agentsamCoProType' and value='" + driveQueryEscape(type) + "' } " +
    "and appProperties has { key='agentsamCoProId' and value='" + driveQueryEscape(idHash) + "' } " +
    "and '" + driveQueryEscape(folderId) + "' in parents and trashed=false";
  const params = new URLSearchParams({ q: query, pageSize: "10", orderBy: "modifiedTime desc", fields: "files(id,name,mimeType,size,modifiedTime,appProperties,version)" });
  const response = await driveRequest(target, "/files?" + params);
  const data = await response.json();
  return data.files?.[0] || null;
}

async function uploadDriveFile(target, env, accountId, existing, type, idHash, name, mimeType, body, size) {
  const folderId = await ensureDriveFolder(target, env, accountId);
  const metadata = {
    name,
    mimeType,
    appProperties: { agentsamCoProType: type, agentsamCoProId: idHash },
    ...(existing ? {} : { parents: [folderId] }),
  };
  const filePath = existing ? "/" + encodeURIComponent(existing.id) : "";
  const start = await driveRequest(target,
    DRIVE_UPLOAD_API + "/files" + filePath + "?uploadType=resumable&fields=id,name,mimeType,size,modifiedTime,appProperties,version",
    {
      method: existing ? "PATCH" : "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Upload-Content-Type": mimeType,
        "X-Upload-Content-Length": String(size),
      },
      body: JSON.stringify(metadata),
    }
  );
  const sessionUrl = start.headers.get("location");
  if (!sessionUrl) throw new Error("google_drive_resumable_session_missing");
  const uploaded = await driveRequest(target, sessionUrl, {
    method: "PUT",
    headers: {
      "Content-Type": mimeType,
      "Content-Range": "bytes 0-" + Math.max(0, size - 1) + "/" + size,
    },
    body,
  });
  return uploaded.status === 204 ? existing : uploaded.json();
}

async function downloadDriveFile(target, fileId, range = null) {
  const headers = {};
  if (range) headers.Range = range;
  return driveRequest(target, DRIVE_API + "/files/" + encodeURIComponent(fileId) + "?alt=media", { headers });
}

async function deleteDriveFile(target, fileId) {
  if (!fileId) return;
  await driveRequest(target, "/files/" + encodeURIComponent(fileId), { method: "DELETE" });
}

function r2Key(target, kind, id, extension = "") {
  const segment = encodeId(id);
  if (kind === "project") return target.prefix + "/moviemode/projects/" + segment + ".json";
  if (kind === "media") return target.prefix + "/moviemode/media/" + segment + ".bin";
  return target.prefix + "/moviemode/media-meta/" + segment + ".json";
}

async function putR2(target, key, body, contentType) {
  return uploadCloudflareR2Object(target.client, target.bucket, key, body, {
    contentType,
    size: body?.size ?? body?.byteLength ?? undefined,
    cacheControl: "private, no-store",
  });
}

async function getR2(target, key, range = null) {
  const headers = range ? { Range: range } : {};
  return target.client.request(
    "GET",
    target.client.accountPath("/r2/buckets/" + encodeURIComponent(target.bucket) + "/objects/" + key.split("/").map(encodeURIComponent).join("/")),
    {
      operation: "cloudflare.r2.objects.get",
      capabilityId: "cloudflare.r2",
      headers,
      raw: true,
      stream: true,
    }
  );
}

async function listR2Prefix(target, prefix) {
  const objects = [];
  let cursor = null;
  for (let page = 0; page < 20; page += 1) {
    const result = await listCloudflareR2Objects(target.client, target.bucket, {
      prefix, cursor, perPage: 1000, delimiter: "",
    });
    objects.push(...result.objects);
    cursor = result.cursor;
    if (!result.truncated || !cursor) break;
  }
  return objects;
}

async function readR2Json(target, key) {
  const result = await getR2(target, key);
  if (!result.body) return null;
  const value = await new Response(result.body).text();
  try { return JSON.parse(value); } catch { return null; }
}

async function listProjects(target, env, accountId) {
  if (target.provider === "google_drive") {
    const files = await listDriveFiles(target, env, accountId, "project");
    const projects = [];
    for (const file of files) {
      const response = await downloadDriveFile(target, file.id);
      const text = await response.text();
      try { projects.push(parseCoProProject(text)); } catch {}
    }
    return projects;
  }
  const prefix = target.prefix + "/moviemode/projects/";
  const objects = await listR2Prefix(target, prefix);
  const projects = [];
  for (const object of objects) {
    if (!object.key.endsWith(".json")) continue;
    const project = await readR2Json(target, object.key);
    if (project) {
      try { projects.push(parseCoProProject(project)); } catch {}
    }
  }
  return projects;
}

async function getProject(target, env, accountId, id) {
  if (target.provider === "google_drive") {
    const file = await findDriveFile(target, env, accountId, "project", await hashId(id));
    if (!file) return null;
    const response = await downloadDriveFile(target, file.id);
    return parseCoProProject(await response.text());
  }
  const value = await readR2Json(target, r2Key(target, "project", id));
  return value ? parseCoProProject(value) : null;
}

async function putProject(target, env, accountId, id, project) {
  const serialized = serializeCoProProject(project);
  const bytes = new Blob([serialized], { type: "application/json" });
  if (target.provider === "google_drive") {
    const idHash = await hashId(id);
    const existing = await findDriveFile(target, env, accountId, "project", idHash);
    await uploadDriveFile(target, env, accountId, existing, "project", idHash, "project-" + idHash.slice(0, 20) + ".json", "application/json", bytes, bytes.size);
  } else {
    await putR2(target, r2Key(target, "project", id), bytes, "application/json");
  }
  return project;
}

async function removeProject(target, env, accountId, id) {
  if (target.provider === "google_drive") {
    const existing = await findDriveFile(target, env, accountId, "project", await hashId(id));
    if (existing) await deleteDriveFile(target, existing.id);
  } else {
    await deleteCloudflareR2Object(target.client, target.bucket, r2Key(target, "project", id));
  }
}

function mediaMetadata(id, name, kind, file, metadata = {}) {
  return {
    id,
    name: safeName(name || file?.name || id),
    kind: ["video", "image", "audio", "scene"].includes(kind) ? kind : "video",
    type: file?.type || metadata.type || "application/octet-stream",
    size: Number(file?.size ?? metadata.size ?? 0),
    lastModified: Number(file?.lastModified ?? metadata.lastModified ?? Date.now()),
    durationUs: Number(metadata.durationUs) || undefined,
    waveform: Array.isArray(metadata.waveform) ? metadata.waveform.slice(0, 12000) : undefined,
    thumbnails: Array.isArray(metadata.thumbnails) ? metadata.thumbnails.slice(0, 12) : undefined,
    width: Number(metadata.width) || undefined,
    height: Number(metadata.height) || undefined,
    savedAt: metadata.savedAt || new Date().toISOString(),
  };
}

async function putMedia(target, env, accountId, item) {
  const { file, ...metadataRecord } = item;
  const idHash = await hashId(item.id);
  if (target.provider === "google_drive") {
    const existing = await findDriveFile(target, env, accountId, "media", idHash);
    await uploadDriveFile(
      target, env, accountId, existing, "media", idHash,
      "media-" + idHash.slice(0, 20) + "-" + item.name,
      item.type, file, item.size,
    );
    const existingMeta = await findDriveFile(target, env, accountId, "media-meta", idHash);
    const metadataBlob = new Blob([JSON.stringify(metadataRecord)], { type: "application/json" });
    await uploadDriveFile(
      target, env, accountId, existingMeta, "media-meta", idHash,
      "media-meta-" + idHash.slice(0, 20) + ".json",
      "application/json", metadataBlob, metadataBlob.size,
    );
  } else {
    await putR2(target, r2Key(target, "media", item.id), file, item.type);
    const metadataBlob = new Blob([JSON.stringify(metadataRecord)], { type: "application/json" });
    await putR2(target, r2Key(target, "media-meta", item.id), metadataBlob, "application/json");
  }
  return item;
}

async function listMedia(target, env, accountId) {
  if (target.provider === "google_drive") {
    const files = await listDriveFiles(target, env, accountId, "media-meta");
    const items = [];
    for (const file of files) {
      try {
        const response = await downloadDriveFile(target, file.id);
        const item = await response.json();
        if (item?.id) items.push({ ...item, previewUrl: BASE + "/media/" + encodeURIComponent(item.id) });
      } catch {}
    }
    return items;
  }
  const prefix = target.prefix + "/moviemode/media-meta/";
  const objects = await listR2Prefix(target, prefix);
  const items = [];
  for (const object of objects) {
    if (!object.key.endsWith(".json")) continue;
    const item = await readR2Json(target, object.key);
    if (item?.id) items.push({ ...item, previewUrl: BASE + "/media/" + encodeURIComponent(item.id) });
  }
  return items;
}

async function getMediaMetadata(target, env, accountId, id) {
  if (target.provider === "google_drive") {
    const file = await findDriveFile(target, env, accountId, "media-meta", await hashId(id));
    if (!file) return null;
    return downloadDriveFile(target, file.id).then(response => response.json());
  }
  return readR2Json(target, r2Key(target, "media-meta", id));
}

async function getMediaResponse(target, env, accountId, id, range = null) {
  const metadata = await getMediaMetadata(target, env, accountId, id);
  if (!metadata) return json({ ok: false, error: "moviemode_media_not_found" }, 404);
  let response;
  if (target.provider === "google_drive") {
    const file = await findDriveFile(target, env, accountId, "media", await hashId(id));
    if (!file) return json({ ok: false, error: "moviemode_media_not_found" }, 404);
    response = await downloadDriveFile(target, file.id, range);
    return new Response(response.body, {
      status: response.status,
      headers: {
        ...PRIVATE_HEADERS,
        "content-type": metadata.type || "application/octet-stream",
        "content-disposition": "inline; filename*=UTF-8''" + encodeURIComponent(metadata.name || "media.bin"),
        "accept-ranges": "bytes",
        ...(response.headers.get("content-range") ? { "content-range": response.headers.get("content-range") } : {}),
        ...(response.headers.get("content-length") ? { "content-length": response.headers.get("content-length") } : {}),
      },
    });
  }
  const result = await getR2(target, r2Key(target, "media", id), range);
  if (!result.body) return json({ ok: false, error: "moviemode_media_not_found" }, 404);
  const headers = new Headers(PRIVATE_HEADERS);
  headers.set("content-type", metadata.type || "application/octet-stream");
  headers.set("content-disposition", "inline; filename*=UTF-8''" + encodeURIComponent(metadata.name || "media.bin"));
  headers.set("accept-ranges", "bytes");
  if (result.headers?.["content-range"]) headers.set("content-range", result.headers["content-range"]);
  if (result.headers?.["content-length"]) headers.set("content-length", result.headers["content-length"]);
  return new Response(result.body, { status: result.http_status || 200, headers });
}

async function removeMedia(target, env, accountId, id) {
  if (target.provider === "google_drive") {
    const idHash = await hashId(id);
    const [media, metadata] = await Promise.all([
      findDriveFile(target, env, accountId, "media", idHash),
      findDriveFile(target, env, accountId, "media-meta", idHash),
    ]);
    await Promise.all([media?.id, metadata?.id].filter(Boolean).map(fileId => deleteDriveFile(target, fileId)));
  } else {
    await Promise.all([
      deleteCloudflareR2Object(target.client, target.bucket, r2Key(target, "media", id)),
      deleteCloudflareR2Object(target.client, target.bucket, r2Key(target, "media-meta", id)),
    ]);
  }
}

export async function handleMovieModeStorageApi(request, env, accountId) {
  if (!accountId) return json({ ok: false, error: "unauthorized" }, 401);
  if (!env?.DB?.prepare) return json({ ok: false, error: "database_unavailable" }, 503);
  const url = new URL(request.url);
  const relative = url.pathname.slice(BASE.length).replace(/^\/+/, "");
  const parts = relative.split("/").filter(Boolean);
  const method = request.method.toUpperCase();
  if (!["GET", "PUT", "POST", "DELETE"].includes(method)) return json({ ok: false, error: "method_not_allowed" }, 405, { allow: "GET, PUT, POST, DELETE" });
  if (["PUT", "POST", "DELETE"].includes(method) && !originAllowed(request)) return json({ ok: false, error: "origin_not_allowed" }, 403);

  let target;
  try { target = await resolveStorageTarget(env, accountId, { verifyProvider: parts.length === 0 && method === "GET" }); }
  catch { return json({ ok: false, error: "moviemode_storage_resolution_failed" }, 503); }

  if (parts.length === 0 && method === "GET") {
    const { accessToken, client, ...publicTarget } = target;
    return json({ ok: true, ...publicTarget, localNamespace: (await hashId(accountId)).slice(0, 24) });
  }
  if (target.status !== "ready" || !["google_drive", "artifacts_r2"].includes(target.provider)) {
    return json({ ok: false, error: "moviemode_remote_storage_not_ready", storage: {
      provider: target.provider, status: target.status, requestedProvider: target.requestedProvider || null,
      reason: target.reason || null, warning: target.warning || null,
    } }, 409);
  }

  try {
    const [collection, rawId] = parts;
    const id = rawId ? decodeURIComponent(rawId) : "";
    if (collection === "projects") {
      if (!rawId && method === "GET") {
        const projects = await listProjects(target, env, accountId);
        return json({ ok: true, projects });
      }
      if (!safeId(id)) return json({ ok: false, error: "moviemode_project_id_invalid" }, 400);
      if (method === "GET") {
        const project = await getProject(target, env, accountId, id);
        return project ? json({ ok: true, project }) : json({ ok: false, error: "moviemode_project_not_found" }, 404);
      }
      if (method === "PUT") {
        const input = await request.json().catch(() => null);
        let project;
        try { project = parseCoProProject(input); } catch { return json({ ok: false, error: "moviemode_project_invalid" }, 400); }
        if (project.id !== id) return json({ ok: false, error: "moviemode_project_id_mismatch" }, 400);
        await putProject(target, env, accountId, id, project);
        return json({ ok: true, project });
      }
      if (method === "DELETE") {
        await removeProject(target, env, accountId, id);
        return json({ ok: true, deleted: true });
      }
    }

    if (collection === "media") {
      if (!rawId && method === "GET") return json({ ok: true, items: await listMedia(target, env, accountId) });
      if (!rawId && method === "POST") {
        const form = await request.formData().catch(() => null);
        if (!form) return json({ ok: false, error: "moviemode_media_form_required" }, 400);
        const file = form.get("file");
        const idValue = clean(form.get("id"));
        if (!safeId(idValue) || !file || typeof file.size !== "number" || file.size <= 0 || typeof file.stream !== "function") {
          return json({ ok: false, error: "moviemode_media_invalid" }, 400);
        }
        if (file.size > MAX_REMOTE_UPLOAD_BYTES) {
          return json({ ok: false, error: "moviemode_remote_media_too_large", maxBytes: MAX_REMOTE_UPLOAD_BYTES }, 413);
        }
        let metadata = {};
        try { metadata = decode(form.get("metadata")); } catch {}
        const item = mediaMetadata(idValue, clean(form.get("name")) || file.name, clean(form.get("kind")), file, metadata);
        item.file = file;
        await putMedia(target, env, accountId, item);
        delete item.file;
        return json({ ok: true, item });
      }
      if (!safeId(id)) return json({ ok: false, error: "moviemode_media_id_invalid" }, 400);
      if (method === "GET" && url.searchParams.get("metadata") === "1") {
        const metadata = await getMediaMetadata(target, env, accountId, id);
        return metadata ? json({ ok: true, item: { ...metadata, previewUrl: BASE + "/media/" + encodeURIComponent(id) } }) : json({ ok: false, error: "moviemode_media_not_found" }, 404);
      }
      if (method === "GET") return getMediaResponse(target, env, accountId, id, request.headers.get("range"));
      if (method === "DELETE") {
        await removeMedia(target, env, accountId, id);
        return json({ ok: true, deleted: true });
      }
    }
    return json({ ok: false, error: "moviemode_storage_route_not_found" }, 404);
  } catch (error) {
    const status = Number(error?.status) || (error?.code === "google_drive_permission_or_reconnect_required" ? 403 : 503);
    console.warn("moviemode_storage_provider_operation_failed", String(error?.code || error?.message || error).slice(0, 120));
    return responseError(error, status);
  }
}
