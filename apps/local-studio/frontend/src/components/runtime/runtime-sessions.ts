import type { StudioTerminalSession } from "@/lib/work/terminal-sessions";

/** Connected status must come from a live, provider-bound session, not a CLI probe or OAuth grant. */
export type RuntimeKind = "local" | "docker" | "gcp" | "cf-sandbox" | "cf-container";
export type RuntimeSessionEvidence = Pick<StudioTerminalSession, "state" | "lane" | "connectionId" | "instanceId" | "runtimeLabel" | "runtimeProviderId" | "executionLocation" | "isolationMode">;

export const RUNTIME_PROVIDER_IDS: Record<RuntimeKind, string> = {
  local: "agentsamd",
  docker: "docker_engine",
  gcp: "google_cloud",
  "cf-sandbox": "cloudflare_sandbox",
  "cf-container": "cloudflare_container",
};

export function isConnectedRuntimeSession(id: RuntimeKind, session: RuntimeSessionEvidence): boolean {
  if (session.state !== "connected") return false;
  if (session.runtimeProviderId) return session.runtimeProviderId === RUNTIME_PROVIDER_IDS[id];
  if (id === "local") return session.lane === "local";
  const source = [session.runtimeLabel, session.connectionId, session.instanceId].filter(Boolean).join(" ");
  if (id === "gcp") return session.lane === "remote" && /google|gcp/i.test(source);
  // A local CLI with Docker installed is not a running Docker container.
  if (id === "docker") return /^docker[:/-]/i.test(session.connectionId) || /^docker container\b/i.test(session.runtimeLabel || "");
  if (id === "cf-sandbox") return session.lane === "sandbox" && /sandbox/i.test(source);
  if (id === "cf-container") return session.lane === "sandbox" && /container/i.test(source);
  return false;
}

/**
 * Sandbox is an isolation profile, not a provider. The same profile runs on
 * whichever container host the user has: Docker or Apple containers on their
 * computer, or Cloudflare Containers remotely. Hosts differ only in where the
 * box lives and how it is billed; session/PTY/authority semantics are shared.
 */
export type SandboxHost = "docker" | "apple_container" | "cloudflare_container";
export type SandboxProfile = {
  profile: "sandbox";
  hosts: SandboxHost[];
  /** Plain-English cost model; never invent a dollar figure here. */
  cost: string;
  lifecycle: string;
};
export const SANDBOX_PROFILE_BY_KIND: Partial<Record<RuntimeKind, SandboxProfile>> = {
  docker: {
    profile: "sandbox",
    hosts: ["docker", "apple_container"],
    cost: "Runs on your computer's own resources; no cloud per-use charge.",
    lifecycle: "Create on demand, connect a PTY, delete when done; nothing runs or bills while idle.",
  },
  "cf-sandbox": {
    profile: "sandbox",
    hosts: ["cloudflare_container"],
    cost: "Cloudflare Containers bill per use, so the sandbox sleeps when idle and wakes only for real exec/terminal work.",
    lifecycle: "Per-account sandbox; container starts on first exec or terminal attach and sleeps after idle.",
  },
  "cf-container": {
    profile: "sandbox",
    hosts: ["cloudflare_container"],
    cost: "Cloudflare Containers bill per use; registered applications should sleep when idle, never poll or stay always-on.",
    lifecycle: "Raw container applications stay registered and visible; account exec/PTY runs through the sandbox profile on the same host.",
  },
};
export function sandboxProfileFor(kind: RuntimeKind): SandboxProfile | undefined {
  return SANDBOX_PROFILE_BY_KIND[kind];
}
