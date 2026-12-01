/**
 * Shared AgentSam terminal runtime — one xterm session, multiple placements.
 *
 * Scratch workspaces use the browser virtual shell.
 * Filesystem workspaces attach to the verified local workspace service; agentsamd remains the native PTY fallback.
 */
import { toast } from "sonner";
import { downloadBytes, zipProject } from "@/lib/work/bundle";
import { languageFromPath, uid } from "@/lib/utils";
import { promptPath, runCommand } from "@/lib/work/shell";
import { readSecrets, writeSecrets } from "@/lib/work/secrets";
import { navigateApp } from "@/lib/work/navigate";
import { slugify } from "@/lib/work/project-factory";
import { useWorkStore } from "@/lib/work/store";
import { getDesktopWorkspaceContext, getTauriInvoke } from "@/lib/desktop/tauri";
import { activeTerminalSession, useTerminalSessionStore } from "@/lib/work/terminal-sessions";
import { resolveSessionAppearance, watchSessionAppearance } from "@/lib/work/terminal-appearance";
import type { Project, ShellEffect } from "@inneranimalmedia/agentsam-local-shared";
import type { Terminal } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";

import { canAttachAuthorizedTerminal } from "@inneranimalmedia/agentsam-ide/terminal";
import { AGENTSAMD_TOKEN_KEY } from "./agentsamd-client.ts";
import { discoverLocalRuntime } from "@/lib/work/workspace-fs";

function getStoredAgentsamdToken(): string | null {
  try {
    return localStorage.getItem(AGENTSAMD_TOKEN_KEY);
  } catch {
    return null;
  }
}

async function ensureDesktopAgentsamdToken(): Promise<string | null> {
  const invoke = getTauriInvoke();
  if (!invoke) return null;
  try {
    const handshake = (await invoke("ensure_agentsamd", {})) as { ok?: boolean };
    if (!handshake?.ok) return null;
    const token = String(await invoke("agentsamd_pairing_token", {})).trim();
    if (!/^[a-f0-9]{64}$/i.test(token)) return null;
    return token;
  } catch {
    return null;
  }
}

function promptForAgentsamdToken(): string | null {
  try {
    const token = window.prompt(
      "agentsamd detected on this machine. Paste its pairing token (printed when it started, or in ~/.agentsam/agentsamd.token) to attach a real shell:",
    );
    const trimmed = token?.trim();
    if (trimmed) {
      localStorage.setItem(AGENTSAMD_TOKEN_KEY, trimmed);
      return trimmed;
    }
  } catch {
    /* prompt unavailable or user declined */
  }
  return null;
}

async function postJson(url: string, body: unknown) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as {
    error?: string;
    url?: string;
    sha?: string;
    files?: number;
    line?: string;
    status?: string;
    id?: string;
  };
  if (!res.ok) throw new Error(json.error || `Request failed ${res.status}`);
  return json;
}

type CfFeedEvent =
  | { type: "log"; line: string }
  | { type: "done"; ok: true; url: string; id: string; project: string; files: number }
  | { type: "done"; ok: false; error: string };

async function streamCloudflareDeploy(
  body: unknown,
  onLog: (line: string) => void,
): Promise<Extract<CfFeedEvent, { type: "done" }>> {
  const res = await fetch("/api/cloudflare", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...((body as object) ?? {}), stream: true, action: "deploy" }),
  });
  if (!res.ok || !res.body) {
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(json.error || `Deploy failed ${res.status}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let final: Extract<CfFeedEvent, { type: "done" }> | null = null;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const event = JSON.parse(trimmed) as CfFeedEvent;
        if (event.type === "log") onLog(event.line);
        else final = event;
      } catch {
        onLog(trimmed);
      }
    }
  }
  if (!final) throw new Error("Deploy stream ended without a result");
  return final;
}

function writeLines(term: { writeln: (s: string) => void }, text: string) {
  if (!text) return;
  for (const line of text.split("\n")) term.writeln(line);
}

type ProjectGetter = () => Project | null;

type TerminalRuntime = {
  sessionId: string;
  term: Terminal;
  fit: FitAddon;
  run: (line: string) => Promise<void>;
  host: HTMLElement | null;
  park: DocumentFragment;
  observer: ResizeObserver | null;
  resizeFrame?: number;
  refCount: number;
  getProject: ProjectGetter;
  resize?: () => void;
  /** Stops following per-session appearance changes (see terminal-appearance.ts). */
  stopAppearance?: () => void;
};

const runtimes = new Map<string, TerminalRuntime>();
const bootstraps = new Map<string, Promise<TerminalRuntime>>();

async function createRuntime(sessionId: string, getProject: ProjectGetter): Promise<TerminalRuntime> {
  const [{ Terminal }, { FitAddon }, { WebLinksAddon }] = await Promise.all([
    import("@xterm/xterm"),
    import("@xterm/addon-fit"),
    import("@xterm/addon-web-links"),
  ]);
  await import("@xterm/xterm/css/xterm.css");

  const park = document.createDocumentFragment();
  // Theme default -> named profile -> this session's override. Never the active session's.
  const appearance = resolveSessionAppearance(sessionId);
  const term = new Terminal({
    cursorBlink: true,
    convertEol: true,
    fontSize: appearance.fontSize,
    fontFamily: appearance.fontFamily,
    fontWeight: appearance.fontWeight,
    fontWeightBold: Math.min(900, Math.max(700, appearance.fontWeight + 200)),
    lineHeight: appearance.lineHeight,
    minimumContrastRatio: appearance.minimumContrastRatio,
    theme: appearance.theme,
    scrollback: 2000,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon());
  term.attachCustomKeyEventHandler((event) => {
    if (event.type !== "keydown" || !event.metaKey) return true;
    if (event.key.toLowerCase() === "c" && term.hasSelection()) {
      void navigator.clipboard.writeText(term.getSelection());
      return false;
    }
    // Native paste is delivered to xterm's focused textarea via the paste event.
    // Async clipboard.readText() requests extra browser permission and can duplicate paste.
    if (event.key.toLowerCase() === "v") return true;
    return true;
  });

  const mount = document.createElement("div");
  mount.className = "terminal-runtime-root h-full w-full";
  park.appendChild(mount);
  term.open(mount);

  const history: string[] = [];
  let histIndex = -1;
  let buffer = "";
  let busy = false;
  const queued: string[] = [];

  const prompt = () => {
    const cwd = promptPath(getProject()?.cwd || "/");
    term.write(`\x1b[38;2;196;184;168msam\x1b[0m \x1b[38;2;138;127;114m${cwd}\x1b[0m $ `);
  };

  const applyEffect = async (proj: Project, effect?: ShellEffect): Promise<Project> => {
    if (!effect) return proj;
    const store = useWorkStore.getState();
    switch (effect.type) {
      case "clear":
        term.reset();
        return proj;
      case "open-file": {
        const file = proj.files.find((f) => f.path === effect.path);
        if (file) store.selectFile(file.id);
        navigateApp("/files");
        return proj;
      }
      case "open-browser":
        store.openSideTab("browser", {
          title: effect.title ?? "Preview",
          srcdoc: effect.srcdoc ?? null,
          url: effect.url ?? "",
          ephemeral: false,
        });
        navigateApp("/browse");
        return proj;
      case "vibe":
        void store.send(store.activeChatId, "chat", effect.prompt);
        navigateApp({ to: "/chats/$chatId", params: { chatId: store.activeChatId } });
        return proj;
      case "download-zip": {
        const bytes = zipProject(proj.files, proj.name);
        downloadBytes(bytes, `${slugify(proj.name)}.zip`, "application/zip");
        return proj;
      }
      case "set-secret":
        writeSecrets({ [effect.key]: effect.value });
        return proj;
      case "github-push": {
        const token = readSecrets().githubToken;
        if (!token) {
          term.writeln("No GitHub token. Open Ship or: export GITHUB_TOKEN=…");
          store.setSettingsOpen(true);
          return proj;
        }
        const owner = proj.deploy.githubOwner.trim();
        const repo = proj.deploy.githubRepo.trim() || slugify(proj.name);
        if (!owner) {
          term.writeln("Set GitHub owner in Ship, or: git remote add origin https://github.com/owner/repo.git");
          navigateApp("/ship");
          return proj;
        }
        try {
          const result = await postJson("/api/github", {
            token,
            owner,
            repo,
            branch: proj.deploy.githubBranch || "main",
            message: effect.message,
            files: proj.files.map((f) => ({ path: f.path, content: f.content })),
          });
          const url = result.url ?? `https://github.com/${owner}/${repo}`;
          term.writeln(`remote: ${url}`);
          term.writeln(`${result.files ?? proj.files.length} files  ${result.sha ?? ""}`);
          const next: Project = {
            ...proj,
            deploy: { ...proj.deploy, githubOwner: owner, githubRepo: repo, lastGithubUrl: url, lastGithubAt: Date.now() },
            files: [
              ...proj.files,
              {
                id: uid(),
                path: `.agentsam/deploys/github-${Date.now()}.log`,
                language: languageFromPath("log"),
                content: `Pushed ${result.files ?? proj.files.length} files\n${url}\n${result.sha ?? ""}`,
                updatedAt: Date.now(),
                kind: "deploy",
                origin: "deploy",
                title: "GitHub push",
                url,
              },
            ],
          };
          toast("Pushed to GitHub");
          return next;
        } catch (err) {
          term.writeln(err instanceof Error ? err.message : "push failed");
          return proj;
        }
      }
      case "cloudflare-whoami": {
        const token = readSecrets().cloudflareToken;
        if (!token) {
          term.writeln("No Cloudflare token. Open Ship or: export CLOUDFLARE_API_TOKEN=…");
          store.setSettingsOpen(true);
          return proj;
        }
        try {
          const result = await postJson("/api/cloudflare", { action: "whoami", token });
          term.writeln(result.line ?? `token ${result.status ?? "ok"}`);
        } catch (err) {
          term.writeln(err instanceof Error ? err.message : "whoami failed");
        }
        return proj;
      }
      case "cloudflare-deploy": {
        const token = readSecrets().cloudflareToken;
        if (!token) {
          term.writeln("No Cloudflare token. Open Ship or: export CLOUDFLARE_API_TOKEN=…");
          store.setSettingsOpen(true);
          return proj;
        }
        const accountId = proj.deploy.cloudflareAccountId.trim();
        if (!accountId) {
          term.writeln("Set Cloudflare account id in Ship.");
          navigateApp("/ship");
          return proj;
        }
        const name = proj.deploy.cloudflareProject.trim() || slugify(proj.name);
        try {
          const final = await streamCloudflareDeploy(
            {
              token,
              accountId,
              projectName: name,
              files: proj.files.map((f) => ({ path: f.path, content: f.content })),
            },
            (line) => term.writeln(line),
          );
          if (!final.ok) {
            term.writeln(final.error);
            return proj;
          }
          const url = final.url;
          term.writeln(`live · ${final.files} files → ${url}`);
          toast("Deployed to Cloudflare Pages");
          return {
            ...proj,
            deploy: {
              ...proj.deploy,
              cloudflareProject: name,
              lastCloudflareUrl: url,
              lastCloudflareAt: Date.now(),
            },
            files: [
              ...proj.files,
              {
                id: uid(),
                path: `.agentsam/deploys/cloudflare-${Date.now()}.log`,
                language: "plaintext",
                content: `Deployed ${final.files} files\n${url}\n${final.id}`,
                updatedAt: Date.now(),
                kind: "deploy",
                origin: "deploy",
                title: "Cloudflare Pages",
                url,
              },
            ],
          };
        } catch (err) {
          term.writeln(err instanceof Error ? err.message : "deploy failed");
          return proj;
        }
      }
    }
    return proj;
  };

  const run = async (line: string) => {
    if (busy) {
      queued.push(line);
      return;
    }
    const project = getProject();
    if (!project) {
      term.writeln("Connect an authorized workspace to run a real PTY.");
      return;
    }
    busy = true;
    try {
      const result = runCommand(project, line);
      writeLines(term, result.stdout);
      writeLines(term, result.stderr);
      const next = await applyEffect(result.project, result.effect);
      useWorkStore.getState().patchProject(next.id, next);
    } catch (err) {
      term.writeln(err instanceof Error ? err.message : "command failed");
    } finally {
      busy = false;
      const nextLine = queued.shift();
      if (nextLine != null) {
        await run(nextLine);
        return;
      }
      prompt();
    }
  };

  const project0 = getProject();
  const tauriInvoke = getTauriInvoke();
  const browserHost = typeof window !== "undefined" ? window.location.hostname : "";
  const isLoopbackBrowser = ["localhost", "127.0.0.1", "::1"].includes(browserHost);
  const isHostedWeb = !tauriInvoke && !isLoopbackBrowser;
  const terminalSession = useTerminalSessionStore.getState().sessions.find(s => s.id === sessionId) ?? activeTerminalSession();

  // Terminal authorization is machine/session-scoped. A project grants filesystem
  // access and a preferred cwd; it is not required to open a shell on a paired host.
  // The authenticated terminal/connect endpoint (or native agentsamd pairing) still
  // enforces the runtime grant. Never substitute a virtual shell for a missing grant.

  type HostedTerminalConnect = {
    ok?: boolean;
    error?: string;
    ws_url?: string;
    session_id?: string;
    connection_id?: string;
    instance_id?: string;
    instance_kind?: string;
    runtime_label?: string;
    cwd?: string | null;
    shell?: string | null;
  };

  let hostedConnect: HostedTerminalConnect | null = null;
  let hostedConnectError = "";
  if (isHostedWeb) {
    try {
      const requestBody: Record<string, unknown> = {
        kind: terminalSession.lane,
        client_id: sessionId,
        pty_slot: `slot_${terminalSession.ptySlot}`,
        cols: term.cols,
        rows: term.rows,
      };
      if (terminalSession.connectionId && terminalSession.connectionId !== "runtime-auto") {
        requestBody.connection_id = terminalSession.connectionId;
      }
      if (terminalSession.runtimeProviderId) requestBody.runtime_provider_id = terminalSession.runtimeProviderId;
      if (terminalSession.executionLocation) requestBody.execution_location = terminalSession.executionLocation;
      if (terminalSession.isolationMode) requestBody.isolation_mode = terminalSession.isolationMode;
      if (terminalSession.cwd) requestBody.cwd = terminalSession.cwd;
      const response = await fetch("/api/agent/terminal/connect", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(requestBody),
      });
      const payload = (await response.json().catch(() => ({}))) as HostedTerminalConnect;
      if (response.ok && payload.ok && payload.ws_url) hostedConnect = payload;
      else hostedConnectError = String(payload.error || `terminal_connect_${response.status}`);
    } catch (error) {
      hostedConnectError = error instanceof Error ? error.message : "terminal_connect_failed";
    }
  }

  // Direct loopback probing is only valid for desktop/local-browser hosts.
  let runtimeBase = project0?.runtimeBaseUrl;
  let runtimeCap = project0?.runtimeCapability;
  if (!isHostedWeb) {
    const probe = await discoverLocalRuntime(runtimeBase, project0?.workspaceRoot);
    runtimeBase = null;
    runtimeCap = null;
    if (probe.ok && probe.capability) {
      runtimeBase = probe.baseUrl;
      runtimeCap = probe.capability;
      if (project0?.kind === "filesystem") {
        useWorkStore.getState().patchProject(project0.id, {
          runtimeBaseUrl: probe.baseUrl,
          runtimeCapability: probe.capability,
          workspaceId: probe.workspace_id,
        });
      }
      term.writeln(`Connected to AgentSam local workspace on :${new URL(probe.baseUrl).port || "80"} — authorized filesystem and PTY.`);
    }
  }
  let usingAgentsamd = false;
  const desktopAgentsamdToken = !runtimeBase && !isHostedWeb ? await ensureDesktopAgentsamdToken() : null;
  let agentsamdToken: string | null = desktopAgentsamdToken;
  if (desktopAgentsamdToken && !runtimeBase) {
    runtimeBase = "http://127.0.0.1:18765";
    runtimeCap = runtimeCap || "local";
    usingAgentsamd = true;
  }
  if (!runtimeBase && !isHostedWeb) {
    try {
      const amd = await fetch("http://127.0.0.1:18765/health", { signal: AbortSignal.timeout(600) });
      if (amd.ok) {
        const token = desktopAgentsamdToken ?? getStoredAgentsamdToken() ?? promptForAgentsamdToken();
        if (token) {
          agentsamdToken = token;
          runtimeBase = "http://127.0.0.1:18765";
          runtimeCap = runtimeCap || "local";
          usingAgentsamd = true;
          term.writeln("Detected agentsamd on :18765 — using real PTY (not Scratch).");
        } else {
          term.writeln("agentsamd detected but not paired — pairing token needed for a real shell.");
        }
      }
    } catch {
      /* daemon optional for virtual */
    }
  }

  const useRealPty = canAttachAuthorizedTerminal({
    hostedWebsocketUrl: hostedConnect?.ws_url,
    runtimeBaseUrl: runtimeBase,
    runtimeCapability: runtimeCap,
  });

  if (isHostedWeb && !useRealPty) {
    const detail = hostedConnectError || "terminal_connection_missing";
    term.writeln("Unable to connect to an authorized runtime.");
    term.writeln(`Use Machines & Runtimes to select or enroll a machine, then retry.  ·  ${detail}`);
    useTerminalSessionStore.getState().patchSession(sessionId, {
      state: "disconnected",
      runtimeLabel: "No runtime connected",
      error: detail,
    });
    return {
      sessionId,
      term,
      fit,
      run: async () => {
        term.writeln("No runtime connected.");
      },
      host: null,
      park,
      observer: null,
      refCount: 0,
      getProject,
    };
  }

  if (!project0 && !useRealPty) {
    term.writeln("No authorized terminal runtime is connected.");
    term.writeln("Open Machines & Runtimes to connect a computer, then retry Terminal.");
    useTerminalSessionStore.getState().patchSession(sessionId, {
      state: "disconnected",
      runtimeLabel: "Runtime connection required",
      error: "terminal_runtime_required",
    });
    return {
      sessionId,
      term,
      fit,
      run: async () => {
        term.writeln("Connect an authorized runtime to open a real PTY.");
      },
      host: null,
      park,
      observer: null,
      refCount: 0,
      getProject,
    };
  }

  if (project0?.kind === "filesystem" && !useRealPty) {
    term.writeln("Filesystem workspace requires a live local runtime + capability.");
    term.writeln("Run `agentsam start-local` from the workspace root, then reopen this project.");
    term.writeln("Virtual shell is disabled for filesystem projects (no silent fallback).");
    return {
      sessionId,
      term,
      fit,
      run: async () => {
        term.writeln("PTY unavailable — filesystem mode refuses virtual shell.");
      },
      host: null,
      park,
      observer: null,
      refCount: 0,
      getProject,
    };
  }

  if (useRealPty && (runtimeBase || hostedConnect?.ws_url)) {
    const base = String(runtimeBase || "").replace(/\/$/, "");
    const wsUrl = hostedConnect?.ws_url || base.replace(/^http/, "ws");
    let resolvedCwd = hostedConnect?.cwd || terminalSession.cwd ||
      (terminalSession.cwdMode === "machine" ? "" : project0?.workspaceRoot || "");
    if (!resolvedCwd && usingAgentsamd) {
      const nativeContext = await getDesktopWorkspaceContext();
      resolvedCwd = nativeContext?.default_cwd || "";
    }
    const cwdParam = encodeURIComponent(resolvedCwd);
    const cap = encodeURIComponent(String(runtimeCap || "local"));
    let socket: WebSocket | null = null;
    try {
      if (hostedConnect?.ws_url) {
        socket = new WebSocket(hostedConnect.ws_url);
      } else if (usingAgentsamd) {
        const token = encodeURIComponent(agentsamdToken || "");
        socket = new WebSocket(`${wsUrl}/v1/pty?token=${token}&cwd=${cwdParam}`);
      } else {
        socket = new WebSocket(`${wsUrl}/?cwd=${cwdParam}&cols=80&rows=24&capability=${cap}`);
      }
    } catch (err) {
      term.writeln(
        `PTY attach failed: ${err instanceof Error ? err.message : String(err)}.`,
      );
      if (isHostedWeb || project0?.kind === "filesystem") {
        term.writeln(
          isHostedWeb
            ? "Hosted Web Terminal requires a connected runtime; no virtual shell fallback is allowed."
            : "Filesystem mode does not fall back to the Scratch virtual shell.",
        );
        return {
          sessionId,
          term,
          fit,
          run: async () => {
            term.writeln("PTY unavailable — refuse virtual shell.");
          },
          host: null,
          park,
          observer: null,
          refCount: 0,
          getProject,
        };
      }
      term.writeln("Falling back to Scratch (virtual) shell.");
      // continue to virtual shell below
    }

    if (socket) {
      socket.binaryType = "arraybuffer";
      let ptySessionId: string | null = hostedConnect?.session_id || null;
      socket.onopen = () => {
        const runtimeLabel = hostedConnect?.runtime_label || (usingAgentsamd ? "Local runtime" : "AgentSam runtime");
        useTerminalSessionStore.getState().patchSession(sessionId, {
          state: "connected",
          connectionId: hostedConnect?.connection_id || terminalSession.connectionId,
          instanceId: hostedConnect?.instance_id || terminalSession.instanceId,
          runtimeLabel,
          cwd: resolvedCwd || undefined,
          shell: hostedConnect?.shell || "zsh",
          error: undefined,
        });
        term.writeln(`${runtimeLabel}  ·  ${resolvedCwd || "Home"}`);
        if (usingAgentsamd && socket && socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
        }
      };
      socket.onmessage = (ev) => {
        if (typeof ev.data === "string") {
          if (ev.data.startsWith("{")) {
            try {
              const msg = JSON.parse(ev.data) as {
                type?: string;
                session_id?: string;
                root?: string;
                workspace_id?: string;
                code?: string;
                message?: string;
                exit_code?: number;
              };
              if (msg.type === "session_id" || msg.type === "workspace_identity") {
                if (msg.session_id) ptySessionId = msg.session_id;
                return;
              }
              if (msg.type === "error") {
                useTerminalSessionStore.getState().patchSession(sessionId, {
                  state: "error",
                  error: msg.message || msg.code || "PTY error",
                });
                term.writeln(`PTY error: ${msg.code || ""} ${msg.message || ""}`);
                return;
              }
              if (msg.type === "exit") {
                useTerminalSessionStore.getState().patchSession(sessionId, { state: "exited" });
                term.writeln(`\r\nshell exited (code ${msg.exit_code ?? "?"})`);
                return;
              }
            } catch {
              /* raw */
            }
          }
          term.write(ev.data);
          return;
        }
        term.write(new TextDecoder().decode(ev.data as ArrayBuffer));
      };
      socket.onerror = () => {
        useTerminalSessionStore.getState().patchSession(sessionId, { state: "error", error: "PTY socket error" });
        term.writeln(
          isHostedWeb
            ? "PTY socket error — connected runtime is unreachable."
            : "PTY socket error — is `agentsam start-local` running?",
        );
      };
      socket.onclose = () => {
        useTerminalSessionStore.getState().patchSession(sessionId, { state: "disconnected" });
        term.writeln("\r\nPTY disconnected.");
      };

      term.onData((data) => {
        if (socket && socket.readyState === WebSocket.OPEN) socket.send(data);
      });

      const runtime: TerminalRuntime = {
        sessionId,
        term,
        fit,
        run: async (line) => {
          if (socket && socket.readyState === WebSocket.OPEN) {
            socket.send(`${line}\r`);
          }
        },
        host: null,
        park,
        observer: null,
        refCount: 0,
        getProject,
        resize: () => {
          if (socket && socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
          }
        },
      };
      (runtime as TerminalRuntime & { _ptyCleanup?: () => void; _ptySessionId?: string | null })._ptyCleanup = () => {
        try {
          socket?.close();
        } catch {
          /* ignore */
        }
      };
      (runtime as TerminalRuntime & { _ptySessionId?: string | null })._ptySessionId = ptySessionId;
      return runtime;
    }
  }

  // Never fall back to a simulated shell with fabricated command output.
  term.writeln("No real PTY connected.");
  term.writeln("Run `agentsam start-local` from your Git worktree, open Files → Host, then reconnect Terminal.");
  useTerminalSessionStore.getState().patchSession(sessionId, {
    state: "disconnected",
    runtimeLabel: "PTY required",
    error: "real_pty_required",
  });
  return {
    sessionId,
    term,
    fit,
    run: async () => {
      term.writeln("Real PTY required — simulated Scratch CLI is disabled.");
    },
    host: null,
    park,
    observer: null,
    refCount: 0,
    getProject,
  };
}

async function ensureRuntime(sessionId: string, getProject: ProjectGetter): Promise<TerminalRuntime> {
  const existing = runtimes.get(sessionId);
  if (existing) {
    existing.getProject = getProject;
    return existing;
  }
  let boot = bootstraps.get(sessionId);
  if (!boot) {
    boot = createRuntime(sessionId, getProject).then((runtime) => {
      runtimes.set(sessionId, runtime);
      runtime.stopAppearance = watchSessionAppearance(sessionId, (next) => {
        runtime.term.options.theme = next.theme;
        runtime.term.options.fontSize = next.fontSize;
        runtime.term.options.fontFamily = next.fontFamily;
        runtime.term.options.fontWeight = next.fontWeight;
        runtime.term.options.fontWeightBold = Math.min(900, Math.max(700, next.fontWeight + 200));
        runtime.term.options.lineHeight = next.lineHeight;
        runtime.term.options.minimumContrastRatio = next.minimumContrastRatio;
        if (!runtime.host?.isConnected) return;
        try {
          runtime.fit.fit();
          runtime.resize?.();
        } catch {
          /* The next ResizeObserver tick refits once the host is measurable. */
        }
      });
      bootstraps.delete(sessionId);
      return runtime;
    });
    bootstraps.set(sessionId, boot);
  }
  const runtime = await boot;
  runtime.getProject = getProject;
  return runtime;
}

export async function attachSharedTerminal(
  host: HTMLElement,
  getProject: ProjectGetter,
  sessionId = activeTerminalSession().id,
): Promise<{ run: (line: string) => Promise<void>; term: Terminal }> {
  const runtime = await ensureRuntime(sessionId, getProject);
  runtime.refCount += 1;
  runtime.getProject = getProject;

  if (runtime.host !== host) {
    runtime.observer?.disconnect();
    if (runtime.resizeFrame !== undefined) cancelAnimationFrame(runtime.resizeFrame);
    runtime.resizeFrame = undefined;
    runtime.observer = null;
    const root = runtime.term.element;
    if (root) host.appendChild(root);
    runtime.host = host;
    runtime.observer = new ResizeObserver(() => {
      // Coalesce measurement events; report PTY dimensions only when rows/cols change.
      if (runtime.resizeFrame !== undefined) return;
      runtime.resizeFrame = requestAnimationFrame(() => {
        runtime.resizeFrame = undefined;
        if (runtime.host !== host || !host.isConnected || !host.clientWidth || !host.clientHeight) return;
        try {
          const previousCols = runtime.term.cols;
          const previousRows = runtime.term.rows;
          runtime.fit.fit();
          if (runtime.term.cols !== previousCols || runtime.term.rows !== previousRows) runtime.resize?.();
        } catch {
          /* Detached or not yet measurable; the next observation will retry. */
        }
      });
    });
    runtime.observer.observe(host);
  }

  try {
    runtime.fit.fit();
    runtime.resize?.();
  } catch {
    /* ignore */
  }
  runtime.term.focus();
  return { run: runtime.run, term: runtime.term };
}

export function detachSharedTerminal(host: HTMLElement, sessionId = activeTerminalSession().id) {
  const runtime = runtimes.get(sessionId);
  if (!runtime) return;
  runtime.refCount = Math.max(0, runtime.refCount - 1);
  if (runtime.host !== host) return;
  runtime.observer?.disconnect();
  if (runtime.resizeFrame !== undefined) cancelAnimationFrame(runtime.resizeFrame);
  runtime.resizeFrame = undefined;
  runtime.observer = null;
  const root = runtime.term.element;
  if (root) runtime.park.appendChild(root);
  runtime.host = null;
}

export function getSharedTerminalRun(sessionId = activeTerminalSession().id) {
  return runtimes.get(sessionId)?.run ?? null;
}

/** Shell ▸ Clear Scrollback: drops history for one session; the live prompt line stays. */
export function clearTerminalScrollback(sessionId = activeTerminalSession().id): boolean {
  const runtime = runtimes.get(sessionId);
  if (!runtime) return false;
  runtime.term.clear();
  return true;
}
