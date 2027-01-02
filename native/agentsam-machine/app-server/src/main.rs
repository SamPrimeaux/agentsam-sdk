//! Local host-owned JSON-RPC stdio application protocol. No independent
//! account/session/credential store and no network listener.
use agentsam_rmcp_client::{
    call_bound_tool, call_public_tool, discover_bound_tools, discover_public_tools, ProbeError,
};
#[cfg(unix)]
mod cli;
mod schema;
mod threads;
mod tools;

use serde_json::{json, Value};
use std::{
    io::{self, BufRead, Write},
    path::Path,
    time::Duration,
};
use url::Url;

const PROTOCOL: &str = "agentsam.app.v1";
const MAX_FRAME_BYTES: usize = 128 * 1024;
const MAX_RESPONSE_BYTES: usize = 4 * 1024 * 1024;
const DEFAULT_DISCOVERY_MS: u64 = 30_000;
const MAX_DISCOVERY_MS: u64 = 60_000;
// SDK runtime-protocol maxExecutionMs + responseGraceMs. The host supplies the actual budget.
const MAX_TOOL_MS: u64 = 7_260_000;

fn error(id: Value, code: i64, message: &str) -> Value {
    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})
}

fn probe_error(id: Value, failure: ProbeError, call: bool) -> Value {
    let message = match failure {
        ProbeError::InvalidDestination => "mcp_destination_invalid",
        ProbeError::Client => "mcp_client_unavailable",
        ProbeError::Timeout if call => "mcp_tool_call_timeout",
        ProbeError::Timeout => "mcp_discovery_timeout",
        ProbeError::Initialization => "mcp_initialization_failed",
        ProbeError::InitializationAuth => "mcp_initialization_auth_required",
        ProbeError::InitializationProtocol => "mcp_initialization_protocol_invalid",
        ProbeError::InitializationTransport => "mcp_initialization_transport_failed",
        ProbeError::InitializationRejected => "mcp_initialization_rejected",
        ProbeError::Discovery => "mcp_discovery_failed",
        ProbeError::ToolCall => "mcp_tool_call_outcome_unknown",
    };
    // Provider error strings can contain headers, URLs or other credentials.
    error(id, -32002, message)
}

async fn mcp_operation(method: &str, params: &Value, id: Value) -> Value {
    let Some(object) = params.as_object() else {
        return error(id, -32602, "Invalid params");
    };
    let call = method == "mcp/tools/call";
    if object.keys().any(|key| {
        !matches!(key.as_str(), "url" | "credential" | "timeout_ms")
            && !(call && matches!(key.as_str(), "name" | "arguments"))
            && !(!call && key == "stream_pages")
    }) {
        return error(id, -32602, "Invalid params");
    }
    if object.get("stream_pages").is_some_and(|v| !v.is_boolean()) {
        return error(id, -32602, "Invalid stream_pages");
    }
    let Some(url) = object
        .get("url")
        .and_then(Value::as_str)
        .and_then(|s| Url::parse(s).ok())
    else {
        return error(id, -32602, "Invalid destination");
    };
    let max_timeout = if call { MAX_TOOL_MS } else { MAX_DISCOVERY_MS };
    let timeout = match object.get("timeout_ms") {
        None if call => return error(id, -32602, "Tool call requires an explicit timeout"),
        None => DEFAULT_DISCOVERY_MS,
        Some(value) => match value.as_u64().filter(|ms| *ms > 0 && *ms <= max_timeout) {
            Some(ms) => ms,
            None => return error(id, -32602, "Invalid timeout"),
        },
    };
    let budget = Duration::from_millis(timeout);
    let credential = match object.get("credential") {
        None | Some(Value::Null) => None,
        Some(credential) => {
            let Some(credential) = credential.as_object() else {
                return error(id, -32602, "Invalid credential reference");
            };
            if credential.len() != 2
                || !credential.contains_key("resource")
                || !credential.contains_key("bearer")
            {
                return error(id, -32602, "Invalid credential reference");
            }
            let Some(resource) = credential
                .get("resource")
                .and_then(Value::as_str)
                .and_then(|s| Url::parse(s).ok())
            else {
                return error(id, -32602, "Invalid credential resource");
            };
            let Some(token) = credential.get("bearer").and_then(Value::as_str) else {
                return error(id, -32602, "Invalid credential reference");
            };
            Some((resource, token))
        }
    };
    if call {
        let Some(name) = object
            .get("name")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty() && s.len() <= 1024)
        else {
            return error(id, -32602, "Invalid tool name");
        };
        let Some(arguments) = object.get("arguments").and_then(Value::as_object) else {
            return error(id, -32602, "Invalid tool arguments");
        };
        let outcome = match credential {
            Some((resource, token)) => {
                call_bound_tool(
                    &url,
                    &resource,
                    token,
                    name.to_owned(),
                    arguments.clone(),
                    budget,
                )
                .await
            }
            None => call_public_tool(&url, name.to_owned(), arguments.clone(), budget).await,
        };
        return match outcome {
            Ok(result) => {
                json!({"jsonrpc":"2.0","id":id,"result":{"transport":"streamable_http","tool_result":result}})
            }
            Err(failure) => probe_error(id, failure, call),
        };
    }
    let outcome = match credential {
        Some((resource, token)) => discover_bound_tools(&url, &resource, token, budget).await,
        None => discover_public_tools(&url, budget).await,
    };
    match outcome {
        Ok(tools) => {
            json!({"jsonrpc":"2.0","id":id,"result":{"transport":"streamable_http","tools":tools}})
        }
        Err(failure) => probe_error(id, failure, call),
    }
}

async fn dispatch(input: Value, authority: &Path) -> Option<Value> {
    let id = input.get("id").cloned().unwrap_or(Value::Null);
    if input.get("jsonrpc").is_some_and(|version| version != "2.0")
        || input.get("method").and_then(Value::as_str).is_none()
        || !(id.is_null() || id.is_string() || id.is_number())
    {
        return Some(error(Value::Null, -32600, "Invalid Request"));
    }
    // Notifications do not produce replies or initiate network activity.
    input.get("id")?;
    if let Some(method) = input["method"]
        .as_str()
        .filter(|method| threads::handles(method) || tools::handles(method))
    {
        let home = std::env::var_os("HOME")
            .or_else(|| std::env::var_os("USERPROFILE"))
            .unwrap_or_default();
        let home = Path::new(&home);
        let outcome = if tools::handles(method) {
            tools::call(method, &input["params"], home).await
        } else {
            threads::call(method, &input["params"], home).await
        };
        return Some(match outcome {
            Ok(result) => json!({"jsonrpc":"2.0","id":id,"result":result}),
            Err((code, message)) => error(id, code, &message),
        });
    }
    let method = input["method"].as_str().unwrap();
    if matches!(method, "mcp/tools/list" | "mcp/tools/call") {
        return Some(mcp_operation(method, input.get("params").unwrap_or(&Value::Null), id).await);
    }
    // `initialize` may carry client information, as Codex clients send it.
    if input["method"] != "initialize"
        && input
            .get("params")
            .is_some_and(|params| !params.is_null() && params != &json!({}))
    {
        return Some(error(id, -32602, "Invalid params"));
    }
    let result = match method {
        "initialize" => json!({
            "protocol": PROTOCOL,
            "version": env!("CARGO_PKG_VERSION"),
            "methods": schema::method_names(),
            "transport": "stdio",
            "toolListStreaming": true,
        }),
        "mcpServerStatus/list" | "config/mcpServer/reload" => {
            match agentsam_mcp::list_status(authority) {
                Ok(servers) => json!({"servers":servers}),
                Err(_) => return Some(error(id, -32001, "MCP authority unavailable")),
            }
        }
        _ => return Some(error(id, -32601, "Method not found")),
    };
    Some(json!({"jsonrpc":"2.0","id":id,"result":result}))
}

/// Read one newline-delimited JSON frame without allocating unbounded input.
/// Drain an oversized frame; the following valid request remains usable.
fn read_frame(reader: &mut impl BufRead) -> io::Result<Option<Result<Vec<u8>, ()>>> {
    let mut frame = Vec::new();
    let mut too_large = false;
    loop {
        let buffer = reader.fill_buf()?;
        if buffer.is_empty() {
            if frame.is_empty() && !too_large {
                return Ok(None);
            }
            return Ok(Some(if too_large { Err(()) } else { Ok(frame) }));
        }
        let newline = buffer.iter().position(|byte| *byte == b'\n');
        let length = newline.map_or(buffer.len(), |index| index + 1);
        if !too_large && frame.len().saturating_add(length) <= MAX_FRAME_BYTES {
            frame.extend_from_slice(&buffer[..length]);
        } else {
            too_large = true;
            frame.clear();
        }
        reader.consume(length);
        if newline.is_some() {
            return Ok(Some(if too_large { Err(()) } else { Ok(frame) }));
        }
    }
}

/// Negotiated list streaming splits the completed discovery into bounded
/// notifications. The final count is the commit marker; partial pages are
/// not a successful catalog. Existing v1 clients retain the single response.
fn stream_tool_list(output: &mut impl Write, mut value: Value) -> io::Result<Value> {
    let id = value["id"].clone();
    let Some(result) = value.get_mut("result").and_then(Value::as_object_mut) else {
        return Ok(value);
    };
    let Some(Value::Array(tools)) = result.remove("tools") else {
        return Ok(value);
    };
    let count = tools.len();
    let mut group = Vec::new();
    let mut group_size: usize = 0;
    let emit = |out: &mut dyn Write, tools: Vec<Value>| -> io::Result<()> {
        let line = serde_json::to_vec(&json!({
            "jsonrpc":"2.0","method":"mcp/tools/page","params":{"tools":tools}
        }))?;
        out.write_all(&line)?;
        out.write_all(b"\n")?;
        out.flush()
    };
    for tool in tools {
        let size = serde_json::to_vec(&tool)?.len().saturating_add(1);
        if size > MAX_RESPONSE_BYTES - 1024 {
            return Ok(error(id, -32003, "Tool schema exceeds frame limit"));
        }
        if !group.is_empty() && group_size.saturating_add(size) > MAX_RESPONSE_BYTES - 1024 {
            emit(output, std::mem::take(&mut group))?;
            group_size = 0;
        }
        group_size += size;
        group.push(tool);
    }
    if !group.is_empty() {
        emit(output, group)?;
    }
    Ok(json!({"jsonrpc":"2.0","id":id,"result":{
        "transport":"streamable_http","streamed":true,"count":count
    }}))
}

/// One connection: newline-delimited JSON-RPC until the peer closes.
/// `socket` marks a Unix socket peer, which also learns the server's pid.
fn serve(
    mut input: impl BufRead,
    mut output: impl Write,
    directory: &Path,
    runtime: &tokio::runtime::Handle,
    socket: bool,
) -> io::Result<()> {
    while let Some(frame) = read_frame(&mut input)? {
        let mut stream_pages = false;
        let response = match frame {
            Ok(bytes) => match serde_json::from_slice::<Value>(&bytes) {
                Ok(message) => {
                    stream_pages = message["method"] == "mcp/tools/list"
                        && message["params"]["stream_pages"] == true;
                    let initialize = message["method"] == "initialize";
                    let mut response = runtime.block_on(dispatch(message, directory));
                    if let (true, Some(value)) = (initialize, response.as_mut()) {
                        if value["result"].is_object() {
                            value["result"]["methods"] = json!(schema::method_names());
                            if socket {
                                value["result"]["transport"] = json!("unix");
                                value["result"]["pid"] = json!(std::process::id());
                            }
                        }
                    }
                    response
                }
                Err(_) => Some(error(Value::Null, -32700, "Parse error")),
            },
            Err(()) => Some(error(Value::Null, -32600, "Request exceeds frame limit")),
        };
        if let Some(mut value) = response {
            if stream_pages {
                value = stream_tool_list(&mut output, value)?;
            }
            let bytes = serde_json::to_vec(&value)?;
            if bytes.len() > MAX_RESPONSE_BYTES {
                let id = value.get("id").cloned().unwrap_or(Value::Null);
                writeln!(
                    output,
                    "{}",
                    error(id, -32003, "Response exceeds frame limit")
                )?;
            } else {
                output.write_all(&bytes)?;
                output.write_all(b"\n")?;
            }
            output.flush()?;
        }
    }
    Ok(())
}

/// Sockets and the daemon are Unix-only; elsewhere the server speaks stdio.
#[cfg(not(unix))]
fn run_stdio() -> io::Result<()> {
    let mut args = std::env::args_os().skip(1);
    let directory = match (args.next(), args.next()) {
        (Some(flag), Some(directory)) if flag == "--mcp-dir" => std::path::PathBuf::from(directory),
        _ => return Err(io::Error::other("usage: agentsam-app-server --mcp-dir <directory>")),
    };
    let runtime = tokio::runtime::Runtime::new()?;
    serve(io::stdin().lock(), io::stdout(), &directory, runtime.handle(), false)
}

fn main() {
    #[cfg(unix)]
    let outcome = cli::run();
    #[cfg(not(unix))]
    let outcome = run_stdio();
    if let Err(failure) = outcome {
        eprintln!("agentsam app-server: {failure}");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn protocol_only_advertises_implemented_methods() {
        let handshake = dispatch(
            json!({"jsonrpc":"2.0","id":0,"method":"initialize"}),
            Path::new("."),
        )
        .await
        .unwrap();
        assert_eq!(handshake["result"]["protocol"], PROTOCOL);
        let result = dispatch(
            json!({"jsonrpc":"2.0","id":1,"method":"mcpServer/oauth/login"}),
            Path::new("."),
        )
        .await
        .unwrap();
        assert_eq!(result["error"]["code"], -32601);
        let result = dispatch(json!({"jsonrpc":"2.0","id":2,"method":"mcpServerStatus/list","params":{"account_id":"forged"}}), Path::new(".")).await.unwrap();
        assert_eq!(result["error"]["code"], -32602);
        assert!(dispatch(
            json!({"jsonrpc":"2.0","method":"mcpServerStatus/list"}),
            Path::new(".")
        )
        .await
        .is_none());
    }

    #[tokio::test]
    async fn wrong_resource_fails_before_network_and_never_echoes_secrets() {
        let result = dispatch(
            json!({"jsonrpc":"2.0","id":3,"method":"mcp/tools/list","params":{
                "url":"https://example.test/mcp",
                "credential":{"resource":"https://different.test/mcp","bearer":"private-token"}
            }}),
            Path::new("."),
        )
        .await
        .unwrap();
        assert_eq!(result["error"]["message"], "mcp_destination_invalid");
        assert!(!result.to_string().contains("private-token"));
    }

    #[test]
    fn oversized_request_does_not_poison_following_request() {
        let mut data = vec![b'x'; MAX_FRAME_BYTES + 1];
        data.extend_from_slice(b"\n{}\n");
        let mut input = io::Cursor::new(data);
        assert!(read_frame(&mut input).unwrap().unwrap().is_err());
        assert_eq!(read_frame(&mut input).unwrap().unwrap().unwrap(), b"{}\n");
        assert!(read_frame(&mut input).unwrap().is_none());
    }
}
