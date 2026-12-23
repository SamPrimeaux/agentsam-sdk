//! Global hotkey quick capture: CmdOrCtrl+Shift+Space from any app brings
//! Studio forward and starts a fresh chat with the composer focused.
//!
//! One path for every entry point (global hotkey, tray item, File menu item):
//! `trigger` focuses or reopens the window, then emits the versioned
//! `agentsam://native-menu` command `chat.quick_capture` to that window; the
//! frontend registry (`native-commands.ts`) owns what the command does.
//!
//! Registration is deliberately non-fatal and NOT done through the plugin
//! builder's `with_shortcut`, which propagates registration errors out of
//! plugin setup and would fail app startup when another app already owns the
//! chord. A taken shortcut logs truthfully and leaves the tray/menu Quick
//! Capture items working; it never crashes startup and never claims the
//! hotkey is live when it is not.

use tauri::{AppHandle, Wry};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

pub const COMMAND: &str = "chat.quick_capture";
pub const SHORTCUT: &str = "CmdOrCtrl+Shift+Space";

/// Plugin with only the event handler configured. The shortcut itself is
/// registered in `register` (app setup) so failure stays non-fatal.
pub fn plugin() -> tauri::plugin::TauriPlugin<Wry> {
    tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, _shortcut, event| {
            // Press and release both arrive; capturing twice would start two
            // chats, so only the press counts.
            if event.state != ShortcutState::Pressed {
                return;
            }
            // Window focus/open belongs on the main thread regardless of which
            // thread the OS hotkey callback arrives on.
            let handle = app.clone();
            if let Err(error) = app.run_on_main_thread(move || trigger(&handle)) {
                eprintln!("Quick Capture could not reach the main thread: {error}");
            }
        })
        .build()
}

/// Register the global chord. Failure (e.g. another app owns it) is logged,
/// not fatal: the app still starts and tray/menu Quick Capture still work.
pub fn register(app: &AppHandle) {
    match app.global_shortcut().register(SHORTCUT) {
        Ok(()) => eprintln!("Quick Capture global shortcut registered: {SHORTCUT}"),
        Err(error) => eprintln!(
            "Quick Capture global shortcut {SHORTCUT} unavailable ({error}); \
             continuing without it — tray and File menu Quick Capture still work"
        ),
    }
}

/// Bring Studio forward (main, else any studio-N, else reopen) and deliver
/// `chat.quick_capture` to exactly that window.
pub fn trigger(app: &AppHandle) {
    let already_open = crate::menu::target_window(app).is_some();
    let Some(window) = crate::menu::focus_or_open_window(app) else {
        eprintln!("Quick Capture: no Studio window could be opened");
        return;
    };
    let label = window.label().to_owned();
    if already_open {
        crate::menu::emit_command(app, &label, COMMAND);
        return;
    }
    // A reopened window needs time to mount its bridge listener before the
    // command lands (same delay the tray check-update request uses).
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(3000));
        crate::menu::emit_command(&app, &label, COMMAND);
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::str::FromStr;
    use tauri_plugin_global_shortcut::Shortcut;

    #[test]
    fn command_and_shortcut_are_stable() {
        assert_eq!(COMMAND, "chat.quick_capture");
        assert_eq!(SHORTCUT, "CmdOrCtrl+Shift+Space");
    }

    #[test]
    fn shortcut_string_parses_as_a_global_hotkey() {
        // The exact string handed to `register` must parse; a typo here would
        // silently degrade to the logged-unavailable path on every launch.
        assert!(Shortcut::from_str(SHORTCUT).is_ok());
    }
}
