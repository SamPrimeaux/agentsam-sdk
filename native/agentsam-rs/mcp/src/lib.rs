//! Read-only projection of existing SDK MCP authority records. No new store.
use serde::Serialize;
use serde_json::Value;
use std::{fs, io, path::Path};

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct ServerStatus {
    pub name: String,
    pub protocol: String,
    pub auth_type: Option<String>,
    pub credential_configured: bool,
    pub refreshable: bool,
    pub readiness: &'static str,
}

fn nonempty(value: Option<&Value>) -> bool {
    value
        .and_then(Value::as_str)
        .is_some_and(|s| !s.trim().is_empty())
}

pub fn project_server(record: &Value) -> Option<ServerStatus> {
    if record.get("schema_version")?.as_str()? != "agentsam.mcp.authority.v1" {
        return None;
    }
    let name = record.get("name")?.as_str()?.trim().to_owned();
    if name.is_empty() {
        return None;
    }
    let protocol = record.get("protocol")?.as_str()?.to_owned();
    if !matches!(protocol.as_str(), "stdio" | "streamable_http" | "sse") {
        return None;
    }
    let auth = record.get("auth");
    let known_auth = auth
        .and_then(|a| a.get("type"))
        .and_then(Value::as_str)
        .filter(|s| {
            matches!(
                *s,
                "oauth" | "bearer" | "token" | "local_pairing" | "none" | "platform"
            )
        })
        .map(str::to_owned);
    Some(ServerStatus {
        name,
        protocol,
        auth_type: known_auth,
        credential_configured: nonempty(auth.and_then(|a| a.get("token"))),
        refreshable: nonempty(auth.and_then(|a| a.get("refresh_token"))),
        readiness: "unverified",
    })
}

pub fn list_status(authority_dir: &Path) -> io::Result<Vec<ServerStatus>> {
    let entries = match fs::read_dir(authority_dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let mut servers = Vec::new();
    for entry in entries {
        let entry = entry?;
        if !entry.file_type()?.is_file() {
            continue;
        }
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        if !name.ends_with(".json") || name.ends_with("-cache.json") {
            continue;
        }
        if entry.metadata()?.len() > 1024 * 1024 {
            continue;
        }
        let bytes = fs::read(entry.path())?;
        let Ok(record) = serde_json::from_slice::<Value>(&bytes) else {
            continue;
        };
        if let Some(server) = project_server(&record) {
            servers.push(server);
        }
    }
    servers.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(servers)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn projection_never_includes_credentials_or_arbitrary_metadata() {
        let status = project_server(&json!({
            "schema_version": "agentsam.mcp.authority.v1", "name": "example",
            "protocol": "streamable_http", "url": "https://example.test/mcp?secret=hidden",
            "auth": {"type":"oauth", "token":"private-token", "refresh_token":"private-refresh"},
            "metadata": {"secret":"private-meta"}
        }))
        .unwrap();
        assert!(status.credential_configured);
        assert!(status.refreshable);
        assert_eq!(status.readiness, "unverified");
        let serialized = serde_json::to_string(&status).unwrap();
        for secret in ["private-token", "private-refresh", "private-meta", "hidden"] {
            assert!(!serialized.contains(secret));
        }
        assert!(project_server(&json!({"name":"not-a-server"})).is_none());
    }
}
