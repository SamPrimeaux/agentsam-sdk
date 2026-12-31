import { useRef, useState } from "react";
import { Play, TerminalSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { runMachineTool } from "@/lib/work/machine-tools";
import type { UiToolResult } from "@/lib/work/ui-tools";
import { useWorkStore } from "@/lib/work/store";

type Machine = { connection_id: string; name?: string; lane?: string };
type Request = { connection_id: string; command: string; cwd?: string };

export function CommandRunCard({ command, source, chatId, disabled }: {
  command: string; source: string; chatId?: string; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [machines, setMachines] = useState<Machine[]>([]);
  const [target, setTarget] = useState("");
  const [cwd, setCwd] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<UiToolResult | null>(null);
  const [request, setRequest] = useState<Request | null>(null);
  const [added, setAdded] = useState(false);
  const lock = useRef(false);
  const approval = typeof result?.approval_id === "string" ? result.approval_id : undefined;
  const awaitingApproval = !!approval && result?.ok === false;
  const completed = result?.ok === true;
  const exit = typeof result?.exit_code === "number" ? result.exit_code : null;
  const output = [typeof result?.stdout === "string" ? result.stdout : "", typeof result?.stderr === "string" ? result.stderr : ""].filter(Boolean).join("\n");

  async function load() {
    if (lock.current || disabled) return;
    lock.current = true;
    setOpen(true); setBusy(true); setResult(null);
    try {
      const response = await runMachineTool({ id: crypto.randomUUID(), name: "machine_list", arguments: "{}" }, new AbortController().signal);
      if (!response.ok) { setResult(response); return; }
      const rows = Array.isArray(response.machines) ? response.machines.filter((m): m is Machine => !!m && typeof m.connection_id === "string") : [];
      setMachines(rows); setTarget("");
      if (!rows.length) setResult({ ok: false, error: "No enrolled machines are available." });
    } finally { setBusy(false); lock.current = false; }
  }

  async function run() {
    if (lock.current || disabled || (!target && !awaitingApproval)) return;
    const next = awaitingApproval && request ? request : { connection_id: target, command, ...(cwd.trim() ? { cwd: cwd.trim() } : {}) };
    lock.current = true; setBusy(true); setAdded(false); setRequest(next); setResult(null);
    try {
      setResult(await runMachineTool({
        id: crypto.randomUUID(), name: "machine_run",
        arguments: JSON.stringify({ ...next, ...(awaitingApproval ? { approval_id: approval } : {}) }),
      }, new AbortController().signal));
    } finally { setBusy(false); lock.current = false; }
  }

  function addOutput() {
    if (!chatId || !completed) return;
    const store = useWorkStore.getState();
    const report = ["Command output (review before sending)", source, "Machine: " + (machines.find(m => m.connection_id === request?.connection_id)?.name || request?.connection_id || ""), "Exit: " + (exit ?? "unknown"), result?.timed_out ? "Timed out" : "", output || "(no output returned)"].filter(Boolean).join("\n");
    store.setDraft(chatId, [store.drafts[chatId], report].filter(Boolean).join("\n\n"));
    setAdded(true);
  }

  if (!open) return <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => void load()} aria-label="Run shell block on an enrolled machine"><Play className="mr-1 size-3.5"/>Run</Button>;
  return <section className="mt-1 min-w-0 border-t border-border bg-muted/20 px-3 py-2" aria-label="Command execution">
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <TerminalSquare className="size-4 text-muted-foreground"/>
      <select aria-label="Execution machine" className="min-w-0 max-w-full rounded-md border border-border bg-background px-2 py-1.5" value={target} disabled={busy || awaitingApproval} onChange={e => {setTarget(e.target.value); setResult(null);}}>
        <option value="">Choose a machine</option>
        {machines.map(m => <option key={m.connection_id} value={m.connection_id}>{m.name || m.connection_id}{m.lane ? " · " + m.lane : ""}</option>)}
      </select>
      <input aria-label="Working directory" placeholder="Working directory (optional)" className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1.5" value={cwd} disabled={busy || awaitingApproval} onChange={e => setCwd(e.target.value)}/>
      <Button size="sm" type="button" disabled={disabled || busy || !target} onClick={() => void run()}>{busy ? "Working…" : awaitingApproval ? "Resume after approval" : "Run command"}</Button>
      <Button size="sm" type="button" variant="ghost" disabled={busy || awaitingApproval} onClick={() => void load()}>Refresh machines</Button>
    </div>
    {busy ? <p className="mt-2 text-xs text-muted-foreground" role="status">Waiting for the machine service…</p> : null}
    {awaitingApproval ? <div className="mt-2 rounded-md border border-border p-2 text-xs" role="status">Approval required in AgentSam Approvals. Request: <code className="break-all">{approval}</code><div>Approve the exact command, then resume here.</div></div> : null}
    {result && !result.ok && !awaitingApproval ? <p role="alert" className="mt-2 break-words text-xs text-destructive">{String(result.message || result.error || "Command unavailable")}</p> : null}
    {completed ? <div className="mt-2 overflow-hidden rounded-lg border border-border bg-background">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2 text-xs">
        <span role="status">{result?.timed_out ? "Timed out" : exit === 0 ? "Completed · exit 0" : exit === null ? "Exit status unavailable" : "Exited · code " + exit}</span>
        {chatId ? <Button type="button" size="sm" variant="ghost" disabled={added} onClick={addOutput}>{added ? "Added to draft" : "Add output to chat"}</Button> : null}
      </div>
      <pre tabIndex={0} className="max-h-64 overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-xs">{output || "(no output returned)"}</pre>
      <div className="border-t border-border px-3 py-1.5 text-[11px] text-muted-foreground">Machine service output · bounded preview</div>
    </div> : null}
  </section>;
}
