import { useCallback } from "react";
import { SettingsConnectionsPanel, type SettingsConnectionsHost } from "@inneranimalmedia/agentsam-settings/frontend";
import { useTerminalSessionStore } from "@/lib/work/terminal-sessions";
import { useWorkStore } from "@/lib/work/store";
import { studioAccountHost } from "@/lib/account/account-host";
import {
  acceptConnectionInvite, connectionInviteStatus, createConnectionInvite, listMachines, updateMachine, verifyMachineRuntime,
} from "@/lib/machines/client";

const go = (to: string) => window.dispatchEvent(new CustomEvent("agentsam:navigate", { detail: { to } }));

const host: SettingsConnectionsHost = {
  listComputers: listMachines,
  updateComputer: updateMachine,
  checkComputer: (_machine, connection) => verifyMachineRuntime(connection.connectionId, connection.executionLane),
  createInvite: createConnectionInvite,
  inviteStatus: connectionInviteStatus,
  acceptInvite: acceptConnectionInvite,
  listDevices: () => studioAccountHost.listAccountSessions(),
  signOutDevice: (id) => studioAccountHost.revokeAccountSession(id),
  openComputerSetup: () => go("/admin/settings/runtime"),
  openWorkspace: () => go("/admin/agentsam"),
  openTerminal: (link, connection) => {
    // Never fall back to runtime-auto or the local device after a verified invite.
    const lane = connection.executionLane;
    if (connection.connectionId !== link.connectionId || (lane !== 'local' && lane !== 'remote')) return;
    useTerminalSessionStore.getState().createSession({
      connectionId: link.connectionId, instanceId: link.instanceId, lane,
      cwdMode: 'machine', runtimeLabel: link.name, isolationMode: 'none', runtimeTransport: 'hosted',
    });
    useWorkStore.getState().setTerminalOpen(true);
    go("/admin/agentsam");
  },
};

export function ConnectionsSettings({ view, code, onCodeHandled }: { view?: string; code?: string; onCodeHandled: () => void }) {
  const handled = useCallback(() => onCodeHandled(), [onCodeHandled]);
  return <SettingsConnectionsPanel host={host} view={view} initialCode={code} onCodeHandled={handled}
    artworkUrl="/connections/metal-wide.webp" markUrl="/brand/agentsam-mark-on-dark.svg" />;
}
