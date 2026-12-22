import PostalMime from "postal-mime";
import {
  createCommunications,
  createCloudflareEmailAdapter,
  createGmailMcpEmailAdapter,
  createResendEmailAdapter,
  renderEmailTemplate,
  verifyResendWebhookPayload,
} from "../../../../packages/agentsam-communications/src/index.js";
import {
  QueueControl,
  SqliteQueueAdapter,
  buildQueueTopology,
  computeRetryDelayMs,
  resolvePhysicalQueue,
} from "../../../../packages/agentsam-queue-control/src/index.js";
import { resolveResendEmailConnection, resolveResendWebhookSecret } from "./resend-provider.js";
import { sendGmailMessage, listGmailConnections, getGmailAccessToken } from "./gmail-service.js";
import { assertMutationGuards } from "./studio-notification-settings.js";
import { handleCloudflareEmailAdminApi } from "./cloudflare-email-admin.js";
import { emitOutboundWebhookEvent, drainWebhookDeliveries } from "./webhook-operations.js";

const PREFIX = "/api/mail";
const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const clean = value => String(value ?? "").trim();
const uuid = prefix => prefix + crypto.randomUUID().replace(/-/g, "");
const reply = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
});
const parseJson = value => { try { return JSON.parse(String(value || "{}")) || {}; } catch { return {}; } };
const values = value => value == null || value === "" ? [] : (Array.isArray(value) ? value : [value]).map(clean);

function makeQueue(db, env) {
  return new QueueControl({
    adapter: new SqliteQueueAdapter({ database: db, leaseOwner: "agentsam-communications", provider: "cloudflare-d1" }),
    topology: buildQueueTopology({ namespace: "agentsam", environment: env.AGENTSAM_ENVIRONMENT || "production", mode: "compact" }),
  });
}
async function isMember(db, accountId, actorId) {
  return Boolean(await db.prepare("SELECT 1 FROM account_memberships WHERE account_id=? AND user_id=? AND status='active' LIMIT 1")
    .bind(accountId, actorId).first());
}
async function getSender(db, accountId, addressId) {
  return db.prepare(
    "SELECT a.*,p.id AS domain_provider_id,p.provider AS domain_provider,p.can_send,p.can_receive,p.verification_status,p.status AS provider_status " +
    "FROM email_addresses a LEFT JOIN email_domain_providers p ON p.id=a.email_domain_provider_id " +
    "WHERE a.id=? AND a.account_id=? LIMIT 1",
  ).bind(addressId, accountId).first();
}
function providerId(address) {
  const value = clean(address?.provider || address?.domain_provider).toLowerCase();
  if (value === "cloudflare") return "cloudflare-email";
  if (value === "resend") return "resend";
  if (["gmail", "google_gmail", "google-gmail"].includes(value)) return "gmail-mcp";
  return "";
}
function senderText(address) {
  return clean(address.display_name) ? clean(address.display_name) + " <" + clean(address.address) + ">" : clean(address.address);
}
function decodeBase64(value) {
  const binary = atob(String(value || ""));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
function encodeBase64(value) {
  const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 32768) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 32768, bytes.length)));
  }
  return btoa(binary);
}
function safeFilename(value) {
  const filename = clean(value).replace(/[\/\r\n]/g, "_").slice(0, 180);
  if (!filename || filename === "." || filename === "..") throw Object.assign(new Error("invalid_attachment_filename"), { code: "invalid_attachment_filename" });
  return filename;
}
async function recordEmailEvent(db, data) {
  await db.prepare(
    "INSERT INTO email_events (id,account_id,email_id,provider,external_event_id,event_type,recipient,occurred_at,metadata_json) " +
    "SELECT ?,?,?,?,?,?,?,?,? WHERE ? IS NULL OR NOT EXISTS (" +
    "SELECT 1 FROM email_events WHERE account_id=? AND provider=? AND external_event_id=? LIMIT 1)",
  ).bind(uuid("eev_"), data.accountId, data.emailId, data.provider, data.externalEventId || null,
    data.eventType, data.recipient || null, new Date().toISOString(), JSON.stringify(data.metadata || {}),
    data.externalEventId || null, data.accountId, data.provider, data.externalEventId || null).run();
}
async function enqueueEmail(env, accountId, emailId, actorId) {
  const queue = makeQueue(env.DB, env);
  const key = "communications.email.send:" + emailId;
  return queue.enqueue({
    kind: "communications.email.send",
    account_id: accountId,
    payload: { email_id: emailId, actor_id: actorId },
  }, {
    account_id: accountId,
    idempotency_key: key,
    retry: { max_attempts: 5, base_delay_ms: 2000, max_delay_ms: 300000 },
  });
}
async function saveAttachments(env, accountId, emailId, provider, attachments) {
  if (!attachments.length) return [];
  if (!env.COMMUNICATIONS?.put) throw Object.assign(new Error("communications_storage_unavailable"), { code: "communications_storage_unavailable" });
  if (attachments.length > 20) throw Object.assign(new Error("too_many_attachments"), { code: "too_many_attachments" });
  let total = 0;
  const saved = [];
  for (const item of attachments) {
    const filename = safeFilename(item.filename);
    const bytes = decodeBase64(item.content);
    total += bytes.byteLength;
    if (total > 20 * 1024 * 1024) throw Object.assign(new Error("email_attachments_too_large"), { code: "email_attachments_too_large" });
    const contentType = clean(item.contentType || item.type || "application/octet-stream");
    if (!/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(contentType)) throw Object.assign(new Error("invalid_attachment_content_type"), { code: "invalid_attachment_content_type" });
    const attachmentId = uuid("eatt_");
    const key = "mail/" + accountId + "/" + emailId + "/attachments/" + attachmentId + "-" + filename;
    await env.COMMUNICATIONS.put(key, bytes, { httpMetadata: { contentType } });
    await env.DB.prepare(
      "INSERT INTO email_attachments (id,account_id,email_id,provider,storage_key,filename,content_type,size,content_id,disposition,metadata_json) " +
      "VALUES (?,?,?,?,?,?,?,?,?,?,?)",
    ).bind(attachmentId, accountId, emailId, provider, key, filename, contentType, bytes.byteLength,
      item.contentId || item.cid || null, item.disposition === "inline" ? "inline" : "attachment",
      JSON.stringify({ source: "mail.compose" })).run();
    saved.push({ filename, size: bytes.byteLength });
  }
  return saved;
}
async function loadAttachments(env, accountId, emailId) {
  const rows = await env.DB.prepare(
    "SELECT storage_key,filename,content_type,content_id,disposition FROM email_attachments WHERE account_id=? AND email_id=? ORDER BY created_at",
  ).bind(accountId, emailId).all();
  const output = [];
  for (const row of rows.results || []) {
    const object = await env.COMMUNICATIONS?.get(row.storage_key);
    if (!object) throw Object.assign(new Error("email_attachment_missing"), { code: "email_attachment_missing" });
    output.push({
      filename: row.filename,
      content: encodeBase64(new Uint8Array(await object.arrayBuffer())),
      contentType: row.content_type || "application/octet-stream",
      contentId: row.content_id || undefined,
      disposition: row.disposition || "attachment",
    });
  }
  return output;
}

async function createMailMessage(request, env, accountId, actorId, ctx) {
  const blocked = assertMutationGuards(request);
  if (blocked) return blocked;
  let input;
  try { input = await request.json(); } catch { return reply({ ok: false, error: "invalid_json" }, 400); }
  const out = await composeMailMessage(env, accountId, actorId, input, ctx);
  return reply(out.body, out.status);
}
async function loadEmailTemplate(db, id) {
  return db.prepare("SELECT id,subject,html_content,text_content,variables FROM email_templates WHERE id=? AND is_active=1").bind(id).first();
}
// Shared by the HTTP route and the communications.email.template job. Returns {body,status}.
async function composeMailMessage(env, accountId, actorId, input, ctx) {
  const reply = (body, status = 200) => ({ body, status });
  input = input && typeof input === "object" ? input : {};
  const addressId = clean(input.addressId || input.emailAddressId);
  const address = addressId ? await getSender(env.DB, accountId, addressId) : null;
  if (!address || address.status !== "active") return reply({ ok: false, error: "active_email_address_required" }, 404);
  const selectedProvider = providerId(address);
  if (!selectedProvider) return reply({ ok: false, error: "email_provider_not_supported" }, 409);
  if (["cloudflare-email", "resend"].includes(selectedProvider) &&
      (Number(address.can_send) !== 1 || address.verification_status !== "verified" || address.provider_status !== "active")) {
    return reply({ ok: false, error: "verified_sender_required" }, 409);
  }
  if (selectedProvider === "cloudflare-email" && !env.EMAIL?.send) return reply({ ok: false, error: "cloudflare_email_binding_unavailable" }, 503);
  if (selectedProvider === "resend") {
    try { await resolveResendEmailConnection(env, accountId); }
    catch (error) { return reply({ ok: false, error: error?.code || "resend_not_connected" }, 409); }
  }
  if (selectedProvider === "gmail-mcp" && !address.provider_connection_ref) return reply({ ok: false, error: "gmail_connection_required" }, 409);

  let to, cc, bcc;
  try { to = values(input.to); cc = values(input.cc); bcc = values(input.bcc); }
  catch { return reply({ ok: false, error: "invalid_email_recipients" }, 400); }
  const recipients = [...to, ...cc, ...bcc];
  if (!recipients.length || recipients.length > 50 || recipients.some(value => !EMAIL.test(value)) ||
      new Set(recipients.map(value => value.toLowerCase())).size !== recipients.length) {
    return reply({ ok: false, error: "invalid_email_recipients" }, 400);
  }
  let subject = clean(input.subject);
  let html = typeof input.html === "string" ? input.html : "";
  let text = typeof input.text === "string" ? input.text : "";
  if (input.templateId) {
    const template = await loadEmailTemplate(env.DB, clean(input.templateId));
    if (!template) return reply({ ok: false, error: "email_template_not_found" }, 404);
    try { ({ subject, html, text } = renderEmailTemplate(template, input.data)); }
    catch (error) { return reply({ ok: false, error: error?.code || "email_template_invalid" }, 400); }
  }
  if (input.attachments != null && !Array.isArray(input.attachments)) return reply({ ok: false, error: "invalid_email_attachments" }, 400);
  if (!subject || (!html && !text)) return reply({ ok: false, error: "email_subject_and_body_required" }, 400);

  const threadId = clean(input.threadId) || uuid("ethr_");
  if (input.threadId && !await env.DB.prepare("SELECT id FROM email_threads WHERE id=? AND account_id=?")
    .bind(threadId, accountId).first()) return reply({ ok: false, error: "email_thread_not_found" }, 404);
  const emailId = uuid("eml_");
  const timestamp = new Date().toISOString();
  let bodyStorageKey = null;
  const bodyBytes = new TextEncoder().encode(JSON.stringify({ html, text }));
  if (bodyBytes.byteLength > 256 * 1024) {
    if (!env.COMMUNICATIONS?.put) return reply({ ok: false, error: "message_body_too_large" }, 413);
    bodyStorageKey = "mail/" + accountId + "/" + emailId + "/body.json";
    await env.COMMUNICATIONS.put(bodyStorageKey, bodyBytes, { httpMetadata: { contentType: "application/json" } });
    html = "";
    text = "";
  }
  const canonicalProvider = selectedProvider === "gmail-mcp" ? "google_gmail" : selectedProvider.replace("-email", "");
  const metadata = {
    to, cc, bcc, headers: input.headers || {}, inReplyTo: input.inReplyTo || null,
    references: input.references || null, actorId, replyTo: address.address,
  };
  const connectionId = address.domain_provider_id || address.email_domain_provider_id || null;
  if (!input.threadId) {
    await env.DB.prepare(
      "INSERT INTO email_threads (id,account_id,provider,connection_id,subject,participants_json,metadata_json,created_at,updated_at) " +
      "VALUES (?,?,?,?,?,?,?,?,?)",
    ).bind(threadId, accountId, canonicalProvider, connectionId, subject,
      JSON.stringify([address.address, ...recipients]), JSON.stringify({ source: "mail.workspace" }), timestamp, timestamp).run();
  }
  try {
    await env.DB.prepare(
      "INSERT INTO email_logs (id,to_email,from_email,subject,status,html_content,text_content,metadata,created_at,updated_at," +
      "from_address,to_address,user_id,provider,account_id,direction,connection_id,email_address_id,thread_id,body_storage_key,is_read,is_starred,is_archived,category,has_attachments) " +
      "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    ).bind(emailId, recipients.join(","), address.address, subject, "queued", html, text, JSON.stringify(metadata),
      timestamp, timestamp, address.address, recipients.join(","), actorId, canonicalProvider, accountId, "outbound",
      connectionId, addressId, threadId, bodyStorageKey, 1, 0, 0, "primary", Array.isArray(input.attachments) && input.attachments.length ? 1 : 0).run();
    const attachments = await saveAttachments(env, accountId, emailId, canonicalProvider, input.attachments || []);
    await env.DB.prepare("UPDATE email_threads SET last_message_id=?,last_message_at=?,updated_at=? WHERE id=? AND account_id=?")
      .bind(emailId, timestamp, timestamp, threadId, accountId).run();
    await recordEmailEvent(env.DB, { accountId, emailId, provider: canonicalProvider, eventType: "queued", metadata: { actorId, attachmentCount: attachments.length } });
    await enqueueEmail(env, accountId, emailId, actorId);
    if (ctx?.waitUntil) ctx.waitUntil(drainCommunicationsQueue(env));
    return reply({ ok: true, message: { id: emailId, threadId, status: "queued", provider: canonicalProvider } }, 202);
  } catch (error) {
    await env.DB.prepare("UPDATE email_logs SET status='failed',updated_at=? WHERE id=? AND account_id=?")
      .bind(timestamp, emailId, accountId).run().catch(() => {});
    return reply({ ok: false, error: error?.code || "email_queue_failed" }, 500);
  }
}

async function linkGmailMailbox(request, env, accountId, actorId) {
  const blocked = assertMutationGuards(request);
  if (blocked) return blocked;
  let input;
  try { input = await request.json(); } catch { return reply({ ok: false, error: "invalid_json" }, 400); }
  const connectionId = clean(input.connectionId);
  if (!connectionId) return reply({ ok: false, error: "gmail_connection_required" }, 400);
  const connections = await listGmailConnections(env, actorId);
  const connection = connections.find(item => item.id === connectionId && item.status === "connected" &&
    Array.isArray(item.capabilities) && item.capabilities.includes("mail.send") && item.capabilities.includes("mail.read"));
  if (!connection) return reply({ ok: false, error: "connected_gmail_send_capability_required" }, 409);
  const address = clean(connection.accountIdentifier).toLowerCase();
  if (!EMAIL.test(address)) return reply({ ok: false, error: "gmail_account_address_unavailable" }, 409);
  const existing = await env.DB.prepare("SELECT * FROM email_addresses WHERE account_id=? AND lower(address)=? LIMIT 1")
    .bind(accountId, address).first();
  if (existing) {
    if (clean(existing.provider) !== "google_gmail") return reply({ ok: false, error: "email_address_already_assigned" }, 409);
    const existingConfig = parseJson(existing.route_config_json);
    if (clean(existingConfig.oauthOwnerUserId) && clean(existingConfig.oauthOwnerUserId) !== actorId) {
      return reply({ ok: false, error: "gmail_connection_owned_by_another_member" }, 409);
    }
    const routeConfig = { ...existingConfig, provider: "google_gmail", connectionId: connection.connection_id,
      grantId: connection.grant_id, oauthOwnerUserId: actorId };
    await env.DB.prepare("UPDATE email_addresses SET provider_connection_ref=?,route_config_json=?,updated_at=unixepoch() WHERE id=? AND account_id=?")
      .bind(address, JSON.stringify(routeConfig), existing.id, accountId).run();
    await env.DB.prepare(
      "INSERT INTO agentsam_email_sync_state (id,account_id,email_address_id,provider,oauth_owner_user_id,sync_mode,next_sync_at_unix) " +
      "VALUES (?,?,?,?,?,'full',0) ON CONFLICT(account_id,email_address_id,provider) DO UPDATE SET " +
      "oauth_owner_user_id=excluded.oauth_owner_user_id,next_sync_at_unix=0,last_error_code=NULL,updated_at_unix=unixepoch()",
    ).bind(uuid("egsync_"), accountId, existing.id, "google_gmail", actorId).run();
    const linked = await env.DB.prepare("SELECT * FROM email_addresses WHERE id=? AND account_id=?").bind(existing.id, accountId).first();
    return reply({ ok: true, address: linked, alreadyLinked: true });
  }
  const conflict = await env.DB.prepare("SELECT account_id FROM email_addresses WHERE lower(address)=? LIMIT 1")
    .bind(address).first();
  if (conflict) return reply({ ok: false, error: "email_address_already_assigned" }, 409);
  const [localPart, domain] = address.split("@");
  const addressId = uuid("eaddr_");
  try {
    await env.DB.prepare(
      "INSERT INTO email_addresses (id,account_id,provider,provider_connection_ref,address,local_part,domain,display_name,address_type,route_kind,route_config_json,status,notes) " +
      "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
    ).bind(addressId, accountId, "google_gmail", address, address, localPart, domain,
      clean(connection.accountLabel) || address, "mailbox", "none",
      JSON.stringify({ provider: "google_gmail", connectionId: connection.connection_id, grantId: connection.grant_id, oauthOwnerUserId: actorId }),
      "active", "Linked from the authenticated Google Gmail connection").run();
  } catch {
    return reply({ ok: false, error: "email_address_already_assigned" }, 409);
  }
  await env.DB.prepare(
    "INSERT INTO agentsam_email_sync_state (id,account_id,email_address_id,provider,oauth_owner_user_id,sync_mode,next_sync_at_unix) " +
    "VALUES (?,?,?,?,?,'full',0) ON CONFLICT(account_id,email_address_id,provider) DO UPDATE SET " +
    "oauth_owner_user_id=excluded.oauth_owner_user_id,next_sync_at_unix=0,last_error_code=NULL,updated_at_unix=unixepoch()",
  ).bind(uuid("egsync_"), accountId, addressId, "google_gmail", actorId).run();
  const linked = await env.DB.prepare("SELECT * FROM email_addresses WHERE id=? AND account_id=?")
    .bind(addressId, accountId).first();
  return reply({ ok: true, address: linked, alreadyLinked: false }, 201);
}

async function listMailThreads(env, accountId, addressId = null, folder = null) {
  // Select the latest message belonging to the requested mailbox (and folder),
  // not the account-wide latest message of a thread shared with another
  // mailbox. Folder filtering happens before the latest-message pick so a
  // thread whose newest message is outbound still shows its newest inbound
  // message in the inbox, and vice versa for sent.
  const direction = folder === "inbox" ? "inbound" : folder === "sent" ? "outbound" : null;
  const scoped = Boolean(addressId || direction);
  const conditions = ["m.account_id=t.account_id", "m.thread_id=t.id"];
  const scopeBinds = [];
  if (addressId) { conditions.push("m.email_address_id=?"); scopeBinds.push(addressId); }
  if (direction) { conditions.push("m.direction=?"); scopeBinds.push(direction); }
  if (folder === "inbox") conditions.push("COALESCE(m.is_archived,0)=0");
  const lastMessage = scoped
    ? "(SELECT m.id FROM email_logs m WHERE " + conditions.join(" AND ") + " ORDER BY m.created_at DESC,m.id DESC LIMIT 1)"
    : "t.last_message_id";
  const lastAt = scoped ? "l.created_at" : "t.last_message_at";
  const result = await env.DB.prepare(
    "SELECT t.id AS thread_id,t.subject AS thread_subject," + lastAt + " AS last_message_at,l.id AS message_id,l.from_email,l.to_email," +
    "l.subject,l.text_content,l.html_content,l.body_storage_key,l.external_message_id,l.direction,l.status,l.is_read,l.is_starred,l.is_archived," +
    "l.provider,l.created_at,l.has_attachments " +
    "FROM email_threads t JOIN email_logs l ON l.id=" + lastMessage + " AND l.account_id=t.account_id " +
    "WHERE t.account_id=? ORDER BY COALESCE(" + lastAt + ",t.updated_at) DESC LIMIT 200",
  ).bind(...scopeBinds, accountId).all();
  const threads = [];
  for (const row of result.results || []) {
    let text = row.text_content || "";
    let html = row.html_content || "";
    if (row.body_storage_key && row.body_storage_key.endsWith("/body.json")) {
      const object = await env.COMMUNICATIONS?.get(row.body_storage_key);
      if (object) {
        const body = await object.json();
        text = typeof body.text === "string" ? body.text : text;
        html = typeof body.html === "string" ? body.html : html;
      }
    }
    const plain = text || html.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
    threads.push({
      id: row.message_id, threadId: row.thread_id, externalMessageId: row.external_message_id || undefined,
      from: row.from_email || "", to: row.to_email || "",
      subject: row.subject || row.thread_subject || "(no subject)", body: plain,
      preview: plain.replace(/\s+/g, " ").trim().slice(0, 240),
      createdAt: row.created_at || row.last_message_at || "",
      receivedLabel: row.last_message_at ? new Date(row.last_message_at).toLocaleDateString() : "",
      unread: row.direction === "inbound" && Number(row.is_read) === 0,
      starred: Number(row.is_starred) === 1, archived: Number(row.is_archived) === 1,
      direction: row.direction, provider: row.provider, hasAttachments: Number(row.has_attachments) === 1,
      status: row.status,
    });
  }
  return reply({ ok: true, threads });
}
async function getMailThread(env, accountId, threadId) {
  const thread = await env.DB.prepare("SELECT * FROM email_threads WHERE id=? AND account_id=? LIMIT 1")
    .bind(threadId, accountId).first();
  if (!thread) return reply({ ok: false, error: "email_thread_not_found" }, 404);
  const rows = await env.DB.prepare(
    "SELECT id,from_email,to_email,subject,status,html_content,text_content,metadata,created_at,direction," +
    "external_message_id,body_storage_key,is_read,is_starred,is_archived,provider,has_attachments " +
    "FROM email_logs WHERE account_id=? AND thread_id=? ORDER BY created_at ASC LIMIT 100",
  ).bind(accountId, threadId).all();
  const attachmentRows = await env.DB.prepare(
    "SELECT id,email_id,filename,content_type,size,content_id,disposition FROM email_attachments " +
    "WHERE account_id=? AND email_id IN (SELECT id FROM email_logs WHERE account_id=? AND thread_id=?) ORDER BY created_at",
  ).bind(accountId, accountId, threadId).all();
  const attachmentsByMessage = new Map();
  for (const item of attachmentRows.results || []) {
    const list = attachmentsByMessage.get(item.email_id) || [];
    list.push({ id: item.id, filename: item.filename, contentType: item.content_type, size: item.size,
      contentId: item.content_id || undefined, disposition: item.disposition || "attachment" });
    attachmentsByMessage.set(item.email_id, list);
  }
  const messages = [];
  for (const row of rows.results || []) {
    let text = row.text_content || "", html = row.html_content || "";
    if (row.body_storage_key && row.body_storage_key.endsWith("/body.json")) {
      const object = await env.COMMUNICATIONS?.get(row.body_storage_key);
      if (!object) return reply({ ok: false, error: "email_body_storage_missing" }, 503);
      const body = await object.json();
      text = typeof body.text === "string" ? body.text : text;
      html = typeof body.html === "string" ? body.html : html;
    }
    const plain = text || html.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
    messages.push({
      id: row.id, threadId, from: row.from_email || "", to: row.to_email || "", subject: row.subject || thread.subject || "(no subject)",
      body: plain, direction: row.direction, status: row.status, provider: row.provider,
      externalMessageId: row.external_message_id || undefined, createdAt: row.created_at,
      unread: row.direction === "inbound" && Number(row.is_read) === 0,
      starred: Number(row.is_starred) === 1, archived: Number(row.is_archived) === 1,
      hasAttachments: Number(row.has_attachments) === 1, attachments: attachmentsByMessage.get(row.id) || [],
    });
  }
  await env.DB.prepare("UPDATE email_logs SET is_read=1,updated_at=? WHERE account_id=? AND thread_id=? AND direction='inbound'")
    .bind(new Date().toISOString(), accountId, threadId).run();
  return reply({ ok: true, thread, messages });
}

async function patchMailMessage(request, env, accountId, messageId) {
  const blocked = assertMutationGuards(request);
  if (blocked) return blocked;
  let input;
  try { input = await request.json(); } catch { return reply({ ok: false, error: "invalid_json" }, 400); }
  const keys = ["is_read", "is_starred", "is_archived"].filter(key => typeof input[key] === "boolean");
  if (!keys.length) return reply({ ok: false, error: "no_supported_changes" }, 400);
  const values = keys.map(key => input[key] ? 1 : 0);
  values.push(new Date().toISOString(), messageId, accountId);
  const result = await env.DB.prepare(
    "UPDATE email_logs SET " + keys.map(key => key + "=?").join(",") + ",updated_at=? WHERE id=? AND account_id=?",
  ).bind(...values).run();
  if (!Number(result?.meta?.changes ?? result?.changes ?? 0)) return reply({ ok: false, error: "email_message_not_found" }, 404);
  return reply({ ok: true, updated: true });
}

const EMAIL_OPERATIONS_RANGES = Object.freeze({
  "1h": 60 * 60,
  "24h": 24 * 60 * 60,
  "7d": 7 * 24 * 60 * 60,
  "30d": 30 * 24 * 60 * 60,
});

async function readEmailOperations(env, accountId, requestedRange) {
  const range = Object.hasOwn(EMAIL_OPERATIONS_RANGES, requestedRange) ? requestedRange : "24h";
  const now = Math.floor(Date.now() / 1000);
  const sinceUnix = now - EMAIL_OPERATIONS_RANGES[range];
  const sinceIso = new Date(sinceUnix * 1000).toISOString();

  const [totalsRow, providerResult, queueResult, deadLetterRow, eventResult, jobResult, activeResult] = await Promise.all([
    env.DB.prepare(
      "SELECT " +
      "SUM(CASE WHEN direction='outbound' AND status IN ('accepted','sent','delivered') THEN 1 ELSE 0 END) AS sent," +
      "SUM(CASE WHEN direction='inbound' THEN 1 ELSE 0 END) AS received," +
      "SUM(CASE WHEN status IN ('failed','bounced') THEN 1 ELSE 0 END) AS failed," +
      "SUM(CASE WHEN status='queued' THEN 1 ELSE 0 END) AS queued," +
      "SUM(CASE WHEN status='unknown' THEN 1 ELSE 0 END) AS unknown " +
      "FROM email_logs WHERE account_id=? AND julianday(created_at)>=julianday(?)",
    ).bind(accountId, sinceIso).first(),
    env.DB.prepare(
      "SELECT p.id,p.provider,d.domain_name AS domain,p.status,p.verification_status,p.can_send,p.can_receive," +
      "COUNT(a.id) AS address_count " +
      "FROM email_domain_providers p " +
      "LEFT JOIN domains d ON d.id=p.domain_id " +
      "LEFT JOIN email_addresses a ON a.email_domain_provider_id=p.id AND a.account_id=p.account_id AND a.status<>'deprecated' " +
      "WHERE p.account_id=? GROUP BY p.id,d.domain_name ORDER BY d.domain_name,p.provider",
    ).bind(accountId).all(),
    env.DB.prepare(
      "SELECT status,COUNT(*) AS count FROM agentsam_queue_job " +
      "WHERE account_id=? AND logical_queue='communications' AND kind LIKE 'communications.email.%' AND created_at_unix>=? " +
      "GROUP BY status",
    ).bind(accountId, sinceUnix).all(),
    env.DB.prepare(
      "SELECT COUNT(*) AS count FROM agentsam_queue_job " +
      "WHERE account_id=? AND logical_queue='dead_letter' " +
      "AND json_extract(job_json,'$.payload.original_job.kind') LIKE 'communications.email.%' " +
      "AND created_at_unix>=?",
    ).bind(accountId, sinceUnix).first(),
    env.DB.prepare(
      "SELECT e.id,e.email_id,e.provider,e.event_type,e.recipient," +
      "COALESCE(e.occurred_at,e.created_at) AS occurred_at,l.subject,l.to_email " +
      "FROM email_events e LEFT JOIN email_logs l ON l.id=e.email_id AND l.account_id=e.account_id " +
      "WHERE e.account_id=? AND julianday(COALESCE(e.occurred_at,e.created_at))>=julianday(?) " +
      "ORDER BY COALESCE(e.occurred_at,e.created_at) DESC LIMIT 100",
    ).bind(accountId, sinceIso).all(),
    env.DB.prepare(
      "SELECT q.id,q.kind,q.status,q.attempt,q.max_attempts,q.created_at_unix," +
      "json_extract(q.job_json,'$.payload.email_id') AS email_id," +
      "json_extract(q.error_json,'$.code') AS error_code," +
      "l.subject,l.provider,l.status AS email_status " +
      "FROM agentsam_queue_job q LEFT JOIN email_logs l " +
      "ON l.id=json_extract(q.job_json,'$.payload.email_id') AND l.account_id=q.account_id " +
      "WHERE q.account_id=? AND q.logical_queue='communications' " +
      "AND q.kind LIKE 'communications.email.%' AND q.created_at_unix>=? " +
      "ORDER BY q.created_at_unix DESC LIMIT 50",
    ).bind(accountId, sinceUnix).all(),
    env.DB.prepare(
      "SELECT DISTINCT json_extract(job_json,'$.payload.email_id') AS email_id " +
      "FROM agentsam_queue_job WHERE account_id=? AND kind='communications.email.send' " +
      "AND status IN ('queued','claimed','running','waiting','batch_waiting','awaiting_input','retry_scheduled')",
    ).bind(accountId).all(),
  ]);

  const queueCounts = new Map((queueResult.results || []).map(row => [clean(row.status), Number(row.count || 0)]));
  const activeEmailIds = new Set((activeResult.results || []).map(row => clean(row.email_id)).filter(Boolean));
  const jobs = (jobResult.results || []).map(row => {
    const emailId = clean(row.email_id) || null;
    return {
      id: clean(row.id),
      kind: clean(row.kind),
      status: clean(row.status),
      attempt: Number(row.attempt || 0),
      maxAttempts: Number(row.max_attempts || 1),
      createdAt: Number(row.created_at_unix || 0),
      emailId,
      subject: row.subject == null ? null : String(row.subject),
      provider: row.provider == null ? null : String(row.provider),
      errorCode: row.error_code == null ? null : String(row.error_code),
      canRetry: clean(row.kind) === "communications.email.send" &&
        clean(row.status) === "failed" && clean(row.email_status) === "failed" &&
        Boolean(emailId) && !activeEmailIds.has(emailId),
    };
  });
  const events = (eventResult.results || []).map(row => ({
    id: clean(row.id),
    emailId: row.email_id == null ? null : String(row.email_id),
    provider: clean(row.provider),
    eventType: clean(row.event_type),
    recipient: row.recipient == null ? null : String(row.recipient),
    to: row.to_email == null ? null : String(row.to_email),
    subject: row.subject == null ? null : String(row.subject),
    occurredAt: row.occurred_at == null ? null : String(row.occurred_at),
  }));
  const providers = (providerResult.results || []).map(row => ({
    id: clean(row.id),
    provider: clean(row.provider),
    domain: clean(row.domain),
    status: clean(row.status),
    verificationStatus: clean(row.verification_status),
    canSend: Number(row.can_send) === 1,
    canReceive: Number(row.can_receive) === 1,
    addressCount: Number(row.address_count || 0),
  }));

  return {
    range,
    totals: {
      sent: Number(totalsRow?.sent || 0),
      received: Number(totalsRow?.received || 0),
      failed: Number(totalsRow?.failed || 0),
      queued: Number(totalsRow?.queued || 0),
      unknown: Number(totalsRow?.unknown || 0),
    },
    queue: {
      queued: queueCounts.get("queued") || 0,
      claimed: queueCounts.get("claimed") || 0,
      running: queueCounts.get("running") || 0,
      retryScheduled: queueCounts.get("retry_scheduled") || 0,
      failed: queueCounts.get("failed") || 0,
      deadLetter: Number(deadLetterRow?.count || 0),
    },
    providers,
    events,
    jobs,
  };
}

async function retryEmailDelivery(request, env, accountId, actorId, jobId) {
  const blocked = assertMutationGuards(request);
  if (blocked) return blocked;
  const requestKey = clean(request.headers.get("idempotency-key"));
  if (!/^[A-Za-z0-9._:-]{8,100}$/.test(requestKey)) {
    return reply({ ok: false, error: "email_retry_idempotency_key_required" }, 400);
  }

  const job = await env.DB.prepare(
    "SELECT id,kind,status,job_json FROM agentsam_queue_job WHERE id=? AND account_id=? LIMIT 1",
  ).bind(jobId, accountId).first();
  if (!job || clean(job.kind) !== "communications.email.send") {
    return reply({ ok: false, error: "email_retry_job_not_found" }, 404);
  }

  const payload = parseJson(job.job_json).payload || {};
  const emailId = clean(payload.email_id);
  if (!emailId) return reply({ ok: false, error: "email_retry_message_not_found" }, 404);
  const idempotencyKey = "communications.email.send:manual:" + emailId + ":" + requestKey;
  const prior = await env.DB.prepare(
    "SELECT id,status FROM agentsam_queue_job WHERE account_id=? AND idempotency_key=? LIMIT 1",
  ).bind(accountId, idempotencyKey).first();
  if (prior) return reply({ ok: true, queued: true, duplicate: true, jobId: prior.id, emailId }, 202);

  const email = await env.DB.prepare(
    "SELECT id,status,direction,provider FROM email_logs WHERE id=? AND account_id=? LIMIT 1",
  ).bind(emailId, accountId).first();
  if (!email || clean(email.direction) !== "outbound") {
    return reply({ ok: false, error: "email_retry_message_not_found" }, 404);
  }
  const active = await env.DB.prepare(
    "SELECT id,status FROM agentsam_queue_job WHERE account_id=? AND kind='communications.email.send' " +
    "AND json_extract(job_json,'$.payload.email_id')=? " +
    "AND status IN ('queued','claimed','running','waiting','batch_waiting','awaiting_input','retry_scheduled') LIMIT 1",
  ).bind(accountId, emailId).first();
  if (active) return reply({ ok: true, queued: true, duplicate: true, jobId: active.id, emailId }, 202);
  if (clean(job.status) !== "failed" || clean(email.status) !== "failed") {
    return reply({ ok: false, error: "email_retry_not_available" }, 409);
  }

  const timestamp = new Date().toISOString();
  const updated = await env.DB.prepare(
    "UPDATE email_logs SET status='queued',updated_at=? WHERE id=? AND account_id=? AND status='failed'",
  ).bind(timestamp, emailId, accountId).run();
  if (!Number(updated?.meta?.changes ?? updated?.changes ?? 0)) {
    return reply({ ok: false, error: "email_retry_not_available" }, 409);
  }

  try {
    const queue = makeQueue(env.DB, env);
    const queued = await queue.enqueue({
      kind: "communications.email.send",
      account_id: accountId,
      payload: { email_id: emailId, actor_id: actorId, retry_of: jobId },
    }, {
      account_id: accountId,
      idempotency_key: idempotencyKey,
      retry: { max_attempts: 5, base_delay_ms: 2000, max_delay_ms: 300000 },
    });
    await recordEmailEvent(env.DB, {
      accountId, emailId, provider: clean(email.provider), eventType: "retry_queued",
      metadata: { retryOf: jobId, actorId },
    }).catch(() => {});
    return reply({ ok: true, queued: true, duplicate: Boolean(queued.publish_receipt?.deduplicated), jobId: queued.job.id, emailId }, 202);
  } catch (error) {
    await env.DB.prepare(
      "UPDATE email_logs SET status='failed',updated_at=? WHERE id=? AND account_id=? AND status='queued'",
    ).bind(new Date().toISOString(), emailId, accountId).run().catch(() => {});
    return reply({ ok: false, error: error?.code || "email_retry_enqueue_failed" }, 503);
  }
}

export async function handleMailApi(request, env, accountId, actorId, ctx = null) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith(PREFIX)) return null;
  if (!await isMember(env.DB, accountId, actorId)) return reply({ ok: false, error: "account_membership_required" }, 403);
  const cloudflareEmailResponse = await handleCloudflareEmailAdminApi(request, env, accountId);
  if (cloudflareEmailResponse) return cloudflareEmailResponse;
  const route = url.pathname.slice(PREFIX.length).replace(/^\/+|\/+$/g, "");
  if (request.method === "GET" && route === "operations") {
    try {
      const snapshot = await readEmailOperations(env, accountId, clean(url.searchParams.get("range")));
      return reply({ ok: true, snapshot });
    } catch {
      return reply({ ok: false, error: "email_operations_unavailable" }, 503);
    }
  }
  const retryMatch = /^operations\/queue\/([^/]+)\/retry$/.exec(route);
  if (request.method === "POST" && retryMatch) {
    return retryEmailDelivery(request, env, accountId, actorId, decodeURIComponent(retryMatch[1]));
  }
  if (request.method === "POST" && route === "addresses") return linkGmailMailbox(request, env, accountId, actorId);
  if (request.method === "GET" && route === "threads") {
    const addressId = url.searchParams.get("addressId");
    if (addressId !== null) {
      if (!addressId || addressId.length > 256) return reply({ ok: false, error: "mail_address_invalid" }, 400);
      const address = await getSender(env.DB, accountId, addressId);
      if (!address) return reply({ ok: false, error: "mail_address_not_found" }, 404);
    }
    const folder = url.searchParams.get("folder");
    if (folder !== null && folder !== "inbox" && folder !== "sent") {
      return reply({ ok: false, error: "mail_folder_invalid" }, 400);
    }
    return listMailThreads(env, accountId, addressId, folder);
  }
  if (request.method === "GET" && route.startsWith("threads/")) {
    return getMailThread(env, accountId, decodeURIComponent(route.slice("threads/".length)));
  }
  if (request.method === "PATCH" && route.startsWith("messages/")) {
    return patchMailMessage(request, env, accountId, decodeURIComponent(route.slice("messages/".length)));
  }
  if (request.method === "GET" && route === "addresses") {
    const rows = await env.DB.prepare(
      "SELECT a.id,a.address,a.display_name,a.agent_id,COALESCE(a.provider,p.provider) AS provider,a.status," +
      "CASE WHEN COALESCE(a.provider,p.provider)='google_gmail' THEN CASE WHEN a.provider_connection_ref IS NOT NULL THEN 1 ELSE 0 END ELSE p.can_send END AS can_send," +
      "p.can_receive,p.verification_status " +
      "FROM email_addresses a LEFT JOIN email_domain_providers p ON p.id=a.email_domain_provider_id " +
      "WHERE a.account_id=? AND a.status<>'deprecated' ORDER BY a.created_at DESC LIMIT 100",
    ).bind(accountId).all();
    return reply({ ok: true, addresses: rows.results || [] });
  }
  if (request.method === "POST" && route === "messages") return createMailMessage(request, env, accountId, actorId, ctx);
  return reply({ ok: false, error: "mail_route_not_found" }, 404);
}

async function dispatchMailSend(env, job, dependencies = {}) {
  const emailId = clean(job.payload?.email_id);
  const row = await env.DB.prepare("SELECT * FROM email_logs WHERE id=? AND account_id=? AND direction='outbound' LIMIT 1")
    .bind(emailId, job.account_id).first();
  if (!row) throw Object.assign(new Error("email_message_not_found"), { code: "email_message_not_found" });
  if (row.status !== "queued") return { skipped: true };
  const address = await getSender(env.DB, job.account_id, row.email_address_id);
  if (!address || address.status !== "active") throw Object.assign(new Error("email_sender_unavailable"), { code: "email_sender_unavailable" });
  const selectedProvider = providerId(address);
  if (["cloudflare-email", "resend"].includes(selectedProvider) &&
      (Number(address.can_send) !== 1 || address.verification_status !== "verified" || address.provider_status !== "active")) {
    throw Object.assign(new Error("verified_sender_required"), { code: "verified_sender_required" });
  }
  const metadata = parseJson(row.metadata);
  const actorId = clean(metadata.actorId || job.payload?.actor_id) || "system";
  if (actorId !== "system" && !await isMember(env.DB, job.account_id, actorId)) {
    throw Object.assign(new Error("account_membership_required"), { code: "account_membership_required" });
  }
  let messageHtml = row.html_content || "", messageText = row.text_content || "";
  if (row.body_storage_key && row.body_storage_key.endsWith("/body.json")) {
    const bodyObject = await env.COMMUNICATIONS?.get(row.body_storage_key);
    if (!bodyObject) throw Object.assign(new Error("email_body_storage_missing"), { code: "email_body_storage_missing" });
    const body = await bodyObject.json();
    messageHtml = typeof body.html === "string" ? body.html : "";
    messageText = typeof body.text === "string" ? body.text : "";
  }
  const attachments = await loadAttachments(env, job.account_id, emailId);
  const context = { accountId: job.account_id, actorId };
  const adapters = [];
  if (selectedProvider === "cloudflare-email") {
    if (!env.EMAIL?.send) throw Object.assign(new Error("cloudflare_email_binding_unavailable"), { code: "cloudflare_email_binding_unavailable" });
    adapters.push(createCloudflareEmailAdapter({ sendEmail: async ({ message }) => env.EMAIL.send(message) }));
  } else if (selectedProvider === "resend") {
    const connection = await (dependencies.resolveResendConnection || resolveResendEmailConnection)(env, job.account_id);
    adapters.push(createResendEmailAdapter({
      getApiKey: async () => connection.apiKey,
      fetchImpl: dependencies.fetchImpl || fetch,
    }));
  } else if (selectedProvider === "gmail-mcp") {
    const gmailOwner = clean(parseJson(address.route_config_json).oauthOwnerUserId) || context.actorId;
    adapters.push(createGmailMcpEmailAdapter({
      sendMessage: async ({ message }) => {
        try {
          return await (dependencies.sendGmailMessage || sendGmailMessage)(env, gmailOwner,
            { ...message, body: message.text || "", threadId: metadata.gmailThreadId || undefined },
            address.provider_connection_ref || address.address);
        } catch (error) {
          return { ok: false, code: error?.code || "gmail_delivery_outcome_unknown", retryable: error?.retryable === true };
        }
      },
    }));
  } else {
    throw Object.assign(new Error("email_provider_not_supported"), { code: "email_provider_not_supported" });
  }
  const service = createCommunications({
    providers: adapters,
    authorize: async () => true,
    selectProvider: async () => selectedProvider,
    resolveSender: async () => ({ from: senderText(address), replyTo: address.address }),
  });
  const result = await service.sendEmail({
    context, providerId: selectedProvider, sourceId: emailId,
    to: metadata.to || row.to_email.split(",").map(clean), cc: metadata.cc || [], bcc: metadata.bcc || [],
    subject: row.subject, html: messageHtml, text: messageText,
    headers: metadata.headers || {}, inReplyTo: metadata.inReplyTo || undefined,
    references: metadata.references || undefined, attachments, threadId: row.thread_id, purpose: "mail.send",
  });
  if (result.ok) {
    const timestamp = new Date().toISOString();
    const nextMetadata = { ...metadata, providerMessageId: result.id,
      ...(selectedProvider === "gmail-mcp" && result.threadId ? { gmailThreadId: result.threadId } : {}) };
    await env.DB.prepare("UPDATE email_logs SET status='accepted',external_message_id=?,metadata=?,updated_at=? WHERE id=? AND account_id=?")
      .bind(result.id, JSON.stringify(nextMetadata), timestamp, emailId, job.account_id).run();
    if (selectedProvider === "gmail-mcp" && result.threadId) {
      const thread = await env.DB.prepare("SELECT metadata_json FROM email_threads WHERE id=? AND account_id=?")
        .bind(row.thread_id, job.account_id).first();
      const threadMetadata = parseJson(thread?.metadata_json);
      await env.DB.prepare("UPDATE email_threads SET metadata_json=?,updated_at=? WHERE id=? AND account_id=?")
        .bind(JSON.stringify({ ...threadMetadata, providerThreadId: result.threadId, gmailThreadId: result.threadId }),
          timestamp, row.thread_id, job.account_id).run();
    }
    await env.DB.prepare("UPDATE email_threads SET last_message_id=?,last_message_at=?,updated_at=? WHERE id=? AND account_id=?")
      .bind(emailId, timestamp, timestamp, row.thread_id, job.account_id).run();
    await recordEmailEvent(env.DB, { accountId: job.account_id, emailId, provider: row.provider, eventType: "accepted", externalEventId: result.id });
    await emitOutboundWebhookEvent(env, {
      accountId: job.account_id, eventType: "email.sent", eventId: emailId,
      payload: { type: "email.sent", emailId, threadId: row.thread_id, provider: row.provider, subject: row.subject },
    });
    return { email_id: emailId, provider_message_id: result.id };
  }
  if (result.retryable) throw Object.assign(new Error(result.code || "email_provider_retryable"), { code: result.code || "email_provider_retryable", retryable: true });
  const unknown = ["provider_transport_failed", "provider_delivery_unconfirmed", "gmail_delivery_outcome_unknown"].includes(result.code);
  await env.DB.prepare("UPDATE email_logs SET status=?,metadata=?,updated_at=? WHERE id=? AND account_id=?")
    .bind(unknown ? "unknown" : "failed", JSON.stringify({ ...metadata, deliveryError: result.code || "email_send_failed" }),
      new Date().toISOString(), emailId, job.account_id).run();
  await recordEmailEvent(env.DB, { accountId: job.account_id, emailId, provider: row.provider, eventType: unknown ? "unknown" : "failed", metadata: { code: result.code } });
  throw Object.assign(new Error(result.code || "email_send_failed"), { code: result.code || "email_send_failed", retryable: false });
}

async function enqueueCommunicationJob(env, accountId, kind, idempotencyKey, payload) {
  const queue = makeQueue(env.DB, env);
  return queue.enqueue({
    kind,
    account_id: accountId,
    payload,
  }, {
    account_id: accountId,
    idempotency_key: idempotencyKey,
    retry: { max_attempts: 5, base_delay_ms: 2000, max_delay_ms: 300000 },
  });
}

function headerValue(headers, name) {
  if (!headers) return "";
  if (headers instanceof Headers) return clean(headers.get(name));
  if (Array.isArray(headers)) {
    const row = headers.find(item => clean(item?.key || item?.name).toLowerCase() === name.toLowerCase());
    return clean(row?.value);
  }
  const key = Object.keys(headers).find(item => item.toLowerCase() === name.toLowerCase());
  return key ? clean(headers[key]) : "";
}

function addressValue(value) {
  if (typeof value === "string") return value.trim();
  if (value && typeof value === "object") return clean(value.address || value.email || value.value);
  return "";
}

function addressList(value) {
  const list = Array.isArray(value) ? value : value == null ? [] : [value];
  return list.map(addressValue).filter(Boolean);
}

async function stableId(prefix, value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(value)));
  return prefix + Array.from(new Uint8Array(digest).slice(0, 16), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function quarantineEmailIngress(env, { provider, recipient, sender, externalMessageId, raw, contentType, reason, metadata = {} }) {
  const quarantineId = uuid("eq_");
  const suffix = contentType === "message/rfc822" ? ".eml" : ".json";
  const key = "quarantine/" + provider + "/" + quarantineId + suffix;
  await env.COMMUNICATIONS.put(key, raw, { httpMetadata: { contentType: contentType || "application/json" } });
  await env.DB.prepare(
    "INSERT INTO agentsam_email_ingress_quarantine (id,provider,recipient,sender,external_message_id,raw_storage_key,reason,metadata_json) " +
    "VALUES (?,?,?,?,?,?,?,?)",
  ).bind(quarantineId, provider, recipient || null, sender || null, externalMessageId || null, key, reason,
    JSON.stringify(metadata)).run();
  return { id: quarantineId, rawStorageKey: key };
}

async function enqueueGmailSyncJob(env, state) {
  const pageToken = state.sync_mode === "full" ? state.full_page_token : state.history_page_token;
  const pageKey = await stableId("page_", pageToken || "first");
  const key = "communications.email.gmail_sync:" + state.email_address_id + ":" +
    state.sync_mode + ":" + (state.history_id || "initial") + ":" + pageKey;
  return enqueueCommunicationJob(env, state.account_id, "communications.email.gmail_sync", key, {
    email_address_id: state.email_address_id,
    oauth_owner_user_id: state.oauth_owner_user_id,
  });
}

export async function enqueueDueGmailSyncJobs(env, { limit = 10, now = () => Math.floor(Date.now() / 1000) } = {}) {
  if (!env?.DB?.prepare) return { ok: false, queued: 0 };
  const timestamp = now();
  const due = await env.DB.prepare(
    "SELECT s.* FROM agentsam_email_sync_state s JOIN email_addresses a ON a.id=s.email_address_id AND a.account_id=s.account_id " +
    "WHERE s.provider='google_gmail' AND a.provider='google_gmail' AND a.status='active' AND s.next_sync_at_unix<=? " +
    "ORDER BY s.next_sync_at_unix ASC LIMIT ?",
  ).bind(timestamp, Math.max(1, Math.min(50, Number(limit) || 10))).all();
  let queued = 0;
  for (const state of due.results || []) {
    await env.DB.prepare(
      "UPDATE agentsam_email_sync_state SET next_sync_at_unix=?,updated_at_unix=? WHERE id=? AND account_id=?",
    ).bind(timestamp + 60, timestamp, state.id, state.account_id).run();
    try {
      const result = await enqueueGmailSyncJob(env, state);
      if (result.published) queued++;
    } catch (error) {
      await env.DB.prepare(
        "UPDATE agentsam_email_sync_state SET next_sync_at_unix=?,last_error_code=?,updated_at_unix=? WHERE id=? AND account_id=?",
      ).bind(timestamp + 15, error?.code || "gmail_sync_enqueue_failed", timestamp, state.id, state.account_id).run();
    }
  }
  return { ok: true, queued };
}

async function persistCanonicalEmail(env, input) {
  const accountId = clean(input.accountId);
  const address = input.address;
  const provider = clean(input.provider).toLowerCase();
  const externalMessageId = clean(input.externalMessageId);
  if (!accountId || !address?.id || !provider || !externalMessageId) {
    throw Object.assign(new Error("canonical_email_identity_incomplete"), { code: "canonical_email_identity_incomplete" });
  }
  if (!env.COMMUNICATIONS?.put) throw Object.assign(new Error("communications_storage_unavailable"), { code: "communications_storage_unavailable", retryable: true });

  const existing = await env.DB.prepare(
    "SELECT id,thread_id FROM email_logs WHERE account_id=? AND provider=? AND external_message_id=? LIMIT 1",
  ).bind(accountId, provider, externalMessageId).first();
  const emailId = existing?.id || await stableId("eml_", accountId + ":" + provider + ":" + externalMessageId);
  const rawKey = input.rawStorageKey || ("mail/" + accountId + "/" + emailId + "/raw.eml");
  if (input.rawBytes && !input.rawStorageKey) {
    await env.COMMUNICATIONS.put(rawKey, input.rawBytes, {
      httpMetadata: { contentType: input.rawContentType || "message/rfc822" },
    });
  }

  const from = addressValue(input.from);
  const to = addressList(input.to);
  const cc = addressList(input.cc);
  const bcc = addressList(input.bcc);
  const recipients = [...to, ...cc, ...bcc];
  const subject = clean(input.subject) || "(no subject)";
  const html = typeof input.html === "string" ? input.html : "";
  const text = typeof input.text === "string" ? input.text : "";
  const inReplyTo = clean(input.inReplyTo || headerValue(input.headers, "in-reply-to"));
  const references = clean(input.references || headerValue(input.headers, "references"));
  const parent = !existing && inReplyTo
    ? await env.DB.prepare(
      "SELECT thread_id FROM email_logs WHERE account_id=? AND (" +
      "external_message_id=? OR (json_valid(metadata) AND json_extract(metadata,'$.rfcMessageId')=?)) LIMIT 1",
    ).bind(accountId, inReplyTo, inReplyTo).first()
    : null;
  const providerThreadId = clean(input.providerThreadId);
  const mappedThread = !existing && !parent && providerThreadId
    ? await env.DB.prepare(
      "SELECT id FROM email_threads WHERE account_id=? AND provider=? AND json_valid(metadata_json) " +
      "AND json_extract(metadata_json,'$.providerThreadId')=? LIMIT 1",
    ).bind(accountId, provider, providerThreadId).first()
    : null;
  const threadId = existing?.thread_id || parent?.thread_id || mappedThread?.id ||
    await stableId("ethr_", accountId + ":" + provider + ":" + (providerThreadId || externalMessageId));
  const timestamp = input.receivedAt && Number.isFinite(Date.parse(input.receivedAt))
    ? new Date(input.receivedAt).toISOString() : new Date().toISOString();
  const direction = input.direction === "outbound" ? "outbound" : "inbound";
  const status = clean(input.status) || (direction === "outbound" ? "sent" : "received");
  const bodyBytes = new TextEncoder().encode(JSON.stringify({ html, text }));
  let storedHtml = html;
  let storedText = text;
  let bodyStorageKey = null;
  if (bodyBytes.byteLength > 256 * 1024) {
    bodyStorageKey = "mail/" + accountId + "/" + emailId + "/body.json";
    await env.COMMUNICATIONS.put(bodyStorageKey, bodyBytes, { httpMetadata: { contentType: "application/json" } });
    storedHtml = "";
    storedText = "";
  }

  const attachments = Array.isArray(input.attachments) ? input.attachments : [];
  if (attachments.length > 20) throw Object.assign(new Error("too_many_email_attachments"), { code: "too_many_email_attachments" });
  let attachmentBytes = 0;
  const savedAttachments = [];
  for (let index = 0; index < attachments.length; index++) {
    const item = attachments[index];
    const filename = safeFilename(item.filename || "attachment-" + (index + 1));
    const content = item.content instanceof Uint8Array ? item.content
      : item.content instanceof ArrayBuffer ? new Uint8Array(item.content)
      : typeof item.content === "string" ? decodeBase64(item.content) : new Uint8Array(item.content || []);
    attachmentBytes += content.byteLength;
    if (attachmentBytes > 20 * 1024 * 1024) throw Object.assign(new Error("email_attachments_too_large"), { code: "email_attachments_too_large" });
    const contentType = clean(item.contentType || item.content_type || item.mimeType || "application/octet-stream");
    if (!/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(contentType)) throw Object.assign(new Error("invalid_attachment_content_type"), { code: "invalid_attachment_content_type" });
    const attachmentId = await stableId("eatt_", accountId + ":" + provider + ":" + externalMessageId + ":" + (item.id || index + ":" + filename));
    const key = "mail/" + accountId + "/" + emailId + "/attachments/" + attachmentId + "-" + filename;
    await env.COMMUNICATIONS.put(key, content, { httpMetadata: { contentType } });
    savedAttachments.push({
      id: attachmentId, key, filename, contentType, size: content.byteLength,
      contentId: item.contentId || item.content_id || item.cid || null,
      disposition: item.disposition === "inline" || item.content_disposition === "inline" ? "inline" : "attachment",
    });
  }

  const connectionId = address.domain_provider_id || address.email_domain_provider_id || null;
  const participants = [...new Set([from, ...recipients].filter(Boolean))];
  const threadMetadata = {
    source: input.source || provider,
    ...(providerThreadId ? { providerThreadId } : {}),
  };
  await env.DB.prepare(
    "INSERT INTO email_threads (id,account_id,provider,connection_id,subject,participants_json,metadata_json,created_at,updated_at) " +
    "VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING",
  ).bind(threadId, accountId, provider, connectionId, subject, JSON.stringify(participants),
    JSON.stringify(threadMetadata), timestamp, timestamp).run();

  const messageMetadata = {
    source: input.source || provider,
    rawStorageKey: rawKey,
    ...(bodyStorageKey ? { bodyStorageKey } : {}),
    ...(inReplyTo ? { inReplyTo } : {}),
    ...(references ? { references } : {}),
    ...(providerThreadId ? { providerThreadId } : {}),
    ...(clean(input.rfcMessageId || headerValue(input.headers, "message-id")) ? { rfcMessageId: clean(input.rfcMessageId || headerValue(input.headers, "message-id")) } : {}),
    ...(Array.isArray(input.labels) ? { gmailLabels: input.labels } : {}),
    ...(input.metadata && typeof input.metadata === "object" ? input.metadata : {}),
  };
  const isRead = direction === "outbound" || input.isRead === true ? 1 : 0;
  const isStarred = input.isStarred === true ? 1 : 0;
  const isArchived = input.isArchived === true ? 1 : 0;
  await env.DB.prepare(
    "INSERT INTO email_logs (id,to_email,from_email,subject,status,html_content,text_content,metadata,created_at,updated_at," +
    "from_address,to_address,external_message_id,provider,account_id,direction,connection_id,email_address_id,thread_id,body_storage_key," +
    "is_read,is_starred,is_archived,category,has_attachments) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) " +
    "ON CONFLICT(id) DO UPDATE SET status=excluded.status,html_content=excluded.html_content,text_content=excluded.text_content," +
    "metadata=excluded.metadata,updated_at=excluded.updated_at,is_read=excluded.is_read,is_starred=excluded.is_starred," +
    "is_archived=excluded.is_archived,has_attachments=excluded.has_attachments",
  ).bind(emailId, recipients.join(","), from, subject, status, storedHtml, storedText, JSON.stringify(messageMetadata),
    timestamp, timestamp, from, recipients.join(","), externalMessageId, provider, accountId, direction, connectionId,
    address.id, threadId, bodyStorageKey, isRead, isStarred, isArchived, "primary", savedAttachments.length ? 1 : 0).run();

  for (const item of savedAttachments) {
    await env.DB.prepare(
      "INSERT INTO email_attachments (id,account_id,email_id,provider,storage_key,filename,content_type,size,content_id,disposition,metadata_json) " +
      "VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING",
    ).bind(item.id, accountId, emailId, provider, item.key, item.filename, item.contentType, item.size,
      item.contentId, item.disposition, JSON.stringify({ source: input.source || provider })).run();
  }

  await env.DB.prepare(
    "UPDATE email_threads SET last_message_id=CASE WHEN COALESCE(last_message_at,'')<=? THEN ? ELSE last_message_id END," +
    "last_message_at=CASE WHEN COALESCE(last_message_at,'')<=? THEN ? ELSE last_message_at END,updated_at=? WHERE id=? AND account_id=?",
  ).bind(timestamp, emailId, timestamp, timestamp, timestamp, threadId, accountId).run();

  if (!existing) {
    const eventType = direction === "outbound" ? "sent" : "received";
    await recordEmailEvent(env.DB, {
      accountId, emailId, provider, eventType, externalEventId: externalMessageId,
      recipient: recipients[0] || null, metadata: { source: input.source || provider, attachmentCount: savedAttachments.length },
    });
    await emitOutboundWebhookEvent(env, {
      accountId, eventType: direction === "outbound" ? "email.sent" : "email.received",
      eventId: emailId,
      payload: { type: direction === "outbound" ? "email.sent" : "email.received", emailId, threadId, from, to: recipients, subject },
    });
  }
  return { ok: true, emailId, threadId, duplicate: Boolean(existing), attachmentCount: savedAttachments.length };
}

function retryableProviderError(code, status) {
  return status === 408 || status === 429 || status >= 500;
}

async function resendReceivedEmail(env, accountId, emailId, fetchImpl = fetch, resolveConnection = resolveResendEmailConnection) {
  const connection = await resolveConnection(env, accountId);
  const headers = { authorization: "Bearer " + connection.apiKey };
  const response = await fetchImpl("https://api.resend.com/emails/receiving/" + encodeURIComponent(emailId), { headers });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error("resend_received_email_http_" + response.status), {
    code: "resend_received_email_http_" + response.status, retryable: retryableProviderError("", response.status),
  });
  const email = payload?.data || payload;
  let attachments = Array.isArray(email.attachments) ? email.attachments : [];
  if (attachments.length) {
    const listResponse = await fetchImpl("https://api.resend.com/emails/receiving/" + encodeURIComponent(emailId) + "/attachments?limit=100", { headers });
    const listPayload = await listResponse.json().catch(() => ({}));
    if (!listResponse.ok) throw Object.assign(new Error("resend_attachment_list_http_" + listResponse.status), {
      code: "resend_attachment_list_http_" + listResponse.status, retryable: retryableProviderError("", listResponse.status),
    });
    if (Array.isArray(listPayload.data)) attachments = listPayload.data;
    if (attachments.length > 20) throw Object.assign(new Error("too_many_email_attachments"), { code: "too_many_email_attachments" });
    const downloaded = [];
    for (const item of attachments) {
      let downloadUrl = clean(item.download_url);
      if (!downloadUrl && item.id) {
        const detailResponse = await fetchImpl("https://api.resend.com/emails/receiving/" + encodeURIComponent(emailId) +
          "/attachments/" + encodeURIComponent(item.id), { headers });
        const detail = await detailResponse.json().catch(() => ({}));
        if (!detailResponse.ok) throw Object.assign(new Error("resend_attachment_detail_failed"), {
          code: "resend_attachment_detail_http_" + detailResponse.status, retryable: retryableProviderError("", detailResponse.status),
        });
        downloadUrl = clean((detail.data || detail).download_url);
      }
      if (!downloadUrl) throw Object.assign(new Error("resend_attachment_download_url_missing"), { code: "resend_attachment_download_url_missing" });
      let url;
      try { url = new URL(downloadUrl); } catch { throw Object.assign(new Error("resend_attachment_download_url_invalid"), { code: "resend_attachment_download_url_invalid" }); }
      if (url.protocol !== "https:") throw Object.assign(new Error("resend_attachment_download_url_invalid"), { code: "resend_attachment_download_url_invalid" });
      const download = await fetchImpl(url.toString(), { redirect: "error" });
      if (!download.ok) throw Object.assign(new Error("resend_attachment_download_http_" + download.status), {
        code: "resend_attachment_download_http_" + download.status, retryable: retryableProviderError("", download.status),
      });
      downloaded.push({
        id: item.id,
        filename: item.filename || "attachment",
        contentType: item.content_type || item.contentType || "application/octet-stream",
        contentId: item.content_id || null,
        disposition: item.content_disposition || "attachment",
        content: new Uint8Array(await download.arrayBuffer()),
      });
    }
    attachments = downloaded;
  }
  return { email, attachments, apiKey: connection.apiKey };
}

async function dispatchMailIngest(env, job, dependencies = {}) {
  const payload = job.payload || {};
  const provider = clean(payload.provider).toLowerCase();
  const address = await getSender(env.DB, job.account_id, payload.email_address_id);
  if (!address || address.status !== "active" || !address.account_id || address.account_id !== job.account_id) {
    throw Object.assign(new Error("inbound_mailbox_unavailable"), { code: "inbound_mailbox_unavailable" });
  }
  if (provider === "cloudflare") {
    // An address may send through Resend while its domain receives through Cloudflare.
    // Resolve the receiving provider by the account-owned domain, not the address's
    // outbound provider connection, so inbound routing never rewrites send authority.
    const receivingProvider = await env.DB.prepare(
      "SELECT id,can_receive,verification_status,status AS provider_status " +
      "FROM email_domain_providers WHERE account_id=? AND domain_id=? AND provider='cloudflare' LIMIT 1",
    ).bind(job.account_id, address.domain_id).first();
    if (!receivingProvider) throw Object.assign(new Error("inbound_provider_mailbox_mismatch"), { code: "inbound_provider_mailbox_mismatch" });
    address.provider = "cloudflare";
    address.domain_provider = "cloudflare";
    address.domain_provider_id = receivingProvider.id;
    address.email_domain_provider_id = receivingProvider.id;
    address.can_receive = receivingProvider.can_receive;
    address.verification_status = receivingProvider.verification_status;
    address.provider_status = receivingProvider.provider_status;
  }
  const expectedProvider = providerId(address);
  if ((provider === "cloudflare" && expectedProvider !== "cloudflare-email") ||
      (provider === "resend" && expectedProvider !== "resend")) {
    throw Object.assign(new Error("inbound_provider_mailbox_mismatch"), { code: "inbound_provider_mailbox_mismatch" });
  }
  if (address.email_domain_provider_id && provider !== "google_gmail" &&
      (Number(address.can_receive) !== 1 || address.verification_status !== "verified" || address.provider_status !== "active")) {
    throw Object.assign(new Error("verified_receiving_domain_required"), { code: "verified_receiving_domain_required" });
  }

  if (provider === "cloudflare") {
    const object = await env.COMMUNICATIONS.get(payload.raw_storage_key);
    if (!object) throw Object.assign(new Error("cloudflare_inbound_raw_missing"), { code: "cloudflare_inbound_raw_missing", retryable: true });
    const rawBytes = new Uint8Array(await object.arrayBuffer());
    const parsed = await new PostalMime().parse(rawBytes);
    const headers = parsed.headers || {};
    return persistCanonicalEmail(env, {
      accountId: job.account_id, address, provider, externalMessageId: payload.external_message_id,
      rawStorageKey: payload.raw_storage_key, from: parsed.from, to: parsed.to,
      cc: parsed.cc, bcc: parsed.bcc, subject: parsed.subject, html: parsed.html, text: parsed.text,
      headers, inReplyTo: parsed.inReplyTo, references: parsed.references, rfcMessageId: parsed.messageId,
      attachments: parsed.attachments || [], receivedAt: parsed.date,
      source: "cloudflare.email",
    });
  }

  if (provider === "resend") {
    const fetched = await resendReceivedEmail(env, job.account_id, payload.resend_email_id || payload.external_message_id,
      dependencies.fetchImpl || fetch, dependencies.resolveResendConnection || resolveResendEmailConnection);
    const email = fetched.email || {};
    return persistCanonicalEmail(env, {
      accountId: job.account_id, address, provider, externalMessageId: payload.external_message_id,
      rawStorageKey: payload.raw_storage_key, from: email.from, to: email.to || payload.recipient,
      cc: email.cc, bcc: email.bcc, subject: email.subject, html: email.html, text: email.text,
      headers: email.headers || {}, inReplyTo: headerValue(email.headers, "in-reply-to"),
      references: headerValue(email.headers, "references"), rfcMessageId: email.message_id || headerValue(email.headers, "message-id"),
      attachments: fetched.attachments,
      receivedAt: email.created_at, source: "resend.webhook",
      metadata: { resendEmailId: payload.resend_email_id || payload.external_message_id },
    });
  }
  throw Object.assign(new Error("unsupported_inbound_provider"), { code: "unsupported_inbound_provider" });
}

async function gmailApiJson(url, token, fetchImpl) {
  const response = await fetchImpl(url, { headers: { authorization: "Bearer " + token } });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error("gmail_http_" + response.status), {
    code: "gmail_http_" + response.status,
    status: response.status,
    retryable: response.status === 429 || response.status >= 500,
  });
  return payload;
}

function decodeBase64Url(value) {
  const normalized = String(value || "").replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function ingestGmailMessage(env, job, address, message) {
  if (!message?.id || !message.raw || (message.labelIds || []).includes("DRAFT")) return { skipped: true };
  const rawBytes = decodeBase64Url(message.raw);
  const parsed = await new PostalMime().parse(rawBytes);
  const labels = Array.isArray(message.labelIds) ? message.labelIds : [];
  const sent = labels.includes("SENT");
  const accountId = job.account_id;
  const emailId = await stableId("eml_", accountId + ":google_gmail:" + message.id);
  const rawKey = "mail/" + accountId + "/" + emailId + "/raw.eml";
  await env.COMMUNICATIONS.put(rawKey, rawBytes, { httpMetadata: { contentType: "message/rfc822" } });
  return persistCanonicalEmail(env, {
    accountId, address, provider: "google_gmail", externalMessageId: message.id,
    providerThreadId: message.threadId, rawStorageKey: rawKey,
    from: parsed.from, to: parsed.to, cc: parsed.cc, bcc: parsed.bcc,
    subject: parsed.subject, html: parsed.html, text: parsed.text,
    headers: parsed.headers || {}, inReplyTo: parsed.inReplyTo, references: parsed.references, rfcMessageId: parsed.messageId,
    attachments: parsed.attachments || [],
    receivedAt: message.internalDate ? new Date(Number(message.internalDate)).toISOString() : parsed.date,
    direction: sent ? "outbound" : "inbound", status: sent ? "sent" : "received",
    isRead: !labels.includes("UNREAD"), isStarred: labels.includes("STARRED"),
    isArchived: !sent && !labels.includes("INBOX"), labels,
    source: "google_gmail.history_sync",
    metadata: { gmailThreadId: message.threadId || null, gmailHistoryId: message.historyId || null },
  });
}

async function dispatchGmailSync(env, job, dependencies = {}, now = () => Math.floor(Date.now() / 1000)) {
  const addressId = clean(job.payload?.email_address_id);
  const state = await env.DB.prepare(
    "SELECT * FROM agentsam_email_sync_state WHERE account_id=? AND email_address_id=? AND provider='google_gmail' LIMIT 1",
  ).bind(job.account_id, addressId).first();
  const address = await env.DB.prepare(
    "SELECT * FROM email_addresses WHERE id=? AND account_id=? AND provider='google_gmail' AND status='active' LIMIT 1",
  ).bind(addressId, job.account_id).first();
  if (!state || !address) throw Object.assign(new Error("gmail_sync_mailbox_not_found"), { code: "gmail_sync_mailbox_not_found" });
  const owner = clean(state.oauth_owner_user_id || job.payload?.oauth_owner_user_id);
  const accountIdentifier = clean(address.provider_connection_ref || address.address);
  const getToken = dependencies.getGmailAccessToken || getGmailAccessToken;
  const fetchImpl = dependencies.fetchImpl || fetch;
  const token = await getToken(env, owner, accountIdentifier);
  const nowValue = now();
  const nextPage = async (updated) => {
    await env.DB.prepare(
      "UPDATE agentsam_email_sync_state SET sync_mode=?,history_id=?,history_page_token=?,full_page_token=?," +
      "next_sync_at_unix=?,last_sync_at_unix=?,last_error_code=NULL,consecutive_failures=0,updated_at_unix=? WHERE id=? AND account_id=?",
    ).bind(updated.sync_mode, updated.history_id, updated.history_page_token || null, updated.full_page_token || null,
      nowValue + 60, nowValue, nowValue, state.id, job.account_id).run();
    if (updated.has_more) {
      const refreshed = { ...state, ...updated };
      await enqueueGmailSyncJob(env, refreshed);
    }
  };

  let mode = state.sync_mode || "full";
  let historyId = state.history_id || "";
  if (mode === "full") {
    if (!historyId) {
      const profile = await gmailApiJson("https://gmail.googleapis.com/gmail/v1/users/me/profile", token, fetchImpl);
      historyId = clean(profile.historyId);
      if (!historyId) throw Object.assign(new Error("gmail_profile_history_id_missing"), { code: "gmail_profile_history_id_missing", retryable: true });
    }
    const listUrl = new URL("https://gmail.googleapis.com/gmail/v1/users/me/messages");
    listUrl.searchParams.set("maxResults", "50");
    if (state.full_page_token) listUrl.searchParams.set("pageToken", state.full_page_token);
    const listed = await gmailApiJson(listUrl.toString(), token, fetchImpl);
    for (const item of listed.messages || []) {
      const messageUrl = new URL("https://gmail.googleapis.com/gmail/v1/users/me/messages/" + encodeURIComponent(item.id));
      messageUrl.searchParams.set("format", "raw");
      try {
        const message = await gmailApiJson(messageUrl.toString(), token, fetchImpl);
        await ingestGmailMessage(env, job, address, message);
      } catch (error) {
        if (error?.status === 404) continue;
        throw error;
      }
    }
    await nextPage({
      sync_mode: listed.nextPageToken ? "full" : "history",
      history_id: historyId,
      full_page_token: listed.nextPageToken || null,
      history_page_token: null,
      has_more: Boolean(listed.nextPageToken),
    });
    return { ok: true, mode: "full", imported: (listed.messages || []).length, has_more: Boolean(listed.nextPageToken), history_id: historyId };
  }

  const historyUrl = new URL("https://gmail.googleapis.com/gmail/v1/users/me/history");
  historyUrl.searchParams.set("startHistoryId", historyId);
  historyUrl.searchParams.set("maxResults", "100");
  for (const type of ["messageAdded", "labelAdded", "labelRemoved", "messageDeleted"]) historyUrl.searchParams.append("historyTypes", type);
  if (state.history_page_token) historyUrl.searchParams.set("pageToken", state.history_page_token);
  let history;
  try {
    history = await gmailApiJson(historyUrl.toString(), token, fetchImpl);
  } catch (error) {
    if (error?.status !== 404) throw error;
    const profile = await gmailApiJson("https://gmail.googleapis.com/gmail/v1/users/me/profile", token, fetchImpl);
    const resetId = clean(profile.historyId);
    await nextPage({ sync_mode: "full", history_id: resetId, full_page_token: null, history_page_token: null, has_more: true });
    return { ok: true, mode: "history_reset", history_id: resetId };
  }

  const changed = new Set();
  const deleted = new Set();
  for (const item of history.history || []) {
    for (const change of item.messagesAdded || []) if (change.message?.id) changed.add(change.message.id);
    for (const change of item.labelsAdded || []) if (change.message?.id) changed.add(change.message.id);
    for (const change of item.labelsRemoved || []) if (change.message?.id) changed.add(change.message.id);
    for (const change of item.messagesDeleted || []) if (change.message?.id) deleted.add(change.message.id);
  }
  for (const id of changed) {
    const messageUrl = new URL("https://gmail.googleapis.com/gmail/v1/users/me/messages/" + encodeURIComponent(id));
    messageUrl.searchParams.set("format", "raw");
    try {
      const message = await gmailApiJson(messageUrl.toString(), token, fetchImpl);
      await ingestGmailMessage(env, job, address, message);
    } catch (error) {
      if (error?.status === 404) continue;
      throw error;
    }
  }
  for (const id of deleted) {
    const row = await env.DB.prepare(
      "SELECT id,metadata FROM email_logs WHERE account_id=? AND provider='google_gmail' AND external_message_id=? LIMIT 1",
    ).bind(job.account_id, id).first();
    if (row) {
      const metadata = { ...parseJson(row.metadata), gmailDeletedAt: new Date().toISOString() };
      await env.DB.prepare("UPDATE email_logs SET is_archived=1,metadata=?,updated_at=? WHERE id=? AND account_id=?")
        .bind(JSON.stringify(metadata), new Date().toISOString(), row.id, job.account_id).run();
    }
  }
  await nextPage({
    sync_mode: "history",
    history_id: history.nextPageToken ? historyId : (clean(history.historyId) || historyId),
    history_page_token: history.nextPageToken || null,
    full_page_token: null,
    has_more: Boolean(history.nextPageToken),
  });
  return { ok: true, mode: "history", changed: changed.size, deleted: deleted.size, has_more: Boolean(history.nextPageToken) };
}

async function dispatchResendStatus(env, job) {
  const key = clean(job.payload?.raw_storage_key);
  const object = await env.COMMUNICATIONS?.get(key);
  if (!object) throw Object.assign(new Error("resend_status_payload_missing"), { code: "resend_status_payload_missing", retryable: true });
  const event = await object.json();
  const eventType = clean(event.type);
  const data = event.data || {};
  const statusMap = {
    "email.sent": "sent", "email.delivered": "delivered", "email.delivery_delayed": "delayed",
    "email.bounced": "bounced", "email.complained": "complained", "email.failed": "failed",
    "email.opened": "opened", "email.clicked": "clicked",
  };
  const status = statusMap[eventType];
  if (!status) return { ignored: true };
  const emailId = clean(job.payload?.email_id);
  const row = await env.DB.prepare("SELECT * FROM email_logs WHERE id=? AND account_id=? AND provider='resend' LIMIT 1")
    .bind(emailId, job.account_id).first();
  if (!row) return { unmatched: true };
  const metadata = parseJson(row.metadata);
  const occurredAt = clean(event.created_at || data.created_at) || new Date().toISOString();
  const newer = !metadata.resendStatusEventAt || occurredAt >= metadata.resendStatusEventAt;
  if (newer) {
    await env.DB.prepare("UPDATE email_logs SET status=?,metadata=?,updated_at=? WHERE id=? AND account_id=?")
      .bind(status, JSON.stringify({ ...metadata, resendStatusEventAt: occurredAt, resendStatusEventType: eventType }),
        new Date().toISOString(), emailId, job.account_id).run();
  }
  await recordEmailEvent(env.DB, {
    accountId: job.account_id, emailId, provider: "resend", eventType,
    externalEventId: clean(job.payload?.provider_event_id), recipient: addressValue(data.to),
    metadata: { providerEventId: job.payload?.provider_event_id || null, occurredAt, status },
  });
  await emitOutboundWebhookEvent(env, {
    accountId: job.account_id, eventType, eventId: clean(job.payload?.provider_event_id) || emailId,
    payload: { type: eventType, emailId, status, provider: "resend", occurredAt },
  });
  return { ok: true, email_id: emailId, status, updated: newer };
}

// Hook entry: anything (an agent, a lifecycle event, a schedule) can queue a template send.
export async function enqueueTemplatedEmail(env, accountId, { actorId, addressId, to, templateId, data = {}, threadId = null, idempotencyKey = null }) {
  return enqueueCommunicationJob(env, accountId, "communications.email.template",
    idempotencyKey || "communications.email.template:" + uuid(""),
    { actor_id: actorId, address_id: addressId, to, template_id: templateId, data, thread_id: threadId });
}
async function dispatchTemplateMail(env, job) {
  const p = job.payload || {};
  const out = await composeMailMessage(env, job.account_id, p.actor_id,
    { addressId: p.address_id, to: p.to, templateId: p.template_id, data: p.data, threadId: p.thread_id || undefined }, null);
  if (out.status >= 300) {
    const code = out.body?.error || "template_mail_failed";
    throw Object.assign(new Error(code), { code, retryable: out.status >= 500 });
  }
  return { email_id: out.body.message.id };
}
async function dispatchCommunicationsJob(env, job, dependencies = {}, nowFn = () => Math.floor(Date.now() / 1000)) {
  if (job.kind === "communications.email.send") return dispatchMailSend(env, job, dependencies);
  if (job.kind === "communications.email.template") return dispatchTemplateMail(env, job);
  if (job.kind === "communications.email.ingest") return dispatchMailIngest(env, job, dependencies);
  if (job.kind === "communications.email.resend_status") return dispatchResendStatus(env, job);
  if (job.kind === "communications.email.gmail_sync") return dispatchGmailSync(env, job, dependencies, nowFn);
  throw Object.assign(new Error("communications_job_kind_unsupported"), { code: "communications_job_kind_unsupported" });
}

export async function drainCommunicationsQueue(env, {
  limit = 20,
  nowFn = () => Math.floor(Date.now() / 1000),
  dependencies = {},
} = {}) {
  if (!env?.DB?.prepare) return { ok: false, reason: "database_unavailable", claimed: 0, completed: 0, failed: 0, retried: 0 };
  const queue = makeQueue(env.DB, env);
  const adapter = queue.adapter;
  const physical = resolvePhysicalQueue(queue.topology, "communications");
  const jobs = await adapter.pull(physical, limit, {
    now: nowFn(), logical_queue: "communications", owner: "agentsam-communications", ttl_seconds: 60,
  });
  const summary = { ok: true, claimed: jobs.length, completed: 0, failed: 0, retried: 0 };
  for (const job of jobs) {
    try {
      await dispatchCommunicationsJob(env, job, dependencies, nowFn);
      await adapter.ack(job, { status: "completed", result: { kind: job.kind, email_id: job.payload?.email_id || null }, now: nowFn() });
      summary.completed++;
    } catch (error) {
      const attempt = Number(job.attempt || 0) + 1;
      const max = Math.max(1, Number(job.retry?.max_attempts) || 5);
      if (job.kind === "communications.email.gmail_sync") {
        await env.DB.prepare(
          "UPDATE agentsam_email_sync_state SET last_error_code=?,consecutive_failures=consecutive_failures+1," +
          "next_sync_at_unix=?,updated_at_unix=? WHERE account_id=? AND email_address_id=? AND provider='google_gmail'",
        ).bind(error?.code || "gmail_sync_failed", nowFn() + (error?.retryable ? 60 : 300), nowFn(),
          job.account_id, job.payload?.email_address_id).run().catch(() => {});
      }
      if (error?.retryable && attempt < max) {
        const availableAt = nowFn() + Math.ceil(computeRetryDelayMs(job.retry, attempt) / 1000);
        await adapter.retry(job, { attempt, available_at: availableAt, error, now: nowFn(), status: "retry_scheduled" });
        if (job.kind === "communications.email.send") {
          await env.DB.prepare("UPDATE email_logs SET status='queued',updated_at=? WHERE id=? AND account_id=? AND status<>'unknown'")
            .bind(new Date().toISOString(), job.payload?.email_id, job.account_id).run();
        }
        summary.retried++;
      } else {
        if (job.kind === "communications.email.send" &&
            !["provider_transport_failed", "gmail_delivery_outcome_unknown"].includes(error?.code)) {
          await env.DB.prepare("UPDATE email_logs SET status=CASE WHEN status='queued' THEN 'failed' ELSE status END,updated_at=? WHERE id=? AND account_id=?")
            .bind(new Date().toISOString(), job.payload?.email_id, job.account_id).run();
        }
        await queue.deadLetter(job, error, { attempt });
        await adapter.ack(job, { status: "failed", error: { code: error?.code || "communications_delivery_failed", message: String(error?.message || error) }, now: nowFn() });
        summary.failed++;
      }
    }
  }
  return summary;
}

export async function handleResendInboundWebhook(request, env, ctx = null, dependencies = {}) {
  return handleResendWebhook(request, env, ctx, "inbound", dependencies);
}

export async function handleResendOutboundWebhook(request, env, ctx = null, dependencies = {}) {
  return handleResendWebhook(request, env, ctx, "outbound", dependencies);
}

async function handleResendWebhook(request, env, ctx, channel, dependencies = {}) {
  if (request.method !== "POST") return reply({ ok: false, error: "method_not_allowed" }, 405);
  if (!env?.DB?.prepare || !env.COMMUNICATIONS?.put) return reply({ ok: false, error: "communications_storage_unavailable" }, 503);
  const raw = await request.text();
  if (raw.length > 512 * 1024) return reply({ ok: false, error: "resend_webhook_payload_too_large" }, 413);
  let preview;
  try { preview = JSON.parse(raw); }
  catch { return reply({ ok: false, error: "invalid_json" }, 400); }
  const previewData = preview?.data || {};
  const externalId = clean(previewData.email_id || previewData.id);
  if (!externalId) return reply({ ok: false, error: "resend_email_id_missing" }, 400);
  const recipients = channel === "inbound" ? addressList(previewData.to || previewData.received_for) : [];
  if (channel === "inbound" && !recipients.length) return reply({ ok: false, error: "resend_recipient_missing" }, 400);
  const ownerMatches = channel === "inbound"
    ? await env.DB.prepare(
      "SELECT DISTINCT account_id FROM email_addresses WHERE lower(address) IN (" + recipients.map(() => "?").join(",") + ") AND account_id IS NOT NULL",
    ).bind(...recipients.map(value => value.toLowerCase())).all()
    : await env.DB.prepare(
      "SELECT DISTINCT account_id FROM email_logs WHERE provider='resend' AND external_message_id=? AND account_id IS NOT NULL",
    ).bind(externalId).all();
  const owners = [...new Set((ownerMatches.results || []).map(row => clean(row.account_id)).filter(Boolean))];
  if (owners.length > 1) return reply({ ok: false, error: "resend_webhook_account_ambiguous" }, 409);
  if (owners.length !== 1) return reply({ ok: false, error: "resend_webhook_account_unresolved" }, 404);
  const accountId = owners[0];
  let secret;
  try {
    const resolveWebhookSecret = dependencies.resolveWebhookSecret || resolveResendWebhookSecret;
    secret = (await resolveWebhookSecret(env, accountId, channel)).secret;
  } catch (error) {
    return reply({ ok: false, error: error?.code || "resend_webhook_secret_unconfigured" }, 503);
  }
  let event;
  try {
    event = await verifyResendWebhookPayload(raw, request.headers, secret);
  } catch (error) {
    return reply({ ok: false, error: "resend_webhook_signature_invalid" }, 401);
  }
  const eventType = clean(event?.type);
  const data = event?.data || {};
  const providerEventId = clean(request.headers.get("svix-id") || event?.id);
  if (channel === "inbound") {
    if (eventType !== "email.received") return reply({ ok: true, ignored: true, type: eventType });
    if (!externalId) return reply({ ok: false, error: "resend_email_id_missing" }, 400);
    const recipients = addressList(data.to || data.received_for);
    if (!recipients.length) {
      await quarantineEmailIngress(env, { provider: "resend", recipient: "", sender: addressValue(data.from),
        externalMessageId: externalId, raw, contentType: "application/json", reason: "recipient_missing", metadata: { eventType } });
      return reply({ ok: true, quarantined: true }, 202);
    }
    const placeholders = recipients.map(() => "?").join(",");
    const matches = await env.DB.prepare(
      "SELECT ea.id,ea.account_id,ea.address,dp.id AS domain_provider_id FROM email_addresses ea " +
      "LEFT JOIN email_domain_providers dp ON dp.id=ea.email_domain_provider_id " +
      "WHERE ea.account_id=? AND lower(ea.address) IN (" + placeholders + ") AND ea.status='active' " +
      "AND lower(COALESCE(ea.provider,dp.provider,''))='resend' " +
      "AND COALESCE(dp.can_receive,1)=1 AND COALESCE(dp.verification_status,'verified')='verified' " +
      "AND COALESCE(dp.status,'active')='active'",
    ).bind(accountId,...recipients.map(value => value.toLowerCase())).all();
    const rows = matches.results || [];
    const owners = [...new Set(rows.map(row => row.account_id).filter(Boolean))];
    if (owners.length !== 1 || owners[0] !== accountId || !rows.length) {
      await quarantineEmailIngress(env, { provider: "resend", recipient: recipients.join(","),
        sender: addressValue(data.from), externalMessageId: externalId, raw, contentType: "application/json",
        reason: owners.length > 1 ? "recipient_owner_ambiguous" : "recipient_not_registered", metadata: { eventType } });
      return reply({ ok: true, quarantined: true }, 202);
    }
    const address = rows[0];
    const duplicate = await env.DB.prepare(
      "SELECT id,thread_id FROM email_logs WHERE account_id=? AND provider='resend' AND external_message_id=? LIMIT 1",
    ).bind(accountId, externalId).first();
    if (duplicate) return reply({ ok: true, duplicate: true, email_id: duplicate.id });
    const emailId = await stableId("eml_", accountId + ":resend:" + externalId);
    const rawKey = "mail/" + accountId + "/" + emailId + "/provider-event.json";
    await env.COMMUNICATIONS.put(rawKey, raw, { httpMetadata: { contentType: "application/json" } });
    const key = "communications.email.ingest:resend:" + externalId;
    const queued = await enqueueCommunicationJob(env, accountId, "communications.email.ingest", key, {
      provider: "resend", email_address_id: address.id, external_message_id: externalId,
      resend_email_id: externalId, raw_storage_key: rawKey, recipient: address.address,
    });
    if (ctx?.waitUntil) ctx.waitUntil(drainCommunicationsQueue(env));
    return reply({ ok: true, queued: true, duplicate: Boolean(queued.publish_receipt?.deduplicated), email_id: emailId }, 202);
  }

  if (!["email.sent","email.delivered","email.delivery_delayed","email.bounced","email.complained","email.failed","email.opened","email.clicked"].includes(eventType)) {
    return reply({ ok: true, ignored: true, type: eventType });
  }
  if (!externalId) return reply({ ok: false, error: "resend_email_id_missing" }, 400);
  const matches = await env.DB.prepare(
    "SELECT id,account_id FROM email_logs WHERE account_id=? AND provider='resend' AND external_message_id=? LIMIT 2",
  ).bind(accountId,externalId).all();
  const rows = matches.results || [];
  if (!rows.length) return reply({ ok: true, unmatched: true, provider_message_id: externalId });
  if (rows.length > 1) return reply({ ok: false, error: "resend_message_owner_ambiguous" }, 409);
  const row = rows[0];
  const safeEventKey = await stableId("evt_", providerEventId || externalId);
  const rawKey = "mail/" + row.account_id + "/" + row.id + "/provider-events/" + safeEventKey + ".json";
  await env.COMMUNICATIONS.put(rawKey, raw, { httpMetadata: { contentType: "application/json" } });
  const key = "communications.email.resend_status:" + (providerEventId || externalId);
  const queued = await enqueueCommunicationJob(env, row.account_id, "communications.email.resend_status", key, {
    email_id: row.id, provider_event_id: providerEventId, raw_storage_key: rawKey,
  });
  if (ctx?.waitUntil) ctx.waitUntil(drainCommunicationsQueue(env));
  return reply({ ok: true, queued: true, duplicate: Boolean(queued.publish_receipt?.deduplicated), email_id: row.id }, 202);
}

export async function handleCloudflareInboundEmail(message, env, ctx = null) {
  if (!env?.DB?.prepare || !env.COMMUNICATIONS?.put) {
    throw Object.assign(new Error("communications_storage_unavailable"), { code: "communications_storage_unavailable" });
  }
  const recipient = clean(message?.to).toLowerCase();
  const sender = clean(message?.from).toLowerCase();
  const raw = new Uint8Array(await new Response(message.raw).arrayBuffer());
  const headers = message.headers instanceof Headers ? message.headers : new Headers(message.headers || {});
  const externalId = clean(headers.get("message-id")) || await stableId("raw_", raw);
  const address = await env.DB.prepare(
    "SELECT ea.*,dp.id AS domain_provider_id,dp.can_receive,dp.verification_status,dp.status AS provider_status " +
    "FROM email_addresses ea JOIN email_domain_providers dp ON dp.domain_id=ea.domain_id AND dp.account_id=ea.account_id AND dp.provider='cloudflare' " +
    "WHERE lower(ea.address)=? AND ea.status='active' " +
    "AND dp.can_receive=1 AND dp.verification_status='verified' AND dp.status='active' LIMIT 1",
  ).bind(recipient).first();
  if (!address?.account_id) {
    const quarantined = await quarantineEmailIngress(env, {
      provider: "cloudflare", recipient, sender, externalMessageId: externalId,
      raw, contentType: "message/rfc822", reason: "recipient_not_registered",
      metadata: { subject: headers.get("subject") || null },
    });
    return { ok: false, quarantined: true, id: quarantined.id };
  }
  const duplicate = await env.DB.prepare(
    "SELECT id,thread_id FROM email_logs WHERE account_id=? AND provider='cloudflare' AND external_message_id=? LIMIT 1",
  ).bind(address.account_id, externalId).first();
  if (duplicate) return { ok: true, duplicate: true, emailId: duplicate.id, threadId: duplicate.thread_id };
  const emailId = await stableId("eml_", address.account_id + ":cloudflare:" + externalId);
  const rawKey = "mail/" + address.account_id + "/" + emailId + "/raw.eml";
  await env.COMMUNICATIONS.put(rawKey, raw, { httpMetadata: { contentType: "message/rfc822" } });
  const queued = await enqueueCommunicationJob(env, address.account_id, "communications.email.ingest",
    "communications.email.ingest:cloudflare:" + externalId, {
      provider: "cloudflare", email_address_id: address.id, external_message_id: externalId,
      raw_storage_key: rawKey, recipient, sender,
    });
  if (ctx?.waitUntil) ctx.waitUntil(drainCommunicationsQueue(env));
  return { ok: true, queued: true, duplicate: Boolean(queued.publish_receipt?.deduplicated), emailId };
}
