//! Native MCP client primitives. No account identity or credential registry.
use rmcp::{
    model::{
        CallToolRequestParams, CallToolResult, ClientCapabilities, ClientConfig, Implementation,
        JsonObject, PaginatedRequestParams, ProtocolVersion, Tool,
    },
    service::{ClientInitializeError, RunningService},
    transport::streamable_http_client::{
        StreamableHttpClientTransport, StreamableHttpClientTransportConfig, StreamableHttpError,
    },
    RoleClient, ServiceExt,
};
use std::{collections::HashSet, time::Duration};
use url::Url;

/// Trust is supplied by the authenticated host, never by an MCP server name
/// or a user-provided claim of first-party status.
pub fn is_trusted_agentsam_mcp_server(candidate: &Url, trusted_resource: &Url) -> bool {
    fn eligible(url: &Url) -> bool {
        url.scheme() == "https"
            && url.host_str().is_some()
            && url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none()
    }

    eligible(candidate) && eligible(trusted_resource) && candidate == trusted_resource
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CredentialMode {
    Keyring,
    File,
    Auto,
    Disabled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CredentialBackend {
    Keyring,
    File,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StoreError {
    Disabled,
    Unavailable,
    Failed,
}

/// The host supplies real stores. Once selected, the same backend must be
/// used for load/refresh/save/delete. A failure is not a fallback signal.
pub struct ResolvedCredentialStore<S> {
    backend: CredentialBackend,
    store: S,
}

impl<S> ResolvedCredentialStore<S> {
    pub fn resolve(
        mode: CredentialMode,
        mut open: impl FnMut(CredentialBackend) -> Result<S, StoreError>,
    ) -> Result<Self, StoreError> {
        let backend = match mode {
            CredentialMode::Disabled => return Err(StoreError::Disabled),
            CredentialMode::File => CredentialBackend::File,
            CredentialMode::Keyring | CredentialMode::Auto => CredentialBackend::Keyring,
        };
        match open(backend) {
            Ok(store) => Ok(Self { backend, store }),
            Err(StoreError::Unavailable) if mode == CredentialMode::Auto => Ok(Self {
                backend: CredentialBackend::File,
                store: open(CredentialBackend::File)?,
            }),
            Err(error) => Err(error),
        }
    }

    pub fn backend(&self) -> CredentialBackend {
        self.backend
    }
    pub fn store(&self) -> &S {
        &self.store
    }
    pub fn store_mut(&mut self) -> &mut S {
        &mut self.store
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProbeError {
    InvalidDestination,
    Client,
    Timeout,
    Initialization,
    InitializationAuth,
    InitializationProtocol,
    InitializationTransport,
    InitializationRejected,
    Discovery,
    ToolCall,
}

fn initialize_error(error: &ClientInitializeError) -> ProbeError {
    use ClientInitializeError::*;
    match error {
        LegacyFallbackFailed { fallback, .. } => initialize_error(fallback),
        NoCompatibleProtocolVersion { .. }
        | NoPreferredProtocolVersion
        | ExpectedInitResponse(_)
        | ExpectedInitResult(_)
        | ResponseDecode { .. }
        | ConflictInitResponseId(..)
        | UncorrelatedErrorResponse { .. } => ProbeError::InitializationProtocol,
        JsonRpcError(_) => ProbeError::InitializationRejected,
        TransportError { error, .. } => {
            match error
                .error
                .downcast_ref::<StreamableHttpError<reqwest::Error>>()
            {
                Some(
                    StreamableHttpError::AuthRequired(_)
                    | StreamableHttpError::InsufficientScope(_),
                ) => ProbeError::InitializationAuth,
                Some(
                    StreamableHttpError::Deserialize(_)
                    | StreamableHttpError::UnexpectedContentType(_)
                    | StreamableHttpError::MissingSessionIdInResponse,
                ) => ProbeError::InitializationProtocol,
                Some(StreamableHttpError::HttpStatus(_)) => ProbeError::InitializationRejected,
                _ => ProbeError::InitializationTransport,
            }
        }
        _ => ProbeError::Initialization,
    }
}

/// Read-only MCP handshake and discovery using upstream RMCP. The caller
/// selects the concrete destination. No redirect, different transport, or
/// credential-store fallback is performed here.
pub async fn discover_public_tools(url: &Url, budget: Duration) -> Result<Vec<Tool>, ProbeError> {
    discover_tools(url, None, budget).await
}

/// Discover with a bearer explicitly resolved by the host for this resource.
/// The host retains account/installation ownership, OAuth and token custody.
/// This client must never acquire or refresh a credential independently.
pub async fn discover_bound_tools(
    url: &Url,
    resource: &Url,
    token: &str,
    budget: Duration,
) -> Result<Vec<Tool>, ProbeError> {
    validate_bound_credential(url, resource, token)?;
    discover_tools(url, Some(token), budget).await
}

fn validate_bound_credential(url: &Url, resource: &Url, token: &str) -> Result<(), ProbeError> {
    if url != resource
        || token.is_empty()
        || token.len() > 32 * 1024
        || token
            .bytes()
            .any(|b| b.is_ascii_whitespace() || b.is_ascii_control())
    {
        return Err(ProbeError::InvalidDestination);
    }
    Ok(())
}

// Low-level transport only: the host chooses the server, acquires the
// credential and enforces tool policy. These functions never select a user,
// account, fallback endpoint, or new credential.
pub async fn call_public_tool(
    url: &Url,
    name: String,
    arguments: JsonObject,
    budget: Duration,
) -> Result<CallToolResult, ProbeError> {
    call_tool(url, None, name, arguments, budget).await
}
pub async fn call_bound_tool(
    url: &Url,
    resource: &Url,
    token: &str,
    name: String,
    arguments: JsonObject,
    budget: Duration,
) -> Result<CallToolResult, ProbeError> {
    validate_bound_credential(url, resource, token)?;
    call_tool(url, Some(token), name, arguments, budget).await
}

async fn connect(
    url: &Url,
    token: Option<&str>,
    budget: Duration,
) -> Result<RunningService<RoleClient, ClientConfig>, ProbeError> {
    let loopback = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || !((url.scheme() == "https") || (url.scheme() == "http" && loopback))
        // A bearer may be sent only over HTTPS or to an explicitly bound
        // loopback server on this host (local MCP development).
        || budget.is_zero()
    {
        return Err(ProbeError::InvalidDestination);
    }

    let mut headers = reqwest::header::HeaderMap::new();
    if let Some(token) = token {
        let mut value = reqwest::header::HeaderValue::from_str(&format!("Bearer {token}"))
            .map_err(|_| ProbeError::InvalidDestination)?;
        value.set_sensitive(true);
        headers.insert(reqwest::header::AUTHORIZATION, value);
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .default_headers(headers)
        .user_agent(concat!(
            "AgentSam-App-Server/",
            env!("CARGO_PKG_VERSION"),
            " (MCP Client)"
        ))
        .connect_timeout(budget)
        .timeout(budget)
        .build()
        .map_err(|_| ProbeError::Client)?;
    let mut config = StreamableHttpClientTransportConfig::with_uri(url.as_str());
    config.max_json_response_size = 4 * 1024 * 1024;
    config.max_error_response_size = 0;
    config.reinit_on_expired_session = false;
    let transport = StreamableHttpClientTransport::with_client(client, config);

    // The initialize lifecycle must advertise a protocol version that actually
    // supports initialize, rather than RMCP's newer discover-only version.
    let handshake = ClientConfig::new(
        ClientCapabilities::default(),
        Implementation::new("agentsam-app-server", env!("CARGO_PKG_VERSION")),
    )
    .with_protocol_version(ProtocolVersion::LATEST_WITH_INITIALIZE);
    handshake
        .serve(transport)
        .await
        .map_err(|error| initialize_error(&error))
}

async fn discover_tools(
    url: &Url,
    token: Option<&str>,
    budget: Duration,
) -> Result<Vec<Tool>, ProbeError> {
    tokio::time::timeout(budget, async {
        let service = connect(url, token, budget).await?;
        // The wall-clock budget and repeated-cursor detection protect the
        // session, rather than truncating a legitimate large catalog.
        let tools = async {
            let mut tools = Vec::new();
            let mut seen_names = HashSet::new();
            let mut seen_cursors = HashSet::new();
            let mut cursor = None;
            loop {
                let page = service
                    .list_tools(Some(PaginatedRequestParams::default().with_cursor(cursor)))
                    .await
                    .map_err(|_| ProbeError::Discovery)?;
                for tool in page.tools {
                    if !seen_names.insert(tool.name.to_string()) {
                        return Err(ProbeError::Discovery);
                    }
                    tools.push(tool);
                }
                cursor = page.next_cursor;
                match &cursor {
                    None => return Ok(tools),
                    Some(next) if !seen_cursors.insert(next.clone()) => {
                        return Err(ProbeError::Discovery)
                    }
                    _ => {}
                }
            }
        }
        .await;
        let _ = tokio::time::timeout(Duration::from_millis(500), service.cancel()).await;
        tools
    })
    .await
    .map_err(|_| ProbeError::Timeout)?
}

async fn call_tool(
    url: &Url,
    token: Option<&str>,
    name: String,
    arguments: JsonObject,
    budget: Duration,
) -> Result<CallToolResult, ProbeError> {
    if name.trim().is_empty() || name.len() > 1024 {
        return Err(ProbeError::InvalidDestination);
    }
    tokio::time::timeout(budget, async {
        let service = connect(url, token, budget).await?;
        // One request only. Do not reissue side-effecting calls on transport,
        // cancellation, session loss or ambiguous outcome.
        let result = service
            .call_tool(CallToolRequestParams::new(name).with_arguments(arguments))
            .await
            .map_err(|_| ProbeError::ToolCall);
        let _ = tokio::time::timeout(Duration::from_millis(500), service.cancel()).await;
        result
    })
    .await
    .map_err(|_| ProbeError::Timeout)?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn platform_trust_is_exact() {
        let trusted = Url::parse("https://example.test/backend-api/ps/mcp").unwrap();
        assert!(is_trusted_agentsam_mcp_server(&trusted, &trusted));
        for candidate in [
            "https://example.test.evil/backend-api/ps/mcp",
            "https://example.test:8443/backend-api/ps/mcp",
            "https://example.test/mcp",
            "http://example.test/backend-api/ps/mcp",
            "https://example.test/backend-api/ps/mcp?redirect=evil",
            "https://user@example.test/backend-api/ps/mcp",
            "https://example.test/backend-api/ps/mcp#fragment",
        ] {
            assert!(
                !is_trusted_agentsam_mcp_server(&Url::parse(candidate).unwrap(), &trusted),
                "accepted {candidate}"
            );
        }
    }

    #[test]
    fn store_selection_is_pinned() {
        let mut calls = Vec::new();
        let mut store = ResolvedCredentialStore::resolve(CredentialMode::Auto, |backend| {
            calls.push(backend);
            match backend {
                CredentialBackend::Keyring => Err(StoreError::Unavailable),
                CredentialBackend::File => Ok(Vec::<u8>::new()),
            }
        })
        .unwrap();
        store.store_mut().push(1);
        assert_eq!(store.store(), &[1]);
        assert_eq!(store.backend(), CredentialBackend::File);
        assert_eq!(calls, [CredentialBackend::Keyring, CredentialBackend::File]);
    }

    #[test]
    fn no_fallback_on_error_or_disabled() {
        let mut calls = 0;
        assert!(matches!(
            ResolvedCredentialStore::<()>::resolve(CredentialMode::Auto, |_| {
                calls += 1;
                Err(StoreError::Failed)
            }),
            Err(StoreError::Failed)
        ));
        assert_eq!(calls, 1);
        assert!(matches!(
            ResolvedCredentialStore::<()>::resolve(CredentialMode::Disabled, |_| panic!(
                "disabled store opened"
            )),
            Err(StoreError::Disabled)
        ));
    }

    #[tokio::test]
    async fn rejects_insecure_remote_destination() {
        assert_eq!(
            discover_public_tools(
                &Url::parse("http://example.test/mcp").unwrap(),
                Duration::from_secs(1)
            )
            .await
            .unwrap_err(),
            ProbeError::InvalidDestination
        );
    }
}
