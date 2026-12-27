//! Tauri commands for the AgentSam RC native helper: read its status and
//! drive the Login Items service. The device enrollment key and power
//! commands are not exposed. The one key the webview can reach is the
//! approval key, which the Secure Enclave will not use without Touch ID.

use crate::login_items;
use crate::rc_helper::{self, ApprovalKey, RcHelperStatus};

/// Helper calls spawn a process and can block up to the bridge timeouts, so
/// they run off the async runtime and always resolve to a status; a task
/// failure is reported in `reason` rather than rejecting.
async fn run(action: Option<&'static str>) -> RcHelperStatus {
    tauri::async_runtime::spawn_blocking(move || {
        let status = rc_helper::probe_bundled(action);
        remember(&status);
        status
    })
    .await
    .unwrap_or_else(|_| RcHelperStatus {
        reason: Some("rc_helper_task_failed".into()),
        ..RcHelperStatus::default()
    })
}

/// Keep the Login Items verdict in step with what the helper last said. A
/// helper that could not be reached says nothing, so nothing is remembered.
fn remember(status: &RcHelperStatus) {
    if status.available {
        login_items::remember_smappservice(login_items::from_smappservice(status.service_status));
    }
}

/// Blocking: ask the bundled helper for its service state and remember it.
pub fn refresh_login_item_truth() {
    remember(&rc_helper::probe_bundled(None));
}

#[tauri::command]
pub async fn rc_helper_status() -> RcHelperStatus {
    run(None).await
}

#[tauri::command]
pub async fn rc_helper_service_register() -> RcHelperStatus {
    run(Some("service.register")).await
}

#[tauri::command]
pub async fn rc_helper_service_unregister() -> RcHelperStatus {
    run(Some("service.unregister")).await
}

#[tauri::command]
pub async fn approval_key_ensure() -> Result<ApprovalKey, String> {
    tauri::async_runtime::spawn_blocking(rc_helper::ensure_approval_key)
        .await
        .map_err(|_| "rc_helper_task_failed".to_string())?
}

#[tauri::command]
pub async fn approval_key_sign(challenge: String, reason: String) -> Result<ApprovalKey, String> {
    tauri::async_runtime::spawn_blocking(move || rc_helper::sign_approval(&challenge, &reason))
        .await
        .map_err(|_| "rc_helper_task_failed".to_string())?
}
