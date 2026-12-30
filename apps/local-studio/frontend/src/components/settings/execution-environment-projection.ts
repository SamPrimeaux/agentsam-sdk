import type { SettingsExecutionTargets, SettingsRecordedExecutionSession } from "@inneranimalmedia/agentsam-settings/contracts";
import type { SettingsMachine, SettingsMachineConnection } from "@inneranimalmedia/agentsam-settings/frontend";
import type { IDEPluginRuntimeConnection } from "../../lib/work/remote-ide-workspace";

export function projectExecutionTargets(
  machines: Array<SettingsMachine & { provider?: string }>,
  discovered: IDEPluginRuntimeConnection[] | null,
  statusFor: (machine: SettingsMachine, connection: SettingsMachineConnection) => string,
): SettingsExecutionTargets {
  const operations = new Map((discovered ?? []).map(target => [target.id, target]));
  const targets = new Map<string, SettingsExecutionTargets["targets"][number]>();
  for (const machine of machines) {
    for (const connection of machine.connections?.length ? machine.connections : [machine]) {
      if (!connection.connectionId || targets.has(connection.connectionId)) continue;
      const evidence = operations.get(connection.connectionId);
      // Only records the machine registry owns are selectable. Discovery is enrichment,
      // and may fail for an offline connection without erasing it from the inventory.
      const rawLane = connection.executionLane;
      const lane = rawLane === "local" || rawLane === "remote" || rawLane === "sandbox" ? rawLane : null;
      const adapter = connection.runtimeAdapter;
      const matched = evidence && evidence.runtime_adapter === adapter && evidence.execution_lane === lane ? evidence : null;
      const ops = matched && Array.isArray(matched.operations) ? matched.operations : null;
      targets.set(connection.connectionId, {
        id: connection.connectionId,
        instanceId: machine.instanceId,
        name: connection.name || machine.name || connection.connectionId,
        machineName: machine.hostname || machine.name || machine.instanceId,
        provider: matched?.provider || machine.provider || null,
        substrate: machine.substrate || matched?.substrate || null,
        lane,
        adapter,
        status: statusFor(machine, connection),
        healthCheckedAt: connection.healthCheckedAt ?? null,
        operations: ops,
        // Native probes work on the exact connection even after stored health failed.
        // For provider-native adapters, only a named registered probe may be attempted.
        canVerify: Boolean(lane && connection.isActive && (adapter === "agentsamd"
          ? connection.endpointUrl && connection.activeCredentials > 0
          : ops?.includes("runtime.verify"))),
      });
    }
  }
  return { targets: [...targets.values()], capabilityError: discovered === null ? "Live runtime capability discovery could not be completed." : null };
}

const string = (value: unknown) => typeof value === "string" && value.trim() ? value : null;
const timestamp = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;

/** Keep only display-safe terminal ledger fields, never token or execution metadata. */
export function projectRecordedSession(value: unknown): SettingsRecordedExecutionSession | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const id = string(row.id), connectionId = string(row.connection_id), status = string(row.status);
  if (!id || !connectionId || !status) return null;
  return {
    id, connectionId, status, surface: string(row.surface), spawnLevel: string(row.spawn_level), cwd: string(row.cwd),
    createdAt: timestamp(row.created_at), updatedAt: timestamp(row.updated_at), closedAt: timestamp(row.closed_at),
  };
}

export function confirmedSessionStop(payload: unknown, expectedId: string): boolean {
  if (!payload || typeof payload !== "object") return false;
  const result = payload as Record<string, unknown>;
  return result.ok === true && result.session_id === expectedId && result.record === "closed" && result.release_confirmed === true;
}
