//! Command line: serve (stdio or Unix socket), daemon, proxy and generators.
use clap::{Args, Parser, Subcommand};
use serde_json::{json, Value};
use std::{
    fs,
    io::{self, BufRead, BufReader, Write},
    os::unix::{
        fs::{DirBuilderExt, FileTypeExt, PermissionsExt},
        net::{UnixListener, UnixStream},
        process::CommandExt,
    },
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

#[derive(Parser)]
#[command(
    name = "agentsam app-server",
    bin_name = "agentsam app-server",
    version,
    about = "Run the AgentSam app server or related tooling",
    long_about = "Run the AgentSam app server (JSON-RPC, protocol agentsam.app.v1) or related tooling.\n\nWith no command it serves one client over stdio."
)]
struct Cli {
    #[command(subcommand)]
    command: Option<Action>,

    /// Transport: stdio://, unix:// (default socket) or unix://PATH
    #[arg(long, value_name = "URL", default_value = "stdio://")]
    listen: String,

    /// Same as --listen stdio://
    #[arg(long, conflicts_with = "listen")]
    stdio: bool,

    /// MCP server configuration directory [default: ~/.agentsam/mcp]
    #[arg(long, value_name = "DIR", global = true)]
    mcp_dir: Option<PathBuf>,

}

#[derive(Subcommand)]
enum Action {
    /// Manage the local app server daemon
    Daemon(DaemonArgs),
    /// Connect stdin/stdout to the running app server socket
    Proxy {
        /// Socket path [default: ~/.agentsam/app-server/app-server.sock]
        #[arg(long, value_name = "PATH")]
        sock: Option<PathBuf>,
    },
    /// Write TypeScript bindings for the protocol
    GenerateTs {
        #[arg(short, long, value_name = "DIR")]
        out: PathBuf,
    },
    /// Write the JSON Schema for the protocol
    GenerateJsonSchema {
        #[arg(short, long, value_name = "DIR")]
        out: PathBuf,
    },
}

#[derive(Args)]
struct DaemonArgs {
    #[command(subcommand)]
    action: DaemonAction,
    /// Socket path [default: ~/.agentsam/app-server/app-server.sock]
    #[arg(long, value_name = "PATH", global = true)]
    sock: Option<PathBuf>,
}

#[derive(Subcommand, Clone, Copy)]
enum DaemonAction {
    /// Start in the background (does nothing if already running)
    Start,
    /// Stop the running daemon
    Stop,
    /// Stop, then start
    Restart,
    /// Show whether the daemon is answering
    Status,
}

fn home_path(relative: &str) -> io::Result<PathBuf> {
    std::env::var_os("HOME")
        .filter(|home| !home.is_empty())
        .map(|home| PathBuf::from(home).join(relative))
        .ok_or_else(|| io::Error::other("HOME is not set"))
}

fn default_socket() -> io::Result<PathBuf> {
    home_path(".agentsam/app-server/app-server.sock")
}

pub fn run() -> io::Result<()> {
    let cli = Cli::parse();
    let mcp_dir = match cli.mcp_dir {
        Some(directory) => directory,
        None => home_path(".agentsam/mcp")?,
    };
    match cli.command {
        None => {
            let listen = if cli.stdio { "stdio://" } else { cli.listen.as_str() };
            if listen == "stdio://" {
                let runtime = tokio::runtime::Runtime::new()?;
                super::serve(
                    io::stdin().lock(),
                    io::stdout(),
                    &mcp_dir,
                    runtime.handle(),
                    false,
                )
            } else if let Some(path) = listen.strip_prefix("unix://") {
                let socket = if path.is_empty() { default_socket()? } else { PathBuf::from(path) };
                listen_unix(&socket, &mcp_dir)
            } else {
                Err(io::Error::other("unsupported --listen URL; use stdio:// or unix://[PATH]"))
            }
        }
        Some(Action::Daemon(args)) => {
            let socket = match args.sock {
                Some(path) => path,
                None => default_socket()?,
            };
            daemon(args.action, &socket, &mcp_dir)
        }
        Some(Action::Proxy { sock }) => proxy(&match sock {
            Some(path) => path,
            None => default_socket()?,
        }),
        Some(Action::GenerateTs { out }) => {
            write_generated(&out, "agentsam-app-server.ts", &super::schema::typescript())
        }
        Some(Action::GenerateJsonSchema { out }) => write_generated(
            &out,
            "agentsam-app-server.schema.json",
            &format!("{:#}\n", super::schema::json_schema()),
        ),
    }
}

fn write_generated(directory: &Path, name: &str, contents: &str) -> io::Result<()> {
    fs::create_dir_all(directory)?;
    let file = directory.join(name);
    fs::write(&file, contents)?;
    println!("{}", file.display());
    Ok(())
}

fn private_parent(path: &Path) -> io::Result<()> {
    match path.parent().filter(|p| !p.as_os_str().is_empty()) {
        Some(parent) => fs::DirBuilder::new().recursive(true).mode(0o700).create(parent),
        None => Ok(()),
    }
}

fn listen_unix(
    socket: &Path,
    mcp_dir: &Path,
) -> io::Result<()> {
    private_parent(socket)?;
    // Held for the server's lifetime so concurrent starts cannot unlink a live socket.
    let lock = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(socket.with_extension("lock"))?;
    lock.try_lock()
        .map_err(|_| io::Error::other(format!("already serving {}", socket.display())))?;
    match fs::symlink_metadata(socket) {
        Ok(meta) if meta.file_type().is_socket() => {
            if UnixStream::connect(socket).is_ok() {
                return Err(io::Error::other(format!("already serving {}", socket.display())));
            }
            fs::remove_file(socket)?;
        }
        Ok(_) => return Err(io::Error::other("socket path exists and is not a socket")),
        Err(failure) if failure.kind() == io::ErrorKind::NotFound => {}
        Err(failure) => return Err(failure),
    }
    let listener = UnixListener::bind(socket)?;
    fs::set_permissions(socket, fs::Permissions::from_mode(0o600))?;
    let runtime = tokio::runtime::Runtime::new()?;
    eprintln!("listening on unix://{}", socket.display());
    for connection in listener.incoming() {
        let stream = match connection {
            Ok(stream) => stream,
            Err(failure) => {
                eprintln!("accept failed: {failure}");
                thread::sleep(Duration::from_millis(100));
                continue;
            }
        };
        let (handle, directory) = (runtime.handle().clone(), mcp_dir.to_path_buf());
        // One thread per client, so concurrent lanes never wait on each other.
        thread::spawn(move || {
            let outcome = stream.try_clone().and_then(|reader| {
                super::serve(
                    BufReader::new(reader),
                    stream,
                    &directory,
                    &handle,
                    true,
                )
            });
            if let Err(failure) = outcome {
                eprintln!("connection closed: {failure}");
            }
        });
    }
    Ok(())
}

fn probe(socket: &Path) -> Option<Value> {
    let mut stream = UnixStream::connect(socket).ok()?;
    stream.set_read_timeout(Some(Duration::from_secs(3))).ok()?;
    writeln!(stream, "{}", json!({"jsonrpc":"2.0","id":0,"method":"initialize"})).ok()?;
    let mut line = String::new();
    BufReader::new(stream).read_line(&mut line).ok()?;
    let reply: Value = serde_json::from_str(&line).ok()?;
    (reply["result"]["protocol"] == super::PROTOCOL).then(|| reply["result"].clone())
}

fn report(running: Option<&Value>, socket: &Path) {
    println!(
        "{}",
        match running {
            Some(info) => json!({"running":true,"pid":info["pid"],"version":info["version"],"socket":socket}),
            None => json!({"running":false,"socket":socket}),
        }
    );
}

fn start(
    socket: &Path,
    mcp_dir: &Path,
) -> io::Result<Value> {
    if let Some(info) = probe(socket) {
        return Ok(info);
    }
    private_parent(socket)?;
    let log_path = socket.with_extension("log");
    let log = fs::OpenOptions::new().create(true).append(true).open(&log_path)?;
    let mut server = Command::new(std::env::current_exe()?);
    let mut child = server
        .arg("--listen")
        .arg(format!("unix://{}", socket.display()))
        .arg("--mcp-dir")
        .arg(mcp_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(log)
        .process_group(0)
        .spawn()?;
    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline {
        if let Some(info) = probe(socket) {
            return Ok(info);
        }
        thread::sleep(Duration::from_millis(50));
    }
    let _ = child.kill();
    let _ = child.wait();
    Err(io::Error::other(format!("daemon did not start; see {}", log_path.display())))
}

fn stop(socket: &Path) -> io::Result<()> {
    // The pid comes from the live server itself, never from a stale pid file.
    let Some(pid) = probe(socket).and_then(|info| info["pid"].as_u64()) else {
        return Ok(());
    };
    if !Command::new("kill").arg(pid.to_string()).status()?.success() {
        return Err(io::Error::other(format!("could not stop pid {pid}")));
    }
    let deadline = Instant::now() + Duration::from_secs(5);
    while probe(socket).is_some() {
        if Instant::now() > deadline {
            return Err(io::Error::other(format!("pid {pid} is still answering")));
        }
        thread::sleep(Duration::from_millis(50));
    }
    Ok(())
}

fn daemon(
    action: DaemonAction,
    socket: &Path,
    mcp_dir: &Path,
) -> io::Result<()> {
    match action {
        DaemonAction::Start => report(Some(&start(socket, mcp_dir)?), socket),
        DaemonAction::Restart => {
            stop(socket)?;
            report(Some(&start(socket, mcp_dir)?), socket);
        }
        DaemonAction::Stop => {
            stop(socket)?;
            report(None, socket);
        }
        DaemonAction::Status => report(probe(socket).as_ref(), socket),
    }
    Ok(())
}

fn proxy(socket: &Path) -> io::Result<()> {
    let mut stream = UnixStream::connect(socket).map_err(|failure| {
        io::Error::other(format!(
            "no app server at {} ({failure}); run `agentsam app-server daemon start`",
            socket.display()
        ))
    })?;
    let mut writer = stream.try_clone()?;
    thread::spawn(move || {
        let _ = io::copy(&mut io::stdin().lock(), &mut writer);
        let _ = writer.shutdown(std::net::Shutdown::Write);
    });
    let mut output = io::stdout().lock();
    let mut buffer = [0u8; 8192];
    loop {
        let read = io::Read::read(&mut stream, &mut buffer)?;
        if read == 0 {
            return Ok(());
        }
        output.write_all(&buffer[..read])?;
        output.flush()?;
    }
}
