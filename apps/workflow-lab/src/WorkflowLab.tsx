import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import {
  AlertCircle,
  ArrowDownToLine,
  Check,
  ChevronDown,
  CircleDot,
  Clock3,
  Code2,
  FileJson,
  FilePlus2,
  FolderOpen,
  Moon,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sun,
  Workflow as WorkflowIcon,
  X,
} from "lucide-react";
import {
  WorkflowStudio,
} from "../../../packages/agentsam-workbench/dist/workflows/index.js";
import type {
  WorkflowGraph,
  WorkflowRunStep,
  WorkflowRunSummary,
  WorkflowStudioHost,
} from "../../../packages/agentsam-workbench/dist/workflows/types.js";
import {
  createBlankWorkflow,
  simulateWorkflow,
  slugifyWorkflowKey,
  validateLocalWorkflow,
} from "./runtime.mjs";

type WorkflowRecord = {
  slug: string;
  source: "sample" | "local";
  workflow: WorkflowGraph;
};

type RunRecord = {
  summary: WorkflowRunSummary;
  steps: WorkflowRunStep[];
  note: string;
};

type ApiResponse<T> = T & { error?: string };

const DEFAULT_INPUT = {
  brief: "Launch a new customer onboarding experience for independent creative businesses.",
  audience: "Small creative teams and independent operators",
  launchDate: "2027-01-15",
};

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  const payload = await response.json().catch(() => ({})) as ApiResponse<T>;
  if (!response.ok) throw new Error(payload.error || `Local workspace request failed (${response.status}).`);
  return payload;
}

function prettyTime(value?: number | null): string {
  if (!value) return "—";
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" }).format(value);
}

function downloadJson(name: string, value: unknown) {
  const blob = new Blob([`${JSON.stringify(value, null, 2)}\n`], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  URL.revokeObjectURL(url);
}

function isWorkflow(value: unknown): value is WorkflowGraph {
  if (!value || typeof value !== "object") return false;
  const graph = value as Partial<WorkflowGraph>;
  return typeof graph.workflowKey === "string" && typeof graph.displayName === "string" && Array.isArray(graph.nodes) && Array.isArray(graph.edges);
}

export function WorkflowLab() {
  const [records, setRecords] = useState<WorkflowRecord[]>([]);
  const [workflow, setWorkflow] = useState<WorkflowGraph | null>(null);
  const [savedSnapshot, setSavedSnapshot] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [consoleTab, setConsoleTab] = useState<"trace" | "input" | "json">("trace");
  const [testInput, setTestInput] = useState(() => JSON.stringify(DEFAULT_INPUT, null, 2));
  const [latestRun, setLatestRun] = useState<WorkflowRunSummary | null>(null);
  const [runSteps, setRunSteps] = useState<WorkflowRunStep[]>([]);
  const [runHistory, setRunHistory] = useState<RunRecord[]>([]);
  const [busy, setBusy] = useState(false);
  const importRef = useRef<HTMLInputElement>(null);

  const refreshRecords = useCallback(async () => {
    const result = await api<{ workflows: WorkflowRecord[] }>("/api/workflows");
    setRecords(result.workflows);
    return result.workflows;
  }, []);

  useEffect(() => {
    let cancelled = false;
    api<{ workflows: WorkflowRecord[] }>("/api/workflows")
      .then((result) => {
        if (cancelled) return;
        setRecords(result.workflows);
        const initial = result.workflows[0]?.workflow ?? createBlankWorkflow();
        setWorkflow(initial);
        setSavedSnapshot(JSON.stringify(initial));
      })
      .catch((error: unknown) => {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : "Could not load local workflows.");
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  const saveWorkflow = useCallback(async (graph: WorkflowGraph) => {
    const slug = slugifyWorkflowKey(graph.workflowKey);
    const nextGraph = { ...graph, revision: Math.max(1, Number(graph.revision || 0) + 1), updatedAt: Date.now() };
    const saved = await api<WorkflowRecord>(`/api/workflows/${slug}`, {
      method: "PUT",
      body: JSON.stringify(nextGraph),
    });
    setRecords((current) => {
      const next = current.filter((record) => record.slug !== saved.slug);
      next.push(saved);
      return next.sort((a, b) => a.workflow.displayName.localeCompare(b.workflow.displayName));
    });
    setSavedSnapshot(JSON.stringify(saved.workflow));
    setNotice(`Saved ${saved.workflow.displayName} to this local workspace.`);
    return saved.workflow;
  }, []);

  const runWorkflow = useCallback(async (graph: WorkflowGraph) => {
    let input: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(testInput);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Test input must be a JSON object.");
      input = parsed as Record<string, unknown>;
    } catch (error) {
      throw new Error(error instanceof Error ? error.message : "Test input must be valid JSON.");
    }
    const result = simulateWorkflow(graph, input);
    const record = { summary: result.summary, steps: result.steps, note: result.note };
    setLatestRun(result.summary);
    setRunSteps(result.steps);
    setRunHistory((current) => [record, ...current].slice(0, 12));
    setConsoleTab("trace");
    setConsoleOpen(true);
    setNotice("Local graph dry-run completed. No external actions were executed.");
    return result.summary;
  }, [testInput]);

  const host = useMemo<WorkflowStudioHost>(() => ({
    saveDraft: saveWorkflow,
    activate: async (graph) => {
      const validation = validateLocalWorkflow(graph, { forActivation: true });
      if (!validation.ok) {
        throw new Error(validation.issues.filter((issue) => issue.severity === "error").map((issue) => issue.message).join(" "));
      }
      return saveWorkflow({ ...graph, lifecycle: "active" });
    },
    run: runWorkflow,
  }), [saveWorkflow, runWorkflow]);

  const isDirty = Boolean(workflow && JSON.stringify(workflow) !== savedSnapshot);

  const selectWorkflow = (record: WorkflowRecord) => {
    if (workflow?.id === record.workflow.id) return;
    if (isDirty && !window.confirm("Discard unsaved workflow changes and switch workspaces?")) return;
    setWorkflow(record.workflow);
    setSavedSnapshot(JSON.stringify(record.workflow));
    setLatestRun(null);
    setRunSteps([]);
    setNotice(null);
  };

  const createWorkflow = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const graph = createBlankWorkflow();
      const created = await api<WorkflowRecord>("/api/workflows", { method: "POST", body: JSON.stringify(graph) });
      setRecords((current) => [...current.filter((record) => record.slug !== created.slug), created].sort((a, b) => a.workflow.displayName.localeCompare(b.workflow.displayName)));
      setWorkflow(created.workflow);
      setSavedSnapshot(JSON.stringify(created.workflow));
      setLatestRun(null);
      setRunSteps([]);
      setNotice("Created a new local workflow. Add steps in the canvas to get started.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not create a workflow.");
    } finally {
      setBusy(false);
    }
  };

  const importWorkflow = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setBusy(true);
    try {
      const parsed: unknown = JSON.parse(await file.text());
      if (!isWorkflow(parsed)) throw new Error("The selected file is not a workflow graph JSON file.");
      const imported = { ...parsed, id: `wf_import_${Date.now().toString(36)}`, lifecycle: "draft" as const, revision: 0 };
      const created = await api<WorkflowRecord>("/api/workflows", { method: "POST", body: JSON.stringify(imported) });
      setRecords((current) => [...current.filter((record) => record.slug !== created.slug), created].sort((a, b) => a.workflow.displayName.localeCompare(b.workflow.displayName)));
      setWorkflow(created.workflow);
      setSavedSnapshot(JSON.stringify(created.workflow));
      setLatestRun(null);
      setRunSteps([]);
      setNotice(`Imported ${created.workflow.displayName} as a local draft.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not import workflow JSON.");
    } finally {
      setBusy(false);
    }
  };

  const removeLocalWorkflow = async () => {
    if (!workflow) return;
    const record = records.find((entry) => entry.workflow.id === workflow.id);
    if (!record || record.source !== "local") return;
    if (!window.confirm(`Delete the local workflow “${workflow.displayName}”?`)) return;
    setBusy(true);
    try {
      await api(`/api/workflows/${record.slug}`, { method: "DELETE" });
      const remaining = records.filter((entry) => entry.slug !== record.slug);
      setRecords(remaining);
      const nextWorkflow = remaining[0]?.workflow ?? createBlankWorkflow();
      setWorkflow(nextWorkflow);
      setSavedSnapshot(JSON.stringify(nextWorkflow));
      setLatestRun(null);
      setRunSteps([]);
      setNotice("Local workflow deleted. Sample templates are unchanged.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not delete workflow.");
    } finally {
      setBusy(false);
    }
  };

  const exportWorkflow = () => {
    if (!workflow) return;
    downloadJson(`${slugifyWorkflowKey(workflow.workflowKey)}.workflow.json`, workflow);
    setNotice("Exported the current workflow graph as JSON.");
  };

  const currentRecord = records.find((record) => record.workflow.id === workflow?.id);
  const structure = workflow ? validateLocalWorkflow(workflow, { forActivation: true }) : null;
  const hasStructureErrors = Boolean(structure?.issues.some((issue) => issue.severity === "error"));

  return (
    <div className="lab-shell" data-theme={theme}>
      <header className="lab-topbar">
        <div className="lab-brand">
          <div className="lab-brand-mark"><WorkflowIcon size={18} strokeWidth={2.1} /></div>
          <div className="lab-brand-copy"><strong>AgentSam</strong><span>Workflow Lab</span></div>
        </div>
        <div className="lab-topbar-context">
          <span className="lab-breadcrumb">Development <span>/</span> Workflows</span>
          <span className="lab-mode"><span className="lab-mode-dot" /> LOCAL WORKSPACE</span>
        </div>
        <div className="lab-topbar-actions">
          <button className="lab-icon-button" type="button" onClick={() => setTheme((value) => value === "dark" ? "light" : "dark")} title={`Switch to ${theme === "dark" ? "light" : "dark"} theme`} aria-label="Toggle theme">
            {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
          </button>
          <button className="lab-button lab-button--quiet" type="button" onClick={() => importRef.current?.click()} disabled={busy}><FolderOpen size={15} /> Import</button>
          <input ref={importRef} className="lab-hidden" type="file" accept="application/json,.json" onChange={importWorkflow} />
          <button className="lab-button lab-button--quiet" type="button" onClick={exportWorkflow} disabled={!workflow}><ArrowDownToLine size={15} /> Export</button>
          <button className="lab-button lab-button--primary" type="button" onClick={createWorkflow} disabled={busy}><Plus size={15} /> New workflow</button>
        </div>
      </header>

      <div className="lab-safety-strip">
        <ShieldCheck size={14} />
        <span><strong>Local dry-run only.</strong> Publish only marks a workflow runnable in this workspace. Run traces the graph; it does not call models, tools, providers, approvals, or remote AgentSam workflows.</span>
        {notice ? <span className="lab-notice" role="status">{notice}</span> : null}
      </div>

      <div className="lab-body">
        <aside className="lab-sidebar">
          <div className="lab-sidebar-head"><span>WORKSPACE</span><button type="button" className="lab-small-icon" title="Refresh workflows" onClick={() => void refreshRecords().catch((error) => setNotice(error.message))}><RefreshCw size={14} /></button></div>
          <div className="lab-sidebar-section"><span>WORKFLOWS</span><span className="lab-count">{records.length}</span></div>
          <div className="lab-workflow-list">
            {records.map((record) => {
              const active = record.workflow.id === workflow?.id;
              return (
                <button key={record.slug} type="button" className={`lab-workflow-item${active ? " is-active" : ""}`} onClick={() => selectWorkflow(record)}>
                  <span className="lab-workflow-item-icon"><WorkflowIcon size={15} /></span>
                  <span className="lab-workflow-item-copy"><strong>{record.workflow.displayName}</strong><small>{record.workflow.nodes.length} steps · {record.source === "sample" ? "Sample" : "Local"}</small></span>
                  <span className={`lab-lifecycle lab-lifecycle--${record.workflow.lifecycle}`}>{record.workflow.lifecycle === "active" ? "Ready" : "Draft"}</span>
                </button>
              );
            })}
            {!records.length && !loading ? <div className="lab-empty-list">No workflows yet. Create one or import a graph.</div> : null}
          </div>
          <div className="lab-sidebar-bottom">
            <div className="lab-storage-line"><span className="lab-storage-dot" /><span>Saved to local workspace files</span></div>
            <div className="lab-sidebar-footnote">Samples are read-only until saved as local copies. Local edits live in <code>apps/workflow-lab/.local/</code>.</div>
          </div>
        </aside>

        <main className="lab-main">
          {loadError ? (
            <div className="lab-error-state"><AlertCircle size={24} /><strong>Workflow workspace could not load</strong><p>{loadError}</p><button className="lab-button" type="button" onClick={() => window.location.reload()}><RefreshCw size={15} /> Retry</button></div>
          ) : loading ? (
            <div className="lab-loading"><span className="lab-spinner" /> Loading local workflows…</div>
          ) : workflow ? (
            <>
              <div className="lab-editor-context">
                <div><span className="lab-eyebrow">{currentRecord?.source === "sample" ? "STARTER WORKFLOW" : "LOCAL WORKFLOW"}</span><strong>{workflow.displayName}</strong><small>{workflow.description || "Build and inspect the workflow graph."}</small></div>
                <div className="lab-editor-meta"><span><CircleDot size={13} /> {workflow.nodes.length} steps</span><span><Code2 size={13} /> {workflow.edges.length} connections</span>{structure ? <span className={hasStructureErrors ? "lab-structure-error" : "lab-structure-ready"}><ShieldCheck size={13} /> {hasStructureErrors ? `${structure.issues.filter((issue) => issue.severity === "error").length} structure issues` : "Structure checks pass"}</span> : null}{isDirty ? <span className="lab-unsaved">Unsaved changes</span> : null}{currentRecord?.source === "local" ? <button className="lab-delete-link" type="button" onClick={removeLocalWorkflow} disabled={busy}><X size={13} /> Delete local</button> : null}</div>
              </div>
              <div className="lab-studio-wrap">
                <WorkflowStudio
                  workflow={workflow}
                  host={host}
                  onChange={setWorkflow}
                  onOpenRuns={() => { setConsoleOpen(true); setConsoleTab("trace"); }}
                />
              </div>
              <section className={`lab-console${consoleOpen ? " is-open" : ""}`}>
                <header className="lab-console-header">
                  <div className="lab-console-title"><Clock3 size={14} /><strong>Test console</strong><span>LOCAL TRACE</span>{latestRun ? <em>{latestRun.status} · {prettyTime(latestRun.completedAt)}</em> : <em>No test run yet</em>}</div>
                  <div className="lab-console-actions">
                    {latestRun ? <button type="button" className="lab-small-icon" onClick={() => { setLatestRun(null); setRunSteps([]); setRunHistory([]); }} title="Clear run history"><X size={14} /></button> : null}
                    <button type="button" className="lab-small-icon" onClick={() => setConsoleOpen((value) => !value)} aria-label={consoleOpen ? "Collapse test console" : "Expand test console"}><ChevronDown className={consoleOpen ? "lab-chevron-open" : ""} size={15} /></button>
                  </div>
                </header>
                {consoleOpen ? (
                  <div className="lab-console-body">
                    <nav className="lab-console-tabs" aria-label="Test console tabs">
                      <button type="button" className={consoleTab === "trace" ? "is-active" : ""} onClick={() => setConsoleTab("trace")}>Run trace</button>
                      <button type="button" className={consoleTab === "input" ? "is-active" : ""} onClick={() => setConsoleTab("input")}>Test input</button>
                      <button type="button" className={consoleTab === "json" ? "is-active" : ""} onClick={() => setConsoleTab("json")}>Workflow JSON</button>
                    </nav>
                    <div className="lab-console-content">
                      {consoleTab === "trace" ? (
                        latestRun ? (
                          <div className="lab-trace-list">
                            {runSteps.map((step, index) => <div className="lab-trace-row" key={step.id}><span className="lab-trace-index">{String(index + 1).padStart(2, "0")}</span><span className={`lab-trace-state lab-trace-state--${step.status}`}><Check size={12} /></span><strong>{workflow.nodes.find((node) => node.nodeKey === step.nodeKey)?.title ?? step.nodeKey}</strong><span>{step.kind}</span><small>{step.outputSummary}</small></div>)}
                            <p className="lab-trace-disclaimer">{runHistory[0]?.note ?? "Local graph trace only. No external execution."}</p>
                          </div>
                        ) : <div className="lab-console-empty"><Play size={17} /><span>Publish a draft locally, then press Run to inspect a graph trace.</span></div>
                      ) : null}
                      {consoleTab === "input" ? <div className="lab-input-panel"><div><strong>Test payload</strong><small>JSON object passed into the local graph dry-run.</small></div><textarea spellCheck={false} value={testInput} onChange={(event) => setTestInput(event.target.value)} aria-label="Workflow test input JSON" /><div className="lab-input-actions"><button type="button" className="lab-button lab-button--quiet" onClick={() => setTestInput(JSON.stringify(DEFAULT_INPUT, null, 2))}>Reset example</button><span>Input is local to this browser session.</span></div></div> : null}
                      {consoleTab === "json" ? <pre className="lab-json-view">{JSON.stringify(workflow, null, 2)}</pre> : null}
                    </div>
                  </div>
                ) : null}
              </section>
            </>
          ) : null}
        </main>
      </div>
    </div>
  );
}
