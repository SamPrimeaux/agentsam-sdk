// What the "macOS permissions & background services" control shows. Pure
// functions over what the native shell reports, so the wording is tested
// without a Mac. The native shell is the only authority: nothing here guesses.

export type GrantState = "granted" | "not_granted" | "unknown" | "unsupported";

export type MacPermission = {
  id: string;
  title: string;
  state: GrantState;
  settings_url: string;
};

export type RcServiceStatus = "not_registered" | "enabled" | "requires_approval" | "not_found" | "unavailable";

export type RcHelperStatus = {
  available: boolean;
  reason?: string | null;
  signingIdentity?: "developer_id" | "ad_hoc" | "unsigned" | "unknown" | null;
  serviceStatus?: RcServiceStatus | null;
  launchAgentStaged?: boolean | null;
  platformStatus?: Record<string, string> | null;
  keyStorageClass?: "secure_enclave" | "keychain" | "unavailable" | null;
};

export type HelperAction = "register" | "unregister" | "open_login_items";

export type HelperServiceView = {
  summary: string;
  action: HelperAction | null;
  actionLabel: string | null;
  note: string | null;
};

export function permissionStateLabel(state: GrantState): string {
  switch (state) {
    case "granted": return "Allowed";
    case "not_granted": return "Needs your attention";
    case "unsupported": return "macOS only";
    default: return "Check in System Settings";
  }
}

const HELPER_REASONS: Record<string, string> = {
  rc_helper_not_bundled: "This build of AgentSam does not include the remote-control helper.",
  rc_helper_macos_only: "The remote-control helper runs on macOS only.",
  rc_helper_ready_timeout: "The remote-control helper did not answer in time.",
};

function helperReason(reason: string | null | undefined): string {
  if (!reason) return "The remote-control helper is not available.";
  return HELPER_REASONS[reason] ?? `The remote-control helper is not available (${reason.replaceAll("_", " ")}).`;
}

export function helperServiceView(status: RcHelperStatus | null): HelperServiceView {
  if (!status) return { summary: "Checking the remote-control helper…", action: null, actionLabel: null, note: null };
  if (!status.available) return { summary: helperReason(status.reason), action: null, actionLabel: null, note: null };
  const note = status.signingIdentity === "ad_hoc"
    ? "This build is signed ad hoc, so macOS may ask you to approve it again after each rebuild."
    : null;
  switch (status.serviceStatus) {
    case "enabled":
      return { summary: "Allowed in Login Items. Runtime connectivity is checked separately.", action: "unregister", actionLabel: "Turn off", note };
    case "requires_approval":
      return {
        summary: "Set up, waiting for you to switch it on in System Settings > Login Items.",
        action: "open_login_items", actionLabel: "Open Login Items", note,
      };
    case "not_found":
      return {
        summary: status.launchAgentStaged === false
          ? "This app bundle is missing the helper's background-service file, so macOS cannot register it. Rebuild the app."
          : "macOS cannot find the helper's background service. Rebuild the app.",
        action: null, actionLabel: null, note,
      };
    case "not_registered":
      return { summary: "Not set up yet. It lets this Mac be controlled remotely when you ask.", action: "register", actionLabel: "Set up", note };
    default:
      return { summary: "macOS could not report the helper's background-service state.", action: null, actionLabel: null, note };
  }
}

// Diagnostic capabilities are deliberately not actionable permission switches.
const PLATFORM_ROWS = [
  ["localAuthentication", "Biometric authentication"],
  ["secureEnclave", "Secure Enclave hardware"],
  ["screenCapturePreflight", "Screen capture (helper process)"],
  ["accessibilityPreflight", "Accessibility (helper process)"],
  ["coreMLCompute", "Core ML compute devices"],
  ["metal", "Metal graphics device"],
  ["virtualizationHardware", "Virtualization hardware"],
  ["powerAssertions", "Power assertion API"],
  ["widgetExtension", "Widget extension"],
] as const;

export function applePlatformRows(status: RcHelperStatus | null) {
  const report = status?.available ? status.platformStatus : undefined;
  if (!report || report.permissionScope !== "rc_helper_process") return [];
  const labels: Record<string, string> = {
    available: "Available", unavailable: "Unavailable", granted: "Allowed for helper",
    not_granted: "Not allowed for helper", supported: "Supported",
    unknown: "Not verified", not_verified: "Not verified",
  };
  const rows = PLATFORM_ROWS.map(([id, title]) => ({
    id: String(id), title: String(title),
    label: Object.hasOwn(labels, report[id]) ? labels[report[id]] : "Not verified",
  }));
  const custody = status?.keyStorageClass;
  return [
    { id: "keyStorageClass", title: "Enrolled device key (default scope)", label:
      custody === "secure_enclave" ? "Secure Enclave" : custody === "keychain" ? "Keychain" :
      custody === "unavailable" ? "Unavailable" : "Not verified" },
    ...rows,
  ];
}
