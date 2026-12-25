//! agentsamd daemon foundation — target/health/process supervision.
//!
//! Ownership: this module is the Rust mechanism layer for the machine
//! daemon (PTY/process supervision across local, remote, and sandbox
//! targets). It owns no authority: account/plugin authorization stays with
//! the account layer, session records stay with the session layer, and
//! provider adapters (Docker, Apple container, Cloudflare Sandbox/
//! Container, Google Cloud) create/start/stop the host this daemon runs
//! in or alongside. `daemon_server` serves the Rust listener/auth/exec/
//! process/PTY/filesystem/container/iMessage protocol at parity with the
//! Go and Python daemons. This is protocol parity, not a blind rewrite.

use serde::Serialize;
use std::collections::VecDeque;
use std::io::{Read, Write};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{SystemTime, UNIX_EPOCH};

pub const RUNTIME_SCHEMA: &str = "agentsam.runtime.v1";

/// Placement lane, mirroring Go `runtimeTarget` and runtime-protocol
/// target lanes. Placement describes where execution happens; it is not
/// an authority or reachability claim.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DaemonTarget {
    Unspecified,
    Local,
    Remote,
    Sandbox,
}

impl DaemonTarget {
    pub fn parse(value: &str) -> Result<Self, String> {
        // Placement lane only. Transport (ssh, cloudflare_tunnel), host
        // substrate (docker, apple_container) and implementation language
        // (go/rust/python) are separate axes — see runtime-protocol
        // schema.js. "localized" is the ownership spelling of "local".
        match value.trim().to_ascii_lowercase().replace('-', "_").as_str() {
            "" | "unspecified" => Ok(Self::Unspecified),
            "local" | "localized" => Ok(Self::Local),
            "remote" => Ok(Self::Remote),
            "sandbox" => Ok(Self::Sandbox),
            other => Err(format!(
                "invalid target {other:?}: choose local (alias localized), remote or sandbox"
            )),
        }
    }
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Unspecified => "unspecified",
            Self::Local => "local",
            Self::Remote => "remote",
            Self::Sandbox => "sandbox",
        }
    }
}

/// Host provider that created/started the environment. The daemon speaks
/// the same protocol in every host; adapters own host lifecycle.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum HostProvider {
    Local,
    Docker,
    AppleContainer,
    CloudflareSandbox,
    CloudflareContainer,
    GoogleCloud,
    Custom,
}

impl HostProvider {
    pub fn parse(value: &str) -> Result<Self, String> {
        // Canonical wire vocabulary is snake_case (runtime-protocol
        // adapters). Hyphenated spellings and the adapter name
        // "docker_engine" are accepted aliases, never emitted.
        match value.trim().to_ascii_lowercase().replace('-', "_").as_str() {
            "" | "local" => Ok(Self::Local),
            "docker" | "docker_engine" => Ok(Self::Docker),
            "apple_container" => Ok(Self::AppleContainer),
            "cloudflare_sandbox" => Ok(Self::CloudflareSandbox),
            "cloudflare_container" => Ok(Self::CloudflareContainer),
            "google_cloud" | "gcp" => Ok(Self::GoogleCloud),
            "custom" => Ok(Self::Custom),
            other => Err(format!(
                "invalid host provider {other:?}: choose local, docker, apple_container, cloudflare_sandbox, cloudflare_container, google_cloud or custom"
            )),
        }
    }
    /// Default placement lane for a host when the operator did not say.
    pub fn default_target(&self) -> DaemonTarget {
        match self {
            Self::Local | Self::Docker | Self::AppleContainer => DaemonTarget::Local,
            Self::CloudflareSandbox | Self::CloudflareContainer => DaemonTarget::Sandbox,
            Self::GoogleCloud => DaemonTarget::Remote,
            Self::Custom => DaemonTarget::Unspecified,
        }
    }
}

/// Health receipt with Go agentsamd field parity (`language`/`runtime`
/// report the implementation honestly during migration).
#[derive(Debug, Clone, Serialize)]
pub struct DaemonHealth {
    pub ok: bool,
    pub schema: &'static str,
    pub result_schema: &'static str,
    pub implementation: &'static str,
    pub role: &'static str,
    pub language: &'static str,
    pub version: &'static str,
    pub service: &'static str,
    pub runtime: &'static str,
    pub target: DaemonTarget,
    pub host_provider: HostProvider,
    pub pid: u32,
    pub capabilities: Vec<&'static str>,
}

/// Capabilities the Rust daemon server (`daemon_server`) actually serves.
/// PTY sessions and process-table control are Unix-only; everything listed
/// here has a live route behind it. Probed substrates (docker, Apple
/// container, iMessage grants) are reported with their state by
/// `/v1/capabilities`, not as bare health names.
pub fn served_capabilities() -> Vec<&'static str> {
    #[cfg(unix)]
    {
        vec![
            "exec",
            "process",
            "process.control",
            "filesystem",
            "hash",
            "inspect",
            "engines",
            "pty",
            "pty.sessions",
            "pty.io",
        ]
    }
    #[cfg(not(unix))]
    {
        vec![
            "exec",
            "process",
            "filesystem",
            "hash",
            "inspect",
            "engines",
        ]
    }
}

pub fn daemon_health(target: DaemonTarget, host_provider: HostProvider) -> DaemonHealth {
    DaemonHealth {
        ok: true,
        schema: RUNTIME_SCHEMA,
        result_schema: "agentsam.runtime.health.v1",
        implementation: "agentsamd",
        role: "machine",
        language: "rust",
        version: env!("CARGO_PKG_VERSION"),
        service: "agentsamd",
        runtime: "rust",
        target,
        host_provider,
        pid: std::process::id(),
        capabilities: served_capabilities(),
    }
}

const OUTPUT_CAP: usize = 64 * 1024;

/// One supervised child process. The durable session record (id, cwd,
/// reattach policy) belongs to the session layer; this handle is the
/// live mechanism: PID, bounded output buffer, status, kill/wait.
pub struct SupervisedProcess {
    pub pid: u32,
    pub command: Vec<String>,
    child: Child,
    output: Arc<Mutex<VecDeque<u8>>>,
    started_at_unix_ms: u128,
}

#[derive(Debug, Clone, Serialize)]
pub struct ProcessStatus {
    pub pid: u32,
    pub running: bool,
    pub exit_code: Option<i32>,
    pub started_at_unix_ms: u128,
    pub output_bytes_buffered: usize,
}

impl SupervisedProcess {
    pub fn spawn(program: &str, args: &[&str], cwd: Option<&str>) -> std::io::Result<Self> {
        Self::spawn_with_env(program, args, cwd, &std::collections::HashMap::new())
    }

    pub fn spawn_with_env(
        program: &str,
        args: &[&str],
        cwd: Option<&str>,
        env: &std::collections::HashMap<String, String>,
    ) -> std::io::Result<Self> {
        let mut command = Command::new(program);
        command
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(dir) = cwd {
            command.current_dir(dir);
        }
        for (key, value) in env {
            command.env(key, value);
        }
        let argv: Vec<String> = std::iter::once(program.to_string())
            .chain(args.iter().map(|a| a.to_string()))
            .collect();
        let mut child = command.spawn()?;
        let pid = child.id();
        let output = Arc::new(Mutex::new(VecDeque::new()));
        let streams: Vec<Option<Box<dyn Read + Send>>> = vec![
            child
                .stdout
                .take()
                .map(|s| Box::new(s) as Box<dyn Read + Send>),
            child
                .stderr
                .take()
                .map(|s| Box::new(s) as Box<dyn Read + Send>),
        ];
        for stream in streams {
            if let Some(mut pipe) = stream {
                let sink = Arc::clone(&output);
                thread::spawn(move || {
                    let mut buf = [0u8; 4096];
                    loop {
                        match pipe.read(&mut buf) {
                            Ok(0) | Err(_) => break,
                            Ok(n) => {
                                let mut guard = sink.lock().unwrap();
                                guard.extend(&buf[..n]);
                                while guard.len() > OUTPUT_CAP {
                                    guard.pop_front();
                                }
                            }
                        }
                    }
                });
            }
        }
        Ok(Self {
            pid,
            command: argv,
            child,
            output,
            started_at_unix_ms: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0),
        })
    }

    pub fn write_stdin(&mut self, bytes: &[u8]) -> std::io::Result<()> {
        match self.child.stdin.as_mut() {
            Some(stdin) => {
                stdin.write_all(bytes)?;
                stdin.flush()
            }
            None => Err(std::io::Error::new(
                std::io::ErrorKind::BrokenPipe,
                "stdin closed",
            )),
        }
    }

    pub fn output_snapshot(&self) -> Vec<u8> {
        self.output.lock().unwrap().iter().copied().collect()
    }

    pub fn status(&mut self) -> ProcessStatus {
        let exit = self.child.try_wait().ok().flatten();
        ProcessStatus {
            pid: self.pid,
            running: exit.is_none(),
            exit_code: exit.and_then(|s| s.code()),
            started_at_unix_ms: self.started_at_unix_ms,
            output_bytes_buffered: self.output.lock().unwrap().len(),
        }
    }

    pub fn kill(&mut self) -> std::io::Result<()> {
        self.child.kill()
    }

    pub fn started_at_unix_ms(&self) -> u128 {
        self.started_at_unix_ms
    }

    /// Python supervised `stop`: SIGTERM, brief grace, then SIGKILL.
    pub fn stop(&mut self) -> std::io::Result<Option<i32>> {
        if self.child.try_wait()?.is_none() {
            #[cfg(unix)]
            unsafe {
                libc::kill(self.pid as i32, libc::SIGTERM);
            }
            #[cfg(not(unix))]
            let _ = self.child.kill();
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
            while std::time::Instant::now() < deadline {
                if self.child.try_wait()?.is_some() {
                    break;
                }
                thread::sleep(std::time::Duration::from_millis(10));
            }
            if self.child.try_wait()?.is_none() {
                let _ = self.child.kill();
            }
        }
        self.wait()
    }

    pub fn wait(&mut self) -> std::io::Result<Option<i32>> {
        Ok(self.child.wait()?.code())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn target_parse_matches_go() {
        assert_eq!(DaemonTarget::parse("").unwrap(), DaemonTarget::Unspecified);
        assert_eq!(DaemonTarget::parse(" local ").unwrap(), DaemonTarget::Local);
        assert_eq!(DaemonTarget::parse("remote").unwrap(), DaemonTarget::Remote);
        assert_eq!(
            DaemonTarget::parse("sandbox").unwrap(),
            DaemonTarget::Sandbox
        );
        assert_eq!(
            DaemonTarget::parse("localized").unwrap(),
            DaemonTarget::Local
        );
        assert!(DaemonTarget::parse("moon").is_err());
    }

    #[test]
    fn provider_default_targets() {
        assert_eq!(HostProvider::Docker.default_target(), DaemonTarget::Local);
        assert_eq!(
            HostProvider::AppleContainer.default_target(),
            DaemonTarget::Local
        );
        assert_eq!(
            HostProvider::CloudflareSandbox.default_target(),
            DaemonTarget::Sandbox
        );
        assert_eq!(
            HostProvider::GoogleCloud.default_target(),
            DaemonTarget::Remote
        );
        assert_eq!(
            HostProvider::parse("cloudflare-container").unwrap(),
            HostProvider::CloudflareContainer
        );
        assert_eq!(
            HostProvider::parse("docker_engine").unwrap(),
            HostProvider::Docker
        );
        assert!(HostProvider::parse("nope").is_err());
    }

    #[test]
    fn health_has_go_parity_fields() {
        let health = daemon_health(DaemonTarget::Sandbox, HostProvider::CloudflareContainer);
        let json = serde_json::to_value(&health).unwrap();
        for key in [
            "ok",
            "schema",
            "implementation",
            "role",
            "language",
            "version",
            "service",
            "runtime",
            "target",
        ] {
            assert!(json.get(key).is_some(), "missing {key}");
        }
        assert_eq!(json["schema"], "agentsam.runtime.v1");
        assert_eq!(json["target"], "sandbox");
        assert_eq!(json["language"], "rust");
    }

    #[test]
    fn supervises_child_process() {
        let mut proc = SupervisedProcess::spawn("sh", &["-c", "printf hello"], None).unwrap();
        assert!(proc.pid > 0);
        assert_eq!(proc.wait().unwrap(), Some(0));
        // Reader threads may lag process exit briefly.
        for _ in 0..50 {
            if proc.output_snapshot() == b"hello" {
                break;
            }
            thread::sleep(std::time::Duration::from_millis(10));
        }
        assert_eq!(proc.output_snapshot(), b"hello");
        let status = proc.status();
        assert!(!status.running);
        assert_eq!(status.exit_code, Some(0));
    }
}
