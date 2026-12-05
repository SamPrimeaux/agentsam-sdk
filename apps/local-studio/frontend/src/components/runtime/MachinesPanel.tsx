import { useCallback, useEffect, useState } from "react";
import { Check, Copy, Loader2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  createMachineEnrollment, listMachines, removeMachine, revokeMachineCredentials, rotateMachineCredential,
  setMachineTunnel, updateMachine, type Machine, type MachineEnrollment,
} from "@/lib/machines/client";

const when = (seconds: number | null) => (seconds ? new Date(seconds * 1000).toLocaleString() : "never");

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return <Button type="button" size="sm" variant="outline" onClick={() => {
    void navigator.clipboard?.writeText(text).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1500); });
  }}>{copied ? <Check className="size-4" /> : <Copy className="size-4" />} {copied ? "Copied" : label}</Button>;
}

function MachineRow({ machine, onChanged, onError }: { machine: Machine; onChanged: () => Promise<void>; onError: (message: string) => void }) {
  const [name, setName] = useState(machine.name);
  const [priority, setPriority] = useState(String(machine.priority));
  const [tunnelUrl, setTunnelUrl] = useState(machine.tunnel?.publicUrl ?? "");
  const [pairing, setPairing] = useState<{ code: string; expiresAt: number } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [busy, setBusy] = useState(false);
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try { await action(); await onChanged(); } catch (error) { onError(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  };
  const pending = machine.status === "provisioning";
  return (
    <div className="rounded-xl border border-border bg-card p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <strong>{machine.name}</strong>
        {machine.isDefault ? <span className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground">Default</span> : null}
        <span className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground">
          {pending ? "Waiting for pairing" : !machine.isActive ? "Disabled" : machine.health === "healthy" ? "Healthy" : machine.health === "unreachable" ? "Unreachable" : "Not checked yet"}
        </span>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        {[machine.executionLane || "unassigned lane", machine.substrate, machine.hostname, [machine.platform, machine.arch].filter(Boolean).join("/"), machine.runtimeAdapter].filter(Boolean).join(" · ")}
        {machine.endpointUrl ? ` · ${machine.endpointUrl}` : ""} · last seen {when(machine.lastSeenAt)}
      </p>
      {machine.capabilities.tools?.length ? <p className="mt-1 text-xs text-muted-foreground">Detected tools: {machine.capabilities.tools.join(", ")}</p> : null}
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <form className="flex gap-2" onSubmit={event => { event.preventDefault(); void run(() => updateMachine(machine.connectionId, { name })); }}>
          <Input aria-label="Machine name" value={name} maxLength={80} onChange={event => setName(event.target.value)} />
          <Button type="submit" size="sm" variant="outline" disabled={busy || name.trim() === machine.name || !name.trim()}>Rename</Button>
        </form>
        <form className="flex gap-2" onSubmit={event => { event.preventDefault(); void run(() => updateMachine(machine.connectionId, { priority: Number(priority) })); }}>
          <Input aria-label="Priority (lower runs first)" inputMode="numeric" value={priority} onChange={event => setPriority(event.target.value)} />
          <Button type="submit" size="sm" variant="outline" disabled={busy || priority === String(machine.priority)}>Set priority</Button>
        </form>
        <form className="flex gap-2 sm:col-span-2" onSubmit={event => { event.preventDefault(); void run(() => setMachineTunnel(machine.connectionId, tunnelUrl.trim() ? { publicUrl: tunnelUrl.trim() } : null)); }}>
          <Input aria-label="Tunnel address" placeholder="Public https:// address of a tunnel to this machine" value={tunnelUrl} onChange={event => setTunnelUrl(event.target.value)} />
          <Button type="submit" size="sm" variant="outline" disabled={busy || tunnelUrl.trim() === (machine.tunnel?.publicUrl ?? "")}>{tunnelUrl.trim() ? "Save tunnel" : "Clear tunnel"}</Button>
        </form>
        <p className="text-xs text-muted-foreground sm:col-span-2">
          {machine.tunnel ? `Tunnel via ${machine.tunnel.provider}: ${machine.tunnel.status}. ` : ""}
          To start one from this machine, run <code>agentsamd expose</code> there (needs cloudflared), or paste the address of a tunnel you already run.
        </p>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {!machine.isDefault && !pending ? <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void run(() => updateMachine(machine.connectionId, { isDefault: true }))}>Make default</Button> : null}
        {!pending ? <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void run(() => updateMachine(machine.connectionId, { isActive: !machine.isActive }))}>{machine.isActive ? "Disable" : "Enable"}</Button> : null}
        {!pending ? <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => { const result = await rotateMachineCredential(machine.connectionId); setPairing({ code: result.code, expiresAt: result.expiresAt }); })}>Re-pair machine</Button> : null}
        {machine.activeCredentials > 0 ? <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void run(() => revokeMachineCredentials(machine.connectionId))}>Revoke access</Button> : null}
        {confirmRemove
          ? <>
              <span className="text-xs text-muted-foreground">Remove this machine and its credentials?</span>
              <Button type="button" size="sm" variant="destructive" disabled={busy} onClick={() => void run(() => removeMachine(machine.connectionId))}>Remove</Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setConfirmRemove(false)}>Keep</Button>
            </>
          : <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmRemove(true)}>Remove</Button>}
      </div>
      {pairing ? <div className="mt-3 rounded-lg border border-border bg-muted/40 p-3">
        <p className="text-xs text-muted-foreground">New one-time pairing code for {machine.name}. Existing remote access is disabled until the machine pairs again. Expires {when(pairing.expiresAt)}.</p>
        <div className="mt-2 grid gap-2">
          <div className="flex flex-wrap items-center gap-2"><code className="break-all text-xs">{pairing.code}</code><CopyButton text={pairing.code} label="Copy code" /></div>
          <code className="break-all text-xs">agentsamd pair --server {window.location.origin} --code {pairing.code}</code>
          <div className="flex flex-wrap items-center gap-2"><CopyButton text={`agentsamd pair --server ${window.location.origin} --code ${pairing.code}`} label="Copy pairing command" /><Button type="button" size="sm" variant="ghost" onClick={() => setPairing(null)}>Done</Button></div>
        </div>
      </div> : null}
    </div>
  );
}

export function MachinesPanel() {
  const [machines, setMachines] = useState<Machine[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [executionLane, setExecutionLane] = useState<"local" | "remote">("local");
  const [substrate, setSubstrate] = useState<"host" | "vm" | "container">("host");
  const [enrollment, setEnrollment] = useState<MachineEnrollment | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try { setMachines(await listMachines()); } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); setMachines(current => current ?? []); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  // While a pairing code is outstanding, watch for the daemon redeeming it.
  const waiting = enrollment ? machines?.find(machine => machine.connectionId === enrollment.connectionId) : undefined;
  const paired = Boolean(enrollment && waiting && waiting.status !== "provisioning");
  useEffect(() => {
    if (!enrollment || paired) return;
    const timer = window.setInterval(() => void refresh(), 3000);
    return () => window.clearInterval(timer);
  }, [enrollment, paired, refresh]);

  const command = enrollment ? `agentsamd pair --server ${window.location.origin} --code ${enrollment.code}` : "";
  return (
    <section aria-label="Machines" className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">Machines</h2>
          <p className="mt-1 text-xs text-muted-foreground">Install the same agentsamd runtime on your Mac, another computer, a VM or a container. Choose whether it serves local or remote execution.</p>
        </div>
        {!adding ? <Button type="button" size="sm" onClick={() => { setAdding(true); setEnrollment(null); setName(""); setExecutionLane("local"); setSubstrate("host"); }}><Plus className="size-4" /> Add machine</Button> : null}
      </div>
      {error ? <p role="alert" className="rounded-lg border border-border p-3 text-xs">{error}</p> : null}
      {adding ? <div className="rounded-xl border border-border bg-card p-4 text-sm">
        {!enrollment ? <form className="flex flex-wrap items-center gap-2" onSubmit={async event => {
          event.preventDefault(); setBusy(true); setError(null);
          try { setEnrollment(await createMachineEnrollment({ name: name.trim() || "My computer", executionLane, substrate })); await refresh(); }
          catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); } finally { setBusy(false); }
        }}>
          <Input aria-label="New machine name" className="max-w-xs" placeholder="Name, e.g. Studio MacBook" value={name} maxLength={80} onChange={event => setName(event.target.value)} />
          <label className="grid gap-1 text-xs text-muted-foreground">Execution role<select aria-label="Execution role" className="h-9 rounded-md border border-input bg-background px-2 text-sm text-foreground" value={executionLane} onChange={event => setExecutionLane(event.target.value as "local" | "remote")}><option value="local">Local machine</option><option value="remote">Remote machine</option></select></label>
          <label className="grid gap-1 text-xs text-muted-foreground">Machine type<select aria-label="Machine type" className="h-9 rounded-md border border-input bg-background px-2 text-sm text-foreground" value={substrate} onChange={event => setSubstrate(event.target.value as "host" | "vm" | "container")}><option value="host">Host computer</option><option value="vm">Virtual machine</option><option value="container">Container</option></select></label>
          <Button type="submit" size="sm" disabled={busy}>{busy ? <Loader2 className="size-4 animate-spin" /> : null} Create pairing code</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setAdding(false)}>Cancel</Button>
        </form> : paired ? <div className="flex flex-wrap items-center gap-2">
          <Check className="size-4" /> <span>{enrollment.name} is paired.</span>
          <Button type="button" size="sm" variant="ghost" onClick={() => { setAdding(false); setEnrollment(null); }}>Done</Button>
        </div> : <div className="grid gap-2">
          <p>Run this on the computer you want to add. The code works once and expires {new Date(enrollment.expiresAt * 1000).toLocaleTimeString()}.</p>
          <div className="flex flex-wrap items-center gap-2"><code className="break-all rounded-md bg-muted px-2 py-1 text-xs">{command}</code><CopyButton text={command} label="Copy command" /></div>
          <p className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="size-3 animate-spin" /> Waiting for the machine to pair…</p>
          <div><Button type="button" size="sm" variant="ghost" onClick={() => { setAdding(false); setEnrollment(null); }}>Close</Button></div>
        </div>}
      </div> : null}
      {machines === null ? <p role="status" className="text-xs text-muted-foreground">Loading machines…</p>
        : machines.length === 0 ? <p className="text-xs text-muted-foreground">No machines yet. Add one to run commands on your own computer.</p>
        : machines.map(machine => <MachineRow key={machine.connectionId} machine={machine} onChanged={refresh} onError={setError} />)}
    </section>
  );
}
