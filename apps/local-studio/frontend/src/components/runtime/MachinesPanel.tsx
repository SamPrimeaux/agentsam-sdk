import { SettingsMachinesPanel, type SettingsMachineHost } from "@inneranimalmedia/agentsam-settings/frontend";
import { listMachines, mergeMachines, removeMachine, revokeMachineCredentials, setMachineTunnel, updateMachine } from "@/lib/machines/client";
import { verifyMachineRuntime } from "@/lib/machines/client";

const host: SettingsMachineHost = {
  list: listMachines,
  update: updateMachine,
  setTunnel: setMachineTunnel,
  revoke: revokeMachineCredentials,
  remove: removeMachine,
  merge: mergeMachines,
  setupCommand: (instanceId, runtimeName) => {
    const origin = window.location.origin;
    const base = "npx @inneranimalmedia/agentsam-rc@latest remote";
    // Public hosted clients use the package default; self-hosted hosts remain explicit.
    const server = origin === "https://agentsam.inneranimalmedia.com" ? "" : ` --server ${origin}`;
    const instance = instanceId && /^tinst_[a-z0-9_]+$/i.test(instanceId) ? ` --instance-id ${instanceId}` : "";
    const runtime = runtimeName && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(runtimeName) ? ` --runtime-name ${runtimeName}` : "";
    return base + server + instance + runtime;
  },
  verifyDevice: async (_machine, connection) => verifyMachineRuntime(connection.connectionId, connection.executionLane),
};
export function MachinesPanel() { return <SettingsMachinesPanel host={host} />; }
