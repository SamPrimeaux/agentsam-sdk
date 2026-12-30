import type { SettingsExecutionEnvironmentsHost } from "@inneranimalmedia/agentsam-settings/contracts";
import { settingsMachineStatus } from "@inneranimalmedia/agentsam-settings/frontend";
import { listMachines, verifyMachineRuntime } from "@/lib/machines/client";
import { listIDERuntimeConnections } from "@/lib/work/remote-ide-workspace";
import { confirmedSessionStop, projectExecutionTargets, projectRecordedSession } from "./execution-environment-projection";

const deadline = <T>(request: Promise<T>, name: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    request,
    new Promise<T>((_, reject) => { timer = setTimeout(() => reject(Error(name + " timed out. Try refreshing.")), 20_000); }),
  ]).finally(() => clearTimeout(timer));
};

const TERMINAL_SESSIONS = "/api/agent/terminal/sessions";
async function sessionRequest(path: string, method: "GET" | "DELETE") {
  const response = await fetch(path, { method, credentials: "same-origin", signal: AbortSignal.timeout(20_000),
    headers: { accept: "application/json" } });
  const payload = await response.json().catch(() => null);
  if (!response.ok || payload?.ok !== true) {
    if (response.status === 401) throw Error("Sign in again to manage recorded sessions.");
    if (response.status === 403) throw Error("Your current access does not allow this terminal operation.");
    throw Error(method === "GET" ? "Could not read terminal session records. Try refreshing."
      : "Termination was not confirmed. The session may still be running; check the owning runtime before retrying.");
  }
  return payload;
}

export const studioExecutionEnvironmentsHost: SettingsExecutionEnvironmentsHost = {
  async listTargets() {
    const [machines, discovery] = await Promise.all([
      deadline(listMachines(), "Machine inventory"),
      deadline(listIDERuntimeConnections(), "Runtime capability discovery").catch(() => null),
    ]);
    return projectExecutionTargets(machines, discovery, settingsMachineStatus);
  },
  async verifyTarget(target) {
    if (!target.canVerify || !target.lane) throw Error("This target does not support an explicit execution probe.");
    const result = await deadline(verifyMachineRuntime(target.id, target.lane), "Runtime verification");
    window.dispatchEvent(new Event("agentsam:runtime-health-changed"));
    return { connectionId: result.connectionId, checkedAt: result.checkedAt };
  },
  async listSessions(connectionId) {
    const path = TERMINAL_SESSIONS + (connectionId ? "?connection_id=" + encodeURIComponent(connectionId) : "");
    const payload = await sessionRequest(path, "GET");
    if (!Array.isArray(payload.sessions)) throw Error("The host did not return a terminal session inventory.");
    const items: Array<ReturnType<typeof projectRecordedSession>> = payload.sessions.map(projectRecordedSession);
    if (items.some(item => item === null)) throw Error("The host returned incomplete terminal session records.");
    return items.filter((item): item is NonNullable<typeof item> => item !== null);
  },
  async stopSession(session) {
    const result = await sessionRequest(TERMINAL_SESSIONS + "/" + encodeURIComponent(session.id), "DELETE");
    if (!confirmedSessionStop(result, session.id)) throw Error("The record is closed or unavailable, but live termination was not confirmed. Check the owning runtime.");
  },
};
