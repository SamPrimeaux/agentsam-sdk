import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertCircle, ArrowLeft, LoaderCircle } from "lucide-react";
import { WorkflowStudio } from "@inneranimalmedia/agentsam-workbench/workflows";
import type { WorkflowActionCatalog, WorkflowGraph, WorkflowRunSummary, WorkflowStudioHost } from "@inneranimalmedia/agentsam-workbench/workflows";
import type { WorkProject, WorkWorkflowSummary, WorkflowProjectHost } from "../../contracts/index";
import { WorkflowsSurface } from "./WorkflowsSurface";

export function ProjectWorkflowsPanel({ project, host }: { project: WorkProject; host?: WorkflowProjectHost }) {
  const accountId = project.accountId || "";
  const [items, setItems] = useState<WorkWorkflowSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [workflow, setWorkflow] = useState<WorkflowGraph | null>(null);
  const [workflowLoading, setWorkflowLoading] = useState(false);
  const [workflowError, setWorkflowError] = useState<string | null>(null);
  const [lastRun, setLastRun] = useState<WorkflowRunSummary | null>(null);
  const [actionCatalog, setActionCatalog] = useState<WorkflowActionCatalog>({ available: false, capabilities: [], tools: [] });
  const [catalogError, setCatalogError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!accountId) {
      setItems([]);
      setError("This project does not have a verified account owner yet. Workflows stay unavailable until project ownership is confirmed.");
      setLoading(false);
      return;
    }
    if (!host) {
      setItems([]);
      setError("The project workflow host is not available in this workspace.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      setItems(await host.list(project.id, accountId));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load project workflows.");
    } finally {
      setLoading(false);
    }
  }, [accountId, host, project.id]);

  useEffect(() => {
    void refresh();
    setCatalogError(null);
    setActionCatalog({ available: false, capabilities: [], tools: [] });
    if (host?.actionCatalog && accountId) {
      void host.actionCatalog(accountId).then(setActionCatalog).catch(cause => {
        setCatalogError(cause instanceof Error ? cause.message : "Connected action catalog is unavailable.");
      });
    }
  }, [accountId, host, refresh]);

  const toSummary = useCallback((graph: WorkflowGraph): WorkWorkflowSummary => ({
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
    updatedAt: null,
  }), []);

  const createWorkflow = useCallback(async () => {
    if (!host || !accountId) throw new Error("A verified project account is required to create a workflow.");
    const graph = await host.create(project.id, accountId, project.name);
    if (graph.projectId !== project.id) throw new Error("The new workflow was not attached to this project.");
    await refresh();
    return toSummary(graph);
  }, [accountId, host, project.id, project.name, refresh, toSummary]);

  const openWorkflow = useCallback(async (item: WorkWorkflowSummary) => {
    if (!host || !accountId) throw new Error("A verified project account is required to open this workflow.");
    setWorkflowLoading(true);
    setWorkflowError(null);
    setLastRun(null);
    try {
      const graph = await host.load(item.id, project.id, accountId);
      if (graph.projectId !== project.id) throw new Error("This workflow is not attached to the current project.");
      setWorkflow(graph);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Could not open the workflow canvas.";
      setWorkflowError(message);
      throw cause instanceof Error ? cause : new Error(message);
    } finally {
      setWorkflowLoading(false);
    }
  }, [accountId, host, project.id]);

  const runWorkflow = useCallback(async (item: WorkWorkflowSummary) => {
    if (!host || !accountId) throw new Error("A verified project account is required to run this workflow.");
    const graph = await host.load(item.id, project.id, accountId);
    if (graph.projectId !== project.id) throw new Error("This workflow is not attached to the current project.");
    const started = await host.run(graph, accountId);
    const editor = host.editor(accountId);
    const run = editor.getRun ? await editor.getRun(graph, started.id).catch(() => started) : started;
    setLastRun(run);
    await refresh();
  }, [accountId, host, project.id, refresh]);

  const studioHost = useMemo<WorkflowStudioHost>(() => {
    if (!host || !accountId) return {};
    const base = host.editor(accountId);
    return {
      saveDraft: async graph => {
        if (!base.saveDraft) throw new Error("Workflow saving is not available in this workspace.");
        const saved = await base.saveDraft(graph);
        setWorkflow(saved);
        await refresh();
        return saved;
      },
      validate: async graph => {
        if (!base.validate) return { ok: false, issues: [{ severity: "error", code: "host_validation_unavailable", message: "Server-side workflow validation is unavailable." }] };
        return base.validate(graph);
      },
      activate: async graph => {
        if (!base.activate) throw new Error("Workflow publishing is not available in this workspace.");
        const active = await base.activate(graph);
        setWorkflow(active);
        await refresh();
        return active;
      },
      getRun: base.getRun,
      controlRun: base.controlRun,
      decideApproval: base.decideApproval,
      run: async (graph, input) => {
        if (!base.run) throw new Error("Workflow execution is not available in this workspace.");
        const run = await base.run(graph, input);
        setLastRun(run);
        await refresh();
        return run;
      },
    };
  }, [accountId, host, refresh]);

  if (workflowLoading) {
    return <section className="agentsam-work aw-project-workflows__loading"><LoaderCircle size={18} className="aw-project-workflows__spinner" />Opening workflow canvas…</section>;
  }

  if (workflow) {
    return (
      <section className="agentsam-work aw-project-workflows">
        <div className="aw-project-workflows__editor-topbar">
          <button type="button" className="aw-btn aw-btn--secondary" onClick={() => { setWorkflow(null); setLastRun(null); setWorkflowError(null); }}>
            <ArrowLeft size={15} /> Back to project workflows
          </button>
          <span>{project.name}</span>
        </div>
        <div className="aw-project-workflows__runtime-note" role="note">
          <strong>Execution boundary:</strong> the current runner supports a single unconditional path of Agent and Output steps, with up to five Agent steps. Action, branch, approval, parallel and join nodes remain non-runnable until their executors are implemented.
        </div>
        {workflowError ? <div className="aw-project-workflows__error" role="alert"><AlertCircle size={15} />{workflowError}</div> : null}
        {catalogError ? <div className="aw-project-workflows__error" role="status"><AlertCircle size={15} />Connected action catalog unavailable: {catalogError}</div> : null}
        <div className="aw-project-workflows__editor">
          <WorkflowStudio
            hideIdentity
            workflow={workflow}
            host={studioHost}
            readOnly={workflow.lifecycle !== "draft" || actionCatalog.permissions?.canEdit !== true}
            capabilities={actionCatalog.capabilities}
            tools={actionCatalog.tools}
            canRun={actionCatalog.permissions?.canRun === true}
            canApprove={actionCatalog.permissions?.canApprove === true}
            agentProfiles={[]}
            run={lastRun}
            runSteps={lastRun?.steps ?? []}
            onChange={setWorkflow}
            onClose={() => { setWorkflow(null); setLastRun(null); setWorkflowError(null); }}
          />
        </div>
      </section>
    );
  }

  return (
    <section className="agentsam-work aw-project-workflows">
      <WorkflowsSurface
        items={items}
        loading={loading}
        error={error}
        selectedId={null}
        eyebrow={project.name}
        title="Project workflows"
        description="Execution plans attached to this project. Runs retain their project association for history and review."
        createLabel="New workflow"
        onCreate={createWorkflow}
        onOpen={openWorkflow}
        onRun={runWorkflow}
        onRetry={() => void refresh()}
      />
    </section>
  );
}
