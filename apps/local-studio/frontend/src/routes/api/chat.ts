import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import {
  buildStudioInventory,
  platformCredentials,
  WORKERS_AI_CURATED,
  WORKERS_AI_VISION,
} from "@inneranimalmedia/agentsam-local-shared/studio-inventory";
import {
  buildStudioSystemMessages,
  type StudioChatSurface,
} from "@inneranimalmedia/agentsam-local-shared/studio-chat-policy";
import {
  resolveStudioAccountId,
  shouldUseWorkersAI,
  studioServerBindings,
  loadModelProviderDefinitions,
  vaultCredentialRecordsForAccount,
} from "@inneranimalmedia/agentsam-local-shared/studio-vault";
import { applyStudioModelControls, buildStudioChatBody, translateStudioChatUpstreamBody } from "./chat-upstream";
import { resolveDiscoveredModelExecution } from "@inneranimalmedia/agentsam-sdk/models/inventory";

const Body = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant", "system"]),
        content: z.string().max(12000),
        images: z.array(z.object({
          mimeType: z.enum(["image/png", "image/jpeg", "image/webp"]),
          dataUrl: z.string().max(7_100_000),
        })).max(4).optional(),
      }),
    )
    .min(1)
    .max(24),
  surface: z.enum(["chat", "side"]).optional(),
  run_mode: z.enum(["ask", "plan", "agent", "debug", "multitask"]).optional(),
  /** @deprecated legacy surface field; use surface. */
  mode: z.enum(["chat", "side"]).optional(),
  provider: z.string().min(1).max(40),
  model_id: z.string().min(1).max(160),
  reasoning_effort: z.string().min(1).max(20).optional(),
  service_tier: z.string().min(1).max(20).optional(),
  parentTitle: z.string().max(200).optional(),
  parentExcerpt: z.string().max(8000).optional(),
  workspace: z
    .array(z.object({ path: z.string().max(240), content: z.string().max(8000) }))
    .max(24)
    .optional(),
});

const BUILD_EXTRA = `You are in vibecode mode. Write complete, runnable files. Prefer small static sites, wrangler.toml, and GitHub Actions that deploy to Cloudflare Pages.`;

type ChatMessage = { role: string; content: unknown };

function upstreamFor(provider: string, modelId: string, apiKey: string, body: unknown) {
  const id = provider.toLowerCase();
  if (id === "meta") {
    // Separate Meta API origin and account-owned credential, never OpenAI's key.
    return fetch("https://api.meta.ai/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
    });
  }
  if (id === "openai") {
    const openaiBody = translateStudioChatUpstreamBody("openai", body as {
      model: string;
      stream?: boolean;
      temperature?: number;
      max_tokens?: number;
      messages: unknown;
    });
    return fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(openaiBody),
    });
  }
  if (id === "grok" || id === "xai") {
    return fetch("https://api.x.ai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
    });
  }
  if (id === "anthropic") {
    const parsed = body as {
      messages: Array<{ role: string; content: unknown }>;
      max_tokens: number;
      stream: boolean;
      temperature: number;
    };
    const system = parsed.messages.filter((m) => m.role === "system").map((m) => typeof m.content === "string" ? m.content : "").join("\n\n");
    const messages = parsed.messages.filter((m) => m.role !== "system");
    return fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: modelId,
        max_tokens: parsed.max_tokens,
        stream: true,
        system: system || undefined,
        messages,
      }),
    });
  }
  if (id === "gemini") {
    const geminiBody = body as {
      messages: Array<{ role: string; content: unknown }>;
      generationConfig?: Record<string, unknown>;
    };
    return fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{
              text: (body as { messages: Array<{ role: string; content: string }> }).messages
                .filter((m) => m.role === "system").map((m) => m.content).join("\n\n"),
            }],
          },
          contents: geminiBody.messages
            .filter((m) => m.role !== "system")
            .map((m) => ({
              role: m.role === "assistant" ? "model" : "user",
              parts: Array.isArray(m.content) ? m.content : [{ text: String(m.content ?? "") }],
            })),
          ...(geminiBody.generationConfig ? { generationConfig: geminiBody.generationConfig } : {}),
        }),
      },
    );
  }
  return null;
}

/**
 * Run a Cloudflare chat turn through the Workers AI binding (request/response,
 * not SSE). The binding object is opaque on purpose — only `.run()` is used.
 */
async function runWorkersAIText(
  binding: unknown,
  modelId: string,
  messages: ChatMessage[],
): Promise<string> {
  const run = (binding as { run?: unknown }).run;
  if (typeof run !== "function") throw new Error("workers_ai_binding_unavailable");
  const out = await (run as (model: string, input: unknown) => Promise<unknown>).call(
    binding,
    modelId,
    { messages },
  );
  if (typeof out === "string" && out) return out;
  const text = (out as { response?: unknown } | null)?.response;
  if (typeof text === "string" && text) return text;
  throw new Error("workers_ai_unexpected_response");
}

/**
 * Token fallback for Cloudflare when no Workers AI binding is exposed
 * (local dev): plain REST `ai/run`, returned as a single text payload.
 */
async function runCloudflareRestText(
  apiKey: string,
  accountId: string,
  modelId: string,
  messages: ChatMessage[],
): Promise<string> {
  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${encodeURIComponent(modelId)}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ messages }),
    },
  );
  const body = (await res.json().catch(() => null)) as {
    success?: boolean;
    result?: { response?: unknown };
    errors?: Array<{ message?: string }>;
  } | null;
  if (!res.ok || body?.success === false) {
    throw new Error(body?.errors?.[0]?.message || `cloudflare_rest_${res.status}`);
  }
  const text = body?.result?.response;
  if (typeof text !== "string" || !text) throw new Error("cloudflare_rest_empty_response");
  return text;
}

export const Route = createFileRoute("/api/chat")({
  server: {
    handlers: {
      POST: async (ctx) => {
        const request = (ctx as { request: Request }).request;
        let parsed: z.infer<typeof Body>;
        try {
          parsed = Body.parse(await request.json());
        } catch {
          return Response.json({ error: "Invalid request." }, { status: 400 });
        }

        const providerId = parsed.provider.trim().toLowerCase();
        const modelId = parsed.model_id.trim();
        const imageMessages = parsed.messages.filter((m) => m.images?.length);
        const images = imageMessages.flatMap((m) => m.images || []);
        if (images.length > 4) return Response.json({ error: "too_many_images" }, { status: 400 });
        for (const image of images) {
          const prefix = "data:" + image.mimeType + ";base64,";
          const encoded = image.dataUrl.startsWith(prefix) ? image.dataUrl.slice(prefix.length) : "";
          if (!encoded || encoded.length > 7_000_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
            return Response.json({ error: "image_data_invalid" }, { status: 400 });
          }
          const estimatedBytes = Math.floor(encoded.length * 3 / 4) - (encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0);
          if (estimatedBytes < 1 || estimatedBytes > 5 * 1024 * 1024) {
            return Response.json({ error: "image_size_invalid" }, { status: 400 });
          }
        }

        // Session → accounts.id (au_*) → user_secrets.account_id → unwrap.
        // Preserve all keys: model discovery selects the exact credential that exposed the model.
        const bindings = studioServerBindings(ctx);
        const accountId = resolveStudioAccountId(request);
        const vault = accountId
          ? await vaultCredentialRecordsForAccount(bindings, accountId)
          : [];
        const platform = platformCredentials(bindings.env);
        const credentialRecords = [...vault];
        const vaultProviders = new Set(vault.map((row) => row.provider));
        for (const [provider, row] of platform.entries()) {
          if (vaultProviders.has(provider)) continue;
          credentialRecords.push({
            id: "platform:" + provider,
            provider,
            serviceName: provider,
            name: "Platform key",
            last4: null,
            ...row,
          });
        }

        // Curated binding-only Workers AI models have an explicit modality allowlist;
        // all other providers require credential-scoped model discovery.
        const viaWorkersAI = shouldUseWorkersAI(providerId, bindings.workersAI);
        let selectedCapabilities: Record<string, unknown> = {};
        let credential: (typeof credentialRecords)[number] | null = null;
        let apiKey = "";
        if (!viaWorkersAI && !credentialRecords.some((row) => row.provider === providerId)) {
          return Response.json(
            {
              error: "provider_credential_unavailable:" + providerId,
              detail: "No Studio credential for the selected provider. Connect that provider — do not expect another key to substitute.",
            },
            { status: 503 },
          );
        }

        try {
          if (viaWorkersAI) {
            // Binding-only lane has no token for live discovery: validate
            // against the curated Workers AI allowlist instead.
            if (!(WORKERS_AI_CURATED as readonly string[]).includes(modelId)) {
              throw new Error("selected_model_not_available_for_credential:" + providerId + ":" + modelId);
            }
            selectedCapabilities = {
              vision: WORKERS_AI_VISION.has(modelId),
              image_input: WORKERS_AI_VISION.has(modelId),
            };
          } else {
            const providers = await loadModelProviderDefinitions(bindings.db);
            if (!providers.length) throw new Error("provider_model_discovery_registry_empty");
            const inventory = await buildStudioInventory(credentialRecords, providers);
            // Same credential-specific model+reasoning contract consumed by Settings.
            const selected = resolveDiscoveredModelExecution(inventory, providerId, modelId, {
              reasoningEffort: parsed.reasoning_effort,
              serviceTier: parsed.service_tier,
            });
            const selectedRecord = (inventory.availableModels || []).find((row: any) =>
              row.provider === providerId && (row.model_id === modelId || row.provider_model_id === modelId));
            selectedCapabilities = selectedRecord?.capabilities && typeof selectedRecord.capabilities === "object"
              ? selectedRecord.capabilities as Record<string, unknown> : {};
            credential = credentialRecords.find((row) => row.id === selected.credential_id) || null;
            if (!credential) {
              credential = credentialRecords.find((row) => row.provider === providerId) || null;
            }
            apiKey = credential?.value || "";
            if (!apiKey) {
              throw new Error("provider_credential_unavailable:" + providerId);
            }
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const status = message.startsWith("provider_credential_unavailable:") ? 503 : 409;
          return Response.json({ error: message }, { status });
        }

        if (images.length && selectedCapabilities.vision !== true && selectedCapabilities.image_input !== true) {
          return Response.json({ error: "image_input_not_supported_for_selected_model" }, { status: 422 });
        }

        const surface: StudioChatSurface = parsed.surface ?? parsed.mode ?? "chat";
        const runMode = parsed.run_mode ?? (surface === "side" ? "ask" : "agent");
        const messages: ChatMessage[] = buildStudioSystemMessages({
          surface,
          runMode,
          parentTitle: parsed.parentTitle,
          parentExcerpt: parsed.parentExcerpt,
          workspace: parsed.workspace,
        });

        if (/build/i.test(modelId)) {
          messages.push({ role: "system", content: BUILD_EXTRA });
        }

        for (const message of parsed.messages) {
          if (message.role === "system") continue;
          // Source images remain in the account-scoped Content provider. Only
          // validated transient bytes cross the selected provider boundary.
          if (message.role === "user" && message.images?.length) {
            const content: unknown[] = [];
            if (providerId === "anthropic") {
              content.push({ type: "text", text: message.content || "Describe the attached image." });
              for (const image of message.images) {
                content.push({
                  type: "image",
                  source: {
                    type: "base64",
                    media_type: image.mimeType,
                    data: image.dataUrl.slice(("data:" + image.mimeType + ";base64,").length),
                  },
                });
              }
            } else if (providerId === "gemini") {
              content.push({ text: message.content || "Describe the attached image." });
              for (const image of message.images) {
                content.push({
                  inline_data: {
                    mime_type: image.mimeType,
                    data: image.dataUrl.slice(("data:" + image.mimeType + ";base64,").length),
                  },
                });
              }
            } else if (["openai", "meta", "grok", "xai", "cloudflare"].includes(providerId)) {
              content.push({ type: "text", text: message.content || "Describe the attached image." });
              for (const image of message.images) {
                content.push({ type: "image_url", image_url: { url: image.dataUrl } });
              }
            } else {
              return Response.json({ error: "image_input_not_supported_for_selected_provider" }, { status: 422 });
            }
            messages.push({ role: "user", content });
          } else {
            messages.push({ role: message.role, content: message.content });
          }
        }

        const maxTokens = surface === "side" ? 2200 : 4200;
        const chatBody = buildStudioChatBody({
          model: modelId,
          stream: true,
          maxTokens,
          messages,
        });
        let controlledChatBody: typeof chatBody;
        try {
          controlledChatBody = applyStudioModelControls(providerId, chatBody, {
            reasoningEffort: parsed.reasoning_effort,
            serviceTier: parsed.service_tier,
            capabilities: selectedCapabilities,
          });
        } catch (error) {
          const code = error instanceof Error ? error.message : "model_control_adapter_unavailable";
          return Response.json({ error: code }, { status: 409 });
        }

        const plainHeaders = {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          "X-Content-Type-Options": "nosniff",
          "X-AgentSam-Provider": providerId,
          "X-AgentSam-Model": modelId,
          "X-AgentSam-Run-Mode": runMode,
        };

        // Cloudflare lane: Workers AI binding first, token REST fallback.
        // Both are request/response (no SSE), so the turn returns as one text
        // payload on the same plain-text contract as the streamed lanes.
        if (providerId === "cloudflare") {
          try {
            const cfAccountId =
              credential?.cloudflare_account_id ||
              bindings.env.CLOUDFLARE_ACCOUNT_ID ||
              "";
            const text = viaWorkersAI
              ? await runWorkersAIText(bindings.workersAI, modelId, messages)
              : await runCloudflareRestText(apiKey, cfAccountId, modelId, messages);
            return new Response(text, { headers: plainHeaders });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            return Response.json(
              { error: `Studio model error cloudflare: ${message.slice(0, 180)}` },
              { status: 502 },
            );
          }
        }

        const upstream = await upstreamFor(providerId, modelId, apiKey, controlledChatBody);
        if (!upstream) {
          return Response.json(
            { error: `unsupported_studio_provider:${providerId}` },
            { status: 400 },
          );
        }

        if (!upstream.ok || !upstream.body) {
          const detail = await upstream.text().catch(() => "");
          return Response.json(
            { error: `Studio model error ${upstream.status}${detail ? `: ${detail.slice(0, 180)}` : ""}` },
            { status: 502 },
          );
        }

        const reader = upstream.body.getReader();
        const decoder = new TextDecoder();
        const stream = new ReadableStream({
          async start(controller) {
            const encoder = new TextEncoder();
            let buffer = "";
            try {
              for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split("\n");
                buffer = lines.pop() ?? "";
                for (const line of lines) {
                  const trimmed = line.trim();
                  if (!trimmed.startsWith("data:")) continue;
                  const data = trimmed.slice(5).trim();
                  if (!data || data === "[DONE]") continue;
                  try {
                    const json = JSON.parse(data) as {
                      choices?: { delta?: { content?: string } }[];
                      type?: string;
                      delta?: { text?: string };
                      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
                    };
                    const openAiDelta = json.choices?.[0]?.delta?.content;
                    const anthropicDelta =
                      json.type === "content_block_delta" ? json.delta?.text : undefined;
                    const geminiDelta = json.candidates?.[0]?.content?.parts?.[0]?.text;
                    const delta = openAiDelta || anthropicDelta || geminiDelta;
                    if (delta) controller.enqueue(encoder.encode(delta));
                  } catch {
                    /* ignore malformed chunks */
                  }
                }
              }
            } catch (err) {
              controller.error(err);
              return;
            }
            controller.close();
          },
          cancel() {
            reader.cancel().catch(() => undefined);
          },
        });

        return new Response(stream, {
          headers: {
            ...plainHeaders,
          },
        });
      },
    },
  },
});
