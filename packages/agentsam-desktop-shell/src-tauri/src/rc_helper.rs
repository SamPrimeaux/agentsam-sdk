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
//! bridge. Process supervision and Tauri command wiring land with the
//! enrollment slice; this module is the contract plus response parsing,
//! deliberately not a second implementation of key or service logic.

use serde::{Deserialize, Serialize};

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
    #[serde(rename = "holdId", skip_serializing_if = "Option::is_none")]
    pub hold_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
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
            hold_id: None,
            reason: None,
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
    #[serde(rename = "activeHolds", default)]
    pub active_holds: Option<u32>,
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allowlist_is_exact() {
        assert_eq!(ALLOWED_COMMANDS.len(), 8);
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
    fn response_rejects_newer_version() {
        let line = r#"{"v":2,"id":"r1","ok":true,"command":"key.status"}"#;
        assert!(parse_response(line).is_err());
    }
}
