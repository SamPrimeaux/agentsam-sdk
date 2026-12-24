//! Canonical `container.*` operations over the container substrates on this
//! machine: Apple Container CLI and Docker CLI. Go `containerapi` parity for
//! operation IDs, input/result shapes, validation and error codes (Go's
//! Docker backend speaks the Engine API; this one drives the Docker CLI to
//! the same semantics). No silent fallback: naming an unavailable provider
//! fails, several ready providers require an explicit choice, and one ID on
//! two substrates is ambiguous until the caller names a provider. Nothing
//! starts a substrate service except `container.start` with
//! `scope: "provider"` on an explicit request.

use crate::daemon_ops::{op_err, run_cli, scrubbed_env, which, OpError, OpResult};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub const PROVIDER_APPLE: &str = "apple_container";
pub const PROVIDER_DOCKER: &str = "docker";
const LABEL_MANAGED: &str = "agentsam.managed";
const CLI_TIMEOUT: Duration = Duration::from_secs(120);
const PROBE_TIMEOUT: Duration = Duration::from_secs(5);

// ------------------------------------------------------------- validation
// Values reach substrate CLIs as argv. None go through a shell, but a value
// starting with "-" would parse as an option and a comma inside --mount
// would add options; these checks keep every caller value a plain value
// (Go validate.go).

fn valid_id(id: &str) -> Result<(), String> {
    let mut chars = id.chars();
    let ok = id.len() <= 128
        && chars
            .next()
            .map(|c| c.is_ascii_alphanumeric())
            .unwrap_or(false)
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'));
    if ok {
        Ok(())
    } else {
        Err(format!("invalid container id {id:?}"))
    }
}

fn valid_shell(shell: &str) -> Result<(), String> {
    let ok = shell.len() <= 128
        && shell
            .chars()
            .next()
            .map(|c| c.is_ascii_alphanumeric() || c == '/')
            .unwrap_or(false)
        && shell
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '/' | '-'));
    if ok {
        Ok(())
    } else {
        Err(format!("invalid shell {shell:?}"))
    }
}

fn valid_path_value(label: &str, path: &str) -> Result<(), String> {
    if !path.starts_with('/') || path.chars().any(|c| matches!(c, ',' | '\n' | '\r' | '\0')) {
        return Err(format!(
            "{label} must be an absolute path without commas or control characters"
        ));
    }
    Ok(())
}

fn valid_port(label: &str, port: &str) -> Result<(), String> {
    match port.parse::<u32>() {
        Ok(n) if (1..=65535).contains(&n) => Ok(()),
        _ => Err(format!("{label} must be a port number")),
    }
}

#[derive(Default, Clone)]
struct CreateSpec {
    name: String,
    image: String,
    command: Vec<String>,
    env: Vec<(String, String)>,
    labels: Vec<(String, String)>,
    working_dir: String,
    cpus: f64,
    memory_bytes: i64,
    mounts: Vec<(String, String, bool)>,
    ports: Vec<(String, String, String, String)>, // hostIp, hostPort, containerPort, protocol
    read_only: bool,
    auto_remove: bool,
    start: Option<bool>,
    keep_alive: Option<bool>,
}

impl CreateSpec {
    fn validate(&self) -> Result<(), String> {
        let image_ok = self.image.len() <= 255
            && self
                .image
                .chars()
                .next()
                .map(|c| c.is_ascii_alphanumeric())
                .unwrap_or(false)
            && self.image.chars().all(|c| {
                c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '/' | ':' | '@' | '+' | '-')
            });
        if !image_ok {
            return Err(format!("invalid image reference {:?}", self.image));
        }
        if !self.name.is_empty() {
            valid_id(&self.name)?;
        }
        if !(0.0..=256.0).contains(&self.cpus) || self.memory_bytes < 0 {
            return Err("cpus and memoryBytes must be positive".to_string());
        }
        if !self.working_dir.is_empty() {
            valid_path_value("workingDir", &self.working_dir)?;
        }
        for (key, value) in &self.env {
            let key_ok = key.len() <= 128
                && key
                    .chars()
                    .next()
                    .map(|c| c.is_ascii_alphabetic() || c == '_')
                    .unwrap_or(false)
                && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
            if !key_ok || value.chars().any(|c| matches!(c, '\n' | '\r' | '\0')) {
                return Err(format!("invalid environment entry {key:?}"));
            }
        }
        for (key, value) in &self.labels {
            let key_ok = key.len() <= 128
                && key
                    .chars()
                    .next()
                    .map(|c| c.is_ascii_alphanumeric())
                    .unwrap_or(false)
                && key
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-' | '/'));
            if !key_ok
                || key == LABEL_MANAGED
                || value.chars().any(|c| matches!(c, '\n' | '\r' | '\0'))
            {
                return Err(format!("invalid label {key:?}"));
            }
        }
        for (source, target, _) in &self.mounts {
            valid_path_value("mount source", source)?;
            valid_path_value("mount target", target)?;
        }
        for (host_ip, host_port, container_port, protocol) in &self.ports {
            valid_port("hostPort", host_port)?;
            valid_port("containerPort", container_port)?;
            if !host_ip.is_empty()
                && !(host_ip.len() >= 2
                    && host_ip.len() <= 45
                    && host_ip
                        .chars()
                        .all(|c| c.is_ascii_hexdigit() || c == ':' || c == '.'))
            {
                return Err(format!("invalid hostIp {host_ip:?}"));
            }
            if !protocol.is_empty() && protocol != "tcp" && protocol != "udp" {
                return Err("protocol must be tcp or udp".to_string());
            }
        }
        if self.command.iter().any(|c| c.contains('\0')) {
            return Err("command contains a NUL byte".to_string());
        }
        Ok(())
    }
}

// ------------------------------------------------------------- status

#[derive(Clone)]
pub struct ProviderStatus {
    pub provider: &'static str,
    pub ready: bool,
    pub state: String,
    pub version: String,
    pub detail: String,
    pub remediation: String,
    pub can_prepare: bool,
}

impl ProviderStatus {
    fn new(provider: &'static str) -> Self {
        Self {
            provider,
            ready: false,
            state: String::new(),
            version: String::new(),
            detail: String::new(),
            remediation: String::new(),
            can_prepare: false,
        }
    }
    pub fn to_value(&self) -> Value {
        let mut out = json!({
            "provider": self.provider,
            "ready": self.ready,
            "state": self.state,
            "canPrepare": self.can_prepare,
        });
        if !self.version.is_empty() {
            out["version"] = json!(self.version);
        }
        if !self.detail.is_empty() {
            out["detail"] = json!(self.detail);
        }
        if !self.remediation.is_empty() {
            out["remediation"] = json!(self.remediation);
        }
        out
    }
    fn describe(&self) -> String {
        let mut msg = format!("{} is {}", self.provider, self.state.replace('_', " "));
        if !self.detail.is_empty() {
            msg += &format!(": {}", self.detail);
        }
        if !self.remediation.is_empty() {
            msg += &format!(" {}", self.remediation);
        }
        msg
    }
}

// ------------------------------------------------------------- backends

trait Backend: Send + Sync {
    fn provider(&self) -> &'static str;
    fn status(&self) -> ProviderStatus;
    fn prepare(&self) -> Result<(), String>;
    fn list(&self) -> Result<Vec<Value>, String>;
    fn inspect(&self, id: &str) -> Result<Value, String>;
    fn create(&self, spec: &CreateSpec) -> Result<String, String>;
    fn start(&self, id: &str) -> Result<(), String>;
    fn stop(&self, id: &str) -> Result<(), String>;
    fn delete(&self, id: &str, force: bool) -> Result<(), String>;
    fn logs(&self, id: &str, tail: i64) -> Result<String, String>;
    fn shell_command(&self, id: &str, shell: &str) -> Vec<String>;
}

fn run_backend_cli(
    bin: &str,
    args: &[String],
    timeout: Duration,
    extra_env_keys: &[&str],
) -> Result<String, String> {
    let env = scrubbed_env(extra_env_keys);
    let out = run_cli(bin, args, timeout, Some(&env))?;
    if out.code != 0 {
        let stderr = out.stderr_text();
        let message = stderr.trim();
        return Err(if message.is_empty() {
            format!("{bin} exited with code {}", out.code)
        } else {
            message.to_string()
        });
    }
    Ok(out.stdout_text())
}

fn args_of(parts: &[&str]) -> Vec<String> {
    parts.iter().map(|s| s.to_string()).collect()
}

fn container_value(
    id: &str,
    provider: &str,
    image: &str,
    state: &str,
    extra: Map<String, Value>,
) -> Value {
    let mut out = Map::new();
    out.insert("id".into(), json!(id));
    out.insert("provider".into(), json!(provider));
    out.insert("image".into(), json!(image));
    out.insert("state".into(), json!(state));
    let managed = extra
        .get("labels")
        .and_then(|labels| labels.get(LABEL_MANAGED))
        .map(|v| v == &json!("true"))
        .unwrap_or(false);
    for (key, value) in extra {
        out.insert(key, value);
    }
    out.insert("managed".into(), json!(managed));
    Value::Object(out)
}

fn labels_value(labels: &[(String, String)]) -> Value {
    let mut map = Map::new();
    for (key, value) in labels {
        map.insert(key.clone(), json!(value));
    }
    Value::Object(map)
}

// ---- Apple Container CLI (Go apple.go parity)

pub struct AppleBackend {
    binary: Option<PathBuf>,
    host: Option<(String, String, String)>, // (os, arch, macOS version)
}

const APPLE_INSTALL_PATHS: &[&str] = &[
    "/opt/homebrew/bin/container",
    "/usr/local/bin/container",
    "/usr/bin/container",
];
const APPLE_REMEDY_INSTALL: &str =
    "Install Apple's container tool from https://github.com/apple/container/releases, then check again.";

/// Regular executable that neither it nor its directory lets group/others
/// modify (Go `trustedFile`).
fn trusted_file(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let Ok(info) = std::fs::metadata(path) else {
            return false;
        };
        let mode = info.permissions().mode();
        if !info.is_file() || mode & 0o111 == 0 || mode & 0o022 != 0 {
            return false;
        }
        match path.parent().and_then(|dir| std::fs::metadata(dir).ok()) {
            Some(dir) => dir.permissions().mode() & 0o002 == 0,
            None => false,
        }
    }
    #[cfg(not(unix))]
    {
        crate::daemon_ops::is_executable(path)
    }
}

impl AppleBackend {
    fn new() -> Self {
        Self {
            binary: None,
            host: None,
        }
    }

    /// Resolve to an absolute, trusted path; never run whatever happens to
    /// be first on a caller-influenced PATH.
    fn bin(&self) -> Option<PathBuf> {
        if let Some(binary) = &self.binary {
            return crate::daemon_ops::is_executable(binary).then(|| binary.clone());
        }
        for candidate in APPLE_INSTALL_PATHS {
            if trusted_file(Path::new(candidate)) {
                return Some(PathBuf::from(candidate));
            }
        }
        if let Some(found) = which("container") {
            if let Ok(resolved) = std::fs::canonicalize(&found) {
                if resolved.is_absolute() && trusted_file(&resolved) {
                    return Some(resolved);
                }
            }
        }
        None
    }

    fn run(&self, args: &[String], timeout: Duration) -> Result<String, String> {
        let bin = self
            .bin()
            .ok_or_else(|| "Apple container CLI is not installed".to_string())?;
        run_backend_cli(&bin.to_string_lossy(), args, timeout, &[])
    }

    fn host_info(&self) -> (String, String, String) {
        if let Some(host) = &self.host {
            return host.clone();
        }
        let os = match std::env::consts::OS {
            "macos" => "darwin",
            other => other,
        }
        .to_string();
        let arch = match std::env::consts::ARCH {
            "aarch64" => "arm64",
            "x86_64" => "amd64",
            other => other,
        }
        .to_string();
        let version = if os == "darwin" {
            run_cli(
                "/usr/bin/sw_vers",
                &args_of(&["-productVersion"]),
                PROBE_TIMEOUT,
                None,
            )
            .map(|out| out.stdout_text().trim().to_string())
            .unwrap_or_default()
        } else {
            String::new()
        };
        (os, arch, version)
    }

    fn create_args(&self, spec: &CreateSpec) -> Vec<String> {
        let mut args = args_of(&["create"]);
        if !spec.name.is_empty() {
            args.push("--name".into());
            args.push(spec.name.clone());
        }
        args.push("-l".into());
        args.push(format!("{LABEL_MANAGED}=true"));
        if spec.cpus > 0.0 {
            args.push("-c".into());
            args.push(format!("{}", (spec.cpus + 0.999) as i64));
        }
        if spec.memory_bytes > 0 {
            args.push("-m".into());
            args.push(format!("{}M", (spec.memory_bytes + (1 << 20) - 1) >> 20));
        }
        if !spec.working_dir.is_empty() {
            args.push("-w".into());
            args.push(spec.working_dir.clone());
        }
        if spec.read_only {
            args.push("--read-only".into());
        }
        if spec.auto_remove {
            args.push("--rm".into());
        }
        for (key, value) in &spec.env {
            args.push("-e".into());
            args.push(format!("{key}={value}"));
        }
        for (key, value) in &spec.labels {
            args.push("-l".into());
            args.push(format!("{key}={value}"));
        }
        for (source, target, read_only) in &spec.mounts {
            let mut value = format!("type=bind,source={source},target={target}");
            if *read_only {
                value += ",readonly";
            }
            args.push("--mount".into());
            args.push(value);
        }
        for (host_ip, host_port, container_port, protocol) in &spec.ports {
            let mut value = format!("{host_port}:{container_port}");
            if !host_ip.is_empty() {
                value = format!("{host_ip}:{value}");
            }
            if !protocol.is_empty() {
                value += &format!("/{protocol}");
            }
            args.push("-p".into());
            args.push(value);
        }
        args.push(spec.image.clone());
        args.extend(spec.command.iter().cloned());
        args
    }
}

fn apple_record_value(record: &Value) -> Value {
    let config = &record["configuration"];
    let id = config["id"]
        .as_str()
        .filter(|s| !s.is_empty())
        .or_else(|| record["id"].as_str())
        .unwrap_or_default();
    let mut extra = Map::new();
    let cpus = config["resources"]["cpus"].as_f64().unwrap_or(0.0);
    if cpus != 0.0 {
        extra.insert("cpus".into(), json!(cpus));
    }
    let memory = config["resources"]["memoryInBytes"].as_i64().unwrap_or(0);
    if memory != 0 {
        extra.insert("memoryBytes".into(), json!(memory));
    }
    let platform_os = config["platform"]["os"].as_str().unwrap_or_default();
    if !platform_os.is_empty() {
        extra.insert(
            "platform".into(),
            json!(format!(
                "{platform_os}/{}",
                config["platform"]["architecture"]
                    .as_str()
                    .unwrap_or_default()
            )),
        );
    }
    if let Some(ip) = record["status"]["networks"][0]["ipv4Address"].as_str() {
        extra.insert(
            "ipAddress".into(),
            json!(ip.split('/').next().unwrap_or_default()),
        );
    }
    if config["readOnly"] == json!(true) {
        extra.insert("readOnly".into(), json!(true));
    }
    if let Some(created) = config["creationDate"].as_str().filter(|s| !s.is_empty()) {
        extra.insert("createdAt".into(), json!(created));
    }
    if let Some(started) = record["status"]["startedDate"]
        .as_str()
        .filter(|s| !s.is_empty())
    {
        extra.insert("startedAt".into(), json!(started));
    }
    if config["labels"].is_object() {
        extra.insert("labels".into(), config["labels"].clone());
    }
    let str_field = |value: &Value, keys: &[&str]| -> String {
        for key in keys {
            match &value[key] {
                Value::String(s) if !s.is_empty() => return s.clone(),
                Value::Number(n) => return format!("{}", n.as_i64().unwrap_or(0)),
                _ => {}
            }
        }
        String::new()
    };
    if let Some(mounts) = config["mounts"].as_array() {
        if !mounts.is_empty() {
            extra.insert(
                "mounts".into(),
                json!(mounts
                    .iter()
                    .map(|m| {
                        let mut mount = json!({
                            "source": str_field(m, &["source"]),
                            "target": str_field(m, &["destination", "target"]),
                        });
                        if m["readonly"] == json!(true) || m["readOnly"] == json!(true) {
                            mount["readOnly"] = json!(true);
                        }
                        mount
                    })
                    .collect::<Vec<_>>()),
            );
        }
    }
    if let Some(ports) = config["publishedPorts"].as_array() {
        if !ports.is_empty() {
            extra.insert(
                "ports".into(),
                json!(ports
                    .iter()
                    .map(|p| {
                        let mut port = json!({
                            "hostPort": str_field(p, &["hostPort"]),
                            "containerPort": str_field(p, &["containerPort"]),
                        });
                        let host_ip = str_field(p, &["hostAddress", "hostIp"]);
                        if !host_ip.is_empty() {
                            port["hostIp"] = json!(host_ip);
                        }
                        let protocol = str_field(p, &["proto", "protocol"]);
                        if !protocol.is_empty() {
                            port["protocol"] = json!(protocol);
                        }
                        port
                    })
                    .collect::<Vec<_>>()),
            );
        }
    }
    container_value(
        id,
        PROVIDER_APPLE,
        config["image"]["reference"].as_str().unwrap_or_default(),
        record["status"]["state"].as_str().unwrap_or_default(),
        extra,
    )
}

impl Backend for AppleBackend {
    fn provider(&self) -> &'static str {
        PROVIDER_APPLE
    }

    fn status(&self) -> ProviderStatus {
        let mut status = ProviderStatus::new(PROVIDER_APPLE);
        let (os, arch, mac) = self.host_info();
        if os != "darwin" || arch != "arm64" {
            status.state = "unsupported_host".into();
            status.detail = "Apple Container runs on Macs with Apple silicon.".into();
            return status;
        }
        let major: i64 = mac
            .split('.')
            .next()
            .and_then(|s| s.trim().parse().ok())
            .unwrap_or(0);
        if major < 26 {
            status.state = "unsupported_host".into();
            status.detail = format!(
                "Apple Container needs macOS 26 or later (this Mac reports {}).",
                mac.trim()
            );
            return status;
        }
        if self.bin().is_none() {
            status.state = "not_installed".into();
            status.detail = "Apple's container tool was not found.".into();
            status.remediation = APPLE_REMEDY_INSTALL.into();
            return status;
        }
        if let Ok(out) = self.run(&args_of(&["--version"]), PROBE_TIMEOUT) {
            if let Some(index) = out.find("version ") {
                if let Some(version) = out[index + 8..].split_whitespace().next() {
                    status.version = version.to_string();
                }
            }
        }
        if let Err(err) = self.run(&args_of(&["ls", "--format", "json"]), PROBE_TIMEOUT) {
            status.state = "service_stopped".into();
            status.detail = err;
            status.can_prepare = true;
            status.remediation =
                "Start the container service from Machines & Runtimes. The first start downloads a Linux kernel."
                    .into();
            return status;
        }
        status.state = "ready".into();
        status.ready = true;
        status
    }

    fn prepare(&self) -> Result<(), String> {
        let status = self.status();
        if status.state == "ready" {
            return Ok(());
        }
        if !status.can_prepare {
            return Err(status.detail);
        }
        self.run(
            &args_of(&[
                "system",
                "start",
                "--enable-kernel-install",
                "--timeout",
                "120",
            ]),
            Duration::from_secs(600),
        )
        .map(|_| ())
    }

    fn list(&self) -> Result<Vec<Value>, String> {
        let out = self.run(&args_of(&["ls", "-a", "--format", "json"]), CLI_TIMEOUT)?;
        let records: Vec<Value> = serde_json::from_str(&out)
            .map_err(|e| format!("container ls: unreadable JSON: {e}"))?;
        let mut containers: Vec<Value> = records.iter().map(apple_record_value).collect();
        containers.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
        Ok(containers)
    }

    fn inspect(&self, id: &str) -> Result<Value, String> {
        valid_id(id)?;
        let out = self.run(&args_of(&["inspect", id]), CLI_TIMEOUT)?;
        if let Ok(records) = serde_json::from_str::<Vec<Value>>(&out) {
            if let Some(first) = records.first() {
                return Ok(apple_record_value(first));
            }
        }
        let record: Value = serde_json::from_str(&out)
            .map_err(|e| format!("container inspect: unreadable JSON: {e}"))?;
        Ok(apple_record_value(&record))
    }

    fn create(&self, spec: &CreateSpec) -> Result<String, String> {
        spec.validate()?;
        let out = self.run(&self.create_args(spec), CLI_TIMEOUT)?;
        let mut id = out.trim().to_string();
        if let Some(index) = id.rfind('\n') {
            id = id[index + 1..].trim().to_string();
        }
        if id.is_empty() {
            id = spec.name.clone();
        }
        if id.is_empty() {
            return Err("container create returned no id".to_string());
        }
        Ok(id)
    }

    fn start(&self, id: &str) -> Result<(), String> {
        valid_id(id)?;
        self.run(&args_of(&["start", id]), CLI_TIMEOUT).map(|_| ())
    }

    fn stop(&self, id: &str) -> Result<(), String> {
        valid_id(id)?;
        self.run(&args_of(&["stop", id]), CLI_TIMEOUT).map(|_| ())
    }

    fn delete(&self, id: &str, force: bool) -> Result<(), String> {
        valid_id(id)?;
        let mut args = args_of(&["delete"]);
        if force {
            args.push("--force".into());
        }
        args.push(id.to_string());
        self.run(&args, CLI_TIMEOUT).map(|_| ())
    }

    fn logs(&self, id: &str, tail: i64) -> Result<String, String> {
        valid_id(id)?;
        let tail = if tail <= 0 { 250 } else { tail };
        self.run(
            &args_of(&["logs", "-n", &tail.to_string(), id]),
            CLI_TIMEOUT,
        )
    }

    fn shell_command(&self, id: &str, shell: &str) -> Vec<String> {
        vec![
            self.bin()
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_else(|| "container".to_string()),
            "exec".into(),
            "-it".into(),
            id.to_string(),
            shell.to_string(),
        ]
    }
}

// ---- Docker CLI

pub struct DockerBackend {
    binary: Option<PathBuf>,
}

impl DockerBackend {
    fn new() -> Self {
        Self { binary: None }
    }
    fn bin(&self) -> Option<PathBuf> {
        match &self.binary {
            Some(binary) => crate::daemon_ops::is_executable(binary).then(|| binary.clone()),
            None => which("docker"),
        }
    }
    fn run(&self, args: &[String], timeout: Duration) -> Result<String, String> {
        let bin = self
            .bin()
            .ok_or_else(|| "Docker CLI is not installed".to_string())?;
        run_backend_cli(
            &bin.to_string_lossy(),
            args,
            timeout,
            &["DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG"],
        )
    }
    fn create_args(&self, spec: &CreateSpec) -> Vec<String> {
        let mut args = args_of(&["create"]);
        if !spec.name.is_empty() {
            args.push("--name".into());
            args.push(spec.name.clone());
        }
        args.push("--label".into());
        args.push(format!("{LABEL_MANAGED}=true"));
        if spec.cpus > 0.0 {
            args.push("--cpus".into());
            args.push(format!("{}", spec.cpus));
        }
        if spec.memory_bytes > 0 {
            args.push("--memory".into());
            args.push(format!("{}", spec.memory_bytes));
        }
        if !spec.working_dir.is_empty() {
            args.push("--workdir".into());
            args.push(spec.working_dir.clone());
        }
        if spec.read_only {
            args.push("--read-only".into());
        }
        if spec.auto_remove {
            args.push("--rm".into());
        }
        for (key, value) in &spec.env {
            args.push("--env".into());
            args.push(format!("{key}={value}"));
        }
        for (key, value) in &spec.labels {
            args.push("--label".into());
            args.push(format!("{key}={value}"));
        }
        for (source, target, read_only) in &spec.mounts {
            let mut value = format!("{source}:{target}");
            if *read_only {
                value += ":ro";
            }
            args.push("--volume".into());
            args.push(value);
        }
        for (host_ip, host_port, container_port, protocol) in &spec.ports {
            let mut value = format!("{host_port}:{container_port}");
            if !host_ip.is_empty() {
                value = format!("{host_ip}:{value}");
            }
            if !protocol.is_empty() {
                value += &format!("/{protocol}");
            }
            args.push("--publish".into());
            args.push(value);
        }
        args.push(spec.image.clone());
        args.extend(spec.command.iter().cloned());
        args
    }
}

fn docker_labels(raw: &Value) -> Vec<(String, String)> {
    match raw {
        Value::Object(map) => map
            .iter()
            .map(|(k, v)| (k.clone(), v.as_str().unwrap_or_default().to_string()))
            .collect(),
        Value::String(text) => text
            .split(',')
            .filter(|part| !part.is_empty())
            .map(|part| match part.split_once('=') {
                Some((k, v)) => (k.to_string(), v.to_string()),
                None => (part.to_string(), String::new()),
            })
            .collect(),
        _ => Vec::new(),
    }
}

impl Backend for DockerBackend {
    fn provider(&self) -> &'static str {
        PROVIDER_DOCKER
    }

    fn status(&self) -> ProviderStatus {
        let mut status = ProviderStatus::new(PROVIDER_DOCKER);
        if self.bin().is_none() {
            status.state = "not_installed".into();
            status.detail = "No Docker-compatible engine socket was found.".into();
            status.remediation =
                "Install and start Docker Desktop, Colima or another Docker-compatible engine."
                    .into();
            return status;
        }
        match self.run(
            &args_of(&["info", "--format", "{{.ServerVersion}}"]),
            PROBE_TIMEOUT,
        ) {
            Ok(out) if !out.trim().is_empty() => {
                status.state = "ready".into();
                status.ready = true;
                status.version = out.trim().to_string();
            }
            _ => {
                status.state = "unreachable".into();
                status.detail = "The Docker engine did not answer.".into();
                status.remediation = "Start your Docker engine, then check again.".into();
            }
        }
        status
    }

    fn prepare(&self) -> Result<(), String> {
        Err("the Docker engine is started from its own application".to_string())
    }

    fn list(&self) -> Result<Vec<Value>, String> {
        let out = self.run(
            &args_of(&["ps", "-a", "--format", "{{json .}}"]),
            CLI_TIMEOUT,
        )?;
        let mut containers = Vec::new();
        for line in out.lines().filter(|line| !line.trim().is_empty()) {
            let item: Value = serde_json::from_str(line)
                .map_err(|e| format!("docker ps: unreadable JSON: {e}"))?;
            let name = item["Names"].as_str().unwrap_or_default();
            let id = if name.is_empty() {
                item["ID"].as_str().unwrap_or_default()
            } else {
                name.trim_start_matches('/')
            };
            let mut extra = Map::new();
            let labels = docker_labels(&item["Labels"]);
            if !labels.is_empty() {
                extra.insert("labels".into(), labels_value(&labels));
            }
            if let Some(created) = item["CreatedAt"].as_str().filter(|s| !s.is_empty()) {
                extra.insert("createdAt".into(), json!(created));
            }
            containers.push(container_value(
                id,
                PROVIDER_DOCKER,
                item["Image"].as_str().unwrap_or_default(),
                item["State"].as_str().unwrap_or_default(),
                extra,
            ));
        }
        containers.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
        Ok(containers)
    }

    fn inspect(&self, id: &str) -> Result<Value, String> {
        valid_id(id)?;
        let out = self.run(&args_of(&["inspect", id]), CLI_TIMEOUT)?;
        let records: Vec<Value> = serde_json::from_str(&out)
            .map_err(|e| format!("docker inspect: unreadable JSON: {e}"))?;
        let record = records
            .first()
            .ok_or_else(|| format!("container not found: {id}"))?;
        let name = record["Name"]
            .as_str()
            .unwrap_or_default()
            .trim_start_matches('/');
        let id_value = if name.is_empty() {
            record["Id"].as_str().unwrap_or_default()
        } else {
            name
        };
        let mut extra = Map::new();
        let nano_cpus = record["HostConfig"]["NanoCpus"].as_f64().unwrap_or(0.0);
        if nano_cpus != 0.0 {
            extra.insert("cpus".into(), json!(nano_cpus / 1e9));
        }
        let memory = record["HostConfig"]["Memory"].as_i64().unwrap_or(0);
        if memory != 0 {
            extra.insert("memoryBytes".into(), json!(memory));
        }
        if let Some(platform) = record["Platform"].as_str().filter(|s| !s.is_empty()) {
            extra.insert("platform".into(), json!(platform));
        }
        if let Some(ip) = record["NetworkSettings"]["IPAddress"]
            .as_str()
            .filter(|s| !s.is_empty())
        {
            extra.insert("ipAddress".into(), json!(ip));
        }
        if record["HostConfig"]["ReadonlyRootfs"] == json!(true) {
            extra.insert("readOnly".into(), json!(true));
        }
        if let Some(created) = record["Created"].as_str().filter(|s| !s.is_empty()) {
            extra.insert("createdAt".into(), json!(created));
        }
        if let Some(started) = record["State"]["StartedAt"]
            .as_str()
            .filter(|s| !s.is_empty() && !s.starts_with("0001-"))
        {
            extra.insert("startedAt".into(), json!(started));
        }
        let labels = docker_labels(&record["Config"]["Labels"]);
        if !labels.is_empty() {
            extra.insert("labels".into(), labels_value(&labels));
        }
        if let Some(mounts) = record["Mounts"].as_array() {
            if !mounts.is_empty() {
                extra.insert(
                    "mounts".into(),
                    json!(mounts
                        .iter()
                        .map(|m| {
                            let mut mount = json!({
                                "source": m["Source"].as_str().unwrap_or_default(),
                                "target": m["Destination"].as_str().unwrap_or_default(),
                            });
                            if m["RW"] == json!(false) {
                                mount["readOnly"] = json!(true);
                            }
                            mount
                        })
                        .collect::<Vec<_>>()),
                );
            }
        }
        if let Some(bindings) = record["HostConfig"]["PortBindings"].as_object() {
            let mut ports = Vec::new();
            for (container, hosts) in bindings {
                let (container_port, protocol) = match container.split_once('/') {
                    Some((port, protocol)) => (port, protocol),
                    None => (container.as_str(), ""),
                };
                if let Some(hosts) = hosts.as_array() {
                    for host in hosts {
                        let mut port = json!({
                            "hostPort": host["HostPort"].as_str().unwrap_or_default(),
                            "containerPort": container_port,
                        });
                        if let Some(ip) = host["HostIp"].as_str().filter(|s| !s.is_empty()) {
                            port["hostIp"] = json!(ip);
                        }
                        if !protocol.is_empty() {
                            port["protocol"] = json!(protocol);
                        }
                        ports.push(port);
                    }
                }
            }
            if !ports.is_empty() {
                extra.insert("ports".into(), json!(ports));
            }
        }
        Ok(container_value(
            id_value,
            PROVIDER_DOCKER,
            record["Config"]["Image"].as_str().unwrap_or_default(),
            record["State"]["Status"].as_str().unwrap_or_default(),
            extra,
        ))
    }

    fn create(&self, spec: &CreateSpec) -> Result<String, String> {
        spec.validate()?;
        let out = self.run(&self.create_args(spec), CLI_TIMEOUT)?;
        if !spec.name.is_empty() {
            return Ok(spec.name.clone());
        }
        let id = out
            .trim()
            .lines()
            .last()
            .unwrap_or_default()
            .trim()
            .to_string();
        if id.is_empty() {
            return Err("docker create returned no id".to_string());
        }
        Ok(id)
    }

    fn start(&self, id: &str) -> Result<(), String> {
        valid_id(id)?;
        self.run(&args_of(&["start", id]), CLI_TIMEOUT).map(|_| ())
    }

    fn stop(&self, id: &str) -> Result<(), String> {
        valid_id(id)?;
        self.run(&args_of(&["stop", id]), CLI_TIMEOUT).map(|_| ())
    }

    fn delete(&self, id: &str, force: bool) -> Result<(), String> {
        valid_id(id)?;
        let mut args = args_of(&["rm"]);
        if force {
            args.push("--force".into());
        }
        args.push(id.to_string());
        self.run(&args, CLI_TIMEOUT).map(|_| ())
    }

    fn logs(&self, id: &str, tail: i64) -> Result<String, String> {
        valid_id(id)?;
        let tail = if tail <= 0 { 250 } else { tail };
        let bin = self
            .bin()
            .ok_or_else(|| "Docker CLI is not installed".to_string())?;
        let env = scrubbed_env(&["DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG"]);
        let out = run_cli(
            &bin.to_string_lossy(),
            &args_of(&["logs", "--tail", &tail.to_string(), id]),
            CLI_TIMEOUT,
            Some(&env),
        )?;
        if out.code != 0 {
            let stderr = out.stderr_text();
            return Err(stderr.trim().to_string());
        }
        // docker logs splits container stdout/stderr; the engine API (Go)
        // returns them merged. Concatenate, stdout first.
        Ok(format!("{}{}", out.stdout_text(), out.stderr_text()))
    }

    fn shell_command(&self, id: &str, shell: &str) -> Vec<String> {
        vec![
            self.bin()
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_else(|| "docker".to_string()),
            "exec".into(),
            "-it".into(),
            id.to_string(),
            shell.to_string(),
        ]
    }
}

// ------------------------------------------------------------- service

pub const CONTAINER_OPS: &[&str] = &[
    crate::runtime_operations::CONTAINER_LIST,
    crate::runtime_operations::CONTAINER_INSPECT,
    crate::runtime_operations::CONTAINER_CREATE,
    crate::runtime_operations::CONTAINER_START,
    crate::runtime_operations::CONTAINER_STOP,
    crate::runtime_operations::CONTAINER_DELETE,
    crate::runtime_operations::CONTAINER_CONNECT,
    crate::runtime_operations::CONTAINER_LOGS,
];

/// Routes operations to the backends present on this machine, with the Go
/// 2s status cache so one operation does not probe a substrate repeatedly.
pub struct ContainerService {
    backends: Vec<Box<dyn Backend>>,
    cache: Mutex<HashMap<&'static str, (Instant, ProviderStatus)>>,
}

impl Default for ContainerService {
    fn default() -> Self {
        Self::new()
    }
}

impl ContainerService {
    pub fn new() -> Self {
        Self {
            backends: vec![
                Box::new(AppleBackend::new()),
                Box::new(DockerBackend::new()),
            ],
            cache: Mutex::new(HashMap::new()),
        }
    }

    #[cfg(test)]
    pub fn with_binaries(apple: Option<PathBuf>, docker: Option<PathBuf>) -> Self {
        // A missing fixture must stay absent, never discover an installed host CLI.
        // An explicit empty path fails the executable check without PATH discovery.
        Self {
            backends: vec![
                Box::new(AppleBackend {
                    binary: Some(apple.unwrap_or_default()),
                    host: Some(("darwin".into(), "arm64".into(), "26.1".into())),
                }),
                Box::new(DockerBackend {
                    binary: Some(docker.unwrap_or_default()),
                }),
            ],
            cache: Mutex::new(HashMap::new()),
        }
    }

    fn status(&self, backend: &dyn Backend) -> ProviderStatus {
        {
            let cache = self.cache.lock().unwrap();
            if let Some((at, status)) = cache.get(backend.provider()) {
                if at.elapsed() < Duration::from_secs(2) {
                    return status.clone();
                }
            }
        }
        let status = backend.status();
        self.cache
            .lock()
            .unwrap()
            .insert(backend.provider(), (Instant::now(), status.clone()));
        status
    }

    pub fn statuses(&self) -> Vec<ProviderStatus> {
        self.backends
            .iter()
            .map(|backend| self.status(backend.as_ref()))
            .collect()
    }

    /// Go `Capabilities`: container, per-provider readiness, and the full
    /// provider status map saying why a substrate cannot be used.
    pub fn capabilities(&self) -> Map<String, Value> {
        let mut caps = Map::new();
        let mut providers = Map::new();
        let mut any_ready = false;
        for status in self.statuses() {
            caps.insert(
                format!("container.{}", status.provider),
                json!(status.ready),
            );
            any_ready |= status.ready;
            providers.insert(status.provider.to_string(), status.to_value());
        }
        caps.insert("container".into(), json!(any_ready));
        caps.insert("container.providers".into(), Value::Object(providers));
        caps
    }

    /// Choose where a new container goes. Never moves work between
    /// placements: several ready substrates require an explicit provider.
    fn pick(&self, provider: &str) -> Result<&dyn Backend, OpError> {
        let mut ready: Vec<&dyn Backend> = Vec::new();
        let mut named: Option<ProviderStatus> = None;
        for backend in &self.backends {
            let status = self.status(backend.as_ref());
            if !provider.is_empty() && provider == backend.provider() {
                named = Some(status.clone());
            }
            if (provider.is_empty() || provider == backend.provider()) && status.ready {
                ready.push(backend.as_ref());
            }
        }
        if !provider.is_empty() && named.is_none() {
            return Err(op_err(
                400,
                "container_provider_unknown",
                format!("unknown container provider {provider}"),
            ));
        }
        if !provider.is_empty() && ready.is_empty() {
            return Err(op_err(
                503,
                "container_provider_unavailable",
                named.unwrap().describe(),
            ));
        }
        match ready.len() {
            1 => Ok(ready[0]),
            0 => {
                let parts: Vec<String> = self.statuses().iter().map(|s| s.describe()).collect();
                Err(op_err(
                    503,
                    "container_provider_unavailable",
                    format!("no container substrate is ready. {}", parts.join(" ")),
                ))
            }
            _ => {
                let names: Vec<&str> = ready.iter().map(|b| b.provider()).collect();
                Err(op_err(
                    400,
                    "container_provider_required",
                    format!(
                        "several substrates are ready ({}); set provider",
                        names.join(", ")
                    ),
                ))
            }
        }
    }

    /// Locate the one backend that owns a container.
    fn find(&self, provider: &str, id: &str) -> Result<(&dyn Backend, Value), OpError> {
        if id.is_empty() {
            return Err(op_err(400, "container_id_required", "id is required"));
        }
        valid_id(id).map_err(|e| op_err(400, "container_id_invalid", e))?;
        let mut matches: Vec<(&dyn Backend, Value)> = Vec::new();
        let mut last_error: Option<String> = None;
        for backend in &self.backends {
            if (!provider.is_empty() && provider != backend.provider())
                || !self.status(backend.as_ref()).ready
            {
                continue;
            }
            match backend.inspect(id) {
                Ok(container) => matches.push((backend.as_ref(), container)),
                Err(err) => last_error = Some(err),
            }
        }
        match matches.len() {
            1 => Ok(matches.into_iter().next().unwrap()),
            0 => {
                let mut message = format!("container not found: {id}");
                if let Some(err) = last_error {
                    message += &format!(" ({err})");
                }
                Err(op_err(404, "container_not_found", message))
            }
            _ => Err(op_err(
                409,
                "container_provider_ambiguous",
                format!("{id} exists on more than one substrate; set provider"),
            )),
        }
    }

    fn lifecycle(
        &self,
        provider: &str,
        id: &str,
        act: fn(&dyn Backend, &str) -> Result<(), String>,
    ) -> OpResult {
        let (backend, _) = self.find(provider, id)?;
        act(backend, id).map_err(|e| op_err(502, "container_provider_error", e))?;
        match backend.inspect(id) {
            Ok(container) => Ok(json!({"container": container})),
            Err(_) => Ok(json!({"id": id, "provider": backend.provider()})),
        }
    }

    fn prepare(&self, provider: &str) -> OpResult {
        if provider.is_empty() {
            return Err(op_err(
                400,
                "container_provider_required",
                "provider is required to start a substrate",
            ));
        }
        for backend in &self.backends {
            if backend.provider() != provider {
                continue;
            }
            let result = backend.prepare();
            self.cache.lock().unwrap().remove(backend.provider());
            let status = self.status(backend.as_ref());
            if let Err(err) = result {
                if !status.ready {
                    return Err(op_err(502, "container_provider_prepare_failed", err));
                }
            }
            return Ok(json!({"provider": status.to_value()}));
        }
        Err(op_err(
            400,
            "container_provider_unknown",
            format!("unknown container provider {provider}"),
        ))
    }

    /// Validate a connect request and return the argv the PTY layer should
    /// run (`container exec` / `docker exec` shell) plus the container.
    pub fn connect_plan(
        &self,
        input: &Value,
    ) -> Result<(Vec<String>, Value, String, i64, i64), OpError> {
        let provider = input["provider"].as_str().unwrap_or_default();
        let id = input_id(input);
        let (backend, container) = self.find(provider, &id)?;
        let state = container["state"].as_str().unwrap_or_default();
        if state != "running" {
            return Err(op_err(
                409,
                "container_not_running",
                format!("container {id} is {state}; start it first"),
            ));
        }
        let shell = input["shell"]
            .as_str()
            .filter(|s| !s.is_empty())
            .unwrap_or("/bin/sh");
        valid_shell(shell).map_err(|e| op_err(400, "container_invalid_input", e))?;
        let cwd = input["cwd"]
            .as_str()
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .unwrap_or_else(|| std::env::var("HOME").unwrap_or_default());
        let cols = input["cols"].as_i64().unwrap_or(0);
        let rows = input["rows"].as_i64().unwrap_or(0);
        Ok((
            backend.shell_command(&id, shell),
            container,
            cwd,
            cols,
            rows,
        ))
    }

    /// One container operation. `container.connect` is handled by the
    /// server (it owns PTY sessions) via `connect_plan`.
    pub fn invoke(&self, operation: &str, input: &Value) -> OpResult {
        let provider = input["provider"].as_str().unwrap_or_default();
        let id = input_id(input);
        match operation {
            "container.list" => {
                let mut all: Vec<Value> = Vec::new();
                for backend in &self.backends {
                    if (!provider.is_empty() && provider != backend.provider())
                        || !self.status(backend.as_ref()).ready
                    {
                        continue;
                    }
                    let list = backend.list().map_err(|e| {
                        op_err(
                            502,
                            "container_provider_error",
                            format!("{}: {e}", backend.provider()),
                        )
                    })?;
                    all.extend(list);
                }
                Ok(json!({
                    "containers": all,
                    "providers": self.statuses().iter().map(|s| s.to_value()).collect::<Vec<_>>(),
                }))
            }
            "container.inspect" => {
                let (_, container) = self.find(provider, &id)?;
                Ok(json!({"container": container}))
            }
            "container.create" => {
                if input["image"]
                    .as_str()
                    .unwrap_or_default()
                    .trim()
                    .is_empty()
                {
                    return Err(op_err(400, "container_image_required", "image is required"));
                }
                let backend = self.pick(provider)?;
                let mut spec = decode_create_spec(input)
                    .map_err(|e| op_err(400, "container_invalid_input", e))?;
                spec.validate()
                    .map_err(|e| op_err(400, "container_invalid_input", e))?;
                if spec.command.is_empty() && spec.keep_alive != Some(false) {
                    spec.command = vec!["tail".into(), "-f".into(), "/dev/null".into()];
                }
                let created = backend
                    .create(&spec)
                    .map_err(|e| op_err(502, "container_create_failed", e))?;
                if spec.start != Some(false) {
                    backend.start(&created).map_err(|e| {
                        op_err(
                            502,
                            "container_start_failed",
                            format!("created {created} but start failed: {e}"),
                        )
                    })?;
                }
                match backend.inspect(&created) {
                    Ok(container) => Ok(json!({"container": container})),
                    Err(_) => Ok(json!({"container": container_value(
                        &created,
                        backend.provider(),
                        "",
                        "",
                        Map::new(),
                    )})),
                }
            }
            "container.start" => {
                if input["scope"].as_str() == Some("provider") {
                    return self.prepare(provider);
                }
                self.lifecycle(provider, &id, |backend, id| backend.start(id))
            }
            "container.stop" => self.lifecycle(provider, &id, |backend, id| backend.stop(id)),
            "container.delete" => {
                let (backend, _) = self.find(provider, &id)?;
                let force = input["force"] == json!(true);
                backend
                    .delete(&id, force)
                    .map_err(|e| op_err(502, "container_delete_failed", e))?;
                Ok(json!({"deleted": true, "id": id, "provider": backend.provider()}))
            }
            "container.logs" => {
                let (backend, container) = self.find(provider, &id)?;
                let mut tail = input["tail"].as_i64().unwrap_or(0);
                if tail <= 0 {
                    tail = 250;
                }
                if tail > 1000 {
                    tail = 1000;
                }
                let mut logs = backend
                    .logs(&id, tail)
                    .map_err(|e| op_err(502, "container_logs_failed", e))?;
                const MAX_LOG_BYTES: usize = 64 << 10;
                let mut truncated = false;
                if logs.len() > MAX_LOG_BYTES {
                    let mut start = logs.len() - MAX_LOG_BYTES;
                    while !logs.is_char_boundary(start) {
                        start += 1;
                    }
                    logs = logs[start..].to_string();
                    truncated = true;
                }
                Ok(json!({
                    "logs": logs, "tail": tail, "truncated": truncated,
                    "container": {
                        "id": container["id"], "provider": backend.provider(),
                        "state": container["state"],
                    },
                }))
            }
            _ => Err(op_err(
                404,
                "unsupported_operation",
                "Unknown container operation",
            )),
        }
    }
}

fn input_id(input: &Value) -> String {
    let id = input["id"].as_str().unwrap_or_default();
    if id.is_empty() {
        input["name"].as_str().unwrap_or_default().to_string()
    } else {
        id.to_string()
    }
}

fn sorted_pairs(value: &Value) -> Result<Vec<(String, String)>, String> {
    match value {
        Value::Null => Ok(Vec::new()),
        Value::Object(map) => {
            let mut pairs: Vec<(String, String)> = Vec::new();
            for (key, item) in map {
                let Some(item) = item.as_str() else {
                    return Err(format!("value for {key:?} must be a string"));
                };
                pairs.push((key.clone(), item.to_string()));
            }
            pairs.sort();
            Ok(pairs)
        }
        _ => Err("expected an object".to_string()),
    }
}

fn decode_create_spec(input: &Value) -> Result<CreateSpec, String> {
    let mut spec = CreateSpec {
        name: input["name"].as_str().unwrap_or_default().to_string(),
        image: input["image"].as_str().unwrap_or_default().to_string(),
        working_dir: input["workingDir"].as_str().unwrap_or_default().to_string(),
        cpus: input["cpus"].as_f64().unwrap_or(0.0),
        memory_bytes: input["memoryBytes"].as_i64().unwrap_or(0),
        read_only: input["readOnly"] == json!(true),
        auto_remove: input["autoRemove"] == json!(true),
        start: input["start"].as_bool(),
        keep_alive: input["keepAlive"].as_bool(),
        ..CreateSpec::default()
    };
    if let Some(command) = input["command"].as_array() {
        for part in command {
            let Some(part) = part.as_str() else {
                return Err("command entries must be strings".to_string());
            };
            spec.command.push(part.to_string());
        }
    } else if !input["command"].is_null() {
        return Err("command must be a list of strings".to_string());
    }
    spec.env = sorted_pairs(&input["env"])?;
    spec.labels = sorted_pairs(&input["labels"])?;
    if let Some(mounts) = input["mounts"].as_array() {
        for mount in mounts {
            spec.mounts.push((
                mount["source"].as_str().unwrap_or_default().to_string(),
                mount["target"].as_str().unwrap_or_default().to_string(),
                mount["readOnly"] == json!(true),
            ));
        }
    }
    if let Some(ports) = input["ports"].as_array() {
        for port in ports {
            let port_text = |value: &Value| -> String {
                match value {
                    Value::String(s) => s.clone(),
                    Value::Number(n) => format!("{}", n.as_i64().unwrap_or(0)),
                    _ => String::new(),
                }
            };
            spec.ports.push((
                port["hostIp"].as_str().unwrap_or_default().to_string(),
                port_text(&port["hostPort"]),
                port_text(&port["containerPort"]),
                port["protocol"].as_str().unwrap_or_default().to_string(),
            ));
        }
    }
    Ok(spec)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "agentsam-rust-container-test-{}-{}-{:?}",
            tag,
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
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

    /// Go fakeCLI parity: state dir holds `running`; every call is logged.
    fn fake_apple(dir: &Path) -> (PathBuf, PathBuf, PathBuf) {
        let log = dir.join("apple.log");
        let state = dir.join("apple-state");
        std::fs::create_dir_all(&state).unwrap();
        std::fs::write(state.join("running"), b"").unwrap();
        let script = format!(
            r#"#!/bin/sh
echo "$@" >> "{log}"
case "$1" in
  --version) echo "container CLI version 9.9.9 (build: fake)" ;;
  system) mkdir -p "{state}" && touch "{state}/running" ;;
  ls) if [ ! -f "{state}/running" ]; then echo "XPC connection error: service not running" >&2; exit 1; fi
  cat <<'J'
[{{"id":"web","configuration":{{"id":"web","image":{{"reference":"node:22"}},"resources":{{"cpus":2,"memoryInBytes":4294967296}},"platform":{{"os":"linux","architecture":"arm64"}},"labels":{{"k":"v"}},"creationDate":"2026-12-17T22:32:38Z","readOnly":false,"mounts":[{{"source":"/h","destination":"/w","readonly":true}}],"publishedPorts":[{{"hostAddress":"127.0.0.1","hostPort":8080,"containerPort":80,"proto":"tcp"}}]}},"status":{{"state":"running","startedDate":"2026-12-17T22:32:39Z","networks":[{{"ipv4Address":"192.168.64.4/24"}}]}}}}]
J
  ;;
  inspect) if [ "$2" = "web" ] || [ "$2" = "created-id" ]; then
    cat <<'J'
[{{"id":"web","configuration":{{"id":"web","image":{{"reference":"node:22"}},"resources":{{"cpus":2,"memoryInBytes":4294967296}},"platform":{{"os":"linux","architecture":"arm64"}},"labels":{{"agentsam.managed":"true"}}}},"status":{{"state":"running","networks":[{{"ipv4Address":"192.168.64.4/24"}}]}}}}]
J
  else echo "container not found: $2" >&2; exit 1; fi ;;
  create) echo "created-id" ;;
  exec) echo "shell-ready"; exit 0 ;;
  logs) echo "log line for $4" ;;
  *) exit 0 ;;
esac
"#,
            log = log.display(),
            state = state.display()
        );
        (fake_script(dir, "container", &script), log, state)
    }

    fn fake_docker(dir: &Path) -> (PathBuf, PathBuf) {
        let log = dir.join("docker.log");
        let script = format!(
            r#"#!/bin/sh
echo "$@" >> "{log}"
case "$1" in
  info) echo "27.0.0" ;;
  ps) echo '{{"ID":"abc123","Names":"web","Image":"node:22","State":"running","Labels":"agentsam.managed=true,k=v","CreatedAt":"2026-12-17 22:32:38 +0000 UTC"}}' ;;
  inspect) if [ "$2" = "web" ]; then
    cat <<'J'
[{{"Id":"abc123","Name":"/web","Created":"2026-12-17T22:32:38Z","Platform":"linux","Config":{{"Image":"node:22","Labels":{{"agentsam.managed":"true"}}}},"State":{{"Status":"running","StartedAt":"2026-12-17T22:32:39Z"}},"HostConfig":{{"NanoCpus":2000000000,"Memory":4294967296,"ReadonlyRootfs":false,"PortBindings":{{"80/tcp":[{{"HostIp":"127.0.0.1","HostPort":"8080"}}]}}}},"Mounts":[{{"Source":"/h","Destination":"/w","RW":false}}],"NetworkSettings":{{"IPAddress":"172.17.0.2"}}}}]
J
  else echo "Error: No such object: $2" >&2; exit 1; fi ;;
  create) echo "deadbeefcafe" ;;
  exec) echo "shell-ready"; exit 0 ;;
  logs) echo "docker log line" ;;
  *) exit 0 ;;
esac
"#,
            log = log.display()
        );
        (fake_script(dir, "docker", &script), log)
    }

    #[cfg(unix)]
    #[test]
    fn apple_list_inspect_create_lifecycle_logs() {
        let dir = temp_dir("apple");
        let (bin, log, _state) = fake_apple(&dir);
        let service = ContainerService::with_binaries(Some(bin), None);
        let listed = service.invoke("container.list", &json!({})).unwrap();
        let containers = listed["containers"].as_array().unwrap();
        assert_eq!(containers.len(), 1);
        let web = &containers[0];
        assert_eq!(web["id"], "web");
        assert_eq!(web["provider"], "apple_container");
        assert_eq!(web["image"], "node:22");
        assert_eq!(web["state"], "running");
        assert_eq!(web["cpus"], 2.0);
        assert_eq!(web["memoryBytes"], 4294967296i64);
        assert_eq!(web["ipAddress"], "192.168.64.4");
        assert_eq!(web["platform"], "linux/arm64");
        assert_eq!(web["mounts"][0]["readOnly"], true);
        assert_eq!(web["ports"][0]["hostPort"], "8080");
        assert_eq!(listed["providers"][0]["state"], "ready");
        assert_eq!(listed["providers"][0]["version"], "9.9.9");

        service
            .invoke(
                "container.create",
                &json!({"name": "web", "image": "node:22"}),
            )
            .unwrap();
        service
            .invoke("container.stop", &json!({"id": "web"}))
            .unwrap();
        service
            .invoke("container.delete", &json!({"id": "web", "force": true}))
            .unwrap();
        let logs = service
            .invoke("container.logs", &json!({"id": "web", "tail": 99999}))
            .unwrap();
        assert_eq!(logs["tail"], 1000);
        assert!(logs["logs"].as_str().unwrap().contains("log line for web"));
        let text = std::fs::read_to_string(&log).unwrap();
        for want in [
            "create --name web -l agentsam.managed=true node:22 tail -f /dev/null",
            "start created-id",
            "stop web",
            "delete --force web",
            "logs -n 1000 web",
        ] {
            assert!(text.contains(want), "missing {want:?} in CLI log:\n{text}");
        }
        let err = service
            .invoke("container.inspect", &json!({"id": "ghost"}))
            .unwrap_err();
        assert_eq!(err.code, "container_not_found");
        assert_eq!(err.status, 404);
        let err = service.invoke("container.create", &json!({})).unwrap_err();
        assert_eq!(err.code, "container_image_required");
        // connect plan: exec argv, running only
        let (argv, container, _cwd, _, _) = service.connect_plan(&json!({"id": "web"})).unwrap();
        assert_eq!(argv[1..], ["exec", "-it", "web", "/bin/sh"]);
        assert_eq!(container["state"], "running");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn docker_list_inspect_create_lifecycle_logs() {
        let dir = temp_dir("docker");
        let (bin, log) = fake_docker(&dir);
        // Apple binary absent + host faked darwin: not_installed, so docker
        // is the single ready substrate and needs no provider choice.
        let service =
            ContainerService::with_binaries(Some(dir.join("no-such-container")), Some(bin));
        let caps = service.capabilities();
        assert_eq!(caps["container"], true);
        assert_eq!(caps["container.docker"], true);
        assert_eq!(caps["container.apple_container"], false);
        assert_eq!(
            caps["container.providers"]["apple_container"]["state"],
            "not_installed"
        );
        let listed = service.invoke("container.list", &json!({})).unwrap();
        let web = &listed["containers"][0];
        assert_eq!(web["id"], "web");
        assert_eq!(web["provider"], "docker");
        assert_eq!(web["managed"], true);
        let inspected = service
            .invoke("container.inspect", &json!({"id": "web"}))
            .unwrap();
        let web = &inspected["container"];
        assert_eq!(web["cpus"], 2.0);
        assert_eq!(web["memoryBytes"], 4294967296i64);
        assert_eq!(web["ipAddress"], "172.17.0.2");
        assert_eq!(web["mounts"][0]["readOnly"], true);
        assert_eq!(web["ports"][0]["hostPort"], "8080");
        assert_eq!(web["ports"][0]["containerPort"], "80");
        service
            .invoke(
                "container.create",
                &json!({"name": "web", "image": "node:22", "cpus": 1.5,
                        "mounts": [{"source": "/h", "target": "/w", "readOnly": true}],
                        "ports": [{"hostIp": "127.0.0.1", "hostPort": "8080", "containerPort": "80", "protocol": "tcp"}]}),
            )
            .unwrap();
        service
            .invoke("container.stop", &json!({"id": "web"}))
            .unwrap();
        service
            .invoke("container.delete", &json!({"id": "web", "force": true}))
            .unwrap();
        let logs = service
            .invoke("container.logs", &json!({"id": "web"}))
            .unwrap();
        assert!(logs["logs"].as_str().unwrap().contains("docker log line"));
        let text = std::fs::read_to_string(&log).unwrap();
        for want in [
            "create --name web --label agentsam.managed=true --cpus 1.5 --volume /h:/w:ro --publish 127.0.0.1:8080:80/tcp node:22 tail -f /dev/null",
            "start web",
            "stop web",
            "rm --force web",
            "logs --tail 250 web",
        ] {
            assert!(text.contains(want), "missing {want:?} in CLI log:\n{text}");
        }
        let (argv, _, _, _, _) = service.connect_plan(&json!({"id": "web"})).unwrap();
        assert_eq!(argv[1..], ["exec", "-it", "web", "/bin/sh"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn no_silent_fallback_ambiguity_and_injection_guards() {
        let dir = temp_dir("both");
        let (apple, apple_log, state) = fake_apple(&dir);
        let (docker, _docker_log) = fake_docker(&dir);
        let service = ContainerService::with_binaries(Some(apple), Some(docker));
        // Both ready + no provider: explicit choice required for create.
        let err = service
            .invoke("container.create", &json!({"image": "i", "name": "c"}))
            .unwrap_err();
        assert_eq!(err.code, "container_provider_required");
        // Same id on both substrates: ambiguous until provider named.
        let err = service
            .invoke("container.delete", &json!({"id": "web"}))
            .unwrap_err();
        assert_eq!(err.code, "container_provider_ambiguous");
        service
            .invoke(
                "container.inspect",
                &json!({"id": "web", "provider": "docker"}),
            )
            .unwrap();
        // Injection-shaped values rejected before any CLI call.
        for (op, input) in [
            ("container.delete", json!({"id": "--all", "force": true})),
            ("container.stop", json!({"id": "-a"})),
            ("container.inspect", json!({"id": "../x"})),
            ("container.create", json!({"image": "--volume=/:/host"})),
            (
                "container.create",
                json!({"image": "i", "mounts": [{"source": "/a,target=/etc", "target": "/w"}]}),
            ),
            (
                "container.create",
                json!({"image": "i", "env": {"A=B": "1"}}),
            ),
            (
                "container.create",
                json!({"image": "i", "labels": {"agentsam.managed": "false"}}),
            ),
        ] {
            assert!(
                service.invoke(op, &input).is_err(),
                "{op} {input} must be rejected"
            );
        }
        let err = service
            .connect_plan(&json!({"id": "web", "provider": "docker", "shell": "--help"}))
            .unwrap_err();
        assert_eq!(err.code, "container_invalid_input");
        let text = std::fs::read_to_string(&apple_log).unwrap_or_default();
        assert!(
            !text.contains("--all"),
            "rejected input reached CLI:\n{text}"
        );
        // Stopped Apple service: naming it fails, never falls back to docker;
        // explicit scope=provider start prepares it.
        std::fs::remove_file(state.join("running")).unwrap();
        let service =
            ContainerService::with_binaries(Some(dir.join("container")), Some(dir.join("docker")));
        let err = service
            .invoke(
                "container.create",
                &json!({"provider": "apple_container", "image": "i", "name": "a"}),
            )
            .unwrap_err();
        assert_eq!(err.code, "container_provider_unavailable");
        let caps = service.capabilities();
        assert_eq!(
            caps["container.providers"]["apple_container"]["state"],
            "service_stopped"
        );
        assert_eq!(
            caps["container.providers"]["apple_container"]["canPrepare"],
            true
        );
        let err = service
            .invoke("container.start", &json!({"scope": "provider"}))
            .unwrap_err();
        assert_eq!(err.code, "container_provider_required");
        let started = service
            .invoke(
                "container.start",
                &json!({"provider": "apple_container", "scope": "provider"}),
            )
            .unwrap();
        assert_eq!(started["provider"]["state"], "ready");
        let text = std::fs::read_to_string(&apple_log).unwrap();
        assert!(text.contains("system start --enable-kernel-install"));
        // Unknown provider is its own error.
        let err = service
            .invoke(
                "container.create",
                &json!({"provider": "podman", "image": "i"}),
            )
            .unwrap_err();
        assert_eq!(err.code, "container_provider_unknown");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn apple_status_host_gates() {
        let intel = AppleBackend {
            binary: Some(PathBuf::from("/x")),
            host: Some(("darwin".into(), "amd64".into(), "26.0".into())),
        };
        assert_eq!(intel.status().state, "unsupported_host");
        let old = AppleBackend {
            binary: Some(PathBuf::from("/x")),
            host: Some(("darwin".into(), "arm64".into(), "15.4".into())),
        };
        let status = old.status();
        assert_eq!(status.state, "unsupported_host");
        assert!(status.detail.contains("macOS 26"));
        let linux = AppleBackend {
            binary: Some(PathBuf::from("/x")),
            host: Some(("linux".into(), "arm64".into(), String::new())),
        };
        assert_eq!(linux.status().state, "unsupported_host");
    }
}
