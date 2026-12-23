import { useCallback, useEffect, useState } from "react";
import { Container, Loader2, RefreshCw } from "lucide-react";
import { invokeContainerOperation, type ContainerOperationResult } from "@/lib/machines/client";

/**
 * Apple container actions on the user's own Mac, through its paired
 * agentsamd connection — the same daemon adapter pattern as Docker and
 * the Cloudflare sandbox card. Health is the daemon's own substrate
 * status (ready / not installed / unsupported host / service stopped),
 * never inferred from a registered row. Every unavailable path names
 * its exact prerequisite instead of offering a generic connect.
 */

type ProviderStatus = NonNullable<ContainerOperationResult["providers"]>[number];
type LiveContainer = NonNullable<ContainerOperationResult["containers"]>[number];

const buttonClass = "inline-flex min-h-9 items-center gap-1 rounded-md border border-border px-3 text-xs hover:bg-muted disabled:opacity-50";
const inputClass = "min-h-10 w-full min-w-0 rounded-md border border-border bg-background px-3 text-sm text-foreground";

function statusText(status: ProviderStatus | null): string {
  if (!status) return "Not checked yet. Check health to ask your Mac's daemon.";
  if (status.ready) return `Ready${status.version ? ` · container ${status.version}` : ""}.`;
  const label = status.state.replaceAll("_", " ");
  return [label, status.detail, status.remediation].filter(Boolean).join(" — ");
}

export function AppleContainerPanel({ localConnectionId, onChanged }: {
  localConnectionId?: string;
  onChanged?: () => void;
}) {
  const [status, setStatus] = useState<ProviderStatus | null>(null);
  const [containers, setContainers] = useState<LiveContainer[]>([]);
  const [selected, setSelected] = useState("");
  const [image, setImage] = useState("node:22-bookworm");
  const [name, setName] = useState("");
  const [confirmCreate, setConfirmCreate] = useState(false);
  const [logs, setLogs] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const run = useCallback(async (action: () => Promise<string>) => {
    setBusy(true);
    setError("");
    try {
      setNotice(await action());
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [onChanged]);

  const checkHealth = useCallback(async () => {
    if (!localConnectionId) return;
    const result = await invokeContainerOperation(localConnectionId, "container.list", {
      provider: "apple_container",
    });
    const apple = (result.providers || []).find((row) => row.provider === "apple_container") || null;
    setStatus(apple);
    const rows = (result.containers || []).filter((row) => row.provider === "apple_container");
    setContainers(rows);
    setSelected((value) => (rows.some((row) => row.id === value) ? value : rows[0]?.id || ""));
    return apple?.ready
      ? `Apple container is ready. ${rows.length} container${rows.length === 1 ? "" : "s"} on this Mac.`
      : `Apple container is not ready: ${statusText(apple)}`;
  }, [localConnectionId]);

  useEffect(() => {
    if (localConnectionId) void run(checkHealth);
    // One health probe when the panel mounts with a paired machine.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [localConnectionId]);

  const current = containers.find((row) => row.id === selected);
  const running = current?.state === "running";

  if (!localConnectionId) {
    return (
      <section className="space-y-2 rounded-lg border border-border bg-card p-4 text-sm" aria-label="Apple container">
        <div className="flex items-center gap-2"><Container size={17} /><strong>Apple container</strong></div>
        <p className="text-xs leading-5 text-muted-foreground">
          Pair this computer first (My Computer card above). Apple container health, create,
          terminal, logs, stop and delete all run through its agentsamd connection — there is
          no cloud connect path for a container engine on your own Mac.
        </p>
      </section>
    );
  }

  return (
    <section className="space-y-3 rounded-lg border border-border bg-card p-4 text-sm" aria-label="Apple container">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2"><Container size={17} /><div>
          <h3 className="font-semibold">Apple container</h3>
          <p className="text-xs text-muted-foreground">
            Sandbox host on this Mac. Runs on your own resources — no cloud per-use charge.
            Create on demand, connect a terminal, stop or delete when done; nothing bills while idle.
          </p>
        </div></div>
        <button type="button" className={buttonClass} disabled={busy} onClick={() => void run(checkHealth)}>
          {busy ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />} Check health
        </button>
      </div>

      <p className="text-xs leading-5 text-muted-foreground" role="status">
        Health: {statusText(status)}
      </p>
      {status && !status.ready && status.state === "not_installed" ? (
        <div className="space-y-2 rounded-md border border-border p-3">
          <p className="text-xs leading-5 text-muted-foreground">
            Guided setup: your Mac was checked automatically and Apple's container tool
            isn't installed yet. Install it with the official Apple installer — no terminal
            commands — then re-check and this panel starts the service for you.
          </p>
          <div className="flex flex-wrap gap-2">
            <a className={buttonClass} href="https://github.com/apple/container/releases" target="_blank" rel="noreferrer">
              Get Apple container installer
            </a>
            <button type="button" className={buttonClass} disabled={busy}
              onClick={() => void run(checkHealth)}>I installed it — check again</button>
          </div>
        </div>
      ) : null}
      {status && !status.ready && status.canPrepare ? (
        <button type="button" className={buttonClass} disabled={busy}
          onClick={() => void run(async () => {
            await invokeContainerOperation(localConnectionId, "container.start", {
              provider: "apple_container", scope: "provider",
            });
            return checkHealth();
          })}>
          Start Apple container service
        </button>
      ) : null}
      {error ? <p role="alert" className="rounded-md border border-destructive p-2 text-xs text-destructive">{error}</p> : null}
      {notice ? <p role="status" className="text-xs leading-5 text-muted-foreground">{notice}</p> : null}

      <div className="grid gap-2 border-t border-border pt-3 sm:grid-cols-2">
        <label className="grid gap-1 text-xs">Sandbox image
          <input className={inputClass} value={image} onChange={(event) => setImage(event.target.value)}
            autoComplete="off" spellCheck={false} />
        </label>
        <label className="grid gap-1 text-xs">Name (optional)
          <input className={inputClass} value={name} onChange={(event) => setName(event.target.value)}
            autoComplete="off" spellCheck={false} placeholder="agentsam-sandbox" />
        </label>
        <label className="flex items-start gap-2 text-xs sm:col-span-2">
          <input type="checkbox" checked={confirmCreate} onChange={(event) => setConfirmCreate(event.target.checked)} />
          <span>Create this sandbox container on my Mac. It uses my Mac's CPU, memory and disk until I stop or delete it.</span>
        </label>
        <div className="sm:col-span-2">
          <button type="button" className={buttonClass}
            disabled={busy || !confirmCreate || !image.trim() || status?.ready === false}
            title={status?.ready === false ? statusText(status) : undefined}
            onClick={() => void run(async () => {
              const result = await invokeContainerOperation(localConnectionId, "container.create", {
                provider: "apple_container", image: image.trim(),
                name: name.trim() || undefined, confirm: true,
              });
              await checkHealth();
              if (result.container?.id) setSelected(result.container.id);
              return `Sandbox ${result.container?.id || ""} created on Apple container (${result.container?.state || "registered"}). Connect terminal to attach.`;
            })}>
            Create sandbox
          </button>
          {status?.ready === false ? (
            <span className="ml-2 text-xs text-muted-foreground">Unavailable until Apple container is ready — see health above.</span>
          ) : null}
        </div>
      </div>

      <div className="grid gap-2 border-t border-border pt-3">
        <label className="grid gap-1 text-xs">Container
          <select className={inputClass} value={selected}
            onChange={(event) => { setSelected(event.target.value); setLogs(""); }}>
            <option value="">Choose an Apple container</option>
            {containers.map((row) => (
              <option key={row.id} value={row.id}>{row.id} · {row.image || ""} · {row.state || "unknown"}</option>
            ))}
          </select>
        </label>
        {!containers.length ? (
          <p className="text-xs text-muted-foreground">
            No Apple containers on this Mac yet. Create a sandbox above, then connect, view logs, stop or delete it here.
          </p>
        ) : null}
        {current ? (
          <div className="flex flex-wrap gap-2">
            <button type="button" className={buttonClass} disabled={busy || !running}
              title={running ? undefined : `Container is ${current.state || "not running"}; start it before connecting a terminal.`}
              onClick={() => void run(async () => {
                const result = await invokeContainerOperation(localConnectionId, "container.connect", {
                  provider: "apple_container", id: current.id, cols: 100, rows: 30,
                });
                return `Daemon PTY session ${result.session?.id || ""} created in ${current.id}. Open a terminal for this runtime to attach in the browser.`;
              })}>
              Connect terminal
            </button>
            {!running ? (
              <button type="button" className={buttonClass} disabled={busy}
                onClick={() => void run(async () => {
                  await invokeContainerOperation(localConnectionId, "container.start", {
                    provider: "apple_container", id: current.id,
                  });
                  await checkHealth();
                  return `${current.id} started.`;
                })}>
                Start
              </button>
            ) : (
              <button type="button" className={buttonClass} disabled={busy}
                onClick={() => void run(async () => {
                  if (!window.confirm(`Stop Apple container ${current.id}?`)) return "Stop cancelled.";
                  await invokeContainerOperation(localConnectionId, "container.stop", {
                    provider: "apple_container", id: current.id,
                  });
                  await checkHealth();
                  return `${current.id} stopped. It keeps its filesystem until you delete it.`;
                })}>
                Stop
              </button>
            )}
            <button type="button" className={buttonClass} disabled={busy}
              onClick={() => void run(async () => {
                const result = await invokeContainerOperation(localConnectionId, "container.logs", {
                  provider: "apple_container", id: current.id, tail: 250,
                });
                setLogs(result.logs || "");
                return result.logs
                  ? `Last ${result.tail || 250} log lines from ${current.id}${result.truncated ? " (truncated)" : ""}.`
                  : `${current.id} has produced no log output yet.`;
              })}>
              Logs
            </button>
            <button type="button" className={buttonClass} disabled={busy}
              onClick={() => void run(async () => {
                if (!window.confirm(`Delete Apple container ${current.id} and its filesystem? This cannot be undone.`)) {
                  return "Delete cancelled.";
                }
                await invokeContainerOperation(localConnectionId, "container.delete", {
                  provider: "apple_container", id: current.id, force: running, confirm: true,
                });
                setLogs("");
                await checkHealth();
                return `${current.id} deleted.`;
              })}>
              Delete
            </button>
          </div>
        ) : null}
        {current && !running ? (
          <p className="text-xs text-muted-foreground">
            Connect terminal is unavailable while {current.id} is {current.state || "not running"} — Start it first.
          </p>
        ) : null}
        {logs ? (
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-md border border-border bg-background p-3 text-xs">{logs}</pre>
        ) : null}
      </div>
    </section>
  );
}
