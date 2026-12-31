export type MachineTunnel = { provider: string; publicUrl: string; status: "running" | "stopped"; updatedAt: number };

export type MachineStatus = {
  code: string; label: string; enrollment: string; reachability: string; verification: string;
  heartbeat: { lastSeenAt: number | null; fresh: boolean };
};

export type Machine = {
  instanceId: string;
  /** Derived solely from the authorized GET /api/machines response. */
  accountId?: string;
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
  hwModel?: string | null;
  identityKey?: string | null;
  possibleDuplicateInstanceIds?: string[];
  deviceStatus?: MachineStatus;
  bestConnectionId?: string;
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
  healthError?: string | null;
  tunnel: MachineTunnel | null;
  activeCredentials: number;
  expiredCredentials?: number;
  credentialLastUsed: number | null;
  activeEnrollmentId?: string | null;
  runtimeName?: string | null;
  connections?: Array<Omit<Machine, "connections" | "instanceId" | "provider" | "providerProduct" | "status" | "hostname" | "platform" | "arch" | "lastSeenAt"> & { connectionStatus?: MachineStatus }>;
};

export type MachineEnrollment = { accountId: string; instanceId: string; connectionId: string; enrollmentId: string; name?: string; code: string; expiresAt: number | null };

type MachineCommandTarget = Pick<MachineEnrollment, 'accountId' | 'instanceId' | 'connectionId'>;

/** Existing-runtime start uses the same explicit account/device/connection
 * selectors as enrollment, but no code and no implicit credential rotation. */
export function machineReconnectCommand(origin: string, target: MachineCommandTarget, runtimeName?: string | null): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(target.accountId) ||
      !/^tinst_[a-z0-9_]+$/i.test(target.instanceId) ||
      !/^conn_[a-z0-9_-]+$/i.test(target.connectionId) ||
      !/^https?:\/\/[A-Za-z0-9.:[\]-]+$/.test(origin)) {
    throw new Error("Invalid device target. Refresh your devices.");
  }
  const runtime = runtimeName && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(runtimeName) ? ` --runtime-name ${runtimeName}` : "";
  return `npx --package @inneranimalmedia/agentsam-sdk@latest agentsam remote --server "${origin}" --account ${target.accountId} --instance-id ${target.instanceId} --connection ${target.connectionId}` + runtime;
}
/** An enrollment code is an expiring secret, not a log field or persisted setting.
 * IDs and the code come from the signed-in account's enrollment response. */
export function machineEnrollmentCommand(origin: string, enrollment: MachineEnrollment, runtimeName?: string | null): string {
  if (!/^tenr_[a-z0-9_-]+$/i.test(enrollment.enrollmentId) ||
      !/^agsm-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(enrollment.code)) {
    throw new Error("Invalid device enrollment response. Refresh your devices and generate a new code.");
  }
  const runtime = runtimeName && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(runtimeName) ? ` --runtime-name ${runtimeName}` : "";
  return machineReconnectCommand(origin, enrollment) + ` --pair-code ${enrollment.code}` + runtime;
}

type MachinePatch = Partial<{ name: string; priority: number; isActive: boolean; isDefault: boolean; endpointUrl: string | null }>;

export type MachineProbeErrorFields = {
  code: string;
  reason: string;
  retryable: boolean;
  remediation: string;
  connectionId: string | null;
  checkedAt: number | null;
  upstreamStatus: number | null;
  grpcStatus?: number;
  status: number;
};

/** Typed probe/operation failure: the server classifies, the UI explains. */
export class MachineProbeError extends Error implements MachineProbeErrorFields {
  code: string; reason: string; retryable: boolean; remediation: string;
  connectionId: string | null; checkedAt: number | null; upstreamStatus: number | null; grpcStatus?: number; status: number;
  constructor(fields: MachineProbeErrorFields) {
    super(machineProbeMessage(fields.reason, fields.code));
    this.name = "MachineProbeError";
    this.code = fields.code; this.reason = fields.reason; this.retryable = fields.retryable;
    this.remediation = fields.remediation; this.connectionId = fields.connectionId;
    this.checkedAt = fields.checkedAt; this.upstreamStatus = fields.upstreamStatus; this.grpcStatus = fields.grpcStatus; this.status = fields.status;
  }
}

const PROBE_MESSAGES: Record<string, string> = {
  session_expired: "Your sign-in expired. Sign in again, then check the connection.",
  connection_not_found: "This connection no longer exists on your account. Refresh your devices.",
  connection_disabled: "This connection is disabled. Enable it, then check again.",
  connection_not_selectable: "This connection is not set up for remote checks yet. Finish setup on the device.",
  credential_missing: "AgentSam has no saved credential for this connection. Pair the device again.",
  device_credential_invalid: "The device answered but rejected the credential AgentSam holds, so the copies are out of sync. Pair the device again.",
  endpoint_unreachable: "AgentSam could not reach the device. Make sure it is awake, online, and its tunnel or endpoint is running.",
  daemon_timeout: "The device did not answer in time. It may be asleep or its tunnel may be down.",
  daemon_error: "The device answered but reported an error while checking itself.",
  daemon_not_found: "Something answered at the device address, but it does not look like a current AgentSam runtime. Update or re-pair the device.",
};
export function machineProbeMessage(reason?: string | null, code?: string | null): string {
  if (reason && PROBE_MESSAGES[reason]) return PROBE_MESSAGES[reason];
  return machineErrorMessage(code || undefined);
}

async function machineRequest<T>(path: string, method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE" = "GET", body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: { accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = (await response.json().catch(() => ({}))) as {
    ok?: boolean;
    error?: string | { code?: string; reason?: string; retryable?: boolean; remediation?: string; connection_id?: string | null; checked_at?: number; upstream_status?: number; grpc_status?: number };
  } & Record<string, unknown>;
  if (!response.ok || payload.ok === false) {
    if (payload.error && typeof payload.error === "object") {
      throw new MachineProbeError({
        code: payload.error.code || "runtime_operation_failed",
        reason: payload.error.reason || "unknown",
        retryable: payload.error.retryable === true,
        remediation: payload.error.remediation || "retry",
        connectionId: payload.error.connection_id || null,
        checkedAt: typeof payload.error.checked_at === "number" ? payload.error.checked_at : null,
        upstreamStatus: typeof payload.error.upstream_status === "number" ? payload.error.upstream_status : null,
        grpcStatus: payload.error.grpc_status,
        status: response.status,
      });
    }
    throw new Error(machineErrorMessage(typeof payload.error === "string" ? payload.error : undefined));
  }
  return payload as T;
}

const MESSAGES: Record<string, string> = {
  controller_code_invalid: "Enter the 8-digit code from your computer.",
  controller_code_invalid_or_expired: "That code didn't match or has expired. Check that both devices use the same account, then get a new code.",
  controller_code_unavailable: "Couldn't create a code. Try again.",
  controller_host_unavailable: "That computer isn't available. Make sure it's set up and access is turned on.",
  controller_session_required: "Sign in again to connect a device.",
  unauthorized: "Sign in again to manage machines.",
  controller_code_invalid: "Enter the eight-digit code shown on your computer.",
  controller_code_invalid_or_expired: "This code is invalid, expired, or already used. Create a new code on your computer.",
  controller_host_unavailable: "This computer is no longer available for remote control. Check its connection.",
  controller_session_required: "Sign in to AgentSam to link a computer.",
  controller_code_unavailable: "Could not create a pairing code. Try again.",
  machine_not_found: "That machine no longer exists.",
  machine_name_required: "Enter a name.",
  machine_enrollment_expiry_invalid: "The pairing code expiration is invalid. Refresh and try again.",
  machine_priority_invalid: "Priority must be a whole number from 0 to 1000.",
  machine_endpoint_invalid: "Enter a valid public HTTPS address.",
  machine_endpoint_https_required: "Remote machine addresses must use HTTPS.",
  machine_endpoint_not_public: "Use a publicly reachable host, not a private network address.",
  machine_runtime_not_configured: "Pair the machine before enabling remote execution.",
  machine_tunnel_url_invalid: "A tunnel address must be a publicly reachable HTTPS URL.",
  machine_execution_lane_invalid: "Choose whether this machine is local or remote.",
  machine_substrate_invalid: "Choose a supported machine type.",
  machine_merge_same_instance: "Choose two different device records to merge.",
  machine_merge_substrate_mismatch: "Only records of the same kind of machine can be merged.",
  machine_merge_instance_required: "Choose the duplicate record to merge into this device.",
  container_confirmation_required: "Confirm the container change first, then try again.",
  container_operation_failed: "The container operation did not complete on your machine.",
};
export function machineErrorMessage(code?: string): string {
  return (code && MESSAGES[code]) || "That didn't work. Try again.";
}

export const listMachines = () => machineRequest<{ accountId?: string; machines: Machine[] }>("/api/machines").then(value => value.machines.map(machine => ({ ...machine, accountId: value.accountId })));
export const createMachineEnrollment = (input: { name: string; executionLane: 'local' | 'remote'; substrate: 'host' | 'vm' | 'container'; expiresInSeconds?: number }) => machineRequest<MachineEnrollment>("/api/machines", "POST", input);
export const updateMachine = (id: string, patch: MachinePatch) => machineRequest<unknown>(`/api/machines/${id}`, "PATCH", patch);
export const removeMachine = (id: string) => machineRequest<unknown>(`/api/machines/${id}`, "DELETE");
/** Owner-confirmed same-device merge; never triggered automatically. */
export const mergeMachines = (survivorInstanceId: string, duplicateInstanceId: string) =>
  machineRequest<{ survivorInstanceId: string; mergedInstanceId: string; movedConnectionIds: string[] }>(
    "/api/machines/merge", "POST", { survivorInstanceId, duplicateInstanceId });
export const rotateMachineCredential = (id: string, expiresInSeconds?: number) => machineRequest<MachineEnrollment>(`/api/machines/${id}/rotate`, "POST", expiresInSeconds === undefined ? {} : { expiresInSeconds });
export const revokeMachineCredentials = (id: string) => machineRequest<unknown>(`/api/machines/${id}/revoke`, "POST", {});
export const setMachineTunnel = (id: string, tunnel: { provider?: string; publicUrl: string } | null) =>
  tunnel ? machineRequest<unknown>(`/api/machines/${id}/tunnel`, "PUT", tunnel) : machineRequest<unknown>(`/api/machines/${id}/tunnel`, "DELETE");

/** The Worker resolves the selected account-owned connection and its Vault credential.
 * Never send the runtime token or connect directly from the browser.
 * runtime.verify is the canonical readiness probe: the daemon itself reports
 * liveness, authentication and a real execution probe. A transport success
 * without execution evidence is not a verified connection. */
export async function verifyMachineRuntime(connectionId: string, lane: string | null) {
  if (!lane || !["local", "remote", "sandbox"].includes(lane)) {
    throw new MachineProbeError({
      code: "runtime_execution_lane_invalid", reason: "connection_not_selectable", retryable: false,
      remediation: "setup_device", connectionId, checkedAt: null, upstreamStatus: null, status: 400,
    });
  }
  const value = await machineRequest<{
    ok: boolean;
    result?: {
      connection_id?: string; runtime_adapter?: string; checked_at?: number;
      execution?: { ok?: boolean }; connectivity?: { ok?: boolean; state?: string };
      result?: { result_schema?: string; execution?: { ok?: boolean }; [key: string]: unknown };
      analytics?: { event_id: string | null; basin: { ok: boolean; skipped?: string; error?: string } };
    };
  }>("/api/work/ide/runtime/operation", "POST", { lane, connection_id: connectionId, operation: "runtime.verify", input: {} });
  const report = value.result?.result || value.result;
  if (!value.ok || value.result?.connection_id !== connectionId || report?.execution?.ok !== true) {
    throw new MachineProbeError({
      code: "runtime_verify_execution_failed", reason: "daemon_error", retryable: true,
      remediation: "retry", connectionId, checkedAt: value.result?.checked_at ?? null,
      upstreamStatus: null, status: 502,
    });
  }
  return { connectionId, checkedAt: value.result.checked_at ?? null, report, analytics: value.result.analytics };
}

export type ContainerOperationResult = {
  connection_id?: string;
  checked_at?: number;
  container?: { id: string; provider?: string; image?: string; state?: string; name?: string };
  containers?: Array<{ id: string; provider?: string; image?: string; state?: string; managed?: boolean }>;
  providers?: Array<{ provider: string; ready: boolean; state: string; version?: string; detail?: string; remediation?: string; canPrepare?: boolean }>;
  logs?: string;
  tail?: number;
  truncated?: boolean;
  session?: { id: string };
  attach?: string;
  deleted?: boolean;
};

/**
 * Docker / Apple container operations on the user's own machine, through
 * the account-owned agentsamd connection. Create/delete carry the
 * explicit confirmation the UI collected; the Worker rejects them
 * without it. container.connect returns the daemon PTY session to attach.
 */
export async function invokeContainerOperation(
  connectionId: string,
  operation: "container.list" | "container.inspect" | "container.create" | "container.connect" | "container.start" | "container.stop" | "container.delete" | "container.logs",
  input: Record<string, unknown> = {},
): Promise<ContainerOperationResult> {
  const value = await machineRequest<{ ok: boolean; result?: ContainerOperationResult }>(
    "/api/work/ide/runtime/operation", "POST",
    { lane: "local", connection_id: connectionId, operation, input },
  );
  if (!value.ok || !value.result) throw new Error(machineErrorMessage("container_operation_failed"));
  return value.result;
}

export async function listMachineProbeHistory(connectionId: string) {
  const result = await machineRequest<{ok:boolean;source:string;basin?:{status:"queried"|"unavailable";reason:string|null;action:string|null;eventCount:number|null;eventIds:string[]};events:Array<{id:string;createdAt:number;outcome:string;durationMs:number|null;errorCode:string|null;dimensions?:{unavailable?:Record<string,string>}}>}>("/api/analytics/runtime-probes?connection="+encodeURIComponent(connectionId),"GET");
  return {events:result.events,basin:result.basin};
}

export type ConnectionLink = { accountId: string; instanceId: string; connectionId: string; name: string };
/** A code only picks one of this account's computers, once. It is not a credential. */
export const createConnectionInvite = (connectionId: string) =>
  machineRequest<ConnectionLink & { code: string; expiresAt: number; verificationUrl: string }>("/api/machines/controller/issue", "POST", { connectionId });
export const connectionInviteStatus = (code: string) =>
  machineRequest<{ status: "waiting" | "connected" | "expired"; device: string | null }>("/api/machines/controller/status", "POST", { code });
export const acceptConnectionInvite = (code: string) =>
  machineRequest<ConnectionLink>("/api/machines/controller/redeem", "POST", { code });

export async function runMachineAction(connectionId: string, action: string, approvalId?: string) {
  const response = await fetch("/api/machines/action", {
    method: "POST", credentials: "same-origin",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ connection_id: connectionId, action, ...(approvalId ? { approval_id: approvalId } : {}) }),
  });
  const payload = await response.json().catch(() => ({}));
  if (payload.error === "approval_required" && typeof payload.approval_id === "string") return { status: "approval_required" as const, approvalId: payload.approval_id };
  if (payload.error === "approval_expired" || payload.error === "approval_denied" || payload.error === "approval_cancelled") return { status: "approval_closed" as const, error: payload.error as string };
  if (!response.ok || payload.ok !== true) throw new Error(machineErrorMessage(typeof payload.error === "string" ? payload.error : undefined));
  return { status: "completed" as const };
}
