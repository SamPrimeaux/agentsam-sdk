//! Installed Git execution for the native authority daemon. No shell, no Go sidecar.
use crate::runtime_operations as ops;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};
const MIB: usize = 1 << 20;
const STRUCTURED: &[&str] = &[
    "inspect",
    "status",
    "diff",
    "log",
    "resolve",
    "refs",
    "branches",
    "worktrees",
    "show",
    "tree",
    "object",
    "index",
    "reflog",
    "blame",
];
pub type Reply = Result<Value, GitError>;
pub struct GitError(pub u16, pub &'static str, pub String);
fn err(status: u16, code: &'static str, msg: impl Into<String>) -> GitError {
    GitError(status, code, msg.into())
}
fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("")
}
fn enabled(v: &Value, k: &str) -> bool {
    v[k].as_bool() == Some(true)
}
fn num(v: &Value, a: &str, b: &str, default: usize, cap: usize) -> usize {
    let n = v[a].as_u64().unwrap_or(0).max(v[b].as_u64().unwrap_or(0));
    if n == 0 {
        default
    } else {
        n.min(cap as u64) as usize
    }
}
fn cwd(v: &Value) -> Result<PathBuf, GitError> {
    let s = text(v, "cwd").trim();
    if v.get("cwd").is_some() && !v["cwd"].is_string() || s.contains('\0') || s.len() > 4096 {
        return Err(err(400, "git_cwd_invalid", "invalid filesystem path"));
    }
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    let p = if s.is_empty() {
        home.clone()
    } else if let Some(rest) = s.strip_prefix("~/") {
        home.join(rest)
    } else {
        let p = PathBuf::from(s);
        if p.is_absolute() {
            p
        } else {
            home.join(p)
        }
    };
    let p = p
        .canonicalize()
        .map_err(|e| err(400, "git_cwd_invalid", e.to_string()))?;
    if !p.is_dir() {
        return Err(err(
            400,
            "git_cwd_invalid",
            "Git working directory must be a directory",
        ));
    }
    Ok(p)
}
struct Run {
    out: Vec<u8>,
    stderr: Vec<u8>,
    exit: i32,
    ot: bool,
    et: bool,
    timed: bool,
    ms: u64,
}
fn drain<R: Read + Send + 'static>(
    mut pipe: R,
    limit: usize,
) -> thread::JoinHandle<(Vec<u8>, bool)> {
    thread::spawn(move || {
        let mut out = Vec::new();
        let mut buf = [0u8; 65536];
        let mut trunc = false;
        while let Ok(n) = pipe.read(&mut buf) {
            if n == 0 {
                break;
            }
            let take = n.min(limit.saturating_sub(out.len()));
            out.extend_from_slice(&buf[..take]);
            trunc |= take < n;
        }
        (out, trunc)
    })
}
fn run(
    cwd: Option<&Path>,
    args: &[String],
    stdin: &str,
    timeout: usize,
    limit: usize,
) -> Result<Run, GitError> {
    let start = Instant::now();
    let mut command = Command::new("git");
    command
        .args(args)
        .stdin(if stdin.is_empty() {
            Stdio::null()
        } else {
            Stdio::piped()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(cwd) = cwd {
        command.current_dir(cwd);
    }
    for key in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_COMMON_DIR",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        "GIT_NAMESPACE",
        "GIT_PREFIX",
    ] {
        command.env_remove(key);
    }
    for (key, value) in [
        ("GIT_TERMINAL_PROMPT", "0"),
        ("GIT_PAGER", "cat"),
        ("PAGER", "cat"),
        ("GIT_EDITOR", "true"),
        ("GIT_SEQUENCE_EDITOR", "true"),
        ("GIT_MERGE_AUTOEDIT", "no"),
        ("GCM_INTERACTIVE", "never"),
        ("LC_ALL", "C"),
    ] {
        command.env(key, value);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = command.spawn().map_err(|e| {
        err(
            if e.kind() == std::io::ErrorKind::NotFound {
                503
            } else {
                400
            },
            if e.kind() == std::io::ErrorKind::NotFound {
                "git_unavailable"
            } else {
                "git_command_failed"
            },
            e.to_string(),
        )
    })?;
    let stdout = drain(child.stdout.take().unwrap(), limit);
    let stderr = drain(child.stderr.take().unwrap(), limit);
    if let Some(mut pipe) = child.stdin.take() {
        let input = stdin.as_bytes().to_vec();
        thread::spawn(move || {
            let _ = pipe.write_all(&input);
        });
    }
    let mut timed = false;
    let exit = loop {
        match child.try_wait() {
            Ok(Some(s)) => break s.code().unwrap_or(-1),
            Ok(None) if start.elapsed() < Duration::from_millis(timeout as u64) => {
                thread::sleep(Duration::from_millis(5))
            }
            _ => {
                timed = true;
                kill_group(&mut child);
                let _ = child.wait();
                break -1;
            }
        }
    };
    // Bound drain time even when descendants have inherited pipes.
    let deadline = start + Duration::from_millis(timeout as u64);
    while (!stdout.is_finished() || !stderr.is_finished()) && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(5));
    }
    if !stdout.is_finished() || !stderr.is_finished() {
        kill_group(&mut child);
        timed = true;
    }
    let grace = Instant::now() + Duration::from_secs(2);
    while (!stdout.is_finished() || !stderr.is_finished()) && Instant::now() < grace {
        thread::sleep(Duration::from_millis(5));
    }
    let (out, ot) = if stdout.is_finished() {
        stdout.join().unwrap_or_default()
    } else {
        (Vec::new(), true)
    };
    let (stderr, et) = if stderr.is_finished() {
        stderr.join().unwrap_or_default()
    } else {
        (Vec::new(), true)
    };
    Ok(Run {
        out,
        stderr,
        exit: if timed { -1 } else { exit },
        ot,
        et,
        timed,
        ms: start.elapsed().as_millis() as u64,
    })
}
fn kill_group(child: &mut std::process::Child) {
    #[cfg(unix)]
    unsafe {
        libc::killpg(child.id() as i32, libc::SIGKILL);
    }
    let _ = child.kill();
}
fn v(args: &[&str]) -> Vec<String> {
    args.iter().map(|a| a.to_string()).collect()
}
fn query(cwd: Option<&Path>, args: &[String], allow_one: bool) -> Result<String, GitError> {
    let mut argv = v(&["--no-pager"]);
    argv.extend_from_slice(args);
    let r = run(cwd, &argv, "", 15000, 8 * MIB)?;
    if r.timed {
        return Err(err(504, "git_timeout", "Git inspection timed out"));
    }
    if r.ot || r.et {
        return Err(err(
            413,
            "git_output_too_large",
            "Git output exceeded inspection budget",
        ));
    }
    if r.exit != 0 && !(allow_one && r.exit == 1) {
        let msg = String::from_utf8_lossy(if r.stderr.is_empty() {
            &r.out
        } else {
            &r.stderr
        });
        let not_repo = msg.to_lowercase().contains("not a git repository");
        return Err(err(
            if not_repo { 409 } else { 400 },
            if not_repo {
                "not_git_repository"
            } else {
                "git_command_failed"
            },
            msg.chars().take(500).collect::<String>(),
        ));
    }
    Ok(String::from_utf8_lossy(&r.out).into_owned())
}
fn q(cwd: &Path, args: &[&str]) -> Result<String, GitError> {
    query(Some(cwd), &v(args), false)
}
fn opt(cwd: Option<&Path>, args: &[&str]) -> String {
    query(cwd, &v(args), false)
        .unwrap_or_default()
        .trim()
        .to_owned()
}
fn installed() -> BTreeSet<String> {
    opt(None, &["--list-cmds=main,others,builtins"])
        .split_whitespace()
        .map(str::to_owned)
        .collect()
}
pub fn available_operations() -> Vec<&'static str> {
    let cmds = installed();
    if cmds.is_empty() {
        return Vec::new();
    }
    let mut list = vec![
        ops::GIT_DISCOVER,
        ops::GIT_EXECUTE,
        ops::GIT_INSPECT,
        ops::GIT_STATUS,
        ops::GIT_DIFF,
        ops::GIT_LOG,
        ops::GIT_RESOLVE,
        ops::GIT_REFS,
        ops::GIT_BRANCHES,
        ops::GIT_WORKTREES,
        ops::GIT_SHOW,
        ops::GIT_TREE,
        ops::GIT_OBJECT,
        ops::GIT_INDEX,
        ops::GIT_REFLOG,
        ops::GIT_BLAME,
    ];
    list.extend(
        ops::GIT_BINDINGS
            .iter()
            .filter(|(_, cmd)| cmds.contains(*cmd))
            .map(|(id, _)| *id),
    );
    list
}
fn has(args: &[String], flags: &[&str]) -> bool {
    for a in args {
        if a == "--" {
            break;
        }
        for f in flags {
            if a == f
                || a.starts_with(&format!("{f}="))
                || f.len() == 2
                    && a.len() > 2
                    && a.starts_with('-')
                    && !a.starts_with("--")
                    && a[1..].contains(&f[1..])
            {
                return true;
            }
        }
    }
    false
}
fn classify(cmd: &str, args: &[String], alias: &str) -> (Vec<&'static str>, bool, bool) {
    if !alias.is_empty() {
        let code = alias.trim_start().starts_with('!');
        return (
            if code {
                vec!["executes_code", "write"]
            } else {
                vec!["write"]
            },
            code,
            false,
        );
    }
    let mut classes = vec![if ops::GIT_READ_COMMANDS.contains(&cmd) {
        "read"
    } else {
        "write"
    }];
    let pos: Vec<_> = args
        .iter()
        .take_while(|a| a.as_str() != "--")
        .filter(|a| !a.starts_with('-'))
        .map(String::as_str)
        .collect();
    let first = pos.first().copied().unwrap_or("");
    let config_sensitive = |s: &str| {
        let s = s.to_lowercase();
        [
            "alias.",
            "core.sshcommand",
            "core.fsmonitor",
            "core.hookspath",
            "core.pager",
            "core.editor",
            "core.askpass",
            "core.gitproxy",
            "sequence.editor",
            "diff.external",
            "uploadpack.packobjectshook",
            "protocol.ext.allow",
            "credential.",
            "gpg.",
            "diff.",
            "merge.",
            "filter.",
            "difftool.",
            "mergetool.",
            "browser.",
            "man.",
        ]
        .iter()
        .any(|k| s.contains(k))
    };
    let mut code = ops::GIT_CODE_EXECUTION_COMMANDS.contains(&cmd)
        || has(args, &["--upload-pack", "--receive-pack", "--exec"])
        || cmd == "rebase" && has(args, &["-x"])
        || cmd == "submodule" && first == "foreach"
        || cmd == "bisect" && first == "run";
    if matches!(cmd, "config" | "clone")
        && args.iter().any(|a| config_sensitive(a))
        && (cmd == "clone"
            || pos.len() > 1 && !matches!(first, "get" | "list")
            || has(args, &["--add", "--replace-all", "--edit", "-e"]))
    {
        code = true;
    }
    let interactive = ops::GIT_TERMINAL_ONLY_COMMANDS.contains(&cmd)
        || cmd == "add"
            && has(
                args,
                &["-p", "--patch", "-i", "--interactive", "-e", "--edit"],
            )
        || cmd == "rebase" && has(args, &["-i", "--interactive"])
        || matches!(cmd, "checkout" | "restore" | "reset" | "stash")
            && has(args, &["-p", "--patch"])
        || cmd == "help" && !has(args, &["-a", "--all", "-g", "--guides", "-c", "--config"]);
    if cmd == "config"
        && (matches!(first, "get" | "list")
            || pos.len() < 2
                && !has(
                    args,
                    &[
                        "--add",
                        "--unset",
                        "--edit",
                        "--replace-all",
                        "--remove-section",
                        "--rename-section",
                    ],
                ))
        || cmd == "stash" && matches!(first, "list" | "show")
        || cmd == "worktree" && first == "list"
        || cmd == "notes" && matches!(first, "" | "list" | "show")
        || cmd == "remote" && matches!(first, "" | "show" | "get-url")
        || cmd == "reflog" && matches!(first, "" | "show" | "list" | "exists")
        || cmd == "sparse-checkout" && first == "list"
        || cmd == "submodule" && matches!(first, "" | "status" | "summary")
        || matches!(cmd, "branch" | "tag")
            && (pos.is_empty()
                || has(
                    args,
                    &[
                        "-l",
                        "--list",
                        "--contains",
                        "--merged",
                        "--no-merged",
                        "--show-current",
                    ],
                ))
            && !has(args, &["-d", "-D", "-m", "-M", "-c", "-C"])
    {
        classes = vec!["read"];
    }
    if ops::GIT_NETWORK_COMMANDS.contains(&cmd)
        || cmd == "remote" && matches!(first, "update" | "prune")
        || cmd == "submodule" && matches!(first, "update" | "sync")
    {
        classes.push("network")
    }
    if code {
        classes.push("executes_code")
    }
    if matches!(cmd, "reset" | "rebase" | "filter-branch")
        || cmd == "commit" && has(args, &["--amend"])
    {
        classes.push("history_rewrite")
    }
    let force_push = cmd == "push"
        && has(
            args,
            &[
                "-f",
                "--force",
                "--force-with-lease",
                "--force-if-includes",
                "-d",
                "--delete",
                "--mirror",
                "--prune",
            ],
        );
    if matches!(cmd, "clean" | "filter-branch")
        || cmd == "reset" && has(args, &["--hard", "--merge", "--keep"])
        || force_push
        || cmd == "push" && pos.iter().any(|a| a.starts_with('+') || a.starts_with(':'))
        || cmd == "branch" && has(args, &["-D"])
        || cmd == "tag" && has(args, &["-d", "--delete"])
        || cmd == "checkout" && (has(args, &["-f", "--force"]) || args.iter().any(|a| a == "--"))
        || cmd == "switch" && has(args, &["-f", "--force", "--discard-changes"])
        || cmd == "restore"
            && !(has(args, &["--staged", "-S"]) && !has(args, &["--worktree", "-W"]))
        || cmd == "rm" && !has(args, &["--cached", "-n", "--dry-run"])
        || cmd == "stash" && matches!(first, "drop" | "clear")
        || cmd == "worktree" && matches!(first, "remove" | "prune")
        || cmd == "reflog" && matches!(first, "expire" | "delete")
        || cmd == "prune" && !has(args, &["-n", "--dry-run"])
        || cmd == "gc" && has(args, &["--aggressive", "--prune=now"])
        || cmd == "update-ref" && has(args, &["-d"])
    {
        classes.push("destructive")
    }
    if force_push {
        classes.push("history_rewrite")
    }
    if cmd.starts_with("credential") {
        classes.push("credentials")
    };
    (classes, code, interactive)
}
fn b64(data: &[u8]) -> String {
    const A: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for c in data.chunks(3) {
        let x = (c[0] as usize) << 16
            | ((*c.get(1).unwrap_or(&0) as usize) << 8)
            | *c.get(2).unwrap_or(&0) as usize;
        out.push(A[(x >> 18) & 63] as char);
        out.push(A[(x >> 12) & 63] as char);
        out.push(if c.len() > 1 {
            A[(x >> 6) & 63] as char
        } else {
            '='
        });
        out.push(if c.len() > 2 { A[x & 63] as char } else { '=' });
    }
    out
}
static RECEIPT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
fn execution_id() -> String {
    use sha2::{Digest, Sha256};
    let s = format!(
        "{:?}-{}-{}",
        std::time::SystemTime::now(),
        std::process::id(),
        RECEIPT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    );
    format!(
        "gx_{}",
        Sha256::digest(s.as_bytes())
            .iter()
            .take(10)
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    )
}
fn execute(cwd: &Path, input: &Value, fixed: Option<&str>) -> Reply {
    let mut args = Vec::new();
    if let Some(cmd) = fixed {
        args.push(cmd.to_owned())
    }
    if let Some(value) = input.get("args") {
        let a = value
            .as_array()
            .ok_or_else(|| err(400, "git_args_invalid", "args must be an array"))?;
        for x in a {
            args.push(
                x.as_str()
                    .ok_or_else(|| err(400, "git_args_invalid", "args must contain strings"))?
                    .to_owned(),
            )
        }
    }
    if args.is_empty()
        || args.len() > 512
        || args.iter().map(String::len).sum::<usize>() > 256 * 1024
        || args.iter().any(|a| a.contains('\0'))
    {
        return Err(err(400, "git_args_invalid", "invalid argv"));
    }
    let cmd = if args == ["--version"] {
        "version"
    } else {
        &args[0]
    };
    if cmd.starts_with('-') {
        return Err(err(
            400,
            "git_global_option_denied",
            "use cwd and a Git subcommand",
        ));
    }
    if cmd.len() > 64
        || !cmd.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
        || !cmd
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
    {
        return Err(err(400, "git_args_invalid", "invalid Git subcommand"));
    }
    let cmds = installed();
    let alias = if cmds.contains(cmd) {
        String::new()
    } else {
        opt(Some(cwd), &["config", "--get", &format!("alias.{cmd}")])
    };
    if !cmds.contains(cmd) && alias.is_empty() {
        return Err(err(
            400,
            "git_command_unknown",
            "Git command is not installed",
        ));
    }
    let (classes, code, interactive) = classify(cmd, &args[1..], &alias);
    if interactive || enabled(input, "interactive") {
        return Err(err(
            409,
            "git_requires_terminal",
            "interactive Git requires a terminal session",
        ));
    }
    if code && !enabled(input, "allowCodeExecution") && !enabled(input, "allow_code_execution") {
        return Err(err(
            403,
            "git_code_execution_not_allowed",
            "explicit code execution permission required",
        ));
    }
    let stdin = text(input, "stdin");
    if input.get("stdin").is_some() && !input["stdin"].is_string() {
        return Err(err(400, "invalid_input", "stdin must be a string"));
    }
    if stdin.len() > 8 * MIB {
        return Err(err(413, "git_stdin_too_large", "stdin exceeds 8 MiB"));
    }
    let r = run(
        Some(cwd),
        &args,
        stdin,
        num(
            input,
            "timeout_ms",
            "timeoutMs",
            if classes.contains(&"network") {
                300000
            } else {
                60000
            },
            3600000,
        ),
        num(
            input,
            "max_output_bytes",
            "maxOutputBytes",
            8 * MIB,
            64 * MIB,
        ),
    )?;
    let (out, encoding) = if text(input, "encoding") == "base64" {
        (b64(&r.out), "base64")
    } else {
        match String::from_utf8(r.out) {
            Ok(s) => (s, "utf8"),
            Err(e) => (
                String::from_utf8_lossy(e.as_bytes()).into_owned(),
                "utf8-lossy",
            ),
        }
    };
    Ok(
        json!({"executionId":execution_id(),"command":cmd,"classes":classes,"exitCode":r.exit,"stdout":out,"stderr":String::from_utf8_lossy(&r.stderr),"stdoutEncoding":encoding,"stdoutTruncated":r.ot,"stderrTruncated":r.et,"durationMs":r.ms,"cancelled":false,"timedOut":r.timed}),
    )
}
fn discover(cwd: Option<&Path>) -> Reply {
    let cmds = installed();
    if cmds.is_empty() {
        return Ok(json!({"installed":false}));
    }
    let aliases: BTreeSet<String> = opt(cwd, &["config", "--get-regexp", r"^alias\."])
        .lines()
        .filter_map(|l| {
            l.split_once(' ')
                .and_then(|(k, _)| k.strip_prefix("alias."))
        })
        .map(str::to_owned)
        .collect();
    let rows:Vec<_>=cmds.union(&aliases).map(|cmd|{let name=format!("git.command.{cmd}");let bound=cmds.contains(cmd)&&ops::GIT_BINDINGS.iter().any(|(id,_)|*id==name);let mut row=json!({"name":cmd,"operation":if bound{name}else{"git.execute".into()},"available":true,"argsIncludeCommand":!bound});if !cmds.contains(cmd){row["alias"]=json!(true)}row}).collect();
    let external: Vec<String> = opt(None, &["--list-cmds=others"])
        .split_whitespace()
        .map(str::to_owned)
        .collect();
    let version = opt(None, &["version"]);
    let numbers: Vec<u32> = version
        .split(|c: char| !c.is_ascii_digit())
        .filter_map(|s| s.parse().ok())
        .collect();
    let current = (
        numbers.first().copied().unwrap_or(0),
        numbers.get(1).copied().unwrap_or(0),
    );
    let mut features = serde_json::Map::new();
    for (name, floor) in ops::GIT_FEATURE_VERSIONS {
        features.insert((*name).into(), json!(current >= *floor));
    }
    features.insert("lfs".into(), json!(external.iter().any(|s| s == "lfs")));
    let domains:Vec<_>=ops::GIT_DOMAINS.iter().map(|(name,group)|json!({"name":name,"commands":group.iter().map(|cmd|json!({"name":cmd,"available":cmds.contains(*cmd),"classes":classify(cmd,&[],"").0})).collect::<Vec<_>>()})).collect();
    let grouped: BTreeSet<_> = ops::GIT_DOMAINS
        .iter()
        .flat_map(|(_, commands)| commands.iter().copied())
        .collect();
    let path = std::env::var_os("PATH").and_then(|paths| {
        std::env::split_paths(&paths)
            .map(|p| p.join(if cfg!(windows) { "git.exe" } else { "git" }))
            .find(|p| p.is_file())
    });
    Ok(
        json!({"installed":true,"version":version,"path":path,"execPath":opt(None,&["--exec-path"]),"commands":rows,"aliases":aliases,"external":external,"otherNative":cmds.iter().filter(|c|!external.contains(c)&&!grouped.contains(c.as_str())).collect::<Vec<_>>(),"domains":domains,"features":features,"identity":{"userName":!opt(cwd,&["config","--get","user.name"]).is_empty(),"userEmail":!opt(cwd,&["config","--get","user.email"]).is_empty(),"signing":opt(cwd,&["config","--get","commit.gpgsign"])=="true","credentialHelper":!opt(cwd,&["config","--get","credential.helper"]).is_empty()},"execution":{"defaultTimeoutMs":60000,"networkTimeoutMs":300000,"maxTimeoutMs":3600000,"defaultOutputBytes":8*MIB,"maxOutputBytes":64*MIB,"interactive":false,"classes":["read","write","network","destructive","history_rewrite","executes_code","credentials"],"codeExecutionRequiresFlag":"allowCodeExecution"}}),
    )
}
fn reference<'a>(input: &'a Value, default: &'a str) -> Result<&'a str, GitError> {
    let r = text(input, "ref");
    let r = if r.is_empty() { default } else { r };
    if r.len() > 1024 || r.starts_with('-') || r.contains(['\0', '\r', '\n']) {
        return Err(err(400, "git_ref_invalid", "invalid Git revision"));
    }
    Ok(r)
}
fn path(raw: &str) -> Result<String, GitError> {
    let p = raw.trim().replace('\\', "/");
    if p.is_empty()
        || p.starts_with('/')
        || p.contains('\0')
        || p.split('/').any(|v| matches!(v, ".." | ".git"))
        || p.as_bytes().get(1) == Some(&b':')
    {
        return Err(err(400, "git_path_invalid", "invalid repository path"));
    }
    Ok(p)
}
fn resolve(cwd: &Path, r: &str, suffix: &str) -> Result<String, GitError> {
    Ok(q(
        cwd,
        &[
            "rev-parse",
            "--verify",
            "--end-of-options",
            &format!("{r}{suffix}"),
        ],
    )?
    .trim()
    .into())
}
fn records(raw: &str, n: usize) -> Result<Vec<Vec<&str>>, GitError> {
    if raw.is_empty() {
        return Ok(vec![]);
    }
    let f: Vec<_> = raw.strip_suffix('\0').unwrap_or(raw).split('\0').collect();
    if f.len() % n != 0 {
        return Err(err(502, "git_output_invalid", "unexpected Git records"));
    }
    Ok(f.chunks(n).map(<[&str]>::to_vec).collect())
}
fn limit(inp: &Value, default: usize, cap: usize) -> usize {
    num(inp, "limit", "limit", default, cap)
}
fn structured(op: &str, cwd: &Path, inp: &Value) -> Reply {
    let r = reference(inp, "HEAD")?;
    match op {
        "resolve" => Ok(json!({"ref":r,"commit":resolve(cwd,r,"^{commit}")?})),
        "log" | "reflog" => {
            let n = limit(inp, 50, if op == "log" { 200 } else { 1000 });
            let ns = n.to_string();
            if op == "log" {
                let oid = resolve(cwd, r, "^{commit}")?;
                let raw = q(
                    cwd,
                    &[
                        "log",
                        "--no-show-signature",
                        "--no-notes",
                        "--no-patch",
                        "--format=%H%x00%P%x00%aI%x00%s",
                        "-z",
                        "-n",
                        &ns,
                        &oid,
                        "--",
                    ],
                )?;
                let rows:Vec<_>=records(&raw,4)?.iter().map(|p|json!({"commit":p[0],"parents":p[1].split_whitespace().collect::<Vec<_>>(),"authored_at":p[2],"subject":p[3]})).collect();
                Ok(json!({"commits":rows,"limit":n}))
            } else {
                let raw = q(
                    cwd,
                    &[
                        "log",
                        "-g",
                        "--no-show-signature",
                        "-z",
                        "-n",
                        &ns,
                        "--format=%H%x00%gd%x00%gs%x00%cI",
                        r,
                        "--",
                    ],
                )?;
                let rows: Vec<_> = records(&raw, 4)?
                    .iter()
                    .map(|p| json!({"commit":p[0],"selector":p[1],"message":p[2],"date":p[3]}))
                    .collect();
                Ok(json!({"ref":r,"entries":rows,"limit":n}))
            }
        }
        "worktrees" => {
            let mut rows = vec![];
            let mut row = serde_json::Map::new();
            for line in q(cwd, &["worktree", "list", "--porcelain", "-z"])?.split('\0') {
                if line.is_empty() {
                    if !row.is_empty() {
                        rows.push(Value::Object(std::mem::take(&mut row)))
                    }
                } else if let Some((k, v)) = line.split_once(' ') {
                    row.insert(k.into(), json!(v));
                } else {
                    row.insert(line.into(), json!(true));
                }
            }
            if !row.is_empty() {
                rows.push(Value::Object(row))
            }
            Ok(json!({"worktrees":rows}))
        }
        "refs" | "branches" => {
            let mut ns = vec!["heads", "remotes", "tags"];
            if let Some(n) = inp.get("namespaces") {
                ns = n
                    .as_array()
                    .ok_or_else(|| err(400, "git_namespace_invalid", "invalid namespaces"))?
                    .iter()
                    .map(|v| v.as_str().unwrap_or(""))
                    .collect();
                if ns.is_empty() {
                    ns = vec!["heads", "remotes", "tags"]
                }
            }
            if ns
                .iter()
                .any(|n| !matches!(*n, "heads" | "remotes" | "tags" | "notes" | "stash" | "all"))
            {
                return Err(err(400, "git_namespace_invalid", "invalid namespaces"));
            }
            let prefixes = if op == "branches" {
                vec!["refs/heads".into(), "refs/remotes".into()]
            } else if ns.contains(&"all") {
                vec![]
            } else {
                ns.iter().map(|n| format!("refs/{n}")).collect()
            };
            let mut args=v(&["for-each-ref","--sort=refname",&format!("--count={}",if op=="branches"{5000}else{limit(inp,500,5000)}),"--format=%(refname)%00%(objectname)%00%(objecttype)%00%(*objectname)%00%(HEAD)%00%(upstream)%00%(upstream:track)%00%(creatordate:iso-strict)%00%(subject)"]);
            args.extend(prefixes);
            let raw = query(Some(cwd), &args, false)?;
            let mut rows = vec![];
            for line in raw.lines() {
                let p: Vec<_> = line.split('\0').collect();
                if p.len() != 9 {
                    return Err(err(502, "git_output_invalid", "invalid ref records"));
                }
                let current = p[4] == "*";
                let remote = p[0].starts_with("refs/remotes/");
                if op == "branches" {
                    rows.push(json!({"ref":p[0],"commit":p[1],"current":current,"remote":remote}));
                    continue;
                }
                let short = p[0]
                    .strip_prefix("refs/heads/")
                    .or_else(|| p[0].strip_prefix("refs/remotes/"))
                    .or_else(|| p[0].strip_prefix("refs/tags/"))
                    .unwrap_or(p[0]);
                let mut row = json!({"ref":p[0],"shortName":short,"object":p[1],"type":p[2],"commit":if p[3].is_empty(){p[1]}else{p[3]},"current":current,"remote":remote,"tag":p[0].starts_with("refs/tags/"),"annotated":!p[3].is_empty(),"date":p[7],"subject":p[8]});
                if !p[5].is_empty() {
                    row["upstream"] = json!(p[5]);
                    row["track"] = json!(p[6].trim_matches(['[', ']']));
                }
                rows.push(row)
            }
            let mut result = json!({});
            result[op] = json!(rows);
            Ok(result)
        }
        "tree" | "index" => {
            let tree = if op == "tree" {
                Some(resolve(cwd, r, "^{tree}")?)
            } else {
                None
            };
            let mut args = if let Some(t) = &tree {
                let mut a = v(&["ls-tree", "-z", "-l"]);
                if enabled(inp, "recursive") {
                    a.push("-r".into())
                }
                a.extend(v(&[t, "--"]));
                a
            } else {
                v(&["ls-files", "-z", "--stage", "--"])
            };
            if !text(inp, "path").is_empty() {
                args.push(path(text(inp, "path"))?)
            }
            let raw = query(Some(cwd), &args, false)?;
            let mut entries = vec![];
            let mut unmerged = 0;
            for line in raw.split('\0') {
                let Some((meta, name)) = line.split_once('\t') else {
                    continue;
                };
                let f: Vec<_> = meta.split_whitespace().collect();
                if tree.is_some() && f.len() == 4 {
                    let mut row = json!({"mode":f[0],"type":f[1],"object":f[2],"path":name});
                    if let Ok(n) = f[3].parse::<u64>() {
                        row["size"] = json!(n)
                    }
                    entries.push(row)
                } else if tree.is_none() && f.len() == 3 {
                    let stage = f[2].parse::<u64>().unwrap_or(0);
                    if stage > 0 {
                        unmerged += 1
                    }
                    entries.push(json!({"mode":f[0],"object":f[1],"stage":stage,"path":name}))
                }
            }
            let n = if tree.is_some() {
                limit(inp, 1000, 10000)
            } else {
                limit(inp, 2000, 50000)
            };
            let truncated = entries.len() > n;
            entries.truncate(n);
            if let Some(t) = tree {
                Ok(json!({"ref":r,"tree":t,"entries":entries,"truncated":truncated}))
            } else {
                Ok(json!({"entries":entries,"unmerged":unmerged,"truncated":truncated}))
            }
        }
        "object" => {
            let r = reference(inp, "")?;
            if r.is_empty() {
                return Err(err(400, "git_ref_invalid", "ref required"));
            }
            let oid = resolve(cwd, r, "")?;
            let typ = q(cwd, &["cat-file", "-t", &oid])?.trim().to_owned();
            let size = q(cwd, &["cat-file", "-s", &oid])?
                .trim()
                .parse::<u64>()
                .unwrap_or(0);
            let rr = run(
                Some(cwd),
                &v(&["cat-file", if typ == "blob" { "blob" } else { "-p" }, &oid]),
                "",
                60000,
                num(inp, "max_bytes", "maxBytes", MIB, 8 * MIB),
            )?;
            if rr.exit != 0 {
                return Err(err(
                    400,
                    "git_command_failed",
                    String::from_utf8_lossy(&rr.stderr),
                ));
            }
            let (encoding, content) = match std::str::from_utf8(&rr.out) {
                Ok(s) if !s.contains('\0') => ("utf8", s.to_owned()),
                _ => ("base64", b64(&rr.out)),
            };
            Ok(
                json!({"object":oid,"type":typ,"size":size,"truncated":rr.ot,"encoding":encoding,"content":content}),
            )
        }
        "blame" => {
            let p = path(text(inp, "path"))?;
            let r = reference(inp, "")?;
            let n = limit(inp, 2000, 20000);
            let start = num(inp, "start_line", "startLine", 0, i32::MAX as usize);
            let end = num(inp, "end_line", "endLine", 0, i32::MAX as usize);
            let mut args = v(&["blame", "--porcelain"]);
            if start > 0 {
                args.extend(v(&[
                    "-L",
                    &format!("{start},{}", if end >= start { end } else { start + n - 1 }),
                ]))
            }
            if !r.is_empty() {
                args.push(r.into())
            }
            args.extend(v(&["--", &p]));
            let raw = query(Some(cwd), &args, false)?;
            let mut metas: BTreeMap<String, Value> = BTreeMap::new();
            let mut rows = vec![];
            let mut current = String::new();
            let mut line_no = 0;
            for line in raw.lines() {
                if let Some(content) = line.strip_prefix('\t') {
                    if let Some(meta) = metas.get(&current) {
                        let mut row = meta.clone();
                        row["line"] = json!(line_no);
                        row["commit"] = json!(current);
                        row["content"] = json!(content);
                        rows.push(row)
                    }
                    continue;
                }
                let f: Vec<_> = line.split_whitespace().collect();
                if f.len() >= 3
                    && matches!(f[0].len(), 40 | 64)
                    && f[0].bytes().all(|b| b.is_ascii_hexdigit())
                {
                    current = f[0].into();
                    line_no = f[2].parse::<u64>().unwrap_or(0);
                    metas.entry(current.clone()).or_insert(json!({"author":"","email":"","authoredAt":0,"summary":"","boundary":false}));
                    continue;
                }
                if let Some(meta) = metas.get_mut(&current) {
                    let (k, val) = line.split_once(' ').unwrap_or((line, ""));
                    match k {
                        "author" | "summary" => meta[k] = json!(val),
                        "author-mail" => meta["email"] = json!(val.trim_matches(['<', '>'])),
                        "author-time" => {
                            meta["authoredAt"] = json!(val.parse::<i64>().unwrap_or(0))
                        }
                        "boundary" => meta["boundary"] = json!(true),
                        _ => {}
                    }
                }
            }
            let truncated = rows.len() > n;
            rows.truncate(n);
            Ok(json!({"path":p,"ref":r,"lines":rows,"truncated":truncated}))
        }
        "show" => show(cwd, r),
        "inspect" => inspect(cwd),
        "status" | "diff" => status_diff(op, cwd, inp),
        _ => Err(err(
            404,
            "runtime_operation_unsupported",
            "unknown Git operation",
        )),
    }
}
fn numstats(raw: &str) -> BTreeMap<String, (Option<u64>, Option<u64>)> {
    let mut out = BTreeMap::new();
    let mut iter = raw.split('\0');
    while let Some(line) = iter.next() {
        let mut f = line.splitn(3, '\t');
        if let (Some(a), Some(b), Some(p)) = (f.next(), f.next(), f.next()) {
            let p = if p.is_empty() {
                let _ = iter.next();
                iter.next().unwrap_or("")
            } else {
                p
            };
            out.insert(p.into(), (a.parse().ok(), b.parse().ok()));
        }
    }
    out
}
fn show(cwd: &Path, r: &str) -> Reply {
    let oid = resolve(cwd, r, "^{commit}")?;
    let raw = q(
        cwd,
        &[
            "show",
            "-s",
            "--no-show-signature",
            "--no-notes",
            "--format=%H%x00%T%x00%P%x00%an%x00%ae%x00%aI%x00%cn%x00%ce%x00%cI%x00%s%x00%B",
            &oid,
        ],
    )?;
    let p: Vec<_> = raw.splitn(11, '\0').collect();
    if p.len() != 11 {
        return Err(err(502, "git_output_invalid", "invalid show record"));
    }
    let parents: Vec<_> = p[2].split_whitespace().collect();
    let target = if parents.is_empty() {
        v(&["--root", &oid])
    } else {
        v(&[parents[0], &oid])
    };
    let mut names = v(&[
        "diff-tree",
        "-r",
        "-z",
        "--no-commit-id",
        "-M",
        "--name-status",
    ]);
    names.extend(target.clone());
    let mut numbers = v(&["diff-tree", "-r", "-z", "--no-commit-id", "-M", "--numstat"]);
    numbers.extend(target);
    let counts = numstats(&query(Some(cwd), &numbers, false)?);
    let raw_names = query(Some(cwd), &names, false)?;
    let mut iter = raw_names.split('\0');
    let mut rows = vec![];
    while let Some(s) = iter.next() {
        if s.is_empty() {
            break;
        }
        let mut row = json!({"status":&s[..1]});
        if let Ok(n) = s[1..].parse::<u64>() {
            row["similarity"] = json!(n)
        }
        if s.starts_with(['R', 'C']) {
            row["previousPath"] = json!(iter.next().unwrap_or(""))
        }
        let name = iter.next().unwrap_or("");
        row["path"] = json!(name);
        if let Some((a, b)) = counts.get(name) {
            row["additions"] = json!(a);
            row["deletions"] = json!(b)
        }
        rows.push(row)
    }
    let truncated = rows.len() > 1000;
    rows.truncate(1000);
    Ok(
        json!({"commit":p[0],"tree":p[1],"parents":parents,"author":{"name":p[3],"email":p[4],"date":p[5]},"committer":{"name":p[6],"email":p[7],"date":p[8]},"subject":p[9],"message":p[10].trim_end_matches('\n'),"files":rows,"filesTruncated":truncated}),
    )
}
fn inspect(cwd: &Path) -> Reply {
    let bare = q(cwd, &["rev-parse", "--is-bare-repository"])?.trim() == "true";
    let o = |args: &[&str]| opt(Some(cwd), args);
    let gd = o(&["rev-parse", "--absolute-git-dir"]);
    let head = o(&["symbolic-ref", "-q", "HEAD"]);
    let commit = o(&["rev-parse", "--verify", "-q", "HEAD"]);
    let mut remotes: BTreeMap<String, BTreeMap<String, String>> = BTreeMap::new();
    for line in o(&[
        "config",
        "--local",
        "--get-regexp",
        r"^remote\..*\.(pushurl|url)$",
    ])
    .lines()
    {
        if let Some((k, value)) = line.split_once(' ') {
            if let Some((name, kind)) = k.strip_prefix("remote.").and_then(|s| s.rsplit_once('.')) {
                let mut url = value.to_owned();
                if let Some((scheme, rest)) = value.split_once("://") {
                    if let Some((auth, path)) = rest.split_once('/') {
                        if let Some((_, host)) = auth.rsplit_once('@') {
                            url = format!("{scheme}://{host}/{path}")
                        }
                    } else if let Some((_, host)) = rest.rsplit_once('@') {
                        url = format!("{scheme}://{host}")
                    }
                }
                remotes
                    .entry(name.into())
                    .or_default()
                    .insert(kind.into(), url);
            }
        }
    }
    let state: BTreeSet<_> = [
        ("MERGE_HEAD", "merge"),
        ("CHERRY_PICK_HEAD", "cherry-pick"),
        ("REVERT_HEAD", "revert"),
        ("BISECT_LOG", "bisect"),
        ("rebase-merge", "rebase"),
        ("rebase-apply", "rebase"),
        ("sequencer", "sequencer"),
    ]
    .iter()
    .filter(|(name, _)| Path::new(&gd).join(name).exists())
    .map(|(_, label)| *label)
    .collect();
    let raw_counts = o(&["count-objects", "-v"]);
    let counts: BTreeMap<_, _> = raw_counts
        .lines()
        .filter_map(|l| {
            l.split_once(": ")
                .and_then(|(k, v)| v.parse::<u64>().ok().map(|n| (k, n)))
        })
        .collect();
    let mut objects = serde_json::Map::new();
    for (k, v) in [
        ("loose", "count"),
        ("looseSizeKiB", "size"),
        ("packed", "in-pack"),
        ("packs", "packs"),
        ("packSizeKiB", "size-pack"),
        ("prunePackable", "prune-packable"),
        ("garbage", "garbage"),
    ] {
        objects.insert(k.into(), json!(counts.get(v).copied().unwrap_or(0)));
    }
    let hooks_path = o(&["rev-parse", "--git-path", "hooks"]);
    let hooks_dir = if Path::new(&hooks_path).is_absolute() {
        PathBuf::from(hooks_path)
    } else {
        cwd.join(hooks_path)
    };
    let mut hooks = vec![];
    if let Ok(entries) = std::fs::read_dir(hooks_dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.ends_with(".sample") {
                continue;
            }
            if let Ok(meta) = entry.metadata() {
                if !meta.is_file() {
                    continue;
                }
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    if meta.permissions().mode() & 0o111 != 0 {
                        hooks.push(name)
                    }
                }
            }
        }
    }
    hooks.sort();
    let mut out = json!({"bare":bare,"gitDir":gd,"commonDir":o(&["rev-parse","--path-format=absolute","--git-common-dir"]),"shallow":o(&["rev-parse","--is-shallow-repository"])=="true","objectFormat":o(&["rev-parse","--show-object-format"]),"head":{"commit":if commit.is_empty(){None}else{Some(&commit)},"ref":if head.is_empty(){None}else{Some(&head)},"detached":head.is_empty()&&!commit.is_empty(),"unborn":commit.is_empty()},"operationsInProgress":state,"remotes":remotes,"identity":{"userName":!o(&["config","--get","user.name"]).is_empty(),"userEmail":!o(&["config","--get","user.email"]).is_empty(),"signing":o(&["config","--type=bool","--get","commit.gpgsign"])=="true"},"objects":objects,"activeHooks":hooks,"stashes":o(&["rev-list","-g","--count","refs/stash"]).parse::<u64>().unwrap_or(0)});
    if !bare {
        out["topLevel"] = json!(o(&["rev-parse", "--show-toplevel"]))
    }
    Ok(out)
}
fn status_diff(op: &str, cwd: &Path, inp: &Value) -> Reply {
    q(cwd, &["rev-parse", "--show-toplevel"])?;
    let prefix = opt(Some(cwd), &["rev-parse", "--show-prefix"]);
    let strip = |s: &str| s.strip_prefix(&prefix).unwrap_or(s).to_owned();
    let raw = q(
        cwd,
        &[
            "status",
            "--porcelain=v2",
            "-z",
            "--branch",
            "--untracked-files=all",
            "--",
            ".",
        ],
    )?;
    let head = opt(Some(cwd), &["rev-parse", "--verify", "HEAD"]);
    let counts = numstats(&opt(
        Some(cwd),
        &[
            "diff",
            "--numstat",
            "-z",
            "--find-renames",
            if head.is_empty() { "--cached" } else { "HEAD" },
            "--",
            ".",
        ],
    ));
    let counts: BTreeMap<_, _> = counts.into_iter().map(|(k, v)| (strip(&k), v)).collect();
    let mut branch = None;
    let mut upstream = None;
    let (mut ahead, mut behind) = (0, 0);
    let mut rows = vec![];
    let (mut staged_count, mut unstaged_count, mut untracked_count, mut additions, mut deletions) =
        (0, 0, 0, 0, 0);
    let mut iter = raw.split('\0');
    while let Some(line) = iter.next() {
        if let Some(b) = line.strip_prefix("# branch.head ") {
            if b != "(unknown)" {
                branch = Some(b)
            }
            continue;
        }
        if let Some(u) = line.strip_prefix("# branch.upstream ") {
            upstream = Some(u);
            continue;
        }
        if let Some(ab) = line.strip_prefix("# branch.ab ") {
            let f: Vec<_> = ab.split_whitespace().collect();
            if f.len() == 2 {
                ahead = f[0].trim_start_matches('+').parse::<u64>().unwrap_or(0);
                behind = f[1].trim_start_matches('-').parse::<u64>().unwrap_or(0)
            }
            continue;
        }
        let kind = line.as_bytes().first().copied().unwrap_or(0);
        let n = match kind {
            b'?' => 2,
            b'1' => 9,
            b'2' => 10,
            b'u' => 11,
            _ => continue,
        };
        let f: Vec<_> = line.splitn(n, ' ').collect();
        if f.len() != n {
            continue;
        }
        let file = strip(f[n - 1]);
        let xy = if kind == b'?' { "??" } else { f[1] };
        let prev = if kind == b'2' {
            iter.next().map(strip)
        } else {
            None
        };
        if kind == b'?' && file.split('/').any(|p| p == ".agentsam") && file.contains('/') {
            continue;
        }
        let status = if kind == b'?' {
            "untracked"
        } else if kind == b'u' {
            "conflict"
        } else if xy.contains(['R', 'C']) {
            "renamed"
        } else if xy.contains('D') {
            "deleted"
        } else if xy.contains('A') {
            "added"
        } else {
            "modified"
        };
        let staged = kind != b'?' && !xy.starts_with(['.', '?']);
        let unstaged = kind == b'?' || xy.as_bytes().get(1) != Some(&b'.');
        let (mut a, b) = counts.get(&file).copied().unwrap_or((Some(0), Some(0)));
        if kind == b'?' {
            a = None;
            let abs = cwd.join(&file);
            if abs.canonicalize().is_ok_and(|p| p.starts_with(cwd))
                && abs.metadata().is_ok_and(|m| m.len() <= MIB as u64)
            {
                if let Ok(data) = std::fs::read(abs) {
                    if !data.contains(&0) {
                        a = Some(data.split(|x| *x == b'\n').count().saturating_sub(
                            if data.is_empty() || data.ends_with(b"\n") {
                                1
                            } else {
                                0
                            },
                        ) as u64)
                    }
                }
            }
        }
        let mut row = json!({"path":file,"status":status,"staged":staged,"unstaged":unstaged,"statusRaw":xy,"additions":a,"deletions":b});
        if let Some(prev) = prev {
            row["previousPath"] = json!(prev)
        }
        rows.push(row);
        staged_count += staged as u64;
        unstaged_count += unstaged as u64;
        untracked_count += (kind == b'?') as u64;
        additions += a.unwrap_or(0);
        deletions += b.unwrap_or(0);
    }
    rows.sort_by(|a, b| text(a, "path").cmp(text(b, "path")));
    if op == "status" {
        return Ok(
            json!({"scope":"working_tree","branch":branch,"base":null,"upstream":upstream,"ahead":ahead,"behind":behind,"stagedCount":staged_count,"unstagedCount":unstaged_count,"untrackedCount":untracked_count,"additions":additions,"deletions":deletions,"files":rows}),
        );
    }
    let p = path(text(inp, "path"))?;
    let abs = cwd.join(&p);
    if abs.canonicalize().is_ok_and(|a| !a.starts_with(cwd)) {
        return Err(err(400, "git_path_invalid", "outside working directory"));
    }
    let row = rows
        .iter()
        .find(|r| text(r, "path") == p)
        .ok_or_else(|| err(404, "git_file_unchanged", "file unchanged"))?;
    let status = text(row, "status");
    let mut args = v(&[
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--unified=3",
    ]);
    if status == "untracked" {
        args.extend(v(&[
            "--no-index",
            "--",
            if cfg!(windows) { "NUL" } else { "/dev/null" },
            &abs.to_string_lossy(),
        ]))
    } else {
        args.extend(v(&[
            "--find-renames",
            if head.is_empty() { "--cached" } else { "HEAD" },
            "--",
        ]));
        if let Some(prev) = row["previousPath"].as_str() {
            args.push(prev.into())
        }
        args.push(p.clone())
    }
    let patch = query(Some(cwd), &args, true)?;
    let mut binary = patch.contains("Binary files ") || patch.contains("GIT binary patch");
    let original = if matches!(status, "added" | "untracked") {
        String::new()
    } else {
        q(cwd, &["show", &format!("HEAD:{prefix}{p}")]).unwrap_or_default()
    };
    let mut modified = String::new();
    if status != "deleted" && abs.is_file() {
        if abs.metadata().is_ok_and(|m| m.len() > MIB as u64) {
            binary = true
        } else if let Ok(data) = std::fs::read(abs) {
            if data.contains(&0) {
                binary = true
            } else if let Ok(s) = String::from_utf8(data) {
                modified = s
            } else {
                binary = true
            }
        }
    }
    let truncated = patch.len() > 2 * MIB;
    Ok(
        json!({"path":p,"status":status,"previousPath":row["previousPath"],"staged":row["staged"],"unstaged":row["unstaged"],"additions":if binary{None}else{Some(patch.lines().filter(|l|l.starts_with('+')&&!l.starts_with("+++")).count())},"deletions":if binary{None}else{Some(patch.lines().filter(|l|l.starts_with('-')&&!l.starts_with("---")).count())},"binary":binary,"truncated":truncated,"patch":if binary||truncated{None}else{Some(patch)},"originalText":if binary{None}else{Some(original)},"modifiedText":if binary{None}else{Some(modified)}}),
    )
}
pub fn invoke(operation: &str, input: &Value) -> Reply {
    if !input.is_object() {
        return Err(err(400, "invalid_input", "input must be an object"));
    }
    if operation == ops::GIT_DISCOVER {
        let dir = if text(input, "cwd").is_empty() {
            None
        } else {
            Some(cwd(input)?)
        };
        return discover(dir.as_deref());
    }
    let fixed = ops::GIT_BINDINGS
        .iter()
        .find(|(id, _)| *id == operation)
        .map(|(_, cmd)| *cmd);
    let structured_op = operation
        .strip_prefix("git.")
        .filter(|s| STRUCTURED.contains(s));
    if fixed.is_none() && structured_op.is_none() && operation != ops::GIT_EXECUTE {
        return Err(err(
            404,
            "runtime_operation_unsupported",
            "unknown Git operation",
        ));
    }
    let cwd = cwd(input)?;
    if operation == ops::GIT_EXECUTE || fixed.is_some() {
        execute(&cwd, input, fixed)
    } else {
        structured(structured_op.unwrap(), &cwd, input)
    }
}
