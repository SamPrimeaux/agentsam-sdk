//! Bounded command-hook execution. The host still owns authorization.
use crate::{Definition, Envelope, Handler, HookError, Output};
use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
#[cfg(not(unix))]
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    mpsc,
};
#[cfg(not(unix))]
use std::thread;
use std::time::{Duration, Instant};

const DEFAULT_OUTPUT_BYTES: usize = 1_048_576;
const MAX_OUTPUT_BYTES: usize = 16_777_216;
const DEFAULT_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_TIMEOUT: Duration = Duration::from_secs(600);
const PORTABLE_ENV_KEYS: &[&str] = &[
    "PATH",
    "Path",
    "PATHEXT",
    "SYSTEMROOT",
    "WINDIR",
    "HOME",
    "USERPROFILE",
    "TMPDIR",
    "TMP",
    "TEMP",
    "LANG",
    "LC_ALL",
];

#[derive(Debug, Clone)]
pub struct CommandOptions {
    pub command: String,
    pub args: Vec<String>,
    pub cwd: Option<PathBuf>,
    pub env: BTreeMap<String, String>,
    pub inherit_environment: bool,
    pub max_output_bytes: usize,
}

impl CommandOptions {
    /// Compatibility entry point; applies the same default deadline as Node.
    pub fn handler(self) -> Handler {
        self.handler_with_timeout(DEFAULT_TIMEOUT)
    }

    /// Configure the actual subprocess deadline, not just callback metadata.
    pub fn handler_with_timeout(self, timeout: Duration) -> Handler {
        Arc::new(move |envelope| self.execute(envelope, timeout))
    }

    /// Construct a definition with the subprocess deadline and metadata aligned.
    pub fn definition(self, id: impl Into<String>, timeout: Duration) -> Definition {
        let mut definition = Definition::new(id, self.handler_with_timeout(timeout));
        definition.timeout = timeout;
        definition
    }

    fn execute(&self, envelope: &Envelope, timeout: Duration) -> Result<Option<Output>, HookError> {
        if self.command.trim().is_empty() {
            return Err(HookError::new("hook_command_required"));
        }
        if timeout < Duration::from_millis(1) || timeout > MAX_TIMEOUT {
            return Err(HookError::new("invalid_hook_command_timeout"));
        }
        let limit = if self.max_output_bytes == 0 {
            DEFAULT_OUTPUT_BYTES
        } else {
            self.max_output_bytes
        };
        if limit > MAX_OUTPUT_BYTES {
            return Err(HookError::new("invalid_hook_command_output_limit"));
        }
        for key in self.env.keys() {
            let mut bytes = key.bytes();
            if !bytes
                .next()
                .is_some_and(|b| b.is_ascii_alphabetic() || b == b'_')
                || !bytes.all(|b| b.is_ascii_alphanumeric() || b == b'_')
            {
                return Err(HookError::new("invalid_hook_environment_key"));
            }
        }
        let mut payload = serde_json::to_vec(envelope)
            .map_err(|_| HookError::new("hook_command_failed:serialize_envelope"))?;
        payload.push(b'\n');

        let mut command = Command::new(&self.command);
        command
            .args(&self.args)
            .current_dir(
                self.cwd
                    .as_deref()
                    .unwrap_or_else(|| Path::new(&envelope.cwd)),
            )
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if !self.inherit_environment {
            command.env_clear();
            for key in PORTABLE_ENV_KEYS {
                if let Some(value) = std::env::var_os(key) {
                    command.env(key, value);
                }
            }
        }
        command.envs(&self.env);
        // A separate group lets Unix terminate descendants retaining a pipe.
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }

        let started = Instant::now();
        let mut child = command.spawn().map_err(|error| {
            HookError::new(format!("hook_command_spawn_failed:{:?}", error.kind()))
        })?;
        let result = collect(&mut child, payload, limit, started, timeout);
        if result.is_err() {
            terminate(&mut child);
        }
        let stdout = result?;
        let text = std::str::from_utf8(&stdout)
            .map_err(|_| HookError::new("hook_command_invalid_json:invalid_utf8"))?;
        match text.lines().rev().find(|line| !line.trim().is_empty()) {
            None => Ok(None),
            Some(line) => serde_json::from_str(line)
                .map(Some)
                .map_err(|_| HookError::new("hook_command_invalid_json")),
        }
    }
}

// Unix uses one readiness loop, with no detached pipe-reader threads. It remains
// bounded even when a descendant leaves the original process group.
#[cfg(unix)]
fn collect(
    child: &mut Child,
    payload: Vec<u8>,
    limit: usize,
    started: Instant,
    timeout: Duration,
) -> Result<Vec<u8>, HookError> {
    use std::os::fd::AsRawFd;

    fn nonblocking(fd: libc::c_int) -> Result<(), HookError> {
        // SAFETY: fd belongs to a live pipe; preserve the existing status flags.
        let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
        if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0 {
            return Err(HookError::new("hook_command_failed:configure_pipe"));
        }
        Ok(())
    }

    let mut stdin = child.stdin.take();
    let mut stdout = child.stdout.take();
    let mut stderr = child.stderr.take();
    if stdin.is_none() || stdout.is_none() || stderr.is_none() {
        return Err(HookError::new("hook_command_failed:missing_pipe"));
    }
    for fd in [
        stdin.as_ref().unwrap().as_raw_fd(),
        stdout.as_ref().unwrap().as_raw_fd(),
        stderr.as_ref().unwrap().as_raw_fd(),
    ] {
        nonblocking(fd)?;
    }

    let mut sent = 0;
    let mut total = 0;
    let mut output = Vec::new();
    let mut buf = [0_u8; 8192];
    loop {
        let remaining = timeout.saturating_sub(started.elapsed());
        if remaining.is_zero() {
            return Err(HookError::new(format!(
                "hook_command_timeout:{}",
                timeout.as_millis()
            )));
        }
        let pipes_closed = stdin.is_none() && stdout.is_none() && stderr.is_none();
        if pipes_closed {
            if let Some(status) = child.try_wait().map_err(|error| {
                HookError::new(format!("hook_command_failed:wait:{:?}", error.kind()))
            })? {
                if !status.success() {
                    return Err(HookError::new(format!(
                        "hook_command_failed:exit={}",
                        status
                            .code()
                            .map_or_else(|| "signal".into(), |code| code.to_string())
                    )));
                }
                return Ok(output);
            }
        }
        let mut fds = [
            libc::pollfd {
                fd: stdin.as_ref().map_or(-1, AsRawFd::as_raw_fd),
                events: libc::POLLOUT,
                revents: 0,
            },
            libc::pollfd {
                fd: stdout.as_ref().map_or(-1, AsRawFd::as_raw_fd),
                events: libc::POLLIN,
                revents: 0,
            },
            libc::pollfd {
                fd: stderr.as_ref().map_or(-1, AsRawFd::as_raw_fd),
                events: libc::POLLIN,
                revents: 0,
            },
        ];
        // Once pipes close, periodically check the process; otherwise wait for
        // readiness or the deadline without busy polling.
        let wait_ms = if pipes_closed {
            remaining.as_millis().clamp(1, 10)
        } else {
            remaining.as_millis().max(1)
        };
        // SAFETY: fds is a live fixed-size pollfd array and its length is exact.
        let ready = unsafe {
            libc::poll(
                fds.as_mut_ptr(),
                fds.len() as libc::nfds_t,
                wait_ms as libc::c_int,
            )
        };
        if ready < 0 {
            let error = std::io::Error::last_os_error();
            if error.kind() == std::io::ErrorKind::Interrupted {
                continue;
            }
            return Err(HookError::new(format!(
                "hook_command_failed:poll:{:?}",
                error.kind()
            )));
        }
        if ready == 0 {
            continue;
        }
        if fds[0].revents != 0 {
            if let Some(pipe) = stdin.as_mut() {
                match pipe.write(&payload[sent..]) {
                    Ok(0) => return Err(HookError::new("hook_command_failed:stdin_write_zero")),
                    Ok(count) => {
                        sent += count;
                        if sent == payload.len() {
                            stdin = None;
                        }
                    }
                    Err(error)
                        if matches!(
                            error.kind(),
                            std::io::ErrorKind::Interrupted | std::io::ErrorKind::WouldBlock
                        ) => {}
                    Err(error) => {
                        return Err(HookError::new(format!(
                            "hook_command_failed:write:{:?}",
                            error.kind()
                        )))
                    }
                }
            }
        }

        // Each stream is drained in bounded chunks; check the combined ceiling
        // before retaining any stdout. Stderr is counted and never persisted.
        fn read_chunk(stream: &mut impl Read, buf: &mut [u8]) -> Result<Option<usize>, HookError> {
            match stream.read(buf) {
                Ok(count) => Ok(Some(count)),
                Err(error)
                    if matches!(
                        error.kind(),
                        std::io::ErrorKind::Interrupted | std::io::ErrorKind::WouldBlock
                    ) =>
                {
                    Ok(None)
                }
                Err(error) => Err(HookError::new(format!(
                    "hook_command_failed:read:{:?}",
                    error.kind()
                ))),
            }
        }
        if fds[1].revents != 0 {
            if let Some(pipe) = stdout.as_mut() {
                if let Some(count) = read_chunk(pipe, &mut buf)? {
                    total += count;
                    if total > limit {
                        return Err(HookError::new(format!(
                            "hook_command_output_limit_exceeded:{limit}"
                        )));
                    }
                    if count == 0 {
                        stdout = None;
                    } else {
                        output.extend_from_slice(&buf[..count]);
                    }
                }
            }
        }
        if fds[2].revents != 0 {
            if let Some(pipe) = stderr.as_mut() {
                if let Some(count) = read_chunk(pipe, &mut buf)? {
                    total += count;
                    if total > limit {
                        return Err(HookError::new(format!(
                            "hook_command_output_limit_exceeded:{limit}"
                        )));
                    }
                    if count == 0 {
                        stderr = None;
                    }
                }
            }
        }
    }
}

#[cfg(not(unix))]
enum Event {
    Input(Result<(), HookError>),
    Stdout(Result<Vec<u8>, HookError>),
    Stderr(Result<Vec<u8>, HookError>),
}

#[cfg(not(unix))]
fn drain(
    mut stream: impl Read,
    total: &AtomicUsize,
    limit: usize,
    retain: bool,
) -> Result<Vec<u8>, HookError> {
    let mut output = Vec::new();
    let mut buffer = [0_u8; 8192];
    loop {
        let count = match stream.read(&mut buffer) {
            Ok(0) => return Ok(output),
            Ok(count) => count,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => {
                return Err(HookError::new(format!(
                    "hook_command_failed:read:{:?}",
                    error.kind()
                )))
            }
        };
        if total
            .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |used| {
                used.checked_add(count).filter(|next| *next <= limit)
            })
            .is_err()
        {
            return Err(HookError::new(format!(
                "hook_command_output_limit_exceeded:{limit}"
            )));
        }
        if retain {
            output.extend_from_slice(&buffer[..count]);
        }
    }
}

#[cfg(not(unix))]
fn collect(
    child: &mut Child,
    payload: Vec<u8>,
    limit: usize,
    started: Instant,
    timeout: Duration,
) -> Result<Vec<u8>, HookError> {
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| HookError::new("hook_command_failed:stdin"))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| HookError::new("hook_command_failed:stdout"))?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| HookError::new("hook_command_failed:stderr"))?;
    let (tx, rx) = mpsc::channel();
    let total = Arc::new(AtomicUsize::new(0));
    // All three pipes are serviced concurrently. A child that never reads stdin
    // or floods either output cannot stop the supervisor from enforcing limits.
    let out_tx = tx.clone();
    let out_total = Arc::clone(&total);
    thread::Builder::new()
        .spawn(move || {
            let result = drain(stdout, &out_total, limit, true);
            let _ = out_tx.send(Event::Stdout(result));
        })
        .map_err(|_| HookError::new("hook_command_failed:stdout_worker"))?;
    let err_tx = tx.clone();
    thread::Builder::new()
        .spawn(move || {
            // Count stderr but never retain diagnostics that may contain secrets.
            let result = drain(stderr, &total, limit, false);
            let _ = err_tx.send(Event::Stderr(result));
        })
        .map_err(|_| HookError::new("hook_command_failed:stderr_worker"))?;
    thread::Builder::new()
        .spawn(move || {
            let result = stdin.write_all(&payload).map_err(|error| {
                HookError::new(format!("hook_command_failed:write:{:?}", error.kind()))
            });
            drop(stdin);
            let _ = tx.send(Event::Input(result));
        })
        .map_err(|_| HookError::new("hook_command_failed:stdin_worker"))?;

    let mut output = None;
    let mut input_done = false;
    let mut stderr_done = false;
    let mut status = None;
    loop {
        let remaining = timeout.saturating_sub(started.elapsed());
        if remaining.is_zero() {
            return Err(HookError::new(format!(
                "hook_command_timeout:{}",
                timeout.as_millis()
            )));
        }
        if status.is_none() {
            status = child.try_wait().map_err(|error| {
                HookError::new(format!("hook_command_failed:wait:{:?}", error.kind()))
            })?;
        }
        if input_done && stderr_done && output.is_some() {
            if let Some(exit) = status {
                if !exit.success() {
                    return Err(HookError::new(format!(
                        "hook_command_failed:exit={}",
                        exit.code()
                            .map_or_else(|| "signal".into(), |code| code.to_string())
                    )));
                }
                return Ok(output.take().unwrap());
            }
        }
        match rx.recv_timeout(remaining.min(Duration::from_millis(5))) {
            Ok(Event::Input(result)) => {
                result?;
                input_done = true;
            }
            Ok(Event::Stdout(result)) => {
                output = Some(result?);
            }
            Ok(Event::Stderr(result)) => {
                result?;
                stderr_done = true;
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected)
                if input_done && stderr_done && output.is_some() =>
            {
                thread::sleep(remaining.min(Duration::from_millis(5)));
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                return Err(HookError::new("hook_command_failed:pipe_worker"))
            }
        }
    }
}

fn terminate(child: &mut Child) {
    #[cfg(unix)]
    {
        // The group is created by this invocation; a negative pid addresses it.
        // SAFETY: kill takes an integer process group ID and a constant signal.
        unsafe {
            libc::kill(-(child.id() as libc::pid_t), libc::SIGKILL);
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}
