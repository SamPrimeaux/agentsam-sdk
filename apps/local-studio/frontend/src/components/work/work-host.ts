import { createHttpWorkHost, createWorkCrud } from "@inneranimalmedia/agentsam-work/client";
import { useWorkStore } from "@/lib/work/store";

import { listLocalWorkspaceArtifacts } from "@/lib/work/local-artifacts";
import { openLibraryArtifact } from "@/lib/work/artifact-launcher";
import { localStudioProjectChats } from "@/lib/project-chat-links";
import { downloadProjectContextFile, removeProjectContextFiles, stageProjectContextFiles } from "@/lib/content/chat-images";
import { isPackagedDesktop, openExternalUrl } from "@/lib/desktop/tauri";
import type { WorkHost, WorkProject, WorkProjectApp, WorkSnapshot, WorkMailMessage, WorkWorkflowSummary, WorkflowProjectHost } from "@inneranimalmedia/agentsam-work/contracts";
import type { WorkflowActionCatalog, WorkflowGraph, WorkflowRunControl, WorkflowRunSummary, WorkflowStudioHost, WorkflowValidationResult } from "@inneranimalmedia/agentsam-workbench/workflows";

/** Work reads from the live account-owned HTTP or desktop host. */

/** Host-owned project app registration: project IDs always come from the Work registry. */
function studioProjectApps(project: WorkProject): WorkProjectApp[] {
  const tags = new Set((project.tags ?? []).map((tag) => tag.toLowerCase()));
  if (!["cad", "bim", "samsketch"].some((tag) => tags.has(tag))) return [];
  return [{
    id: "cad-studio",
    label: "Open CAD Studio",
    description: "Open this project's registered drawings and 3D revisions",
    href: "/admin/cad?project=" + encodeURIComponent(project.id),
  }];
}

let sharedHttpWorkHost: WorkHost | null = null;
let sharedDesktopWorkHost: WorkHost | null = null;

const WORK_MAIL_CONNECTION_KEY = "agentsam.work.mail.connection";
const WORK_NAV_COLLAPSED_KEY = "agentsam.work.nav.collapsed";

function readStoredMailConnectionId(): string {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(WORK_MAIL_CONNECTION_KEY) || "";
  } catch {
    return "";
  }
}

function writeStoredMailConnectionId(value: string): void {
  if (typeof window === "undefined") return;
  try {
    if (value) window.localStorage.setItem(WORK_MAIL_CONNECTION_KEY, value);
    else window.localStorage.removeItem(WORK_MAIL_CONNECTION_KEY);
  } catch {
    // Preference persistence is best-effort; OAuth authority remains server-side.
  }
}

async function cloudflareEmailApi<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch("/api/mail/cloudflare" + path, {
    method,
    credentials: "same-origin",
    cache: "no-store",
    headers: body !== undefined ? { "content-type": "application/json" } : undefined,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const payload = await response.json().catch(() => ({})) as { error?: string } & T;
  if (!response.ok) throw new Error(payload.error || "cloudflare_email_request_failed");
  return payload as T;
}

export function readStoredNavCollapsed(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const stored = window.localStorage.getItem(WORK_NAV_COLLAPSED_KEY);
    return stored === null ? window.innerWidth >= 1024 : stored === "1";
  } catch {
    return false;
  }
}

export function writeStoredNavCollapsed(value: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(WORK_NAV_COLLAPSED_KEY, value ? "1" : "0");
  } catch {
    // Best-effort UI preference.
  }
}

function gmailConnectionReturnUrl(): string {
  return "agentsamstudio://connection/callback?provider=google_gmail";
}

function cloudflareConnectionReturnUrl(): string {
  return "agentsamstudio://connection/callback?provider=cloudflare";
}

export function isWorkConnectionDeepLink(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "agentsamstudio:" &&
      url.hostname === "connection" &&
      url.pathname === "/callback"
    );
  } catch {
    return false;
  }
}

function createDesktopWorkHost(): WorkHost {
  const request = async (path: string, method = "GET", body?: unknown) =>
    fetch(path, {
      method,
      credentials: "same-origin",
      headers: body !== undefined ? { "content-type": "application/json" } : undefined,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

  const json = async <T,>(response: Response): Promise<T> => {
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error((payload as { error?: string }).error || "HTTP " + response.status);
    }
    return payload as T;
  };

  const connectionRequest = async (path: string) =>
    fetch(path, { method: "GET", credentials: "same-origin", headers: { accept: "application/json" } });

  return {
    async snapshot(snapshotRequest = {}) {
      const params = new URLSearchParams();
      if (snapshotRequest.surface) params.set("surface", snapshotRequest.surface);
      if (snapshotRequest.from) params.set("from", snapshotRequest.from);
      if (snapshotRequest.to) params.set("to", snapshotRequest.to);
      const selected = snapshotRequest.mailConnectionId || readStoredMailConnectionId();
      if (selected) params.set("mail_connection", selected);
      const query = params.size ? "?" + params.toString() : "";
      const payload = await json<{ snapshot: Awaited<ReturnType<WorkHost["snapshot"]>> }>(
        await request("/api/work/snapshot" + query),
      );
      if (payload.snapshot.activeMailConnectionId) {
        writeStoredMailConnectionId(payload.snapshot.activeMailConnectionId);
      }
      if (snapshotRequest.surface === "mail") {
        const [mailResult, addressResult] = await Promise.all([
          json<{ threads: Array<Record<string, unknown>> }>(await request("/api/mail/threads")),
          json<{ addresses: Array<Record<string, unknown>> }>(await request("/api/mail/addresses")),
        ]);
        const mail = (mailResult.threads || []).map((item) => ({
          id: String(item.id || ""),
          threadId: String(item.threadId || ""),
          externalMessageId: item.externalMessageId == null ? undefined : String(item.externalMessageId),
          from: String(item.from || ""),
          to: String(item.to || ""),
          subject: String(item.subject || "(no subject)"),
          preview: String(item.preview || ""),
          body: String(item.body || ""),
          receivedLabel: String(item.receivedLabel || ""),
          unread: item.unread === true,
          starred: item.starred === true,
          archived: item.archived === true,
          direction: item.direction === "outbound" ? "outbound" as const : "inbound" as const,
          provider: String(item.provider || ""),
          hasAttachments: item.hasAttachments === true,
        }));
        const mailAddresses = (addressResult.addresses || []).map((item) => ({
          id: String(item.id || ""),
          address: String(item.address || ""),
          displayName: item.display_name == null ? null : String(item.display_name),
          provider: item.provider == null ? null : String(item.provider),
          status: String(item.status || "pending"),
          canSend: Number(item.can_send) === 1 || item.can_send === true,
          canReceive: Number(item.can_receive) === 1 || item.can_receive === true,
          agentId: item.agent_id == null ? null : String(item.agent_id),
        }));
        return { ...payload.snapshot, mail, mailAddresses };
      }
      return payload.snapshot;
    },
    ...createWorkCrud(request),
    ...localStudioProjectChats,
    projectApps: studioProjectApps,
    stageProjectContextFiles,
    removeProjectContextFiles,
    downloadProjectContextFile,
    async getMailThread(threadId) {
      const payload = await json<{ thread?: { id?: string; subject?: string }; messages?: WorkMailMessage[] }>(
        await request("/api/mail/threads/" + encodeURIComponent(threadId)),
      );
      return { id: String(payload.thread?.id || threadId), subject: String(payload.thread?.subject || ""),
        messages: payload.messages || [] };
    },
    async sendMail(input) {
      if (!input.addressId) throw new Error("Select an active sender address.");
      await json(await request("/api/mail/messages", "POST", {
        addressId: input.addressId,
        to: input.to.split(",").map((value) => value.trim()).filter(Boolean),
        subject: input.subject,
        text: input.body,
        ...(input.threadId ? { threadId: input.threadId } : {}),
        ...(input.inReplyTo ? { inReplyTo: input.inReplyTo } : {}),
      }));
    },
    async archiveMail(id) {
      await json(await request("/api/mail/messages/" + encodeURIComponent(id), "PATCH", { is_archived: true }));
    },
    async starMail(id, starred) {
      await json(await request("/api/mail/messages/" + encodeURIComponent(id), "PATCH", { is_starred: starred }));
    },
    async connectMail(provider = "google_gmail") {
      if (provider === "cloudflare") {
        const returnTo = encodeURIComponent(cloudflareConnectionReturnUrl());
        const path =
          "/api/connections/cloudflare/start" +
          "?capabilities=cloudflare.email.routing,cloudflare.email.sending" +
          "&return_to=" + returnTo +
          "&format=json";
        const payload = await json<{ authorize_url: string }>(await connectionRequest(path));
        await openExternalUrl(payload.authorize_url);
        return;
      }

      const payload = await json<{ authorize_url: string }>(
        await request("/api/work/gmail/oauth/start", "POST", {
          return_to: gmailConnectionReturnUrl(),
        }),
      );
      await openExternalUrl(payload.authorize_url);
    },
    async disconnectMail(connectionId) {
      await json(await request("/api/work/gmail/disconnect", "POST", {
        connection_id: connectionId || readStoredMailConnectionId(),
      }));
      if (!connectionId || readStoredMailConnectionId() === connectionId) {
        writeStoredMailConnectionId("");
      }
    },
    async getCloudflareEmailOverview() {
      return cloudflareEmailApi<import("@inneranimalmedia/agentsam-work/contracts").WorkCloudflareEmailOverview>("/domains");
    },
    async getCloudflareEmailDomain(zoneId) {
      const result = await cloudflareEmailApi<{ detail: import("@inneranimalmedia/agentsam-work/contracts").WorkCloudflareEmailDomainDetail }>("/domains/" + encodeURIComponent(zoneId));
      return result.detail;
    },
    async syncCloudflareEmailDomain(zoneId) {
      const result = await cloudflareEmailApi<{ detail: import("@inneranimalmedia/agentsam-work/contracts").WorkCloudflareEmailDomainDetail }>("/domains/" + encodeURIComponent(zoneId) + "/sync", "POST", {});
      return result.detail;
    },
    async enableCloudflareEmailRouting(zoneId) {
      const result = await cloudflareEmailApi<{ detail: import("@inneranimalmedia/agentsam-work/contracts").WorkCloudflareEmailDomainDetail }>("/domains/" + encodeURIComponent(zoneId) + "/routing/enable", "POST", {});
      return result.detail;
    },
    async previewCloudflareEmailSending(zoneId, name) {
      const result = await cloudflareEmailApi<{ preview: import("@inneranimalmedia/agentsam-work/contracts").WorkCloudflareEmailSendingPreview }>("/domains/" + encodeURIComponent(zoneId) + "/sending/preview", "POST", { ...(name ? { name } : {}) });
      return result.preview;
    },
    async enableCloudflareEmailSending(zoneId, name) {
      await cloudflareEmailApi("/domains/" + encodeURIComponent(zoneId) + "/sending", "POST", { ...(name ? { name } : {}) });
    },
    async createCloudflareEmailDestination(email) {
      await cloudflareEmailApi("/destinations", "POST", { email });
    },
    async createCloudflareEmailRule(zoneId, input) {
      await cloudflareEmailApi("/domains/" + encodeURIComponent(zoneId) + "/rules", "POST", input);
    },
    async updateCloudflareEmailRule(zoneId, ruleId, enabled) {
      await cloudflareEmailApi("/domains/" + encodeURIComponent(zoneId) + "/rules/" + encodeURIComponent(ruleId), "PATCH", { enabled });
    },
    async deleteCloudflareEmailRule(zoneId, ruleId) {
      await cloudflareEmailApi("/domains/" + encodeURIComponent(zoneId) + "/rules/" + encodeURIComponent(ruleId), "DELETE");
    },
    async selectMailConnection(connectionId) {
      await json(await request("/api/mail/addresses", "POST", { connectionId }));
      writeStoredMailConnectionId(connectionId);
    },
  };
}

/** Files are read from the actual authorized runtime's already-indexed file list.
 * This is browser-side only; never upload local paths, contents or capabilities to D1. */
function withIndexedLocalArtifacts(snapshot: WorkSnapshot): WorkSnapshot {
  const state = useWorkStore.getState();
  const localFiles = listLocalWorkspaceArtifacts(state.projects, state.chats);
  return { ...snapshot, artifacts: [...snapshot.artifacts, ...localFiles] };
}
type WorkflowRequestOptions = { method?: "GET" | "POST" | "PUT"; body?: unknown; idempotencyKey?: string };

async function workflowApi<T>(accountId: string, path: string, options: WorkflowRequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { "x-agentsam-account": accountId };
  if (options.body !== undefined) headers["content-type"] = "application/json";
  if (options.idempotencyKey) headers["idempotency-key"] = options.idempotencyKey;
  const response = await fetch(path, {
    method: options.method || "GET",
    credentials: "same-origin",
    cache: "no-store",
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  const payload = await response.json().catch(() => null) as (Record<string, unknown> | null);
  if (!response.ok) {
    const message = typeof payload?.error === "string" ? payload.error : `Workflow request failed (${response.status}).`;
    throw new Error(message);
  }
  return payload as T;
}

function createWorkflowProjectHost(): WorkflowProjectHost {
  const list = async (projectId: string, accountId: string): Promise<WorkWorkflowSummary[]> => {
    const query = new URLSearchParams({ lifecycle: "all", project_id: projectId });
    const graphs = await workflowApi<WorkflowGraph[]>(accountId, `/api/work/workflows?${query.toString()}`);
    const latestRuns = await Promise.all(graphs.map(async graph => {
      const params = new URLSearchParams({ workflow_id: graph.id, project_id: projectId, limit: "1" });
      try { return await workflowApi<WorkflowRunSummary[]>(accountId, `/api/work/workflows/runs?${params.toString()}`); }
      catch { return []; }
    }));
    return graphs.map((graph, index) => {
      const latest = latestRuns[index]?.[0];
      return {
        id: graph.id,
        workflowKey: graph.workflowKey,
        revision: graph.revision,
        scopeType: "account",
        projectId: graph.projectId || null,
        displayName: graph.displayName,
        description: graph.description || null,
        lifecycle: graph.lifecycle,
        nodeCount: graph.nodes.length,
        edgeCount: graph.edges.length,
        updatedAt: graph.updatedAt ?? null,
        latestRun: latest ? {
          id: latest.id, status: latest.status, triggerKind: latest.triggerKind || null,
          createdAt: latest.createdAt ?? null, durationMs: latest.durationMs ?? null,
        } : null,
      };
    });
  };

  const create = async (projectId: string, accountId: string, projectName: string): Promise<WorkflowGraph> => {
    const suffix = crypto.randomUUID().replaceAll("-", "");
    const name = projectName.trim().slice(0, 120) || "Project";
    const graph: WorkflowGraph = {
      id: `wf_${suffix}`, workflowKey: `project.workflow.${suffix.slice(0, 12)}`, revision: 0,
      scopeType: "account", accountId, projectId, displayName: `${name} workflow`,
      description: `Workflow attached to ${name}.`, lifecycle: "draft", entryNodeKey: null,
      inputSchema: { type: "object", properties: {}, additionalProperties: true },
      outputSchema: { type: "object", properties: {}, additionalProperties: true },
      metadata: { origin: "project-workspace" }, ui: {}, nodes: [], edges: [],
    };
    return workflowApi<WorkflowGraph>(accountId, "/api/work/workflows", { method: "PUT", body: graph });
  };

  const load = async (workflowId: string, projectId: string, accountId: string): Promise<WorkflowGraph> => {
    const query = new URLSearchParams({ lifecycle: "all", workflow_id: workflowId, project_id: projectId });
    const graphs = await workflowApi<WorkflowGraph[]>(accountId, `/api/work/workflows?${query.toString()}`);
    const graph = graphs[0];
    if (!graph || graph.projectId !== projectId) throw new Error("Workflow not found in this project.");
    return graph;
  };

  const actionCatalog = async (accountId: string): Promise<WorkflowActionCatalog> => {
    const result = await workflowApi<{
      actionCatalog?: WorkflowActionCatalog;
      permissions?: { canEdit?: boolean; canRun?: boolean; canApprove?: boolean; canManageGrants?: boolean };
    }>(accountId, "/api/work/workflows/context");
    return {
      ...(result.actionCatalog || { available: false, capabilities: [], tools: [] }),
      permissions: {
        canEdit: result.permissions?.canEdit === true,
        canRun: result.permissions?.canRun === true,
        canApprove: result.permissions?.canApprove === true,
        canManageGrants: result.permissions?.canManageGrants === true,
      },
    };
  };

  const editor = (accountId: string): WorkflowStudioHost => ({
    saveDraft: graph => workflowApi<WorkflowGraph>(accountId, "/api/work/workflows", { method: "PUT", body: graph }),
    validate: async graph => {
      const report = await workflowApi<{ runnable?: boolean; errors?: string[]; steps?: string[] }>(
        accountId, `/api/work/workflows/${encodeURIComponent(graph.id)}/analyze`, { method: "POST", body: {} },
      );
      const issues = (report.errors || []).map((message, index) => ({
        severity: "error" as const, code: `runtime_${index + 1}`, message,
      }));
      return { ok: report.runnable === true, issues } satisfies WorkflowValidationResult;
    },
    activate: async graph => {
      const report = await workflowApi<{ runnable?: boolean; errors?: string[] }>(
        accountId, `/api/work/workflows/${encodeURIComponent(graph.id)}/analyze`, { method: "POST", body: {} },
      );
      if (!report.runnable) throw new Error((report.errors || ["Workflow is not runnable by the current executor."]).join(" "));
      const result = await workflowApi<{ graph?: WorkflowGraph }>(
        accountId, `/api/work/workflows/${encodeURIComponent(graph.id)}/publish`, { method: "POST", body: { revision: graph.revision } },
      );
      if (!result.graph) throw new Error("The workflow publish operation returned no saved graph.");
      return result.graph;
    },
    getRun: async (graph, runId) => {
      const result = await workflowApi<{ run?: WorkflowRunSummary }>(accountId, `/api/work/workflows/${encodeURIComponent(graph.id)}/runs/${encodeURIComponent(runId)}`);
      if (!result.run) throw new Error("The workflow run receipt was not returned.");
      return result.run;
    },
    controlRun: async (graph, runId, control: WorkflowRunControl) => {
      const result = await workflowApi<{ run?: WorkflowRunSummary }>(accountId, `/api/work/workflows/${encodeURIComponent(graph.id)}/runs/${encodeURIComponent(runId)}/${control}`, { method: "POST", body: {} });
      if (!result.run) throw new Error("The workflow control did not return a run receipt.");
      return result.run;
    },
    decideApproval: async (graph, runId, approvalId, decision, note) => {
      const result = await workflowApi<{ run?: WorkflowRunSummary }>(accountId, `/api/work/workflows/${encodeURIComponent(graph.id)}/runs/${encodeURIComponent(runId)}/approvals/${encodeURIComponent(approvalId)}`, { method: "POST", body: { decision, ...(note ? { note } : {}) } });
      if (!result.run) throw new Error("The approval decision did not return a run receipt.");
      return result.run;
    },
    run: async (graph, input = {}) => {
      const runInput = { ...input };
      if (graph.workflowKey === "project.catch_up" && graph.projectId && !runInput.project_id) runInput.project_id = graph.projectId;
      const result = await workflowApi<{ run?: WorkflowRunSummary }>(
        accountId, `/api/work/workflows/${encodeURIComponent(graph.id)}/start`, {
          method: "POST", body: { input: runInput }, idempotencyKey: `workflow_run_${crypto.randomUUID()}`,
        },
      );
      if (!result.run) throw new Error("The workflow start operation returned no run receipt.");
      return result.run;
    },
  });

  return {
    list, create, load, editor, actionCatalog,
    run: async (graph, accountId) => {
      const host = editor(accountId);
      if (!host.run) throw new Error("Workflow execution is not available in this workspace.");
      return host.run(graph, graph.workflowKey === "project.catch_up" && graph.projectId ? { project_id: graph.projectId } : {});
    },
  };
}

/** Shared live projects/tickets authority for Work and the AgentSam composer. */
export function sharedLiveWorkHost(): WorkHost {
  if (isPackagedDesktop()) {
    if (!sharedDesktopWorkHost) {
      const desktop = createDesktopWorkHost();
      sharedDesktopWorkHost = {
        ...desktop,
        snapshot: async request => withIndexedLocalArtifacts(await desktop.snapshot(request)),
        openArtifact: openLibraryArtifact,
        workflowProjects: createWorkflowProjectHost(),
      };
    }
    return sharedDesktopWorkHost;
  }
  if (!sharedHttpWorkHost) {
    const base = createHttpWorkHost("");
    const host: WorkHost = {
      ...base,
      ...localStudioProjectChats,
      projectApps: studioProjectApps,
      openArtifact: openLibraryArtifact,
      stageProjectContextFiles,
      removeProjectContextFiles,
      downloadProjectContextFile,
      workflowProjects: createWorkflowProjectHost(),
      async snapshot(request = {}) {
        const selected = request.mailConnectionId || readStoredMailConnectionId();
        const snapshot = await base.snapshot({
          ...request,
          ...(selected ? { mailConnectionId: selected } : {}),
        });
        if (snapshot.activeMailConnectionId) {
          writeStoredMailConnectionId(snapshot.activeMailConnectionId);
        }
        if (request.surface === "mail") {
          const [mailResponse, addressResponse] = await Promise.all([
            fetch("/api/mail/threads", { credentials: "same-origin", cache: "no-store" }),
            fetch("/api/mail/addresses", { credentials: "same-origin", cache: "no-store" }),
          ]);
          if (!mailResponse.ok || !addressResponse.ok) throw new Error("mail_snapshot_unavailable");
          const mailPayload = await mailResponse.json() as { threads?: Array<Record<string, unknown>> };
          const addressPayload = await addressResponse.json() as { addresses?: Array<Record<string, unknown>> };
          const mail = (mailPayload.threads || []).map((item) => ({
            id: String(item.id || ""), threadId: String(item.threadId || ""),
            externalMessageId: item.externalMessageId == null ? undefined : String(item.externalMessageId),
            from: String(item.from || ""), to: String(item.to || ""),
            subject: String(item.subject || "(no subject)"), preview: String(item.preview || ""),
            body: String(item.body || ""), receivedLabel: String(item.receivedLabel || ""),
            unread: item.unread === true, starred: item.starred === true, archived: item.archived === true,
            direction: item.direction === "outbound" ? "outbound" as const : "inbound" as const,
            provider: String(item.provider || ""), hasAttachments: item.hasAttachments === true,
          }));
          const mailAddresses = (addressPayload.addresses || []).map((item) => ({
            id: String(item.id || ""), address: String(item.address || ""),
            displayName: item.display_name == null ? null : String(item.display_name),
            provider: item.provider == null ? null : String(item.provider), status: String(item.status || "pending"),
            canSend: Number(item.can_send) === 1 || item.can_send === true,
            canReceive: Number(item.can_receive) === 1 || item.can_receive === true,
            agentId: item.agent_id == null ? null : String(item.agent_id),
          }));
          return withIndexedLocalArtifacts({ ...snapshot, mail, mailAddresses });
        }
        return withIndexedLocalArtifacts(snapshot);
      },
      async connectMail(provider = "google_gmail") {
        if (provider === "cloudflare") {
          const params = new URLSearchParams({
            capabilities: "cloudflare.email.routing,cloudflare.email.sending",
            return_to: "/mail?cloudflare_email=1",
          });
          window.location.assign("/api/connections/cloudflare/start?" + params.toString());
          return;
        }

        const response = await fetch("/api/work/gmail/oauth/start", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ return_to: "/mail" }),
        });
        const payload = await response.json().catch(() => ({})) as { authorize_url?: string; error?: string };
        if (!response.ok || !payload.authorize_url) throw new Error(payload.error || "gmail_oauth_start_failed");
        window.location.assign(payload.authorize_url);
      },
      async getCloudflareEmailOverview() {
        return cloudflareEmailApi<import("@inneranimalmedia/agentsam-work/contracts").WorkCloudflareEmailOverview>("/domains");
      },
      async getCloudflareEmailDomain(zoneId) {
        const result = await cloudflareEmailApi<{ detail: import("@inneranimalmedia/agentsam-work/contracts").WorkCloudflareEmailDomainDetail }>("/domains/" + encodeURIComponent(zoneId));
        return result.detail;
      },
      async syncCloudflareEmailDomain(zoneId) {
        const result = await cloudflareEmailApi<{ detail: import("@inneranimalmedia/agentsam-work/contracts").WorkCloudflareEmailDomainDetail }>("/domains/" + encodeURIComponent(zoneId) + "/sync", "POST", {});
        return result.detail;
      },
      async enableCloudflareEmailRouting(zoneId) {
        const result = await cloudflareEmailApi<{ detail: import("@inneranimalmedia/agentsam-work/contracts").WorkCloudflareEmailDomainDetail }>("/domains/" + encodeURIComponent(zoneId) + "/routing/enable", "POST", {});
        return result.detail;
      },
      async previewCloudflareEmailSending(zoneId, name) {
        const result = await cloudflareEmailApi<{ preview: import("@inneranimalmedia/agentsam-work/contracts").WorkCloudflareEmailSendingPreview }>("/domains/" + encodeURIComponent(zoneId) + "/sending/preview", "POST", { ...(name ? { name } : {}) });
        return result.preview;
      },
      async enableCloudflareEmailSending(zoneId, name) {
        await cloudflareEmailApi("/domains/" + encodeURIComponent(zoneId) + "/sending", "POST", { ...(name ? { name } : {}) });
      },
      async createCloudflareEmailDestination(email) {
        await cloudflareEmailApi("/destinations", "POST", { email });
      },
      async createCloudflareEmailRule(zoneId, input) {
        await cloudflareEmailApi("/domains/" + encodeURIComponent(zoneId) + "/rules", "POST", input);
      },
      async updateCloudflareEmailRule(zoneId, ruleId, enabled) {
        await cloudflareEmailApi("/domains/" + encodeURIComponent(zoneId) + "/rules/" + encodeURIComponent(ruleId), "PATCH", { enabled });
      },
      async deleteCloudflareEmailRule(zoneId, ruleId) {
        await cloudflareEmailApi("/domains/" + encodeURIComponent(zoneId) + "/rules/" + encodeURIComponent(ruleId), "DELETE");
      },
      async disconnectMail(connectionId) {
        const response = await fetch("/api/work/gmail/disconnect", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ connection_id: connectionId || readStoredMailConnectionId() }),
        });
        if (!response.ok) throw new Error("gmail_disconnect_failed");
        if (!connectionId || readStoredMailConnectionId() === connectionId) {
          writeStoredMailConnectionId("");
        }
      },
      async selectMailConnection(connectionId) {
        const response = await fetch("/api/mail/addresses", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ connectionId }),
        });
        const payload = await response.json().catch(() => ({})) as { error?: string };
        if (!response.ok) throw new Error(payload.error || "gmail_mailbox_link_failed");
        writeStoredMailConnectionId(connectionId);
      },
      async getMailThread(threadId) {
        const response = await fetch("/api/mail/threads/" + encodeURIComponent(threadId), {
          credentials: "same-origin", cache: "no-store",
        });
        const payload = await response.json().catch(() => ({})) as {
          thread?: { id?: string; subject?: string };
          messages?: WorkMailMessage[];
          error?: string;
        };
        if (!response.ok) throw new Error(payload.error || "mail_thread_load_failed");
        return { id: String(payload.thread?.id || threadId), subject: String(payload.thread?.subject || ""),
          messages: payload.messages || [] };
      },
      async sendMail(input) {
        if (!input.addressId) throw new Error("Select an active sender address.");
        const response = await fetch("/api/mail/messages", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            addressId: input.addressId,
            to: input.to.split(",").map((value) => value.trim()).filter(Boolean),
            subject: input.subject,
            text: input.body,
            ...(input.threadId ? { threadId: input.threadId } : {}),
            ...(input.inReplyTo ? { inReplyTo: input.inReplyTo } : {}),
          }),
        });
        const payload = await response.json().catch(() => ({})) as { error?: string };
        if (!response.ok) throw new Error(payload.error || "mail_send_failed");
      },
      async archiveMail(id) {
        const response = await fetch("/api/mail/messages/" + encodeURIComponent(id), {
          method: "PATCH", credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ is_archived: true }),
        });
        if (!response.ok) throw new Error("mail_archive_failed");
      },
      async starMail(id, starred) {
        const response = await fetch("/api/mail/messages/" + encodeURIComponent(id), {
          method: "PATCH", credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ is_starred: starred }),
        });
        if (!response.ok) throw new Error("mail_star_failed");
      },
    };
    sharedHttpWorkHost = host;
  }
  return sharedHttpWorkHost;
}

