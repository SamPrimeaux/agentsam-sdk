//! The account's connected tools, run by the hosted plugin runtime. Provider
//! connections, credentials, grants and approvals stay where they already are.
use super::threads::{failed, required, signed_out, Account, Failure};
use serde_json::{json, Value};
use std::{path::Path, time::Duration};

pub fn handles(method: &str) -> bool {
    matches!(method, "tool/discover" | "tool/call")
}

pub async fn call(method: &str, params: &Value, home: &Path) -> Result<Value, Failure> {
    let account = Account::load(home)?;
    let body = match method {
        "tool/discover" => {
            let mut body = json!({"action": "discover", "query": params["query"].as_str().unwrap_or("")});
            if let Some(plugin) = params["pluginKey"].as_str() {
                body["plugin_key"] = plugin.into();
            }
            body
        }
        // `agent_execute` is the route that enforces grants and approvals.
        "tool/call" => json!({
            "action": "agent_execute",
            "tool_key": required(params, "toolKey")?,
            "arguments": params.get("arguments").cloned().unwrap_or_else(|| json!({})),
            "approval_id": params["approvalId"].as_str(),
            "conversation_id": params["threadId"].as_str(),
        }),
        _ => return Err((-32601, "Method not found".into())),
    };
    let mut url = account.origin.clone();
    url.set_path("/api/plugins/tools/execute");
    let response = account
        .http
        .post(url)
        .timeout(Duration::from_secs(120))
        .bearer_auth(&account.bearer)
        .header("x-agentsam-account", &account.id)
        .json(&body)
        .send()
        .await
        // The request may have reached the provider, so it is never retried here.
        .map_err(|_| failed("no response from AgentSam; check whether the action ran before retrying"))?;
    let status = response.status().as_u16();
    let reply: Value = response.json().await.unwrap_or(Value::Null);
    match status {
        401 => Err(signed_out()),
        200..=299 if reply["ok"] == true => Ok(reply),
        _ => {
            let mut message = reply["error"]
                .as_str()
                .map_or_else(|| format!("AgentSam returned HTTP {status}"), str::to_owned);
            if let Some(approval) = reply["approval_id"].as_str() {
                message = format!("{message} (approvalId {approval})");
            }
            Err(failed(message))
        }
    }
}
