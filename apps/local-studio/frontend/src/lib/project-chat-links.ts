import type { WorkHost, WorkProjectChat, WorkProjectContextFile } from "@inneranimalmedia/agentsam-work/contracts";
import { isVisionChatImage, type ChatAttachmentReference } from "@/lib/content/chat-images";
import { listAccountChats, patchAccountChatIfPresent } from "@/lib/work/account-chats";
import { defaultRunModeForTarget, useWorkStore } from "@/lib/work/store";

/**
 * Local Studio's existing chats remain the only message authority. Linking
 * a chat to a Work project updates its metadata, never clones its messages.
 * Unsaved drafts stay local until their first transcript write creates the
 * account-owned session; persisted project associations are read from D1.
 */
function summarizeLocal(): Array<WorkProjectChat & { workProjectId?: string }> {
  return useWorkStore.getState().chats.map((chat) => ({
    id: chat.id,
    title: chat.title || "Untitled conversation",
    updatedAt: chat.updatedAt,
    messageCount: chat.messages.length,
    starred: Boolean(chat.pinned),
    workProjectId: chat.workProjectId,
  })).sort((a, b) => b.updatedAt - a.updatedAt);
}

async function summarizeAccountChats(): Promise<Array<WorkProjectChat & { workProjectId?: string }>> {
  const persisted: Array<WorkProjectChat & { workProjectId?: string }> = [];
  for (const status of ["active", "archived"]) {
    let offset = 0;
    for (let pageNumber = 0; pageNumber < 100; pageNumber += 1) {
      const page = await listAccountChats({
        status,
        kind: "chat",
        sort: "recent",
        limit: 100,
        offset,
      });
      persisted.push(...page.chats.map((chat) => ({
        id: chat.id,
        title: chat.title || "Untitled conversation",
        updatedAt: chat.updatedAt * 1000,
        messageCount: chat.messageCount,
        starred: Boolean(chat.pinned),
        workProjectId: chat.projectId || undefined,
      })));
      if (!page.hasMore || page.nextOffset <= offset) break;
      offset = page.nextOffset;
    }
  }

  const byId = new Map(persisted.map((chat) => [chat.id, chat]));
  for (const chat of summarizeLocal()) {
    if (!byId.has(chat.id)) byId.set(chat.id, chat);
  }
  return [...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt);
}

export const localStudioProjectChats: Pick<
  WorkHost, "listProjectChats" | "listAssignableChats" | "assignProjectChat" | "createProjectChat"
> = {
  async listProjectChats(projectId) {
    return (await summarizeAccountChats()).filter((chat) => chat.workProjectId === projectId);
  },
  async listAssignableChats() {
    return summarizeAccountChats();
  },
  async assignProjectChat(chatId, projectId) {
    const store = useWorkStore.getState();
    const persisted = await patchAccountChatIfPresent(chatId, { projectId });
    const local = store.chats.some((chat) => chat.id === chatId);
    if (!persisted && !local) throw new Error("studio_chat_not_found");
    if (local) store.assignChatToWorkProject(chatId, projectId);
  },
  async createProjectChat(projectId, initialMessage, contextFiles: WorkProjectContextFile[] = []) {
    const store = useWorkStore.getState();
    const runModeSource = "__project_composer__";
    const runMode = store.runModes[runModeSource] ?? defaultRunModeForTarget("chat");
    const modelSelection = { ...store.modelSelection };
    const attachments: ChatAttachmentReference[] = contextFiles.map((file) => ({
      id: file.id,
      name: file.name,
      mimeType: file.mimeType,
      size: file.size,
      kind: file.kind === "image" && isVisionChatImage({ name: file.name, type: file.mimeType, size: file.size }) ? "image" : "file",
      source: { type: "remote", attachmentId: file.source.attachmentId, accountId: file.accountId },
      lifetime: "conversation",
    }));
    const id = store.startChat();
    await patchAccountChatIfPresent(id, { projectId });
    store.assignChatToWorkProject(id, projectId);
    store.setRunMode(id, runMode);
    const message = initialMessage?.trim();
    if (message) {
      void store.send(id, "chat", message, { projectId, modelSelection, runMode, attachments });
    } else if (attachments.length) {
      store.setPendingComposerAttachments(id, attachments);
    }
    return id;
  },
};
