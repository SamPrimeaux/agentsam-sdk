//! Tauri commands for the AgentSam RC native helper: read its status and
//! drive the Login Items service. Deliberately no key or power commands:
//! the webview must never be able to request a signature, and enrollment
//! owns key creation (see `crate::rc_helper`).

use crate::login_items;
use crate::rc_helper::{self, RcHelperStatus};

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
