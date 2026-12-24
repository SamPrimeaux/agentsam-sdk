//! Rust agentsamd server — listener, pairing-token auth, exec, supervised
//! processes, and (Unix) PTY sessions.
//!
//! This is the mechanism layer only: it enforces the machine boundary
//! (pairing token + OS permissions of the user it runs as) for operations
//! the control plane already authorized. It owns no account/plugin
//! authority and no durable session records; PTY/process handles here are
//! live mechanism, the session layer owns reattach policy and history.
//!
//! Wire parity with Go agentsamd where implemented: same token file
//! (`~/.agentsam/agentsamd.token`, 32-byte hex, 0600), same
//! `X-Agentsamd-Token` header, same `/health`, `/v1/capabilities`,
//! `/v1/runtime`, `/v1/exec`, `/v1/pty/sessions` shapes. Capabilities not
//! implemented here (filesystem, docker, imessage, system process
//! list) are reported false — never advertised.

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
const MAX_BODY_BYTES: usize = 1024 * 1024;
const EXEC_OUTPUT_CAP: usize = 256 * 1024;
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
    let stdout_thread = child.stdout.take().map(|p| read_capped(p, EXEC_OUTPUT_CAP));
    let stderr_thread = child.stderr.take().map(|p| read_capped(p, EXEC_OUTPUT_CAP));
    let deadline = start + Duration::from_millis(timeout_ms);
    let mut timed_out = false;
    let exit_code = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.code().unwrap_or(-1),
            Ok(None) => {
                if Instant::now() >= deadline {
                    timed_out = true;
                    kill_child_tree(&mut child);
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
        .map(|b| String::from_utf8_lossy(&b).into_owned())
        .unwrap_or_default();
    let stderr = stderr_thread
        .and_then(|t| t.join().ok())
        .map(|b| String::from_utf8_lossy(&b).into_owned())
        .unwrap_or_default();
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
fn rfc3339_utc(ms: u128) -> String {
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
        Self {
            target,
            host_provider,
            tokens,
            processes: Mutex::new(HashMap::new()),
            #[cfg(unix)]
            pty_sessions: Mutex::new(HashMap::new()),
            counter: AtomicU64::new(0),
            started_at_unix_ms: unix_ms(),
        }
    }

    fn next_id(&self, prefix: &str) -> String {
        format!(
            "{prefix}_{}_{}",
            std::process::id(),
            self.counter.fetch_add(1, Ordering::Relaxed)
        )
    }

    fn capabilities(&self) -> Value {
        use crate::runtime_operations as ops;
        // Advertise the implemented canonical routes, not the entire vocabulary.
        let mut operations = vec![ops::RUNTIME_HEALTH];
        #[cfg(unix)]
        operations.extend_from_slice(&[
            ops::TERMINAL_SESSIONS_LIST, ops::TERMINAL_SESSIONS_GET,
            ops::TERMINAL_SESSIONS_CREATE, ops::TERMINAL_SESSIONS_INPUT,
            ops::TERMINAL_SESSIONS_OUTPUT, ops::TERMINAL_SESSIONS_SIGNAL,
            ops::TERMINAL_SESSIONS_CLOSE,
        ]);
        let git_ops = crate::git_native::available_operations();
        let git_ready = !git_ops.is_empty();
        operations.extend(git_ops);
        json!({
            "operations": operations,
            "exec": true,
            "process": true,
            "pty": cfg!(unix),
            "pty.sessions": cfg!(unix),
            "pty.io": cfg!(unix),
            "process.control": false,
            "filesystem": false,
            "git": git_ready,
            "docker": false,
            "imessage": false,
            "hash": false,
            "inspect": true,
        })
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
                                return error(400,"invalid_input","invalid query encoding");
                            };
                            input[key] = json!(decoded);
                        }
                    }
                }
                match crate::git_native::invoke(&format!("git.{action}"), &input) {
                    Ok(result) => { let mut body=json!({"ok":true}); body[action]=result; (200,body) }
                    Err(crate::git_native::GitError(status,code,message)) => (status,json!({"ok":false,"error":{"code":code,"message":message}})),
                }
            }
            ("POST", "/v1/runtime/invoke") => {
                let envelope: Value = match serde_json::from_slice(&request.body) {
                    Ok(v) => v,
                    Err(_) => return (400,json!({"ok":false,"error":{"code":"invalid_request","message":"invalid operation envelope"}})),
                };
                let Some(operation) = envelope["operation"].as_str() else {
                    return (400,json!({"ok":false,"error":{"code":"invalid_request","message":"operation required"}}));
                };
                let default_input = json!({});
                let input = envelope.get("input").unwrap_or(&default_input);
                match crate::git_native::invoke(operation,input) {
                    Ok(result) => (200,json!({"ok":true,"operation":operation,"result":result})),
                    Err(crate::git_native::GitError(status,code,message)) => (status,json!({"ok":false,"error":{"code":code,"message":message}})),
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
    let bytes=value.as_bytes(); let mut out=Vec::new(); let mut i=0;
    while i<bytes.len() {
        match bytes[i] {
            b'+' => out.push(b' '),
            b'%' => { let a=(*bytes.get(i+1)? as char).to_digit(16)?; let b=(*bytes.get(i+2)? as char).to_digit(16)?; out.push((a*16+b) as u8); i+=2; }
            b => out.push(b),
        }
        i+=1;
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
        #[cfg(unix)]
        assert!(caps.contains(&"pty.sessions"));
        let (status, body) = http(&addr, "GET", "/v1/capabilities", None, "");
        assert_eq!(status, 200);
        assert_eq!(body["capabilities"]["filesystem"], false);
        assert_eq!(body["capabilities"]["docker"], false);
        assert_eq!(body["capabilities"]["process.control"], false);
        let operations = body["capabilities"]["operations"].as_array().unwrap();
        assert!(operations.contains(&json!("runtime.health")));
        assert!(!operations.contains(&json!("process.kill")));
        assert!(!operations.contains(&json!("process.list")));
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
