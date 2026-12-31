//! Experimental stdio JSON-RPC application bridge. MCP is not the app protocol.
use serde_json::{json, Value};
use std::{
    io::{self, BufRead, Write},
    path::{Path, PathBuf},
};

fn error(id: Value, code: i64, message: &str) -> Value {
    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})
}

fn dispatch(input: Value, authority: &Path) -> Option<Value> {
    let id = input.get("id").cloned().unwrap_or(Value::Null);
    if input.get("jsonrpc").and_then(Value::as_str) != Some("2.0")
        || input.get("method").and_then(Value::as_str).is_none()
        || !(id.is_null() || id.is_string() || id.is_number())
    {
        return Some(error(Value::Null, -32600, "Invalid Request"));
    }
    // Notifications do not produce replies. None of this slice's methods
    // mutate state; callers must use a request to receive status.
    input.get("id")?;
    let method = input["method"].as_str().unwrap();
    if input
        .get("params")
        .is_some_and(|params| !params.is_null() && params != &json!({}))
    {
        return Some(error(id, -32602, "Invalid params"));
    }
    let result = match method {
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

fn main() -> io::Result<()> {
    // Explicit host-supplied directory; do not silently create another registry.
    let directory = match std::env::args_os().skip(1).collect::<Vec<_>>().as_slice() {
        [flag, path] if flag == "--mcp-dir" => PathBuf::from(path),
        _ => {
            eprintln!("Usage: agentsam-app-server --mcp-dir <existing-authority-directory>");
            std::process::exit(2);
        }
    };
    let mut output = io::stdout().lock();
    for line in io::stdin().lock().lines() {
        let line = line?;
        let response = match serde_json::from_str::<Value>(&line) {
            Ok(message) => dispatch(message, &directory),
            Err(_) => Some(error(Value::Null, -32700, "Parse error")),
        };
        if let Some(value) = response {
            writeln!(output, "{value}")?;
            output.flush()?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn protocol_does_not_advertise_unimplemented_auth() {
        let result = dispatch(
            json!({"jsonrpc":"2.0","id":1,"method":"mcpServer/oauth/login"}),
            Path::new("."),
        )
        .unwrap();
        assert_eq!(result["error"]["code"], -32601);
        let result = dispatch(json!({"jsonrpc":"2.0","id":2,"method":"mcpServerStatus/list","params":{"account_id":"forged"}}), Path::new(".")).unwrap();
        assert_eq!(result["error"]["code"], -32602);
        assert!(dispatch(
            json!({"jsonrpc":"2.0","method":"mcpServerStatus/list"}),
            Path::new(".")
        )
        .is_none());
    }
}
