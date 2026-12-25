//! macOS System Settings permissions: the one canonical owner of which
//! panes AgentSam deep-links to and how granted state is probed.
//!
//! Sam's ruling (2026-12-23): trust Apple System Settings over anything
//! we render. So native menus show probed truth and every repair click
//! opens the real Settings pane; we never build a parallel permissions
//! UI that can disagree with the OS.
//!
//! Probe honesty:
//! - Full Disk Access: opening `~/Library/Messages/chat.db` from this
//!   process. TCC attributes the responsible process (the app bundle);
//!   the agentsamd sidecar inherits that attribution when spawned by
//!   the app, but a separately installed daemon binary has its own
//!   identity and needs its own grant. Ad-hoc signing means the grant
//!   is tied to the binary hash and can reset on rebuild/update.
//! - Automation (Messages): cannot be probed without sending an Apple
//!   Event, which would prompt. Reported `unknown`, never guessed. The daemon
//!   sends through osascript, so the app is signed with
//!   `com.apple.security.automation.apple-events` (entitlements.plist) and
//!   carries `NSAppleEventsUsageDescription` (src-tauri/Info.plist); without
//!   them the hardened runtime refuses the event with no prompt at all.
//! - Notifications: authorization lives in the Swift island
//!   (UNUserNotificationCenter); Rust reports `unknown` here and the
//!   island menu shows its own probed state.
//! - Login Items: every background service the app owns, each asked its own
//!   authority (launchd for agentsamd, SMAppService via the RC helper), then
//!   combined by `login_items::aggregate`. See that module for the rules.
//! - Accessibility: not used by the shell today, so no menu item.
//!   Add it here first if a feature starts requiring it.

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Permission {
    FullDiskAccess,
    AutomationMessages,
    Notifications,
    LoginItems,
}

impl Permission {
    pub const ALL: [Permission; 4] = [
        Permission::FullDiskAccess,
        Permission::AutomationMessages,
        Permission::Notifications,
        Permission::LoginItems,
    ];

    /// Stable id shared by app menu, tray, and Swift island host actions
    /// (`permission.<id>`). One vocabulary, three renderers.
    pub fn id(self) -> &'static str {
        match self {
            Permission::FullDiskAccess => "full_disk_access",
            Permission::AutomationMessages => "automation_messages",
            Permission::Notifications => "notifications",
            Permission::LoginItems => "login_items",
        }
    }

    pub fn from_id(id: &str) -> Option<Permission> {
        Permission::ALL.into_iter().find(|p| p.id() == id)
    }

    pub fn title(self) -> &'static str {
        match self {
            Permission::FullDiskAccess => "Full Disk Access (iMessage)",
            Permission::AutomationMessages => "Automation — Messages",
            Permission::Notifications => "Notifications",
            Permission::LoginItems => "Login Items & Background",
        }
    }

    /// Real System Settings pane. These URLs are Apple's; if a future
    /// macOS moves a pane, this is the single place to update.
    pub fn settings_url(self) -> &'static str {
        match self {
            Permission::FullDiskAccess => {
                "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"
            }
            Permission::AutomationMessages => {
                "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation"
            }
            Permission::Notifications => {
                "x-apple.systempreferences:com.apple.Notifications-Settings.extension"
            }
            Permission::LoginItems => {
                "x-apple.systempreferences:com.apple.LoginItems-Settings.extension"
            }
        }
    }

    pub fn menu_id(self) -> String {
        format!("permission.{}", self.id())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GrantState {
    Granted,
    NotGranted,
    /// OS offers no non-prompting probe from this process; say so.
    Unknown,
    Unsupported,
}

impl GrantState {
    pub fn suffix(self) -> &'static str {
        match self {
            GrantState::Granted => " ✓",
            GrantState::NotGranted => " — not granted",
            GrantState::Unknown => " — check in Settings",
            GrantState::Unsupported => " — macOS only",
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct PermissionStatus {
    pub id: &'static str,
    pub title: &'static str,
    pub state: GrantState,
    pub settings_url: &'static str,
}

fn probe_full_disk_access() -> GrantState {
    #[cfg(target_os = "macos")]
    {
        let Some(home) = std::env::var_os("HOME") else {
            return GrantState::Unknown;
        };
        let chat_db = std::path::PathBuf::from(home).join("Library/Messages/chat.db");
        if !chat_db.exists() {
            // No Messages database: nothing to grant against yet.
            return GrantState::Unknown;
        }
        match std::fs::File::open(&chat_db) {
            Ok(_) => GrantState::Granted,
            Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied => {
                GrantState::NotGranted
            }
            Err(_) => GrantState::Unknown,
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        GrantState::Unsupported
    }
}

fn probe_login_items() -> GrantState {
    #[cfg(target_os = "macos")]
    {
        use crate::login_items::{self, Verdict};
        let launchd = crate::commands::agentsamd::agentsamd_service_status();
        let mut truths = vec![login_items::from_launchd(
            launchd.disabled,
            launchd.starts_at_login,
        )];
        // The RC helper is a separate process; use its last reported state
        // (refreshed by `macos_permissions_status` and the rc_helper commands)
        // so building a menu never waits on it.
        if let Some(truth) = login_items::remembered_smappservice() {
            truths.push(truth);
        }
        match login_items::aggregate(&truths) {
            Verdict::Granted => GrantState::Granted,
            Verdict::NotGranted => GrantState::NotGranted,
            Verdict::Unknown => GrantState::Unknown,
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        GrantState::Unsupported
    }
}

pub fn probe(permission: Permission) -> GrantState {
    if !cfg!(target_os = "macos") {
        return GrantState::Unsupported;
    }
    match permission {
        Permission::FullDiskAccess => probe_full_disk_access(),
        // No non-prompting probe from Rust; island owns notifications
        // truth, Automation prompts on first Apple Event by design.
        Permission::AutomationMessages | Permission::Notifications => GrantState::Unknown,
        Permission::LoginItems => probe_login_items(),
    }
}

pub fn statuses() -> Vec<PermissionStatus> {
    Permission::ALL
        .into_iter()
        .map(|permission| PermissionStatus {
            id: permission.id(),
            title: permission.title(),
            state: probe(permission),
            settings_url: permission.settings_url(),
        })
        .collect()
}

/// Menu label with probed truth baked in at menu-build time.
pub fn menu_title(permission: Permission) -> String {
    format!("{}{}…", permission.title(), probe(permission).suffix())
}

/// Repair path: open the real Apple Settings pane. Never a lookalike.
pub fn open_settings_pane(permission: Permission) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(permission.settings_url())
            .spawn()
            .map_err(|e| format!("open_settings_pane_failed: {e}"))?;
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = permission;
        Err("macos_permissions_macos_only".into())
    }
}

/// Handle a `permission.<id>` menu/tray/island action. Returns true when
/// the id was a permission action (handled or failed loudly in logs).
pub fn handle_action(id: &str) -> bool {
    let Some(rest) = id.strip_prefix("permission.") else {
        return false;
    };
    match Permission::from_id(rest) {
        Some(permission) => {
            if let Err(error) = open_settings_pane(permission) {
                eprintln!("Could not open {} Settings pane: {error}", permission.title());
            }
            true
        }
        None => {
            eprintln!("Unknown permission action {id:?}; dropped");
            true
        }
    }
}

/// Probed truth for every permission. Asking the RC helper spawns a process,
/// so this runs off the UI thread and refreshes the helper's remembered state
/// before the Login Items verdict is computed.
#[tauri::command]
pub async fn macos_permissions_status() -> Vec<PermissionStatus> {
    tauri::async_runtime::spawn_blocking(|| {
        crate::commands::rc_helper::refresh_login_item_truth();
        statuses()
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
pub fn macos_permissions_open(id: String) -> Result<(), String> {
    let permission = Permission::from_id(&id).ok_or_else(|| "unknown_permission".to_string())?;
    open_settings_pane(permission)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_permission_links_to_a_real_apple_pane() {
        for permission in Permission::ALL {
            assert!(
                permission
                    .settings_url()
                    .starts_with("x-apple.systempreferences:com.apple."),
                "{} must deep-link Apple Settings",
                permission.id()
            );
        }
        assert!(Permission::FullDiskAccess
            .settings_url()
            .ends_with("Privacy_AllFiles"));
        assert!(Permission::AutomationMessages
            .settings_url()
            .ends_with("Privacy_Automation"));
    }

    #[test]
    fn ids_round_trip_and_unknown_actions_are_dropped() {
        for permission in Permission::ALL {
            assert_eq!(Permission::from_id(permission.id()), Some(permission));
            assert_eq!(permission.menu_id(), format!("permission.{}", permission.id()));
        }
        assert_eq!(Permission::from_id("accessibility"), None);
        assert!(!handle_action("settings.open"));
        assert!(handle_action("permission.bogus"));
    }

    #[test]
    fn unprobeable_permissions_report_unknown_not_granted() {
        // Automation/notifications have no non-prompting Rust probe;
        // claiming granted would be the exact lie this module exists
        // to prevent. (On non-macOS everything is Unsupported.)
        if cfg!(target_os = "macos") {
            assert_eq!(probe(Permission::AutomationMessages), GrantState::Unknown);
            assert_eq!(probe(Permission::Notifications), GrantState::Unknown);
        } else {
            assert_eq!(probe(Permission::FullDiskAccess), GrantState::Unsupported);
        }
    }
}
