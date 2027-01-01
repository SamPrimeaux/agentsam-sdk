import { useState } from "react";
import type { SettingsAgent, SettingsAgentEnvironment, SettingsAgentInstance, SettingsAgentVault, SettingsHost } from "../../contracts/index";
import { inputClass } from "./sections";
import { actionClass, Empty, LoadState, primaryClass, Row, Rows, useLoad } from "./ui";

const BLANK: SettingsAgentEnvironment = { instanceId: null, workdir: "", setupScript: "", network: "restricted", repositories: [], allowedHosts: [], variables: {} };
const NETWORK = { none: "No network", restricted: "Only the hosts listed", full: "Full network" } as const;

const PROBLEMS: Record<string, string> = {
  workdir_must_be_absolute: "The working directory must start with /.",
  setup_script_too_long: "The setup script is too long.",
  repository_invalid: "Each repository needs to be owner/name or an https address.",
  allowed_host_invalid: "Each host needs to look like api.example.com.",
  variables_invalid: "Variables need to be NAME=value, with capital letters in the name.",
  secret_belongs_in_vault: "Put keys, tokens and passwords in the vault, not in variables.",
  instance_not_found: "That machine is not in this account.",
};
const message = (cause: unknown) => {
  const text = cause instanceof Error ? cause.message : "";
  return PROBLEMS[text] ?? (text || "Could not save.");
};

const lines = (text: string) => text.split("\n").map(line => line.trim()).filter(Boolean);
const variablesFrom = (text: string) => Object.fromEntries(lines(text).map(line => {
  const at = line.indexOf("=");
  return at < 0 ? [line, ""] : [line.slice(0, at).trim(), line.slice(at + 1)];
}));

export function AgentEnvironmentForm({ agent, host, onChanged }: { agent: SettingsAgent; host: SettingsHost; onChanged: () => Promise<void> }) {
  const load = useLoad("environment:" + agent.id, host.getAgentEnvironment ? () => host.getAgentEnvironment!(agent.id) : undefined);
  if (load.loading || load.error) return <LoadState {...load} />;
  if (!load.data) return null;
  return <EnvironmentFields initial={load.data.environment ?? BLANK} instances={load.data.instances}
    save={host.saveAgentEnvironment ? async next => { await host.saveAgentEnvironment!(agent.id, next); await onChanged(); } : undefined} />;
}

function EnvironmentFields({ initial, instances, save }: {
  initial: SettingsAgentEnvironment; instances: SettingsAgentInstance[]; save?: (next: SettingsAgentEnvironment) => Promise<void>;
}) {
  const [value, setValue] = useState(initial);
  const [text, setText] = useState(() => ({
    repositories: initial.repositories.join("\n"), allowedHosts: initial.allowedHosts.join("\n"),
    variables: Object.entries(initial.variables).map(([name, item]) => name + "=" + item).join("\n"),
  }));
  const [status, setStatus] = useState<{ saving?: boolean; saved?: boolean; error?: string }>({});
  const change = (patch: Partial<SettingsAgentEnvironment>) => { setValue(current => ({ ...current, ...patch })); setStatus({}); };
  const type = (key: keyof typeof text, next: string) => { setText(current => ({ ...current, [key]: next })); setStatus({}); };
  async function submit() {
    setStatus({ saving: true });
    try {
      await save!({ ...value, repositories: lines(text.repositories), allowedHosts: lines(text.allowedHosts), variables: variablesFrom(text.variables) });
      setStatus({ saved: true });
    } catch (cause) { setStatus({ error: message(cause) }); }
  }
  const area = (label: string, current: string, onChange: (next: string) => void, placeholder: string) =>
    <label className="block space-y-1 text-sm"><span className="font-medium">{label}</span>
      <textarea className={inputClass + " min-h-24 py-2 font-mono text-xs"} value={current} placeholder={placeholder} onChange={event => onChange(event.target.value)} /></label>;

  return <section aria-label="Environment" className="space-y-4 rounded-2xl border border-border/70 p-5">
    <h2 className="text-sm font-semibold">Environment</h2>
    <div className="grid gap-4 sm:grid-cols-2">
      <label className="block space-y-1 text-sm"><span className="font-medium">Machine</span>
        <select className={inputClass} value={value.instanceId ?? ""} onChange={event => change({ instanceId: event.target.value || null })}>
          <option value="">No machine</option>
          {instances.map(item => <option key={item.id} value={item.id}>{item.name} · {item.substrate} · {item.status}</option>)}
        </select></label>
      <label className="block space-y-1 text-sm"><span className="font-medium">Working directory</span>
        <input className={inputClass} value={value.workdir} placeholder="/workspace" onChange={event => change({ workdir: event.target.value })} /></label>
    </div>
    {area("Repositories", text.repositories, next => type("repositories", next), "owner/name, one per line")}
    {area("Setup script", value.setupScript, next => change({ setupScript: next }), "npm ci")}
    <label className="block space-y-1 text-sm"><span className="font-medium">Network</span>
      <select className={inputClass} value={value.network} onChange={event => change({ network: event.target.value as SettingsAgentEnvironment["network"] })}>
        {Object.entries(NETWORK).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
    {value.network === "restricted" && area("Allowed hosts", text.allowedHosts, next => type("allowedHosts", next), "api.example.com, one per line")}
    {area("Variables", text.variables, next => type("variables", next), "NODE_ENV=production")}
    {status.error && <p role="alert" className="text-sm text-[var(--settings-danger-ink)]">{status.error}</p>}
    <div className="flex items-center justify-end gap-3">
      {status.saved && <span role="status" className="text-sm text-muted-foreground">Saved</span>}
      <button type="button" className={primaryClass} disabled={!save || status.saving} onClick={() => void submit()}>{status.saving ? "Saving…" : "Save environment"}</button>
    </div>
  </section>;
}

export function AgentVaultPanel({ agent, host, onChanged }: { agent: SettingsAgent; host: SettingsHost; onChanged: () => Promise<void> }) {
  const load = useLoad("vault:" + agent.id, host.getAgentVault ? () => host.getAgentVault!(agent.id) : undefined);
  const [changed, setChanged] = useState<SettingsAgentVault>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const view = changed ?? load.data;
  async function run(action: () => Promise<SettingsAgentVault>, created = false) {
    setBusy(true); setError("");
    try { setChanged(await action()); if (created) await onChanged(); }
    catch (cause) { setError(message(cause)); }
    finally { setBusy(false); }
  }
  return <section aria-label={agent.name + " vault"} className="space-y-3 rounded-2xl border border-border/70 p-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-sm font-semibold">{agent.name} vault</h2>
      {view && !view.vault && host.createAgentVault &&
        <button type="button" className={actionClass} disabled={busy} onClick={() => void run(() => host.createAgentVault!(agent.id), true)}>Create vault</button>}
    </div>
    {(load.loading || load.error) && !view && <LoadState {...load} />}
    {view?.vault && <>
      {view.secrets.length === 0 && <p className="text-sm text-muted-foreground">No secrets in this vault yet.</p>}
      <ul className="divide-y divide-border/70">
        {view.secrets.map(item => <li key={item.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
          <span className="min-w-40 flex-1 font-medium">{item.name}</span><span className="text-xs text-muted-foreground">{item.service}</span>
          <button type="button" className={actionClass} disabled={busy} onClick={() => void run(() => host.setAgentVaultSecret!(agent.id, item.id, false))}>Remove</button>
        </li>)}
      </ul>
      <div className="flex flex-wrap gap-2">
        <select aria-label={"Add a secret to " + agent.name} className={inputClass + " min-w-0 flex-1"} value="" disabled={busy || !view.available.length}
          onChange={event => { const id = event.target.value; if (id) void run(() => host.setAgentVaultSecret!(agent.id, id, true)); }}>
          <option value="">{view.available.length ? "Add a stored secret…" : "No unassigned secrets"}</option>
          {view.available.map(item => <option key={item.id} value={item.id}>{item.name} · {item.service}</option>)}
        </select>
        {host.openSettingsUnit && <button type="button" className={actionClass} onClick={() => host.openSettingsUnit?.("keys")}>New key</button>}
      </div>
    </>}
    {error && <p role="alert" className="text-sm text-[var(--settings-danger-ink)]">{error}</p>}
  </section>;
}

export function EnvironmentList({ agents, onOpen, onSetUp }: { agents: SettingsAgent[]; onOpen: (id: string) => void; onSetUp: (agent: SettingsAgent) => void }) {
  if (!agents.length) return <Empty>Create an agent to give it an environment.</Empty>;
  return <Rows>{agents.map(agent => <Row key={agent.id} label={agent.name + " environment"}
    onOpen={() => agent.environment?.id ? onOpen(agent.environment.id) : onSetUp(agent)}>
    <span className="min-w-40 flex-1 font-semibold">{agent.name}</span>
    <span className="text-xs text-muted-foreground">{agent.environment
      ? [agent.environment.workdir, NETWORK[agent.environment.network]].filter(Boolean).join(" · ") : "Set up environment"}</span>
  </Row>)}</Rows>;
}

export function VaultList({ agents, host, onChanged }: { agents: SettingsAgent[]; host: SettingsHost; onChanged: () => Promise<void> }) {
  if (!agents.length) return <Empty>Create an agent to give it a vault.</Empty>;
  return <div className="space-y-4">{agents.map(agent => <AgentVaultPanel key={agent.id} agent={agent} host={host} onChanged={onChanged} />)}</div>;
}
