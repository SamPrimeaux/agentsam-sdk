export type MachineTunnel = { provider: string; publicUrl: string; status: "running" | "stopped"; updatedAt: number };

export type Machine = {
  instanceId: string;
  connectionId: string;
  name: string;
  provider: string;
  substrate: 'host' | 'vm' | 'container' | string;
  providerProduct: string | null;
  executionLane: 'local' | 'remote' | null;
  status: string;
  hostname: string | null;
  platform: string | null;
  arch: string | null;
  capabilities: { tools?: string[]; [key: string]: unknown };
  lastSeenAt: number | null;
  runtimeAdapter: string;
  transport: string;
  endpointUrl: string | null;
  isDefault: boolean;
  isActive: boolean;
  priority: number;
  health: string;
  healthCheckedAt: number | null;
  tunnel: MachineTunnel | null;
  activeCredentials: number;
  credentialLastUsed: number | null;
  runtimeName?: string | null;
  connections?: Array<Omit<Machine, "connections" | "instanceId" | "provider" | "providerProduct" | "status" | "hostname" | "platform" | "arch" | "lastSeenAt">>;
};

export type MachineEnrollment = { instanceId: string; connectionId: string; name: string; code: string; expiresAt: number | null };

type MachinePatch = Partial<{ name: string; priority: number; isActive: boolean; isDefault: boolean; endpointUrl: string | null }>;

async function machineRequest<T>(path: string, method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE" = "GET", body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: { accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string } & Record<string, unknown>;
  if (!response.ok || payload.ok === false) throw new Error(machineErrorMessage(payload.error));
  return payload as T;
}

const MESSAGES: Record<string, string> = {
  unauthorized: "Sign in again to manage machines.",
  machine_not_found: "That machine no longer exists.",
  machine_name_required: "Enter a name.",
  machine_priority_invalid: "Priority must be a whole number from 0 to 1000.",
  machine_endpoint_invalid: "Enter a valid public HTTPS address.",
  machine_endpoint_https_required: "Remote machine addresses must use HTTPS.",
  machine_endpoint_not_public: "Use a publicly reachable host, not a private network address.",
  machine_runtime_not_configured: "Pair the machine before enabling remote execution.",
  machine_tunnel_url_invalid: "A tunnel address must be a publicly reachable HTTPS URL.",
  machine_execution_lane_invalid: "Choose whether this machine is local or remote.",
  machine_substrate_invalid: "Choose a supported machine type.",
};
export function machineErrorMessage(code?: string): string {
  return (code && MESSAGES[code]) || "That didn't work. Try again.";
}

export const listMachines = () => machineRequest<{ machines: Machine[] }>("/api/machines").then(value => value.machines);
export const createMachineEnrollment = (input: { name: string; executionLane: 'local' | 'remote'; substrate: 'host' | 'vm' | 'container' }) => machineRequest<MachineEnrollment>("/api/machines", "POST", input);
export const updateMachine = (id: string, patch: MachinePatch) => machineRequest<unknown>(`/api/machines/${id}`, "PATCH", patch);
export const removeMachine = (id: string) => machineRequest<unknown>(`/api/machines/${id}`, "DELETE");
export const rotateMachineCredential = (id: string) => machineRequest<{ instanceId: string; connectionId: string; code: string; expiresAt: number | null }>(`/api/machines/${id}/rotate`, "POST", {});
export const revokeMachineCredentials = (id: string) => machineRequest<unknown>(`/api/machines/${id}/revoke`, "POST", {});
export const setMachineTunnel = (id: string, tunnel: { provider?: string; publicUrl: string } | null) =>
  tunnel ? machineRequest<unknown>(`/api/machines/${id}/tunnel`, "PUT", tunnel) : machineRequest<unknown>(`/api/machines/${id}/tunnel`, "DELETE");

/** The Worker resolves the selected account-owned connection and its Vault credential.
 * Never send the runtime token or connect directly from the browser. */
export async function verifyMachineRuntime(connectionId: string, lane: string | null) {
  if (!lane || !["local", "remote", "sandbox"].includes(lane)) throw new Error("Choose a registered runtime first.");
  const value = await machineRequest<{ ok: boolean; result?: { connection_id?: string; runtime_adapter?: string; ok?: boolean } }>("/api/work/ide/runtime/operation", "POST", { lane, connection_id: connectionId, operation: "terminal.sessions.list", input: {} });
  if (!value.ok || value.result?.ok === false || value.result?.connection_id !== connectionId) throw new Error("AgentSam could not verify this connection.");
}
