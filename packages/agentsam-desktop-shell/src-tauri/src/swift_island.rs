//! Swift island host: spawns the bundled Swift helper (menu bar extra +
//! UserNotifications with actions) and speaks the narrow JSON-lines bridge
//! defined in `swift-island/Sources/AgentSamIslandCore/Bridge.swift`.
//!
//! Alliance, not rewrite: this shell stays host (windows, `menu.rs`, tray
//! fallback, daemon sidecar, updater, auth/session). The island renders a
//! state snapshot this host pushes and reports user actions back as command
//! ids owned by the frontend registry (`native-commands.ts`). It holds no
//! account, session, or tool state, and every command it asks for is
//! re-validated against `ALLOWED_COMMANDS` here before dispatch.
//!
//! Fallback is the design, not an error path: ad-hoc signing is the current
//! shipping identity, and the island is only bundled on macOS builds that
//! built it. When the helper is absent, exits, or reports notifications
//! unavailable/denied, the Tauri tray and notification plugin carry the
//! product exactly as before. Nothing here claims the island is live until
//! its `ready` event arrives.

use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc::{sync_channel, SyncSender};
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

const MAX_FRAME_BYTES: usize = 16 * 1024;
const OUTBOUND_QUEUE_LIMIT: usize = 64;

pub const HELPER_NAME: &str = "agentsam-swift-island";
pub const ENV_HELPER_PATH: &str = "AGENTSAM_SWIFT_ISLAND_PATH";
/// Commands the island may ask the host to run. Mirrors
/// `IslandCommand.allowlist` in Swift; a contract test asserts both lists
/// match and that every id exists in the frontend registry.
pub const ALLOWED_COMMANDS: &[&str] = &[
    "chat.quick_capture",
    "chat.new",
    "settings.open",
    "app.check_updates",
    "shell.new_terminal",
    "shell.execution_profiles",
    "folder.open_with",
    "view.open_terminal",
];

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SwiftIslandStatus {
    /// Helper binary found (bundled sibling or explicit env override).
    pub available: bool,
    /// Helper process spawned and its `ready` event received.
    pub running: bool,
    /// `authorized` | `denied` | `notDetermined` | `unavailable` | `unknown`
    pub notifications: String,
    pub reason: Option<String>,
    pub path: Option<String>,
}

impl Default for SwiftIslandStatus {
    fn default() -> Self {
        Self {
            available: false,
            running: false,
            notifications: "unknown".into(),
            reason: Some("not started".into()),
            path: None,
        }
    }
}

#[derive(Default)]
pub struct SwiftIslandState {
    status: Mutex<SwiftIslandStatus>,
    sender: Mutex<Option<SyncSender<String>>>,
    latest_snapshot: Mutex<Option<(i64, bool)>>,
}

impl SwiftIslandState {
    pub fn status(&self) -> SwiftIslandStatus {
        self.status
            .lock()
            .map(|s| s.clone())
            .unwrap_or_default()
    }

    fn set_status(&self, status: SwiftIslandStatus) {
        if let Ok(mut slot) = self.status.lock() {
            *slot = status;
        }
    }

    fn send(&self, line: &str) -> bool {
        if line.len() > MAX_FRAME_BYTES {
            return false;
        }
        let Ok(slot) = self.sender.lock() else {
            return false;
        };
        let Some(sender) = slot.as_ref() else {
            return false;
        };
        // Pipe backpressure must never block native menu/window callbacks.
        // A full or disconnected queue lets notification callers use fallback.
        sender.try_send(line.to_owned()).is_ok()
    }
}

/// Candidate helper locations, in order: explicit env override (dev builds),
/// beside the app binary (Tauri `externalBin` lands in Contents/MacOS), then
/// the bundle Resources dir. Pure so discovery is unit-testable.
pub fn helper_candidates(env_override: Option<&str>, exe_dir: Option<&Path>) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(path) = env_override.filter(|p| !p.trim().is_empty()) {
        candidates.push(PathBuf::from(path));
    }
    if let Some(dir) = exe_dir {
        candidates.push(dir.join(HELPER_NAME));
        if let Some(contents) = dir.parent() {
            candidates.push(contents.join("Resources").join(HELPER_NAME));
        }
    }
    candidates
}

pub fn discover_helper() -> Option<PathBuf> {
    let env_override = std::env::var(ENV_HELPER_PATH).ok();
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf));
    helper_candidates(env_override.as_deref(), exe_dir.as_deref())
        .into_iter()
        .find(|path| path.is_file())
}

#[derive(Debug, Deserialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum IslandEvent {
    Ready {
        notifications: String,
        #[serde(default)]
        reason: Option<String>,
        #[serde(default, rename = "bundleIdentifier")]
        bundle_identifier: Option<String>,
    },
    Status {
        notifications: String,
        #[serde(default)]
        reason: Option<String>,
    },
    Command {
        command: String,
    },
    HostAction {
        action: String,
    },
    NotificationAction {
        #[serde(rename = "notificationId")]
        notification_id: String,
        action: String,
    },
    NotificationResult {
        #[serde(rename = "notificationId")]
        notification_id: String,
        delivered: bool,
        #[serde(default)]
        reason: Option<String>,
    },
    Error {
        message: String,
    },
}

/// Parse one island event line. Wrong protocol version or malformed JSON is
/// dropped, never guessed at. (Two-step parse: serde cannot flatten an
/// internally tagged enum, so check `v` on the raw value first.)
pub fn parse_event(line: &str) -> Option<IslandEvent> {
    if line.len() > MAX_FRAME_BYTES {
        return None;
    }
    let value: serde_json::Value = serde_json::from_str(line).ok()?;
    if value.get("v").and_then(serde_json::Value::as_u64) != Some(1) {
        return None;
    }
    serde_json::from_value(value).ok()
}

pub fn command_allowed(command: &str) -> bool {
    ALLOWED_COMMANDS.contains(&command)
}

fn state_line(unread_count: i64, signed_in: bool) -> String {
    serde_json::json!({
        "v": 1,
        "type": "state",
        "unreadCount": unread_count.clamp(0, 1_000_000),
        "signedIn": signed_in,
    })
    .to_string()
}

fn notify_line(id: &str, title: &str, body: &str) -> String {
    serde_json::json!({
        "v": 1,
        "type": "notify",
        "id": id,
        "title": title,
        "body": body,
    })
    .to_string()
}

/// Push the account-bound snapshot the menu bar renders. No-op when the
/// island is not running; the tray tooltip/badge path is unaffected.
pub fn push_state(app: &AppHandle, unread_count: i64, signed_in: bool) {
    let state = app.state::<SwiftIslandState>();
    if let Ok(mut snapshot) = state.latest_snapshot.lock() {
        let next = (unread_count, signed_in);
        // Retry on a later sync if the queue is full; keep the latest state
        // regardless of whether the helper has completed its ready handshake.
        *snapshot = Some(next);
        if state.status().running {
            state.send(&state_line(unread_count, signed_in));
        }
    };
}

/// Ask the island to present a notification with actions. Returns true only
/// when the island is running AND reported notifications authorized, so the
/// caller falls back to the notification plugin otherwise. Delivery itself
/// is confirmed asynchronously via `notification_result` (logged).
pub fn notify(app: &AppHandle, id: &str, title: &str, body: &str) -> bool {
    let state = app.state::<SwiftIslandState>();
    let status = state.status();
    if !status.running || status.notifications != "authorized" {
        return false;
    }
    state.send(&notify_line(id, title, body))
}

fn dispatch_command(app: &AppHandle, command: &str) {
    if !command_allowed(command) {
        eprintln!("Swift island asked for non-allowlisted command {command:?}; dropped");
        return;
    }
    if command == crate::quick_capture::COMMAND {
        crate::quick_capture::trigger(app);
        return;
    }
    // Same delivery as menu/tray: focus or reopen, then emit the registry
    // command to exactly that window.
    let Some(window) = crate::menu::focus_or_open_window(app) else {
        eprintln!("Swift island command {command}: no Studio window could be opened");
        return;
    };
    crate::menu::emit_command(app, window.label(), command);
}

fn handle_event(app: &AppHandle, event: IslandEvent) {
    let state = app.state::<SwiftIslandState>();
    match event {
        IslandEvent::Ready {
            notifications,
            reason,
            bundle_identifier,
        } => {
            let mut status = state.status();
            status.running = true;
            status.notifications = notifications;
            status.reason = reason;
            state.set_status(status);
            // A notification sync can arrive before the helper's ready event.
            if let Ok(snapshot) = state.latest_snapshot.lock() {
                if let Some((unread, signed_in)) = *snapshot {
                    state.send(&state_line(unread, signed_in));
                }
            }
            eprintln!(
                "Swift island ready (bundle: {})",
                bundle_identifier.as_deref().unwrap_or("none")
            );
            // One menu bar presence: the island extra replaces the Tauri
            // tray while it is alive. If it exits, the reader thread
            // restores the tray.
            let _ = app.remove_tray_by_id("agentsam-notification-tray");
        }
        IslandEvent::Status {
            notifications,
            reason,
        } => {
            let mut status = state.status();
            status.notifications = notifications;
            status.reason = reason;
            state.set_status(status);
        }
        IslandEvent::Command { command } => dispatch_command(app, &command),
        IslandEvent::HostAction { action } => match action.as_str() {
            "open" => {
                crate::menu::focus_or_open_window(app);
            }
            "quit" => app.exit(0),
            id if crate::macos_permissions::handle_action(id) => {}
            other => eprintln!("Swift island asked for unknown host action {other:?}; dropped"),
        },
        IslandEvent::NotificationAction {
            notification_id,
            action,
        } => match action.as_str() {
            "open" => {
                crate::menu::focus_or_open_window(app);
            }
            "dismiss" => {}
            command => {
                eprintln!("Swift island notification {notification_id} action {command}");
                dispatch_command(app, command);
            }
        },
        IslandEvent::NotificationResult {
            notification_id,
            delivered,
            reason,
        } => {
            if !delivered {
                eprintln!(
                    "Swift island notification {notification_id} not delivered: {}",
                    reason.as_deref().unwrap_or("no reason given")
                );
            }
        }
        IslandEvent::Error { message } => {
            eprintln!("Swift island error: {message}");
        }
    }
}

/// Read one bounded, newline-terminated frame. A broken/oversized frame
/// closes this helper transport; never grow memory without a protocol bound.
fn read_frame(reader: &mut impl BufRead, frame: &mut Vec<u8>) -> std::io::Result<bool> {
    frame.clear();
    loop {
        let chunk = reader.fill_buf()?;
        if chunk.is_empty() {
            return if frame.is_empty() {
                Ok(false)
            } else {
                Err(std::io::Error::new(std::io::ErrorKind::UnexpectedEof, "partial frame"))
            };
        }
        let newline = chunk.iter().position(|byte| *byte == b'\n');
        let length = newline.unwrap_or(chunk.len());
        if frame.len() + length > MAX_FRAME_BYTES {
            return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "frame too large"));
        }
        frame.extend_from_slice(&chunk[..length]);
        reader.consume(length + usize::from(newline.is_some()));
        if newline.is_some() {
            return Ok(true);
        }
    }
}

/// Spawn the island when a helper is present (macOS). Every failure leaves
/// status truthful and the tray/plugin fallback untouched; startup never
/// depends on the island.
pub fn start(app: &AppHandle) {
    let state = app.state::<SwiftIslandState>();
    if !cfg!(target_os = "macos") {
        state.set_status(SwiftIslandStatus {
            reason: Some("Swift island is macOS-only; tray fallback active".into()),
            ..SwiftIslandStatus::default()
        });
        return;
    }
    let Some(path) = discover_helper() else {
        state.set_status(SwiftIslandStatus {
            reason: Some(
                "helper not bundled in this build; tray fallback active".into(),
            ),
            ..SwiftIslandStatus::default()
        });
        eprintln!("Swift island helper not found; continuing with Tauri tray");
        return;
    };

    let spawned = Command::new(&path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn();
    let mut child = match spawned {
        Ok(child) => child,
        Err(error) => {
            state.set_status(SwiftIslandStatus {
                available: true,
                reason: Some(format!("helper failed to start: {error}")),
                path: Some(path.to_string_lossy().into_owned()),
                ..SwiftIslandStatus::default()
            });
            eprintln!("Swift island helper failed to start ({error}); continuing with Tauri tray");
            return;
        }
    };

    let (Some(mut stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
        let _ = child.kill();
        // Reaping is never a responsibility of the UI thread.
        std::thread::spawn(move || { let _ = child.wait(); });
        state.set_status(SwiftIslandStatus {
            available: true,
            reason: Some("helper pipes unavailable; tray fallback active".into()),
            path: Some(path.to_string_lossy().into_owned()),
            ..SwiftIslandStatus::default()
        });
        return;
    };
    let (sender, receiver) = sync_channel::<String>(OUTBOUND_QUEUE_LIMIT);
    if let Ok(mut slot) = state.sender.lock() {
        *slot = Some(sender);
    }
    std::thread::spawn(move || {
        for line in receiver {
            if writeln!(stdin, "{line}").and_then(|_| stdin.flush()).is_err() {
                break;
            }
        }
    });
    state.set_status(SwiftIslandStatus {
        available: true,
        running: false,
        notifications: "unknown".into(),
        reason: Some("helper started; awaiting ready".into()),
        path: Some(path.to_string_lossy().into_owned()),
    });

    let app = app.clone();
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        let mut frame = Vec::new();
        loop {
            match read_frame(&mut reader, &mut frame) {
                Ok(true) => {}
                Ok(false) => break,
                Err(error) => {
                    eprintln!("Swift island transport closed: {error}");
                    break;
                }
            }
            let Ok(line) = std::str::from_utf8(&frame) else { continue };
            let line = line.trim();
            if line.is_empty() {
                continue;
            }
            match parse_event(line) {
                Some(event) => {
                    let app_for_event = app.clone();
                    // Window/menu work belongs on the main thread.
                    let _ = app.run_on_main_thread(move || handle_event(&app_for_event, event));
                }
                None => eprintln!("Swift island sent unparseable event; dropped"),
            }
        }
        // EOF can happen before the child actually exits (e.g. a broken pipe).
        // Terminate/reap off the main thread, never wait in a UI callback.
        let state = app.state::<SwiftIslandState>();
        if let Ok(mut slot) = state.sender.lock() {
            *slot = None;
        }
        let _ = child.kill();
        let _ = child.wait();
        // Helper exited: truthful status + tray restored.
        let app_for_status = app.clone();
        let _ = app.run_on_main_thread(move || {
            let state = app_for_status.state::<SwiftIslandState>();
            let mut status = state.status();
            let was_running = status.running;
            status.running = false;
            status.notifications = "unknown".into();
            status.reason = Some("helper exited; tray fallback restored".into());
            state.set_status(status);
            if was_running {
                if let Err(error) = crate::tray::setup_tray(&app_for_status) {
                    eprintln!("Could not restore Tauri tray after Swift island exit: {error}");
                }
            }
        });
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allowlist_is_registry_shaped_and_closed() {
        assert!(command_allowed("chat.quick_capture"));
        assert!(command_allowed("app.check_updates"));
        assert!(!command_allowed("shell.rm_rf"));
        assert!(!command_allowed(""));
        assert!(!command_allowed("open"));
    }

    #[test]
    fn parses_ready_and_command_events() {
        assert_eq!(
            parse_event(
                r#"{"v":1,"type":"ready","notifications":"unavailable","reason":"no bundle","bundleIdentifier":null}"#
            ),
            Some(IslandEvent::Ready {
                notifications: "unavailable".into(),
                reason: Some("no bundle".into()),
                bundle_identifier: None,
            })
        );
        assert_eq!(
            parse_event(r#"{"v":1,"type":"command","command":"chat.new"}"#),
            Some(IslandEvent::Command {
                command: "chat.new".into()
            })
        );
        assert_eq!(
            parse_event(
                r#"{"v":1,"type":"notification_action","notificationId":"n1","action":"chat.quick_capture"}"#
            ),
            Some(IslandEvent::NotificationAction {
                notification_id: "n1".into(),
                action: "chat.quick_capture".into(),
            })
        );
    }

    #[test]
    fn rejects_wrong_version_and_garbage() {
        assert_eq!(parse_event(r#"{"v":2,"type":"command","command":"chat.new"}"#), None);
        assert_eq!(parse_event("not json"), None);
        assert_eq!(parse_event(r#"{"v":1,"type":"teleport"}"#), None);
    }

    #[test]
    fn bounded_frame_reader_preserves_lines_and_rejects_unterminated_input() {
        let mut reader = std::io::Cursor::new(b"one\ntwo\n");
        let mut frame = Vec::new();
        assert!(read_frame(&mut reader, &mut frame).unwrap());
        assert_eq!(frame, b"one");
        assert!(read_frame(&mut reader, &mut frame).unwrap());
        assert_eq!(frame, b"two");
        assert!(!read_frame(&mut reader, &mut frame).unwrap());

        let too_large = vec![b'x'; MAX_FRAME_BYTES + 1];
        assert!(read_frame(&mut std::io::Cursor::new(too_large), &mut frame).is_err());
        assert!(read_frame(&mut std::io::Cursor::new(b"partial"), &mut frame).is_err());
        assert!(parse_event(&" ".repeat(MAX_FRAME_BYTES + 1)).is_none());
    }

    #[test]
    fn host_lines_match_swift_protocol() {
        assert_eq!(
            state_line(3, true),
            r#"{"signedIn":true,"type":"state","unreadCount":3,"v":1}"#
        );
        assert_eq!(
            notify_line("n1", "Hi", "There"),
            r#"{"body":"There","id":"n1","title":"Hi","type":"notify","v":1}"#
        );
        // Negative counts from a buggy caller clamp instead of reaching Swift.
        assert!(state_line(-5, false).contains(r#""unreadCount":0"#));
    }

    #[test]
    fn discovery_prefers_env_then_bundled_sibling_then_resources() {
        let exe_dir = Path::new("/Applications/AgentSam.app/Contents/MacOS");
        assert_eq!(
            helper_candidates(Some("/tmp/island"), Some(exe_dir)),
            vec![
                PathBuf::from("/tmp/island"),
                PathBuf::from("/Applications/AgentSam.app/Contents/MacOS/agentsam-swift-island"),
                PathBuf::from("/Applications/AgentSam.app/Contents/Resources/agentsam-swift-island"),
            ]
        );
        assert!(helper_candidates(None, None).is_empty());
        assert!(helper_candidates(Some("  "), None).is_empty());
    }
}
