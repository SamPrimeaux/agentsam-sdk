import { useCallback, useEffect, useState } from "react";
import { KeyRound } from "lucide-react";
import { SettingsKeysPage } from "@inneranimalmedia/agentsam-key-manager/SettingsKeysPage";
import { localStudioSettingsHost } from "./localStudioSettingsHost";
import { DeviceProviderKeys } from "./DeviceProviderKeys";
import { identitySessionExists, isPackagedDesktop } from "@/lib/desktop/tauri";

export function LiveKeysSettingsPage({ view = "credentials", embedded = false }: { view?: string; embedded?: boolean }) {
  const initialService = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("add") || undefined : undefined;
  const activeView = initialService ? "secrets" : view;
  const packaged = isPackagedDesktop();
  const [signedIn, setSignedIn] = useState(!packaged);
  const [identityReady, setIdentityReady] = useState(!packaged);
  const [refreshToken, setRefreshToken] = useState(0);
  const [accountRefresh, setAccountRefresh] = useState(0);
  const changed = useCallback(async () => { setRefreshToken(n => n + 1); }, []);
  const deviceChanged = useCallback(() => { setAccountRefresh(n => n + 1); }, []);

  useEffect(() => {
    if (!packaged) return;
    let cancelled = false;
    void identitySessionExists().then(exists => { if (!cancelled) { setSignedIn(exists); setIdentityReady(true); } }).catch(() => { if (!cancelled) setIdentityReady(true); });
    return () => { cancelled = true; };
  }, [packaged]);

  return <div className={embedded ? "space-y-6" : "h-full overflow-y-auto"}>
    <div className={embedded ? "space-y-6" : "mx-auto w-full max-w-[1180px] space-y-6 px-4 py-5 sm:px-6 lg:px-8"}>
      {!embedded && <header className="flex items-center gap-2"><KeyRound className="size-5"/><h1 className="text-lg font-semibold">Keys &amp; Secrets</h1></header>}
      {initialService === "completeful" && <a href="/admin/products/create" className="text-sm text-accent underline underline-offset-4">Return to Product Studio</a>}
      {!identityReady ? <p role="status" className="text-sm text-muted-foreground">Checking account session…</p>
        : signedIn ? <SettingsKeysPage key={activeView + ":" + accountRefresh} view={activeView} host={localStudioSettingsHost} onChanged={changed} initialService={initialService} startAdd={!!initialService && accountRefresh === 0}/>
        : <section className="rounded-xl border border-border p-4">
          <h2 className="text-base font-semibold">Account Vault unavailable on this device</h2>
          <p className="mt-1 text-sm text-muted-foreground">Connect an AgentSam account to manage its credentials, Vault and services. Device credentials remain separate.</p>
          <button type="button" className="mt-3 rounded-lg border border-border px-3 py-2 text-sm hover:bg-muted" onClick={() => window.dispatchEvent(new CustomEvent("agentsam:identity-open"))}>Connect account</button>
        </section>}
      {packaged && activeView === "secrets" && <section className="space-y-3 border-t border-border pt-5">
        <div><h2 className="text-base font-semibold">Device provider credentials</h2>
        <p className="mt-1 text-sm text-muted-foreground">Machine-local credentials remain separate from account Vault custody. Explicit device synchronization is subject to the account and native credential controls.</p></div>
        <DeviceProviderKeys refreshToken={refreshToken} onAccountChanged={deviceChanged}/>
      </section>}
    </div>
  </div>;
}
