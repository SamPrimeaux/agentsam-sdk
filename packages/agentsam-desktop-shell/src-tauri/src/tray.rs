// Tray icon + menu: Open, Check for Updates, Quit. "Check for Updates"
// emits an event rather than calling check_for_update() directly, since
// menu click handlers aren't async -- the frontend listens for the event
// and runs the same `app.check_updates` command as the application menu, so
// the update-check logic lives in one place (commands::updater), not
// duplicated here. The event goes to exactly one window: with several Studio
// windows a broadcast would run (and toast) the check once per window.

use crate::menu::{focus_or_open_window, target_window};
use tauri::{
    menu::{Menu, MenuItem, SubmenuBuilder},
    tray::TrayIconBuilder,
    AppHandle, State,
};

// The fallback tray uses the same ready-aware command delivery as Swift
// and the application menu. No separate timer or frontend command path.
fn request_update_check(app: &AppHandle) {
    let Some(window) = focus_or_open_window(app) else {
        return;
    };
    crate::menu::emit_command(app, window.label(), "app.check_updates");
}

pub fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let open_item = MenuItem::with_id(app, "open", "Open Dashboard", true, None::<&str>)?;
    let quick_capture_item =
        MenuItem::with_id(app, "quick_capture", "Quick Capture", true, None::<&str>)?;
    let update_item =
        MenuItem::with_id(app, "check_update", "Check for Updates", true, None::<&str>)?;
    let new_terminal = MenuItem::with_id(
        app,
        "shell.new_terminal",
        "New Terminal",
        true,
        None::<&str>,
    )?;
    let profiles = MenuItem::with_id(
        app,
        "shell.execution_profiles",
        "Terminal Profiles…",
        true,
        None::<&str>,
    )?;
    let launcher = MenuItem::with_id(
        app,
        "folder.open_with",
        "Open Workspace In…",
        true,
        None::<&str>,
    )?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    // Same canonical permissions owner as the app menu: probed labels,
    // click opens the real Apple Settings pane.
    let mut permissions = SubmenuBuilder::new(app, "macOS Permissions");
    for permission in crate::macos_permissions::Permission::ALL {
        permissions = permissions.item(&MenuItem::with_id(
            app,
            permission.menu_id(),
            crate::macos_permissions::menu_title(permission),
            true,
            None::<&str>,
        )?);
    }
    let permissions = permissions.build()?;
    let menu = Menu::with_items(
        app,
        &[
            &open_item,
            &quick_capture_item,
            &new_terminal,
            &profiles,
            &launcher,
            &update_item,
            &permissions,
            &quit_item,
        ],
    )?;

    TrayIconBuilder::with_id("agentsam-notification-tray")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => {
                focus_or_open_window(app);
            }
            "quick_capture" => crate::quick_capture::trigger(app),
            "check_update" => request_update_check(app),
            id @ ("shell.new_terminal" | "shell.execution_profiles" | "folder.open_with") => {
                if let Some(window) = focus_or_open_window(app) {
                    crate::menu::emit_command(app, window.label(), id);
                }
            }
            id if crate::macos_permissions::handle_action(id) => {}
            "quit" => {
                app.exit(0);
            }
            _ => {}
        })
        .build(app)?;

    Ok(())
}

// In-memory notification state is account-bound: never carry a badge or an alert
// watermark across sign-outs. Historical notices must not banner on startup.
use serde::Deserialize;
use std::collections::HashSet;
use std::sync::Mutex;
use tauri_plugin_notification::NotificationExt;

#[derive(Default)]
pub struct NotificationState(Mutex<NotificationSession>);

#[derive(Default)]
struct NotificationSession {
    account_id: String,
    initialized: bool,
    known_ids: HashSet<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeAlert {
    id: String,
    title: String,
    message: String,
    created_at: i64,
}

#[tauri::command]
pub fn sync_native_notifications(
    app: AppHandle,
    state: State<'_, NotificationState>,
    account_id: String,
    unread_count: i64,
    alerts: Vec<NativeAlert>,
) -> Result<(), String> {
    if account_id.len() > 128 || unread_count < 0 || unread_count > 1_000_000 || alerts.len() > 50 {
        return Err("notification_state_invalid".into());
    }
    let mut session = state.0.lock().map_err(|_| "notification_state_locked")?;
    if session.account_id != account_id {
        session.account_id = account_id.clone();
        session.known_ids.clear();
        session.initialized = false;
    }
    let initial = !session.initialized;
    session.initialized = true;
    let mut new_alerts = Vec::new();
    for alert in alerts {
        if alert.id.is_empty()
            || alert.id.len() > 128
            || alert.title.len() > 200
            || alert.message.len() > 600
        {
            continue;
        }
        if session.known_ids.insert(alert.id.clone()) && !initial && alert.created_at > 0 {
            new_alerts.push(alert);
        }
    }
    // Read and delivered notifications are absent from the next snapshot;
    // limit retained IDs to avoid an unbounded long-running tray process.
    if session.known_ids.len() > 2000 {
        session.known_ids.clear();
    }
    drop(session);

    let count = if account_id.is_empty() {
        0
    } else {
        unread_count
    };
    if let Some(tray) = app.tray_by_id("agentsam-notification-tray") {
        let _ = tray.set_tooltip(Some(if count > 0 {
            format!("AgentSam — {count} unread")
        } else {
            "AgentSam — no unread notifications".into()
        }));
        #[cfg(target_os = "macos")]
        let _ = tray.set_title(if count > 0 { Some("🔴") } else { None });
    }
    if let Some(window) = target_window(&app) {
        let _ = window.set_badge_count(if count > 0 { Some(count) } else { None });
    }
    // Same account-bound snapshot feeds the Swift island menu bar extra
    // when it is alive; the tray tooltip/badge above stay correct either way.
    crate::swift_island::push_state(&app, count, !account_id.is_empty());
    if !account_id.is_empty() {
        // Native OS notifications are reserved for newly observed high-priority items.
        // The frontend filters by the server's high/urgent priority field.
        // The Swift island presents them with actions when it reported
        // notifications authorized; otherwise the plugin path below is the
        // presentation, exactly as before the island existed.
        for alert in new_alerts.into_iter().take(3) {
            if crate::swift_island::notify(&app, &alert.id, &alert.title, &alert.message) {
                continue;
            }
            let _ = app
                .notification()
                .builder()
                .title(&alert.title)
                .body(&alert.message)
                .show();
        }
    }
    Ok(())
}
