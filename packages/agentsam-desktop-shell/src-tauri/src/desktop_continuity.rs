//! Native application data authority shared by the five app-owned consumers.
#[cfg(target_os = "macos")]
use crate::desktop_continuity_contract::{select_native_root, CURRENT};
use std::path::PathBuf;
#[cfg(target_os = "macos")]
use std::path::Path;
#[cfg(target_os = "macos")]
use std::sync::OnceLock;
#[cfg(target_os = "macos")]
static NATIVE_ROOT: OnceLock<PathBuf> = OnceLock::new();

/// Before initializing Tauri/WebKit or app-owned helpers, enforce the selected
/// native data authority. Direct Finder/updater relaunch cannot bypass this.
#[cfg(target_os = "macos")]
pub fn initialize(bundle_id: &str) -> Result<(), &'static str> {
    if bundle_id != CURRENT {
        return Ok(());
    }
    let home = std::env::home_dir().ok_or("desktop-continuity-home-unavailable")?;
    let (root, shared) = select_native_root(&home)?;
    if shared {
        let output = std::process::Command::new("/bin/ps")
            .args(["-axo", "pid=,comm="])
            .output()
            .map_err(|_| "desktop-continuity-quiescence-unverified")?;
        if !output.status.success() {
            return Err("desktop-continuity-quiescence-unverified");
        }
        let processes = String::from_utf8(output.stdout)
            .map_err(|_| "desktop-continuity-quiescence-unverified")?;
        for line in processes.lines() {
            let Some((pid, executable)) = line.trim().split_once(char::is_whitespace) else {
                continue;
            };
            if pid.parse::<u32>().ok() == Some(std::process::id()) {
                continue;
            }
            let name = Path::new(executable.trim())
                .file_name()
                .and_then(|name| name.to_str());
            if name == Some("agentsam-desktop-shell") {
                return Err("desktop-continuity-app-running");
            }
        }
    }
    NATIVE_ROOT
        .set(root)
        .map_err(|_| "desktop-continuity-already-initialized")
}
#[cfg(not(target_os = "macos"))]
pub fn initialize(_: &str) -> Result<(), &'static str> {
    Ok(())
}

/// Keep the choice stable throughout the application process. Never re-read
/// a marker mid-session and silently switch the identity database or projects.
pub fn native_data_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    #[cfg(target_os = "macos")]
    if app.config().identifier == CURRENT {
        let root = NATIVE_ROOT
            .get()
            .cloned()
            .ok_or_else(|| "desktop-continuity-uninitialized".to_string())?;
        let parent = app
            .path()
            .home_dir()
            .map_err(|e| e.to_string())?
            .join("Library/Application Support");
        if root.parent() != Some(parent.as_path()) {
            return Err("desktop-continuity-home-mismatch".into());
        }
        return Ok(root);
    }
    app.path().app_data_dir().map_err(|error| error.to_string())
}
