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
const DAEMON_PROTOCOL: &str = "agentsam.runtime.v1";
const HEALTH_RESULT_SCHEMA: &str = "agentsam.runtime.health.v1";

#[derive(Default)]
pub struct AgentsamdState {
  /// Child this app spawned, with the implementation it is running, so a
  /// preference switch can stop exactly our own daemon and never someone
  /// else's (launchd / CLI / another app instance).
  child: Mutex<Option<(Child, DaemonImplementation)>>,
}

/// Which bundled implementation of the agentsam.runtime.v1 daemon to run.
/// Go is the invisible default for user123; Rust is an advanced Runtime
/// choice only. The value is also what terminal sessions record as
/// `daemon_implementation`, so it stays the plain language name.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DaemonImplementation {
  Go,
  Rust,
}

impl DaemonImplementation {
  pub fn as_str(self) -> &'static str {
    match self {
      DaemonImplementation::Go => "go",
      DaemonImplementation::Rust => "rust",
    }
  }

  pub fn parse(value: &str) -> Option<Self> {
    match value.trim().to_ascii_lowercase().as_str() {
      "go" | "agentsamd-go" => Some(DaemonImplementation::Go),
      "rust" | "agentsam-machine-rust" | "agentsam-machine" => Some(DaemonImplementation::Rust),
      _ => None,
    }
  }

  /// Bundled sidecar file name (Tauri strips the target-triple suffix).
  fn sidecar_name(self) -> &'static str {
    match self {
      DaemonImplementation::Go => {
        if cfg!(windows) { "agentsamd.exe" } else { "agentsamd" }
      }
      DaemonImplementation::Rust => {
        if cfg!(windows) { "agentsamd-rust.exe" } else { "agentsamd-rust" }
      }
    }
  }

  /// PATH fallback when no bundled sidecar exists (dev installs). The Rust
  /// daemon ships in the agentsam-machine CLI binary.
  fn path_name(self) -> &'static str {
    match self {
      DaemonImplementation::Go => "agentsamd",
      DaemonImplementation::Rust => "agentsam-machine",
    }
  }

  fn spawn_args(self, listen: &str) -> Vec<String> {
    match self {
      DaemonImplementation::Go => vec!["--listen".into(), listen.into()],
      DaemonImplementation::Rust => {
        vec!["daemon-serve".into(), "--listen".into(), listen.into()]
      }
    }
  }
}

impl Default for DaemonImplementation {
  fn default() -> Self {
    DaemonImplementation::Go
  }
}

fn daemon_preference_path() -> Option<PathBuf> {
  agentsam_home().map(|home| home.join("desktop-daemon.json"))
}

/// Persisted advanced choice; absent/unreadable/invalid means the Go default,
/// never a guess at some other daemon.
pub fn daemon_preference() -> DaemonImplementation {
  let Some(path) = daemon_preference_path() else {
    return DaemonImplementation::default();
  };
  let Ok(text) = std::fs::read_to_string(&path) else {
    return DaemonImplementation::default();
  };
  let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
    return DaemonImplementation::default();
  };
  value
    .get("daemon")
    .and_then(|v| v.as_str())
    .and_then(DaemonImplementation::parse)
    .unwrap_or_default()
}

fn save_daemon_preference(daemon: DaemonImplementation) -> Result<(), String> {
  let path = daemon_preference_path().ok_or_else(|| "agentsamd_home_unavailable".to_string())?;
  if let Some(dir) = path.parent() {
    std::fs::create_dir_all(dir).map_err(|e| format!("daemon_preference_dir_failed: {e}"))?;
  }
  let body = serde_json::json!({ "daemon": daemon.as_str() }).to_string();
  std::fs::write(&path, body).map_err(|e| format!("daemon_preference_write_failed: {e}"))
}

/// Implementation a health receipt proves is running, from its `language`
/// field (both daemons report it). Unknown stays unknown — never assumed Go.
fn implementation_from_health(body: &serde_json::Value) -> Option<String> {
  // Observed implementations are not the same thing as bundled choices.
  // Python can be a real daemon even though the desktop only launches Go/Rust.
  body.get("language").and_then(|v| v.as_str())
    .filter(|language| matches!(*language, "go" | "rust" | "python"))
    .map(str::to_owned)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DaemonHandshake {
  pub ok: bool,
  pub ui_protocol: String,
  pub daemon_protocol: String,
  pub daemon_version: String,
  /// Implementation proven by the health probe ("go" | "rust" | "python"), or null when
  /// nothing answered / the receipt did not name one.
  pub daemon_implementation: Option<String>,
  /// Persisted advanced choice this handshake was measured against.
  pub daemon_preference: String,
  /// True only when the running daemon is the selected one.
  pub preference_matches_running: bool,
  pub listen: String,
  pub capabilities: serde_json::Value,
  pub message: String,
}

fn handshake(
  ok: bool,
  listen: String,
  version: String,
  running: Option<String>,
  capabilities: serde_json::Value,
  message: String,
) -> DaemonHandshake {
  let preference = daemon_preference();
  DaemonHandshake {
    ok,
    ui_protocol: UI_PROTOCOL.into(),
    daemon_protocol: if ok { DAEMON_PROTOCOL.into() } else { String::new() },
    daemon_version: version,
    daemon_implementation: running.clone(),
    daemon_preference: preference.as_str().into(),
    preference_matches_running: running.as_deref() == Some(preference.as_str()),
    listen,
    capabilities,
    message,
  }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DaemonPreferenceStatus {
  pub preference: String,
  pub running_implementation: Option<String>,
  pub preference_matches_running: bool,
  /// Bundled sidecars present beside the app, per implementation.
  pub bundled_go: bool,
  pub bundled_rust: bool,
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

/// Validate the existing versioned runtime-health contract, not merely HTTP 200.
fn valid_health_receipt(body: &serde_json::Value) -> bool {
  let language = body.get("language").and_then(|v| v.as_str());
  let runtime = body.get("runtime").and_then(|v| v.as_str());
  let supported_language = |value| matches!(value, Some("go" | "rust" | "python"));
  body.get("schema").and_then(|v| v.as_str()) == Some(DAEMON_PROTOCOL)
    && body.get("result_schema").and_then(|v| v.as_str()) == Some(HEALTH_RESULT_SCHEMA)
    && body.get("ok").and_then(|v| v.as_bool()) == Some(true)
    && body.get("implementation").and_then(|v| v.as_str()) == Some("agentsamd")
    && body.get("role").and_then(|v| v.as_str()) == Some("machine")
    && body.get("service").and_then(|v| v.as_str()) == Some("agentsamd")
    && supported_language(language)
    && supported_language(runtime)
    && language == runtime
    && body.get("target").and_then(|v| v.as_str()).is_some_and(|s| !s.is_empty())
    && body.get("pid").and_then(|v| v.as_u64()).is_some_and(|pid| pid > 0)
}

/// Distinguish an absent listener from an incompatible/unverified service.
/// An HTTP response from the wrong service must not trigger another daemon.
async fn probe_health(listen: &str) -> Result<Option<serde_json::Value>, String> {
  let res = match reqwest::Client::new()
    .get(health_url(listen))
    .timeout(Duration::from_secs(2))
    .send()
    .await
  {
    Ok(res) => res,
    Err(err) if err.is_connect() && !err.is_timeout() => return Ok(None),
    Err(_) => return Err("agentsamd_health_probe_failed".into()),
  };
  if !res.status().is_success() {
    return Err("agentsamd_health_http_error".into());
  }
  let body = res.json::<serde_json::Value>().await
    .map_err(|_| "agentsamd_health_invalid_response".to_string())?;
  if !valid_health_receipt(&body) {
    return Err("agentsamd_health_contract_mismatch".into());
  }
  Ok(Some(body))
}

fn bundled_agentsamd_candidates(daemon: DaemonImplementation) -> Vec<PathBuf> {
  let mut out = Vec::new();
  let name = daemon.sidecar_name();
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

fn bundled_sidecar_present(daemon: DaemonImplementation) -> bool {
  bundled_agentsamd_candidates(daemon).iter().any(|c| c.is_file())
}

fn resolve_agentsamd_binary(
  daemon: DaemonImplementation,
  explicit: Option<String>,
) -> (PathBuf, &'static str) {
  if let Some(value) = explicit.filter(|s| !s.trim().is_empty()) {
    return (PathBuf::from(value), "explicit");
  }
  for candidate in bundled_agentsamd_candidates(daemon) {
    if candidate.is_file() {
      return (candidate, "bundled");
    }
  }
  (PathBuf::from(daemon.path_name()), "path")
}

/// Capabilities from the daemon itself: /v1/runtime when it serves one,
/// otherwise the capability list on its health receipt. Never invented.
async fn probe_capabilities(listen: &str, health: &serde_json::Value) -> serde_json::Value {
  if let Ok(response) = reqwest::Client::new()
    .get(runtime_url(listen))
    .timeout(Duration::from_secs(2))
    .send()
    .await
  {
    if response.status().is_success() {
      if let Ok(runtime) = response.json::<serde_json::Value>().await {
        if runtime.get("schema").and_then(|v| v.as_str()) == Some(DAEMON_PROTOCOL) {
          if let Some(capabilities) = runtime.get("capabilities").cloned() {
            return capabilities;
          }
        }
      }
    }
  }
  health.get("capabilities").cloned().unwrap_or_else(|| serde_json::json!({}))
}

fn health_version(body: &serde_json::Value) -> String {
  body.get("version").and_then(|v| v.as_str()).unwrap_or("").to_string()
}

/// Probe agentsamd; if down, spawn the selected implementation (Go unless
/// the advanced Runtime choice says Rust), then handshake. A daemon already
/// running the other implementation is reported truthfully with
/// preference_matches_running=false; it is never killed or shadowed on the
/// same port, because it may belong to launchd, the CLI, or another surface.
#[tauri::command]
pub async fn ensure_agentsamd(
  state: State<'_, AgentsamdState>,
  binary: Option<String>,
  listen: Option<String>,
) -> Result<DaemonHandshake, String> {
  let listen = listen
    .filter(|s| !s.trim().is_empty())
    .unwrap_or_else(|| DEFAULT_LISTEN.to_string());
  let preference = daemon_preference();

  if let Some(body) = probe_health(&listen).await? {
    let running = implementation_from_health(&body);
    let capabilities = probe_capabilities(&listen, &body).await;
    let message = if running.as_deref() == Some(preference.as_str()) {
      "agentsamd_already_running"
    } else {
      "agentsamd_running_other_implementation"
    };
    return Ok(handshake(true, listen, health_version(&body), running, capabilities, message.into()));
  }

  // An enabled installed or loaded LaunchAgent owns the lifecycle, even
  // during startup or when the UI preference differs. Never shadow it
  // with an app-owned child after a transient failed health observation.
  #[cfg(target_os = "macos")]
  {
    let status = launchd_status();
    if (status.plist_installed || status.loaded) && !status.disabled {
      if !status.loaded {
        if let Some(plist) = launch_plist_path() {
          let _ = launchctl(&["bootstrap", &format!("gui/{}", current_uid()), &plist.to_string_lossy()]);
        }
      }
      if !status.running {
        let _ = launchctl(&["kickstart", &launch_target()]);
      }
      std::thread::sleep(Duration::from_millis(500));
      if let Some(body) = probe_health(&listen).await? {
        let running = implementation_from_health(&body);
        let capabilities = probe_capabilities(&listen, &body).await;
        return Ok(handshake(
          true, listen, health_version(&body), running, capabilities,
          "agentsamd_managed_by_launchd".into(),
        ));
      }
      return Ok(handshake(
        false, listen, String::new(), None, serde_json::json!({}),
        "agentsamd_launchd_unverified".into(),
      ));
    }
  }

  let (bin, bin_source) = resolve_agentsamd_binary(preference, binary);

  {
    let mut guard = state.child.lock().map_err(|e| e.to_string())?;
    // A live child can be starting, busy or temporarily unreachable.
    // Preserve its process and PTY sessions; only replace an exited child.
    if let Some((old, _)) = guard.as_mut() {
      if old.try_wait().map_err(|e| format!("agentsamd_child_status_failed: {e}"))?.is_none() {
        return Ok(handshake(
          false, listen, String::new(), None, serde_json::json!({}),
          "agentsamd_child_unverified".into(),
        ));
      }
    }
    *guard = None;
    let child = Command::new(&bin)
      .args(preference.spawn_args(&listen))
      .env("AGENTSAMD_ROLE", "machine")
      .stdin(Stdio::null())
      .stdout(Stdio::null())
      .stderr(Stdio::null())
      .spawn()
      .map_err(|e| format!("agentsamd_spawn_failed: {e}"))?;
    *guard = Some((child, preference));
  }

  // Give the daemon a moment before health probe (no extra tokio dep).
  std::thread::sleep(Duration::from_millis(500));

  if let Some(body) = probe_health(&listen).await? {
    let running = implementation_from_health(&body);
    let capabilities = probe_capabilities(&listen, &body).await;
    return Ok(handshake(
      true, listen, health_version(&body), running, capabilities,
      format!("agentsamd_spawned_{}_{bin_source}", preference.as_str()),
    ));
  }

  Ok(handshake(
    false, listen, String::new(), None, serde_json::json!({}),
    "agentsamd_unreachable_after_spawn".into(),
  ))
}

/// Advanced Runtime choice: read the persisted daemon preference plus what
/// is actually running and bundled. user123 never sees this on the main path.
#[tauri::command]
pub async fn agentsamd_daemon_preference() -> Result<DaemonPreferenceStatus, String> {
  let preference = daemon_preference();
  let running = probe_health(DEFAULT_LISTEN)
    .await?
    .and_then(|body| implementation_from_health(&body));
  Ok(DaemonPreferenceStatus {
    preference: preference.as_str().into(),
    running_implementation: running.clone(),
    preference_matches_running: running.as_deref() == Some(preference.as_str()),
    bundled_go: bundled_sidecar_present(DaemonImplementation::Go),
    bundled_rust: bundled_sidecar_present(DaemonImplementation::Rust),
    message: if running.is_none() {
      "daemon_not_running".into()
    } else if running.as_deref() == Some(preference.as_str()) {
      "selected_daemon_running".into()
    } else {
      "other_daemon_running".into()
    },
  })
}

/// Persist the advanced daemon choice. Stops only a child this app spawned
/// (so the next ensure starts the selection); a launchd/CLI daemon keeps
/// running and the status says so instead of pretending the switch applied.
#[tauri::command]
pub async fn agentsamd_set_daemon_preference(
  state: State<'_, AgentsamdState>,
  daemon: String,
) -> Result<DaemonPreferenceStatus, String> {
  let selected = DaemonImplementation::parse(&daemon)
    .ok_or_else(|| format!("daemon_implementation_unsupported: {daemon}"))?;
  save_daemon_preference(selected)?;
  {
    let mut guard = state.child.lock().map_err(|e| e.to_string())?;
    if let Some((mut child, running)) = guard.take() {
      if running != selected {
        let _ = child.kill();
        let _ = child.wait();
      } else {
        *guard = Some((child, running));
      }
    }
  }
  std::thread::sleep(Duration::from_millis(200));
  agentsamd_daemon_preference().await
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
  if let Some(body) = probe_health(&listen).await? {
    let running = implementation_from_health(&body);
    let capabilities = probe_capabilities(&listen, &body).await;
    return Ok(handshake(true, listen, health_version(&body), running, capabilities, "ok".into()));
  }
  Ok(handshake(false, listen, String::new(), None, serde_json::json!({}), "unreachable".into()))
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
  let mut lines = text.lines().filter(|line| !line.trim().is_empty()).peekable();
  if lines.peek().is_some_and(|line| line.trim_end().ends_with("= {")) {
    lines.next();
  }
  let fields: Vec<_> = lines.filter(|line| line.trim_start().contains(" = ")).collect();
  let indent = |line: &str| line.len() - line.trim_start().len();
  let top = fields.iter().map(|line| indent(line)).min();
  for line in fields.into_iter().filter(|line| Some(indent(line)) == top) {
    let line = line.trim();
    if state.is_none() {
      if let Some(v) = line.strip_prefix("state = ") { state = Some(v.trim().to_string()); }
    }
    if pid.is_none() {
      if let Some(v) = line.strip_prefix("pid = ") { pid = v.trim().parse::<u32>().ok(); }
    }
    if program.is_none() {
      if let Some(v) = line.strip_prefix("program = ") { program = Some(v.trim().to_string()); }
    }
  }
  (state, pid, program)
}

pub fn parse_launchctl_disabled(text: &str, label: &str) -> bool {
  let key = format!("\"{label}\"");
  text.lines().any(|line| {
    line.split_once("=>").is_some_and(|(name, value)| {
      name.trim() == key && matches!(value.trim(), "true" | "disabled")
    })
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

pub fn build_launch_agent_plist(binary: &str, daemon: DaemonImplementation, listen: &str, stdout_log: &str, stderr_log: &str) -> String {
  let args = daemon.spawn_args(listen).iter().map(|a| format!("    <string>{}</string>\n", xml_escape(a))).collect::<String>();
  format!(
    "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<plist version=\"1.0\">\n<dict>\n  <key>Label</key><string>{}</string>\n  <key>ProgramArguments</key>\n  <array>\n    <string>{}</string>\n{}  </array>\n  <key>RunAtLoad</key><true/>\n  <key>KeepAlive</key><true/>\n  <key>StandardOutPath</key><string>{}</string>\n  <key>StandardErrorPath</key><string>{}</string>\n  <key>EnvironmentVariables</key>\n  <dict>\n    <key>AGENTSAMD_ROLE</key><string>machine</string>\n  </dict>\n</dict>\n</plist>\n",
    LAUNCH_LABEL,
    xml_escape(binary),
    args,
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
        let preference = daemon_preference();
        let (bin, _source) = resolve_agentsamd_binary(preference, None);
        let home = std::env::var("HOME").map_err(|_| "home_unavailable".to_string())?;
        let log_dir = PathBuf::from(&home).join(".agentsam").join("runtime").join("logs");
        std::fs::create_dir_all(&log_dir).map_err(|e| format!("launch_agent_log_dir_failed: {e}"))?;
        if let Some(dir) = plist.parent() {
          std::fs::create_dir_all(dir).map_err(|e| format!("launch_agent_dir_failed: {e}"))?;
        }
        let contents = build_launch_agent_plist(
          &bin.to_string_lossy(),
          preference,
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
  // Pane URLs live in macos_permissions (one owner); this command stays
  // as the frontend's existing door.
  crate::macos_permissions::open_settings_pane(crate::macos_permissions::Permission::LoginItems)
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
  fn parses_modern_launchctl_nested_state_and_overrides() {
    let (state, pid, _) = parse_launchctl_print(
      "gui/501/example = {\n\tstate = spawn scheduled\n\tpid = 8481\n\tendpoints = {\n\t\tstate = active\n\t\tpid = 9\n\t}\n}",
    );
    assert_eq!(state.as_deref(), Some("spawn scheduled"));
    assert_eq!(pid, Some(8481));
    assert!(parse_launchctl_disabled("\"example\" => disabled", "example"));
    assert!(!parse_launchctl_disabled("\"example\" => enabled", "example"));
    assert!(!parse_launchctl_disabled("\"example.other\" => disabled", "example"));
  }

  #[test]
  fn parses_login_items_disabled_override() {
    assert!(parse_launchctl_disabled("\"com.inneranimalmedia.agentsamd\" => true", LAUNCH_LABEL));
    assert!(!parse_launchctl_disabled("\"com.inneranimalmedia.agentsamd\" => false", LAUNCH_LABEL));
    assert!(!parse_launchctl_disabled("", LAUNCH_LABEL));
  }

  #[test]
  fn plist_matches_cli_contract() {
    let plist = build_launch_agent_plist("/home/agentsam/.local/bin/agentsamd", DaemonImplementation::Go, "127.0.0.1:18765", "/tmp/out.log", "/tmp/err.log");
    assert!(plist.contains("<key>Label</key><string>com.inneranimalmedia.agentsamd</string>"));
    assert!(plist.contains("<key>RunAtLoad</key><true/>"));
    assert!(plist.contains("<key>KeepAlive</key><true/>"));
    assert!(plist.contains("127.0.0.1:18765"));
    assert!(!plist.contains("daemon-serve"));
  }

  #[test]
  fn rust_plist_and_spawn_args_use_daemon_serve() {
    let plist = build_launch_agent_plist(
      "/Applications/AgentSam.app/Contents/MacOS/agentsamd-rust",
      DaemonImplementation::Rust, "127.0.0.1:18765", "/tmp/out.log", "/tmp/err.log",
    );
    assert!(plist.contains("<string>daemon-serve</string>"));
    assert_eq!(
      DaemonImplementation::Rust.spawn_args("127.0.0.1:18765"),
      vec!["daemon-serve", "--listen", "127.0.0.1:18765"],
    );
    assert_eq!(
      DaemonImplementation::Go.spawn_args("127.0.0.1:18765"),
      vec!["--listen", "127.0.0.1:18765"],
    );
  }

  #[test]
  fn health_probe_rejects_unrelated_http_service() {
    use std::io::{Read, Write};
    use std::net::TcpListener;

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap().to_string();
    let server = std::thread::spawn(move || {
      let (mut stream, _) = listener.accept().unwrap();
      stream.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
      let mut buffer = [0_u8; 4096];
      let _ = stream.read(&mut buffer);
      let body = r#"{"ok":true}"#;
      write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body).unwrap();
    });
    let result = tauri::async_runtime::block_on(probe_health(&address));
    server.join().unwrap();
    assert_eq!(result.unwrap_err(), "agentsamd_health_contract_mismatch");
  }

  #[test]
  fn health_receipt_requires_versioned_machine_evidence() {
    let mut health = serde_json::json!({
      "schema": DAEMON_PROTOCOL, "result_schema": HEALTH_RESULT_SCHEMA,
      "ok": true, "implementation": "agentsamd", "role": "machine",
      "service": "agentsamd", "language": "go", "runtime": "go",
      "target": "local", "pid": 42, "version": "2.6.23"
    });
    assert!(valid_health_receipt(&health));
    assert_eq!(health_version(&health), "2.6.23");
    health["language"] = serde_json::json!("rust");
    health["runtime"] = serde_json::json!("rust");
    assert!(valid_health_receipt(&health));
    health["language"] = serde_json::json!("python");
    health["runtime"] = serde_json::json!("python");
    assert!(valid_health_receipt(&health));
    for (key, value) in [
      ("schema", serde_json::json!("workspace.v1")),
      ("result_schema", serde_json::json!("other")),
      ("ok", serde_json::json!(false)),
      ("role", serde_json::json!("worker")),
      ("pid", serde_json::json!(0)),
      ("runtime", serde_json::json!("go")),
    ] {
      let mut invalid = health.clone();
      invalid[key] = value;
      assert!(!valid_health_receipt(&invalid), "accepted invalid {key}");
    }
    assert!(!valid_health_receipt(&serde_json::json!({"ok":true})));
    health.as_object_mut().unwrap().remove("version");
    assert_eq!(health_version(&health), "");
  }

  #[test]
  fn preference_defaults_to_go_and_parses_only_bundled_daemons() {
    assert_eq!(DaemonImplementation::default(), DaemonImplementation::Go);
    assert_eq!(DaemonImplementation::parse("rust"), Some(DaemonImplementation::Rust));
    assert_eq!(DaemonImplementation::parse("agentsam-machine-rust"), Some(DaemonImplementation::Rust));
    assert_eq!(DaemonImplementation::parse("python"), None);
    assert_eq!(
      implementation_from_health(&serde_json::json!({ "language": "rust" })),
      Some("rust".into()),
    );
    assert_eq!(implementation_from_health(&serde_json::json!({ "language": "python" })), Some("python".into()));
    assert_eq!(implementation_from_health(&serde_json::json!({ "ok": true })), None);
  }
}
