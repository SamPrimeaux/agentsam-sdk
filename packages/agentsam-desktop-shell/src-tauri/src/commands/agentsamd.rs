//! Supervise bundled/local agentsamd: probe → spawn → protocol handshake.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;
use tauri::State;

const DEFAULT_LISTEN: &str = "127.0.0.1:18765";
/// Same LaunchAgent the CLI installs (`agentsam runtime install`). One label,
/// one plist, one launchd job — desktop and CLI must never invent parallel
/// services for the same daemon.
pub const LAUNCH_LABEL: &str = "com.inneranimalmedia.agentsamd";
const UI_PROTOCOL: &str = "workspace.v1";
const DAEMON_PROTOCOL: &str = "workspace.v1";

#[derive(Default)]
pub struct AgentsamdState {
  child: Mutex<Option<Child>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DaemonHandshake {
  pub ok: bool,
  pub ui_protocol: String,
  pub daemon_protocol: String,
  pub daemon_version: String,
  pub listen: String,
  pub capabilities: serde_json::Value,
  pub message: String,
}

fn health_url(listen: &str) -> String {
  let host = listen
    .trim()
    .trim_start_matches("http://")
    .trim_start_matches("https://");
  format!("http://{host}/health")
}

fn runtime_url(listen: &str) -> String {
  let host = listen
    .trim()
    .trim_start_matches("http://")
    .trim_start_matches("https://");
  format!("http://{host}/v1/runtime")
}

async fn probe_health(listen: &str) -> Option<serde_json::Value> {
  let client = reqwest::Client::new();
  let res = client
    .get(health_url(listen))
    .timeout(Duration::from_secs(2))
    .send()
    .await
    .ok()?;
  if !res.status().is_success() {
    return None;
  }
  res.json().await.ok()
}

fn bundled_agentsamd_candidates() -> Vec<PathBuf> {
  let mut out = Vec::new();
  let name = if cfg!(windows) { "agentsamd.exe" } else { "agentsamd" };
  if let Ok(current) = std::env::current_exe() {
    if let Some(dir) = current.parent() {
      out.push(dir.join(name));
      if let Some(contents) = dir.parent() {
        out.push(contents.join("Resources").join(name));
      }
    }
  }
  out
}

fn resolve_agentsamd_binary(explicit: Option<String>) -> (PathBuf, &'static str) {
  if let Some(value) = explicit.filter(|s| !s.trim().is_empty()) {
    return (PathBuf::from(value), "explicit");
  }
  for candidate in bundled_agentsamd_candidates() {
    if candidate.is_file() {
      return (candidate, "bundled");
    }
  }
  (PathBuf::from("agentsamd"), "path")
}

/// Probe agentsamd; if down, spawn `binary` (or PATH `agentsamd`) then handshake.
#[tauri::command]
pub async fn ensure_agentsamd(
  state: State<'_, AgentsamdState>,
  binary: Option<String>,
  listen: Option<String>,
) -> Result<DaemonHandshake, String> {
  let listen = listen
    .filter(|s| !s.trim().is_empty())
    .unwrap_or_else(|| DEFAULT_LISTEN.to_string());

  if let Some(body) = probe_health(&listen).await {
    let version = body
      .get("version")
      .and_then(|v| v.as_str())
      .unwrap_or("0.1.0")
      .to_string();
    let runtime = match reqwest::Client::new()
      .get(runtime_url(&listen))
      .timeout(Duration::from_secs(2))
      .send()
      .await
    {
      Ok(r) => r.json::<serde_json::Value>().await.ok(),
      Err(_) => None,
    };
    let capabilities = runtime
      .as_ref()
      .and_then(|r| r.get("capabilities").cloned())
      .unwrap_or(serde_json::json!({}));
    return Ok(DaemonHandshake {
      ok: true,
      ui_protocol: UI_PROTOCOL.into(),
      daemon_protocol: DAEMON_PROTOCOL.into(),
      daemon_version: version,
      listen,
      capabilities,
      message: "agentsamd_already_running".into(),
    });
  }

  // Prefer launchd supervision when the LaunchAgent is installed and the
  // user has not disabled it in macOS Login Items: a desktop-spawned child
  // competes with KeepAlive and dies with the app, which is exactly the
  // "works only while the app is open" friction launchd exists to remove.
  // A disabled override is the user's Settings choice; opening the app may
  // still spawn a session-only daemon, but status reports it truthfully.
  #[cfg(target_os = "macos")]
  {
    let status = launchd_status();
    if status.plist_installed && !status.disabled {
      let _ = launchctl(&["enable", &launch_target()]);
      if !status.loaded {
        if let Some(plist) = launch_plist_path() {
          let _ = launchctl(&["bootstrap", &format!("gui/{}", current_uid()), &plist.to_string_lossy()]);
        }
      }
      let _ = launchctl(&["kickstart", &launch_target()]);
      std::thread::sleep(Duration::from_millis(500));
      if let Some(body) = probe_health(&listen).await {
        let version = body.get("version").and_then(|v| v.as_str()).unwrap_or("0.1.0").to_string();
        return Ok(DaemonHandshake {
          ok: true,
          ui_protocol: UI_PROTOCOL.into(),
          daemon_protocol: DAEMON_PROTOCOL.into(),
          daemon_version: version,
          listen,
          capabilities: serde_json::json!({}),
          message: "agentsamd_started_by_launchd".into(),
        });
      }
    }
  }

  let (bin, bin_source) = resolve_agentsamd_binary(binary);

  {
    let mut guard = state.child.lock().map_err(|e| e.to_string())?;
    let child = Command::new(&bin)
      .arg("--listen")
      .arg(&listen)
      .env("AGENTSAMD_ROLE", "machine")
      .stdin(Stdio::null())
      .stdout(Stdio::null())
      .stderr(Stdio::null())
      .spawn()
      .map_err(|e| format!("agentsamd_spawn_failed: {e}"))?;
    *guard = Some(child);
  }

  // Give the daemon a moment before health probe (no extra tokio dep).
  std::thread::sleep(Duration::from_millis(500));

  if let Some(body) = probe_health(&listen).await {
    let version = body
      .get("version")
      .and_then(|v| v.as_str())
      .unwrap_or("0.1.0")
      .to_string();
    return Ok(DaemonHandshake {
      ok: true,
      ui_protocol: UI_PROTOCOL.into(),
      daemon_protocol: DAEMON_PROTOCOL.into(),
      daemon_version: version,
      listen,
      capabilities: serde_json::json!({}),
      message: format!("agentsamd_spawned_{bin_source}"),
    });
  }

  Ok(DaemonHandshake {
    ok: false,
    ui_protocol: UI_PROTOCOL.into(),
    daemon_protocol: DAEMON_PROTOCOL.into(),
    daemon_version: String::new(),
    listen,
    capabilities: serde_json::json!({}),
    message: "agentsamd_unreachable_after_spawn".into(),
  })
}


fn agentsam_home() -> Option<PathBuf> {
  std::env::var("HOME")
    .ok()
    .filter(|v| !v.trim().is_empty())
    .map(PathBuf::from)
    .or_else(|| {
      std::env::var("USERPROFILE")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .map(PathBuf::from)
    })
    .map(|home| home.join(".agentsam"))
}

#[tauri::command]
pub fn agentsamd_pairing_token() -> Result<String, String> {
  let home = agentsam_home().ok_or_else(|| "agentsamd_home_unavailable".to_string())?;
  let path = home.join("agentsamd.token");
  let token = std::fs::read_to_string(&path)
    .map_err(|e| format!("agentsamd_token_read_failed:{}:{e}", path.display()))?;
  let token = token.trim().to_string();
  let valid = token.len() == 64 && token.chars().all(|c| c.is_ascii_hexdigit());
  if !valid {
    return Err("agentsamd_token_invalid".into());
  }
  Ok(token)
}

#[tauri::command]
pub async fn agentsamd_health(listen: Option<String>) -> Result<DaemonHandshake, String> {
  let listen = listen
    .filter(|s| !s.trim().is_empty())
    .unwrap_or_else(|| DEFAULT_LISTEN.to_string());
  if let Some(body) = probe_health(&listen).await {
    let version = body
      .get("version")
      .and_then(|v| v.as_str())
      .unwrap_or("0.1.0")
      .to_string();
    return Ok(DaemonHandshake {
      ok: true,
      ui_protocol: UI_PROTOCOL.into(),
      daemon_protocol: DAEMON_PROTOCOL.into(),
      daemon_version: version,
      listen,
      capabilities: body,
      message: "ok".into(),
    });
  }
  Ok(DaemonHandshake {
    ok: false,
    ui_protocol: UI_PROTOCOL.into(),
    daemon_protocol: DAEMON_PROTOCOL.into(),
    daemon_version: String::new(),
    listen,
    capabilities: serde_json::json!({}),
    message: "unreachable".into(),
  })
}

/// Read available/missing language server packs from the existing daemon.
#[tauri::command]
pub async fn agentsamd_language_packs() -> Result<serde_json::Value, String> {
  let response = reqwest::Client::new()
    .get("http://127.0.0.1:18765/v1/language/packs")
    .timeout(Duration::from_secs(4))
    .send()
    .await.map_err(|e| format!("agentsamd_language_packs_unavailable:{e}"))?;
  if !response.status().is_success() {
    return Err(format!("agentsamd_language_packs_http_{}", response.status()));
  }
  response.json().await.map_err(|e| format!("agentsamd_language_packs_invalid:{e}"))
}

/// Explicit user-approved install. The daemon checks the pairing token again.
#[tauri::command]
pub async fn agentsamd_install_language_pack(id: String) -> Result<serde_json::Value, String> {
  if !["language.typescript-lsp", "language.rust", "language.go", "language.python"].contains(&id.as_str()) {
    return Err("language_pack_not_approved".into());
  }
  let token = agentsamd_pairing_token()?;
  let response = reqwest::Client::new()
    .post("http://127.0.0.1:18765/v1/language/packs/install")
    .header("X-Agentsamd-Token", token)
    .json(&serde_json::json!({ "id": id }))
    .timeout(Duration::from_secs(180))
    .send().await.map_err(|e| format!("language_pack_install_failed:{e}"))?;
  let status = response.status();
  let payload: serde_json::Value = response.json().await
    .map_err(|e| format!("language_pack_install_invalid_response:{e}"))?;
  if !status.is_success() || payload.get("ok") == Some(&serde_json::Value::Bool(false)) {
    return Err(format!("language_pack_install_denied:{payload}"));
  }
  Ok(payload)
}

// ── macOS launchd service (Login Items) ─────────────────────────────────────
// The LaunchAgent plist in ~/Library/LaunchAgents is what macOS Settings >
// General > Login Items lists as a background item; toggling it there writes
// the launchd disabled override read below. SMAppService registration would
// require a signed app bundle with a helper plist and is deliberately not
// claimed while desktop signing is ad-hoc.

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentsamdServiceStatus {
  pub supported: bool,
  pub label: String,
  pub plist_path: Option<String>,
  pub plist_installed: bool,
  pub run_at_load: bool,
  pub keep_alive: bool,
  pub loaded: bool,
  pub state: Option<String>,
  pub running: bool,
  pub pid: Option<u32>,
  pub disabled: bool,
  pub starts_at_login: bool,
  pub program: Option<String>,
}

#[cfg(target_os = "macos")]
fn current_uid() -> u32 {
  // SAFETY: getuid has no preconditions and cannot fail.
  unsafe { libc_getuid() }
}

#[cfg(target_os = "macos")]
unsafe fn libc_getuid() -> u32 {
  extern "C" { fn getuid() -> u32; }
  getuid()
}

#[cfg(target_os = "macos")]
fn launch_target() -> String {
  format!("gui/{}/{}", current_uid(), LAUNCH_LABEL)
}

#[cfg(target_os = "macos")]
fn launch_plist_path() -> Option<PathBuf> {
  std::env::var("HOME").ok().filter(|v| !v.trim().is_empty()).map(|home| {
    PathBuf::from(home).join("Library").join("LaunchAgents").join(format!("{LAUNCH_LABEL}.plist"))
  })
}

#[cfg(target_os = "macos")]
fn launchctl(args: &[&str]) -> Result<String, String> {
  let output = Command::new("launchctl").args(args).output()
    .map_err(|e| format!("launchctl_failed: {e}"))?;
  if output.status.success() {
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
  } else {
    Err(String::from_utf8_lossy(&output.stderr).trim().to_string())
  }
}

pub fn parse_launchctl_print(text: &str) -> (Option<String>, Option<u32>, Option<String>) {
  let mut state = None;
  let mut pid = None;
  let mut program = None;
  for line in text.lines() {
    let line = line.trim();
    if let Some(v) = line.strip_prefix("state = ") { state = Some(v.trim().to_string()); }
    if let Some(v) = line.strip_prefix("pid = ") { pid = v.trim().parse::<u32>().ok(); }
    if let Some(v) = line.strip_prefix("program = ") { program = Some(v.trim().to_string()); }
  }
  (state, pid, program)
}

pub fn parse_launchctl_disabled(text: &str, label: &str) -> bool {
  text.lines().any(|line| {
    let line = line.trim();
    line.starts_with(&format!("\"{label}\"")) && line.ends_with("=> true")
  })
}

#[cfg(target_os = "macos")]
fn launchd_status() -> AgentsamdServiceStatus {
  let plist = launch_plist_path();
  let plist_text = plist.as_ref().and_then(|p| std::fs::read_to_string(p).ok());
  let plist_installed = plist_text.is_some();
  let run_at_load = plist_text.as_deref().map(|t| t.contains("<key>RunAtLoad</key><true/>")).unwrap_or(false);
  let keep_alive = plist_text.as_deref().map(|t| t.contains("<key>KeepAlive</key><true/>")).unwrap_or(false);
  let (state, pid, program) = launchctl(&["print", &launch_target()])
    .map(|out| parse_launchctl_print(&out))
    .unwrap_or((None, None, None));
  let disabled = launchctl(&["print-disabled", &format!("gui/{}", current_uid())])
    .map(|out| parse_launchctl_disabled(&out, LAUNCH_LABEL))
    .unwrap_or(false);
  AgentsamdServiceStatus {
    supported: true,
    label: LAUNCH_LABEL.into(),
    plist_path: plist.map(|p| p.to_string_lossy().to_string()),
    plist_installed,
    run_at_load,
    keep_alive,
    loaded: state.is_some(),
    running: state.as_deref() == Some("running"),
    state,
    pid,
    disabled,
    starts_at_login: plist_installed && run_at_load && !disabled,
    program,
  }
}

#[tauri::command]
pub fn agentsamd_service_status() -> AgentsamdServiceStatus {
  #[cfg(target_os = "macos")]
  { launchd_status() }
  #[cfg(not(target_os = "macos"))]
  {
    AgentsamdServiceStatus {
      supported: false,
      label: LAUNCH_LABEL.into(),
      plist_path: None,
      plist_installed: false,
      run_at_load: false,
      keep_alive: false,
      loaded: false,
      state: None,
      running: false,
      pid: None,
      disabled: false,
      starts_at_login: false,
      program: None,
    }
  }
}

fn xml_escape(value: &str) -> String {
  value.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

pub fn build_launch_agent_plist(binary: &str, listen: &str, stdout_log: &str, stderr_log: &str) -> String {
  format!(
    "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<plist version=\"1.0\">\n<dict>\n  <key>Label</key><string>{}</string>\n  <key>ProgramArguments</key>\n  <array>\n    <string>{}</string>\n    <string>--listen</string>\n    <string>{}</string>\n  </array>\n  <key>RunAtLoad</key><true/>\n  <key>KeepAlive</key><true/>\n  <key>StandardOutPath</key><string>{}</string>\n  <key>StandardErrorPath</key><string>{}</string>\n  <key>EnvironmentVariables</key>\n  <dict>\n    <key>AGENTSAMD_ROLE</key><string>machine</string>\n  </dict>\n</dict>\n</plist>\n",
    LAUNCH_LABEL,
    xml_escape(binary),
    xml_escape(listen),
    xml_escape(stdout_log),
    xml_escape(stderr_log),
  )
}

/// Explicit user toggle, mirroring macOS Login Items: enable clears the
/// disabled override, installs the plist if missing (pointing at the
/// bundled/installed daemon), bootstraps and kickstarts. Disable writes the
/// override and boots out so it stops now, not only at next login.
#[tauri::command]
pub fn agentsamd_service_set_enabled(enabled: bool) -> Result<AgentsamdServiceStatus, String> {
  #[cfg(not(target_os = "macos"))]
  {
    let _ = enabled;
    Err("launchd_service_macos_only".into())
  }
  #[cfg(target_os = "macos")]
  {
    let target = launch_target();
    if enabled {
      let plist = launch_plist_path().ok_or_else(|| "home_unavailable".to_string())?;
      if !plist.is_file() {
        let (bin, _source) = resolve_agentsamd_binary(None);
        let home = std::env::var("HOME").map_err(|_| "home_unavailable".to_string())?;
        let log_dir = PathBuf::from(&home).join(".agentsam").join("runtime").join("logs");
        std::fs::create_dir_all(&log_dir).map_err(|e| format!("launch_agent_log_dir_failed: {e}"))?;
        if let Some(dir) = plist.parent() {
          std::fs::create_dir_all(dir).map_err(|e| format!("launch_agent_dir_failed: {e}"))?;
        }
        let contents = build_launch_agent_plist(
          &bin.to_string_lossy(),
          DEFAULT_LISTEN,
          &log_dir.join("agentsamd.stdout.log").to_string_lossy(),
          &log_dir.join("agentsamd.stderr.log").to_string_lossy(),
        );
        std::fs::write(&plist, contents).map_err(|e| format!("launch_agent_write_failed: {e}"))?;
      }
      launchctl(&["enable", &target])?;
      let status = launchd_status();
      if !status.loaded {
        launchctl(&["bootstrap", &format!("gui/{}", current_uid()), &plist.to_string_lossy()])?;
      }
      let _ = launchctl(&["kickstart", &target]);
    } else {
      launchctl(&["disable", &target])?;
      let _ = launchctl(&["bootout", &target]);
    }
    Ok(launchd_status())
  }
}

/// Open macOS Settings at Login Items so the user can see/toggle the same
/// background item this status describes.
#[tauri::command]
pub fn agentsamd_open_login_items() -> Result<(), String> {
  #[cfg(target_os = "macos")]
  {
    Command::new("open")
      .arg("x-apple.systempreferences:com.apple.LoginItems-Settings.extension")
      .spawn()
      .map_err(|e| format!("open_login_items_failed: {e}"))?;
    Ok(())
  }
  #[cfg(not(target_os = "macos"))]
  { Err("login_items_macos_only".into()) }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn parses_launchctl_print() {
    let (state, pid, program) = parse_launchctl_print(
      "gui/501/com.inneranimalmedia.agentsamd = {\n\tstate = running\n\tprogram = /home/agentsam/.local/bin/agentsamd\n\tpid = 8481\n}",
    );
    assert_eq!(state.as_deref(), Some("running"));
    assert_eq!(pid, Some(8481));
    assert_eq!(program.as_deref(), Some("/home/agentsam/.local/bin/agentsamd"));
  }

  #[test]
  fn parses_login_items_disabled_override() {
    assert!(parse_launchctl_disabled("\"com.inneranimalmedia.agentsamd\" => true", LAUNCH_LABEL));
    assert!(!parse_launchctl_disabled("\"com.inneranimalmedia.agentsamd\" => false", LAUNCH_LABEL));
    assert!(!parse_launchctl_disabled("", LAUNCH_LABEL));
  }

  #[test]
  fn plist_matches_cli_contract() {
    let plist = build_launch_agent_plist("/home/agentsam/.local/bin/agentsamd", "127.0.0.1:18765", "/tmp/out.log", "/tmp/err.log");
    assert!(plist.contains("<key>Label</key><string>com.inneranimalmedia.agentsamd</string>"));
    assert!(plist.contains("<key>RunAtLoad</key><true/>"));
    assert!(plist.contains("<key>KeepAlive</key><true/>"));
    assert!(plist.contains("127.0.0.1:18765"));
  }
}
