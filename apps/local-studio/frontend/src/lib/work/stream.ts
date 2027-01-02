import { planConversationResources, virtualizedResourceManifest } from '../content/resource-context';
import { loadComposerCatalog, loadComposerSkill, projectComposerSkills } from "../../../agentsam/plugins";
import { MAX_CHAT_WIRE_CONTENT_CHARS } from "@/lib/content/chat-limits";
import { validCapabilityReferences, type ComposerCapabilityReference } from "./composer-capability-reference";
import type { AgentMessage as ChatMessage, AgentRunMode } from "@inneranimalmedia/agentsam-contracts";
import { WORKERS_AI_VISION_MODEL_IDS } from "@inneranimalmedia/agentsam-sdk/models/inventory";
import type { Project } from "@inneranimalmedia/agentsam-local-shared";
import { runLocalCodeAgent } from "./code-agent-runtime";
import { createRepoToolRuntime, createGithubToolRuntime, type CloudRepo } from "./repo-tools";
import { MENTIONS_GITHUB, REPO_TOOL_NAMES } from "./ui-tools";
import { resolveChatImages, resolveChatFileContext, MAX_CHAT_ATTACHMENTS_PER_MESSAGE, type ChatAttachmentReference } from "@/lib/content/chat-images";
import type { RawRuntimeEvent } from "@inneranimalmedia/agentsam-loading-scene";
import {
  buildStudioSystemMessages,
  buildStudioMemorySystemMessage,
  shouldRetrieveStudioMemory,
  studioMemoryCandidate,
  type StudioChatSurface,
  type StudioMemoryContext,
} from "@inneranimalmedia/agentsam-local-shared/studio-chat-policy";
import { MACHINE_TOOL_NAMES, machineToolsForRunMode, createToolFrameParser, encodeUiToolResult, shouldAttachUiTools, trimWireHistory, type UiToolCall } from "./ui-tools";
import { createToolRoundGuard } from "@inneranimalmedia/agentsam-sdk/agent/tool-round-policy";
import { createUiToolRuntime } from "./ui-tool-runtime";
import { CONNECTED_TOOL_NAMES, connectedToolsForRunMode, runConnectedTool } from "./connected-tools";
import { providerSupportsUiTools } from "../chat/chat-tools";
import { createViewerToolDeps } from "./ui-tool-deps";
import { hasEnrolledMachine, runMachineTool } from "./machine-tools";
import { runApprovalBoundTool } from "./approval-continuation";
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
  messages: Array<Pick<ChatMessage, "role" | "content"> & { attachments?: ChatAttachmentReference[]; capabilities?: ComposerCapabilityReference[] }>;
  accountId?: string;
  chatId?: string;
  surface: StudioChatSurface;
  cloudRepo?: CloudRepo | null;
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

  // Save only a candidate from the original user text, not attachment contents,
  // model output, or the rehydrated prompt. Replays use the same idempotency key.
  const latestUser=[...opts.messages].reverse().find(message=>message.role==='user');
  const selected=validCapabilityReferences(latestUser?.capabilities);
  let selectionContext = '';
  if (selected.length) {
    const skillsRequested = selected.filter(reference=>reference.kind==='skill');
    const needsCatalog = selected.some(reference=>reference.kind!=='skill');
    const [catalog, skills] = await Promise.all([
      needsCatalog ? loadComposerCatalog(opts.signal) : Promise.resolve([]),
      Promise.all(skillsRequested.map(reference=>loadComposerSkill(reference.id.slice("skill:".length),opts.signal))),
    ]);
    const entries=[...catalog,...projectComposerSkills(skills)];
    const context:string[]=[];
    for(const reference of selected){
      const entry=entries.find(item=>item.id===reference.id&&item.kind===reference.kind&&item.ready&&item.action.type==='mention');
      if(!entry)throw new Error('The selected capability is no longer available: '+reference.label+'. Reconnect or select it again.');
      if(entry.kind==='skill'){
        const skill=skills.find(item=>'skill:'+item.id===entry.id);
        if(!skill?.content)throw new Error('The selected skill has no current instructions: '+entry.label);
        context.push('[Explicitly selected account skill '+JSON.stringify({id:skill.id,name:skill.name,version:skill.version})+']\n'+skill.content);
      }else if(entry.kind==='connection'){
        context.push('[User-selected connected service '+JSON.stringify({id:entry.id,label:entry.label})+']. Discover authorized tools using connected_tools_search with query '+JSON.stringify(entry.pluginKey||entry.label)+'. Selection is not approval.');
      }else{
        context.push('[User-selected connected capability '+JSON.stringify({id:entry.id,label:entry.label,plugin_key:entry.pluginKey})+']. Discover its authorized tools using connected_tools_search with plugin_key '+JSON.stringify(entry.pluginKey||'')+' and use only returned tools. Selection is not approval.');
      }
    }
    if(opts.runMode==='ask'||opts.runMode==='plan') context.push('Honor the selected '+opts.runMode+' mode; do not claim a connected operation was executed when execution is unavailable.');
    selectionContext=context.join('\n\n');
  }
  if (opts.accountId && latestUser && !opts.signal.aborted) {
    const candidate=await studioMemoryCandidate(latestUser.content).catch(()=>null);
    if (candidate) {
      try {
        const response=await fetch('/api/settings/memory',{
          method:'POST',credentials:'include',signal:opts.signal,
          headers:{'Content-Type':'application/json',Accept:'application/json'},
          body:JSON.stringify(candidate),
        });
        const receipt=await response.json().catch(()=>null);
        if (!response.ok || receipt?.ok!==true) throw new Error(receipt?.error || 'memory_save_failed');
        emitActivity('memory.saved','Saved relevant memory');
      } catch (error) {
        if (opts.signal.aborted) throw error;
        emitActivity('memory.save.failed','Memory was not saved',error instanceof Error ? error.message : 'memory_save_failed');
      }
    }
  }

  // Rehydrate account-scoped original bytes only at the trusted request boundary.
  // Content-local references, not data URLs, remain in persisted chat history.
  if (opts.messages.some((message) => (message.attachments?.length || 0) > MAX_CHAT_ATTACHMENTS_PER_MESSAGE)) {
    throw new Error(`Send up to ${MAX_CHAT_ATTACHMENTS_PER_MESSAGE} attachments per message.`);
  }
  // Workers AI text models cannot consume image payloads. Convert their image
  // attachments to Markdown descriptions; preserve direct image input for the
  // two curated vision-capable Workers AI models.
  const resourcePlan=planConversationResources(opts.messages);
  const localCode=!opts.cloudRepo && opts.codeProject?.kind==="filesystem" && ["agent","debug","multitask"].includes(opts.runMode);
  // The native CLI reads the byte-identical original files from its paired
  // machine instead of accepting model vision data URLs.
  if(localCode && opts.codeProject){
    if(selected.some(ref=>ref.kind!=='skill'))throw new Error('Connected plugin dispatch is not wired into this local CLI lane yet. Use Work in Agent mode or an authorized cloud Code environment for the selected plugin.');
    emitActivity("provider.pending.local","Running AgentSam Code",opts.codeProject.name);
    const memoryContext=opts.accountId && latestUser?.content
      ? await retrieveDesktopMemoryContext(latestUser.content,opts.signal):[];
    const memoryMessage=buildStudioMemorySystemMessage(memoryContext);
    const codeMessages=[...(memoryMessage?[memoryMessage]:[]),...resourcePlan.map(({message,selected,deferred})=>({
      role:message.role,content:[message.content,message===latestUser?selectionContext:'',virtualizedResourceManifest(deferred)].filter(Boolean).join('\n\n'),attachments:selected,
    }))];
    const output=await runLocalCodeAgent({project:opts.codeProject,accountId:opts.accountId,messages:codeMessages,provider:opts.provider,modelId:opts.model_id,reasoningEffort:opts.reasoning_effort,serviceTier:opts.service_tier,signal:opts.signal});
    if(opts.signal.aborted)throw new DOMException("Aborted","AbortError");
    opts.onDelta(output);
    return output;
  }
  const convertWorkersAIImages = opts.provider === "cloudflare"
    && !WORKERS_AI_VISION_MODEL_IDS.includes(opts.model_id);
  // Sequential resource hydration, so long histories cannot simultaneously
  // allocate and convert many originals. Existing tools retain all references.
  const modelMessages = [];
  for (const {message: m, selected: attachments, deferred} of resourcePlan) {
    opts.signal.throwIfAborted();
    const unavailable: string[] = [];
    const onUnavailableDeviceOriginal = m === latestUser ? undefined : (ref: ChatAttachmentReference) => {
      unavailable.push(ref.name.replace(/[\r\n]/g, "_").slice(0, 180));
    };
    const originalFiles = await resolveChatFileContext(attachments, opts.accountId || '', {
      convertImages: convertWorkersAIImages, onUnavailableDeviceOriginal,
    });
    const imageAttachments = convertWorkersAIImages
      ? attachments.filter((attachment) => attachment.kind !== "image")
      : attachments;
    const images = await resolveChatImages(imageAttachments, opts.accountId || '', onUnavailableDeviceOriginal);
    const missing = unavailable.length
      ? "[Earlier device-local originals unavailable on this device: " + JSON.stringify(unavailable) + ". Request reattachment if needed; do not invent contents.]" : "";
    const content=[m.content, m===latestUser?selectionContext:'', originalFiles, virtualizedResourceManifest(deferred), missing].filter(Boolean).join('\n\n');
    if(content.length>MAX_CHAT_WIRE_CONTENT_CHARS)throw new Error('Selected skill instructions and file context exceed the message limit. Select fewer capabilities or files.');
    modelMessages.push({ role: m.role,
      content,
      ...(images.length ? { images } : {}),
    });
  }

  const cloudRepo = opts.cloudRepo ?? null;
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

  const desktop = isPackagedDesktop();
  const connectedMode = connectedToolsForRunMode(opts.runMode).length > 0 && providerSupportsUiTools(opts.provider);
  const attachmentContext = opts.messages.some(m => m.attachments?.length);
  const desktopAccountLoop = desktop && (connectedMode || Boolean(cloudRepo) || (attachmentContext && providerSupportsUiTools(opts.provider)))
    && await identitySessionExists().catch(() => false);
  if (desktop && !desktopAccountLoop) {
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
  // Viewer tools run in the browser: the server relays model tool calls as stream frames,
  // we execute them against the real Side Stage and feed verified results back.
  const viewerDeps = createViewerToolDeps(
    opts.messages.flatMap((message) => message.attachments ?? []), opts.accountId ?? "",
  );
  const toolRuntime = createUiToolRuntime(viewerDeps);
  type WireMessage = { role: string; content: string; tool_calls?: UiToolCall[]; tool_call_id?: string };
  let wire: WireMessage[] = [...(modelMessages as WireMessage[])];
  const hasToolContext = shouldAttachUiTools(opts.messages, opts.workspace, viewerDeps.projectFiles());
  // Select an existing SDK execution mode from the Studio run's intent.
  // These are viewer-loop safety guards, not a substitute for hosted spend policy.
  const runMode = opts.runMode === "ask" ? "quick" : opts.runMode === "plan" ? "interactive" : "agent";
  const toolRoundGuard = createToolRoundGuard({ runMode });
  const repoRuntime = cloudRepo ? createRepoToolRuntime(cloudRepo, opts.chatId ?? "", opts.signal) : null;
  const repoRequest = cloudRepo && repoRuntime
    ? { cloud_repo: { full_name: cloudRepo.fullName, base: cloudRepo.defaultBranch, branch: repoRuntime.branch } } : {};
  const githubRuntime = !cloudRepo && opts.messages.some(m => m.role === "user" && MENTIONS_GITHUB.test(m.content))
    ? createGithubToolRuntime(opts.chatId ?? "", opts.signal) : null;
  const hasMachine = (!cloudRepo || attachmentContext) && opts.runMode !== "ask" && providerSupportsUiTools(opts.provider) && await hasEnrolledMachine(opts.signal, opts.accountId);
  const offeredMachineTools = new Set(hasMachine ? machineToolsForRunMode(opts.runMode, Boolean(cloudRepo)).map(tool => tool.name) : []);
  const hasConnectedTools = connectedMode && (!desktop || desktopAccountLoop);
  let combined = "";
  for (;;) {
    if (opts.signal.aborted) throw new DOMException("Aborted", "AbortError");
    const turnBody = { ...requestBody, messages: trimWireHistory(wire), ui_tools: hasToolContext,
      machine_tools: hasMachine, github_tools: Boolean(githubRuntime), connected_tools: hasConnectedTools, ...repoRequest };
    const res = desktopAccountLoop
      ? await invokeStudioChat(turnBody).then(bridged => new Response(bridged.body, { status: bridged.status, headers: { "Content-Type": bridged.content_type || "text/plain" } }))
      : await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify(turnBody),
          signal: opts.signal,
        });
    if (opts.signal.aborted) throw new DOMException("Aborted", "AbortError");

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

    const parser = createToolFrameParser();
    const calls: UiToolCall[] = [];
    let roundText = "";
    const separator = combined ? "\n\n" : "";
    let emittedSeparator = false;
    const emit = (text: string) => {
      if (!text) return;
      if (!emittedSeparator) { emittedSeparator = true; if (separator) opts.onDelta(separator); roundText += ""; }
      roundText += text;
      opts.onDelta(text);
    };
    let reportedResponse = false;
    const report = () => {
      if (reportedResponse) return;
      reportedResponse = true;
      emitActivity(
        "model.response.web",
        opts.surface === "side" ? "Co-worker receiving model output" : "Receiving model output",
        opts.model_id,
      );
    };
    if (!res.body) {
      const parsed = parser.push(await res.text());
      calls.push(...parsed.calls);
      emit(parsed.text + parser.flush());
    } else {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = decoder.decode(value, { stream: true });
        if (!chunk) continue;
        report();
        const parsed = parser.push(chunk);
        calls.push(...parsed.calls);
        emit(parsed.text);
      }
      emit(parser.flush());
    }
    combined += (combined && roundText ? separator : "") + roundText;
    if (!calls.length) return combined;
    if (!hasToolContext && !hasMachine && !repoRuntime && !githubRuntime && !hasConnectedTools) throw new Error("unexpected_tool_call");
    toolRoundGuard.beginRound();
    const signature = calls.map(call => {
      let args: unknown = call.arguments;
      try { args = JSON.parse(call.arguments); } catch { /* preserve malformed arguments for runtime validation */ }
      return JSON.stringify([call.name, args]);
    }).sort().join("|");
    toolRoundGuard.observeRoundSignature(signature);

    wire = [...wire, { role: "assistant", content: roundText, tool_calls: calls }];
    for (const call of calls) {
      if (opts.signal.aborted) throw new DOMException("Aborted", "AbortError");
      if (MACHINE_TOOL_NAMES.has(call.name) && !offeredMachineTools.has(call.name)) {
        wire.push({ role: "tool", tool_call_id: call.id, content: encodeUiToolResult({ ok: false, error: "machine_tool_not_available_in_this_mode" }) });
        continue;
      }
      const onMachine = offeredMachineTools.has(call.name);
      const onRepo = REPO_TOOL_NAMES.has(call.name) && (repoRuntime ?? githubRuntime);
      const onConnected = hasConnectedTools && CONNECTED_TOOL_NAMES.has(call.name);
      const kind = onConnected ? "connected" : onMachine ? "machine" : onRepo ? "repo" : "viewer";
      const label = `${onConnected ? "Connected service" : onMachine ? "Machine" : onRepo ? "GitHub" : "Viewer"}: ${call.name}`;
      emitActivity(`tool.${kind}.start`, label, onConnected ? undefined : call.arguments.slice(0, 200));
      const result = onConnected || onMachine ? await runApprovalBoundTool(
        call,
        async exactCall => {
          if (onConnected) return runConnectedTool(exactCall, opts.signal, opts.chatId);
          if (exactCall.name === "machine_attachment_materialize") {
            let args: Record<string, unknown>;
            try { args = JSON.parse(exactCall.arguments); } catch { return { ok: false, error: "arguments_invalid" }; }
            if (!args || typeof args !== "object" || Array.isArray(args)) return { ok: false, error: "arguments_invalid" };
            const ref = viewerDeps.attachments.find(item => item.id === args.attachment_id);
            if (!ref || (ref.source.accountId && ref.source.accountId !== opts.accountId))
              return { ok: false, error: "attachment_not_available_in_account_registry" };
            if (ref.source.type !== "remote")
              return { ok: false, error: "attachment_device_local", message: "The original is on the user's device. Use Local Code, or ask the user to explicitly make this original available across devices before hosted materialization." };
            if (ref.source.accountId !== opts.accountId)
              return { ok: false, error: "attachment_not_available_in_account_registry" };
            return runMachineTool({ ...exactCall, arguments: JSON.stringify({ ...args, attachment_id: ref.source.attachmentId }) }, opts.signal, opts.accountId);
          }
          return runMachineTool(exactCall, opts.signal, opts.accountId);
        },
        { signal: opts.signal, accountId: opts.accountId, kind: onConnected ? "connected" : "machine",
          onWaiting: () => emitActivity("tool.approval.waiting", "Waiting for approval", "Review this action in Approvals.") },
      ) : onRepo ? await onRepo.execute(call) : await toolRuntime.execute(call);
      emitActivity(result.ok ? `tool.${kind}.done` : `tool.${kind}.failed`, label, result.ok ? undefined : String(result.error ?? ""));
      wire.push({ role: "tool", tool_call_id: call.id, content: encodeUiToolResult(result) });
    }
  }
}
