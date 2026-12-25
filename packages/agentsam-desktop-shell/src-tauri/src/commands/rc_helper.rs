//! Tauri commands for the AgentSam RC native helper: read its status and
//! drive the Login Items service. Deliberately no key or power commands:
//! the webview must never be able to request a signature, and enrollment
//! owns key creation (see `crate::rc_helper`).

use crate::rc_helper::{self, RcHelperStatus};

/// Helper calls spawn a process and can block up to the bridge timeouts, so
/// they run off the async runtime and always resolve to a status; a task
/// failure is reported in `reason` rather than rejecting.
async fn run(action: Option<&'static str>) -> RcHelperStatus {
    tauri::async_runtime::spawn_blocking(move || rc_helper::probe_bundled(action))
        .await
        .unwrap_or_else(|_| RcHelperStatus {
            reason: Some("rc_helper_task_failed".into()),
            ..RcHelperStatus::default()
        })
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
