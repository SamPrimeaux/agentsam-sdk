import { SettingsMachinesPanel, type SettingsMachineHost } from "@inneranimalmedia/agentsam-settings/frontend";
import { createMachineEnrollment, listMachines, machineEnrollmentCommand, machineReconnectCommand, mergeMachines, removeMachine, revokeMachineCredentials, rotateMachineCredential, setMachineTunnel, updateMachine } from "@/lib/machines/client";
import { verifyMachineRuntime, listMachineProbeHistory, runMachineAction } from "@/lib/machines/client";

const host: SettingsMachineHost = {
  openConnections: () => window.dispatchEvent(new CustomEvent("agentsam:navigate", { detail: { to: "/admin/settings/connections" } })),
  list: listMachines,
  update: updateMachine,
  setTunnel: setMachineTunnel,
  revoke: revokeMachineCredentials,
  remove: removeMachine,
  merge: mergeMachines,
  createEnrollment: name => createMachineEnrollment({ name, executionLane: 'local', substrate: 'host', expiresInSeconds: 900 }),
  rotateEnrollment: connectionId => rotateMachineCredential(connectionId, 900),
  reconnectCommand: (machine, connection) => machine.accountId ? machineReconnectCommand(window.location.origin, { accountId: machine.accountId, instanceId: machine.instanceId, connectionId: connection.connectionId }, connection.runtimeName) : null,
  setupCommand: (instanceId, runtimeName, enrollment) => {
    const origin = window.location.origin;
    const base = "npx --package @inneranimalmedia/agentsam-sdk@latest agentsam remote";
    if (enrollment) {
      if (instanceId !== enrollment.instanceId) throw new Error("Device enrollment target changed. Refresh your devices.");
      return machineEnrollmentCommand(origin, enrollment, runtimeName);
    }
    // Public hosted clients use the package default; self-hosted hosts remain explicit.
    const server = origin === "https://agentsam.inneranimalmedia.com" ? "" : ` --server ${origin}`;
    const instance = instanceId && /^tinst_[a-z0-9_]+$/i.test(instanceId) ? ` --instance-id ${instanceId}` : "";
    const runtime = runtimeName && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(runtimeName) ? ` --runtime-name ${runtimeName}` : "";
    return base + server + instance + runtime;
  },
  listProbeHistory: listMachineProbeHistory,
  runAction: runMachineAction,
  verifyDevice: async (_machine, connection) => verifyMachineRuntime(connection.connectionId, connection.executionLane),
};
export function MachinesPanel() { return <SettingsMachinesPanel host={host} />; }
