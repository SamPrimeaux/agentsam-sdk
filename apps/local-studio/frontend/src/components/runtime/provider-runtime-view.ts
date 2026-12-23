import type {
  RegisteredMachineConnection,
  RuntimeProviderEvidence,
  RuntimeProviderResource,
} from "@/lib/connections/client";
import { sandboxProfileFor, type RuntimeKind, type SandboxProfile } from "./runtime-sessions.ts";
import { isVerifiedMachine } from "./runtime-machine-matching.ts";

/**
 * Provider management view model. Grant, discovery, registration and
 * exec/PTY are separate axes and are never collapsed into one "connected"
 * claim. A discovered Cloudflare application or Google Cloud VM is
 * registered and visible; it becomes attachable only with a verified
 * runtime connection. Actions name their exact prerequisite instead of
 * offering a generic "connect provider" when a grant already exists.
 */

export type ProbeState = {
  state: "idle" | "checking" | "verified" | "failed";
  checkedAt?: number | null;
  error?: string;
};

export type ProviderTable = {
  title: string;
  headers: string[];
  rows: string[][];
  empty: string;
};

export type ProviderAction = {
  id: "health" | "create_sandbox" | "connect_terminal" | "logs" | "stop" | "delete";
  label: string;
  /** True only when the daemon path behind the action can actually run. */
  available: boolean;
  /** Exact prerequisite when unavailable; never a generic "connect". */
  reason?: string;
};

export type ProviderRuntimeView = {
  /** Card actions (Apple container / local sandbox host); empty elsewhere. */
  actions?: ProviderAction[];
  grant: string;
  discovery: string;
  exec: string;
  nextAction: string;
  /** A terminal may be offered only for an attachable runtime. */
  attachable: boolean;
  /** runtime.verify can be run against a registered machine connection. */
  canVerify: boolean;
  /** Auto-probe on load: a machine connection exists but is not verified. */
  shouldAutoProbe: boolean;
  /** Discovery refresh is meaningful only once a grant exists. */
  canRefreshDiscovery: boolean;
  grantPresent: boolean;
  createAction?: {
    label: string;
    prerequisite: string;
    /** True when the create/connect form can actually run. */
    available?: boolean;
    /** Incremental OAuth consent needed before create (Google Cloud). */
    consentScopes?: string[];
    consentAccountIdentifier?: string;
  };
  /** Present when this card hosts the shared sandbox isolation profile. */
  sandboxProfile?: SandboxProfile;
  tables: ProviderTable[];
  projects?: string[];
};

function when(value?: string | null): string {
  return value ? new Date(value).toLocaleString() : "not yet";
}

function execCell(resource: RuntimeProviderResource): string {
  if (resource.attachable && resource.exec_available) return "available";
  return resource.exec_unavailable_reason ? "not available" : "not available";
}

function cfResources(kind: RuntimeKind, evidence: RuntimeProviderEvidence | null): RuntimeProviderResource[] {
  if (!evidence) return [];
  return evidence.providers.cloudflare.resources.filter((row) =>
    kind === "cf-sandbox"
      ? row.provider_product === "cloudflare_sandbox"
      : row.provider_product === "cloudflare_container");
}

function instancesCell(resource: RuntimeProviderResource): string {
  const instances = resource.instances;
  if (!instances) return "—";
  const parts = [`${instances.active} active`, `${instances.assigned} assigned`];
  if (instances.declared != null) parts.push(`${instances.declared} declared`);
  if (instances.reported?.length) parts.push(`${instances.reported.length} reported`);
  if (instances.error) parts.push(`instances: ${instances.error}`);
  return parts.join(" · ");
}

export function providerRuntimeView(input: {
  kind: RuntimeKind;
  evidence: RuntimeProviderEvidence | null;
  machine?: RegisteredMachineConnection;
  hasActiveSession: boolean;
  probe?: ProbeState;
  nativeOnline?: boolean | null;
  /** Paired agentsamd connection on this computer, when one is registered. */
  localConnectionId?: string;
}): ProviderRuntimeView {
  const { kind, evidence, machine, hasActiveSession, probe } = input;
  const verified = isVerifiedMachine(machine) || probe?.state === "verified";
  const canVerify = (kind === "local" || kind === "gcp") && Boolean(machine?.connection_id);
  const shouldAutoProbe = canVerify && !verified && probe?.state !== "checking" && probe?.state !== "failed";

  if (kind === "local") {
    const grant = machine
      ? `Machine registered: ${machine.name}${machine.hostname ? ` (${machine.hostname})` : ""} · ${machine.status?.label || machine.health_status || "status unknown"}`
      : input.nativeOnline
        ? "A machine daemon is running on this computer; no account machine record is selected yet."
        : "No machine registered for this account yet.";
    const discovery = machine
      ? `Last seen ${machine.last_seen_at ? new Date(machine.last_seen_at * 1000).toLocaleString() : "never"} · heartbeat is liveness only, not verification.`
      : "Pair this computer so it registers to your account.";
    const exec = hasActiveSession
      ? "Exec/PTY: attached in this Work view."
      : verified
        ? "Exec/PTY: machine verified by runtime.verify; PTY not attached yet."
        : probe?.state === "failed"
          ? `Exec/PTY: verification failed${probe.error ? ` — ${probe.error}` : ""}.`
          : "Exec/PTY: not verified yet. Verify runs runtime.verify against the machine itself.";
    const nextAction = hasActiveSession
      ? "Open a new terminal, or keep using the attached session."
      : verified
        ? "Connect terminal to attach a PTY on this machine."
        : machine
          ? probe?.state === "checking"
            ? "Verifying this machine (runtime.verify)…"
            : "Verify machine — if it fails, the exact reason is shown here."
          : "Add this computer under Your devices above, then Verify machine.";
    return {
      grant, discovery, exec, nextAction,
      attachable: hasActiveSession || verified,
      canVerify, shouldAutoProbe,
      canRefreshDiscovery: false,
      grantPresent: Boolean(machine),
      tables: [{
        title: "My Computer",
        headers: ["Machine", "Platform", "Status", "Verified", "Exec/PTY"],
        rows: machine ? [[
          machine.name,
          [machine.platform, machine.arch, machine.hostname].filter(Boolean).join(" · ") || "—",
          machine.status?.label || machine.health_status || "unknown",
          verified ? `yes${machine.health_checked_at ? ` · ${new Date(machine.health_checked_at * 1000).toLocaleString()}` : ""}` : "no",
          hasActiveSession ? "attached" : verified ? "attachable" : "not verified",
        ]] : [],
        empty: "No machine record yet. Add this computer under Your devices.",
      }],
    };
  }

  if (kind === "docker") {
    const docker = evidence?.providers.local_containers.docker;
    const apple = evidence?.providers.local_containers.apple_container;
    const dockerVerified = docker?.verified_at || null;
    const appleVerified = apple?.verified_at || null;
    const anyContainers = Boolean(docker?.containers.length || apple?.containers.length);
    const grant = anyContainers || dockerVerified || appleVerified
      ? `Engine evidence reported by your computer's bridge${dockerVerified ? ` · Docker verified ${when(dockerVerified)}` : ""}${appleVerified ? ` · Apple container verified ${when(appleVerified)}` : ""}.`
      : "No Docker or Apple container engine has been verified through your computer yet.";
    const discovery = `Docker: ${docker?.containers.length || 0} container(s) registered · Apple container: ${apple?.containers.length || 0} registered. Registration is evidence, not a terminal.`;
    const exec = hasActiveSession
      ? "Exec/PTY: attached in this Work view."
      : "Exec/PTY: not attached. A verified engine and registered containers do not attach a PTY by themselves.";
    const nextAction = hasActiveSession
      ? "Keep using the attached session."
      : anyContainers
        ? "Open Details to select a container and verify its engine session; no terminal is offered until a container runtime is attachable."
        : "Open Details and Verify engine through the Docker integration on your computer.";
    const containerTable = (title: string, rows: RuntimeProviderResource[] | undefined, verifiedAt?: string | null): ProviderTable => ({
      title,
      headers: ["Container", "Image", "Status", "Engine verified", "Registered", "Exec/PTY"],
      rows: (rows || []).map((row) => [
        row.name, row.image || "—", row.status,
        row.engine_verified || verifiedAt ? when(row.verified_at || verifiedAt) : "no",
        row.registered === false ? "no" : "yes",
        execCell(row),
      ]),
      empty: `No ${title} containers registered yet. Verify the engine in Details.`,
    });
    const paired = Boolean(input.localConnectionId);
    const appleRunning = (apple?.containers || []).some((row) => row.status === "ready" || row.status === "running");
    const noPair = "Pair this computer first (My Computer card) — Apple container actions run through its agentsamd connection.";
    const noApple = "No Apple containers registered yet. Check health, then create a sandbox on Apple container.";
    const actions: ProviderAction[] = [
      { id: "health", label: "Check Apple container health", available: paired, reason: paired ? undefined : noPair },
      { id: "create_sandbox", label: "Create sandbox", available: paired, reason: paired ? undefined : noPair },
      { id: "connect_terminal", label: "Connect terminal", available: paired && appleRunning,
        reason: !paired ? noPair : appleRunning ? undefined : "No running Apple container to attach to. Create or start one first; a registered container is not a terminal." },
      { id: "logs", label: "Logs", available: paired && Boolean(apple?.containers.length), reason: !paired ? noPair : apple?.containers.length ? undefined : noApple },
      { id: "stop", label: "Stop", available: paired && appleRunning, reason: !paired ? noPair : appleRunning ? undefined : "No running Apple container to stop." },
      { id: "delete", label: "Delete", available: paired && Boolean(apple?.containers.length), reason: !paired ? noPair : apple?.containers.length ? undefined : noApple },
    ];
    return {
      grant, discovery, exec, nextAction, actions,
      attachable: hasActiveSession,
      canVerify: false, shouldAutoProbe: false,
      canRefreshDiscovery: false,
      createAction: {
        label: "Create sandbox",
        available: true,
        prerequisite: "Create the sandbox profile on a Docker or Apple container on your computer through its paired machine-daemon connection, or connect a PTY to a running container. Runs on your computer's resources, no cloud per-use charge. Creating and deleting ask for explicit confirmation first.",
      },
      grantPresent: anyContainers || Boolean(dockerVerified || appleVerified),
      sandboxProfile: sandboxProfileFor(kind),
      tables: [
        containerTable("Docker containers", docker?.containers, dockerVerified),
        containerTable("Apple containers", apple?.containers, appleVerified),
      ],
    };
  }

  if (kind === "gcp") {
    const gcp = evidence?.providers.google_cloud;
    const connection = gcp?.grant.connections[0];
    const grantPresent = Boolean(connection);
    const projects = connection?.projects?.map((project) =>
      project.name && project.name !== project.project_id
        ? `${project.name} (${project.project_id})` : project.project_id) || [];
    const grant = !grantPresent
      ? "Google Cloud grant: not connected."
      : `Google Cloud grant recorded for ${connection.account_identifier}${connection.read_scope ? " with read scope" : " without read scope"}${connection.create_scope ? " and create scope" : ""}.`;
    const discovery = !grantPresent
      ? "Discovery has not run: connect Google Cloud first, then Refresh discovery."
      : `Discovery ${gcp?.discovery.state || "not run"} · verified ${when(gcp?.discovery.verified_at)} · ${gcp?.resources.length || 0} VM(s) registered${connection?.project_selection_required ? " · project selection required" : ""}.`;
    const exec = hasActiveSession
      ? "Exec/PTY: attached in this Work view."
      : verified
        ? "Exec/PTY: VM machine verified by runtime.verify; PTY not attached yet."
        : `Exec/PTY: not available — ${gcp?.capabilities.reason || "a discovered VM needs a verified machine-daemon connection before exec or PTY."}`;
    const nextAction = hasActiveSession
      ? "Open a new terminal, or keep using the attached session."
      : verified
        ? "Connect terminal to attach a PTY on the verified VM."
        : !grantPresent
          ? "Connect Google Cloud in provider settings, then Refresh discovery to register projects and VMs."
          : !connection.read_scope
            ? "Reconnect Google Cloud with cloud-platform.read-only (or compute.readonly), then Refresh discovery."
            : connection.project_selection_required
              ? "Refresh discovery, then select the project in provider settings so VMs register under the right project."
              : machine?.connection_id
                ? probe?.state === "checking"
                  ? "Verifying the VM machine (runtime.verify)…"
                  : "Verify machine to prove the daemon on the VM can execute."
                : "Install and pair the machine daemon on the VM (Add device above, run the setup command on the VM), then Verify machine. Discovery alone cannot attach a terminal.";
    const create = gcp?.create;
    return {
      grant, discovery, exec, nextAction,
      attachable: hasActiveSession || verified,
      canVerify, shouldAutoProbe,
      canRefreshDiscovery: grantPresent,
      grantPresent,
      projects,
      createAction: {
        label: "Create VM",
        available: create?.available === true,
        consentScopes: create?.reason === "oauth_scope_upgrade_required" && create?.required_scope
          ? [create.required_scope] : undefined,
        consentAccountIdentifier: connection?.account_identifier,
        prerequisite: create?.remediation
          || (create?.reason === "oauth_scope_upgrade_required"
            ? "Creating VMs needs the full cloud-platform scope; approve it in the Google consent screen when you are ready to provision."
            : "Choose a project, zone, machine type and image from the allowlist and confirm the cost. The VM enrolls its machine daemon from its startup script."),
      },
      tables: [{
        title: "Google Cloud virtual machines",
        headers: ["VM", "Project", "Zone", "Machine type", "Status", "Registered", "Exec/PTY"],
        rows: (gcp?.resources || []).map((row) => [
          row.name,
          row.project_name || row.project_id || "—",
          row.zone || row.provider_location || "—",
          row.machine_type || "—",
          row.provider_state ? `${row.status} (${row.provider_state})` : row.status,
          row.registered === false ? "no" : "yes",
          execCell(row),
        ]),
        empty: grantPresent
          ? "No VMs registered yet. Refresh discovery to list VMs in the granted projects."
          : "No VMs registered. Connect Google Cloud, then Refresh discovery.",
      }],
    };
  }

  // Cloudflare sandbox / container
  const cf = evidence?.providers.cloudflare;
  const account = cf?.grant.accounts[0];
  const grantPresent = Boolean(account);
  const resources = cfResources(kind, evidence);
  const allResources = cf?.resources || [];
  const label = kind === "cf-sandbox" ? "sandbox" : "container";
  const grant = !grantPresent
    ? "Cloudflare grant: not connected."
    : `Cloudflare grant recorded${account.label ? ` for ${account.label}` : ""}${account.containers_scope ? " with containers scope" : " without containers scope"}. Authorizing the plugin already approved its tools; no second approval is needed.`;
  const discovery = !grantPresent
    ? "Discovery has not run: connect Cloudflare first, then Refresh discovery."
    : `Discovery ${cf?.discovery.state || "not run"} · verified ${when(cf?.discovery.verified_at)} · ${allResources.length} application(s) registered in total, ${resources.length} ${label} application(s) on this card.`;
  const sandboxProbe = cf?.sandbox;
  const sandboxHealthy = kind === "cf-sandbox"
    && sandboxProbe?.state === "healthy" && sandboxProbe.exec === true;
  const resourceAttachable = resources.some((row) => row.attachable && row.exec_available)
    || sandboxHealthy;
  const exec = hasActiveSession
    ? "Exec/PTY: attached in this Work view."
    : resourceAttachable
      ? "Exec/PTY: sandbox Worker health probe passed; PTY not attached yet."
      : `Exec/PTY: not available — ${cf?.capabilities.reason || resources[0]?.exec_unavailable_reason || "no AgentSam sandbox/container Worker binding is deployed for these applications yet."}`;
  const nextAction = hasActiveSession
    ? "Open a new terminal, or keep using the attached session."
    : resourceAttachable
      ? "Connect terminal to attach a PTY."
      : !grantPresent
        ? "Use Connect Cloudflare in the Cloudflare panel above, then Refresh discovery to register container applications."
        : !account.containers_scope
          ? "Add the containers scope from the Cloudflare panel above (developer/build permission pack, containers.read), then Refresh discovery."
          : kind === "cf-sandbox"
            ? "No new sandbox Worker: hosted terminals use the existing ExecOS service, local sandboxes use Docker/Apple container, and Refresh discovery registers existing Cloudflare container applications."
            : resources.length
              ? "These applications are registered and visible. Hosted exec/PTY runs through the existing ExecOS service; discovered container applications stay registered-only."
              : "Refresh discovery to register the container applications this grant can see.";
  const create = cf?.create;
  return {
    grant, discovery, exec, nextAction,
    attachable: hasActiveSession || resourceAttachable,
    canVerify: false, shouldAutoProbe: false,
    canRefreshDiscovery: grantPresent,
    grantPresent,
    sandboxProfile: sandboxProfileFor(kind),
    createAction: kind === "cf-sandbox" ? {
      label: "Create sandbox",
      available: create?.available === true,
      prerequisite: create?.remediation
        || "Create registers your per-account sandbox on Cloudflare Containers; it bills per use, sleeps when idle, and the container starts only on first exec or terminal attach.",
    } : {
      label: "Create container",
      available: false,
      prerequisite: "Same Cloudflare container host as the sandbox profile: discovered applications stay registered and visible, and account exec/PTY runs through the sandbox profile (per-use billing, sleeps when idle) on the Sandbox on Cloudflare card.",
    },
    tables: [{
      title: kind === "cf-sandbox" ? "Cloudflare sandbox applications" : "Cloudflare container applications",
      headers: ["Application", "Classification", "Image", "Instances", "Status", "Registered", "Exec/PTY"],
      rows: resources.map((row) => [
        row.name,
        row.classification || "discovered",
        row.image || "—",
        instancesCell(row),
        row.status,
        row.registered === false ? "no" : "yes",
        execCell(row),
      ]),
      empty: grantPresent
        ? `No ${label} applications registered yet. Refresh discovery to list what this grant can see.`
        : `No ${label} applications registered. Connect Cloudflare, then Refresh discovery.`,
    }],
  };
}
