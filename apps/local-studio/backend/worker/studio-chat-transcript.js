import { chatSessionR2Keys } from "@inneranimalmedia/agentsam-cms/chat-storage";

const MAX_TRANSCRIPT_MESSAGES = 1000;
const CONVERSATION_ID = /^[a-zA-Z0-9_-]{1,128}$/;

function parseJsonl(contents) {
  return String(contents || "").split("\n").filter(Boolean).slice(-MAX_TRANSCRIPT_MESSAGES).flatMap((line) => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
}

function parseTranscript(contents) {
  try {
    const parsed = JSON.parse(contents);
    const messages = Array.isArray(parsed) ? parsed : parsed?.messages;
    if (Array.isArray(messages)) return messages.slice(-MAX_TRANSCRIPT_MESSAGES);
  } catch { /* canonical transcript payloads are JSONL */ }
  return parseJsonl(contents);
}

/**
 * Read only the canonical AgentSam transcript object from the platform-owned
 * WEBSITE_ASSETS bucket. User-selected R2 buckets and InnerAnimalMedia services
 * are never consulted for private chat history.
 */
export async function readAgentSamChatTranscript(env, session) {
  const conversationId = String(session?.conversation_id || "").trim();
  const bucket = env?.WEBSITE_ASSETS;
  const buckets = [...new Set([env?.ARTIFACTS, bucket].filter(Boolean))];
  if (!CONVERSATION_ID.test(conversationId) || !buckets.some((source) => typeof source.get === "function")) return [];

  let canonicalKey;
  try { canonicalKey = chatSessionR2Keys(conversationId).messages; }
  catch { return []; }

  // The authenticated D1 session row is the authority for the object key.
  // Preserve existing prefixes/legacy key layouts; a session can be moved or
  // rewritten within the same R2 bucket without changing its conversation ID.
  const storedKey = String(session?.r2_messages_key || canonicalKey).trim();
  if (!storedKey || storedKey.startsWith("/") || storedKey.includes("..") || storedKey.includes("\\")) return [];

  for (const source of buckets) {
    if (typeof source.get !== "function") continue;
    try {
      const object = await source.get(storedKey);
      if (!object) continue;
      const owner = String(object.customMetadata?.accountId || "").trim();
      const objectConversation = String(object.customMetadata?.conversationId || "").trim();
      if (owner && owner !== String(session?.account_id || "").trim()) continue;
      if (objectConversation && objectConversation !== conversationId) continue;
      return parseTranscript(await object.text());
    } catch {
      // A missing/corrupt object in one AgentSam bucket may exist in the other.
    }
  }
  return [];
}

const MAX_MESSAGE_BYTES = 500_000;
const MAX_TRANSCRIPT_BYTES = 2_000_000;

function cleanTranscriptValue(value, max = 160) {
  return String(value ?? "").trim().slice(0, max);
}

function normalizeTranscriptMessages(input) {
  if (!Array.isArray(input) || input.length > MAX_TRANSCRIPT_MESSAGES) {
    throw new TypeError("chat_messages_invalid");
  }
  const messages = [];
  let totalBytes = 0;
  for (const raw of input) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const id = cleanTranscriptValue(raw.id, 128);
    const role = cleanTranscriptValue(raw.role, 16);
    const content = typeof raw.content === "string" ? raw.content : "";
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new TypeError("chat_message_id_invalid");
    if (!["user", "assistant", "system", "tool"].includes(role)) throw new TypeError("chat_message_role_invalid");
    if (!content.trim() && role !== "tool") continue;
    const metadata = raw.metadata && typeof raw.metadata === "object" && !Array.isArray(raw.metadata)
      ? raw.metadata : undefined;
    const message = {
      id,
      role,
      content: content.slice(0, MAX_MESSAGE_BYTES),
      createdAt: Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : Date.now(),
      ...(cleanTranscriptValue(raw.name, 120) ? { name: cleanTranscriptValue(raw.name, 120) } : {}),
      ...(cleanTranscriptValue(raw.modelId, 160) ? { modelId: cleanTranscriptValue(raw.modelId, 160) } : {}),
      ...(metadata ? { metadata } : {}),
    };
    const encoded = JSON.stringify(message);
    totalBytes += new TextEncoder().encode(encoded).byteLength + 1;
    if (totalBytes > MAX_TRANSCRIPT_BYTES) throw new TypeError("chat_transcript_too_large");
    messages.push(message);
  }
  return messages;
}

/** Write transcripts to AgentSam's ARTIFACTS R2 bucket; reads also support legacy WEBSITE_ASSETS objects. */
export async function writeAgentSamChatTranscript(env, session, input, {
  title = null,
  lastModelKey = null,
  now = Math.floor(Date.now() / 1000),
} = {}) {
  const accountId = cleanTranscriptValue(session?.account_id, 160);
  const conversationId = cleanTranscriptValue(session?.conversation_id, 160);
  const key = cleanTranscriptValue(session?.r2_messages_key, 512);
  if (!accountId || !CONVERSATION_ID.test(conversationId) || !key || key.startsWith("/") || key.includes("..") || key.includes("\\")) {
    throw new TypeError("chat_session_invalid");
  }
  if (!env?.ARTIFACTS || typeof env.ARTIFACTS.put !== "function") {
    throw new Error("agentsam_chat_transcript_storage_unavailable");
  }
  const messages = normalizeTranscriptMessages(input);
  const body = messages.map((message) => JSON.stringify(message)).join("\n") + (messages.length ? "\n" : "");
  const bytes = new TextEncoder().encode(body).byteLength;
  if (bytes > MAX_TRANSCRIPT_BYTES) throw new TypeError("chat_transcript_too_large");

  await env.ARTIFACTS.put(key, body, {
    httpMetadata: { contentType: "application/x-ndjson; charset=utf-8" },
    customMetadata: { schema: "agentsam.chat-transcript.v1", accountId, conversationId },
  });

  const updated = await env.DB.prepare(`UPDATE agentsam_chat_sessions SET
      title = COALESCE(?, title), message_count = ?, storage_bytes = ?,
      updated_at = ?, last_turn_at = ?, last_model_key = COALESCE(?, last_model_key)
    WHERE conversation_id = ? AND account_id = ? AND state != 'trashed'`)
    .bind(cleanTranscriptValue(title, 160) || null, messages.length, bytes,
      Math.trunc(now), Math.trunc(now), cleanTranscriptValue(lastModelKey, 160) || null,
      conversationId, accountId)
    .run();
  const changes = Number(updated?.meta?.changes ?? updated?.changes ?? 0);
  if (!changes) throw new Error("chat_session_not_writable");
  return { messages, messageCount: messages.length, storageBytes: bytes, key };
}
