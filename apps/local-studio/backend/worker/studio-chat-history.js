/**
 * Account-wide chat history projection and metadata controls.
 * The AgentSam chat runtime owns session creation and transcript writes. This
 * route reads owner-scoped D1 rows and AgentSam's own R2 transcript objects.
 */
import {
  createChatSession,
  getChatSession,
  listChatSessions,
  updateChatSession,
} from "@inneranimalmedia/agentsam-cms/chat-storage";
import { readAgentSamChatTranscript, writeAgentSamChatTranscript } from "./studio-chat-transcript.js";

const ID = /^[a-zA-Z0-9_-]{1,128}$/;
const CHAT_PATH = /^\/api\/studio\/chats(?:\/([a-zA-Z0-9_-]+)(?:\/(messages))?)?$/;

const json = (value, status = 200) => Response.json(value, {
  status, headers: { "cache-control": "private, no-store", "x-content-type-options": "nosniff" },
});
const clamp = (value, fallback, max) => Math.max(0, Math.min(max,
  Number.isFinite(Number(value)) ? Math.trunc(Number(value)) : fallback));
const clean = (value, max = 160) => String(value ?? "").trim().slice(0, max);

async function authorizedProject(db, accountId, id) {
  if (!id) return true;
  return Boolean(await db.prepare(
    "SELECT id FROM projects WHERE id = ? AND account_id = ? LIMIT 1"
  ).bind(id, accountId).first());
}

/** No non-owned chat, provider secret, or raw R2 key ever reaches the UI. */
export async function handleStudioChatHistory(request, env, accountId) {
  if (!accountId) return json({ error: "unauthorized" }, 401);
  if (!env?.DB?.prepare) return json({ error: "chats_unavailable" }, 503);
  const url = new URL(request.url);
  const match = CHAT_PATH.exec(url.pathname);
  if (!match) return json({ error: "not_found" }, 404);
  const method = request.method.toUpperCase();
  const id = match[1] || null;
  const isMessages = match[2] === "messages";

  try {
    if (!id && method === "GET") {
      const limit = Math.max(1, clamp(url.searchParams.get("limit"), 50, 100));
      const offset = clamp(url.searchParams.get("offset"), 0, 10000);
      const state = ["active", "archived", "trashed"].includes(url.searchParams.get("status"))
        ? url.searchParams.get("status") : "active";
      const sessionKind = ["chat", "side_chat", "subagent"].includes(url.searchParams.get("kind"))
        ? url.searchParams.get("kind") : "chat";
      const query = clean(url.searchParams.get("q"), 100);
      const since = clamp(url.searchParams.get("since"), 0, 9999999999);
      const rows = await listChatSessions(env.DB, accountId, {
        state,
        sessionKind,
        durableOnly: true,
        query,
        since,
        sort: url.searchParams.get("sort") === "oldest" ? "oldest" : "newest",
        limit: limit + 1,
        offset,
      });
      const visible = rows.slice(0, limit).map(({ r2MessagesKey, ...row }) => ({
        ...row,
        pinned: Boolean(row.pinned),
        origin: r2MessagesKey?.includes("/studio/chats/") ? "studio" : "account",
      }));
      return json({ chats: visible, hasMore: rows.length > limit, nextOffset: offset + visible.length });
    }

    // Session creation belongs to the authenticated AgentSam chat runtime.
    if (!id && method === "POST") return json({ error: "use_agentsam_chat_runtime" }, 405);
    if (!id || !ID.test(id)) return json({ error: "invalid_chat_id" }, 400);

    if (isMessages && method === "PUT") {
      let body = {};
      try { body = await request.json(); }
      catch { return json({ error: "invalid_request" }, 400); }
      if (!body || typeof body !== "object" || Array.isArray(body) || !Array.isArray(body.messages)) {
        return json({ error: "chat_messages_required" }, 400);
      }
      const sessionKind = ["chat", "side_chat", "subagent"].includes(body.sessionKind)
        ? body.sessionKind : "chat";
      const title = clean(body.title, 160) || "New chat";
      let row = await getChatSession(env.DB, accountId, id);
      if (!row) {
        // Never let a caller claim a conversation id already owned by another account.
        const collision = await env.DB.prepare(
          "SELECT conversation_id FROM agentsam_chat_sessions WHERE conversation_id = ? LIMIT 1"
        ).bind(id).first();
        if (collision) return json({ error: "chat_not_found" }, 404);
        const projectId = body.projectId == null ? null : clean(body.projectId, 128) || null;
        if (projectId && !await authorizedProject(env.DB, accountId, projectId)) {
          return json({ error: "project_not_found" }, 404);
        }
        let parentConversationId = clean(body.parentConversationId, 128) || null;
        if (parentConversationId && !await getChatSession(env.DB, accountId, parentConversationId)) {
          parentConversationId = null;
        }
        row = await createChatSession(env.DB, {
          conversationId: id,
          accountId,
          title,
          sessionKind,
          parentConversationId,
          projectId,
        });
      }
      if (!row || row.state === "trashed" || row.expires_at != null) {
        return json({ error: "chat_not_found" }, 404);
      }
      if (row.session_kind !== sessionKind) return json({ error: "chat_session_kind_mismatch" }, 409);
      const saved = await writeAgentSamChatTranscript(env, row, body.messages, {
        title,
        lastModelKey: body.lastModelKey,
      });
      return json({ ok: true, source: "agentsam_r2", messageCount: saved.messageCount });
    }

    const row = await getChatSession(env.DB, accountId, id);
    if (!row) return json({ error: "chat_not_found" }, 404);

    if (!isMessages && method === "GET") return json({ chat: {
      id: row.conversation_id,
      title: row.title,
      projectId: row.project_id,
      pinned: Boolean(row.is_starred),
      state: row.state,
      kind: row.session_kind,
      updatedAt: row.updated_at,
      messageCount: row.message_count,
    } });

    if (isMessages && method === "GET") {
      // Transcript authority is the AgentSam-owned R2 object referenced by the
      // account-scoped D1 session row. No InnerAnimalMedia service or cookie
      // forwarding is involved in transcript reads.
      const messages = await readAgentSamChatTranscript(env, row);
      if (messages.length) return json({ messages, source: "archive" });
      return json({ messages: [], source: "unavailable", recoverable: true });
    }

    if (isMessages) return json({ error: "method_not_allowed" }, 405);
    if (method === "PATCH" || method === "DELETE") {
      let patch = {};
      if (method === "PATCH") {
        try { patch = await request.json(); }
        catch { return json({ error: "invalid_request" }, 400); }
      } else patch = { state: "trashed" };

      const permitted = ["title", "pinned", "state", "projectId"];
      if (!patch || typeof patch !== "object" || Array.isArray(patch) ||
        Object.keys(patch).some((key) => !permitted.includes(key))) {
        return json({ error: "invalid_change" }, 400);
      }
      if (Object.hasOwn(patch, "projectId")) {
        const projectId = patch.projectId == null ? null : clean(patch.projectId, 128);
        if (projectId && !await authorizedProject(env.DB, accountId, projectId)) {
          return json({ error: "project_not_found" }, 404);
        }
        patch = { ...patch, projectId };
      }
      if (Object.hasOwn(patch, "title") && !clean(patch.title)) return json({ error: "title_required" }, 400);
      if (Object.hasOwn(patch, "state") && !["active", "archived", "trashed"].includes(patch.state)) {
        return json({ error: "invalid_state" }, 400);
      }
      const updated = await updateChatSession(env.DB, accountId, id, patch);
      if (!updated) return json({ error: "chat_not_found" }, 404);
      return json({ ok: true });
    }
    return json({ error: "method_not_allowed" }, 405);
  } catch (error) {
    if (error instanceof TypeError && /^chat_/.test(String(error.message || ""))) {
      return json({ error: String(error.message) }, 400);
    }
    console.error("studio_chat_history_failed", method, url.pathname, String(error?.name || "error"));
    return json({ error: "chats_unavailable" }, 503);
  }
}
