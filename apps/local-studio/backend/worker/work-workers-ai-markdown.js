import { recordWorkersAIUsage } from "@inneranimalmedia/agentsam-local-shared/workers-ai-accounting";

const MAX_FILES = 10;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_TOTAL_BYTES = 40 * 1024 * 1024;
const MAX_OUTPUT_CHARS = 120_000;
const ATTACHMENT_ID = /^[A-Za-z0-9_-]{1,160}$/;
const IMAGE_LANGUAGES = new Set(["en", "it", "de", "es", "fr", "pt"]);

const json = (data, status = 200) => Response.json(data, {
  status,
  headers: { "cache-control": "private, no-store", "x-content-type-options": "nosniff" },
});
const clean = (value) => value == null ? "" : String(value).trim();

export function isWorkersAIMarkdownRequest(pathname) {
  return pathname === "/api/work/markdown/supported" || pathname === "/api/work/markdown/convert";
}

function bindingFor(env) {
  const binding = env?.AGENTSAM_WAI;
  return binding && typeof binding.toMarkdown === "function" ? binding : null;
}

function safeFileName(value) {
  const name = clean(value).replace(/[\\/\0\r\n]/g, "_").replace(/[<>:"|?*]/g, "_").trim();
  return (name || "attached-file").slice(0, 180);
}

function safeMimeType(value) {
  const mime = clean(value).split(";", 1)[0].toLowerCase();
  return /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(mime) ? mime : "application/octet-stream";
}

function validatedOptions(input) {
  const source = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const options = {};
  const format = source.output?.format;
  if (format === "markdown" || format === "text") options.output = { format };
  const language = String(source.image?.descriptionLanguage || "").toLowerCase();
  if (IMAGE_LANGUAGES.has(language)) options.image = { descriptionLanguage: language };
  if (typeof source.pdf?.metadata === "boolean") options.pdf = { metadata: source.pdf.metadata };
  const html = {};
  if (typeof source.html?.hostname === "string" && source.html.hostname.length <= 2048) {
    try {
      const parsed = new URL(source.html.hostname);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") html.hostname = parsed.toString();
    } catch { /* ignore malformed optional base URL */ }
  }
  if (typeof source.html?.cssSelector === "string" && source.html.cssSelector.length <= 300) {
    html.cssSelector = source.html.cssSelector;
  }
  if (Object.keys(html).length) options.html = html;
  return options;
}

async function collectFiles(request, env, accountId) {
  const contentType = request.headers.get("content-type") || "";
  if (contentType.includes("multipart/form-data")) {
    let form;
    try { form = await request.formData(); } catch { return { error: "multipart_form_required", status: 400 }; }
    const files = form.getAll("files").filter((file) => file && typeof file.arrayBuffer === "function" && typeof file.name === "string");
    if (!files.length) return { error: "files_required", status: 400 };
    if (files.length > MAX_FILES) return { error: "markdown_file_limit_exceeded", status: 413 };
    const total = files.reduce((sum, file) => sum + Number(file.size || 0), 0);
    if (files.some((file) => !Number.isSafeInteger(Number(file.size)) || Number(file.size) <= 0 || Number(file.size) > MAX_FILE_BYTES) || total > MAX_TOTAL_BYTES) {
      return { error: "markdown_file_size_exceeded", status: 413 };
    }
    const documents = [];
    for (let index = 0; index < files.length; index += 1) {
      const file = files[index];
      documents.push({
        sourceId: `upload_${index + 1}`,
        sourceType: "upload",
        name: safeFileName(file.name),
        mimeType: safeMimeType(file.type),
        blob: new Blob([await file.arrayBuffer()], { type: safeMimeType(file.type) }),
      });
    }
    let options = {};
    try { options = validatedOptions(JSON.parse(String(form.get("options") || "{}"))); } catch { options = {}; }
    return { documents, options };
  }

  let input;
  try { input = await request.json(); } catch { return { error: "json_body_required", status: 400 }; }
  const ids = Array.isArray(input?.attachment_ids) ? [...new Set(input.attachment_ids.map(clean))] : [];
  if (!ids.length) return { error: "attachment_ids_required", status: 400 };
  if (ids.length > MAX_FILES || ids.some((id) => !ATTACHMENT_ID.test(id))) return { error: "attachment_id_invalid", status: 400 };
  if (!env?.ARTIFACTS || typeof env.ARTIFACTS.get !== "function") return { error: "project_file_storage_unavailable", status: 503 };

  const placeholders = ids.map(() => "?").join(",");
  const rows = await env.DB.prepare(
    `SELECT id, file_name, mime_type, file_size_bytes, r2_key
       FROM agentsam_attachments
      WHERE account_id = ? AND id IN (${placeholders}) AND status = 'ready'`,
  ).bind(accountId, ...ids).all();
  const byId = new Map((rows.results || []).map((row) => [clean(row.id), row]));
  const documents = [];
  let total = 0;
  for (const id of ids) {
    const row = byId.get(id);
    if (!row) {
      documents.push({ sourceId: id, sourceType: "attachment", name: id, mimeType: "application/octet-stream", error: "attachment_not_found" });
      continue;
    }
    const size = Number(row.file_size_bytes) || 0;
    if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_FILE_BYTES || total + size > MAX_TOTAL_BYTES) {
      documents.push({ sourceId: id, sourceType: "attachment", name: safeFileName(row.file_name), mimeType: safeMimeType(row.mime_type), error: "markdown_file_size_exceeded" });
      continue;
    }
    const object = await env.ARTIFACTS.get(row.r2_key);
    if (!object || typeof object.arrayBuffer !== "function") {
      documents.push({ sourceId: id, sourceType: "attachment", name: safeFileName(row.file_name), mimeType: safeMimeType(row.mime_type), error: "attachment_bytes_not_found" });
      continue;
    }
    const bytes = await object.arrayBuffer();
    if (!bytes.byteLength || bytes.byteLength > MAX_FILE_BYTES) {
      documents.push({ sourceId: id, sourceType: "attachment", name: safeFileName(row.file_name), mimeType: safeMimeType(row.mime_type), error: "attachment_size_mismatch" });
      continue;
    }
    total += bytes.byteLength;
    const mimeType = safeMimeType(row.mime_type || object.httpMetadata?.contentType);
    documents.push({
      sourceId: id,
      sourceType: "attachment",
      name: safeFileName(row.file_name),
      mimeType,
      blob: new Blob([bytes], { type: mimeType }),
    });
  }
  return { documents, options: validatedOptions(input?.options) };
}

async function supportedFormats(binding) {
  const service = await binding.toMarkdown.call(binding);
  if (!service || typeof service.supported !== "function") throw new Error("workers_ai_markdown_supported_unavailable");
  const formats = await service.supported();
  return Array.isArray(formats) ? formats : [];
}

export async function handleWorkersAIMarkdownRequest(request, env, accountId) {
  const url = new URL(request.url);
  const binding = bindingFor(env);
  if (!binding) return json({ ok: false, error: "workers_ai_markdown_binding_unavailable", binding: "AGENTSAM_WAI" }, 503);

  if (url.pathname === "/api/work/markdown/supported") {
    if (request.method !== "GET") return json({ ok: false, error: "method_not_allowed" }, 405);
    try {
      return json({ ok: true, binding: "AGENTSAM_WAI", formats: await supportedFormats(binding) });
    } catch (error) {
      console.warn("workers_ai_markdown_supported_failed", String(error?.message || error).slice(0, 160));
      return json({ ok: false, error: "workers_ai_markdown_supported_failed" }, 502);
    }
  }

  if (request.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);
  const collected = await collectFiles(request, env, accountId);
  if (collected.error) return json({ ok: false, error: collected.error }, collected.status || 400);
  const documents = collected.documents || [];
  const candidates = documents.filter((document) => document.blob instanceof Blob);
  if (!candidates.length) {
    return json({
      ok: true,
      binding: "AGENTSAM_WAI",
      results: documents.map((document) => ({ id: document.sourceId, source_id: document.sourceId, source_type: document.sourceType, name: document.name, format: "error", mimetype: document.mimeType, error: document.error || "attachment_unavailable" })),
    });
  }

  let formats;
  try { formats = await supportedFormats(binding); } catch (error) {
    console.warn("workers_ai_markdown_supported_failed", String(error?.message || error).slice(0, 160));
    return json({ ok: false, error: "workers_ai_markdown_supported_failed" }, 502);
  }
  const supportedExtensions = new Set(formats.map((format) => clean(format.extension).replace(/^\./, "").toLowerCase()).filter(Boolean));
  const supportedMimes = new Set(formats.map((format) => safeMimeType(format.mimeType)).filter((mime) => mime !== "application/octet-stream"));
  const convertible = [];
  const rejected = new Map();
  for (const document of candidates) {
    const extension = document.name.includes(".") ? document.name.split(".").pop().toLowerCase() : "";
    if ((extension && supportedExtensions.has(extension)) || supportedMimes.has(document.mimeType)) convertible.push(document);
    else rejected.set(document.sourceId, "unsupported_file_format");
  }

  const startedAt = Date.now();
  let converted = [];
  if (convertible.length) {
    try {
      const docs = convertible.map((document) => ({ name: document.name, blob: document.blob }));
      const result = await binding.toMarkdown.call(binding, docs, { conversionOptions: collected.options || {} });
      converted = Array.isArray(result) ? result : [result];
    } catch (error) {
      console.warn("workers_ai_markdown_conversion_failed", String(error?.message || error).slice(0, 180));
      return json({ ok: false, error: "workers_ai_markdown_conversion_failed" }, 502);
    }
  }

  const resultById = new Map();
  for (let index = 0; index < convertible.length; index += 1) {
    const document = convertible[index];
    const result = converted[index] || {};
    const format = result.format === "markdown" || result.format === "text" ? result.format : "error";
    const sourceResult = {
      id: result.id || document.sourceId,
      source_id: document.sourceId,
      source_type: document.sourceType,
      name: result.name || document.name,
      format,
      mimetype: result.mimetype || document.mimeType,
      tokens: result.tokens != null && Number.isFinite(Number(result.tokens)) ? Number(result.tokens) : null,
      data: typeof result.data === "string" ? result.data.slice(0, MAX_OUTPUT_CHARS) : undefined,
      truncated: typeof result.data === "string" && result.data.length > MAX_OUTPUT_CHARS,
      error: format === "error" ? String(result.error || "markdown_conversion_failed").slice(0, 300) : undefined,
    };
    resultById.set(document.sourceId, sourceResult);
    await recordWorkersAIUsage(env.DB, {
      accountId,
      modelId: "@cloudflare/to-markdown",
      providerRequestId: sourceResult.id || null,
      usageKind: "markdown_conversion",
      eventType: "conversion",
      sourceClient: "workers-ai-markdown",
      conversionTokens: sourceResult.tokens || 0,
      durationMs: Date.now() - startedAt,
      status: format === "error" ? "failed" : "ok",
      errorCode: format === "error" ? "markdown_conversion_failed" : null,
    });
  }

  const results = documents.map((document) => resultById.get(document.sourceId) || ({
    id: document.sourceId,
    source_id: document.sourceId,
    source_type: document.sourceType,
    name: document.name,
    format: "error",
    mimetype: document.mimeType,
    error: rejected.get(document.sourceId) || document.error || "attachment_unavailable",
  }));
  return json({ ok: true, binding: "AGENTSAM_WAI", results });
}
