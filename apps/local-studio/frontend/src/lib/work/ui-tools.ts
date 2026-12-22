/**
 * Viewer actions the model can invoke in the hosted chat. The definitions and the
 * wire format live here so the chat route (server) and the stream client share one
 * source. Execution happens in the browser (ui-tool-runtime.ts) because only the
 * browser can open a Side Stage tab; the model gets the real result back.
 */
export type UiToolDef = {
  name: string;
  description: string;
  parameters: { type: 'object'; properties: Record<string, unknown>; required?: string[]; additionalProperties: false };
};

export const UI_TOOLS: readonly UiToolDef[] = [
  {
    name: 'file_open',
    description: 'Open a file in the user\'s Files viewer (Monaco, or the document/media preview). Use it whenever the user asks to see, open, view or put a file in the viewer. Works for conversation attachments (including ZIP archives, which open as a browsable project) and files in the active project. Needs no machine connection and no approval.',
    parameters: { type: 'object', properties: {
      name: { type: 'string', description: 'Attachment file name, or project file path.' },
      entry: { type: 'string', description: 'Optional path of a file inside an attached ZIP to open directly.' },
    }, required: ['name'], additionalProperties: false },
  },
  {
    name: 'archive_inspect',
    description: 'List the files inside a ZIP attachment (paths and sizes) so you know what it contains before opening or editing. Read-only.',
    parameters: { type: 'object', properties: {
      name: { type: 'string', description: 'ZIP attachment file name.' },
    }, required: ['name'], additionalProperties: false },
  },
] as const;

export const UI_TOOL_NAMES = new Set(UI_TOOLS.map(tool => tool.name));

type ViewerTurnMessage = { role: string; content: string; attachments?: readonly { name: string }[] };

/**
 * Offer viewer tools for explicitly attached/current workspace resources, or
 * an explicit viewer request referring to available conversation/project files.
 * Merely having an old attachment must not change unrelated chat turns.
 * This is tool relevance, not authorization: execution still checks actual files.
 */
export function shouldAttachUiTools(
  messages: readonly ViewerTurnMessage[],
  workspace?: readonly { path: string }[],
  projectFiles: readonly { path: string }[] = [],
): boolean {
  const latest = [...messages].reverse().find(message => message.role === "user");
  if (!latest) return false;
  if (latest.attachments?.length || workspace?.length) return true;
  const names = [
    ...messages.flatMap(message => (message.attachments ?? []).map(file => file.name)),
    ...projectFiles.map(file => file.path),
  ];
  if (!names.length) return false;
  const request = latest.content.toLowerCase();
  if (!/\b(?:open|show|display|view|preview|inspect|browse|list|bring\s+up)\b/i.test(request)) return false;
  return /\b(?:files?|attachments?|archives?|zip|documents?|images?|photos?|screenshots?|project|viewer|folders?|contents|it|this|that|them)\b/i.test(request)
    || names.some(name => name && request.includes(name.toLowerCase()));
}

export type UiToolCall = { id: string; name: string; arguments: string };
export type UiToolResult = { ok: boolean; [key: string]: unknown };

/** Results are capped so one tool call can never blow the 12k message limit. */
export const MAX_UI_TOOL_RESULT_CHARS = 8000;

export function encodeUiToolResult(result: UiToolResult): string {
  const text = JSON.stringify(result);
  if (text.length <= MAX_UI_TOOL_RESULT_CHARS) return text;
  return JSON.stringify({ ok: result.ok, truncated: true, preview: text.slice(0, MAX_UI_TOOL_RESULT_CHARS - 60) });
}

// ---- Stream frames: tool calls travel inside the existing text/plain stream. ----
const OPEN = '\u0001AGENTSAM_TOOL\u0002';
const CLOSE = '\u0003';

export function encodeToolCallFrame(call: UiToolCall): string {
  return OPEN + JSON.stringify(call) + CLOSE;
}

/** Splits a chunked stream into plain text and tool calls; safe across chunk boundaries. */
export function createToolFrameParser() {
  let buffer = '';
  return {
    push(chunk: string): { text: string; calls: UiToolCall[] } {
      buffer += chunk;
      let text = '';
      const calls: UiToolCall[] = [];
      for (;;) {
        const start = buffer.indexOf(OPEN);
        if (start === -1) {
          // Hold back a possible partial opener at the end of the buffer.
          let hold = 0;
          for (let n = Math.min(OPEN.length - 1, buffer.length); n > 0; n -= 1) {
            if (OPEN.startsWith(buffer.slice(buffer.length - n))) { hold = n; break; }
          }
          text += buffer.slice(0, buffer.length - hold);
          buffer = buffer.slice(buffer.length - hold);
          break;
        }
        text += buffer.slice(0, start);
        const end = buffer.indexOf(CLOSE, start + OPEN.length);
        if (end === -1) { buffer = buffer.slice(start); break; }
        try {
          const call = JSON.parse(buffer.slice(start + OPEN.length, end)) as UiToolCall;
          if (call && typeof call.id === 'string' && typeof call.name === 'string') calls.push({ id: call.id, name: call.name, arguments: typeof call.arguments === 'string' ? call.arguments : '{}' });
        } catch { /* malformed frame is dropped, never shown as text */ }
        buffer = buffer.slice(end + 1);
      }
      return { text, calls };
    },
    flush(): string { const rest = buffer; buffer = ''; return rest.startsWith(OPEN) ? '' : rest; },
  };
}
