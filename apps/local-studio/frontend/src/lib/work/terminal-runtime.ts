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

import { canAttachAuthorizedTerminal, usesHostedTerminalTransport } from "@inneranimalmedia/agentsam-ide/terminal";
import { discoverLocalRuntime, DEFAULT_LOCAL_WORKSPACE_URL } from "@/lib/work/workspace-fs";
import { agentsamdFetch } from "@/lib/work/agentsamd-client";
import {
  ATTACH_CONFIRM_TIMEOUT_MS,
  attachFallbackPatch,
  decideAttachMessage,
  terminalShellMatches,
  hostedTerminalConnectBody,
  terminalCloseRequest,
  terminalRecordBody,
  terminalRecordCloseUrl,
  TERMINAL_RECORD_URL,
  terminalHeaderRoute,
  TerminalFrameDecoder,
  type TerminalControlMessage,
} from "@/lib/work/terminal-attach";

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
  useTerminalSessionStore.getState().patchSession(sessionId, { state: "connecting", error: undefined });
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
  // The hidden PTY textarea is not a document/form field. Disable spelling,
  // substitutions and AutoFill hints without affecting IME or terminal input.
  term.textarea?.setAttribute("autocomplete", "off");
  term.textarea?.setAttribute("autocorrect", "off");
  term.textarea?.setAttribute("autocapitalize", "off");
  term.textarea?.setAttribute("spellcheck", "false");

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
          term.writeln("Set GitHub owner in Settings → Keys, or: git remote add origin https://github.com/owner/repo.git");
          navigateApp("/admin/settings/keys");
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
          term.writeln("Set Cloudflare account id in Settings → Keys.");
          navigateApp("/admin/settings/keys");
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
  const useHostedTransport = usesHostedTerminalTransport({ hostedWeb: isHostedWeb, ...terminalSession });

  // Terminal authorization is machine/session-scoped. A project grants filesystem
  // access and a preferred cwd; it is not required to open a shell on a paired host.
  // The authenticated terminal/connect endpoint (or native agentsamd pairing) still
  // enforces the runtime grant. Never substitute a virtual shell for a missing grant.

  type HostedTerminalConnect = {
    ok?: boolean;
    error?: string;
    ws_url?: string;
    session_id?: string;
    terminal_session_id?: string | null;
    session_record?: { state?: string; error?: string; terminal_session_id?: string | null };
    connection_id?: string;
    instance_id?: string;
    instance_kind?: string;
    runtime_label?: string;
    cwd?: string | null;
    shell?: string | null;
  };

  let hostedConnect: HostedTerminalConnect | null = null;
  let hostedConnectError = "";
  if (useHostedTransport) {
    try {
      const requestBody = hostedTerminalConnectBody({
        lane: terminalSession.lane,
        surface: tauriInvoke ? "desktop" : "web",
        clientId: sessionId,
        ptySlot: terminalSession.ptySlot,
        cols: term.cols,
        rows: term.rows,
        connectionId: terminalSession.connectionId,
        runtimeProviderId: terminalSession.runtimeProviderId,
        executionLocation: terminalSession.executionLocation,
        isolationMode: terminalSession.isolationMode,
        cwd: terminalSession.cwd,
        shell: terminalSession.shell,
        runtimeSessionId: terminalSession.runtimeSessionId,
        terminalSessionRecordId: terminalSession.terminalSessionRecordId,
      });
      const response = await fetch("/api/agent/terminal/connect", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(requestBody),
      });
      const payload = (await response.json().catch(() => ({}))) as HostedTerminalConnect;
      const explicitTarget = terminalSession.connectionId !== 'runtime-auto' ? terminalSession.connectionId : null;
      if (response.ok && payload.ok && payload.ws_url && explicitTarget && payload.connection_id !== explicitTarget) {
        hostedConnectError = 'terminal_connection_target_mismatch';
      } else if (response.ok && payload.ok && payload.ws_url) {
        hostedConnect = payload;
        // Persist the hosted PTY identity now, not only if a later
        // session_attached frame happens to arrive: reconnect and close
        // both need the daemon session id and the terminal_sessions row.
        useTerminalSessionStore.getState().patchSession(sessionId, {
          state: "connecting",
          runtimeTransport: "hosted",
          runtimeSessionId: payload.session_id || terminalSession.runtimeSessionId,
          terminalSessionRecordId: payload.terminal_session_id
            || payload.session_record?.terminal_session_id
            || terminalSession.terminalSessionRecordId,
          connectionId: payload.connection_id || terminalSession.connectionId,
          instanceId: payload.instance_id || terminalSession.instanceId,
          runtimeLabel: payload.runtime_label || terminalSession.runtimeLabel,
          cwd: payload.cwd || terminalSession.cwd,
          shell: terminalSession.shell || payload.shell || undefined,
        });
        if (payload.session_record?.state === "unavailable") {
          term.writeln(`Terminal session is live but was not recorded (${payload.session_record.error || "record unavailable"}); reconnect/close may not find its durable record.`);
        }
      } else hostedConnectError = String(payload.error || `terminal_connect_${response.status}`);
    } catch (error) {
      hostedConnectError = error instanceof Error ? error.message : "terminal_connect_failed";
    }
  }

  // A paired machine daemon is the one local runtime for terminals and files.
  // A project only supplies an optional starting directory; it never gates PTY access.
  let runtimeBase: string | null = null;
  let runtimeCap: string | null = null;
  let usingAgentsamd = false;
  let agentsamdToken: string | null = null;
  if (!useHostedTransport) {
    const probe = await discoverLocalRuntime(project0?.runtimeBaseUrl, project0?.workspaceRoot);
    if (probe.ok && probe.capability) {
      runtimeBase = probe.baseUrl;
      runtimeCap = probe.capability;
      agentsamdToken = probe.capability;
      usingAgentsamd = true;
      if (project0?.kind === "filesystem") {
        useWorkStore.getState().patchProject(project0.id, {
          runtimeBaseUrl: probe.baseUrl,
          runtimeCapability: probe.capability,
          workspaceId: undefined,
        });
      }
      term.writeln(`Connected to agentsamd machine runtime on :${new URL(probe.baseUrl).port || "80"}.`);
    } else if (probe.error === "agentsamd_pairing_required") {
      term.writeln("Pair this computer with AgentSam to open a real terminal.");
    } else if (probe.error !== "agentsamd_unavailable") {
      term.writeln(`AgentSam machine runtime unavailable: ${probe.error}.`);
    }
  }

  const useRealPty = canAttachAuthorizedTerminal({
    hostedWebsocketUrl: hostedConnect?.ws_url,
    runtimeBaseUrl: runtimeBase,
    runtimeCapability: runtimeCap,
  });

  if (useHostedTransport && !useRealPty) {
    const detail = hostedConnectError || "terminal_connection_missing";
    term.writeln(detail === 'terminal_connection_target_mismatch' ? 'The runtime returned a different machine than the one selected. Connection refused.' : 'No runtime is connected to this account yet.');
    term.writeln("Open Machines & Runtimes to connect one. Adding your own machine is optional.");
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
    term.writeln("A local filesystem project requires a paired agentsamd machine runtime.");
    term.writeln("Pair this computer with AgentSam, then reopen the project.");
    term.writeln("Virtual shell is disabled for filesystem projects (no silent fallback).");
    useTerminalSessionStore.getState().patchSession(sessionId, { state: "disconnected", error: "terminal_runtime_required" });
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
        const sessionParam = terminalSession.runtimeSessionId ? `&session_id=${encodeURIComponent(terminalSession.runtimeSessionId)}` : "";
        const shellParam = terminalSession.shell ? `&shell=${encodeURIComponent(terminalSession.shell)}` : "";
        socket = new WebSocket(`${wsUrl}/v1/pty?token=${token}&cwd=${cwdParam}&cols=${term.cols}&rows=${term.rows}${sessionParam}${shellParam}`);
      } else {
        socket = new WebSocket(`${wsUrl}/?cwd=${cwdParam}&cols=80&rows=24&capability=${cap}`);
      }
    } catch (err) {
      term.writeln(
        `PTY attach failed: ${err instanceof Error ? err.message : String(err)}.`,
      );
      if (isHostedWeb || project0?.kind === "filesystem") {
        useTerminalSessionStore.getState().patchSession(sessionId, { state: "error", error: "PTY attach failed" });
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
      // Expected PTY identity: the id ExecOS just issued, else the persisted
      // daemon session we asked to reattach. Connected requires a matching
      // session_attached frame; socket-open alone is only "connecting".
      let ptySessionId: string | null = hostedConnect?.session_id || terminalSession.runtimeSessionId || null;
      const headerRoute = terminalHeaderRoute({
        lane: terminalSession.lane,
        runtimeTransport: hostedConnect ? "hosted" : usingAgentsamd ? "native" : terminalSession.runtimeTransport,
        executionLocation: terminalSession.executionLocation,
        isolationMode: terminalSession.isolationMode,
        runtimeProviderId: terminalSession.runtimeProviderId,
      });
      const runtimeLabel = hostedConnect?.runtime_label || `${headerRoute.label} runtime`;
      let attachConfirmed = false;
      let shellRejected = false;
      let attachTimer: ReturnType<typeof setTimeout> | null = null;
      const clearAttachTimer = () => {
        if (attachTimer) { clearTimeout(attachTimer); attachTimer = null; }
      };
      socket.onopen = () => {
        useTerminalSessionStore.getState().patchSession(sessionId, {
          state: "connecting",
          runtimeTransport: hostedConnect ? "hosted" : "native",
          runtimeSessionId: ptySessionId || undefined,
          connectionId: hostedConnect?.connection_id || terminalSession.connectionId,
          instanceId: hostedConnect?.instance_id || terminalSession.instanceId,
          runtimeLabel,
          cwd: resolvedCwd || undefined,
          shell: terminalSession.shell || hostedConnect?.shell || undefined,
          error: undefined,
        });
        if (usingAgentsamd && socket && socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
        }
        clearAttachTimer();
        attachTimer = setTimeout(() => {
          if (attachConfirmed) return;
          // Documented ExecOS fallback: ExecOS may never send
          // session_attached. The socket is open and usable, but the
          // attach is unproven, so this is degraded — never "connected".
          useTerminalSessionStore.getState().patchSession(sessionId, attachFallbackPatch(runtimeLabel));
          term.writeln(`${runtimeLabel}  ·  ${resolvedCwd || "Home"}  ·  attach unconfirmed (no session_attached frame)`);
        }, ATTACH_CONFIRM_TIMEOUT_MS);
      };
      // Control frames (session_attached, exit, error, …) are consumed by
      // the UI in every delivery shape — text, binary, glued to shell
      // output, or split across frames — and never printed as raw JSON.
      const frameDecoder = new TerminalFrameDecoder();
      // One spine: a daemon-created PTY (native desktop/in-app, or a hosted
      // connect whose record failed) is recorded on terminal_sessions as
      // soon as attach proves its id, so web/CLI list, reattach and close
      // the same row. Recording never blocks or kills the live shell; a
      // failure is said out loud in the terminal.
      let recordAttemptedFor: string | null = null;
      const recordSession = (daemonSessionId: string, cwd?: string, shell?: string) => {
        const current = useTerminalSessionStore.getState().sessions.find(item => item.id === sessionId);
        if (current?.terminalSessionRecordId && hostedConnect) return;
        if (recordAttemptedFor === daemonSessionId && current?.terminalSessionRecordId) return;
        recordAttemptedFor = daemonSessionId;
        void fetch(TERMINAL_RECORD_URL, {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify(terminalRecordBody({
            surface: getTauriInvoke() ? "desktop" : "web",
            daemonSessionId,
            clientId: sessionId,
            ptySlot: terminalSession.ptySlot,
            cols: term.cols,
            rows: term.rows,
            connectionId: hostedConnect?.connection_id || current?.connectionId || terminalSession.connectionId,
            cwd: cwd || resolvedCwd || undefined,
            shell: shell || hostedConnect?.shell || terminalSession.shell || undefined,
          })),
        }).then(async (response) => {
          const payload = (await response.json().catch(() => ({}))) as {
            terminal_session_id?: string; connection_id?: string; error?: string;
          };
          if (response.ok && payload.terminal_session_id) {
            useTerminalSessionStore.getState().patchSession(sessionId, {
              terminalSessionRecordId: payload.terminal_session_id,
              connectionId: payload.connection_id || current?.connectionId || terminalSession.connectionId,
            });
          } else {
            term.writeln(`Terminal session is live but was not recorded (${payload.error || `record_http_${response.status}`}); web/CLI will not see it until recording succeeds.`);
          }
        }).catch((error) => {
          term.writeln(`Terminal session is live but was not recorded (${error instanceof Error ? error.message : "record_failed"}); web/CLI will not see it until recording succeeds.`);
        });
      };
      const settleRecord = (reason: "process_exited" | "daemon_restarted") => {
        const current = useTerminalSessionStore.getState().sessions.find(item => item.id === sessionId);
        if (!current?.terminalSessionRecordId) return;
        void fetch(terminalRecordCloseUrl(current.terminalSessionRecordId), {
          method: "DELETE",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ reason, daemon_closed: true }),
        }).catch(() => { /* row expires/sweeps; the shell state is already shown */ });
      };
      const handleControl = (msg: TerminalControlMessage) => {
        const decision = decideAttachMessage(ptySessionId, msg);
        if (decision.kind === "connected") {
          if (!terminalShellMatches(terminalSession.shell, msg.shell)) {
            shellRejected = true;
            clearAttachTimer();
            ptySessionId = decision.sessionId;
            const error = `terminal_shell_mismatch: requested ${terminalSession.shell}; runtime reported ${msg.shell || "no shell"}. Update the native runtime before retrying.`;
            useTerminalSessionStore.getState().patchSession(sessionId, {
              state: "error", runtimeSessionId: decision.sessionId, error,
            });
            term.writeln(error);
            try { socket?.close(); } catch { /* preserve the identity for explicit close */ }
            return;
          }
          attachConfirmed = true;
          clearAttachTimer();
          ptySessionId = decision.sessionId;
          useTerminalSessionStore.getState().patchSession(sessionId, {
            state: "connected",
            runtimeTransport: hostedConnect ? "hosted" : "native",
            runtimeSessionId: decision.sessionId,
            daemonPid: decision.pid,
            daemonStartedAt: decision.startedAt,
            runtimeLabel,
            cwd: msg.cwd || resolvedCwd || undefined,
            shell: msg.shell || terminalSession.shell || undefined,
            error: undefined,
          });
          term.writeln(`${runtimeLabel}  ·  ${msg.cwd || resolvedCwd || "Home"}${decision.pid ? `  ·  pid ${decision.pid}` : ""}`);
          recordSession(decision.sessionId, msg.cwd, msg.shell);
          return;
        }
        if (decision.kind === "mismatch") {
          clearAttachTimer();
          useTerminalSessionStore.getState().patchSession(sessionId, {
            state: "error",
            error: `pty_session_mismatch: expected ${decision.expected}, daemon attached ${decision.received}; refusing to substitute a different shell.`,
          });
          term.writeln("PTY attach mismatch — the daemon attached a different session than requested. Socket closed; retry to reattach the recorded session.");
          try { socket?.close(); } catch { /* ignore */ }
          return;
        }
        if (decision.kind === "daemon_restarted") {
          clearAttachTimer();
          settleRecord("daemon_restarted");
          // Closed, not reconnected: clear the dead identity so the
          // Retry action ("Start new shell") creates a fresh PTY.
          useTerminalSessionStore.getState().patchSession(sessionId, {
            state: "disconnected",
            runtimeSessionId: undefined,
            terminalSessionRecordId: undefined,
            daemonPid: undefined,
            daemonStartedAt: undefined,
            error: `daemon_restarted: ${decision.message}`,
          });
          term.writeln(`\r\n${decision.message}`);
          return;
        }
        if (decision.kind === "error") {
          clearAttachTimer();
          useTerminalSessionStore.getState().patchSession(sessionId, {
            state: "error",
            error: decision.message,
          });
          term.writeln(`PTY error: ${decision.code} ${decision.message}`);
          return;
        }
        if (msg.type === "exit" || msg.type === "closed") {
          clearAttachTimer();
          if (msg.type === "exit") settleRecord("process_exited");
          useTerminalSessionStore.getState().patchSession(sessionId, {
            state: msg.type === "exit" ? "exited" : "disconnected",
          });
          term.writeln(msg.type === "exit" ? `\r\nshell exited (code ${msg.exit_code ?? "?"})` : "\r\nPTY session closed.");
        }
        // Any other control frame (heartbeat, resize_ack, an id-less
        // session_attached, …) is consumed silently: attach truth comes
        // only from a matching session_attached, never from printing JSON.
      };
      socket.onmessage = (ev) => {
        if (shellRejected) return;
        const { controls, output } = frameDecoder.push(
          typeof ev.data === "string" ? ev.data : (ev.data as ArrayBuffer),
        );
        for (const control of controls) handleControl(control);
        if (output != null && output.length) term.write(output);
      };
      socket.onerror = () => {
        if (shellRejected) return;
        clearAttachTimer();
        const session = useTerminalSessionStore.getState().sessions.find(item => item.id === sessionId);
        if (session?.error?.startsWith("daemon_restarted:")) return;
        useTerminalSessionStore.getState().patchSession(sessionId, { state: "error", error: "PTY socket error" });
        term.writeln(
          isHostedWeb
            ? "PTY socket error — connected runtime is unreachable."
            : "PTY socket error — agentsamd is not reachable. Reconnect this computer and retry.",
        );
      };
      socket.onclose = () => {
        clearAttachTimer();
        const session = useTerminalSessionStore.getState().sessions.find(item => item.id === sessionId);
        // Socket close is a detach: the daemon process and its persisted
        // session id survive for reattach. Only explicit close kills it.
        if (session && session.state !== "error" && session.state !== "exited"
          && !session.error?.startsWith("daemon_restarted:")) {
          useTerminalSessionStore.getState().patchSession(sessionId, { state: "disconnected" });
        }
        term.writeln("\r\nPTY disconnected (detached; the shell keeps running until you close the tab).");
      };

      const canSendInput = () => !shellRejected && (!terminalSession.shell || attachConfirmed);
      term.onData((data) => {
        if (canSendInput() && socket && socket.readyState === WebSocket.OPEN) socket.send(data);
      });

      const runtime: TerminalRuntime = {
        sessionId,
        term,
        fit,
        run: async (line) => {
          if (canSendInput() && socket && socket.readyState === WebSocket.OPEN) {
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
        clearAttachTimer();
        try {
          if (socket) {
            socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
            socket.close();
          }
        } catch {
          /* ignore */
        }
      };
      Object.defineProperty(runtime, "_ptySessionId", { get: () => ptySessionId });
      return runtime;
    }
  }

  // Never fall back to a simulated shell with fabricated command output.
  term.writeln("No real PTY connected.");
  term.writeln("Pair this computer with AgentSam, then reconnect Terminal.");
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
    }).catch(error => {
      bootstraps.delete(sessionId);
      useTerminalSessionStore.getState().patchSession(sessionId, { state: "error", error: "Terminal initialization failed" });
      throw error;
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

/** Detach only: park the pane. The daemon PTY keeps running and its
 * persisted session id reattaches on return; closing the tab kills it. */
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

/** Retry only the failed viewport. Keep its machine and PTY identity, and do
 * not delete the daemon process or reload the surrounding application. */
export async function retrySharedTerminal(sessionId: string, fallbackHost?: HTMLElement | null, fallbackProject?: ProjectGetter): Promise<boolean> {
  const session = useTerminalSessionStore.getState().sessions.find(item => item.id === sessionId);
  const runtime = runtimes.get(sessionId) as (TerminalRuntime & { _ptyCleanup?: () => void }) | undefined;
  const host = runtime?.host?.isConnected ? runtime.host : fallbackHost;
  const getProject = runtime?.getProject ?? fallbackProject;
  if (!session || !getProject || !host?.isConnected || bootstraps.has(sessionId) ||
      session.state === "connecting" || session.state === "connected") return false;
  useTerminalSessionStore.getState().patchSession(sessionId, { state: "connecting", error: undefined });
  if (runtime) {
    runtime._ptyCleanup?.();
    runtime.observer?.disconnect();
    if (runtime.resizeFrame !== undefined) cancelAnimationFrame(runtime.resizeFrame);
    runtime.stopAppearance?.();
    runtime.term.dispose();
    runtimes.delete(sessionId);
  }
  try {
    const next = await ensureRuntime(sessionId, getProject);
    if (!next.host && host.isConnected &&
        useTerminalSessionStore.getState().sessions.some(item => item.id === sessionId)) {
      await attachSharedTerminal(host, getProject, sessionId);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Close = kill the daemon-owned process when the user closes a terminal
 * tab. Hosted sessions close through the account backend (terminal_sessions
 * row + ExecOS); native sessions kill the daemon PTY and settle the same
 * row. Detach (pane unmount, socket drop, retry) never calls this and
 * keeps the shell running.
 */
export async function closeSharedTerminalSession(sessionId: string): Promise<boolean> {
  const session = useTerminalSessionStore.getState().sessions.find(item => item.id === sessionId);
  const runtime = runtimes.get(sessionId) as (TerminalRuntime & { _ptyCleanup?: () => void }) | undefined;
  try {
    const browserHost = typeof window !== "undefined" ? window.location.hostname : "";
    const hostedWeb = !getTauriInvoke() && !["localhost", "127.0.0.1", "::1"].includes(browserHost);
    const request = session ? terminalCloseRequest({
      lane: session.lane,
      runtimeTransport: session.runtimeTransport,
      runtimeSessionId: session.runtimeSessionId,
      terminalSessionRecordId: session.terminalSessionRecordId,
      hostedWeb,
      usesHostedTransport: usesHostedTerminalTransport({ hostedWeb, ...session }),
    }) : { kind: "none" as const };
    if (request.kind === "hosted_record" || request.kind === "hosted_daemon") {
      const response = await fetch(request.url, {
        method: "DELETE",
        credentials: "same-origin",
        headers: { Accept: "application/json" },
      });
      if (!response.ok && response.status !== 404) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string; execos?: { state?: string; error?: string } };
        throw new Error(
          `Could not close hosted terminal session (${response.status})`
          + `${payload.error ? `: ${payload.error}` : ""}`
          + `${payload.execos?.error ? ` · ExecOS: ${payload.execos.error}` : ""}.`,
        );
      }
    } else if (request.kind === "native_daemon") {
      const response = await agentsamdFetch(request.path, {
        method: "DELETE",
      }, { baseUrl: DEFAULT_LOCAL_WORKSPACE_URL });
      if (!response.ok && response.status !== 404) {
        throw new Error(`Could not close terminal session (${response.status}).`);
      }
      if (request.recordUrl) {
        const recordResponse = await fetch(request.recordUrl, {
          method: "DELETE",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ reason: "user_closed", daemon_closed: true }),
        });
        if (!recordResponse.ok && recordResponse.status !== 404) {
          const payload = (await recordResponse.json().catch(() => ({}))) as { error?: string };
          throw new Error(
            `Terminal closed on this computer, but its session record could not be settled (${recordResponse.status})`
            + `${payload.error ? `: ${payload.error}` : ""}.`,
          );
        }
      }
    }
  } catch (error) {
    toast.error(error instanceof Error ? error.message : "Could not close terminal session.");
    return false;
  }
  runtime?._ptyCleanup?.();
  runtime?.observer?.disconnect();
  runtime?.stopAppearance?.();
  runtime?.term.dispose();
  runtimes.delete(sessionId);
  bootstraps.delete(sessionId);
  return true;
}

export function getSharedTerminalRun(sessionId = activeTerminalSession().id) {
  const session = useTerminalSessionStore.getState().sessions.find(item => item.id === sessionId);
  if (session?.state !== "connected") return null;
  return runtimes.get(sessionId)?.run ?? null;
}

/** Shell ▸ Clear Scrollback: drops history for one session; the live prompt line stays. */
export function clearTerminalScrollback(sessionId = activeTerminalSession().id): boolean {
  const runtime = runtimes.get(sessionId);
  if (!runtime) return false;
  runtime.term.clear();
  return true;
}

/** Only explicit user actions can copy or paste the active terminal buffer. */
export async function terminalClipboardAction(sessionId: string, action: "copy" | "paste" | "select_all" | "copy_output"): Promise<boolean> {
  const runtime = runtimes.get(sessionId);
  if (!runtime) return false;
  try {
    const term = runtime.term;
    if (action === "select_all") term.selectAll();
    else if (action === "paste") { term.focus(); term.paste(await navigator.clipboard.readText()); }
    else if (action === "copy") {
      if (!term.hasSelection()) return false;
      await navigator.clipboard.writeText(term.getSelection());
    } else {
      const buffer = term.buffer.active;
      const lines: string[] = [];
      for (let i = 0; i < buffer.length; i++) lines.push(buffer.getLine(i)?.translateToString(true) ?? "");
      await navigator.clipboard.writeText(lines.join("\n"));
    }
    return true;
  } catch (error) {
    toast.error("Clipboard access failed: " + String(error));
    return false;
  }
}
