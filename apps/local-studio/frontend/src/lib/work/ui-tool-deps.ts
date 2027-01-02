import { readChatAttachment, readChatAttachmentRange, type ChatAttachmentReference } from "@/lib/content/chat-images";
import { openChatAttachment } from "./open-attachment";
import { useWorkStore } from "./store";
import type { UiToolDeps } from "./ui-tool-runtime.ts";

/** Binds viewer tools to the live Work store and account-scoped attachment storage. */
export function createViewerToolDeps(attachments: ChatAttachmentReference[], accountId: string): UiToolDeps<ChatAttachmentReference> {
  return {
    attachments,
    async readAttachment(ref) { return new Uint8Array(await (await readChatAttachment(ref, accountId)).arrayBuffer()); },
    readAttachmentRange(ref,offset,limit) { return readChatAttachmentRange(ref,accountId,offset,limit); },
    openAttachment: (ref, entry) => openChatAttachment(ref, ref.name, entry),
    projectFiles() {
      const state = useWorkStore.getState();
      return (state.projects.find(project => project.id === state.activeProjectId)?.files ?? []).map(file => ({ id: file.id, path: file.path }));
    },
    openProjectFile(file) {
      const store = useWorkStore.getState();
      const tabId = store.openSideTab("files", { title: file.path, fileId: file.id, ephemeral: false, attachedResource: null });
      store.setSideOpen(true);
      const after = useWorkStore.getState();
      return { tabId, verified: after.sideOpen && after.sideTabs.some(tab => tab.id === tabId && tab.fileId === file.id) };
    },
  };
}
