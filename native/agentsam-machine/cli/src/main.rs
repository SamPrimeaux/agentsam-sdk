use std::path::PathBuf;

use agentsam_machine_core::daemon::{daemon_health, DaemonTarget, HostProvider};
use agentsam_machine_core::daemon_server::{serve_daemon, TokenStore};
use agentsam_machine_core::{inspect_path_with_options, InspectOptions};
use anyhow::Result;
use clap::{Parser, Subcommand};

#[derive(Parser)]
#[command(
    name = "agentsam-machine",
    version,
    about = "AgentSam deterministic machine perception"
)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Recursively inventory and hash an explicit filesystem target.
    /// Print agentsamd health receipt (Go parity fields) for a target/host.
    DaemonHealth {
        /// Placement lane: local (alias localized), remote, sandbox.
        #[arg(long, default_value = "")]
        target: String,
        /// Host that created this environment: local, docker,
        /// apple_container, cloudflare_sandbox, cloudflare_container,
        /// google_cloud, custom (hyphenated spellings accepted).
        #[arg(long, default_value = "local")]
        host_provider: String,
    },
    /// Run the Rust agentsamd daemon: HTTP listener with pairing-token
    /// auth, /health, /v1/exec, supervised /v1/process, (Unix)
    /// /v1/pty/sessions and /v1/proc, /v1/fs/*, /v1/imessage/* and
    /// /v1/runtime/invoke (filesystem/process/engine/container/iMessage/
    /// git ops). Same token file and header as Go agentsamd.
    DaemonServe {
        #[arg(long, default_value = "127.0.0.1:18765")]
        listen: String,
        /// Placement lane: local (alias localized), remote, sandbox.
        #[arg(long, default_value = "")]
        target: String,
        /// Host that created this environment: local, docker,
        /// apple_container, cloudflare_sandbox, cloudflare_container,
        /// google_cloud, custom (hyphenated spellings accepted).
        #[arg(long, default_value = "local")]
        host_provider: String,
    },
    Inspect {
        target: PathBuf,
        #[arg(long)]
        run_id: Option<String>,
        #[arg(long)]
        json: bool,
        /// Walk generated/cache trees instead of summarizing them.
        #[arg(long)]
        include_generated: bool,
    },
}

fn main() -> Result<()> {
    let cli = Cli::parse();
    match cli.command {
        Command::DaemonHealth {
            target,
            host_provider,
        } => {
            let provider = HostProvider::parse(&host_provider).map_err(anyhow::Error::msg)?;
            let target = if target.trim().is_empty() {
                provider.default_target()
            } else {
                DaemonTarget::parse(&target).map_err(anyhow::Error::msg)?
            };
            println!(
                "{}",
                serde_json::to_string(&daemon_health(target, provider))?
            );
        }
        Command::DaemonServe {
            listen,
            target,
            host_provider,
        } => {
            let provider = HostProvider::parse(&host_provider).map_err(anyhow::Error::msg)?;
            let target = if target.trim().is_empty() {
                provider.default_target()
            } else {
                DaemonTarget::parse(&target).map_err(anyhow::Error::msg)?
            };
            let tokens = TokenStore::load_or_create()?;
            eprintln!(
                "agentsamd (rust): pairing token ready at {} (first-run clients must present it once)",
                tokens.path().display()
            );
            if !listen.starts_with("127.0.0.1")
                && !listen.starts_with("[::1]")
                && !listen.starts_with("localhost")
            {
                eprintln!(
                    "agentsamd (rust): WARNING binding non-loopback {listen}; the pairing token is the only auth boundary"
                );
            }
            eprintln!("agentsamd (rust) listening on http://{listen} (agentsam.runtime.v1)");
            serve_daemon(&listen, target, provider, tokens)?;
        }
        Command::Inspect {
            target,
            run_id,
            json,
            include_generated,
        } => {
            let mut options = InspectOptions::new();
            options.run_id = run_id;
            options.include_generated = include_generated;
            options.externalize = true;
            let receipt = inspect_path_with_options(&target, options)?;
            if json {
                // Compact JSON for CLI consumers (bounded receipt).
                println!("{}", serde_json::to_string(&receipt)?);
            } else {
                let facts = receipt
                    .summary
                    .as_ref()
                    .and_then(|s| s.get("facts_total"))
                    .and_then(|v| v.as_u64())
                    .unwrap_or(receipt.stats.files);
                println!(
                    "machine.inspect {} files={} facts_total={} bytes={} externalized={}",
                    receipt.root,
                    receipt.stats.files,
                    facts,
                    receipt.stats.bytes,
                    receipt
                        .detail
                        .as_ref()
                        .and_then(|d| d.get("externalized"))
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false)
                );
                if let Some(dir) = receipt
                    .detail
                    .as_ref()
                    .and_then(|d| d.get("artifact_dir"))
                    .and_then(|v| v.as_str())
                {
                    println!("artifacts: {dir}");
                }
            }
        }
    }
    Ok(())
}
