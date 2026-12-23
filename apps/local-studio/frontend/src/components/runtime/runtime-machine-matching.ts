import type { RegisteredMachineConnection } from "@/lib/connections/client";
import type { RuntimeKind } from "./runtime-sessions";

/**
 * Structured runtime-to-machine matching. Provider/adapter/lane/substrate
 * fields decide the match — never a regex over concatenated strings, which
 * cross-matched duplicates and let the first stale row win. Candidates are
 * ranked by server status (verified first), then default, priority and
 * probe recency. Heartbeat (last_seen_at) is liveness only and never
 * proves health; only a fresh server-verified probe does.
 */
export function machineMatchesRuntime(kind: RuntimeKind, machine: RegisteredMachineConnection): boolean {
  if (!machine.connection_id) return false;
  const adapter = (machine.runtime_adapter || "").toLowerCase();
  const provider = (machine.provider || "").toLowerCase();
  const product = (machine.provider_product || "").toLowerCase();
  const lane = (machine.execution_lane || "").toLowerCase();
  const substrate = (machine.substrate || "").toLowerCase();
  switch (kind) {
    case "local":
      return adapter === "agentsamd" && lane !== "remote" && lane !== "sandbox" && substrate !== "container";
    case "docker":
      return adapter.includes("docker") || provider.includes("docker") || product.includes("docker");
    case "gcp":
      return provider === "google_cloud" || provider === "gcp" || product.includes("google");
    case "cf-sandbox":
      return adapter === "cloudflare_sandbox" || product === "cloudflare_sandbox";
    case "cf-container":
      return adapter === "cloudflare_container" || product === "cloudflare_container";
    default:
      return false;
  }
}

const STATUS_RANK: Record<string, number> = {
  verified_online: 0, paired_not_verified: 1, paired_local_only: 2, probe_failed: 3,
  disabled: 4, waiting_for_pairing: 5, credential_expired: 6, not_paired: 7,
  revoked: 8, transport_retired: 9,
};

export function machineCandidateRank(machine: RegisteredMachineConnection): number {
  const code = machine.status?.code;
  if (code && code in STATUS_RANK) return STATUS_RANK[code];
  // Older registry payloads without server status: fresh healthy probe only.
  if (machine.health_status === "healthy" && machine.health_checked_at
    && Math.abs(Date.now() / 1000 - machine.health_checked_at) <= 300) return 0;
  if (machine.is_active && machine.endpoint_url) return 1;
  return 5;
}

export function selectRuntimeMachine(
  kind: RuntimeKind,
  items: RegisteredMachineConnection[] | undefined,
): { machine?: RegisteredMachineConnection; duplicateCount: number } {
  const candidates = (items || []).filter((machine) => machineMatchesRuntime(kind, machine));
  const sorted = [...candidates].sort((a, b) =>
    machineCandidateRank(a) - machineCandidateRank(b)
    || Number(b.is_default) - Number(a.is_default)
    || (a.priority ?? 50) - (b.priority ?? 50)
    || (b.health_checked_at || 0) - (a.health_checked_at || 0));
  return { machine: sorted[0], duplicateCount: Math.max(0, candidates.length - 1) };
}

/** Verified means the server status says a fresh execution probe passed. */
export function isVerifiedMachine(machine: RegisteredMachineConnection | undefined): boolean {
  if (!machine?.connection_id) return false;
  if (machine.status?.code) return machine.status.code === "verified_online";
  return machine.health_status === "healthy" && Boolean(machine.health_checked_at)
    && Math.abs(Date.now() / 1000 - (machine.health_checked_at as number)) <= 300;
}
