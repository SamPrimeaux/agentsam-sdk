import { useEffect, useMemo, useState } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Check, Copy, Eye, EyeOff, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { vaultRequest } from "@/lib/vault/client";

type OwnerKind = "account" | "service";
type Access = "all" | "read-only" | "custom";
type SubjectType = "account" | "repo" | "instance" | "connection";
type ClientType = "cli" | "ci" | "agent" | "integration";
type Capability = {
  capability_key: string;
  domain: string;
  verb: string;
  description: string;
  is_mutating: number | boolean;
};

const MINT_ERRORS: Record<string, string> = {
  scopes_required: "Choose what this key can do.",
  unknown_scopes: "One of the selected permissions is no longer available. Refresh and try again.",
  no_read_only_capabilities: "No read-only permissions are available yet.",
  credential_subject_not_found: "That repository, machine instance, or connection does not belong to this account.",
  credential_subject_account_mismatch: "The account subject must match the signed-in account.",
  credential_subject_type_invalid: "Choose a supported credential subject.",
  credential_subject_id_required: "Enter the resource ID for this credential subject.",
};

function shellContainer(): HTMLElement | undefined {
  if (typeof document === "undefined") return undefined;
  return document.querySelector<HTMLElement>(".agentsam-shell") || undefined;
}

export function MintCredentialModal({
  open,
  onOpenChange,
  onMinted,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onMinted: () => void;
}) {
  const [kind, setKind] = useState<OwnerKind>("account");
  const [clientType, setClientType] = useState<ClientType>("cli");
  const [subjectType, setSubjectType] = useState<SubjectType>("account");
  const [subjectId, setSubjectId] = useState("");
  const [name, setName] = useState("");
  const [expiration, setExpiration] = useState("never");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [secretOnce, setSecretOnce] = useState<string | null>(null);
  const [envName, setEnvName] = useState("AGENTSAM_API_KEY");
  const [showSecret, setShowSecret] = useState(false);
  const [copied, setCopied] = useState(false);
  const [access, setAccess] = useState<Access>("all");
  const [caps, setCaps] = useState<Capability[]>([]);
  const [capsFailed, setCapsFailed] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [filter, setFilter] = useState("");

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSecretOnce(null);
    setShowSecret(false);
    setCopied(false);
    setKind("account");
    setClientType("cli");
    setSubjectType("account");
    setSubjectId("");
    setName("");
    setExpiration("never");
    setEnvName("AGENTSAM_API_KEY");
    setAccess("all");
    setPicked([]);
    setFilter("");
    setCapsFailed(false);
    void vaultRequest<{ capabilities?: Capability[] }>("/api/vault/credentials/capabilities", { method: "GET" })
      .then((res) => {
        if (res.ok && Array.isArray(res.data.capabilities)) setCaps(res.data.capabilities);
        else setCapsFailed(true);
      })
      .catch(() => setCapsFailed(true));
  }, [open]);

  async function mint(event: React.FormEvent) {
    event.preventDefault();
    const label = name.trim();
    if (!label) {
      setError("Name is required — choose any label you will recognize.");
      return;
    }
    if (access === "custom" && picked.length === 0) {
      setError("Choose at least one permission, or pick Everything or Read only.");
      return;
    }
    if (kind === "service" && subjectType !== "account" && !subjectId.trim()) {
      setError("Enter the resource ID this service key should be bound to.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const response = await vaultRequest<{
        error?: string;
        secret_once?: string;
        env?: string;
        credential?: { env?: string };
      }>("/api/vault/credentials", {
        method: "POST",
        body: {
          kind,
          name: label,
          expiration,
          client_type: clientType,
          subject_type: subjectType,
          ...(subjectType !== "account" ? { subject_id: subjectId.trim() } : {}),
          ...(access === "custom" ? { scopes: picked } : { permissions: access }),
        },
      });
      if (!response.ok) throw new Error(MINT_ERRORS[response.data.error ?? ""] ?? "Could not create the key. Try again.");
      const secret = String(response.data.secret_once || "").trim();
      if (!secret) throw new Error("The server did not return a key. Try again.");
      const expectedPrefix = kind === "service" ? "brk_" : "aak_";
      if (!secret.startsWith(expectedPrefix)) {
        throw new Error("The key came back in an unexpected format. Try again.");
      }
      setSecretOnce(secret);
      setEnvName(
        response.data.env ||
          response.data.credential?.env ||
          (kind === "service" ? "AGENTSAM_BRIDGE_KEY" : "AGENTSAM_API_KEY"),
      );
      onMinted();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not mint credential");
    } finally {
      setSaving(false);
    }
  }

  const groups = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    const byDomain = new Map<string, Capability[]>();
    for (const cap of caps) {
      if (needle && !(cap.capability_key + " " + cap.description).toLowerCase().includes(needle)) continue;
      byDomain.set(cap.domain, [...(byDomain.get(cap.domain) ?? []), cap]);
    }
    return [...byDomain.entries()];
  }, [caps, filter]);

  function toggle(key: string) {
    setPicked((current) => (current.includes(key) ? current.filter((k) => k !== key) : [...current, key]));
  }

  async function copySecret() {
    if (!secretOnce) return;
    try {
      await navigator.clipboard.writeText(secretOnce);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setError("Could not copy to clipboard");
    }
  }

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal container={shellContainer()}>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-ink/70" />
        <DialogPrimitive.Content className="fixed top-1/2 left-1/2 z-50 max-h-[calc(100vh-2rem)] w-[min(34rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl bg-card p-5 shadow-hairline">
          <div className="flex items-start justify-between gap-4">
            <div>
              <DialogPrimitive.Title className="text-lg font-medium tracking-tight text-foreground">
                {secretOnce ? "Copy your secret key" : "Create AgentSam key"}
              </DialogPrimitive.Title>
              <DialogPrimitive.Description className="mt-1 text-sm leading-relaxed text-muted-foreground">
                {secretOnce
                  ? "This is the only time the full key is shown. Copy it and store it somewhere safe."
                  : "Use AgentSam from your own code, machines and workers."}
              </DialogPrimitive.Description>
            </div>
            <DialogPrimitive.Close asChild>
              <Button type="button" variant="ghost" size="icon" aria-label="Close">
                <X className="size-4" />
              </Button>
            </DialogPrimitive.Close>
          </div>

          {secretOnce ? (
            <div className="mt-6 space-y-4">
              <div className="rounded-lg bg-muted px-3 py-2 text-sm text-foreground shadow-hairline">
                Once you close this window you can't view the key again. If you lose it, revoke it and create a new one.
              </div>
              <label className="block space-y-2 text-sm font-medium text-foreground">
                <span>{envName}</span>
                <div className="relative">
                  <Input
                    type={showSecret ? "text" : "password"}
                    value={secretOnce}
                    readOnly
                    className="h-11 pr-24 text-xs"
                  />
                  <div className="absolute inset-y-0 right-0 flex items-center">
                    <button
                      type="button"
                      className="flex size-10 items-center justify-center text-muted-foreground hover:text-foreground"
                      onClick={() => setShowSecret((v) => !v)}
                      aria-label={showSecret ? "Hide" : "Show"}
                    >
                      {showSecret ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                    </button>
                    <button
                      type="button"
                      className="flex size-10 items-center justify-center text-muted-foreground hover:text-foreground"
                      onClick={() => void copySecret()}
                      aria-label="Copy"
                    >
                      {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
                    </button>
                  </div>
                </div>
                <span className="block text-xs font-normal text-muted-foreground">
                  Export as <code className="text-foreground">{envName}</code>.
                </span>
              </label>
              <Button type="button" className="w-full" onClick={() => onOpenChange(false)}>
                Done
              </Button>
            </div>
          ) : (
            <form className="mt-6 space-y-4" onSubmit={(event) => void mint(event)}>
              <div>
                <span className="mb-2 block text-sm font-medium text-foreground">Key type</span>
                <div role="radiogroup" aria-label="Key type" className="grid gap-2 sm:grid-cols-2">
                  {(
                    [
                      ["account", "API key", "Use AgentSam programmatically from the CLI, the SDK or your own scripts, with access to your account.", "AGENTSAM_API_KEY"],
                      ["service", "Bridge key", "Connect your AgentSam to your own workers and services so they can work together.", "AGENTSAM_BRIDGE_KEY"],
                    ] as const
                  ).map(([value, label, blurb, envHint]) => (
                    <button
                      key={value}
                      type="button"
                      role="radio"
                      aria-checked={kind === value}
                      onClick={() => {
                        setKind(value);
                        setClientType(value === "service" ? "integration" : "cli");
                        setSubjectType("account");
                        setSubjectId("");
                        setAccess(value === "service" ? "read-only" : "all");
                        setError(null);
                      }}
                      className={
                        "rounded-xl p-3 text-left shadow-hairline transition-colors " +
                        (kind === value ? "bg-muted text-foreground ring-1 ring-foreground/40" : "text-muted-foreground hover:bg-muted/50 hover:text-foreground")
                      }
                    >
                      <span className="block text-sm font-medium text-foreground">{label}</span>
                      <span className="mt-1 block text-xs leading-5">{blurb}</span>
                      <code className="mt-2 block truncate text-[11px] opacity-70">{envHint}</code>
                    </button>
                  ))}
                </div>
              </div>

              <label className="block space-y-2 text-sm font-medium text-foreground">
                <span>Key name</span>
                <Input
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder={kind === "service" ? "e.g. Production workers" : "e.g. Studio MacBook"}
                  required
                  maxLength={120}
                  autoFocus
                />
                <span className="block text-xs font-normal text-muted-foreground">A label only you see, so you can tell your keys apart.</span>
              </label>

              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block space-y-2 text-sm font-medium text-foreground">
                  <span>Client type</span>
                  <select
                    value={clientType}
                    onChange={(event) => setClientType(event.target.value as ClientType)}
                    className="h-11 w-full rounded-lg bg-muted px-3 text-sm text-foreground shadow-hairline focus-visible:outline-none"
                  >
                    <option value="cli">CLI</option>
                    <option value="ci">CI / automation</option>
                    <option value="agent">Agent</option>
                    <option value="integration">Integration</option>
                  </select>
                </label>
                {kind === "service" ? (
                  <label className="block space-y-2 text-sm font-medium text-foreground">
                    <span>Subject</span>
                    <select
                      value={subjectType}
                      onChange={(event) => {
                        setSubjectType(event.target.value as SubjectType);
                        setSubjectId("");
                      }}
                      className="h-11 w-full rounded-lg bg-muted px-3 text-sm text-foreground shadow-hairline focus-visible:outline-none"
                    >
                      <option value="account">Account</option>
                      <option value="repo">Repository</option>
                      <option value="instance">Machine instance</option>
                      <option value="connection">Machine connection</option>
                    </select>
                  </label>
                ) : (
                  <div className="flex items-end text-xs leading-5 text-muted-foreground">
                    Account subject is bound automatically to the signed-in account.
                  </div>
                )}
              </div>
              {kind === "service" && subjectType !== "account" ? (
                <label className="block space-y-2 text-sm font-medium text-foreground">
                  <span>{subjectType === "repo" ? "Repository ID" : subjectType === "instance" ? "Machine instance ID" : "Machine connection ID"}</span>
                  <Input
                    value={subjectId}
                    onChange={(event) => setSubjectId(event.target.value)}
                    placeholder={subjectType === "repo" ? "repo_…" : subjectType === "instance" ? "tinst_…" : "conn_…"}
                    required
                  />
                  <span className="block text-xs font-normal text-muted-foreground">
                    This credential will be limited to that account-owned resource. The ID is verified before the key is issued.
                  </span>
                </label>
              ) : null}

              <label className="block space-y-2 text-sm font-medium text-foreground">
                <span>Expires</span>
                <select
                  value={expiration}
                  onChange={(event) => setExpiration(event.target.value)}
                  className="h-11 w-full rounded-lg bg-muted px-3 text-sm text-foreground shadow-hairline focus-visible:outline-none"
                >
                  <option value="never">Never</option>
                  <option value="30 days">After 30 days</option>
                  <option value="90 days">After 90 days</option>
                  <option value="1 year">After 1 year</option>
                </select>
              </label>

              <div>
                <span className="mb-2 block text-sm font-medium text-foreground">Access</span>
                <div className="inline-flex rounded-lg bg-muted p-0.5 shadow-hairline">
                  {(
                    [
                      ["all", "Full access"],
                      ["read-only", "Read only"],
                      ["custom", "Custom"],
                    ] as const
                  ).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => { setAccess(value); setError(null); }}
                      className={
                        access === value
                          ? "rounded-md bg-foreground px-3 py-2 text-xs font-medium text-background"
                          : "rounded-md px-3 py-2 text-xs font-medium text-muted-foreground hover:text-foreground"
                      }
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <p className="mt-2 text-xs leading-5 text-muted-foreground">
                  {access === "all"
                    ? "Can do anything your account can do in AgentSam."
                    : access === "read-only"
                      ? "Can view data but can't change anything."
                      : "You choose exactly which actions this key can take."}
                </p>
                {access === "custom" ? (
                  <div className="mt-3 space-y-2">
                    {capsFailed ? (
                      <p className="text-sm text-muted-foreground">
                        Permissions could not be loaded. Close this and try again.
                      </p>
                    ) : (
                      <>
                        <p className="text-xs text-muted-foreground">{picked.length} selected</p>
                        <Input
                          value={filter}
                          onChange={(event) => setFilter(event.target.value)}
                          placeholder="Search permissions"
                          aria-label="Search permissions"
                        />
                        <div className="max-h-56 space-y-3 overflow-y-auto rounded-lg bg-muted p-3 shadow-hairline">
                          {groups.map(([domain, items]) => (
                            <div key={domain}>
                              <div className="mb-1 flex items-center justify-between">
                                <p className="text-xs font-medium capitalize text-foreground">{domain.replace(/[_-]+/g, " ")}</p>
                                <button
                                  type="button"
                                  className="text-[11px] text-muted-foreground hover:text-foreground"
                                  onClick={() => {
                                    const keys = items.map((cap) => cap.capability_key);
                                    const all = keys.every((key) => picked.includes(key));
                                    setPicked((current) => all ? current.filter((key) => !keys.includes(key)) : Array.from(new Set([...current, ...keys])));
                                  }}
                                >
                                  {items.every((cap) => picked.includes(cap.capability_key)) ? "Clear" : "Select all"}
                                </button>
                              </div>
                              {items.map((cap) => (
                                <label key={cap.capability_key} className="flex items-start gap-2 py-1 text-sm text-foreground">
                                  <input
                                    type="checkbox"
                                    checked={picked.includes(cap.capability_key)}
                                    onChange={() => toggle(cap.capability_key)}
                                    className="mt-1"
                                  />
                                  <span>
                                    {cap.verb}
                                    {cap.is_mutating ? (
                                      <span className="ml-2 rounded bg-background px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">Can change data</span>
                                    ) : null}
                                    <span className="block text-xs text-muted-foreground">{cap.description}</span>
                                  </span>
                                </label>
                              ))}
                            </div>
                          ))}
                        </div>
                      </>
                    )}
                  </div>
                ) : null}
              </div>

              {error ? (
                <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
                  {error}
                </p>
              ) : null}

              <div className="flex flex-wrap justify-end gap-2 pt-2">
                <DialogPrimitive.Close asChild>
                  <Button type="button" variant="ghost">
                    Cancel
                  </Button>
                </DialogPrimitive.Close>
                <Button type="submit" disabled={saving || !name.trim()}>
                  {saving ? <Loader2 className="size-4 animate-spin" /> : null}
                  {saving ? "Minting…" : "Create secret key"}
                </Button>
              </div>
            </form>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
