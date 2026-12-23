/** One authenticated, account-owned session identity across the SDK and IAM. */
import { offlineFetch } from "@/lib/offline/sync";
export type AccountChat = {
  id: string;
  title: string;
  projectId: string | null;
  workspaceId: string | null;
  pinned: boolean;
  updatedAt: number; // Unix seconds from D1
  createdAt: number;
  messageCount: number;
  artifactCount: number;
  lastTurnStatus: string | null;
  state: "active" | "archived" | "trashed";
  kind: "chat" | "side_chat" | "subagent";
  origin: "studio" | "account";
};
export type AccountChatsPage = { chats: AccountChat[]; hasMore: boolean; nextOffset: number };

async function parse<T>(response: Response): Promise<T> {
  if (!response.ok) throw new Error(response.status === 401 ? "Sign in to load your chats." : "We couldn't finish that. Please try again.");
  return response.json() as Promise<T>;
}
export function listAccountChats(options: {
  q?: string; status?: string; kind?: string; sort?: string; since?: number;
  limit?: number; offset?: number;
} = {}, signal?: AbortSignal): Promise<AccountChatsPage> {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(options)) if (value !== undefined && value !== "") query.set(key, String(value));
  return offlineFetch("/api/studio/chats?" + query, { credentials: "same-origin", signal }).then(parse<AccountChatsPage>);
}
export function patchAccountChat(id: string, changes: Partial<Pick<AccountChat, "title" | "pinned" | "state" | "projectId">>) {
  return offlineFetch("/api/studio/chats/" + encodeURIComponent(id), {
    method: "PATCH", credentials: "same-origin", headers: { "content-type": "application/json" },
    body: JSON.stringify(changes),
  }).then(parse<{ok:boolean}>);
}
/** Update a persisted chat when present; an unsaved local draft is linked on its first transcript write. */
export async function patchAccountChatIfPresent(
  id: string,
  changes: Partial<Pick<AccountChat, "title" | "pinned" | "state" | "projectId">>,
): Promise<boolean> {
  const response = await offlineFetch("/api/studio/chats/" + encodeURIComponent(id), {
    method: "PATCH",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(changes),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { error?: string } | null;
    if (response.status === 404 && payload?.error === "chat_not_found") return false;
    throw new Error(response.status === 401
      ? "Sign in to update this conversation."
      : "We couldn't finish that. Please try again.");
  }
  return true;
}
export function trashAccountChat(id: string) {
  return offlineFetch("/api/studio/chats/" + encodeURIComponent(id), {
    method: "DELETE", credentials: "same-origin",
  }).then(parse<{ok:boolean}>);
}
export type AccountChatMessage = { id?: string; role?: string; content?: string; ts?: string; createdAt?: number; status?: string };
export function loadAccountMessages(id: string, signal?: AbortSignal) {
  return offlineFetch("/api/studio/chats/" + encodeURIComponent(id) + "/messages", {
    credentials: "same-origin", signal,
  }).then(parse<{messages:AccountChatMessage[];source:string;recoverable?:boolean}>);
}


export type AccountChatTranscriptMessage = {
  id: string;
  role: string;
  content: string;
  createdAt: number;
  name?: string;
  modelId?: string;
  metadata?: Record<string, unknown>;
};

const transcriptWrites = new Map<string, Promise<boolean>>();

/** Persist Work transcripts in order to Local Studio's account-owned D1/R2 store. */
export function saveAccountChatTranscript(
  id: string,
  title: string,
  messages: AccountChatTranscriptMessage[],
  options: { sessionKind?: "chat" | "side_chat" | "subagent"; parentConversationId?: string | null; lastModelKey?: string | null; projectId?: string | null } = {},
): Promise<boolean> {
  if (!id || !Array.isArray(messages) || !messages.length) return Promise.resolve(false);
  const previous = transcriptWrites.get(id) || Promise.resolve(true);
  const next = previous.catch(() => false).then(async () => {
    const response = await offlineFetch("/api/studio/chats/" + encodeURIComponent(id) + "/messages", {
      method: "PUT",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title,
        messages,
        sessionKind: options.sessionKind || "chat",
        parentConversationId: options.parentConversationId || null,
        lastModelKey: options.lastModelKey || null,
        projectId: options.projectId ?? null,
      }),
    });
    return response.ok && response.status !== 401;
  });
  transcriptWrites.set(id, next);
  const cleanup = () => {
    if (transcriptWrites.get(id) === next) transcriptWrites.delete(id);
  };
  void next.then(cleanup, cleanup);
  return next;
}
