import type { AgentMessage as ChatMessage, AgentRunMode } from "@inneranimalmedia/agentsam-contracts";
import { WORKERS_AI_VISION_MODEL_IDS } from "@inneranimalmedia/agentsam-sdk/models/inventory";
import type { Project } from "@inneranimalmedia/agentsam-local-shared";
import { runLocalCodeAgent } from "./code-agent-runtime";
import { resolveChatImages, resolveChatFileContext, MAX_CHAT_ATTACHMENTS_PER_MESSAGE, type ChatAttachmentReference } from "@/lib/content/chat-images";
import type { RawRuntimeEvent } from "@inneranimalmedia/agentsam-loading-scene";
import {
  buildStudioSystemMessages,
  buildStudioMemorySystemMessage,
  shouldRetrieveStudioMemory,
  type StudioChatSurface,
  type StudioMemoryContext,
} from "@inneranimalmedia/agentsam-local-shared/studio-chat-policy";
import { identitySessionExists, invokeLocalProvider, invokeStudioChat, isPackagedDesktop } from "@/lib/desktop/tauri";

async function retrieveDesktopMemoryContext(query: string, signal: AbortSignal): Promise<StudioMemoryContext[]> {
  if (!shouldRetrieveStudioMemory(query)) return [];
  try {
    const response = await fetch(
      `/api/settings/memory/search?q=${encodeURIComponent(query.slice(0, 1000))}&limit=4&threshold=0.6`,
      { credentials: "include", signal, headers: { accept: "application/json" } },
    );
    if (!response.ok) return [];
    const payload = await response.json() as { results?: StudioMemoryContext[] };
    return Array.isArray(payload.results) ? payload.results : [];
  } catch (error) {
    if (signal.aborted) throw error;
    return [];
  }
}

export async function streamChat(opts: {
  messages: Array<Pick<ChatMessage, "role" | "content"> & { attachments?: ChatAttachmentReference[] }>;
  accountId?: string;
  chatId?: string;
  surface: StudioChatSurface;
  runMode: AgentRunMode;
  provider?: string;
  model_id?: string;
  reasoning_effort?: string;
  service_tier?: string;
  parentTitle?: string | null;
  parentExcerpt?: string | null;
  workspace?: { path: string; content: string }[];
  codeProject?: Project | null;
  signal: AbortSignal;
  operationId?: string;
  onActivity?: (event: RawRuntimeEvent) => void;
  onDelta: (chunk: string) => void;
  /** Opt-in turn-one audit hook, not a default log. Contains full model context. */
  onPreparedTurn?: (payload: {
    source: string; stage: string; provider: string; model: string;
    instructions: null; messages: Array<{role:string;content:string}>;
    tools: unknown[]; workspace?: Array<{path:string;content:string}>;
  }) => void;
}): Promise<string> {
  if (!opts.provider || !opts.model_id) {
    throw new Error("Select a provider and model before chatting.");
  }

  const emitActivity = (type: string, label: string, detail?: string) => {
    opts.onActivity?.({
      type,
      operationId: opts.operationId,
      label,
      detail,
      timestamp: Date.now(),
    });
  };

  // Rehydrate account-scoped original bytes only at the trusted request boundary.
  // Content-local references, not data URLs, remain in persisted chat history.
  if (opts.messages.some((message) => (message.attachments?.length || 0) > MAX_CHAT_ATTACHMENTS_PER_MESSAGE)) {
    throw new Error(`Send up to ${MAX_CHAT_ATTACHMENTS_PER_MESSAGE} attachments per message.`);
  }
  // Workers AI text models cannot consume image payloads. Convert their image
  // attachments to Markdown descriptions; preserve direct image input for the
  // two curated vision-capable Workers AI models.
  const convertWorkersAIImages = opts.provider === "cloudflare"
    && !WORKERS_AI_VISION_MODEL_IDS.includes(opts.model_id);
  const modelMessages = await Promise.all(opts.messages.map(async (m) => {
    const attachments = m.attachments ?? [];
    const originalFiles = await resolveChatFileContext(attachments, opts.accountId || '', {
      convertImages: convertWorkersAIImages,
    });
    const imageAttachments = convertWorkersAIImages
      ? attachments.filter((attachment) => attachment.kind !== "image")
      : attachments;
    const images = await resolveChatImages(imageAttachments, opts.accountId || '');
    return { role: m.role,
      content: originalFiles ? [m.content, originalFiles].filter(Boolean).join('\n\n') : m.content,
      ...(images.length ? { images } : {}),
    };
  }));

  // The Code surface invokes the existing agentic CLI loop for an authorized
  // local workspace. A failed local execution must never look like a chat reply.
  if(opts.codeProject?.kind==="filesystem" && ["agent","debug","multitask"].includes(opts.runMode)){
    emitActivity("provider.pending.local","Running AgentSam Code",opts.codeProject.name);
    const latestUserText=[...modelMessages].reverse().find(message=>message.role==="user")?.content;
    const memoryContext=opts.accountId && typeof latestUserText==="string" && !modelMessages.some(message=>message.images?.length)
      ? await retrieveDesktopMemoryContext(latestUserText,opts.signal) : [];
    const memoryMessage=buildStudioMemorySystemMessage(memoryContext);
    const codeMessages=[...(memoryMessage?[memoryMessage]:[]),...modelMessages];
    const output=await runLocalCodeAgent({project:opts.codeProject,messages:codeMessages,provider:opts.provider,modelId:opts.model_id,reasoningEffort:opts.reasoning_effort,serviceTier:opts.service_tier,signal:opts.signal});
    if(opts.signal.aborted)throw new DOMException("Aborted","AbortError");
    opts.onDelta(output);
    return output;
  }
  const requestBody = {
    messages: modelMessages,
    surface: opts.surface,
    run_mode: opts.runMode,
    provider: opts.provider,
    model_id: opts.model_id,
    session_id: opts.chatId,
    reasoning_effort: opts.reasoning_effort,
    service_tier: opts.service_tier,
    parentTitle: opts.parentTitle ?? undefined,
    parentExcerpt: opts.parentExcerpt ?? undefined,
    workspace: opts.workspace,
  };

  if (isPackagedDesktop()) {
    if (opts.signal.aborted) throw new DOMException("Aborted", "AbortError");

    // Desktop is local-capable even while signed in. Try the same machine provider
    // authority used by the model picker/CLI first; the account service is an
    // additive fallback for credentials or models that only exist remotely.
    let localError = "";
    try {
      emitActivity(
        "provider.pending.local",
        opts.surface === "side" ? "Co-worker calling local model" : "Calling local model",
        opts.model_id,
      );
      const latestUserText=[...requestBody.messages].reverse().find(message=>message.role==="user")?.content;
      const memoryContext=opts.accountId && typeof latestUserText==="string"
        ? await retrieveDesktopMemoryContext(latestUserText,opts.signal) : [];
      const localMessages = [
        ...buildStudioSystemMessages({
          surface: opts.surface,
          runMode: opts.runMode,
          parentTitle: opts.parentTitle,
          parentExcerpt: opts.parentExcerpt,
          workspace: opts.workspace,
          memory: memoryContext,
        }),
        ...requestBody.messages.filter((message) => message.role !== "system"),
      ];
      if (!opts.messages.some((m) => m.role === 'assistant')) opts.onPreparedTurn?.({
        source: 'local-studio', stage: 'desktop-provider-bridge', provider: opts.provider,
        model: opts.model_id, instructions: null,
        messages: localMessages.map(({role,content}) => ({role,content})), tools: [], workspace: opts.workspace,
      });
      const local = await invokeLocalProvider<{ ok?: boolean; error?: string; text?: string }>({
        operation: "chat",
        provider: opts.provider,
        model_id: opts.model_id,
        messages: localMessages,
        reasoning_effort: opts.reasoning_effort,
        service_tier: opts.service_tier,
      });
      if (local.ok === true) {
        if (opts.signal.aborted) throw new DOMException("Aborted", "AbortError");
        emitActivity(
          "model.response.local",
          opts.surface === "side" ? "Co-worker received model response" : "Model response received",
          opts.model_id,
        );
        const text = String(local.text || "");
        if (text) opts.onDelta(text);
        return text;
      }
      localError = local.error || "Local provider chat failed";
    } catch (error) {
      if (opts.signal.aborted) throw error;
      localError = error instanceof Error ? error.message : "Local provider chat failed";
    }

    if (await identitySessionExists().catch(() => false)) {
      emitActivity(
        "provider.pending.account",
        opts.surface === "side" ? "Co-worker using account model service" : "Using account model service",
        opts.model_id,
      );
      const bridged = await invokeStudioChat(requestBody);
      if (bridged.ok) {
        emitActivity(
          "model.response.account",
          opts.surface === "side" ? "Co-worker received model response" : "Model response received",
          opts.model_id,
        );
        if (bridged.body) opts.onDelta(bridged.body);
        return bridged.body;
      }
      let message = "Studio model error " + bridged.status;
      try {
        const body = JSON.parse(bridged.body) as { error?: string; detail?: string };
        message = body.detail || body.error || message;
      } catch {
        /* preserve bounded fallback */
      }
      throw new Error(message);
    }

    throw new Error(localError || "Local provider chat failed");
  }

  emitActivity(
    "provider.pending.web",
    opts.surface === "side" ? "Co-worker calling model service" : "Calling model service",
    opts.model_id,
  );
  if (!opts.messages.some((m) => m.role === 'assistant')) opts.onPreparedTurn?.({
    source: 'local-studio', stage: 'hosted-chat-api',
    provider: opts.provider, model: opts.model_id,
    instructions: null, messages: modelMessages.map(({role,content}) => ({role,content})), tools: [], workspace: opts.workspace,
  });
  const res = await fetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(requestBody),
    signal: opts.signal,
  });

  if (!res.ok) {
    let message = `Studio model error ${res.status}`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      /* ignore */
    }
    throw new Error(message);
  }

  if (!res.body) {
    const text = await res.text();
    if (text) opts.onDelta(text);
    return text;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let full = "";
  let reportedResponse = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = decoder.decode(value, { stream: true });
    if (!chunk) continue;
    if (!reportedResponse) {
      reportedResponse = true;
      emitActivity(
        "model.response.web",
        opts.surface === "side" ? "Co-worker receiving model output" : "Receiving model output",
        opts.model_id,
      );
    }
    full += chunk;
    opts.onDelta(chunk);
  }
  return full;
}
