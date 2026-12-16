import type { ChatAttachmentReference } from "@/lib/content/chat-images";
import { documentPreviewFormat } from "./document-preview";
import { useWorkStore } from "./store";

/** A chat resource retains its original provider identity when opened in Files. */
export function openChatAttachment(ref: ChatAttachmentReference, title = ref.name, entry?: string): { tabId: string; verified: boolean } {
  const store = useWorkStore.getState();
  const reader = ref.kind === "file" && !entry && documentPreviewFormat(ref.name, ref.mimeType);
  if (reader) store.setSideFocused(false);
  const tabId = store.openSideTab(reader ? "document-preview" : "files", {
    title, fileId: null, ephemeral: false,
    attachedResource: { source: ref.source, name: ref.name, mimeType: ref.mimeType, size: ref.size, kind: ref.kind, ...(entry ? { entry } : {}) },
  });
  store.setSideOpen(true);
  const after = useWorkStore.getState();
  // Report what the store now says, not what we intended.
  const verified = after.sideOpen && after.sideTabs.some(tab => tab.id === tabId && tab.attachedResource?.name === ref.name);
  return { tabId, verified };
}
