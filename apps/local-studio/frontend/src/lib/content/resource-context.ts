import type { ChatAttachmentReference } from './chat-attachment-custody.ts';

type Message = { role: string; content: string; attachments?: ChatAttachmentReference[] };
const MAX_REFERENCED_HISTORY = 3;
const MAX_REFERENCED_HISTORY_BYTES = 40 * 1024 * 1024;
const safeLabel = (value: string, max: number) => value.replace(/[\r\n\[\]`]/g, '_').slice(0, max);
const normalize = (value: string) => value.normalize('NFKC').toLowerCase();
function mentions(prompt: string, value: string): boolean {
  let at = prompt.indexOf(value);
  while (at >= 0) {
    const before = at ? prompt[at-1] : '';
    const after = prompt[at+value.length] || '';
    if (!/[\p{L}\p{N}_-]/u.test(before) && !/[\p{L}\p{N}_-]/u.test(after)) return true;
    at = prompt.indexOf(value,at+value.length);
  }
  return false;
}

/** Current explicit selection is required. History is a versioned reference
 * manifest, except for bounded, explicitly named resources in the new prompt.
 * Neither inference nor this planner may move originals or infer access grants. */
export function planConversationResources<T extends Message>(messages: T[]) {
  const latest = [...messages].reverse().find(message => message.role === 'user');
  const prompt = normalize(latest?.content || '');
  const active = new Set((latest?.attachments ?? []).map(ref => ref.id));
  const selectedHistory = new Map<string,T>();
  let total = 0;
  for (const message of [...messages].reverse()) {
    if (message === latest) continue;
    for (const ref of message.attachments ?? []) {
      if (selectedHistory.size >= MAX_REFERENCED_HISTORY || active.has(ref.id) || selectedHistory.has(ref.id)) continue;
      if (!Number.isSafeInteger(ref.size) || ref.size <= 0 || total + ref.size > MAX_REFERENCED_HISTORY_BYTES) continue;
      const name = normalize(ref.name);
      const id = normalize(ref.id);
      // Match a complete filename or the explicit logical resource ID, never
      // a vague stem or basename prefix that could select unrelated resources.
      if (!(name.length >= 4 && mentions(prompt,name)) && !(id.length >= 8 && mentions(prompt,id))) continue;
      selectedHistory.set(ref.id,message);
      total += ref.size;
    }
  }
  const emitted = new Set<string>();
  return messages.map(message => {
    const attachments = message.attachments ?? [];
    if (message === latest) return { message, selected: attachments, deferred: [] as ChatAttachmentReference[] };
    const selected: ChatAttachmentReference[] = [];
    const deferred: ChatAttachmentReference[] = [];
    for (const ref of attachments) {
      if (selectedHistory.get(ref.id) === message && !emitted.has(ref.id)) {
        emitted.add(ref.id);
        selected.push(ref);
      } else deferred.push(ref);
    }
    return { message, selected, deferred };
  });
}

/** Reference-only model context; physical storage handles never appear here. */
export function virtualizedResourceManifest(refs: ChatAttachmentReference[]) {
  if (!refs.length) return '';
  return '[Earlier conversation resources (original bytes not loaded). Use attachment_list / attachment_read when available, or ask the user to name or reattach the resource if needed. Do not infer its contents.]\n' +
    JSON.stringify(refs.map(ref => ({
      id: safeLabel(ref.id, 128), name: safeLabel(ref.name, 180),
      mime: safeLabel(ref.mimeType, 120), bytes: ref.size,
      ...(ref.sha256 ? {sha256: ref.sha256} : {}),
    })));
}
