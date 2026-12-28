/** Provider translation for viewer tool calls in the hosted chat. Pure, no I/O. */
import { UI_TOOLS, encodeToolCallFrame, type UiToolCall, type UiToolDef } from "../../lib/work/ui-tools.ts";

export type ToolWireMessage = {
  role: string;
  content: string;
  tool_calls?: UiToolCall[];
  tool_call_id?: string;
};

/** Only providers whose tool-call stream is parsed below get tools; the rest stay text-only. */
export function providerSupportsUiTools(provider: string): boolean {
  return ["openai", "meta", "grok", "xai", "anthropic"].includes(provider.toLowerCase());
}

export function uiToolsForProvider(provider: string, tools: readonly UiToolDef[] = UI_TOOLS) {
  if (provider.toLowerCase() === "anthropic") {
    return tools.map(tool => ({ name: tool.name, description: tool.description, input_schema: tool.parameters }));
  }
  return tools.map(tool => ({ type: "function", function: { name: tool.name, description: tool.description, parameters: tool.parameters } }));
}

function parseArgs(raw: string): Record<string, unknown> {
  try { const value = JSON.parse(raw || "{}"); return value && typeof value === "object" && !Array.isArray(value) ? value : {}; } catch { return {}; }
}

/** Convert the neutral wire history into the provider's message shape. */
export function toProviderMessages(provider: string, messages: ToolWireMessage[]): Array<{ role: string; content: unknown; [k: string]: unknown }> {
  const anthropic = provider.toLowerCase() === "anthropic";
  const out: Array<{ role: string; content: unknown; [k: string]: unknown }> = [];
  for (const message of messages) {
    if (message.role === "assistant" && message.tool_calls?.length) {
      if (anthropic) {
        const blocks: unknown[] = [];
        if (message.content) blocks.push({ type: "text", text: message.content });
        for (const call of message.tool_calls) blocks.push({ type: "tool_use", id: call.id, name: call.name, input: parseArgs(call.arguments) });
        out.push({ role: "assistant", content: blocks });
      } else {
        out.push({ role: "assistant", content: message.content || null, tool_calls: message.tool_calls.map(call => ({ id: call.id, type: "function", function: { name: call.name, arguments: call.arguments || "{}" } })) });
      }
    } else if (message.role === "tool") {
      if (anthropic) {
        const block = { type: "tool_result", tool_use_id: message.tool_call_id, content: message.content };
        const last = out[out.length - 1];
        // Anthropic requires all results for one assistant turn in a single user message.
        if (last && last.role === "user" && Array.isArray(last.content) && (last.content as Array<{ type?: string }>).every(item => item.type === "tool_result")) (last.content as unknown[]).push(block);
        else out.push({ role: "user", content: [block] });
      } else {
        out.push({ role: "tool", tool_call_id: message.tool_call_id, content: message.content });
      }
    } else {
      out.push({ role: message.role, content: message.content });
    }
  }
  return out;
}

type StreamEvent = {
  choices?: Array<{ delta?: { tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }> } }>;
  type?: string;
  index?: number;
  content_block?: { type?: string; id?: string; name?: string };
  delta?: { type?: string; partial_json?: string };
};

/** Accumulates streamed tool-call fragments for either wire format. */
export function createToolCallCollector() {
  const calls = new Map<number, UiToolCall>();
  return {
    ingest(event: StreamEvent) {
      for (const part of event.choices?.[0]?.delta?.tool_calls ?? []) {
        const index = part.index ?? 0;
        const call = calls.get(index) ?? { id: "", name: "", arguments: "" };
        if (part.id) call.id = part.id;
        if (part.function?.name) call.name += part.function.name;
        if (part.function?.arguments) call.arguments += part.function.arguments;
        calls.set(index, call);
      }
      if (event.type === "content_block_start" && event.content_block?.type === "tool_use") {
        calls.set(event.index ?? 0, { id: event.content_block.id ?? "", name: event.content_block.name ?? "", arguments: "" });
      }
      if (event.type === "content_block_delta" && event.delta?.type === "input_json_delta") {
        const call = calls.get(event.index ?? 0);
        if (call) call.arguments += event.delta.partial_json ?? "";
      }
    },
    frames(): string[] {
      return [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([, call]) => call)
        .filter(call => call.id && call.name).map(call => encodeToolCallFrame({ ...call, arguments: call.arguments || "{}" }));
    },
  };
}
