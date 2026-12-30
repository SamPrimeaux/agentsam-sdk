import { useCallback } from "react";
import { SettingsConnectionsPanel, type SettingsConnectionsHost } from "@inneranimalmedia/agentsam-settings/frontend";
import { useTerminalSessionStore } from "@/lib/work/terminal-sessions";
import { useWorkStore } from "@/lib/work/store";
import { studioAccountHost } from "@/lib/account/account-host";
import {
  acceptConnectionInvite, connectionInviteStatus, createConnectionInvite, listControllerGrants, revokeControllerGrant, listMachines, updateMachine, verifyMachineRuntime,
} from "@/lib/machines/client";

const go = (to: string) => window.dispatchEvent(new CustomEvent("agentsam:navigate", { detail: { to } }));

const host: SettingsConnectionsHost = {
  listComputers: listMachines,
  updateComputer: updateMachine,
  checkComputer: (_machine, connection) => verifyMachineRuntime(connection.connectionId, connection.executionLane),
  createInvite: createConnectionInvite,
  inviteStatus: connectionInviteStatus,
  acceptInvite: acceptConnectionInvite,
  canIssueInvite: () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window,
  listGrants: async () => (await listControllerGrants()).grants,
  revokeGrant: revokeControllerGrant,
  listDevices: () => studioAccountHost.listAccountSessions(),
  signOutDevice: (id) => studioAccountHost.revokeAccountSession(id),
  openComputerSetup: () => go("/admin/settings/runtime"),
  openWorkspace: () => go("/admin/agentsam"),
  openTerminal: (machine, connection) => {
    // Explicit account-owned target, never runtime-auto or this browser's loopback.
    const lane = connection.executionLane;
    if (lane !== "local" && lane !== "remote" && lane !== "sandbox") return;
    const sessions = useTerminalSessionStore.getState();
    const existing = sessions.sessions.find(item => item.connectionId === connection.connectionId && item.state === "connected" && item.executionLocation === "local");
    if (existing) sessions.setActiveSession(existing.id);
    else sessions.createSession({ connectionId: connection.connectionId, instanceId: machine.instanceId, lane,
      runtimeProviderId: "agentsamd", executionLocation: "local", isolationMode: "none", cwdMode: "machine", runtimeLabel: machine.name });
    useWorkStore.getState().setTerminalOpen(true);
    go("/admin/agentsam");
  },
};

export function ConnectionsSettings({ view, code, onCodeHandled }: { view?: string; code?: string; onCodeHandled: () => void }) {
  const handled = useCallback(() => onCodeHandled(), [onCodeHandled]);
  return <SettingsConnectionsPanel host={host} view={view} initialCode={code} onCodeHandled={handled}
    artworkUrl="/connections/metal-wide.webp" markUrl="/brand/agentsam-mark-on-dark.svg" />;
}
