//! Rust-side contract for the AgentSam RC native helper
//! (`swift-rc-helper/`). The helper is the single native owner of the
//! device signing key, SMAppService registration, and power assertions;
//! this module owns the wire vocabulary on the shell side so the two
//! cannot drift. A contract test
//! (`scripts/rc-helper-contract.test.mjs`) asserts the allowlist and
//! status strings match the Swift core exactly.
//!
//! Transport is JSON-lines over the helper's stdin/stdout, versioned
//! `v: 1`, correlated by `id` — same conventions as the Swift island
//! bridge. The helper announces itself with an id-less `ready` line before
//! it reads anything.
//!
//! The shell only reads status and drives the Login Items service
//! (`commands/rc_helper.rs`), one short-lived helper process per
//! operation: nothing here can leave a process behind, hang a caller, or
//! hold a power assertion. Key creation and signing belong to the
//! enrollment path (`src/remote-control/device-enrollment.js`), and the
//! shell exposes neither, so the webview can never ask for a signature.
//! This module is the contract plus a bounded bridge, deliberately not a
//! second implementation of key or service logic.

use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};

pub const HELPER_BRIDGE_VERSION: u32 = 1;
pub const RC_SERVICE_LABEL: &str = "com.inneranimalmedia.agentsam-rc";
pub const RC_SERVICE_PLIST_NAME: &str = "com.inneranimalmedia.agentsam-rc.plist";
pub const RC_HELPER_BINARY: &str = "agentsam-rc-helper";

/// Commands the helper accepts. Anything else is rejected by the helper;
/// the shell must never send outside this list.
pub const ALLOWED_COMMANDS: &[&str] = &[
    "key.ensure",
    "key.sign",
    "key.status",
    "service.register",
    "service.status",
    "service.unregister",
    "power.hold",
    "power.release",
    "platform.status",
];

pub fn is_allowed(command: &str) -> bool {
    ALLOWED_COMMANDS.contains(&command)
}

/// Where the device private key lives, as reported by the helper.
/// `unavailable` fails closed; there is no plaintext-file class on Apple
/// platforms and no silent downgrade from `secure_enclave`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StorageClass {
    SecureEnclave,
    Keychain,
    Unavailable,
}

/// SMAppService registration truth. `requires_approval` is a successful
/// registration awaiting the user's Login Items toggle, not an error and
/// not a running service.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ServiceStatus {
    NotRegistered,
    Enabled,
    RequiresApproval,
    NotFound,
    Unavailable,
}

/// Code-signing identity truth. Ad-hoc signing churns Keychain ACLs, TCC
/// grants, and Login Items approval per rebuild; status surfaces name it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SigningIdentity {
    DeveloperId,
    AdHoc,
    Unsigned,
    Unknown,
}

#[derive(Debug, Clone, Serialize)]
pub struct HelperRequest {
    pub v: u32,
    pub id: String,
    pub command: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub payload: Option<String>,
    #[serde(rename = "keyLabel", skip_serializing_if = "Option::is_none")]
    pub key_label: Option<String>,
    #[serde(rename = "holdId", skip_serializing_if = "Option::is_none")]
    pub hold_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(rename = "ttlSeconds", skip_serializing_if = "Option::is_none")]
    pub ttl_seconds: Option<u32>,
}

impl HelperRequest {
    pub fn new(id: impl Into<String>, command: &str) -> Result<Self, String> {
        if !is_allowed(command) {
            return Err(format!("rc_helper_command_not_allowed:{command}"));
        }
        Ok(Self {
            v: HELPER_BRIDGE_VERSION,
            id: id.into(),
            command: command.to_string(),
            payload: None,
            key_label: None,
            hold_id: None,
            reason: None,
            ttl_seconds: None,
        })
    }

    pub fn line(&self) -> Result<String, String> {
        serde_json::to_string(self).map_err(|e| format!("rc_helper_request_encode:{e}"))
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct HelperResponse {
    pub v: u32,
    pub id: String,
    pub ok: bool,
    pub command: String,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(rename = "storageClass", default)]
    pub storage_class: Option<StorageClass>,
    #[serde(rename = "keyAlg", default)]
    pub key_alg: Option<String>,
    #[serde(default)]
    pub thumbprint: Option<String>,
    #[serde(rename = "publicKeyJWK", default)]
    pub public_key_jwk: Option<String>,
    #[serde(default)]
    pub signature: Option<String>,
    #[serde(rename = "serviceStatus", default)]
    pub service_status: Option<ServiceStatus>,
    #[serde(rename = "signingIdentity", default)]
    pub signing_identity: Option<SigningIdentity>,
    #[serde(rename = "bundleIdentifier", default)]
    pub bundle_identifier: Option<String>,
    #[serde(rename = "platformStatus", default)]
    pub platform_status: Option<std::collections::BTreeMap<String, String>>,
}

/// Parse one helper response line. Rejects newer protocol versions and
/// commands outside the allowlist rather than guessing.
pub fn parse_response(line: &str) -> Result<HelperResponse, String> {
    let response: HelperResponse =
        serde_json::from_str(line).map_err(|e| format!("rc_helper_response_parse:{e}"))?;
    if response.v != HELPER_BRIDGE_VERSION {
        return Err(format!("rc_helper_protocol_version:{}", response.v));
    }
    if !is_allowed(&response.command) {
        return Err(format!(
            "rc_helper_command_not_allowed:{}",
            response.command
        ));
    }
    Ok(response)
}

/// Announcement the helper prints before reading any request. It carries no
/// `id`, so it is not a response; supervisors must read it separately.
#[derive(Debug, Clone, Deserialize)]
struct HelperReady {
    v: u32,
    #[serde(rename = "type")]
    kind: String,
    #[serde(rename = "serviceLabel")]
    service_label: String,
    #[serde(rename = "signingIdentity", default)]
    signing_identity: Option<SigningIdentity>,
    #[serde(rename = "bundleIdentifier", default)]
    bundle_identifier: Option<String>,
}

fn parse_ready(line: &str) -> Result<HelperReady, String> {
    let ready: HelperReady =
        serde_json::from_str(line).map_err(|e| format!("rc_helper_ready_parse:{e}"))?;
    if ready.v != HELPER_BRIDGE_VERSION {
        return Err(format!("rc_helper_protocol_version:{}", ready.v));
    }
    if ready.kind != "ready" || ready.service_label != RC_SERVICE_LABEL {
        return Err("rc_helper_not_ready".to_string());
    }
    Ok(ready)
}

pub const READY_TIMEOUT: Duration = Duration::from_secs(5);
pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);

/// Where the helper ships: next to the shell executable in
/// `AgentSam.app/Contents/MacOS` (Tauri `externalBin` drops the target
/// triple). `None` for dev builds and non-macOS hosts; callers report that
/// truthfully instead of guessing a path.
pub fn helper_path(exe_dir: Option<&Path>) -> Option<PathBuf> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    let candidate = exe_dir?.join(RC_HELPER_BINARY);
    candidate.is_file().then_some(candidate)
}

pub fn bundled_helper_path() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    helper_path(exe.parent())
}

/// A running helper process that is killed and reaped on drop, so no error
/// path can leave a stray helper (or its power assertions) behind.
struct Session {
    child: Child,
    stdin: Option<ChildStdin>,
    lines: Receiver<String>,
    next_id: u32,
    ready: HelperReady,
}

impl Drop for Session {
    fn drop(&mut self) {
        // Closing stdin lets a healthy helper exit and release holds; the
        // kill covers a wedged one.
        self.stdin.take();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Session {
    fn start(helper: &Path) -> Result<Self, String> {
        let mut child = Command::new(helper)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("rc_helper_spawn:{}", e.kind()))?;
        let stdin = child.stdin.take();
        let stdout = child.stdout.take();
        let (sender, lines) = mpsc::channel();
        if let Some(stdout) = stdout {
            std::thread::spawn(move || {
                for line in BufReader::new(stdout).lines() {
                    let Ok(line) = line else { break };
                    if !line.trim().is_empty() && sender.send(line).is_err() {
                        break;
                    }
                }
            });
        }
        // Construct first: from here a failure drops the Session and kills
        // the child. `ready` is replaced once the announcement is read.
        let mut session = Self {
            child,
            stdin,
            lines,
            next_id: 0,
            ready: HelperReady {
                v: HELPER_BRIDGE_VERSION,
                kind: "ready".into(),
                service_label: RC_SERVICE_LABEL.into(),
                signing_identity: None,
                bundle_identifier: None,
            },
        };
        let line = session
            .lines
            .recv_timeout(READY_TIMEOUT)
            .map_err(|e| match e {
                RecvTimeoutError::Timeout => "rc_helper_ready_timeout".to_string(),
                RecvTimeoutError::Disconnected => "rc_helper_exited".to_string(),
            })?;
        session.ready = parse_ready(&line)?;
        Ok(session)
    }

    /// One allowlisted request, one correlated response. Bounded by
    /// `REQUEST_TIMEOUT`; unrelated or late lines are skipped, never trusted.
    fn call(&mut self, command: &str) -> Result<HelperResponse, String> {
        let request = self.next_request(command)?;
        self.send(request, REQUEST_TIMEOUT)
    }

    fn next_request(&mut self, command: &str) -> Result<HelperRequest, String> {
        self.next_id += 1;
        HelperRequest::new(format!("rch-{}", self.next_id), command)
    }

    fn send(&mut self, request: HelperRequest, timeout: Duration) -> Result<HelperResponse, String> {
        let line = request.line()?;
        let stdin = self.stdin.as_mut().ok_or("rc_helper_stdin_closed")?;
        stdin
            .write_all(line.as_bytes())
            .and_then(|_| stdin.write_all(b"\n"))
            .and_then(|_| stdin.flush())
            .map_err(|e| format!("rc_helper_write:{}", e.kind()))?;
        let deadline = Instant::now() + timeout;
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            let line = self.lines.recv_timeout(remaining).map_err(|e| match e {
                RecvTimeoutError::Timeout => "rc_helper_request_timeout".to_string(),
                RecvTimeoutError::Disconnected => "rc_helper_exited".to_string(),
            })?;
            let response = parse_response(&line)?;
            if response.id == request.id {
                return Ok(response);
            }
        }
    }
}

/// What the Settings surface needs to render and act on. Every field is
/// helper-reported truth; none is inferred. `reason` is set whenever the
/// helper could not be reached or a command failed.
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RcHelperStatus {
    pub available: bool,
    pub reason: Option<String>,
    pub signing_identity: Option<SigningIdentity>,
    pub bundle_identifier: Option<String>,
    pub service_status: Option<ServiceStatus>,
    pub key_storage_class: Option<StorageClass>,
    pub key_alg: Option<String>,
    pub key_thumbprint: Option<String>,
    pub key_public_jwk: Option<String>,
    /// Whether the LaunchAgent plist is staged inside the app bundle. Without
    /// it `SMAppService` reports `not_found` however the helper is signed, so
    /// the Settings surface names that cause instead of a bare status.
    pub launch_agent_staged: Option<bool>,
    /// Process-scoped read-only Apple SDK diagnostics; absent for older helpers.
    pub platform_status: Option<std::collections::BTreeMap<String, String>>,
}

/// `<app>/Contents/Library/LaunchAgents/<plist>` for a helper that lives in
/// `<app>/Contents/MacOS`. `None` when the helper is not inside a bundle.
pub fn launch_agent_plist(helper: &Path) -> Option<PathBuf> {
    let contents = helper.parent()?.parent()?;
    Some(
        contents
            .join("Library")
            .join("LaunchAgents")
            .join(RC_SERVICE_PLIST_NAME),
    )
}

impl RcHelperStatus {
    fn unavailable(reason: impl Into<String>) -> Self {
        Self {
            reason: Some(reason.into()),
            ..Self::default()
        }
    }
}

fn read_status(session: &mut Session, action: Option<&str>) -> RcHelperStatus {
    let mut status = RcHelperStatus {
        available: true,
        signing_identity: session.ready.signing_identity,
        bundle_identifier: session.ready.bundle_identifier.clone(),
        ..RcHelperStatus::default()
    };
    if let Some(action) = action {
        match session.call(action) {
            Ok(response) if response.ok => {}
            Ok(response) => {
                status.reason = Some(format!(
                    "{action}:{}",
                    response.error.as_deref().unwrap_or("failed")
                ));
            }
            Err(error) => {
                status.reason = Some(error);
                return status;
            }
        }
    }
    match session.call("service.status") {
        Ok(response) => {
            status.service_status = response.service_status;
            status.signing_identity = response.signing_identity.or(status.signing_identity);
            status.bundle_identifier = response.bundle_identifier.or(status.bundle_identifier);
        }
        Err(error) => {
            status.reason.get_or_insert(error);
        }
    }
    // Read-only: key.status never creates a key (key.ensure is enrollment's).
    match session.call("key.status") {
        Ok(response) => {
            status.key_storage_class = response.storage_class;
            status.key_alg = response.key_alg;
            status.key_thumbprint = response.thumbprint;
            status.key_public_jwk = response.public_key_jwk;
        }
        Err(error) => {
            status.reason.get_or_insert(error);
        }
    }
    // Optional additive command: old installed helpers can reject it.
    if let Ok(response) = session.call("platform.status") {
        if response.ok {
            status.platform_status = response.platform_status;
        }
    }
    status
}

/// Probe the helper at `helper`, optionally running one service action
/// first (`service.register` / `service.unregister`).
pub fn probe(helper: &Path, action: Option<&str>) -> RcHelperStatus {
    if let Some(action) = action {
        if !matches!(action, "service.register" | "service.unregister") {
            return RcHelperStatus::unavailable(format!("rc_helper_command_not_allowed:{action}"));
        }
    }
    let staged = launch_agent_plist(helper).map(|plist| plist.is_file());
    let mut status = match Session::start(helper) {
        Ok(mut session) => read_status(&mut session, action),
        Err(error) => RcHelperStatus::unavailable(error),
    };
    status.launch_agent_staged = staged;
    status
}

/// Probe the helper bundled with this app.
pub fn probe_bundled(action: Option<&str>) -> RcHelperStatus {
    match bundled_helper_path() {
        Some(path) => probe(&path, action),
        None => RcHelperStatus::unavailable(if cfg!(target_os = "macos") {
            "rc_helper_not_bundled"
        } else {
            "rc_helper_macos_only"
        }),
    }
}

/// The only key the app may ask to sign with. The helper creates it in the
/// Secure Enclave with user presence, so each signature needs Touch ID.
pub const APPROVAL_KEY_LABEL: &str = "approval";
/// Long enough for a person to reach the sensor or type a password.
pub const PRESENCE_TIMEOUT: Duration = Duration::from_secs(90);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalKey {
    pub thumbprint: String,
    pub public_key_jwk: String,
    pub signature: Option<String>,
}

fn approval_call(command: &str, challenge: Option<&str>, reason: Option<&str>) -> Result<ApprovalKey, String> {
    let helper = bundled_helper_path().ok_or("rc_helper_not_bundled")?;
    let mut session = Session::start(&helper)?;
    let mut request = session.next_request(command)?;
    request.key_label = Some(APPROVAL_KEY_LABEL.into());
    request.payload = challenge.map(str::to_string);
    request.reason = reason.map(|text| text.chars().take(120).collect());
    let response = session.send(request, PRESENCE_TIMEOUT)?;
    if !response.ok {
        return Err(response.error.unwrap_or_else(|| "rc_helper_failed".into()));
    }
    Ok(ApprovalKey {
        thumbprint: response.thumbprint.ok_or("approval_key_missing")?,
        public_key_jwk: response.public_key_jwk.ok_or("approval_key_missing")?,
        signature: response.signature,
    })
}

/// Create the approval key if this Mac has none, and return its public half.
pub fn ensure_approval_key() -> Result<ApprovalKey, String> {
    approval_call("key.ensure", None, None)
}

/// Sign one server challenge. The Enclave shows Touch ID before it does.
pub fn sign_approval(challenge: &str, reason: &str) -> Result<ApprovalKey, String> {
    let signed = approval_call("key.sign", Some(challenge), Some(reason))?;
    if signed.signature.is_none() {
        return Err("approval_signature_missing".into());
    }
    Ok(signed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allowlist_is_exact() {
        assert_eq!(ALLOWED_COMMANDS.len(), 9);
        assert!(is_allowed("key.sign"));
        assert!(!is_allowed("key.export"));
    }

    #[test]
    fn request_rejects_unknown_command() {
        assert!(HelperRequest::new("r1", "key.export").is_err());
        let line = HelperRequest::new("r1", "key.status")
            .unwrap()
            .line()
            .unwrap();
        assert!(line.contains("\"v\":1"));
        assert!(line.contains("\"command\":\"key.status\""));
    }

    #[test]
    fn response_parses_status_vocabulary() {
        let line = r#"{"v":1,"id":"r1","ok":true,"command":"service.status","serviceStatus":"requires_approval","signingIdentity":"ad_hoc","storageClass":"secure_enclave"}"#;
        let response = parse_response(line).unwrap();
        assert_eq!(
            response.service_status,
            Some(ServiceStatus::RequiresApproval)
        );
        assert_eq!(response.signing_identity, Some(SigningIdentity::AdHoc));
        assert_eq!(response.storage_class, Some(StorageClass::SecureEnclave));
    }

    #[test]
    fn platform_response_keeps_scope_and_unknown_for_old_helpers() {
        let report = parse_response(r#"{"v":1,"id":"r1","ok":true,"command":"platform.status","platformStatus":{"permissionScope":"rc_helper_process","metal":"available"}}"#).unwrap();
        assert_eq!(report.platform_status.unwrap().get("permissionScope").map(String::as_str), Some("rc_helper_process"));
        let old = parse_response(r#"{"v":1,"id":"r1","ok":true,"command":"key.status"}"#).unwrap();
        assert!(old.platform_status.is_none());
    }

    #[test]
    fn response_rejects_newer_version() {
        let line = r#"{"v":2,"id":"r1","ok":true,"command":"key.status"}"#;
        assert!(parse_response(line).is_err());
    }
    #[test]
    fn ready_line_is_validated() {
        let ok = r#"{"v":1,"type":"ready","serviceLabel":"com.inneranimalmedia.agentsam-rc","signingIdentity":"ad_hoc","bundleIdentifier":null}"#;
        let ready = parse_ready(ok).unwrap();
        assert_eq!(ready.signing_identity, Some(SigningIdentity::AdHoc));
        assert_eq!(ready.bundle_identifier, None);
        assert!(parse_ready(&ok.replace("\"v\":1", "\"v\":2")).is_err());
        assert!(parse_ready(&ok.replace("agentsam-rc\"", "other\"")).is_err());
        assert!(parse_ready(&ok.replace("\"ready\"", "\"hello\"")).is_err());
    }

    #[test]
    fn launch_agent_plist_lives_beside_macos_in_the_bundle() {
        assert_eq!(
            launch_agent_plist(Path::new("/A/AgentSam.app/Contents/MacOS/agentsam-rc-helper")),
            Some(PathBuf::from(
                "/A/AgentSam.app/Contents/Library/LaunchAgents/com.inneranimalmedia.agentsam-rc.plist"
            ))
        );
        assert_eq!(launch_agent_plist(Path::new("helper")), None);
    }

    #[test]
    fn helper_path_is_bundle_sibling_only() {
        assert_eq!(helper_path(None), None);
        assert_eq!(helper_path(Some(Path::new("/nonexistent-dir"))), None);
    }

    #[test]
    fn status_serializes_camel_case_without_private_material() {
        let status = RcHelperStatus {
            available: true,
            service_status: Some(ServiceStatus::RequiresApproval),
            key_storage_class: Some(StorageClass::SecureEnclave),
            ..RcHelperStatus::default()
        };
        let json = serde_json::to_string(&status).unwrap();
        assert!(json.contains("\"serviceStatus\":\"requires_approval\""));
        assert!(json.contains("\"keyStorageClass\":\"secure_enclave\""));
        assert!(!json.to_lowercase().contains("private"));
    }

    #[test]
    fn only_service_actions_are_runnable_from_the_shell() {
        for command in ["key.ensure", "key.sign", "power.hold", "service.status"] {
            let status = probe(Path::new("/nonexistent"), Some(command));
            assert_eq!(
                status.reason.as_deref(),
                Some(format!("rc_helper_command_not_allowed:{command}").as_str())
            );
            assert!(!status.available);
        }
        assert!(!probe(Path::new("/nonexistent"), None).available);
    }

    #[cfg(unix)]
    mod fake_helper {
        use super::*;
        use std::os::unix::fs::PermissionsExt;

        const READY: &str = r#"{"v":1,"type":"ready","serviceLabel":"com.inneranimalmedia.agentsam-rc","signingIdentity":"ad_hoc","bundleIdentifier":"com.example.app"}"#;

        fn script(body: &str) -> PathBuf {
            let dir = std::env::temp_dir().join(format!(
                "rc-helper-test-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            std::fs::create_dir_all(&dir).unwrap();
            let path = dir.join("helper.sh");
            std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            path
        }

        // Responds to every request line, echoing its id and command.
        fn responder(extra: &str) -> String {
            format!(
                r#"echo '{READY}'
while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
  cmd=$(printf '%s' "$line" | sed -n 's/.*"command":"\([^"]*\)".*/\1/p')
  case "$cmd" in
    service.status|service.register) echo "{{\"v\":1,\"id\":\"$id\",\"ok\":true,\"command\":\"$cmd\",\"serviceStatus\":\"requires_approval\",\"signingIdentity\":\"ad_hoc\"{extra}}}" ;;
    key.status) echo "{{\"v\":1,\"id\":\"$id\",\"ok\":true,\"command\":\"$cmd\",\"storageClass\":\"keychain\",\"keyAlg\":\"ES256\",\"thumbprint\":\"tp\"}}" ;;
    *) echo "{{\"v\":1,\"id\":\"$id\",\"ok\":false,\"command\":\"$cmd\",\"error\":\"nope\"}}" ;;
  esac
done"#
            )
        }

        #[test]
        fn probe_reads_ready_then_status_and_key_without_creating_one() {
            let status = probe(&script(&responder("")), None);
            assert!(status.available, "{:?}", status.reason);
            assert_eq!(status.reason, None);
            assert_eq!(status.service_status, Some(ServiceStatus::RequiresApproval));
            assert_eq!(status.signing_identity, Some(SigningIdentity::AdHoc));
            assert_eq!(status.bundle_identifier.as_deref(), Some("com.example.app"));
            assert_eq!(status.key_storage_class, Some(StorageClass::Keychain));
            assert_eq!(status.key_thumbprint.as_deref(), Some("tp"));
            // A script outside any bundle has no staged LaunchAgent.
            assert_eq!(status.launch_agent_staged, Some(false));
        }

        #[test]
        fn register_runs_the_action_then_reports_fresh_status() {
            let status = probe(&script(&responder("")), Some("service.register"));
            assert!(status.available);
            assert_eq!(status.reason, None);
            assert_eq!(status.service_status, Some(ServiceStatus::RequiresApproval));
        }

        #[test]
        fn helper_reported_failure_is_surfaced_not_swallowed() {
            let body = responder("").replace(
                "service.status|service.register)",
                "service.status)",
            );
            let status = probe(&script(&body), Some("service.register"));
            assert!(status.available);
            assert_eq!(status.reason.as_deref(), Some("service.register:nope"));
        }

        #[test]
        fn silent_helper_times_out_instead_of_hanging() {
            let started = Instant::now();
            let status = probe(&script("sleep 30"), None);
            assert!(!status.available);
            assert_eq!(status.reason.as_deref(), Some("rc_helper_ready_timeout"));
            assert!(started.elapsed() < READY_TIMEOUT + Duration::from_secs(3));
        }

        #[test]
        fn exiting_helper_and_wrong_ready_are_reported() {
            assert_eq!(
                probe(&script("exit 0"), None).reason.as_deref(),
                Some("rc_helper_exited")
            );
            assert_eq!(
                probe(&script("echo '{\"v\":1,\"type\":\"ready\",\"serviceLabel\":\"x\"}'; sleep 5"), None)
                    .reason
                    .as_deref(),
                Some("rc_helper_not_ready")
            );
        }
    }
}
