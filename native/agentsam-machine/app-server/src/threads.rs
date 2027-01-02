//! Threads live in the account's hosted database (agentsam_chat_sessions),
//! reached with the signed-in session, so every machine sees the same set.
//! There is no local store here and no Node.
use serde_json::{json, Value};
use std::{path::Path, time::Duration};
use url::Url;

pub type Failure = (i64, String);

pub fn handles(method: &str) -> bool {
    matches!(
        method,
        "thread/start" | "thread/list" | "thread/read" | "thread/resume" | "thread/name/set" | "thread/archive"
    )
}

pub(crate) struct Account {
    pub(crate) origin: Url,
    pub(crate) bearer: String,
    pub(crate) id: String,
    pub(crate) http: reqwest::Client,
}

pub(crate) fn failed(message: impl Into<String>) -> Failure {
    (-32000, message.into())
}
pub(crate) fn signed_out() -> Failure {
    (-32001, "not signed in to AgentSam; run `agentsam login`".into())
}

impl Account {
    /// The login written by `agentsam login`, refused if others can read it.
    pub(crate) fn load(home: &Path) -> Result<Self, Failure> {
        let file = home.join(".agentsam/auth/session.json");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let meta = std::fs::metadata(&file).map_err(|_| signed_out())?;
            if meta.permissions().mode() & 0o077 != 0 {
                return Err(signed_out());
            }
        }
        let text = std::fs::read_to_string(&file).map_err(|_| signed_out())?;
        let session: Value = serde_json::from_str(&text).map_err(|_| signed_out())?;
        let field = |name: &str| session[name].as_str().map(str::trim).filter(|v| !v.is_empty());
        let bearer = field("session_id").or_else(|| field("access_token")).ok_or_else(signed_out)?;
        let id = field("account_id").ok_or_else(signed_out)?;
        let origin = Url::parse(field("host_origin").ok_or_else(signed_out)?).map_err(|_| signed_out())?;
        let loopback = matches!(origin.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
        if !(origin.scheme() == "https" || origin.scheme() == "http" && loopback) {
            return Err(failed("the signed-in host is not https"));
        }
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(15))
            .build()
            .map_err(|_| failed("could not create the HTTP client"))?;
        Ok(Account { origin, bearer: bearer.into(), id: id.into(), http })
    }

    fn url(&self, thread: Option<&str>) -> Result<Url, Failure> {
        let mut url = self.origin.clone();
        {
            let mut path = url.path_segments_mut().map_err(|_| failed("invalid host"))?;
            path.clear().extend(["api", "sdk", "sessions"]);
            if let Some(thread) = thread {
                path.push(thread);
            }
        }
        Ok(url)
    }

    async fn send(&self, request: reqwest::RequestBuilder) -> Result<(Value, Option<String>), Failure> {
        let response = request
            .bearer_auth(&self.bearer)
            .header("x-agentsam-account", &self.id)
            .header("accept", "application/json")
            .send()
            .await
            .map_err(|_| failed(format!("could not reach AgentSam at {}", self.origin)))?;
        let status = response.status().as_u16();
        let etag = response
            .headers()
            .get("etag")
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned);
        let body: Value = response.json().await.unwrap_or(Value::Null);
        match status {
            200..=299 => Ok((body, etag)),
            401 => Err(signed_out()),
            404 => Err((-32004, "thread not found".into())),
            _ => Err(failed(
                body["error"].as_str().map_or_else(|| format!("AgentSam returned HTTP {status}"), str::to_owned),
            )),
        }
    }

    /// The transcript the web app reads, from the account's own storage.
    async fn messages(&self, thread: &str) -> Result<Value, Failure> {
        let mut url = self.origin.clone();
        url.path_segments_mut()
            .map_err(|_| failed("invalid host"))?
            .clear()
            .extend(["api", "studio", "chats", thread, "messages"]);
        let (body, _) = self.send(self.http.get(url)).await?;
        match &body["messages"] {
            Value::Array(_) => Ok(body["messages"].clone()),
            _ => Err(failed("AgentSam returned no message list")),
        }
    }

    async fn get(&self, thread: &str) -> Result<(Value, Option<String>), Failure> {
        let (body, etag) = self.send(self.http.get(self.url(Some(thread))?)).await?;
        let row = &body["session"];
        if row["account_id"] != self.id.as_str() || row["conversation_id"] != thread {
            return Err(failed("AgentSam returned a different thread"));
        }
        Ok((view(row), etag))
    }

    /// Conditional update: a change made elsewhere is reported, never overwritten.
    async fn patch(&self, thread: &str, change: Value) -> Result<Value, Failure> {
        let (_, etag) = self.get(thread).await?;
        let etag = etag.ok_or_else(|| failed("AgentSam sent no thread version"))?;
        let request = self.http.patch(self.url(Some(thread))?).header("if-match", etag).json(&change);
        let (body, _) = self.send(request).await?;
        Ok(view(&body["session"]))
    }
}

fn view(row: &Value) -> Value {
    json!({
        "id": row["conversation_id"], "name": row["title"], "status": row["state"],
        "model": row["last_model_key"], "messageCount": row["message_count"],
        "projectId": row["project_id"], "createdAt": row["created_at"], "updatedAt": row["updated_at"],
        "usage": {"inputTokens": row["total_tokens_in"], "outputTokens": row["total_tokens_out"]},
    })
}

pub(crate) fn required<'a>(params: &'a Value, name: &str) -> Result<&'a str, Failure> {
    params[name]
        .as_str()
        .filter(|value| !value.trim().is_empty() && value.len() <= 256)
        .ok_or_else(|| (-32602, format!("{name} is required")))
}

pub async fn call(method: &str, params: &Value, home: &Path) -> Result<Value, Failure> {
    let account = Account::load(home)?;
    match method {
        "thread/start" => {
            let id = format!("asess_{}", uuid::Uuid::new_v4());
            let body = json!({
                "conversation_id": id,
                "title": params["name"].as_str().unwrap_or("Agent Sam session"),
                "model_key": params["model"].as_str(),
            });
            let (reply, _) = account.send(account.http.post(account.url(None)?).json(&body)).await?;
            if reply["session"]["conversation_id"] != id.as_str() {
                return Err(failed("AgentSam did not acknowledge the thread"));
            }
            Ok(json!({"thread": account.get(&id).await?.0}))
        }
        "thread/read" | "thread/resume" => {
            let id = required(params, "threadId")?;
            let mut thread = account.get(id).await?.0;
            thread["messages"] = account.messages(id).await?;
            Ok(json!({"thread": thread}))
        }
        "thread/list" => {
            let mut url = account.url(None)?;
            {
                let mut query = url.query_pairs_mut();
                query.append_pair("limit", &params["limit"].as_u64().unwrap_or(25).clamp(1, 100).to_string());
                if params["archived"] == true {
                    query.append_pair("state", "archived");
                }
                let cursor = &params["cursor"];
                if let (Some(at), Some(id)) = (cursor["updated_at"].as_u64(), cursor["id"].as_str()) {
                    query.append_pair("cursor_updated_at", &at.to_string()).append_pair("cursor_id", id);
                }
            }
            let (body, _) = account.send(account.http.get(url)).await?;
            let rows = body["sessions"].as_array().ok_or_else(|| failed("invalid thread list"))?;
            if body["account_id"] != account.id.as_str() {
                return Err(failed("AgentSam returned another account's threads"));
            }
            Ok(json!({"data": rows.iter().map(view).collect::<Vec<_>>(), "nextCursor": body["next_cursor"]}))
        }
        "thread/name/set" => {
            let name = required(params, "name")?;
            account.patch(required(params, "threadId")?, json!({"title": name})).await?;
            Ok(json!({}))
        }
        "thread/archive" => {
            account.patch(required(params, "threadId")?, json!({"state": "archived"})).await?;
            Ok(json!({}))
        }
        _ => Err((-32601, "Method not found".into())),
    }
}
