//! Rust agentsamd server — listener, pairing-token auth, exec, supervised
//! processes, and (Unix) PTY sessions.
//!
//! This is the mechanism layer only: it enforces the machine boundary
//! (pairing token + OS permissions of the user it runs as) for operations
//! the control plane already authorized. It owns no account/plugin
//! authority and no durable session records; PTY/process handles here are
//! live mechanism, the session layer owns reattach policy and history.
//!
//! Wire parity with the Go/Python agentsamd: same token file
//! (`~/.agentsam/agentsamd.token`, 32-byte hex, 0600), same
//! `X-Agentsamd-Token` header, same `/health`, `/v1/capabilities`,
//! `/v1/runtime`, `/v1/exec`, `/v1/pty/sessions`, `/v1/fs/*`, `/v1/proc`,
//! `/v1/imessage/*` and `/v1/runtime/invoke` shapes. Filesystem, process
//! table/control, engine probing, container substrates (Apple/Docker CLI)
//! and (macOS) iMessage are implemented in `daemon_ops`/`container_api`;
//! capability flags and the operations list reflect probed reality — a
//! substrate or permission grant that is not there is reported with its
//! state and remediation, never advertised as ready.

use crate::daemon::{
    daemon_health, served_capabilities, DaemonTarget, HostProvider, SupervisedProcess,
    RUNTIME_SCHEMA,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

pub const TOKEN_HEADER: &str = "x-agentsamd-token";
const MAX_HEADER_BYTES: usize = 64 * 1024;
// Sized for filesystem.write content (32 MiB, ~43 MiB base64) plus envelope.
const MAX_BODY_BYTES: usize = 48 * 1024 * 1024;
const EXEC_OUTPUT_CAP: usize = 256 * 1024;
#[cfg(unix)]
const EXEC_DRAIN_TIMEOUT: Duration = Duration::from_secs(2);
const PTY_BUFFER_CAP: usize = 256 * 1024;
const DEFAULT_EXEC_TIMEOUT_MS: u64 = 30_000;
const MAX_EXEC_TIMEOUT_MS: u64 = 600_000;

// ---------------------------------------------------------------- token

/// Pairing-token store with Go `localauth` parity: same file, same format,
/// reload-on-verify so pairing/revocation needs no restart.
pub struct TokenStore {
    path: PathBuf,
    token: Mutex<String>,
}

fn valid_token(token: &str) -> bool {
    let token = token.trim();
    token.len() == 64 && token.bytes().all(|b| b.is_ascii_hexdigit())
}

fn random_token() -> String {
    let mut raw = [0u8; 32];
    if let Ok(mut f) = std::fs::File::open("/dev/urandom") {
        if f.read_exact(&mut raw).is_ok() {
            return raw.iter().map(|b| format!("{b:02x}")).collect();
        }
    }
    // Fallback (no /dev/urandom): hash time+pid+counter. Weaker; only used
    // where the OS random device is unavailable.
    use sha2::{Digest, Sha256};
    let seed = format!(
        "{}-{}-{:?}",
        std::process::id(),
        TOKEN_COUNTER.fetch_add(1, Ordering::Relaxed),
        std::time::SystemTime::now()
    );
    let digest = Sha256::digest(seed.as_bytes());
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

static TOKEN_COUNTER: AtomicU64 = AtomicU64::new(0);

fn write_token_file(path: &PathBuf, token: &str) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
        }
    }
    let tmp = path.with_extension("token.tmp");
    std::fs::write(&tmp, format!("{}\n", token.trim()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600))?;
    }
    std::fs::rename(&tmp, path)
}

// Account credential proof is read-only and comes from the selected pairing
// file, never from an invoke request or a caller-supplied URL/token.
fn verify_control_plane(state_dir: &std::path::Path) -> Value {
    let selection = std::env::var("AGENTSAMD_CONNECTION_ID").unwrap_or_default();
    let not_paired = || json!({"ok":false,"state":"unpaired","reason":"machine_not_paired"});
    let path = if selection.is_empty() {
        state_dir.join("machine.json")
    } else {
        if !selection.starts_with("conn_")
            || selection.len() > 85
            || !selection
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
        {
            return not_paired();
        }
        state_dir
            .join("connections")
            .join(format!("{selection}.json"))
    };
    let Ok(raw) = std::fs::read(path) else {
        return not_paired();
    };
    let Ok(cfg) = serde_json::from_slice::<Value>(&raw) else {
        return not_paired();
    };
    let (Some(expected), Some(credential), Some(server)) = (
        cfg["connectionId"].as_str(),
        cfg["credential"].as_str(),
        cfg["server"].as_str(),
    ) else {
        return not_paired();
    };
    let Ok(mut url) = reqwest::Url::parse(server) else {
        return not_paired();
    };
    if expected.is_empty()
        || credential.is_empty()
        || (!selection.is_empty() && selection != expected)
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.path() != "/"
        || !(url.scheme() == "https"
            || (url.scheme() == "http"
                && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))))
    {
        return not_paired();
    }
    url.set_path("/api/machines/report");
    let started = std::time::Instant::now();
    let mut stage = json!({"ok":false,"state":"unverified","reason":"upstream_invalid_response"});
    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(6))
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .build();
    if let Ok(client) = client {
        match client
            .post(url)
            .bearer_auth(credential)
            .json(&json!({"verify":true}))
            .send()
        {
            Ok(response) => {
                let status = response.status().as_u16();
                stage["http_status"] = json!(status);
                match status {
                    200 => {
                        let mut raw = Vec::new();
                        if std::io::Read::read_to_end(
                            &mut std::io::Read::take(response, 65537),
                            &mut raw,
                        )
                        .is_ok()
                            && raw.len() <= 65536
                        {
                            if let Ok(body) = serde_json::from_slice::<Value>(&raw) {
                                if body["ok"] == json!(true) && body["verified"] == json!(true) {
                                    if body["connectionId"].as_str() == Some(expected) {
                                        stage["ok"] = json!(true);
                                        stage["state"] = json!("valid");
                                        stage.as_object_mut().unwrap().remove("reason");
                                    } else {
                                        stage["reason"] = json!("identity_mismatch");
                                    }
                                }
                            }
                        }
                    }
                    401 | 403 | 409 => {
                        stage["state"] = json!(if status == 409 {
                            "superseded"
                        } else {
                            "rejected"
                        });
                        stage["reason"] = json!(match status {
                            401 => "device_credential_invalid",
                            403 => "permission_denied",
                            _ => "connection_revoked",
                        });
                    }
                    _ => {}
                }
            }
            Err(error) => {
                stage["state"] = json!("unreachable");
                stage["reason"] = json!(if error.is_timeout() {
                    "transport_timeout"
                } else {
                    "transport_unreachable"
                });
            }
        }
    }
    stage["duration_ms"] = json!(started.elapsed().as_millis() as u64);
    stage
}

impl TokenStore {
    pub fn default_path() -> PathBuf {
        if let Ok(home) = std::env::var("AGENTSAM_HOME") {
            if !home.trim().is_empty() {
                return PathBuf::from(home.trim()).join("agentsamd.token");
            }
        }
        let home = std::env::var("HOME").unwrap_or_default();
        PathBuf::from(home)
            .join(".agentsam")
            .join("agentsamd.token")
    }

    pub fn load_or_create_at(path: PathBuf) -> std::io::Result<Self> {
        if let Ok(contents) = std::fs::read_to_string(&path) {
            let token = contents.trim().to_string();
            if valid_token(&token) {
                return Ok(Self {
                    path,
                    token: Mutex::new(token),
                });
            }
        }
        let token = random_token();
        write_token_file(&path, &token)?;
        Ok(Self {
            path,
            token: Mutex::new(token),
        })
    }

    pub fn load_or_create() -> std::io::Result<Self> {
        Self::load_or_create_at(Self::default_path())
    }

    pub fn path(&self) -> &PathBuf {
        &self.path
    }

    fn current(&self) -> String {
        if let Ok(contents) = std::fs::read_to_string(&self.path) {
            let token = contents.trim().to_string();
            if valid_token(&token) {
                *self.token.lock().unwrap() = token;
            }
        }
        self.token.lock().unwrap().clone()
    }

    pub fn verify(&self, presented: &str) -> bool {
        let presented = presented.trim();
        let current = self.current();
        if presented.is_empty() || current.is_empty() || presented.len() != current.len() {
            return false;
        }
        let mut diff = 0u8;
        for (a, b) in presented.bytes().zip(current.bytes()) {
            diff |= a ^ b;
        }
        diff == 0
    }

    pub fn rotate(&self) -> std::io::Result<()> {
        let token = random_token();
        write_token_file(&self.path, &token)?;
        *self.token.lock().unwrap() = token;
        Ok(())
    }
}

// ---------------------------------------------------------------- exec

#[derive(Debug, Deserialize, Default)]
pub struct ExecRequest {
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub cwd: String,
    #[serde(default)]
    pub timeout_ms: u64,
    #[serde(default)]
    pub env: HashMap<String, String>,
}

#[cfg(not(unix))]
fn read_capped(mut pipe: impl Read + Send + 'static, cap: usize) -> thread::JoinHandle<Vec<u8>> {
    thread::spawn(move || {
        let mut out = Vec::new();
        let mut buf = [0u8; 8192];
        loop {
            match pipe.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if out.len() < cap {
                        let take = (cap - out.len()).min(n);
                        out.extend_from_slice(&buf[..take]);
                    }
                }
            }
        }
        out
    })
}

/// Execute on the host under daemon OS permissions. Process groups provide
/// lifecycle control, not filesystem or network isolation.
pub fn run_exec(req: &ExecRequest) -> Value {
    let timeout_ms = if req.timeout_ms == 0 {
        DEFAULT_EXEC_TIMEOUT_MS
    } else {
        req.timeout_ms.min(MAX_EXEC_TIMEOUT_MS)
    };
    let start = Instant::now();
    let mut command = Command::new(&req.command);
    command
        .args(&req.args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if !req.cwd.trim().is_empty() {
        command.current_dir(&req.cwd);
    }
    for (key, value) in &req.env {
        command.env(key, value);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(err) => {
            return json!({
                "ok": false, "exit_code": -1, "stdout": "", "stderr": err.to_string(),
                "output": err.to_string(), "duration_ms": start.elapsed().as_millis() as u64,
                "timed_out": false,
            });
        }
    };
    let deadline = start + Duration::from_millis(timeout_ms);
    let (exit_code, timed_out, stdout, stderr) = wait_exec_child(&mut child, deadline);
    let stdout = String::from_utf8_lossy(&stdout).into_owned();
    let stderr = String::from_utf8_lossy(&stderr).into_owned();
    let output = if stdout.is_empty() {
        stderr.clone()
    } else {
        stdout.clone()
    };
    json!({
        "ok": exit_code == 0 && !timed_out,
        "exit_code": exit_code,
        "stdout": stdout,
        "stderr": stderr,
        "output": output,
        "duration_ms": start.elapsed().as_millis() as u64,
        "timed_out": timed_out,
    })
}

// Unix capture owns nonblocking pipe descriptors directly. Unlike joining
// blocking reader threads, this can finish even when descendants retain the
// descriptors or deliberately leave the process group. No detached reader
// threads or unbounded output memory are left in the long-running daemon.
#[cfg(unix)]
struct ExecCapture<P> {
    pipe: Option<P>,
    bytes: Vec<u8>,
}

#[cfg(unix)]
impl<P: Read + std::os::unix::io::AsRawFd> ExecCapture<P> {
    fn new(pipe: Option<P>) -> std::io::Result<Self> {
        if let Some(ref pipe) = pipe {
            let fd = pipe.as_raw_fd();
            let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
            if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0
            {
                return Err(std::io::Error::last_os_error());
            }
        }
        Ok(Self {
            pipe,
            bytes: Vec::new(),
        })
    }

    // Limit work per iteration even if a child continuously floods a pipe;
    // the caller must always get a chance to check timeout and drain stderr.
    fn drain(&mut self) -> std::io::Result<bool> {
        let mut progressed = false;
        let mut buf = [0u8; 8192];
        for _ in 0..8 {
            let Some(ref mut pipe) = self.pipe else { break };
            match pipe.read(&mut buf) {
                Ok(0) => {
                    self.pipe = None;
                    break;
                }
                Ok(n) => {
                    progressed = true;
                    let take = (EXEC_OUTPUT_CAP - self.bytes.len()).min(n);
                    self.bytes.extend_from_slice(&buf[..take]);
                }
                Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => break,
                Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(err) => return Err(err),
            }
        }
        Ok(progressed)
    }
}

#[cfg(unix)]
fn wait_exec_child(child: &mut Child, deadline: Instant) -> (i32, bool, Vec<u8>, Vec<u8>) {
    let (mut stdout, mut stderr) = match (
        ExecCapture::new(child.stdout.take()),
        ExecCapture::new(child.stderr.take()),
    ) {
        (Ok(stdout), Ok(stderr)) => (stdout, stderr),
        (Err(err), _) | (_, Err(err)) => {
            kill_child_tree(child);
            let _ = child.wait();
            return (-1, false, Vec::new(), err.to_string().into_bytes());
        }
    };
    let mut completed = None;
    let mut timed_out = false;
    loop {
        if completed.is_none() {
            match child.try_wait() {
                Ok(Some(status)) => {
                    completed = Some((
                        status.code().unwrap_or(-1),
                        Instant::now() + EXEC_DRAIN_TIMEOUT,
                    ))
                }
                Ok(None) if Instant::now() >= deadline => {
                    timed_out = true;
                    // The leader has not been reaped; its dedicated process
                    // group is still ours to terminate.
                    kill_child_tree(child);
                    let _ = child.wait();
                    completed = Some((-1, Instant::now() + EXEC_DRAIN_TIMEOUT));
                }
                Ok(None) => {}
                Err(err) => {
                    return (-1, false, stdout.bytes, err.to_string().into_bytes());
                }
            }
        }
        let out_progress = stdout.drain();
        let err_progress = stderr.drain();
        let progress = match (out_progress, err_progress) {
            (Ok(out), Ok(err)) => out || err,
            (Err(err), _) | (_, Err(err)) => {
                if completed.is_none() {
                    kill_child_tree(child);
                    let _ = child.wait();
                }
                return (-1, timed_out, stdout.bytes, err.to_string().into_bytes());
            }
        };
        if let Some((exit_code, drain_deadline)) = completed {
            if stdout.pipe.is_none() && stderr.pipe.is_none() {
                return (exit_code, timed_out, stdout.bytes, stderr.bytes);
            }
            if Instant::now() >= drain_deadline {
                // The leader has been reaped. Closing our descriptors bounds
                // capture; do not signal a potentially reused process group.
                // Report incomplete capture as failure, even after exit 0.
                return (-1, timed_out, stdout.bytes, stderr.bytes);
            }
        }
        if !progress {
            thread::sleep(Duration::from_millis(5));
        }
    }
}

// Non-Unix keeps the existing parent-only timeout and blocking pipe reads.
// No process-group or bounded inherited-pipe guarantee is made there.
#[cfg(not(unix))]
fn wait_exec_child(child: &mut Child, deadline: Instant) -> (i32, bool, Vec<u8>, Vec<u8>) {
    let stdout_thread = child.stdout.take().map(|p| read_capped(p, EXEC_OUTPUT_CAP));
    let stderr_thread = child.stderr.take().map(|p| read_capped(p, EXEC_OUTPUT_CAP));
    let mut timed_out = false;
    let exit_code = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.code().unwrap_or(-1),
            Ok(None) => {
                if Instant::now() >= deadline {
                    timed_out = true;
                    kill_child_tree(child);
                    let _ = child.wait();
                    break -1;
                }
                thread::sleep(Duration::from_millis(5));
            }
            Err(_) => break -1,
        }
    };
    let stdout = stdout_thread
        .and_then(|t| t.join().ok())
        .unwrap_or_default();
    let stderr = stderr_thread
        .and_then(|t| t.join().ok())
        .unwrap_or_default();
    (exit_code, timed_out, stdout, stderr)
}

fn kill_child_tree(child: &mut Child) {
    #[cfg(unix)]
    unsafe {
        libc::killpg(child.id() as i32, libc::SIGKILL);
    }
    let _ = child.kill();
}

// ---------------------------------------------------------------- PTY

#[cfg(unix)]
mod pty {
    use super::*;
    use std::os::unix::io::FromRawFd;

    pub struct PtySession {
        pub id: String,
        pub cwd: String,
        pub shell: String,
        child: Child,
        master: std::fs::File,
        buffer: Arc<Mutex<VecDeque<u8>>>,
        total_written: Arc<AtomicU64>,
        created_at_unix_ms: u128,
        cols: u16,
        rows: u16,
        exit_code: Option<i32>,
        exited_at_unix_ms: Option<u128>,
    }

    impl PtySession {
        pub fn spawn(
            id: String,
            command: &str,
            args: &[String],
            cwd: &str,
            cols: u16,
            rows: u16,
        ) -> std::io::Result<Self> {
            let (mut master_fd, mut slave_fd) = (0, 0);
            let mut winsize = libc::winsize {
                ws_row: rows.max(1),
                ws_col: cols.max(1),
                ws_xpixel: 0,
                ws_ypixel: 0,
            };
            let rc = unsafe {
                libc::openpty(
                    &mut master_fd,
                    &mut slave_fd,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    &mut winsize,
                )
            };
            if rc != 0 {
                return Err(std::io::Error::last_os_error());
            }
            let dup = |fd: i32| -> std::io::Result<Stdio> {
                let copy = unsafe { libc::dup(fd) };
                if copy < 0 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(unsafe { Stdio::from_raw_fd(copy) })
            };
            let mut cmd = Command::new(command);
            cmd.args(args)
                .stdin(dup(slave_fd)?)
                .stdout(dup(slave_fd)?)
                .stderr(dup(slave_fd)?)
                .env("TERM", "xterm-256color")
                .env("AGENTSAM_PTY_SESSION_ID", &id);
            if !cwd.trim().is_empty() {
                cmd.current_dir(cwd);
            }
            unsafe {
                use std::os::unix::process::CommandExt;
                cmd.pre_exec(|| {
                    if libc::setsid() < 0 {
                        return Err(std::io::Error::last_os_error());
                    }
                    if libc::ioctl(0, libc::TIOCSCTTY as _, 0) < 0 {
                        return Err(std::io::Error::last_os_error());
                    }
                    Ok(())
                });
            }
            let child = cmd.spawn();
            unsafe { libc::close(slave_fd) };
            let child = match child {
                Ok(child) => child,
                Err(err) => {
                    unsafe { libc::close(master_fd) };
                    return Err(err);
                }
            };
            let master = unsafe { std::fs::File::from_raw_fd(master_fd) };
            let buffer = Arc::new(Mutex::new(VecDeque::new()));
            let total_written = Arc::new(AtomicU64::new(0));
            if let Ok(mut reader) = master.try_clone() {
                let sink = Arc::clone(&buffer);
                let total = Arc::clone(&total_written);
                thread::spawn(move || {
                    let mut buf = [0u8; 8192];
                    loop {
                        match reader.read(&mut buf) {
                            Ok(0) | Err(_) => break,
                            Ok(n) => {
                                total.fetch_add(n as u64, Ordering::Relaxed);
                                let mut guard = sink.lock().unwrap();
                                guard.extend(&buf[..n]);
                                while guard.len() > PTY_BUFFER_CAP {
                                    guard.pop_front();
                                }
                            }
                        }
                    }
                });
            }
            Ok(Self {
                id,
                cwd: cwd.to_string(),
                shell: command.to_string(),
                child,
                master,
                buffer,
                total_written,
                created_at_unix_ms: unix_ms(),
                cols,
                rows,
                exit_code: None,
                exited_at_unix_ms: None,
            })
        }

        fn refresh_exit(&mut self) {
            if self.exit_code.is_none() {
                if let Ok(Some(status)) = self.child.try_wait() {
                    self.exit_code = Some(status.code().unwrap_or(-1));
                    self.exited_at_unix_ms = Some(unix_ms());
                }
            }
        }

        pub fn describe(&mut self) -> Value {
            self.refresh_exit();
            // Canonical session shape: protocol/runtime/pty-sessions.conformance.v1.json
            // (the live Go agentsamd snapshot). exit_code/exited_at appear only
            // after the shell exits, matching Go's omitempty pointers.
            let mut value = json!({
                "id": self.id,
                "state": if self.exit_code.is_some() { "exited" } else { "running" },
                "cwd": self.cwd,
                "shell": self.shell,
                "created_at": rfc3339_utc(self.created_at_unix_ms),
                "started_at": rfc3339_utc(self.created_at_unix_ms),
                "pid": self.child.id(),
                "attached": false,
                "cols": self.cols,
                "rows": self.rows,
            });
            if let Some(code) = self.exit_code {
                value["exit_code"] = json!(code);
            }
            if let Some(at) = self.exited_at_unix_ms {
                value["exited_at"] = json!(rfc3339_utc(at));
            }
            value
        }

        pub fn output_from(&mut self, offset: u64, limit: usize) -> Value {
            self.refresh_exit();
            let total = self.total_written.load(Ordering::Relaxed);
            let guard = self.buffer.lock().unwrap();
            let buffered_start = total.saturating_sub(guard.len() as u64);
            let from = offset.max(buffered_start).min(total);
            let skip = (from - buffered_start) as usize;
            let bytes: Vec<u8> = guard.iter().skip(skip).take(limit).copied().collect();
            let next = from + bytes.len() as u64;
            let mut value = json!({
                "ok": true,
                "session_id": self.id,
                "state": if self.exit_code.is_some() { "exited" } else { "running" },
                "data": String::from_utf8_lossy(&bytes),
                "offset": from,
                "next_offset": next,
                "total": total,
                "truncated": offset < buffered_start,
            });
            if let Some(code) = self.exit_code {
                value["exit_code"] = json!(code);
            }
            value
        }

        pub fn is_running(&mut self) -> bool {
            self.refresh_exit();
            self.exit_code.is_none()
        }

        pub fn write_input(&mut self, data: &str) -> std::io::Result<()> {
            self.master.write_all(data.as_bytes())?;
            self.master.flush()
        }

        pub fn resize(&mut self, cols: u16, rows: u16) -> std::io::Result<()> {
            use std::os::unix::io::AsRawFd;
            let winsize = libc::winsize {
                ws_row: rows.max(1),
                ws_col: cols.max(1),
                ws_xpixel: 0,
                ws_ypixel: 0,
            };
            let rc = unsafe { libc::ioctl(self.master.as_raw_fd(), libc::TIOCSWINSZ, &winsize) };
            if rc != 0 {
                return Err(std::io::Error::last_os_error());
            }
            self.cols = cols;
            self.rows = rows;
            Ok(())
        }

        pub fn signal(&mut self, name: &str) -> Result<(), String> {
            if !self.is_running() {
                return Err("pty_session_not_running".to_string());
            }
            let normalized = name.trim().to_ascii_lowercase();
            let normalized = normalized.strip_prefix("sig").unwrap_or(&normalized);
            let sig = match normalized {
                "int" => libc::SIGINT,
                "term" => libc::SIGTERM,
                "hup" => libc::SIGHUP,
                "kill" => libc::SIGKILL,
                _ => return Err("signal_unsupported".to_string()),
            };
            let rc = unsafe { libc::kill(self.child.id() as i32, sig) };
            if rc != 0 {
                return Err(std::io::Error::last_os_error().to_string());
            }
            Ok(())
        }

        pub fn kill(&mut self) {
            let _ = self.signal("hup");
            thread::sleep(Duration::from_millis(50));
            let _ = self.child.kill();
            let _ = self.child.wait();
            self.refresh_exit();
        }
    }
}

/// RFC 3339 UTC timestamp from unix milliseconds (Go time.Time JSON shape).
pub(crate) fn rfc3339_utc(ms: u128) -> String {
    let secs = (ms / 1000) as i64;
    let millis = (ms % 1000) as u32;
    let days = secs.div_euclid(86_400);
    let tod = secs.rem_euclid(86_400);
    // Civil-from-days (Howard Hinnant's algorithm), no date crate needed.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    format!(
        "{year:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{millis:03}Z",
        tod / 3600,
        (tod % 3600) / 60,
        tod % 60
    )
}

fn unix_ms() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

// ---------------------------------------------------------------- server

pub struct DaemonServer {
    target: DaemonTarget,
    host_provider: HostProvider,
    tokens: TokenStore,
    containers: crate::container_api::ContainerService,
    imessage: crate::daemon_ops::IMessageService,
    engine_cache: Mutex<Option<(Instant, Value)>>,
    processes: Mutex<HashMap<String, SupervisedProcess>>,
    #[cfg(unix)]
    pty_sessions: Mutex<HashMap<String, pty::PtySession>>,
    counter: AtomicU64,
    started_at_unix_ms: u128,
}

/// Go resolvePTYCwd parity: requested cwd, else home, else process cwd;
/// the result must be an existing directory, reported absolute.
#[cfg(unix)]
fn resolve_pty_cwd(requested: &str) -> Result<String, &'static str> {
    let mut candidate = requested.trim().to_string();
    if candidate.is_empty() {
        if let Ok(home) = std::env::var("HOME") {
            if std::path::Path::new(home.trim()).is_dir() {
                candidate = home.trim().to_string();
            }
        }
    }
    if candidate.is_empty() {
        candidate = std::env::current_dir()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default();
    }
    if candidate.is_empty() {
        return Err("terminal_cwd_unavailable");
    }
    let path = std::path::Path::new(&candidate);
    let absolute = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .map(|base| base.join(path))
            .unwrap_or_else(|_| path.to_path_buf())
    };
    match std::fs::metadata(&absolute) {
        Ok(meta) if meta.is_dir() => Ok(absolute.to_string_lossy().into_owned()),
        Ok(_) => Err("terminal_cwd_not_directory"),
        Err(_) => Err("terminal_cwd_unavailable"),
    }
}

/// Go shell resolution parity: $SHELL, else zsh, else bash on PATH.
#[cfg(unix)]
fn resolve_shell() -> Option<String> {
    let wanted = std::env::var("SHELL").unwrap_or_default();
    let wanted = if wanted.trim().is_empty() {
        "/bin/zsh"
    } else {
        wanted.trim()
    };
    let exists = |candidate: &str| std::path::Path::new(candidate).exists();
    if exists(wanted) {
        return Some(wanted.to_string());
    }
    for name in [wanted, "bash"] {
        if let Ok(path) = std::env::var("PATH") {
            for dir in path.split(':') {
                let candidate = format!("{dir}/{name}");
                if exists(&candidate) {
                    return Some(candidate);
                }
            }
        }
    }
    None
}

impl DaemonServer {
    pub fn new(target: DaemonTarget, host_provider: HostProvider, tokens: TokenStore) -> Self {
        let imessage_state = tokens
            .path()
            .parent()
            .map(|dir| dir.join("imessage.json"))
            .unwrap_or_else(|| PathBuf::from("imessage.json"));
        Self {
            target,
            host_provider,
            tokens,
            containers: crate::container_api::ContainerService::new(),
            imessage: crate::daemon_ops::IMessageService::new(imessage_state),
            engine_cache: Mutex::new(None),
            processes: Mutex::new(HashMap::new()),
            #[cfg(unix)]
            pty_sessions: Mutex::new(HashMap::new()),
            counter: AtomicU64::new(0),
            started_at_unix_ms: unix_ms(),
        }
    }

    #[cfg(test)]
    pub(crate) fn with_container_service(
        mut self,
        containers: crate::container_api::ContainerService,
    ) -> Self {
        self.containers = containers;
        self
    }

    fn next_id(&self, prefix: &str) -> String {
        format!(
            "{prefix}_{}_{}",
            std::process::id(),
            self.counter.fetch_add(1, Ordering::Relaxed)
        )
    }

    fn engine_probe_cached(&self, force: bool) -> Value {
        if !force {
            let cache = self.engine_cache.lock().unwrap();
            if let Some((at, value)) = cache.as_ref() {
                if at.elapsed() < Duration::from_secs(30) {
                    return value.clone();
                }
            }
        }
        let value = crate::daemon_ops::engine_probe();
        *self.engine_cache.lock().unwrap() = Some((Instant::now(), value.clone()));
        value
    }

    fn capabilities(&self) -> Value {
        use crate::runtime_operations as ops;
        // Advertise only operations this machine can serve right now:
        // container.* needs a ready substrate (Go advertisedOperations),
        // imessage.* needs macOS + osascript, git.* needs the git CLI.
        let mut operations: Vec<&str> = vec![
            ops::RUNTIME_HEALTH,
            ops::RUNTIME_VERIFY,
            "runtime.inspect",
            "hash.sha256",
            "engine.probe",
            "process.spawn",
            "process.status",
            "process.stop",
        ];
        #[cfg(unix)]
        operations.extend_from_slice(&[
            ops::TERMINAL_SESSIONS_LIST,
            ops::TERMINAL_SESSIONS_GET,
            ops::TERMINAL_SESSIONS_CREATE,
            ops::TERMINAL_SESSIONS_INPUT,
            ops::TERMINAL_SESSIONS_OUTPUT,
            ops::TERMINAL_SESSIONS_SIGNAL,
            ops::TERMINAL_SESSIONS_CLOSE,
            ops::PROCESS_LIST,
            ops::PROCESS_KILL,
        ]);
        let fs_operations: Vec<String> = crate::daemon_ops::FS_OPS
            .iter()
            .chain(std::iter::once(&"capabilities"))
            .map(|op| format!("filesystem.{op}"))
            .collect();
        operations.extend(fs_operations.iter().map(|op| op.as_str()));
        let container_caps = self.containers.capabilities();
        let container_ready = container_caps["container"] == json!(true);
        if container_ready {
            operations.extend_from_slice(crate::container_api::CONTAINER_OPS);
        }
        let imessage_available = self.imessage.available();
        if imessage_available {
            operations.extend_from_slice(&[
                "imessage.status",
                "imessage.send",
                "imessage.list",
                "imessage.inbound",
                "imessage.ack",
                "imessage.config",
            ]);
        }
        let git_ops = crate::git_native::available_operations();
        let git_ready = !git_ops.is_empty();
        operations.extend(git_ops);
        let engines = self.engine_probe_cached(false);
        let imessage_state = if imessage_available {
            let mut state = self.imessage.status();
            state["available"] = json!(true);
            state
        } else {
            json!({
                "available": false,
                "platform": std::env::consts::OS,
                "reason": "Messages.app automation is unavailable on this host",
            })
        };
        let mut caps = json!({
            "operations": operations,
            "exec": true,
            "process": true,
            "pty": cfg!(unix),
            "pty.sessions": cfg!(unix),
            "pty.io": cfg!(unix),
            "process.control": cfg!(unix),
            "filesystem": true,
            "git": git_ready,
            "docker": container_caps["container.docker"].clone(),
            "engines": engines,
            "imessage": imessage_available,
            "imessage_state": imessage_state,
            "hash": true,
            "inspect": true,
        });
        for (key, value) in container_caps {
            caps[key] = value;
        }
        caps
    }

    pub fn serve(self: Arc<Self>, listener: TcpListener) -> std::io::Result<()> {
        for stream in listener.incoming() {
            match stream {
                Ok(stream) => {
                    let server = Arc::clone(&self);
                    thread::spawn(move || server.handle_connection(stream));
                }
                Err(_) => continue,
            }
        }
        Ok(())
    }

    fn handle_connection(&self, mut stream: TcpStream) {
        let _ = stream.set_read_timeout(Some(Duration::from_secs(30)));
        let request = match read_request(&mut stream) {
            Some(request) => request,
            None => return,
        };
        let (status, body) = self.route(&request);
        let payload = body.to_string();
        let response = format!(
            "HTTP/1.1 {status} {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{payload}",
            reason_phrase(status),
            payload.len()
        );
        let _ = stream.write_all(response.as_bytes());
        let _ = stream.flush();
    }

    fn authorized(&self, request: &Request) -> bool {
        request
            .headers
            .get(TOKEN_HEADER)
            .map(|token| self.tokens.verify(token))
            .unwrap_or(false)
    }

    fn route(&self, request: &Request) -> (u16, Value) {
        let path = request.path.as_str();
        match (request.method.as_str(), path) {
            ("GET", "/health") => {
                let health = daemon_health(self.target, self.host_provider);
                (
                    200,
                    serde_json::to_value(health).unwrap_or(json!({"ok": true})),
                )
            }
            ("GET", "/v1/capabilities") => (
                200,
                json!({"schema": RUNTIME_SCHEMA, "capabilities": self.capabilities()}),
            ),
            ("GET", "/v1/runtime") => {
                let mut body = json!({
                    "schema": RUNTIME_SCHEMA,
                    "runtime": {
                        "implementation": "agentsamd",
                        "language": "rust",
                        "version": env!("CARGO_PKG_VERSION"),
                        "target": self.target.as_str(),
                    },
                    "system": {"os": std::env::consts::OS, "arch": std::env::consts::ARCH},
                    "capabilities": self.capabilities(),
                    "status": "online",
                });
                if self.authorized(request) {
                    body["process"] = json!({
                        "pid": std::process::id(),
                        "started_at_unix_ms": self.started_at_unix_ms,
                    });
                }
                (200, body)
            }
            _ if path.starts_with("/v1/") => {
                if !self.authorized(request) {
                    return error(401, "auth_required", "missing or invalid pairing token");
                }
                self.route_authorized(request)
            }
            _ => error(404, "not_found", "unknown route"),
        }
    }

    fn route_authorized(&self, request: &Request) -> (u16, Value) {
        let path = request.path.as_str();
        match (request.method.as_str(), path) {
            ("GET", "/v1/git/status" | "/v1/git/diff") => {
                let action = path.rsplit('/').next().unwrap_or("status");
                let mut input = json!({});
                for part in request.query.split('&') {
                    if let Some((key, value)) = part.split_once('=') {
                        if matches!(key, "cwd" | "path") {
                            let Some(decoded) = decode_query(value) else {
                                return error(400, "invalid_input", "invalid query encoding");
                            };
                            input[key] = json!(decoded);
                        }
                    }
                }
                match crate::git_native::invoke(&format!("git.{action}"), &input) {
                    Ok(result) => {
                        let mut body = json!({"ok":true});
                        body[action] = result;
                        (200, body)
                    }
                    Err(crate::git_native::GitError(status, code, message)) => (
                        status,
                        json!({"ok":false,"error":{"code":code,"message":message}}),
                    ),
                }
            }
            ("POST", "/v1/runtime/invoke") => {
                let envelope: Value = match serde_json::from_slice(&request.body) {
                    Ok(v) => v,
                    Err(_) => {
                        return (
                            400,
                            json!({"ok":false,"error":{"code":"invalid_request","message":"invalid operation envelope"}}),
                        )
                    }
                };
                let Some(operation) = envelope["operation"].as_str() else {
                    return (
                        400,
                        json!({"ok":false,"error":{"code":"invalid_request","message":"operation required"}}),
                    );
                };
                let default_input = json!({});
                let input = envelope.get("input").unwrap_or(&default_input).clone();
                match self.invoke_operation(operation, &input) {
                    Ok(result) => (
                        200,
                        json!({"ok":true,"operation":operation,"result":result}),
                    ),
                    Err(err) => (
                        err.status,
                        json!({"ok":false,"error":{"code":err.code,"message":err.message}}),
                    ),
                }
            }
            ("POST", "/v1/exec") => {
                let req: ExecRequest = match serde_json::from_slice(&request.body) {
                    Ok(req) => req,
                    Err(err) => return error(400, "input_invalid", &err.to_string()),
                };
                if req.command.trim().is_empty() {
                    return error(400, "input_invalid", "command is required");
                }
                (200, run_exec(&req))
            }
            ("POST", "/v1/process") => self.spawn_process(request),
            ("GET", "/v1/process") => {
                let mut guard = self.processes.lock().unwrap();
                let list: Vec<Value> = guard
                    .iter_mut()
                    .map(|(id, proc)| process_value(id, proc, false))
                    .collect();
                (200, json!({"ok": true, "processes": list}))
            }
            ("POST", "/v1/pty/sessions") => self.create_pty_session(request),
            ("GET", "/v1/pty/sessions") => self.list_pty_sessions(),
            ("GET" | "POST", "/v1/proc") => self.proc_route(request),
            _ if path.starts_with("/v1/fs/") => self.fs_route(request),
            _ if path.starts_with("/v1/imessage/") => self.imessage_route(request),
            _ => {
                if let Some(rest) = path.strip_prefix("/v1/process/") {
                    return self.process_action(request, rest);
                }
                if let Some(rest) = path.strip_prefix("/v1/pty/sessions/") {
                    return self.pty_action(request, rest);
                }
                error(404, "not_found", "unknown route")
            }
        }
    }

    /// Canonical operation dispatch (`POST /v1/runtime/invoke`), Python
    /// `DaemonState.invoke` parity: filesystem/process/engine/iMessage/
    /// container ops here, git.* (and unknown IDs, for its error shape) in
    /// `git_native`.
    fn invoke_operation(
        &self,
        operation: &str,
        input: &Value,
    ) -> Result<Value, crate::daemon_ops::OpError> {
        use crate::daemon_ops as ops;
        match operation {
            "runtime.health" => Ok(serde_json::to_value(daemon_health(
                self.target,
                self.host_provider,
            ))
            .unwrap_or(json!({"ok": true}))),
            "runtime.verify" => {
                let nonce = random_token()[..16].to_string();
                let receipt = run_exec(&ExecRequest {
                    command: "sh".to_string(),
                    args: vec![
                        "-c".to_string(),
                        "printf %s \"$1\"".to_string(),
                        "sh".to_string(),
                        nonce.clone(),
                    ],
                    timeout_ms: 8000,
                    ..ExecRequest::default()
                });
                let execution_ok = receipt["ok"] == json!(true)
                    && receipt["stdout"].as_str().unwrap_or_default().trim() == nonce;
                let observed_at = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|v| v.as_millis() as u64)
                    .map_err(|_| {
                        ops::op_err(
                            500,
                            "system_clock_invalid",
                            "System clock precedes Unix epoch",
                        )
                    })?;
                let mut execution = json!({
                    "ok": execution_ok,
                    "state": if execution_ok { "verified" } else { "failed" },
                    "exit_code": receipt["exit_code"].as_i64().filter(|n| *n >= 0),
                    "output_bytes": receipt["stdout"].as_str().unwrap_or_default().len(),
                    "challenge_bytes": nonce.len(),
                    "observed_at_unix_ms": observed_at,
                    "duration_ms": receipt["duration_ms"].clone(),
                });
                if !execution_ok {
                    execution["reason"] = if receipt["timed_out"] == json!(true) {
                        json!("exec_timeout")
                    } else if receipt["ok"] != json!(true) {
                        json!("exec_failed")
                    } else {
                        json!("exec_output_mismatch")
                    };
                }
                let connectivity = if input["skip_connectivity"] == json!(true) {
                    json!({"ok": false, "state": "skipped", "reason": "connectivity_not_requested", "observed_at_unix_ms": observed_at})
                } else {
                    let mut stage = verify_control_plane(
                        self.tokens
                            .path
                            .parent()
                            .unwrap_or(std::path::Path::new(".")),
                    );
                    stage["observed_at_unix_ms"] = json!(std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|v| v.as_millis() as u64)
                        .unwrap_or(observed_at));
                    stage
                };
                #[cfg(unix)]
                let ppid = Some(unsafe { libc::getppid() });
                #[cfg(not(unix))]
                let ppid: Option<i32> = None;
                let mut report = json!({
                    "schema": RUNTIME_SCHEMA,
                    "result_schema": "agentsam.runtime.verify.v1",
                    "ppid": ppid,
                    "unavailable": if ppid.is_some() { json!({}) } else { json!({"ppid": "runtime_capability_missing"}) },
                    "pid": std::process::id(),
                    "liveness": {"ok": true, "state": "responded", "observed_at_unix_ms": observed_at},
                    "authentication": {"ok": true, "state": "accepted", "observed_at_unix_ms": observed_at},
                    "execution": execution,
                    "connectivity": connectivity,
                    "ready_local": execution_ok,
                });
                for name in ["liveness", "authentication", "execution", "connectivity"] {
                    let stage = &mut report[name];
                    let reason = stage["reason"]
                        .as_str()
                        .unwrap_or("not_applicable")
                        .to_owned();
                    let mut missing = serde_json::Map::new();
                    for field in [
                        "duration_ms",
                        "exit_code",
                        "output_bytes",
                        "challenge_bytes",
                        "http_status",
                    ] {
                        if stage[field].is_null() {
                            stage[field] = serde_json::Value::Null;
                            missing.insert(field.to_owned(), json!(reason));
                        }
                    }
                    stage["unavailable"] = json!(missing);
                }
                Ok(report)
            }
            "runtime.inspect" | "inspect" => ops::inspect_invoke(input),
            "hash.sha256" | "hash" => ops::hash_invoke(input),
            "engine.probe" => Ok(self.engine_probe_cached(true)),
            "process.list" => ops::process_list(
                ops::int_clamp_or(input.get("limit"), 1, 5000, 500),
                input["q"].as_str().unwrap_or_default(),
            ),
            "process.kill" => ops::process_kill(input),
            "process.spawn" => self.process_spawn(input),
            "process.status" | "process.stop" => {
                let id = input["id"].as_str().unwrap_or_default();
                let mut guard = self.processes.lock().unwrap();
                let Some(proc) = guard.get_mut(id) else {
                    return Err(ops::op_err(404, "process_not_found", "process_not_found"));
                };
                if operation == "process.stop" {
                    let _ = proc.stop();
                }
                Ok(supervised_describe(id, proc))
            }
            "container.connect" => self.container_connect(input),
            _ if operation.starts_with("container.") => self.containers.invoke(operation, input),
            _ if operation.starts_with("filesystem.") => {
                ops::filesystem_invoke(&operation["filesystem.".len()..], input)
            }
            _ if operation.starts_with("imessage.") => {
                self.imessage.invoke(&operation["imessage.".len()..], input)
            }
            _ => crate::git_native::invoke(operation, input).map_err(
                |crate::git_native::GitError(status, code, message)| {
                    ops::op_err(status, code, message)
                },
            ),
        }
    }

    fn process_spawn(&self, input: &Value) -> Result<Value, crate::daemon_ops::OpError> {
        let mut argv: Vec<String> = match &input["command"] {
            Value::Array(parts) => parts
                .iter()
                .map(|part| part.as_str().unwrap_or_default().to_string())
                .collect(),
            Value::String(command) => vec![command.clone()],
            _ => vec![String::new()],
        };
        if let Some(args) = input["args"].as_array() {
            argv.extend(
                args.iter()
                    .map(|arg| arg.as_str().unwrap_or_default().to_string()),
            );
        }
        if argv.first().map(|c| c.is_empty()).unwrap_or(true) {
            return Err(crate::daemon_ops::op_err(
                400,
                "invalid_input",
                "command required",
            ));
        }
        let cwd = input["cwd"].as_str().filter(|s| !s.is_empty());
        let env: HashMap<String, String> = input["env"]
            .as_object()
            .map(|map| {
                map.iter()
                    .filter_map(|(k, v)| v.as_str().map(|v| (k.clone(), v.to_string())))
                    .collect()
            })
            .unwrap_or_default();
        let args: Vec<&str> = argv[1..].iter().map(|a| a.as_str()).collect();
        match SupervisedProcess::spawn_with_env(&argv[0], &args, cwd, &env) {
            Ok(mut proc) => {
                let id = self.next_id("proc");
                let value = supervised_describe(&id, &mut proc);
                self.processes.lock().unwrap().insert(id, proc);
                Ok(value)
            }
            Err(err) => Err(crate::daemon_ops::op_err(
                500,
                "spawn_failed",
                err.to_string(),
            )),
        }
    }

    /// container.connect: a PTY session running the substrate's exec shell
    /// (`container exec -it <id> <shell>` / `docker exec -it ...`), Go
    /// `container.connect` parity including the attach path.
    #[cfg(unix)]
    fn container_connect(&self, input: &Value) -> Result<Value, crate::daemon_ops::OpError> {
        let (argv, container, cwd, cols, rows) = self.containers.connect_plan(input)?;
        let cwd =
            resolve_pty_cwd(&cwd).map_err(|code| crate::daemon_ops::op_err(400, code, code))?;
        let id = format!("pty_{}", &random_token()[..32]);
        let cols = if (1..=500).contains(&cols) {
            cols as u16
        } else {
            80
        };
        let rows = if (1..=300).contains(&rows) {
            rows as u16
        } else {
            24
        };
        let args: Vec<String> = argv[1..].to_vec();
        match pty::PtySession::spawn(id.clone(), &argv[0], &args, &cwd, cols, rows) {
            Ok(mut session) => {
                let value = session.describe();
                self.pty_sessions
                    .lock()
                    .unwrap()
                    .insert(id.clone(), session);
                Ok(json!({
                    "session": value,
                    "container": container,
                    "attach": format!("/v1/pty/sessions/{id}"),
                }))
            }
            Err(err) => Err(crate::daemon_ops::op_err(
                502,
                "container_connect_failed",
                err.to_string(),
            )),
        }
    }

    #[cfg(not(unix))]
    fn container_connect(&self, input: &Value) -> Result<Value, crate::daemon_ops::OpError> {
        // Validate provider/container/state first, as Go does, then report
        // the missing terminal layer.
        let _ = self.containers.connect_plan(input)?;
        Err(crate::daemon_ops::op_err(
            503,
            "terminal_unavailable",
            "terminal sessions are not available",
        ))
    }

    fn fs_route(&self, request: &Request) -> (u16, Value) {
        let op = request.path.rsplit('/').next().unwrap_or_default();
        let expected = match op {
            "write" => "PUT",
            "create" | "rename" | "mkdir" => "POST",
            "patch" => "PATCH",
            "remove" => "DELETE",
            _ => "GET",
        };
        if request.method != expected {
            return error(405, "method_not_allowed", "method_not_allowed");
        }
        let data = if request.method == "GET" {
            query_object(&request.query)
        } else {
            match body_object(request) {
                Some(data) => data,
                None => return error(400, "input_invalid", "input_invalid"),
            }
        };
        match crate::daemon_ops::filesystem_invoke(op, &data) {
            Ok(result) => (
                if matches!(op, "create" | "mkdir") {
                    201
                } else {
                    200
                },
                result,
            ),
            Err(err) => (
                err.status,
                json!({"ok": false, "error": {"code": err.code, "message": err.message}}),
            ),
        }
    }

    fn imessage_route(&self, request: &Request) -> (u16, Value) {
        let op = request.path.rsplit('/').next().unwrap_or_default();
        let methods: &[&str] = match op {
            "status" | "inbound" | "list" => &["GET"],
            "send" | "ack" => &["POST"],
            "config" => &["GET", "PUT"],
            _ => &[],
        };
        if !methods.contains(&request.method.as_str()) {
            return error(404, "not_found", "not_found");
        }
        let data = if request.method == "GET" {
            query_object(&request.query)
        } else {
            match body_object(request) {
                Some(data) => data,
                None => return error(400, "input_invalid", "input_invalid"),
            }
        };
        match self.imessage.invoke(op, &data) {
            Ok(result) => (200, result),
            Err(err) => error(err.status, &err.code, &err.message),
        }
    }

    fn proc_route(&self, request: &Request) -> (u16, Value) {
        use crate::daemon_ops as ops;
        let result = if request.method == "GET" {
            let query = query_object(&request.query);
            ops::process_list(
                ops::int_clamp_or(query.get("limit"), 1, 2000, 200),
                query["q"].as_str().unwrap_or_default(),
            )
        } else {
            match body_object(request) {
                Some(data) => ops::process_kill(&data),
                None => return error(400, "input_invalid", "input_invalid"),
            }
        };
        match result {
            Ok(mut value) => {
                value["ok"] = json!(true);
                (200, value)
            }
            Err(err) => error(err.status, &err.code, &err.message),
        }
    }

    fn spawn_process(&self, request: &Request) -> (u16, Value) {
        let req: ExecRequest = match serde_json::from_slice(&request.body) {
            Ok(req) => req,
            Err(err) => return error(400, "input_invalid", &err.to_string()),
        };
        if req.command.trim().is_empty() {
            return error(400, "input_invalid", "command is required");
        }
        let args: Vec<&str> = req.args.iter().map(|a| a.as_str()).collect();
        let cwd = if req.cwd.trim().is_empty() {
            None
        } else {
            Some(req.cwd.as_str())
        };
        match SupervisedProcess::spawn_with_env(&req.command, &args, cwd, &req.env) {
            Ok(proc) => {
                let id = self.next_id("proc");
                let mut guard = self.processes.lock().unwrap();
                let value = json!({"ok": true, "id": id, "pid": proc.pid, "running": true});
                guard.insert(id, proc);
                (201, value)
            }
            Err(err) => error(500, "spawn_failed", &err.to_string()),
        }
    }

    fn process_action(&self, request: &Request, rest: &str) -> (u16, Value) {
        let mut parts = rest.splitn(2, '/');
        let id = parts.next().unwrap_or_default();
        let action = parts.next().unwrap_or_default();
        let mut guard = self.processes.lock().unwrap();
        let Some(proc) = guard.get_mut(id) else {
            return error(404, "process_not_found", "no such supervised process");
        };
        match (request.method.as_str(), action) {
            ("GET", "") => (200, process_value(id, proc, true)),
            ("POST", "input") => {
                #[derive(Deserialize)]
                struct Input {
                    data: String,
                    #[serde(default)]
                    enter: bool,
                }
                let input: Input = match serde_json::from_slice(&request.body) {
                    Ok(input) => input,
                    Err(err) => return error(400, "input_invalid", &err.to_string()),
                };
                let mut data = input.data;
                if input.enter {
                    data.push('\n');
                }
                match proc.write_stdin(data.as_bytes()) {
                    Ok(()) => (200, json!({"ok": true})),
                    Err(err) => error(500, "input_failed", &err.to_string()),
                }
            }
            ("DELETE", "") => {
                let _ = proc.kill();
                let _ = proc.wait();
                (200, process_value(id, proc, true))
            }
            _ => error(404, "not_found", "unknown process action"),
        }
    }

    #[cfg(unix)]
    fn create_pty_session(&self, request: &Request) -> (u16, Value) {
        // Canonical create input is {cwd, cols, rows} only. Unknown fields
        // (including command/shell) are ignored exactly as Go's JSON decoder
        // ignores them: a create request can never name an arbitrary command.
        #[derive(Deserialize, Default)]
        struct Create {
            #[serde(default)]
            cwd: String,
            #[serde(default)]
            cols: i64,
            #[serde(default)]
            rows: i64,
        }
        let req: Create = if request.body.is_empty() {
            Create::default()
        } else {
            match serde_json::from_slice(&request.body) {
                Ok(req) => req,
                Err(_) => return error(400, "input_invalid", "input_invalid"),
            }
        };
        let cwd = match resolve_pty_cwd(&req.cwd) {
            Ok(cwd) => cwd,
            Err(code) => return error(400, code, code),
        };
        let shell = match resolve_shell() {
            Some(shell) => shell,
            None => {
                return error(
                    400,
                    "terminal_shell_unavailable",
                    "terminal_shell_unavailable",
                )
            }
        };
        let id = format!("pty_{}", random_token()[..32].to_string());
        let cols = if (1..=500).contains(&req.cols) {
            req.cols as u16
        } else {
            80
        };
        let rows = if (1..=300).contains(&req.rows) {
            req.rows as u16
        } else {
            24
        };
        match pty::PtySession::spawn(id.clone(), &shell, &[], &cwd, cols, rows) {
            Ok(mut session) => {
                let value = session.describe();
                self.pty_sessions.lock().unwrap().insert(id, session);
                (201, json!({"ok": true, "session": value}))
            }
            Err(err) => error(500, "pty_spawn_failed", &err.to_string()),
        }
    }

    #[cfg(not(unix))]
    fn create_pty_session(&self, _request: &Request) -> (u16, Value) {
        error(
            501,
            "capability_unavailable",
            "pty.sessions is not available on this platform",
        )
    }

    #[cfg(unix)]
    fn list_pty_sessions(&self) -> (u16, Value) {
        let mut guard = self.pty_sessions.lock().unwrap();
        let list: Vec<Value> = guard.values_mut().map(|s| s.describe()).collect();
        (200, json!({"ok": true, "sessions": list}))
    }

    #[cfg(not(unix))]
    fn list_pty_sessions(&self) -> (u16, Value) {
        (200, json!({"ok": true, "sessions": []}))
    }

    #[cfg(unix)]
    fn pty_action(&self, request: &Request, rest: &str) -> (u16, Value) {
        let mut parts = rest.splitn(2, '/');
        let id = parts.next().unwrap_or_default().to_string();
        let action = parts.next().unwrap_or_default().to_string();
        if action.is_empty() && request.method == "DELETE" {
            // Canonical close: the session is removed, not kept as exited.
            // A later GET answers 404 pty_session_not_found, which is how the
            // Worker distinguishes user_closed from daemon_restarted.
            let removed = self.pty_sessions.lock().unwrap().remove(&id);
            return match removed {
                Some(mut session) => {
                    session.kill();
                    (200, json!({"ok": true, "closed": true, "session_id": id}))
                }
                None => error(404, "pty_session_not_found", "pty_session_not_found"),
            };
        }
        let mut guard = self.pty_sessions.lock().unwrap();
        let Some(session) = guard.get_mut(&id) else {
            return error(404, "pty_session_not_found", "pty_session_not_found");
        };
        match (request.method.as_str(), action.as_str()) {
            ("GET", "") => (200, json!({"ok": true, "session": session.describe()})),
            ("GET", "output") => {
                let query_value = |key: &str| {
                    request
                        .query
                        .split('&')
                        .find_map(|pair| pair.strip_prefix(&format!("{key}=")))
                        .map(|v| v.to_string())
                };
                let offset = match query_value("offset") {
                    None => 0,
                    Some(raw) => match raw.parse::<u64>() {
                        Ok(value) => value,
                        Err(_) => return error(400, "offset_invalid", "offset_invalid"),
                    },
                };
                let mut limit = query_value("limit")
                    .and_then(|v| v.parse::<usize>().ok())
                    .filter(|v| *v >= 1)
                    .unwrap_or(16_000);
                if limit > 64_000 {
                    limit = 64_000;
                }
                (200, session.output_from(offset, limit))
            }
            ("POST", "input") => {
                #[derive(Deserialize)]
                struct Input {
                    data: String,
                    #[serde(default)]
                    enter: bool,
                }
                let input: Input = match serde_json::from_slice(&request.body) {
                    Ok(input) => input,
                    Err(_) => return error(400, "input_invalid", "input_invalid"),
                };
                if input.data.len() > 64 * 1024 {
                    return error(400, "input_invalid", "input_invalid");
                }
                if !session.is_running() {
                    return (
                        409,
                        json!({"ok": false, "error": "pty_session_not_running", "state": "exited"}),
                    );
                }
                let mut data = input.data;
                if input.enter {
                    data.push('\n');
                }
                let written = data.len();
                match session.write_input(&data) {
                    Ok(()) => (
                        200,
                        json!({"ok": true, "session_id": id, "written": written}),
                    ),
                    Err(err) => error(500, "input_failed", &err.to_string()),
                }
            }
            ("POST", "resize") => {
                #[derive(Deserialize)]
                struct Resize {
                    cols: i64,
                    rows: i64,
                }
                let resize: Resize = match serde_json::from_slice(&request.body) {
                    Ok(resize) => resize,
                    Err(_) => return error(400, "input_invalid", "input_invalid"),
                };
                let cols = if (1..=500).contains(&resize.cols) {
                    resize.cols as u16
                } else {
                    80
                };
                let rows = if (1..=300).contains(&resize.rows) {
                    resize.rows as u16
                } else {
                    24
                };
                match session.resize(cols, rows) {
                    Ok(()) => (
                        200,
                        json!({"ok": true, "session_id": id, "cols": cols, "rows": rows}),
                    ),
                    Err(err) => error(500, "resize_failed", &err.to_string()),
                }
            }
            ("POST", "signal") => {
                #[derive(Deserialize)]
                struct Signal {
                    signal: String,
                }
                let signal: Signal = match serde_json::from_slice(&request.body) {
                    Ok(signal) => signal,
                    Err(_) => return error(400, "input_invalid", "input_invalid"),
                };
                if signal.signal.trim().is_empty() {
                    return error(400, "input_invalid", "input_invalid");
                }
                match session.signal(&signal.signal) {
                    Ok(()) => (
                        200,
                        json!({"ok": true, "session_id": id, "signal": signal.signal.to_ascii_lowercase()}),
                    ),
                    Err(code) if code == "pty_session_not_running" => {
                        (409, json!({"ok": false, "error": code, "state": "exited"}))
                    }
                    Err(code) => error(400, &code, &code),
                }
            }
            _ => error(
                404,
                "pty_session_action_unknown",
                "pty_session_action_unknown",
            ),
        }
    }

    #[cfg(not(unix))]
    fn pty_action(&self, _request: &Request, _rest: &str) -> (u16, Value) {
        error(
            501,
            "capability_unavailable",
            "pty.sessions is not available on this platform",
        )
    }
}

/// Python supervised-process describe shape for process.spawn/status/stop.
fn supervised_describe(id: &str, proc: &mut SupervisedProcess) -> Value {
    let status = proc.status();
    let output = String::from_utf8_lossy(&proc.output_snapshot()).into_owned();
    let lines: Vec<&str> = output.lines().collect();
    let tail: Vec<&str> = lines[lines.len().saturating_sub(100)..].to_vec();
    json!({
        "id": id,
        "pid": status.pid,
        "command": proc.command,
        "state": if status.running { "running" } else { "exited" },
        "exit_code": status.exit_code,
        "created_at": rfc3339_utc(proc.started_at_unix_ms()),
        "output_tail": tail,
    })
}

fn query_object(query: &str) -> Value {
    let mut map = serde_json::Map::new();
    for pair in query.split('&').filter(|pair| !pair.is_empty()) {
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        if let (Some(key), Some(value)) = (decode_query(key), decode_query(value)) {
            map.insert(key, json!(value));
        }
    }
    Value::Object(map)
}

/// JSON object body; `None` on empty/invalid (Python `_body` parity, so a
/// bodyless mutation can never default its way into acting on home).
fn body_object(request: &Request) -> Option<Value> {
    if request.body.is_empty() {
        return None;
    }
    match serde_json::from_slice::<Value>(&request.body) {
        Ok(value @ Value::Object(_)) => Some(value),
        _ => None,
    }
}

fn process_value(id: &str, proc: &mut SupervisedProcess, with_output: bool) -> Value {
    let status = proc.status();
    let mut value = json!({
        "ok": true,
        "id": id,
        "pid": status.pid,
        "running": status.running,
        "exit_code": status.exit_code,
        "started_at_unix_ms": status.started_at_unix_ms,
        "output_bytes_buffered": status.output_bytes_buffered,
    });
    if with_output {
        value["output"] = json!(String::from_utf8_lossy(&proc.output_snapshot()));
    }
    value
}

fn error(status: u16, code: &str, message: &str) -> (u16, Value) {
    (
        status,
        json!({"ok": false, "error": code, "message": message}),
    )
}

fn decode_query(value: &str) -> Option<String> {
    let bytes = value.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => out.push(b' '),
            b'%' => {
                let a = (*bytes.get(i + 1)? as char).to_digit(16)?;
                let b = (*bytes.get(i + 2)? as char).to_digit(16)?;
                out.push((a * 16 + b) as u8);
                i += 2;
            }
            b => out.push(b),
        }
        i += 1;
    }
    String::from_utf8(out).ok()
}

fn reason_phrase(status: u16) -> &'static str {
    match status {
        200 => "OK",
        201 => "Created",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        413 => "Payload Too Large",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        504 => "Gateway Timeout",
        404 => "Not Found",
        405 => "Method Not Allowed",
        409 => "Conflict",
        500 => "Internal Server Error",
        501 => "Not Implemented",
        _ => "Unknown",
    }
}

struct Request {
    method: String,
    path: String,
    query: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

fn read_request(stream: &mut TcpStream) -> Option<Request> {
    let mut raw = Vec::new();
    let mut buf = [0u8; 8192];
    let header_end = loop {
        if let Some(pos) = find_subslice(&raw, b"\r\n\r\n") {
            break pos + 4;
        }
        if raw.len() > MAX_HEADER_BYTES {
            return None;
        }
        match stream.read(&mut buf) {
            Ok(0) | Err(_) => return None,
            Ok(n) => raw.extend_from_slice(&buf[..n]),
        }
    };
    let header_text = String::from_utf8_lossy(&raw[..header_end]).into_owned();
    let mut lines = header_text.lines();
    let request_line = lines.next()?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next()?.to_string();
    let target = parts.next()?.to_string();
    let (path, query) = match target.split_once('?') {
        Some((path, query)) => (path.to_string(), query.to_string()),
        None => (target, String::new()),
    };
    let mut headers = HashMap::new();
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            headers.insert(name.trim().to_ascii_lowercase(), value.trim().to_string());
        }
    }
    let content_length: usize = headers
        .get("content-length")
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    if content_length > MAX_BODY_BYTES {
        return None;
    }
    let mut body = raw[header_end..].to_vec();
    while body.len() < content_length {
        match stream.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => body.extend_from_slice(&buf[..n]),
        }
    }
    body.truncate(content_length);
    Some(Request {
        method,
        path,
        query,
        headers,
        body,
    })
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

/// Bind and serve forever. Returns the bound address via `on_listen` first
/// so callers/tests can learn an ephemeral port.
pub fn serve_daemon(
    listen: &str,
    target: DaemonTarget,
    host_provider: HostProvider,
    tokens: TokenStore,
) -> std::io::Result<()> {
    let listener = TcpListener::bind(listen)?;
    let server = Arc::new(DaemonServer::new(target, host_provider, tokens));
    server.serve(listener)
}

pub fn health_capabilities() -> Vec<&'static str> {
    served_capabilities()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_server() -> (String, String) {
        let dir = std::env::temp_dir().join(format!(
            "agentsam-rust-daemon-test-{}-{}",
            std::process::id(),
            TOKEN_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let tokens = TokenStore::load_or_create_at(dir.join("agentsamd.token")).unwrap();
        let token = tokens.current();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        let server = Arc::new(DaemonServer::new(
            DaemonTarget::Local,
            HostProvider::Local,
            tokens,
        ));
        thread::spawn(move || {
            let _ = server.serve(listener);
        });
        (addr, token)
    }

    fn http(addr: &str, method: &str, path: &str, token: Option<&str>, body: &str) -> (u16, Value) {
        let mut stream = TcpStream::connect(addr).unwrap();
        let auth = token
            .map(|t| format!("X-Agentsamd-Token: {t}\r\n"))
            .unwrap_or_default();
        let request = format!(
            "{method} {path} HTTP/1.1\r\nHost: localhost\r\n{auth}Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        stream.write_all(request.as_bytes()).unwrap();
        let mut response = String::new();
        stream.read_to_string(&mut response).unwrap();
        let status: u16 = response
            .split_whitespace()
            .nth(1)
            .and_then(|s| s.parse().ok())
            .unwrap_or(0);
        let payload = response.split("\r\n\r\n").nth(1).unwrap_or("{}");
        (status, serde_json::from_str(payload).unwrap_or(json!({})))
    }

    #[test]
    fn control_plane_probe_requires_exact_attestation() {
        use std::io::{Read, Write};
        for (status, body, expected_state) in [
            (
                200,
                r#"{"ok":true,"verified":true,"connectionId":"conn_test"}"#,
                "valid",
            ),
            (
                200,
                r#"{"ok":true,"verified":true,"connectionId":"conn_other"}"#,
                "unverified",
            ),
            (200, r#"{"ok":true}"#, "unverified"),
            (401, r#"{}"#, "rejected"),
            (302, r#"{}"#, "unverified"),
        ] {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let addr = listener.local_addr().unwrap();
            let server = std::thread::spawn(move || {
                let (mut conn, _) = listener.accept().unwrap();
                conn.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
                let mut raw = Vec::new();
                while !raw.windows(4).any(|v| v == b"\r\n\r\n") {
                    let mut bytes = [0u8; 1024];
                    let n = conn.read(&mut bytes).unwrap();
                    if n == 0 {
                        break;
                    }
                    raw.extend_from_slice(&bytes[..n]);
                }
                let request = String::from_utf8_lossy(&raw).to_lowercase();
                assert!(request.starts_with("post /api/machines/report"));
                assert!(request.contains("authorization: bearer fixture-token"));
                write!(conn,"HTTP/1.1 {status} Test\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).unwrap();
            });
            let dir = tempfile::tempdir().unwrap();
            std::fs::write(dir.path().join("machine.json"),json!({"server":format!("http://{addr}"),"credential":"fixture-token","connectionId":"conn_test"}).to_string()).unwrap();
            let stage = verify_control_plane(dir.path());
            server.join().unwrap();
            assert_eq!(stage["state"], expected_state, "{stage}");
            assert_eq!(stage["ok"], expected_state == "valid");
            assert_eq!(stage["http_status"], status);
        }
    }

    #[test]
    fn health_is_public_and_truthful() {
        let (addr, _token) = test_server();
        let (status, body) = http(&addr, "GET", "/health", None, "");
        assert_eq!(status, 200);
        assert_eq!(body["language"], "rust");
        let caps: Vec<&str> = body["capabilities"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert!(caps.contains(&"exec"));
        assert!(caps.contains(&"process"));
        assert!(caps.contains(&"filesystem"));
        assert!(caps.contains(&"hash"));
        assert!(caps.contains(&"inspect"));
        assert!(caps.contains(&"engines"));
        #[cfg(unix)]
        assert!(caps.contains(&"pty.sessions"));
        let (status, body) = http(&addr, "GET", "/v1/capabilities", None, "");
        assert_eq!(status, 200);
        assert_eq!(body["capabilities"]["filesystem"], true);
        assert_eq!(body["capabilities"]["hash"], true);
        assert_eq!(body["capabilities"]["inspect"], true);
        // docker/container/imessage are probed, not hardcoded: the flag,
        // the provider states and the operations list must agree.
        assert!(body["capabilities"]["docker"].is_boolean());
        assert!(body["capabilities"]["container"].is_boolean());
        assert!(body["capabilities"]["container.providers"].is_object());
        assert!(body["capabilities"]["engines"]["engines"].is_object());
        assert!(body["capabilities"]["imessage_state"].is_object());
        let operations = body["capabilities"]["operations"].as_array().unwrap();
        assert!(operations.contains(&json!("runtime.health")));
        assert!(operations.contains(&json!("engine.probe")));
        assert!(operations.contains(&json!("filesystem.read")));
        assert!(operations.contains(&json!("filesystem.write")));
        assert_eq!(
            operations.contains(&json!("container.list")),
            body["capabilities"]["container"] == json!(true)
        );
        assert_eq!(
            operations.contains(&json!("imessage.send")),
            body["capabilities"]["imessage"] == json!(true)
        );
        #[cfg(unix)]
        {
            assert_eq!(body["capabilities"]["process.control"], true);
            assert!(operations.contains(&json!("process.kill")));
            assert!(operations.contains(&json!("process.list")));
        }
        #[cfg(unix)]
        assert!(operations.contains(&json!("terminal.sessions.create")));
        #[cfg(not(unix))]
        assert!(!operations.contains(&json!("terminal.sessions.create")));
    }

    #[test]
    fn exec_requires_token_and_runs() {
        let (addr, token) = test_server();
        let (status, _) = http(
            &addr,
            "POST",
            "/v1/exec",
            None,
            r#"{"command":"sh","args":["-c","printf hello"]}"#,
        );
        assert_eq!(status, 401);
        let (status, _) = http(
            &addr,
            "POST",
            "/v1/exec",
            Some("deadbeef"),
            r#"{"command":"sh","args":["-c","printf hello"]}"#,
        );
        assert_eq!(status, 401);
        let (status, body) = http(
            &addr,
            "POST",
            "/v1/exec",
            Some(&token),
            r#"{"command":"sh","args":["-c","printf hello"]}"#,
        );
        assert_eq!(status, 200);
        assert_eq!(body["ok"], true);
        assert_eq!(body["stdout"], "hello");
        assert_eq!(body["exit_code"], 0);
    }

    #[test]
    fn exec_timeout_kills() {
        let (addr, token) = test_server();
        let (status, body) = http(
            &addr,
            "POST",
            "/v1/exec",
            Some(&token),
            r#"{"command":"sh","args":["-c","sleep 5"],"timeout_ms":100}"#,
        );
        assert_eq!(status, 200);
        assert_eq!(body["timed_out"], true);
        assert_eq!(body["ok"], false);
    }

    #[cfg(unix)]
    #[test]
    fn exec_timeout_kills_ordinary_descendants() {
        let dir = tempfile::tempdir().unwrap();
        let marker = dir.path().join("leaked");
        let result = run_exec(&ExecRequest {
            command: "/bin/sh".into(),
            args: vec![
                "-c".into(),
                r#"(sleep 2; printf leaked > "$1") & printf ready; wait"#.into(),
                "sh".into(),
                marker.to_string_lossy().into_owned(),
            ],
            timeout_ms: 500,
            ..Default::default()
        });
        assert_eq!(result["ok"], false, "{result}");
        assert_eq!(result["timed_out"], true, "{result}");
        assert_eq!(result["stdout"], "ready", "descendant was not scheduled");
        assert!(result["duration_ms"].as_u64().unwrap() < 1500, "{result}");
        thread::sleep(Duration::from_millis(2100));
        assert!(!marker.exists(), "descendant survived timeout");
    }

    #[cfg(unix)]
    #[test]
    fn exec_bounds_inherited_pipes_after_leader_exit() {
        let result = run_exec(&ExecRequest {
            command: "/bin/sh".into(),
            args: vec!["-c".into(), "printf partial; sleep 4 & exit 0".into()],
            timeout_ms: 10_000,
            ..Default::default()
        });
        assert_eq!(result["ok"], false, "{result}");
        assert_eq!(result["timed_out"], false, "{result}");
        assert_eq!(result["stdout"], "partial");
        assert!(result["duration_ms"].as_u64().unwrap() < 3500, "{result}");
    }

    #[cfg(unix)]
    #[test]
    fn exec_drains_both_streams_without_unbounded_capture() {
        let result = run_exec(&ExecRequest {
            command: "/bin/sh".into(),
            args: vec![
                "-c".into(),
                "head -c 524288 /dev/zero; head -c 524288 /dev/zero >&2".into(),
            ],
            timeout_ms: 10_000,
            ..Default::default()
        });
        assert_eq!(result["ok"], true, "{result}");
        assert_eq!(result["stdout"].as_str().unwrap().len(), EXEC_OUTPUT_CAP);
        assert_eq!(result["stderr"].as_str().unwrap().len(), EXEC_OUTPUT_CAP);
    }

    #[test]
    fn supervised_process_lifecycle() {
        let (addr, token) = test_server();
        let (status, body) = http(
            &addr,
            "POST",
            "/v1/process",
            Some(&token),
            r#"{"command":"sh","args":["-c","printf proc-out"]}"#,
        );
        assert_eq!(status, 201);
        let id = body["id"].as_str().unwrap().to_string();
        assert!(body["pid"].as_u64().unwrap() > 0);
        let mut output = String::new();
        for _ in 0..100 {
            let (status, body) = http(&addr, "GET", &format!("/v1/process/{id}"), Some(&token), "");
            assert_eq!(status, 200);
            output = body["output"].as_str().unwrap_or_default().to_string();
            if output == "proc-out" && body["running"] == false {
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(output, "proc-out");
        let (status, _) = http(&addr, "GET", "/v1/process/nope", Some(&token), "");
        assert_eq!(status, 404);
    }

    #[cfg(unix)]
    #[test]
    fn pty_session_input_output_resize_delete() {
        let (addr, token) = test_server();
        let (status, body) = http(
            &addr,
            "POST",
            "/v1/pty/sessions",
            Some(&token),
            r#"{"cwd":"/tmp","cols":80,"rows":24,"command":"/bin/false"}"#,
        );
        assert_eq!(status, 201, "{body}");
        let id = body["session"]["id"].as_str().unwrap().to_string();
        assert!(body["session"]["pid"].as_u64().unwrap() > 0);
        assert!(id.starts_with("pty_") && id.len() == 36, "id was {id}");
        assert_eq!(body["session"]["state"], "running");
        assert_eq!(body["session"]["cwd"], "/tmp");
        assert_eq!(body["session"]["cols"], 80);
        assert_eq!(body["session"]["rows"], 24);
        assert!(body["session"]["created_at"]
            .as_str()
            .unwrap()
            .ends_with('Z'));
        assert!(body["session"].get("exit_code").is_none());
        let (status, _) = http(
            &addr,
            "POST",
            &format!("/v1/pty/sessions/{id}/resize"),
            Some(&token),
            r#"{"cols":120,"rows":40}"#,
        );
        assert_eq!(status, 200);
        let (status, _) = http(
            &addr,
            "POST",
            &format!("/v1/pty/sessions/{id}/input"),
            Some(&token),
            r#"{"data":"printf pty-hello","enter":true}"#,
        );
        assert_eq!(status, 200);
        let mut seen = String::new();
        for _ in 0..150 {
            let (status, body) = http(
                &addr,
                "GET",
                &format!("/v1/pty/sessions/{id}/output?offset=0"),
                Some(&token),
                "",
            );
            assert_eq!(status, 200);
            seen = body["data"].as_str().unwrap_or_default().to_string();
            if seen.contains("pty-hello") {
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
        assert!(seen.contains("pty-hello"), "pty output was {seen:?}");
        let (status, body) = http(
            &addr,
            "DELETE",
            &format!("/v1/pty/sessions/{id}"),
            Some(&token),
            "",
        );
        assert_eq!(status, 200);
        assert_eq!(body["closed"], true);
        assert_eq!(body["session_id"], id);
        // Closed means gone: the Worker reads this 404 as daemon_restarted
        // only when it did not close the session itself.
        let (status, body) = http(
            &addr,
            "GET",
            &format!("/v1/pty/sessions/{id}"),
            Some(&token),
            "",
        );
        assert_eq!(status, 404);
        assert_eq!(body["error"], "pty_session_not_found");
    }

    fn invoke_op(addr: &str, token: &str, operation: &str, input: Value) -> (u16, Value) {
        let body = json!({"operation": operation, "input": input}).to_string();
        http(addr, "POST", "/v1/runtime/invoke", Some(token), &body)
    }

    #[test]
    fn filesystem_and_process_ops_over_http_and_invoke() {
        let (addr, token) = test_server();
        let dir = std::env::temp_dir().join(format!(
            "agentsam-rust-http-fs-{}-{}",
            std::process::id(),
            TOKEN_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let base = dir.to_string_lossy().into_owned();
        // invoke: create/read/list/search/hash
        let (status, body) = invoke_op(
            &addr,
            &token,
            "filesystem.create",
            json!({"base": base, "path": "note.txt", "content": "parity check"}),
        );
        assert_eq!(status, 200, "{body}");
        assert_eq!(body["result"]["created"], true);
        let (status, body) = invoke_op(
            &addr,
            &token,
            "filesystem.read",
            json!({"base": base, "path": "note.txt"}),
        );
        assert_eq!(status, 200);
        assert_eq!(body["result"]["content"], "parity check");
        let (status, body) = invoke_op(&addr, &token, "hash.sha256", json!({"text": "parity"}));
        assert_eq!(status, 200);
        assert_eq!(body["result"]["algorithm"], "sha256");
        // /v1/fs routes with method discipline
        let path = dir.join("note.txt").to_string_lossy().into_owned();
        let encoded = path.replace('/', "%2F");
        let (status, body) = http(
            &addr,
            "GET",
            &format!("/v1/fs/read?path={encoded}"),
            Some(&token),
            "",
        );
        assert_eq!(status, 200, "{body}");
        assert_eq!(body["content"], "parity check");
        let (status, _) = http(
            &addr,
            "GET",
            &format!("/v1/fs/write?path={encoded}"),
            Some(&token),
            "",
        );
        assert_eq!(status, 405);
        let (status, body) = http(
            &addr,
            "PUT",
            "/v1/fs/write",
            Some(&token),
            &json!({"path": path, "content": "rewritten", "overwrite": true}).to_string(),
        );
        assert_eq!(status, 200, "{body}");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "rewritten");
        // bodyless mutation refused, never defaults to home
        let (status, _) = http(&addr, "DELETE", "/v1/fs/remove", Some(&token), "");
        assert_eq!(status, 400);
        // process ops: list contains us, kill guards, spawn/status/stop
        #[cfg(unix)]
        {
            // The HTTP route caps valid limits at 2000; 5000 falls back to 200.
            // Query the test executable so this assertion works on busy machines.
            let exe = std::env::current_exe().unwrap();
            let name = exe.file_name().unwrap().to_string_lossy();
            let (status, body) = http(
                &addr,
                "GET",
                &format!("/v1/proc?limit=2000&q={name}"),
                Some(&token),
                "",
            );
            assert_eq!(status, 200, "{body}");
            assert!(body["processes"]
                .as_array()
                .unwrap()
                .iter()
                .any(|p| p["pid"].as_u64() == Some(std::process::id() as u64)));
            let (status, body) = http(&addr, "GET", "/v1/proc?limit=5000", Some(&token), "");
            assert_eq!(status, 200, "{body}");
            assert!(body["count"].as_u64().unwrap() <= 200);
            let (status, body) = http(
                &addr,
                "POST",
                "/v1/proc",
                Some(&token),
                &json!({"pid": 1, "signal": "kill"}).to_string(),
            );
            assert_eq!(status, 400);
            assert_eq!(body["error"], "pid_protected");
            let (status, body) = invoke_op(&addr, &token, "process.list", json!({"limit": 5}));
            assert_eq!(status, 200);
            assert!(body["result"]["count"].as_u64().unwrap() <= 5);
        }
        let (status, body) = invoke_op(
            &addr,
            &token,
            "process.spawn",
            json!({"command": "sh", "args": ["-c", "printf spawned-out"]}),
        );
        assert_eq!(status, 200, "{body}");
        let proc_id = body["result"]["id"].as_str().unwrap().to_string();
        assert_eq!(body["result"]["command"][0], "sh");
        let mut tail = String::new();
        for _ in 0..100 {
            let (status, body) = invoke_op(&addr, &token, "process.status", json!({"id": proc_id}));
            assert_eq!(status, 200);
            tail = body["result"]["output_tail"]
                .as_array()
                .map(|lines| {
                    lines
                        .iter()
                        .filter_map(|l| l.as_str())
                        .collect::<Vec<_>>()
                        .join("\n")
                })
                .unwrap_or_default();
            if tail.contains("spawned-out") && body["result"]["state"] == "exited" {
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
        assert!(tail.contains("spawned-out"), "output_tail was {tail:?}");
        let (status, body) = invoke_op(&addr, &token, "process.stop", json!({"id": proc_id}));
        assert_eq!(status, 200);
        assert_eq!(body["result"]["state"], "exited");
        // engine.probe + runtime.verify + inspect
        let (status, body) = invoke_op(&addr, &token, "engine.probe", json!({}));
        assert_eq!(status, 200, "{body}");
        assert_eq!(body["result"]["engines"]["rust_native"]["running"], true);
        let (status, body) = invoke_op(
            &addr,
            &token,
            "runtime.verify",
            json!({"skip_connectivity": true}),
        );
        assert_eq!(status, 200, "{body}");
        assert_eq!(body["result"]["ready_local"], true);
        assert_eq!(body["result"]["execution"]["ok"], true);
        assert_eq!(body["result"]["connectivity"]["ok"], false);
        assert_eq!(body["result"]["connectivity"]["state"], "skipped");
        assert_eq!(body["result"]["execution"]["exit_code"], 0);
        assert_eq!(body["result"]["execution"]["challenge_bytes"], 16);
        assert!(body["result"]["execution"]["duration_ms"]
            .as_u64()
            .is_some());
        assert!(
            body["result"]["execution"]["observed_at_unix_ms"]
                .as_u64()
                .unwrap()
                > 0
        );
        let (status, body) = invoke_op(&addr, &token, "runtime.inspect", json!({}));
        assert_eq!(status, 200);
        assert_eq!(body["result"]["pid"], std::process::id());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn imessage_non_macos_is_explicit_over_http() {
        let (addr, token) = test_server();
        let (status, body) = http(&addr, "GET", "/v1/imessage/status", Some(&token), "");
        assert_eq!(status, 200, "{body}");
        assert_eq!(body["status"]["blockers"][0], "unsupported_platform");
        assert_eq!(body["status"]["can_send"], false);
        let (status, body) = http(
            &addr,
            "POST",
            "/v1/imessage/send",
            Some(&token),
            &json!({"text": "hi"}).to_string(),
        );
        assert_eq!(status, 503);
        assert_eq!(body["error"], "unsupported_platform");
        let (status, body) = invoke_op(&addr, &token, "imessage.list", json!({}));
        assert_eq!(status, 503);
        assert_eq!(body["error"]["code"], "unsupported_platform");
    }

    #[cfg(unix)]
    #[test]
    fn container_connect_opens_pty_running_docker_exec() {
        let dir = std::env::temp_dir().join(format!(
            "agentsam-rust-http-container-{}-{}",
            std::process::id(),
            TOKEN_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let log = dir.join("docker.log");
        let script = format!(
            "#!/bin/sh\necho \"$@\" >> '{}'\ncase \"$1\" in\n  info) echo 27.0.0 ;;\n  inspect) echo '[{{\"Id\":\"abc\",\"Name\":\"/web\",\"Config\":{{\"Image\":\"node:22\",\"Labels\":{{}}}},\"State\":{{\"Status\":\"running\"}},\"HostConfig\":{{}},\"Mounts\":[],\"NetworkSettings\":{{}}}}]' ;;\n  exec) echo shell-ready ;;\nesac\n",
            log.display()
        );
        let docker = dir.join("docker");
        std::fs::write(&docker, script).unwrap();
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&docker, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let tokens = TokenStore::load_or_create_at(dir.join("agentsamd.token")).unwrap();
        let token = tokens.current();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        let server = Arc::new(
            DaemonServer::new(DaemonTarget::Local, HostProvider::Local, tokens)
                .with_container_service(crate::container_api::ContainerService::with_binaries(
                    Some(dir.join("no-container")),
                    Some(docker),
                )),
        );
        thread::spawn(move || {
            let _ = server.serve(listener);
        });
        // capabilities now advertise container.* because docker is ready
        let (status, body) = http(&addr, "GET", "/v1/capabilities", None, "");
        assert_eq!(status, 200);
        assert_eq!(body["capabilities"]["container"], true);
        assert_eq!(body["capabilities"]["docker"], true);
        assert!(body["capabilities"]["operations"]
            .as_array()
            .unwrap()
            .contains(&json!("container.connect")));
        let (status, body) = invoke_op(
            &addr,
            &token,
            "container.connect",
            json!({"id": "web", "cwd": "/tmp"}),
        );
        assert_eq!(status, 200, "{body}");
        let session_id = body["result"]["session"]["id"]
            .as_str()
            .unwrap()
            .to_string();
        assert_eq!(
            body["result"]["attach"],
            format!("/v1/pty/sessions/{session_id}")
        );
        assert_eq!(body["result"]["container"]["id"], "web");
        let mut seen = String::new();
        for _ in 0..150 {
            let (status, body) = http(
                &addr,
                "GET",
                &format!("/v1/pty/sessions/{session_id}/output?offset=0"),
                Some(&token),
                "",
            );
            assert_eq!(status, 200);
            seen = body["data"].as_str().unwrap_or_default().to_string();
            if seen.contains("shell-ready") {
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
        assert!(seen.contains("shell-ready"), "pty output was {seen:?}");
        let text = std::fs::read_to_string(&log).unwrap();
        assert!(text.contains("exec -it web /bin/sh"), "docker log:\n{text}");
        let (status, _) = http(
            &addr,
            "DELETE",
            &format!("/v1/pty/sessions/{session_id}"),
            Some(&token),
            "",
        );
        assert_eq!(status, 200);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn token_store_roundtrip_and_rotate() {
        let dir = std::env::temp_dir().join(format!(
            "agentsam-rust-token-test-{}-{}",
            std::process::id(),
            TOKEN_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let store = TokenStore::load_or_create_at(dir.join("agentsamd.token")).unwrap();
        let token = store.current();
        assert!(valid_token(&token));
        assert!(store.verify(&token));
        assert!(!store.verify(""));
        store.rotate().unwrap();
        assert!(!store.verify(&token));
        assert!(store.verify(&store.current()));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(store.path())
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600);
        }
    }
}
