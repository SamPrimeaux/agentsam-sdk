import { useState } from "react";
import { Loader2 } from "lucide-react";
import {
  beginLocalStudioConnectorOAuth,
  connectGoogleCloudVm,
  createCloudflareSandbox,
  createGoogleCloudVm,
  pollGoogleCloudOperation,
  type ProviderCreateResult,
  type RuntimeProviderEvidence,
} from "@/lib/connections/client";
import { invokeContainerOperation } from "@/lib/machines/client";
import type { ProviderRuntimeView } from "./provider-runtime-view";
import type { RuntimeKind } from "./runtime-sessions";

/**
 * Create/connect forms for the provider cards. Each form runs the real
 * route and shows the server's exact answer — scope consent, cost
 * confirmation, operation polling, enrollment command — instead of a
 * prerequisite notice that creates nothing.
 */

const inputClass = "min-h-10 w-full min-w-0 rounded-md border border-border bg-background px-3 text-sm text-foreground";
const buttonClass = "inline-flex min-h-9 items-center gap-1 rounded-md border border-border px-3 text-xs hover:bg-muted disabled:opacity-50";

function resultText(result: ProviderCreateResult): string {
  if (!result.ok) {
    return [result.error || "failed", result.remediation].filter(Boolean).join(" — ");
  }
  return result.next || "Done.";
}

export function ProviderCreatePanel({ kind, view, evidence, localConnectionId, onChanged }: {
  kind: RuntimeKind;
  view: ProviderRuntimeView;
  evidence: RuntimeProviderEvidence | null;
  localConnectionId?: string;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [command, setCommand] = useState("");
  const [operation, setOperation] = useState<ProviderCreateResult | null>(null);

  const gcp = evidence?.providers.google_cloud;
  const projects = gcp?.grant.connections[0]?.projects || [];
  const allowlist = gcp?.create.allowlist;
  const [projectId, setProjectId] = useState("");
  const [zone, setZone] = useState("us-central1-a");
  const [machineType, setMachineType] = useState("e2-medium");
  const [image, setImage] = useState("debian-12");
  const [vmName, setVmName] = useState("");
  const [confirmCost, setConfirmCost] = useState(false);
  const [connectInstanceId, setConnectInstanceId] = useState("");

  const [containerProvider, setContainerProvider] = useState<"docker" | "apple_container">("docker");
  const [containerImage, setContainerImage] = useState("node:22-bookworm");
  const [containerName, setContainerName] = useState("");
  const [confirmContainer, setConfirmContainer] = useState(false);
  const [connectContainerId, setConnectContainerId] = useState("");
  const localContainers = [
    ...(evidence?.providers.local_containers.docker.containers || []),
    ...(evidence?.providers.local_containers.apple_container.containers || []),
  ];

  async function run(action: () => Promise<string>) {
    setBusy(true);
    setNotice("");
    try {
      setNotice(await action());
      onChanged();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  if (!view.createAction) return null;

  return (
    <div className="mt-3 rounded-lg border border-border bg-muted/30 p-3 text-xs" role="status">
      <p className="font-medium">{view.createAction.label}</p>
      <p className="mt-1 leading-5 text-muted-foreground">{view.createAction.prerequisite}</p>

      {kind === "cf-sandbox" ? (
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" className={buttonClass} disabled={busy || !view.createAction.available}
            onClick={() => void run(async () => {
              const result = await createCloudflareSandbox();
              return result.ok
                ? `Sandbox registered (${result.sandbox_id || "per-account"}). ${result.attachable ? "Exec/PTY available — Connect terminal to attach." : "Health probe has not passed yet."}`
                : resultText(result);
            })}>
            {busy ? <Loader2 className="size-3 animate-spin" /> : null} Create sandbox
          </button>
        </div>
      ) : null}

      {kind === "gcp" && view.createAction.consentScopes?.length ? (
        <div className="mt-2">
          <button type="button" className={buttonClass} disabled={busy}
            onClick={() => void run(async () => {
              const result = await beginLocalStudioConnectorOAuth(
                "google_cloud",
                window.location.pathname,
                {
                  connectionId: view.createAction?.consentAccountIdentifier
                    ? `google_cloud:${view.createAction.consentAccountIdentifier}` : undefined,
                  requestedScopes: view.createAction?.consentScopes,
                },
              );
              if (!result?.authorize_url) return "Google consent could not be started.";
              window.location.assign(result.authorize_url);
              return "Opening Google consent…";
            })}>
            Approve cloud-platform scope
          </button>
        </div>
      ) : null}

      {kind === "gcp" && view.createAction.available ? (
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          <label className="grid gap-1">Project
            <select className={inputClass} value={projectId || projects[0]?.project_id || ""}
              onChange={(event) => setProjectId(event.target.value)}>
              {projects.map((project) => (
                <option key={project.project_id} value={project.project_id}>
                  {project.name && project.name !== project.project_id
                    ? `${project.name} (${project.project_id})` : project.project_id}
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1">Zone
            <select className={inputClass} value={zone} onChange={(event) => setZone(event.target.value)}>
              {(allowlist?.zones || [zone]).map((entry) => <option key={entry} value={entry}>{entry}</option>)}
            </select>
          </label>
          <label className="grid gap-1">Machine type
            <select className={inputClass} value={machineType} onChange={(event) => setMachineType(event.target.value)}>
              {(allowlist?.machine_types || [machineType]).map((entry) => <option key={entry} value={entry}>{entry}</option>)}
            </select>
          </label>
          <label className="grid gap-1">Image
            <select className={inputClass} value={image} onChange={(event) => setImage(event.target.value)}>
              {(allowlist?.images || [{ id: image, label: image }]).map((entry) => (
                <option key={entry.id} value={entry.id}>{entry.label}</option>
              ))}
            </select>
          </label>
          <label className="grid gap-1">VM name (optional)
            <input className={inputClass} value={vmName} onChange={(event) => setVmName(event.target.value)}
              placeholder="agentsam-vm" autoComplete="off" spellCheck={false} />
          </label>
          <label className="flex items-start gap-2 self-end pb-2">
            <input type="checkbox" checked={confirmCost} onChange={(event) => setConfirmCost(event.target.checked)} />
            <span>Google Cloud bills this VM and disk to the project while it exists. I confirm the cost.</span>
          </label>
          <div className="flex flex-wrap gap-2 sm:col-span-2">
            <button type="button" className={buttonClass} disabled={busy || !confirmCost || !(projectId || projects[0]?.project_id)}
              onClick={() => void run(async () => {
                const result = await createGoogleCloudVm({
                  project_id: projectId || projects[0]?.project_id || "",
                  zone, machine_type: machineType, image,
                  name: vmName || undefined, confirm_cost: confirmCost,
                  account_identifier: view.createAction?.consentAccountIdentifier,
                });
                setOperation(result.ok ? result : null);
                if (result.ok && result.consent) return resultText(result);
                return result.ok
                  ? `VM ${result.name} provisioning in ${result.zone} (operation ${result.operation_id || "pending"}). ${result.next || ""}`
                  : resultText(result);
              })}>
              {busy ? <Loader2 className="size-3 animate-spin" /> : null} Create VM
            </button>
            {operation?.operation_id ? (
              <button type="button" className={buttonClass} disabled={busy}
                onClick={() => void run(async () => {
                  const result = await pollGoogleCloudOperation({
                    project_id: operation.project_id || projectId || projects[0]?.project_id || "",
                    zone: operation.zone || zone,
                    operation_id: operation.operation_id || "",
                    instance_id: operation.instance_id,
                  });
                  return result.ok
                    ? `Operation ${result.operation_status}${result.done ? " — VM registered; Verify machine once agentsamd enrolls." : " — still provisioning."}`
                    : resultText(result);
                })}>
                Check operation
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {kind === "gcp" && (gcp?.resources.length || 0) > 0 ? (
        <div className="mt-3 grid gap-2 border-t border-border pt-3 sm:grid-cols-[1fr_auto]">
          <label className="grid gap-1">Connect an existing VM
            <select className={inputClass} value={connectInstanceId}
              onChange={(event) => setConnectInstanceId(event.target.value)}>
              <option value="">Choose a registered VM</option>
              {(gcp?.resources || []).map((row) => (
                <option key={row.instance_id} value={row.instance_id}>
                  {row.name} · {row.project_id || ""} · {row.zone || ""}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className={`${buttonClass} self-end`} disabled={busy || !connectInstanceId}
            onClick={() => void run(async () => {
              const result = await connectGoogleCloudVm(connectInstanceId);
              setCommand(result.command || "");
              return result.ok ? (result.next || "Run the command on the VM.") : resultText(result);
            })}>
            Get enrollment command
          </button>
        </div>
      ) : null}

      {kind === "docker" ? (
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          {!localConnectionId ? (
            <p className="text-muted-foreground sm:col-span-2">
              Pair this computer first (My Computer card) — container operations run through its agentsamd connection.
            </p>
          ) : null}
          <label className="grid gap-1">Provider
            <select className={inputClass} value={containerProvider}
              onChange={(event) => setContainerProvider(event.target.value as "docker" | "apple_container")}>
              <option value="docker">Docker</option>
              <option value="apple_container">Apple container</option>
            </select>
          </label>
          <label className="grid gap-1">Image
            <input className={inputClass} value={containerImage}
              onChange={(event) => setContainerImage(event.target.value)} autoComplete="off" spellCheck={false} />
          </label>
          <label className="grid gap-1">Name (optional)
            <input className={inputClass} value={containerName}
              onChange={(event) => setContainerName(event.target.value)} autoComplete="off" spellCheck={false} />
          </label>
          <label className="flex items-start gap-2 self-end pb-2">
            <input type="checkbox" checked={confirmContainer}
              onChange={(event) => setConfirmContainer(event.target.checked)} />
            <span>Create this container on my computer.</span>
          </label>
          <div className="flex flex-wrap gap-2 sm:col-span-2">
            <button type="button" className={buttonClass}
              disabled={busy || !localConnectionId || !confirmContainer || !containerImage.trim()}
              onClick={() => void run(async () => {
                const result = await invokeContainerOperation(localConnectionId || "", "container.create", {
                  provider: containerProvider, image: containerImage.trim(),
                  name: containerName.trim() || undefined, confirm: true,
                });
                if (result.container?.id) {
                  setConnectContainerId(`${containerProvider}|${result.container.id}`);
                }
                return `Container ${result.container?.id || ""} created (${result.container?.state || "registered"}).`;
              })}>
              {busy ? <Loader2 className="size-3 animate-spin" /> : null} Create container
            </button>
          </div>
          {localContainers.length ? (
            <>
              <label className="grid gap-1">Connect PTY to a running container
                <select className={inputClass} value={connectContainerId}
                  onChange={(event) => setConnectContainerId(event.target.value)}>
                  <option value="">Choose a registered container</option>
                  {localContainers.map((row) => (
                    <option key={row.instance_id} value={`${row.provider_product === "apple_container" ? "apple_container" : "docker"}|${row.provider_resource_id || row.instance_id}`}>
                      {row.name} · {row.image || ""} · {row.status}
                    </option>
                  ))}
                </select>
              </label>
              <button type="button" className={`${buttonClass} self-end`}
                disabled={busy || !localConnectionId || !connectContainerId}
                onClick={() => void run(async () => {
                  const separator = connectContainerId.indexOf("|");
                  const provider = separator > 0 ? connectContainerId.slice(0, separator) : containerProvider;
                  const id = separator > 0 ? connectContainerId.slice(separator + 1) : connectContainerId;
                  const result = await invokeContainerOperation(localConnectionId || "", "container.connect", {
                    provider, id, cols: 100, rows: 30,
                  });
                  return `Daemon PTY session ${result.session?.id || ""} created in the container (${result.attach || "daemon session"}). Open a terminal for this runtime to attach in the browser.`;
                })}>
                Connect PTY
              </button>
            </>
          ) : null}
        </div>
      ) : null}

      {command ? (
        <pre className="mt-2 overflow-x-auto rounded-md border border-border bg-background p-2 text-[11px] whitespace-pre-wrap break-all">{command}</pre>
      ) : null}
      {notice ? <p className="mt-2 leading-5" role="status">{notice}</p> : null}
    </div>
  );
}
