//! Filesystem / process / engine-probe / iMessage operations for the Rust
//! agentsamd, at parity with the Python daemon
//! (`python/agentsam_sdk/runtime/pty_daemon.py`, `filesystem_native.py`,
//! `imessage_native.py`) and the Go daemon (`fsapi`, `execapi/proc.go`,
//! `imessage`). Same operation IDs, input shapes, result shapes and error
//! codes; capability flags are probed, never assumed. Container operations
//! live in `container_api` (Go `containerapi` parity).

use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

#[derive(Debug, Clone)]
pub struct OpError {
    pub status: u16,
    pub code: String,
    pub message: String,
}

pub type OpResult = Result<Value, OpError>;

pub fn op_err(status: u16, code: &str, message: impl Into<String>) -> OpError {
    OpError {
        status,
        code: code.to_string(),
        message: message.into(),
    }
}

// ------------------------------------------------------------- CLI runner

pub struct CliOutput {
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub code: i32,
}

impl CliOutput {
    pub fn stdout_text(&self) -> String {
        String::from_utf8_lossy(&self.stdout).into_owned()
    }
    pub fn stderr_text(&self) -> String {
        String::from_utf8_lossy(&self.stderr).into_owned()
    }
}

const CLI_OUTPUT_CAP: usize = 8 * 1024 * 1024;

fn read_capped(mut pipe: impl Read + Send + 'static) -> thread::JoinHandle<Vec<u8>> {
    thread::spawn(move || {
        let mut out = Vec::new();
        let mut buf = [0u8; 8192];
        loop {
            match pipe.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if out.len() < CLI_OUTPUT_CAP {
                        let take = (CLI_OUTPUT_CAP - out.len()).min(n);
                        out.extend_from_slice(&buf[..take]);
                    }
                }
            }
        }
        out
    })
}

/// Run a CLI as argv (never a shell) with a hard timeout. `env: Some(..)`
/// replaces the environment entirely (credential scrubbing for substrate
/// CLIs, Go `cliEnv` parity); `None` inherits.
pub fn run_cli(
    bin: &str,
    args: &[String],
    timeout: Duration,
    env: Option<&[(String, String)]>,
) -> Result<CliOutput, String> {
    let mut command = Command::new(bin);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(env) = env {
        command.env_clear();
        for (key, value) in env {
            command.env(key, value);
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = command.spawn().map_err(|e| e.to_string())?;
    let stdout_thread = child.stdout.take().map(read_capped);
    let stderr_thread = child.stderr.take().map(read_capped);
    let deadline = Instant::now() + timeout;
    let code = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.code().unwrap_or(-1),
            Ok(None) => {
                if Instant::now() >= deadline {
                    #[cfg(unix)]
                    unsafe {
                        libc::killpg(child.id() as i32, libc::SIGKILL);
                    }
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(format!("timed out after {}ms", timeout.as_millis()));
                }
                thread::sleep(Duration::from_millis(5));
            }
            Err(e) => return Err(e.to_string()),
        }
    };
    Ok(CliOutput {
        stdout: stdout_thread
            .and_then(|t| t.join().ok())
            .unwrap_or_default(),
        stderr: stderr_thread
            .and_then(|t| t.join().ok())
            .unwrap_or_default(),
        code,
    })
}

/// PATH lookup with executable check (Python `shutil.which` parity).
pub fn which(name: &str) -> Option<PathBuf> {
    let candidate = Path::new(name);
    if name.contains('/') {
        return is_executable(candidate).then(|| candidate.to_path_buf());
    }
    let path = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path) {
        let candidate = dir.join(name);
        if is_executable(&candidate) {
            return Some(candidate);
        }
    }
    None
}

pub fn is_executable(path: &Path) -> bool {
    match std::fs::metadata(path) {
        Ok(meta) if meta.is_file() => {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                meta.permissions().mode() & 0o111 != 0
            }
            #[cfg(not(unix))]
            {
                true
            }
        }
        _ => false,
    }
}

/// The only environment substrate CLIs see: no inherited tokens or keys
/// (Go `cliEnv`), plus caller-named non-secret endpoint variables.
pub fn scrubbed_env(extra_keys: &[&str]) -> Vec<(String, String)> {
    let mut env = vec![(
        "PATH".to_string(),
        "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin".to_string(),
    )];
    for key in [
        "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "TMPDIR", "TERM",
    ]
    .iter()
    .chain(extra_keys.iter())
    {
        if let Ok(value) = std::env::var(key) {
            if !value.is_empty() {
                env.push((key.to_string(), value));
            }
        }
    }
    env
}

// ------------------------------------------------------------- small helpers

/// Python `filesystem_native.integer`: parse (number or numeric string),
/// clamp into range, default when unparsable.
pub fn int_clamp(value: Option<&Value>, default: i64, low: i64, high: i64) -> i64 {
    match parse_int(value) {
        Some(n) => n.max(low).min(high),
        None => default,
    }
}

/// Python `pty_daemon._clamp`: out-of-range falls back to the default.
pub fn int_clamp_or(value: Option<&Value>, low: i64, high: i64, fallback: i64) -> i64 {
    match parse_int(value) {
        Some(n) if (low..=high).contains(&n) => n,
        _ => fallback,
    }
}

pub fn parse_int(value: Option<&Value>) -> Option<i64> {
    match value {
        Some(Value::Number(n)) => n.as_i64().or_else(|| n.as_f64().map(|f| f as i64)),
        Some(Value::String(s)) => s.trim().parse::<i64>().ok(),
        Some(Value::Bool(b)) => Some(*b as i64),
        _ => None,
    }
}

/// Python `str(value).lower() in ("1", "true")` for query-string flags.
fn truthy(value: Option<&Value>) -> bool {
    match value {
        Some(Value::Bool(b)) => *b,
        Some(Value::String(s)) => matches!(s.to_ascii_lowercase().as_str(), "1" | "true"),
        Some(Value::Number(n)) => n.as_i64() == Some(1),
        _ => false,
    }
}

fn text_of<'a>(input: &'a Value, key: &str) -> Option<&'a str> {
    input.get(key).and_then(|v| v.as_str())
}

pub fn sha256_hex(data: &[u8]) -> String {
    Sha256::digest(data)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub fn base64_encode(data: &[u8]) -> String {
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b = [
            chunk[0],
            *chunk.get(1).unwrap_or(&0),
            *chunk.get(2).unwrap_or(&0),
        ];
        let n = ((b[0] as u32) << 16) | ((b[1] as u32) << 8) | b[2] as u32;
        out.push(B64[(n >> 18) as usize & 63] as char);
        out.push(B64[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 {
            B64[(n >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            B64[n as usize & 63] as char
        } else {
            '='
        });
    }
    out
}

/// Strict decode (Python `base64.b64decode(validate=True)` parity).
pub fn base64_decode(text: &str) -> Result<Vec<u8>, ()> {
    let bytes = text.as_bytes();
    if bytes.len() % 4 != 0 {
        return Err(());
    }
    let value = |b: u8| -> Result<u32, ()> {
        match b {
            b'A'..=b'Z' => Ok((b - b'A') as u32),
            b'a'..=b'z' => Ok((b - b'a' + 26) as u32),
            b'0'..=b'9' => Ok((b - b'0' + 52) as u32),
            b'+' => Ok(62),
            b'/' => Ok(63),
            _ => Err(()),
        }
    };
    let mut out = Vec::with_capacity(bytes.len() / 4 * 3);
    for (i, chunk) in bytes.chunks(4).enumerate() {
        let last = (i + 1) * 4 == bytes.len();
        let pad = chunk.iter().filter(|&&b| b == b'=').count();
        if pad > 0 && (!last || pad > 2 || chunk[4 - pad..].iter().any(|&b| b != b'=')) {
            return Err(());
        }
        let mut n: u32 = 0;
        for (j, &b) in chunk.iter().enumerate() {
            n |= if b == b'=' { 0 } else { value(b)? } << (18 - 6 * j);
        }
        out.push((n >> 16) as u8);
        if pad < 2 {
            out.push((n >> 8) as u8);
        }
        if pad < 1 {
            out.push(n as u8);
        }
    }
    Ok(out)
}

fn hex_decode(text: &str) -> Option<Vec<u8>> {
    let bytes = text.as_bytes();
    if bytes.len() % 2 != 0 {
        return None;
    }
    let mut out = Vec::with_capacity(bytes.len() / 2);
    for pair in bytes.chunks(2) {
        let hi = (pair[0] as char).to_digit(16)?;
        let lo = (pair[1] as char).to_digit(16)?;
        out.push((hi * 16 + lo) as u8);
    }
    Some(out)
}

// ------------------------------------------------------------- engine probe

fn probe_cli(argv: &[&str]) -> Value {
    let Some(exe) = which(argv[0]) else {
        return json!({"installed": false, "running": false, "reason": "binary_not_found"});
    };
    let args: Vec<String> = argv[1..].iter().map(|s| s.to_string()).collect();
    match run_cli(&exe.to_string_lossy(), &args, Duration::from_secs(3), None) {
        Ok(out) => {
            let combined = if out.stdout_text().trim().is_empty() {
                out.stderr_text()
            } else {
                out.stdout_text()
            };
            let detail = combined
                .trim()
                .lines()
                .next()
                .unwrap_or_default()
                .chars()
                .take(200)
                .collect::<String>();
            json!({
                "installed": true,
                "running": out.code == 0,
                "path": exe.to_string_lossy(),
                "detail": detail,
                "exit_code": out.code,
            })
        }
        Err(reason) => json!({
            "installed": true,
            "running": false,
            "path": exe.to_string_lossy(),
            "reason": reason.chars().take(200).collect::<String>(),
        }),
    }
}

/// Probe whatever engines this machine actually has; report reality
/// (Python `engine_probe`, plus the Rust daemon itself; `python_native`
/// here probes the installed python3 instead of reporting self).
pub fn engine_probe() -> Value {
    let linux = cfg!(target_os = "linux");
    let agentsamd = which("agentsamd");
    let engines: Vec<(&str, Value)> = vec![
        (
            "docker",
            probe_cli(&["docker", "info", "--format", "{{.ServerVersion}}"]),
        ),
        (
            "apple_container",
            probe_cli(&["container", "system", "status"]),
        ),
        (
            "podman",
            probe_cli(&["podman", "info", "--format", "{{.Version.Version}}"]),
        ),
        (
            "native_daemon",
            json!({
                "installed": agentsamd.is_some(),
                "running": Value::Null,
                "path": agentsamd.map(|p| p.to_string_lossy().into_owned()).unwrap_or_default(),
                "reason": "Installed binary does not prove a listening runtime",
            }),
        ),
        (
            "rust_native",
            json!({
                "installed": true,
                "running": true,
                "detail": format!("agentsamd-rust {}", env!("CARGO_PKG_VERSION")),
            }),
        ),
        ("python_native", probe_cli(&["python3", "--version"])),
        (
            "linux_namespaces",
            json!({
                "installed": linux,
                "running": linux && Path::new("/proc/self/ns").is_dir(),
                "cgroups": Path::new("/sys/fs/cgroup").is_dir(),
            }),
        ),
    ];
    let available: Vec<&str> = engines
        .iter()
        .filter(|(_, v)| v["installed"] == json!(true))
        .map(|(k, _)| *k)
        .collect();
    let mut map = Map::new();
    for (key, value) in engines {
        map.insert(key.to_string(), value);
    }
    json!({"engines": Value::Object(map), "available": available})
}

// ------------------------------------------------------------- filesystem

pub const FS_OPS: &[&str] = &[
    "list", "read", "stat", "hash", "write", "create", "patch", "rename", "remove", "mkdir",
    "search", "preview",
];

fn io_fs_error(err: &std::io::Error) -> OpError {
    // Python /v1/fs route OSError mapping.
    let status = match err.kind() {
        std::io::ErrorKind::PermissionDenied => 403,
        std::io::ErrorKind::NotFound => 404,
        std::io::ErrorKind::AlreadyExists => 409,
        _ if matches!(err.raw_os_error(), Some(39) | Some(66)) => 409,
        _ => 400,
    };
    op_err(status, "filesystem_error", err.to_string())
}

fn home_dir() -> PathBuf {
    std::env::var("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("/"))
}

fn expand_user(raw: &str) -> PathBuf {
    if raw == "~" {
        return home_dir();
    }
    if let Some(rest) = raw.strip_prefix("~/") {
        return home_dir().join(rest);
    }
    PathBuf::from(raw)
}

/// Lexical absolute normalization (Python `os.path.abspath` parity: `.` and
/// `..` collapse without touching the filesystem or resolving symlinks).
fn normalize_absolute(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::RootDir => out.push("/"),
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            Component::Normal(part) => out.push(part),
            Component::Prefix(prefix) => out.push(prefix.as_os_str()),
        }
    }
    if out.as_os_str().is_empty() {
        out.push("/");
    }
    out
}

/// Python `filesystem_native.resolve`: ordinary OS paths, relative to `base`
/// (default home), daemon-process-user permissions. No workspace required.
fn resolve_path(input: &Value, key: &str) -> Result<PathBuf, OpError> {
    let raw = match input.get(key) {
        None | Some(Value::Null) => ".".to_string(),
        Some(Value::String(s)) if s.is_empty() => ".".to_string(),
        Some(Value::String(s)) => s.trim().to_string(),
        Some(_) => {
            return Err(op_err(
                400,
                "filesystem_path_invalid",
                "Invalid operating-system path",
            ))
        }
    };
    if raw.is_empty() || raw.contains('\0') || raw.len() > 4096 {
        return Err(op_err(
            400,
            "filesystem_path_invalid",
            "Invalid operating-system path",
        ));
    }
    let path = expand_user(&raw);
    if path.is_absolute() {
        return Ok(normalize_absolute(&path));
    }
    let base = match text_of(input, "base") {
        Some(base) if !base.trim().is_empty() => {
            let base = expand_user(base.trim());
            if base.is_absolute() {
                base
            } else {
                std::env::current_dir()
                    .unwrap_or_else(|_| PathBuf::from("/"))
                    .join(base)
            }
        }
        _ => home_dir(),
    };
    Ok(normalize_absolute(&base.join(path)))
}

fn filemode(path: &Path, meta: &std::fs::Metadata) -> String {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let mode = meta.mode();
        let kind = match mode & 0o170000 {
            0o040000 => 'd',
            0o120000 => 'l',
            0o010000 => 'p',
            0o140000 => 's',
            0o060000 => 'b',
            0o020000 => 'c',
            _ => '-',
        };
        let mut out = String::with_capacity(10);
        out.push(kind);
        for (bit, ch) in [
            (0o400, 'r'),
            (0o200, 'w'),
            (0o100, 'x'),
            (0o040, 'r'),
            (0o020, 'w'),
            (0o010, 'x'),
            (0o004, 'r'),
            (0o002, 'w'),
            (0o001, 'x'),
        ] {
            out.push(if mode & bit != 0 { ch } else { '-' });
        }
        // setuid/setgid/sticky, Python stat.filemode parity.
        let bytes = unsafe { out.as_bytes_mut() };
        if mode & 0o4000 != 0 {
            bytes[3] = if mode & 0o100 != 0 { b's' } else { b'S' };
        }
        if mode & 0o2000 != 0 {
            bytes[6] = if mode & 0o010 != 0 { b's' } else { b'S' };
        }
        if mode & 0o1000 != 0 {
            bytes[9] = if mode & 0o001 != 0 { b't' } else { b'T' };
        }
        let _ = path;
        out
    }
    #[cfg(not(unix))]
    {
        let kind = if meta.is_dir() { 'd' } else { '-' };
        let write = if meta.permissions().readonly() {
            '-'
        } else {
            'w'
        };
        format!("{kind}r{write}-r--r--")
    }
}

fn entry(path: &Path) -> Result<Value, OpError> {
    let meta = std::fs::symlink_metadata(path).map_err(|e| io_fs_error(&e))?;
    let is_symlink = meta.file_type().is_symlink();
    let kind = if is_symlink {
        "symlink"
    } else if meta.is_dir() {
        "directory"
    } else if meta.is_file() {
        "file"
    } else {
        "other"
    };
    let modified_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let mut out = json!({
        "path": path.to_string_lossy(),
        "name": path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
        "kind": kind,
        "bytes": meta.len(),
        "mode": filemode(path, &meta),
        "modified_at": crate::daemon_server::rfc3339_utc(modified_ms),
        "is_symlink": is_symlink,
    });
    if is_symlink {
        if let Ok(target) = std::fs::read_link(path) {
            out["target"] = json!(target.to_string_lossy());
        }
    }
    Ok(out)
}

fn hash_file(path: &Path) -> Result<String, OpError> {
    let mut file = std::fs::File::open(path).map_err(|e| io_fs_error(&e))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 65536];
    loop {
        let n = file.read(&mut buf).map_err(|e| io_fs_error(&e))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect())
}

fn content_bytes(input: &Value) -> Result<Vec<u8>, OpError> {
    let text = match input.get("content") {
        None | Some(Value::Null) => "",
        Some(Value::String(s)) => s.as_str(),
        Some(_) => {
            return Err(op_err(
                400,
                "filesystem_content_invalid",
                "content must be a string",
            ))
        }
    };
    let result = match text_of(input, "encoding").unwrap_or("text") {
        "base64" => base64_decode(text).map_err(|_| {
            op_err(
                400,
                "filesystem_content_invalid",
                "Invalid encoding or content",
            )
        })?,
        "text" => text.as_bytes().to_vec(),
        _ => {
            return Err(op_err(
                400,
                "filesystem_content_invalid",
                "Invalid encoding or content",
            ))
        }
    };
    if result.len() > 32 * 1024 * 1024 {
        return Err(op_err(
            413,
            "filesystem_file_too_large",
            "Write exceeds 32 MiB",
        ));
    }
    Ok(result)
}

fn check_version(path: &Path, expected: Option<&str>) -> Result<(), OpError> {
    if let Some(expected) = expected.filter(|e| !e.is_empty()) {
        if !path.is_file() || hash_file(path)?.to_ascii_lowercase() != expected.to_ascii_lowercase()
        {
            return Err(op_err(
                409,
                "version_conflict",
                "File changed since it was read",
            ));
        }
    }
    Ok(())
}

static WRITE_COUNTER: AtomicU64 = AtomicU64::new(0);

fn atomic_write(path: &Path, data: &[u8], mode: u32) -> Result<(), OpError> {
    let parent = path.parent().unwrap_or_else(|| Path::new("/"));
    let tmp = parent.join(format!(
        ".agentsam-write-{}-{}",
        std::process::id(),
        WRITE_COUNTER.fetch_add(1, Ordering::Relaxed)
    ));
    let write = (|| -> std::io::Result<()> {
        let mut file = std::fs::File::create(&tmp)?;
        file.write_all(data)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(std::fs::Permissions::from_mode(mode))?;
        }
        #[cfg(not(unix))]
        let _ = mode;
        drop(file);
        std::fs::rename(&tmp, path)
    })();
    if write.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    write.map_err(|e| io_fs_error(&e))
}

fn sorted_child_names(dir: &Path) -> Result<(Vec<String>, Vec<String>), OpError> {
    let mut dirs = Vec::new();
    let mut files = Vec::new();
    for item in std::fs::read_dir(dir).map_err(|e| io_fs_error(&e))? {
        let item = item.map_err(|e| io_fs_error(&e))?;
        let name = item.file_name().to_string_lossy().into_owned();
        // os.walk classifies by is_dir() following symlinks for descent
        // decisions, but never descends into symlinked dirs by default.
        let is_dir = item.file_type().map(|t| t.is_dir()).unwrap_or(false);
        if is_dir {
            dirs.push(name);
        } else {
            files.push(name);
        }
    }
    dirs.sort();
    files.sort();
    Ok((dirs, files))
}

fn fs_list(path: &Path, input: &Value) -> OpResult {
    let depth = int_clamp(input.get("depth"), 1, 1, 10);
    let limit = int_clamp(input.get("limit"), 500, 1, 5000) as usize;
    if !path.is_dir() {
        return Err(op_err(
            400,
            "filesystem_not_directory",
            "Path is not a directory",
        ));
    }
    let want_hash = truthy(input.get("hash"));
    let mut out: Vec<Value> = Vec::new();
    fn walk(
        dir: &Path,
        level: i64,
        depth: i64,
        limit: usize,
        want_hash: bool,
        out: &mut Vec<Value>,
    ) -> Result<(), OpError> {
        let (dirs, files) = sorted_child_names(dir)?;
        let mut names: Vec<&String> = dirs.iter().chain(files.iter()).collect();
        names.sort();
        for name in names {
            let item = dir.join(name);
            let mut value = entry(&item)?;
            if want_hash && item.is_file() {
                value["content_hash"] = json!(hash_file(&item)?);
            }
            out.push(value);
            if out.len() > limit {
                return Ok(());
            }
        }
        if level < depth {
            for name in &dirs {
                walk(&dir.join(name), level + 1, depth, limit, want_hash, out)?;
                if out.len() > limit {
                    return Ok(());
                }
            }
        }
        Ok(())
    }
    walk(path, 1, depth, limit, want_hash, &mut out)?;
    let truncated = out.len() > limit;
    out.truncate(limit);
    Ok(json!({
        "ok": true, "root": path.to_string_lossy(), "entries": out,
        "depth": depth, "limit": limit, "truncated": truncated,
    }))
}

/// Minimal fnmatch (`*`, `?`, `[...]`) for the search `include` glob.
fn fnmatch(name: &str, pattern: &str) -> bool {
    fn inner(name: &[u8], pattern: &[u8]) -> bool {
        if pattern.is_empty() {
            return name.is_empty();
        }
        match pattern[0] {
            b'*' => (0..=name.len()).any(|i| inner(&name[i..], &pattern[1..])),
            b'?' => !name.is_empty() && inner(&name[1..], &pattern[1..]),
            b'[' => {
                if name.is_empty() {
                    return false;
                }
                let mut i = 1;
                let negate = i < pattern.len() && matches!(pattern[i], b'!' | b'^');
                if negate {
                    i += 1;
                }
                let mut matched = false;
                let mut first = true;
                while i < pattern.len() && (pattern[i] != b']' || first) {
                    first = false;
                    if i + 2 < pattern.len() && pattern[i + 1] == b'-' && pattern[i + 2] != b']' {
                        if pattern[i] <= name[0] && name[0] <= pattern[i + 2] {
                            matched = true;
                        }
                        i += 3;
                    } else {
                        if pattern[i] == name[0] {
                            matched = true;
                        }
                        i += 1;
                    }
                }
                if i >= pattern.len() {
                    return name[0] == b'[' && inner(&name[1..], &pattern[1..]);
                }
                (matched != negate) && inner(&name[1..], &pattern[i + 1..])
            }
            b => !name.is_empty() && name[0] == b && inner(&name[1..], &pattern[1..]),
        }
    }
    inner(name.as_bytes(), pattern.as_bytes())
}

fn fs_search(path: &Path, input: &Value) -> OpResult {
    let query = text_of(input, "q").unwrap_or_default().trim().to_string();
    let mode = text_of(input, "mode").unwrap_or("name");
    if query.is_empty() || !matches!(mode, "name" | "content") {
        return Err(if query.is_empty() {
            op_err(
                400,
                "search_query_required",
                "Provide a query and name or content mode",
            )
        } else {
            op_err(
                400,
                "search_mode_invalid",
                "Provide a query and name or content mode",
            )
        });
    }
    if truthy(input.get("regex")) {
        // No regex crate in this workspace (no-new-crates rule); literal
        // search is real, regex search says so instead of guessing.
        return Err(op_err(
            400,
            "search_regex_unsupported",
            "Regex search is not available in the Rust daemon; use literal search",
        ));
    }
    let case_sensitive = truthy(input.get("case_sensitive"));
    let needle = if case_sensitive {
        query.clone()
    } else {
        query.to_ascii_lowercase()
    };
    let matches_text = |text: &str| -> bool {
        if case_sensitive {
            text.contains(&needle)
        } else {
            text.to_ascii_lowercase().contains(&needle)
        }
    };
    let limit = int_clamp(input.get("limit"), 100, 1, 1000) as usize;
    let offset = int_clamp(input.get("offset"), 0, 0, 1_000_000) as usize;
    let deadline = Instant::now()
        + Duration::from_millis(int_clamp(input.get("timeout_ms"), 5000, 1, 15000) as u64);
    let hidden = truthy(input.get("hidden"));
    let include = text_of(input, "include").map(|s| s.to_string());
    let mut matches: Vec<Value> = Vec::new();
    let mut scanned: u64 = 0;
    let mut timed_out = false;

    fn walk(
        dir: &Path,
        hidden: bool,
        visit: &mut dyn FnMut(&Path, &str, bool) -> Result<bool, OpError>,
    ) -> Result<bool, OpError> {
        // Returns false when the visitor asks to stop entirely.
        let (mut dirs, mut files) = sorted_child_names(dir)?;
        if !hidden {
            dirs.retain(|d| !d.starts_with('.'));
            files.retain(|f| !f.starts_with('.'));
        }
        let mut names: Vec<(String, bool)> = dirs
            .iter()
            .map(|d| (d.clone(), true))
            .chain(files.iter().map(|f| (f.clone(), false)))
            .collect();
        names.sort();
        for (name, is_dir) in &names {
            if !visit(&dir.join(name), name, *is_dir)? {
                return Ok(false);
            }
        }
        for name in &dirs {
            if !walk(&dir.join(name), hidden, visit)? {
                return Ok(false);
            }
        }
        Ok(true)
    }

    let mut visit = |candidate: &Path, name: &str, is_dir: bool| -> Result<bool, OpError> {
        if Instant::now() > deadline {
            timed_out = true;
            return Ok(false);
        }
        if mode == "content" && is_dir {
            return Ok(true);
        }
        if let Some(include) = &include {
            if !fnmatch(name, include) {
                return Ok(true);
            }
        }
        if mode == "name" {
            if matches_text(name) {
                matches.push(json!({
                    "path": candidate.to_string_lossy(),
                    "kind": if candidate.is_dir() { "directory" } else { "file" },
                    "name": name,
                }));
            }
        } else if candidate.is_file()
            && !candidate
                .symlink_metadata()
                .map(|m| m.file_type().is_symlink())
                .unwrap_or(false)
        {
            if candidate.metadata().map(|m| m.len()).unwrap_or(0) <= 1024 * 1024 {
                if let Ok(text) = std::fs::read_to_string(candidate) {
                    for (index, line) in text.lines().enumerate() {
                        if matches_text(line) {
                            matches.push(json!({
                                "path": candidate.to_string_lossy(),
                                "line": index + 1,
                                "text": line.chars().take(500).collect::<String>(),
                                "kind": "file",
                                "name": name,
                            }));
                        }
                        if matches.len() > offset + limit {
                            break;
                        }
                    }
                }
            }
        }
        scanned += 1;
        Ok(matches.len() <= offset + limit)
    };
    walk(path, hidden, &mut visit)?;
    let truncated = matches.len() > offset + limit || timed_out;
    let page: Vec<Value> = matches.into_iter().skip(offset).take(limit).collect();
    let count = page.len();
    Ok(json!({
        "ok": true, "root": path.to_string_lossy(), "mode": mode, "query": query,
        "matches": page, "count": count, "next_offset": offset + count,
        "truncated": truncated, "timed_out": timed_out, "files_scanned": scanned,
    }))
}

/// One filesystem operation (`op` without the `filesystem.` prefix),
/// Python `filesystem_native.invoke` parity.
pub fn filesystem_invoke(op: &str, input: &Value) -> OpResult {
    if op == "capabilities" {
        return Ok(json!({
            "schema": "agentsam.machine-fs.v1",
            "engine": "agentsamd-rust-fs-v1",
            "operations": FS_OPS,
            "path_model": "operating_system",
            "workspace_required": false,
            "symlink_policy": "operating_system",
            "permissions": "daemon_process_user",
        }));
    }
    if !FS_OPS.contains(&op) {
        return Err(op_err(
            404,
            "unsupported_operation",
            "Unknown filesystem operation",
        ));
    }
    let path = resolve_path(input, "path")?;
    let expected = text_of(input, "expected_sha256");
    let result_path = path.to_string_lossy().into_owned();
    match op {
        "stat" => Ok(json!({"ok": true, "entry": entry(&path)?})),
        "hash" => Ok(json!({
            "ok": true, "path": result_path,
            "sha256": hash_file(&path)?,
            "bytes": path.metadata().map_err(|e| io_fs_error(&e))?.len(),
        })),
        "read" | "preview" => {
            let cap = int_clamp(
                input.get("max_bytes"),
                32 * 1024 * 1024,
                1,
                128 * 1024 * 1024,
            ) as usize;
            if !path.is_file() {
                return Err(op_err(
                    400,
                    "filesystem_not_file",
                    "Path is not a regular file",
                ));
            }
            let mut raw = Vec::new();
            std::fs::File::open(&path)
                .map_err(|e| io_fs_error(&e))?
                .take(cap as u64 + 1)
                .read_to_end(&mut raw)
                .map_err(|e| io_fs_error(&e))?;
            if raw.len() > cap {
                return Err(op_err(
                    413,
                    "filesystem_file_too_large",
                    "File exceeds requested read limit",
                ));
            }
            let encoding = text_of(input, "encoding").unwrap_or(if op == "preview" {
                "base64"
            } else {
                "text"
            });
            let content = match encoding {
                "base64" => base64_encode(&raw),
                "text" => String::from_utf8(raw.clone()).map_err(|_| {
                    op_err(
                        415,
                        "filesystem_not_text",
                        "Request base64 for non-UTF-8 content",
                    )
                })?,
                _ => {
                    return Err(op_err(
                        400,
                        "filesystem_encoding_invalid",
                        "Encoding must be text or base64",
                    ))
                }
            };
            let digest = sha256_hex(&raw);
            let mtime = path
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            Ok(json!({
                "ok": true, "path": result_path, "encoding": encoding,
                "content": content, "bytes": raw.len(),
                "sha256": digest, "version": digest, "mtime": mtime,
            }))
        }
        "list" => fs_list(&path, input),
        "search" => fs_search(&path, input),
        "create" | "write" | "patch" => {
            // Resolve symlinks for writes so an atomic replacement does not
            // silently replace a link.
            let target = if path
                .symlink_metadata()
                .map(|m| m.file_type().is_symlink())
                .unwrap_or(false)
            {
                path.canonicalize().map_err(|e| io_fs_error(&e))?
            } else {
                path.clone()
            };
            let exists = target.exists();
            let raw = match op {
                "create" => {
                    let raw = content_bytes(input)?;
                    let mut file = std::fs::OpenOptions::new()
                        .write(true)
                        .create_new(true)
                        .open(&target)
                        .map_err(|e| io_fs_error(&e))?;
                    file.write_all(&raw).map_err(|e| io_fs_error(&e))?;
                    raw
                }
                "write" => {
                    let raw = content_bytes(input)?;
                    if expected.is_some() {
                        check_version(&target, expected)?;
                    } else if exists && input.get("overwrite") != Some(&json!(true)) {
                        return Err(op_err(
                            409,
                            "filesystem_already_exists",
                            "Existing file requires expected_sha256 or overwrite=true",
                        ));
                    }
                    #[cfg(unix)]
                    let mode = if exists {
                        use std::os::unix::fs::PermissionsExt;
                        target
                            .metadata()
                            .map(|m| m.permissions().mode() & 0o7777)
                            .unwrap_or(0o644)
                    } else {
                        int_clamp(input.get("mode"), 0o644, 0, 0o777) as u32
                    };
                    #[cfg(not(unix))]
                    let mode = 0o644;
                    atomic_write(&target, &raw, mode)?;
                    raw
                }
                _ => {
                    // patch
                    if expected.is_none() {
                        return Err(op_err(
                            409,
                            "version_conflict",
                            "Patch requires expected_sha256",
                        ));
                    }
                    check_version(&target, expected)?;
                    let (Some(old), Some(new)) =
                        (text_of(input, "old_text"), text_of(input, "new_text"))
                    else {
                        return Err(op_err(
                            400,
                            "filesystem_patch_invalid",
                            "old_text and new_text required",
                        ));
                    };
                    if old.is_empty() {
                        return Err(op_err(
                            400,
                            "filesystem_patch_invalid",
                            "old_text and new_text required",
                        ));
                    }
                    let current = std::fs::read(&target).map_err(|e| io_fs_error(&e))?;
                    let current = String::from_utf8(current)
                        .map_err(|_| op_err(415, "filesystem_not_text", "Patch requires UTF-8"))?;
                    let count = current.matches(old).count();
                    if count != 1 {
                        return Err(op_err(
                            409,
                            if count == 0 {
                                "filesystem_patch_not_found"
                            } else {
                                "filesystem_patch_ambiguous"
                            },
                            "Patch anchor must occur exactly once",
                        ));
                    }
                    let raw = current.replacen(old, new, 1).into_bytes();
                    #[cfg(unix)]
                    let mode = {
                        use std::os::unix::fs::PermissionsExt;
                        target
                            .metadata()
                            .map(|m| m.permissions().mode() & 0o7777)
                            .unwrap_or(0o644)
                    };
                    #[cfg(not(unix))]
                    let mode = 0o644;
                    atomic_write(&target, &raw, mode)?;
                    raw
                }
            };
            let mut out = json!({
                "ok": true, "path": result_path,
                "bytes": raw.len(), "sha256": sha256_hex(&raw),
            });
            if op == "create" {
                out["created"] = json!(true);
            } else {
                out["written"] = json!(true);
                if op == "patch" {
                    out["patched"] = json!(true);
                }
            }
            Ok(out)
        }
        "mkdir" => {
            let recursive = input.get("recursive") == Some(&json!(true));
            if recursive {
                std::fs::create_dir_all(&path).map_err(|e| io_fs_error(&e))?;
            } else {
                std::fs::create_dir(&path).map_err(|e| io_fs_error(&e))?;
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let mode = int_clamp(input.get("mode"), 0o755, 0, 0o777) as u32;
                let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(mode));
            }
            Ok(json!({"ok": true, "path": result_path, "created": true}))
        }
        "rename" => {
            if text_of(input, "new_path")
                .filter(|s| !s.is_empty())
                .is_none()
            {
                return Err(op_err(400, "filesystem_path_invalid", "new_path required"));
            }
            let dest = resolve_path(input, "new_path")?;
            check_version(&path, expected)?;
            if dest.symlink_metadata().is_ok() && input.get("overwrite") != Some(&json!(true)) {
                return Err(op_err(
                    409,
                    "filesystem_already_exists",
                    "Destination already exists",
                ));
            }
            std::fs::rename(&path, &dest).map_err(|e| io_fs_error(&e))?;
            Ok(json!({
                "ok": true, "path": result_path,
                "new_path": dest.to_string_lossy(), "renamed": true,
            }))
        }
        "remove" => {
            check_version(&path, expected)?;
            let is_dir = path.symlink_metadata().map(|m| m.is_dir()).unwrap_or(false);
            if is_dir {
                if input.get("recursive") == Some(&json!(true)) {
                    std::fs::remove_dir_all(&path).map_err(|e| io_fs_error(&e))?;
                } else {
                    std::fs::remove_dir(&path).map_err(|e| io_fs_error(&e))?;
                }
            } else {
                std::fs::remove_file(&path).map_err(|e| io_fs_error(&e))?;
            }
            Ok(json!({"ok": true, "path": result_path, "removed": true}))
        }
        _ => unreachable!(),
    }
}

pub fn hash_invoke(input: &Value) -> OpResult {
    if text_of(input, "path").filter(|s| !s.is_empty()).is_some() {
        let mut result = filesystem_invoke("hash", input)?;
        result["algorithm"] = json!("sha256");
        result["hash"] = result["sha256"].clone();
        return Ok(result);
    }
    let text = text_of(input, "text")
        .or_else(|| text_of(input, "content"))
        .unwrap_or_default();
    Ok(json!({"algorithm": "sha256", "hash": sha256_hex(text.as_bytes())}))
}

pub fn inspect_invoke(input: &Value) -> OpResult {
    if text_of(input, "path").filter(|s| !s.is_empty()).is_some() {
        return entry(&resolve_path(input, "path")?);
    }
    let (platform, system) = match std::env::consts::OS {
        "macos" => ("darwin", "Darwin"),
        "linux" => ("linux", "Linux"),
        "windows" => ("win32", "Windows"),
        other => (other, other),
    };
    let release = if cfg!(target_os = "linux") {
        std::fs::read_to_string("/proc/sys/kernel/osrelease")
            .map(|s| s.trim().to_string())
            .unwrap_or_default()
    } else if cfg!(target_os = "macos") {
        run_cli(
            "/usr/bin/sw_vers",
            &["-productVersion".to_string()],
            Duration::from_secs(3),
            None,
        )
        .map(|out| out.stdout_text().trim().to_string())
        .unwrap_or_default()
    } else {
        String::new()
    };
    Ok(json!({
        "platform": platform,
        "system": system,
        "release": release,
        "machine": std::env::consts::ARCH,
        "rust": env!("CARGO_PKG_VERSION"),
        "pid": std::process::id(),
        "home": home_dir().to_string_lossy(),
        "cwd": std::env::current_dir().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default(),
        "cpu_count": std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1),
    }))
}

// ------------------------------------------------------------- process table

/// Python `process_list` / Go `listProcesses`: the OS process table via ps.
pub fn process_list(limit: i64, query: &str) -> OpResult {
    #[cfg(not(unix))]
    {
        let _ = (limit, query);
        return Err(op_err(
            501,
            "process_list_unsupported",
            "process_list_unsupported",
        ));
    }
    #[cfg(unix)]
    {
        let out = run_cli(
            "ps",
            &[
                "-axo".to_string(),
                "pid=,ppid=,user=,pcpu=,pmem=,etime=,command=".to_string(),
            ],
            Duration::from_secs(10),
            None,
        )
        .map_err(|e| op_err(500, "process_list_failed", e))?;
        if out.code != 0 {
            return Err(op_err(
                500,
                "process_list_failed",
                out.stderr_text().trim().to_string(),
            ));
        }
        let query = query.to_ascii_lowercase();
        let mut rows: Vec<Value> = Vec::new();
        let mut total = 0usize;
        for line in out.stdout_text().lines() {
            let fields: Vec<&str> = line.split_whitespace().collect();
            if fields.len() < 7 {
                continue;
            }
            let (Ok(pid), Ok(ppid)) = (fields[0].parse::<i64>(), fields[1].parse::<i64>()) else {
                continue;
            };
            let command = fields[6..].join(" ");
            if !query.is_empty() && !command.to_ascii_lowercase().contains(&query) {
                continue;
            }
            total += 1;
            if (rows.len() as i64) < limit {
                rows.push(json!({
                    "pid": pid, "ppid": ppid, "user": fields[2],
                    "cpu_percent": fields[3].parse::<f64>().unwrap_or(0.0),
                    "mem_percent": fields[4].parse::<f64>().unwrap_or(0.0),
                    "elapsed": fields[5], "command": command,
                }));
            }
        }
        let count = rows.len();
        Ok(json!({
            "processes": rows, "count": count, "total": total,
            "truncated": total > count,
        }))
    }
}

/// Python `process.kill` / Go `ProcHandler` POST: pid <= 1 and the daemon's
/// own pid are refused; signals are int/term/hup/kill only.
pub fn process_kill(input: &Value) -> OpResult {
    let pid = parse_int(input.get("pid")).unwrap_or(0);
    if pid <= 1 || pid == std::process::id() as i64 {
        return Err(op_err(400, "pid_protected", "pid_protected"));
    }
    let raw = text_of(input, "signal")
        .unwrap_or("term")
        .trim()
        .to_ascii_lowercase();
    let name = raw.strip_prefix("sig").unwrap_or(&raw);
    let name = if name.is_empty() { "term" } else { name };
    #[cfg(unix)]
    {
        let signal = match name {
            "int" => libc::SIGINT,
            "term" => libc::SIGTERM,
            "hup" => libc::SIGHUP,
            "kill" => libc::SIGKILL,
            _ => return Err(op_err(400, "signal_unsupported", "signal_unsupported")),
        };
        let rc = unsafe { libc::kill(pid as i32, signal) };
        if rc != 0 {
            let err = std::io::Error::last_os_error();
            return Err(match err.raw_os_error() {
                Some(libc::EPERM) => op_err(
                    403,
                    "process_signal_not_permitted",
                    "process_signal_not_permitted",
                ),
                Some(libc::ESRCH) => op_err(404, "process_not_found", "process_not_found"),
                _ => op_err(400, "input_invalid", err.to_string()),
            });
        }
        Ok(json!({"pid": pid, "signal": name, "sent": true}))
    }
    #[cfg(not(unix))]
    {
        let _ = name;
        Err(op_err(
            501,
            "process_control_unsupported",
            "process_control_unsupported",
        ))
    }
}

// ------------------------------------------------------------- iMessage

/// Messages.app transport, Go `imessage` / Python `imessage_native` parity.
/// Two macOS permission gates decide what works and are reported, never
/// worked around: Full Disk Access (reading ~/Library/Messages/chat.db via
/// the sqlite3 CLI, read-only) and Automation (driving Messages.app via
/// osascript, handle and text as argv, never interpolated). Sending is
/// limited to the account's own handle plus the local allowlist.
pub struct IMessageService {
    state_path: PathBuf,
    chat_db: PathBuf,
    platform: String,
    osascript: String,
    sqlite: String,
    automation: Mutex<String>,
    lock: Mutex<()>,
}

#[derive(Default, Clone)]
struct IMessageState {
    checkpoint: i64,
    self_handle: String,
    allowed_handles: Vec<String>,
}

const IMESSAGE_SEND_SCRIPT: &str = "on run argv\nset theHandle to item 1 of argv\nset theText to item 2 of argv\ntell application \"Messages\"\nset svc to 1st service whose service type = iMessage\nset theBuddy to buddy theHandle of svc\nsend theText to theBuddy\nend tell\nend run";

pub fn normalize_handle(value: &str) -> String {
    let value = value.trim();
    if value.contains('@') {
        return value.to_ascii_lowercase();
    }
    let mut out = String::new();
    for (i, ch) in value.chars().enumerate() {
        if ch.is_ascii_digit() || (ch == '+' && i == 0) {
            out.push(ch);
        }
    }
    out
}

fn validate_handle(value: &str) -> Result<String, OpError> {
    let normalized = normalize_handle(value);
    let email = match normalized.split_once('@') {
        Some((local, domain)) => {
            !local.is_empty()
                && local
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || "._%+-".contains(c))
                && domain.contains('.')
                && domain
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
                && domain
                    .rsplit('.')
                    .next()
                    .map(|tld| tld.len() >= 2 && tld.chars().all(|c| c.is_ascii_alphabetic()))
                    .unwrap_or(false)
        }
        None => false,
    };
    let digits = normalized.strip_prefix('+').unwrap_or(&normalized);
    let phone = (7..=15).contains(&digits.len()) && digits.chars().all(|c| c.is_ascii_digit());
    if email || phone {
        Ok(normalized)
    } else {
        Err(op_err(
            400,
            "invalid_handle",
            "Enter a valid email address or phone number",
        ))
    }
}

fn attributed_text(hex: &str) -> String {
    let Some(raw) = hex_decode(hex) else {
        return String::new();
    };
    let marker = b"NSString";
    let Some(start) = raw
        .windows(marker.len())
        .position(|w| w == marker)
        .map(|i| i + marker.len())
    else {
        return String::new();
    };
    let Some(offset) = raw[start..].iter().take(9).position(|&b| b == b'+') else {
        return String::new();
    };
    let mut i = start + offset + 1;
    if i >= raw.len() {
        return String::new();
    }
    let mut n = raw[i] as usize;
    i += 1;
    match n {
        0x81 => {
            if i + 2 > raw.len() {
                return String::new();
            }
            n = raw[i] as usize | ((raw[i + 1] as usize) << 8);
            i += 2;
        }
        0x82 => {
            if i + 4 > raw.len() {
                return String::new();
            }
            n = raw[i] as usize
                | ((raw[i + 1] as usize) << 8)
                | ((raw[i + 2] as usize) << 16)
                | ((raw[i + 3] as usize) << 24);
            i += 4;
        }
        _ => {}
    }
    if i + n > raw.len() {
        return String::new();
    }
    String::from_utf8_lossy(&raw[i..i + n]).trim().to_string()
}

impl IMessageService {
    pub fn new(state_path: PathBuf) -> Self {
        Self {
            state_path,
            chat_db: home_dir().join("Library/Messages/chat.db"),
            platform: if cfg!(target_os = "macos") {
                "darwin".to_string()
            } else {
                std::env::consts::OS.to_string()
            },
            osascript: "osascript".to_string(),
            sqlite: "sqlite3".to_string(),
            automation: Mutex::new("unknown".to_string()),
            lock: Mutex::new(()),
        }
    }

    #[cfg(test)]
    pub fn with_config(
        state_path: PathBuf,
        chat_db: PathBuf,
        platform: &str,
        osascript: &str,
        sqlite: &str,
    ) -> Self {
        Self {
            state_path,
            chat_db,
            platform: platform.to_string(),
            osascript: osascript.to_string(),
            sqlite: sqlite.to_string(),
            automation: Mutex::new("unknown".to_string()),
            lock: Mutex::new(()),
        }
    }

    /// Probed availability: macOS plus a runnable osascript. Permission
    /// grants are separate state in `status`, never folded into this.
    pub fn available(&self) -> bool {
        self.platform == "darwin" && which(&self.osascript).is_some()
    }

    fn load_state(&self) -> Result<IMessageState, OpError> {
        match std::fs::read_to_string(&self.state_path) {
            Ok(text) => {
                let value: Value = serde_json::from_str(&text).map_err(|_| {
                    op_err(
                        500,
                        "imessage_state_invalid",
                        "Cannot read the local Messages transport configuration",
                    )
                })?;
                Ok(IMessageState {
                    checkpoint: value["checkpoint"].as_i64().unwrap_or(0),
                    self_handle: value["self_handle"]
                        .as_str()
                        .unwrap_or_default()
                        .to_string(),
                    allowed_handles: value["allowed_handles"]
                        .as_array()
                        .map(|items| {
                            items
                                .iter()
                                .filter_map(|v| v.as_str().map(|s| s.to_string()))
                                .collect()
                        })
                        .unwrap_or_default(),
                })
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(IMessageState::default()),
            Err(_) => Err(op_err(
                500,
                "imessage_state_invalid",
                "Cannot read the local Messages transport configuration",
            )),
        }
    }

    fn save_state(&self, state: &IMessageState) -> Result<(), OpError> {
        let parent = self.state_path.parent().unwrap_or_else(|| Path::new("."));
        std::fs::create_dir_all(parent)
            .map_err(|e| op_err(500, "imessage_state_invalid", e.to_string()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o700));
        }
        let tmp = self.state_path.with_extension("json.tmp");
        let body = json!({
            "checkpoint": state.checkpoint,
            "self_handle": state.self_handle,
            "allowed_handles": state.allowed_handles,
        })
        .to_string();
        std::fs::write(&tmp, body)
            .and_then(|_| {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600))?;
                }
                std::fs::rename(&tmp, &self.state_path)
            })
            .map_err(|e| op_err(500, "imessage_state_invalid", e.to_string()))
    }

    fn platform_gate(&self) -> Result<(), OpError> {
        if self.platform != "darwin" {
            return Err(op_err(
                503,
                "unsupported_platform",
                "Messages.app requires macOS",
            ));
        }
        Ok(())
    }

    fn query(&self, sql: &str) -> Result<Vec<Value>, OpError> {
        self.platform_gate()?;
        match std::fs::metadata(&self.chat_db) {
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                return Err(op_err(
                    503,
                    "messages_not_configured",
                    "Configure Messages.app on this Mac",
                ))
            }
            Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => {
                return Err(op_err(
                    424,
                    "needs_full_disk_access",
                    "Grant this daemon Full Disk Access in macOS Settings",
                ))
            }
            Err(e) => return Err(op_err(500, "imessage_error", e.to_string())),
        }
        let out = run_cli(
            &self.sqlite,
            &[
                "-readonly".to_string(),
                "-json".to_string(),
                self.chat_db.to_string_lossy().into_owned(),
                sql.to_string(),
            ],
            Duration::from_secs(15),
            None,
        )
        .map_err(|e| op_err(500, "imessage_error", format!("chat.db: {e}")))?;
        if out.code != 0 {
            let stderr = out.stderr_text();
            let low = stderr.to_ascii_lowercase();
            if low.contains("authorization denied")
                || low.contains("operation not permitted")
                || low.contains("not authorized")
                || low.contains("unable to open")
            {
                return Err(op_err(
                    424,
                    "needs_full_disk_access",
                    "Grant this daemon Full Disk Access in macOS Settings",
                ));
            }
            return Err(op_err(
                500,
                "imessage_error",
                format!("chat.db: {}", stderr.trim()),
            ));
        }
        let text = out.stdout_text();
        if text.trim().is_empty() {
            return Ok(Vec::new());
        }
        serde_json::from_str::<Vec<Value>>(&text)
            .map_err(|e| op_err(500, "imessage_error", format!("chat.db: {e}")))
    }

    fn discover_self(&self) -> Result<String, OpError> {
        let rows = self.query(
            "SELECT account_login AS login FROM chat WHERE account_login IS NOT NULL AND account_login != '' GROUP BY account_login ORDER BY count(*) DESC LIMIT 1",
        )?;
        let Some(login) = rows.first().and_then(|r| r["login"].as_str()) else {
            return Ok(String::new());
        };
        let login = login.trim();
        let login = if login.len() > 2 && login.as_bytes()[1] == b':' {
            &login[2..]
        } else {
            login
        };
        Ok(normalize_handle(login))
    }

    /// Permission and readiness report. Never fails: every problem becomes
    /// a blocker naming the grant the owner must give.
    pub fn status(&self) -> Value {
        let _guard = self.lock.lock().unwrap();
        let mut state = match self.load_state() {
            Ok(state) => state,
            Err(err) => {
                return json!({
                    "platform": self.platform, "can_send": false, "can_receive": false,
                    "blockers": [err.code], "full_disk_access": "unknown",
                    "automation": self.automation.lock().unwrap().clone(),
                    "checkpoint": 0, "self_handle": "", "allowed_handles": [],
                });
            }
        };
        let automation = self.automation.lock().unwrap().clone();
        let mut blockers: Vec<String> = Vec::new();
        let mut full_disk_access = "unknown";
        let mut can_receive = false;
        if self.platform != "darwin" {
            blockers.push("unsupported_platform".to_string());
        } else {
            match self.discover_self() {
                Ok(handle) => {
                    full_disk_access = "granted";
                    can_receive = true;
                    if !handle.is_empty() && handle != state.self_handle {
                        state.self_handle = handle;
                        let _ = self.save_state(&state);
                    }
                }
                Err(err) => {
                    if err.code == "needs_full_disk_access" {
                        full_disk_access = "denied";
                    }
                    blockers.push(err.code.clone());
                    if err.code == "messages_not_configured" {
                        return json!({
                            "platform": self.platform, "can_send": false,
                            "can_receive": false, "blockers": blockers,
                            "full_disk_access": full_disk_access,
                            "automation": automation,
                            "checkpoint": state.checkpoint,
                            "self_handle": state.self_handle,
                            "allowed_handles": state.allowed_handles,
                        });
                    }
                }
            }
            if automation == "denied" {
                blockers.push("needs_automation_permission".to_string());
            }
        }
        let can_send =
            self.platform == "darwin" && automation != "denied" && which(&self.osascript).is_some();
        json!({
            "platform": self.platform,
            "can_send": can_send,
            "can_receive": can_receive,
            "blockers": blockers,
            "full_disk_access": full_disk_access,
            "automation": automation,
            "checkpoint": state.checkpoint,
            "self_handle": state.self_handle,
            "allowed_handles": state.allowed_handles,
        })
    }

    fn inbound(&self, after: Option<i64>, limit: i64) -> OpResult {
        self.platform_gate()?;
        let after = match after {
            Some(after) => after.max(0),
            None => {
                let _guard = self.lock.lock().unwrap();
                self.load_state()?.checkpoint.max(0)
            }
        };
        let limit = if limit <= 0 || limit > 200 {
            200
        } else {
            limit
        };
        // after/limit are validated integers; no caller text reaches SQL.
        let sql = format!(
            "SELECT m.ROWID AS rowid, COALESCE(h.id,'') AS handle, COALESCE(m.text,'') AS text, hex(m.attributedBody) AS body_hex, COALESCE(m.service,'') AS service, COALESCE(m.date,0) AS date FROM message m LEFT JOIN handle h ON h.ROWID = m.handle_id WHERE m.is_from_me = 0 AND m.ROWID > {after} ORDER BY m.ROWID ASC LIMIT {limit}"
        );
        let rows = self.query(&sql)?;
        let mut messages = Vec::new();
        let mut next = after;
        for row in rows {
            let row_id = row["rowid"].as_i64().unwrap_or(0);
            next = next.max(row_id);
            let mut text = row["text"].as_str().unwrap_or_default().trim().to_string();
            if text.is_empty() {
                text = attributed_text(row["body_hex"].as_str().unwrap_or_default());
            }
            if text.is_empty() {
                continue;
            }
            let date = row["date"].as_i64().unwrap_or(0);
            let at = if date == 0 {
                0
            } else if date > 1_000_000_000_000 {
                date / 1_000_000_000 + 978_307_200
            } else {
                date + 978_307_200
            };
            messages.push(json!({
                "row_id": row_id,
                "handle": normalize_handle(row["handle"].as_str().unwrap_or_default()),
                "text": text,
                "service": row["service"].as_str().unwrap_or_default(),
                "at": at,
            }));
        }
        Ok(json!({"ok": true, "messages": messages, "next": next}))
    }

    fn send(&self, to: Option<&str>, text: Option<&str>) -> OpResult {
        self.platform_gate()?;
        let text = text.unwrap_or_default();
        if text.trim().is_empty() || text.len() > 4000 || text.contains('\0') {
            return Err(op_err(
                400,
                "invalid_text",
                "Provide a non-empty message up to 4000 bytes",
            ));
        }
        let handle = {
            let _guard = self.lock.lock().unwrap();
            let mut state = self.load_state()?;
            let to = to.unwrap_or_default().trim();
            if to.is_empty() {
                if !state.self_handle.is_empty() {
                    state.self_handle.clone()
                } else {
                    let discovered = self.discover_self().unwrap_or_default();
                    if discovered.is_empty() {
                        return Err(op_err(
                            400,
                            "self_handle_unknown",
                            "Messages account handle could not be discovered",
                        ));
                    }
                    state.self_handle = discovered.clone();
                    let _ = self.save_state(&state);
                    discovered
                }
            } else {
                let handle = validate_handle(to)?;
                if handle != state.self_handle && !state.allowed_handles.contains(&handle) {
                    return Err(op_err(
                        403,
                        "handle_not_allowed",
                        "Recipient is not in the local Messages allowlist",
                    ));
                }
                handle
            }
        };
        let out = run_cli(
            &self.osascript,
            &[
                "-e".to_string(),
                IMESSAGE_SEND_SCRIPT.to_string(),
                handle,
                text.trim().to_string(),
            ],
            Duration::from_secs(25),
            None,
        )
        .map_err(|_| {
            op_err(
                503,
                "imessage_error",
                "Messages automation did not complete",
            )
        })?;
        if out.code != 0 {
            let stderr = out.stderr_text();
            if stderr.contains("-1743") || stderr.to_ascii_lowercase().contains("not authorized") {
                *self.automation.lock().unwrap() = "denied".to_string();
                return Err(op_err(
                    424,
                    "needs_automation_permission",
                    "Grant this daemon permission to automate Messages in macOS Settings",
                ));
            }
            return Err(op_err(
                500,
                "imessage_error",
                "Messages.app rejected the send",
            ));
        }
        *self.automation.lock().unwrap() = "granted".to_string();
        Ok(json!({"ok": true}))
    }

    /// One iMessage operation (`op` without the `imessage.` prefix).
    /// `list` is the task-named alias of Go/Python `inbound`.
    pub fn invoke(&self, op: &str, input: &Value) -> OpResult {
        match op {
            "status" => Ok(json!({"ok": true, "status": self.status()})),
            "send" => self.send(text_of(input, "to"), text_of(input, "text")),
            "inbound" | "list" => self.inbound(
                parse_int(input.get("after")),
                parse_int(input.get("limit")).unwrap_or(200),
            ),
            "ack" => {
                let Some(row_id) = parse_int(input.get("row_id")) else {
                    return Err(op_err(400, "input_invalid", "row_id required"));
                };
                let _guard = self.lock.lock().unwrap();
                let mut state = self.load_state()?;
                state.checkpoint = state.checkpoint.max(row_id);
                self.save_state(&state)?;
                Ok(json!({"ok": true, "checkpoint": state.checkpoint}))
            }
            "config" => {
                let _guard = self.lock.lock().unwrap();
                let mut state = self.load_state()?;
                if let Some(handles) = input.get("allowed_handles") {
                    let Some(handles) = handles.as_array() else {
                        return Err(op_err(
                            400,
                            "invalid_handle",
                            "allowed_handles must be a list",
                        ));
                    };
                    let mut clean: Vec<String> = Vec::new();
                    for handle in handles {
                        let Some(handle) = handle.as_str() else {
                            return Err(op_err(400, "invalid_handle", "invalid handle"));
                        };
                        let handle = validate_handle(handle)?;
                        if !clean.contains(&handle) {
                            clean.push(handle);
                        }
                    }
                    clean.sort();
                    state.allowed_handles = clean;
                    self.save_state(&state)?;
                }
                Ok(json!({"ok": true, "allowed_handles": state.allowed_handles}))
            }
            _ => Err(op_err(404, "not_found", "Unknown Messages operation")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "agentsam-rust-ops-test-{}-{}-{}",
            tag,
            std::process::id(),
            WRITE_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn filesystem_round_trip() {
        let dir = temp_dir("fs");
        let base = dir.to_string_lossy().into_owned();
        let invoke = |op: &str, mut input: Value| {
            input["base"] = json!(base);
            filesystem_invoke(op, &input)
        };
        // create -> read -> patch (version-checked) -> hash/stat/list/search
        let created = invoke("create", json!({"path": "a.txt", "content": "hello world"})).unwrap();
        assert_eq!(created["created"], true);
        let sha = created["sha256"].as_str().unwrap().to_string();
        assert_eq!(sha, sha256_hex(b"hello world"));
        // create again must fail, write without version/overwrite must fail
        assert!(invoke("create", json!({"path": "a.txt", "content": "x"})).is_err());
        let err = invoke("write", json!({"path": "a.txt", "content": "x"})).unwrap_err();
        assert_eq!(err.code, "filesystem_already_exists");
        assert_eq!(err.status, 409);
        let read = invoke("read", json!({"path": "a.txt"})).unwrap();
        assert_eq!(read["content"], "hello world");
        assert_eq!(read["version"], sha);
        let preview = invoke("preview", json!({"path": "a.txt"})).unwrap();
        assert_eq!(preview["encoding"], "base64");
        assert_eq!(
            base64_decode(preview["content"].as_str().unwrap()).unwrap(),
            b"hello world"
        );
        let patched = invoke(
            "patch",
            json!({"path": "a.txt", "expected_sha256": sha, "old_text": "world", "new_text": "rust"}),
        )
        .unwrap();
        assert_eq!(patched["patched"], true);
        // stale version now conflicts
        let err = invoke(
            "patch",
            json!({"path": "a.txt", "expected_sha256": sha, "old_text": "hello", "new_text": "hi"}),
        )
        .unwrap_err();
        assert_eq!(err.code, "version_conflict");
        let hashed = invoke("hash", json!({"path": "a.txt"})).unwrap();
        assert_eq!(hashed["sha256"], sha256_hex(b"hello rust"));
        let stat = invoke("stat", json!({"path": "a.txt"})).unwrap();
        assert_eq!(stat["entry"]["kind"], "file");
        assert_eq!(stat["entry"]["bytes"], 10);
        // mkdir + nested write + list depth + search name/content
        invoke("mkdir", json!({"path": "sub"})).unwrap();
        invoke(
            "write",
            json!({"path": "sub/b.txt", "content": "needle here"}),
        )
        .unwrap();
        let listed = invoke("list", json!({"path": ".", "depth": 2})).unwrap();
        let names: Vec<&str> = listed["entries"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["name"].as_str().unwrap())
            .collect();
        assert!(names.contains(&"a.txt") && names.contains(&"sub") && names.contains(&"b.txt"));
        let found = invoke(
            "search",
            json!({"path": ".", "q": "needle", "mode": "content"}),
        )
        .unwrap();
        assert_eq!(found["count"], 1);
        assert_eq!(found["matches"][0]["line"], 1);
        let found = invoke("search", json!({"path": ".", "q": "b.txt", "mode": "name"})).unwrap();
        assert_eq!(found["count"], 1);
        // regex search is explicit, never silently literal
        let err = invoke(
            "search",
            json!({"path": ".", "q": "n.*e", "mode": "content", "regex": true}),
        )
        .unwrap_err();
        assert_eq!(err.code, "search_regex_unsupported");
        // rename + remove, overwrite guard
        invoke(
            "rename",
            json!({"path": "sub/b.txt", "new_path": "sub/c.txt"}),
        )
        .unwrap();
        let err = invoke("rename", json!({"path": "a.txt", "new_path": "sub/c.txt"})).unwrap_err();
        assert_eq!(err.code, "filesystem_already_exists");
        invoke("remove", json!({"path": "sub", "recursive": true})).unwrap();
        assert!(!dir.join("sub").exists());
        // base64 write round-trip + capabilities shape
        let written = invoke(
            "write",
            json!({"path": "bin.dat", "content": base64_encode(&[0, 1, 2, 255]), "encoding": "base64"}),
        )
        .unwrap();
        assert_eq!(written["bytes"], 4);
        let caps = filesystem_invoke("capabilities", &json!({})).unwrap();
        assert_eq!(caps["engine"], "agentsamd-rust-fs-v1");
        assert_eq!(caps["workspace_required"], false);
        // path traversal normalizes lexically, staying an OS path
        let stat = invoke("stat", json!({"path": "sub/../a.txt"})).unwrap();
        assert_eq!(stat["entry"]["name"], "a.txt");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn process_list_and_kill_guards() {
        let listed = process_list(5000, "").unwrap();
        assert!(listed["total"].as_u64().unwrap() >= 1);
        let own = listed["processes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p["pid"].as_i64() == Some(std::process::id() as i64));
        assert!(own, "own pid must appear in the process table");
        for pid in [0, 1, std::process::id() as i64] {
            let err = process_kill(&json!({"pid": pid, "signal": "kill"})).unwrap_err();
            assert_eq!(err.code, "pid_protected");
        }
        let err = process_kill(&json!({"pid": 999999, "signal": "bogus"})).unwrap_err();
        assert_eq!(err.code, "signal_unsupported");
        // Spawn a sleeper, find it, kill it for real.
        let mut child = Command::new("sleep").arg("30").spawn().unwrap();
        let pid = child.id() as i64;
        let found = process_list(5000, "sleep 30").unwrap();
        assert!(found["processes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p["pid"].as_i64() == Some(pid)));
        let killed = process_kill(&json!({"pid": pid, "signal": "term"})).unwrap();
        assert_eq!(killed["sent"], true);
        assert!(child.wait().unwrap().code().is_none());
    }

    #[test]
    fn engine_probe_reports_reality() {
        let probe = engine_probe();
        let engines = &probe["engines"];
        for key in [
            "docker",
            "apple_container",
            "podman",
            "native_daemon",
            "rust_native",
            "python_native",
            "linux_namespaces",
        ] {
            assert!(engines[key].is_object(), "missing engine {key}");
            assert!(engines[key]["installed"].is_boolean(), "{key} installed");
        }
        assert_eq!(engines["rust_native"]["installed"], true);
        assert_eq!(engines["rust_native"]["running"], true);
        assert_eq!(
            engines["linux_namespaces"]["installed"],
            cfg!(target_os = "linux")
        );
        // available == installed keys, nothing invented
        for name in probe["available"].as_array().unwrap() {
            assert_eq!(engines[name.as_str().unwrap()]["installed"], true);
        }
        // an uninstalled engine says why instead of a bare false
        if engines["docker"]["installed"] == json!(false) {
            assert_eq!(engines["docker"]["reason"], "binary_not_found");
            assert_eq!(engines["docker"]["running"], false);
        }
    }

    fn fake_script(dir: &Path, name: &str, body: &str) -> PathBuf {
        let path = dir.join(name);
        std::fs::write(&path, body).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        path
    }

    #[cfg(unix)]
    #[test]
    fn imessage_send_list_and_grant_states_with_fakes() {
        let dir = temp_dir("imessage");
        let chat_db = dir.join("chat.db");
        std::fs::write(&chat_db, b"fake").unwrap();
        let log = dir.join("osascript.log");
        // Fake osascript: record argv, succeed. Handle/text must arrive as
        // separate argv entries after the script, never interpolated.
        let osascript = fake_script(
            &dir,
            "osascript",
            &format!(
                "#!/bin/sh\nprintf '%s\\n' \"$@\" > '{}'\nexit 0\n",
                log.display()
            ),
        );
        // Fake sqlite3: answer the self-handle and inbound queries.
        let sqlite = fake_script(
            &dir,
            "sqlite3",
            "#!/bin/sh\ncase \"$4\" in\n*account_login*) echo '[{\"login\":\"E:me@example.com\"}]' ;;\n*attributedBody*) echo '[{\"rowid\":7,\"handle\":\"+1 (555) 123-4567\",\"text\":\"hi there\",\"body_hex\":\"\",\"service\":\"iMessage\",\"date\":0},{\"rowid\":8,\"handle\":\"x@y.com\",\"text\":\"\",\"body_hex\":\"\",\"service\":\"iMessage\",\"date\":0}]' ;;\nesac\n",
        );
        let service = IMessageService::with_config(
            dir.join("imessage.json"),
            chat_db.clone(),
            "darwin",
            osascript.to_str().unwrap(),
            sqlite.to_str().unwrap(),
        );
        assert!(service.available());
        let status = service.invoke("status", &json!({})).unwrap();
        assert_eq!(status["status"]["full_disk_access"], "granted");
        assert_eq!(status["status"]["can_receive"], true);
        assert_eq!(status["status"]["can_send"], true);
        assert_eq!(status["status"]["self_handle"], "me@example.com");
        // allowlist: arbitrary recipient refused before osascript runs
        let err = service
            .invoke("send", &json!({"to": "+15550001111", "text": "hello"}))
            .unwrap_err();
        assert_eq!(err.code, "handle_not_allowed");
        assert!(!log.exists());
        service
            .invoke("config", &json!({"allowed_handles": ["+1 555 000 1111"]}))
            .unwrap();
        let sent = service
            .invoke(
                "send",
                &json!({"to": "+15550001111", "text": "hello \"quoted\" $HOME"}),
            )
            .unwrap();
        assert_eq!(sent["ok"], true);
        let argv = std::fs::read_to_string(&log).unwrap();
        assert!(argv.contains("+15550001111"), "handle as argv: {argv}");
        assert!(
            argv.contains("hello \"quoted\" $HOME"),
            "text as one argv entry: {argv}"
        );
        assert_eq!(service.status()["automation"], "granted");
        // list == inbound, checkpoint ack persists
        let listed = service.invoke("list", &json!({"after": 0})).unwrap();
        assert_eq!(listed["messages"].as_array().unwrap().len(), 1);
        assert_eq!(listed["messages"][0]["handle"], "+15551234567");
        assert_eq!(listed["next"], 8);
        let acked = service.invoke("ack", &json!({"row_id": 8})).unwrap();
        assert_eq!(acked["checkpoint"], 8);
        assert_eq!(service.status()["checkpoint"], 8);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn imessage_permission_and_platform_errors_are_explicit() {
        let dir = temp_dir("imessage-perm");
        let chat_db = dir.join("chat.db");
        std::fs::write(&chat_db, b"fake").unwrap();
        // sqlite3 denied by TCC-shaped stderr -> needs_full_disk_access
        let sqlite = fake_script(
            &dir,
            "sqlite3",
            "#!/bin/sh\necho 'Error: authorization denied' >&2\nexit 1\n",
        );
        let osascript = fake_script(
            &dir,
            "osascript",
            "#!/bin/sh\necho 'execution error: Not authorized (-1743)' >&2\nexit 1\n",
        );
        let service = IMessageService::with_config(
            dir.join("imessage.json"),
            chat_db,
            "darwin",
            osascript.to_str().unwrap(),
            sqlite.to_str().unwrap(),
        );
        let status = service.status();
        assert_eq!(status["full_disk_access"], "denied");
        assert_eq!(status["can_receive"], false);
        assert!(status["blockers"]
            .as_array()
            .unwrap()
            .contains(&json!("needs_full_disk_access")));
        // send to self (state-seeded) hits the automation gate
        std::fs::write(
            dir.join("imessage.json"),
            json!({"checkpoint": 0, "self_handle": "me@example.com", "allowed_handles": []})
                .to_string(),
        )
        .unwrap();
        let err = service.invoke("send", &json!({"text": "hi"})).unwrap_err();
        assert_eq!(err.code, "needs_automation_permission");
        assert_eq!(err.status, 424);
        assert_eq!(service.status()["automation"], "denied");
        // non-macOS: explicit unsupported_platform, status carries blocker
        let linux = IMessageService::with_config(
            dir.join("imessage.json"),
            dir.join("chat.db"),
            "linux",
            "osascript",
            "sqlite3",
        );
        assert!(!linux.available());
        assert_eq!(linux.status()["blockers"][0], "unsupported_platform");
        let err = linux.invoke("send", &json!({"text": "hi"})).unwrap_err();
        assert_eq!(err.code, "unsupported_platform");
        assert_eq!(err.status, 503);
        let err = linux.invoke("list", &json!({})).unwrap_err();
        assert_eq!(err.code, "unsupported_platform");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
