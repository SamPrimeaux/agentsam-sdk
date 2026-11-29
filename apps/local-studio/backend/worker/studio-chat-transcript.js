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
  if (!CONVERSATION_ID.test(conversationId) || typeof bucket?.get !== "function") return [];

  let canonicalKey;
  try { canonicalKey = chatSessionR2Keys(conversationId).messages; }
  catch { return []; }

  // The authenticated D1 session row is the authority for the object key.
  // Preserve existing prefixes/legacy key layouts; a session can be moved or
  // rewritten within the same R2 bucket without changing its conversation ID.
  const storedKey = String(session?.r2_messages_key || canonicalKey).trim();
  if (!storedKey || storedKey.startsWith("/") || storedKey.includes("..") || storedKey.includes("\\")) return [];

  try {
    const object = await bucket.get(storedKey);
    if (!object) return [];
    return parseTranscript(await object.text());
  } catch {
    return [];
  }
}
