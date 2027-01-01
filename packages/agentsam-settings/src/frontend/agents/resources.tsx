import { useState } from "react";
import type { SettingsAgentEnvironment, SettingsHost, SettingsSnapshot } from "../../contracts/index";
import { actionClass, Empty, Facts, LoadState, Row, Rows, SearchInput, useLoad, when } from "./ui";

export function EnvironmentList({ snapshot, host, onOpen }: { snapshot: SettingsSnapshot; host: SettingsHost; onOpen: (id: string) => void }) {
  const [query, setQuery] = useState("");
  const all = snapshot.agentEnvironments;
  const manage = host.openSettingsUnit
    ? <button type="button" className={actionClass} onClick={() => host.openSettingsUnit?.("runtime")}>Manage machines &amp; runtimes</button> : undefined;
  if (!all) return <Empty action={manage}>Environments could not be loaded.</Empty>;
  if (!all.length) return <Empty action={manage}>No environments yet. Connect a machine or runtime to give agents somewhere to work.</Empty>;
  const needle = query.trim().toLowerCase();
  return <div className="space-y-4">
    <div className="flex flex-wrap gap-2"><SearchInput label="Search environments" value={query} onChange={setQuery} />{manage}</div>
    <Rows>{all.filter(e => !needle || [e.name, e.kind, e.platform].some(v => v?.toLowerCase().includes(needle))).map(environment =>
      <Row key={environment.id} onOpen={() => onOpen(environment.id)} label={"Open " + environment.name}>
        <span className="min-w-40 flex-1 font-semibold">{environment.name}</span>
        <span className="text-xs text-muted-foreground">{[environment.kind, environment.platform].filter(Boolean).join(" · ")}</span>
        {environment.isDefault && <span className="rounded-full border border-border px-2 py-0.5 text-xs">Default</span>}
      </Row>)}</Rows>
  </div>;
}

export function EnvironmentDetail({ environment, host }: { environment?: SettingsAgentEnvironment; host: SettingsHost }) {
  if (!environment) return <Empty>That environment was not found in this account.</Empty>;
  return <div className="space-y-4">
    <Facts items={[
      ["Environment ID", <code key="id" className="text-xs">{environment.id}</code>], ["Type", environment.kind], ["Platform", environment.platform],
      ["Runtime", environment.runtime], ["Transport", environment.transport], ["Default", environment.isDefault ? "Yes" : "No"],
    ]} />
    {host.openSettingsUnit && <button type="button" className={actionClass} onClick={() => host.openSettingsUnit?.("runtime")}>Manage in Machines &amp; runtimes</button>}
  </div>;
}

export function VaultList({ snapshot, host }: { snapshot: SettingsSnapshot; host: SettingsHost }) {
  const list = useLoad("vault", host.listCredentials ? () => host.listCredentials!() : async () => snapshot.credentials);
  const manage = host.openSettingsUnit
    ? <button type="button" className={actionClass} onClick={() => host.openSettingsUnit?.("keys")}>Manage keys &amp; secrets</button> : undefined;
  if (list.loading || list.error) return <LoadState {...list} />;
  if (!list.data?.length) return <Empty action={manage}>No secrets yet. Add a credential, then choose where it can be used.</Empty>;
  return <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm text-muted-foreground">Credentials stored for this account. Values are never shown here.</p>{manage}
    </div>
    <ul className="divide-y divide-border/70 rounded-2xl border border-border/70">
      {list.data.map(item => <li key={item.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-sm">
        <span className="min-w-40 flex-1"><span className="block font-semibold">{item.name}</span>
          <span className="block font-mono text-xs text-muted-foreground">{item.secretPreview}</span></span>
        <span className="text-xs text-muted-foreground">{item.provider || item.kind}</span>
        <span className="text-xs text-muted-foreground">Last used {when(item.lastUsed)}</span>
        <span className="rounded-full border border-border px-2 py-0.5 text-xs capitalize">{item.status}</span>
      </li>)}
    </ul>
  </div>;
}
