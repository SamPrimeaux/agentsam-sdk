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
//! implemented here (filesystem, git, docker, imessage, system process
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
        exit_code: Option<i32>,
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
                .env("TERM", "xterm-256color");
            if !cwd.trim().is_empty() {
                cmd.current_dir(cwd);
            }
            unsafe {
                use std::os::unix::process::CommandExt;
                cmd.pre_exec(|| {
                    if libc::setsid() < 0 {
                        return Err(std::io::Error::last_os_error());
                    }
                    if libc::ioctl(0, libc::TIOCSCTTY, 0) < 0 {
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
                exit_code: None,
            })
        }

        fn refresh_exit(&mut self) {
            if self.exit_code.is_none() {
                if let Ok(Some(status)) = self.child.try_wait() {
                    self.exit_code = Some(status.code().unwrap_or(-1));
                }
            }
        }

        pub fn describe(&mut self) -> Value {
            self.refresh_exit();
            json!({
                "id": self.id,
                "state": if self.exit_code.is_some() { "exited" } else { "running" },
                "cwd": self.cwd,
                "shell": self.shell,
                "pid": self.child.id(),
                "attached": false,
                "exit_code": self.exit_code,
                "created_at_unix_ms": self.created_at_unix_ms,
                "output_bytes_total": self.total_written.load(Ordering::Relaxed),
            })
        }

        pub fn output_from(&self, offset: u64) -> Value {
            let total = self.total_written.load(Ordering::Relaxed);
            let guard = self.buffer.lock().unwrap();
            let buffered_start = total.saturating_sub(guard.len() as u64);
            let from = offset.max(buffered_start);
            let skip = (from - buffered_start) as usize;
            let bytes: Vec<u8> = guard.iter().skip(skip).copied().collect();
            json!({
                "ok": true,
                "data": String::from_utf8_lossy(&bytes),
                "offset": from,
                "next_offset": total,
                "truncated": offset < buffered_start,
            })
        }

        pub fn write_input(&mut self, data: &str) -> std::io::Result<()> {
            self.master.write_all(data.as_bytes())?;
            self.master.flush()
        }

        pub fn resize(&self, cols: u16, rows: u16) -> std::io::Result<()> {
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
            Ok(())
        }

        pub fn signal(&mut self, name: &str) -> Result<(), String> {
            let sig = match name {
                "int" | "SIGINT" => libc::SIGINT,
                "term" | "SIGTERM" => libc::SIGTERM,
                "hup" | "SIGHUP" => libc::SIGHUP,
                "kill" | "SIGKILL" => libc::SIGKILL,
                other => return Err(format!("unknown signal {other:?}")),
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
        json!({
            "exec": true,
            "process": true,
            "pty": cfg!(unix),
            "pty.sessions": cfg!(unix),
            "pty.io": cfg!(unix),
            "process.control": false,
            "filesystem": false,
            "git": false,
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
        #[derive(Deserialize, Default)]
        struct Create {
            #[serde(default)]
            cwd: String,
            #[serde(default)]
            cols: u16,
            #[serde(default)]
            rows: u16,
            #[serde(default)]
            shell: String,
            #[serde(default)]
            command: String,
            #[serde(default)]
            args: Vec<String>,
        }
        let req: Create = if request.body.is_empty() {
            Create::default()
        } else {
            match serde_json::from_slice(&request.body) {
                Ok(req) => req,
                Err(err) => return error(400, "input_invalid", &err.to_string()),
            }
        };
        let (command, args) = if !req.command.trim().is_empty() {
            (req.command.clone(), req.args.clone())
        } else {
            let shell = if !req.shell.trim().is_empty() {
                req.shell.clone()
            } else {
                std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_string())
            };
            (shell, vec!["-i".to_string()])
        };
        let id = self.next_id("pty");
        let cols = if req.cols == 0 { 80 } else { req.cols };
        let rows = if req.rows == 0 { 24 } else { req.rows };
        match pty::PtySession::spawn(id.clone(), &command, &args, &req.cwd, cols, rows) {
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
        let action = parts.next().unwrap_or_default();
        let mut guard = self.pty_sessions.lock().unwrap();
        let Some(session) = guard.get_mut(&id) else {
            return error(404, "pty_session_not_found", "no such PTY session");
        };
        match (request.method.as_str(), action) {
            ("GET", "") => (200, json!({"ok": true, "session": session.describe()})),
            ("GET", "output") => {
                let offset = request
                    .query
                    .split('&')
                    .find_map(|pair| pair.strip_prefix("offset="))
                    .and_then(|v| v.parse::<u64>().ok())
                    .unwrap_or(0);
                (200, session.output_from(offset))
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
                    Err(err) => return error(400, "input_invalid", &err.to_string()),
                };
                let mut data = input.data;
                if input.enter {
                    data.push('\r');
                }
                match session.write_input(&data) {
                    Ok(()) => (200, json!({"ok": true})),
                    Err(err) => error(500, "input_failed", &err.to_string()),
                }
            }
            ("POST", "resize") => {
                #[derive(Deserialize)]
                struct Resize {
                    cols: u16,
                    rows: u16,
                }
                let resize: Resize = match serde_json::from_slice(&request.body) {
                    Ok(resize) => resize,
                    Err(err) => return error(400, "input_invalid", &err.to_string()),
                };
                match session.resize(resize.cols, resize.rows) {
                    Ok(()) => (200, json!({"ok": true})),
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
                    Err(err) => return error(400, "input_invalid", &err.to_string()),
                };
                match session.signal(&signal.signal) {
                    Ok(()) => (200, json!({"ok": true})),
                    Err(err) => error(400, "signal_failed", &err),
                }
            }
            ("DELETE", "") => {
                session.kill();
                (200, json!({"ok": true, "session": session.describe()}))
            }
            _ => error(
                404,
                "pty_session_action_unknown",
                "unknown PTY session action",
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

fn reason_phrase(status: u16) -> &'static str {
    match status {
        200 => "OK",
        201 => "Created",
        400 => "Bad Request",
        401 => "Unauthorized",
        404 => "Not Found",
        405 => "Method Not Allowed",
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
            r#"{"command":"sh","cols":80,"rows":24}"#,
        );
        assert_eq!(status, 201, "{body}");
        let id = body["session"]["id"].as_str().unwrap().to_string();
        assert!(body["session"]["pid"].as_u64().unwrap() > 0);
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
        assert_eq!(body["session"]["state"], "exited");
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
