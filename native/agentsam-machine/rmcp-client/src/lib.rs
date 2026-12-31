//! Native MCP client primitives. No account identity or credential registry.
use rmcp::{
    model::Tool,
    transport::streamable_http_client::{
        StreamableHttpClientTransport, StreamableHttpClientTransportConfig,
    },
    ServiceExt,
};
use std::time::Duration;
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
    Discovery,
}

/// Read-only MCP handshake and discovery using the upstream Rust SDK.
/// This deliberately does not retry a different destination or transport.
/// Credentials are not accepted here until the host's resource-bound provider
/// is integrated. Public loopback is useful for local conformance fixtures.
pub async fn discover_public_tools(url: &Url, budget: Duration) -> Result<Vec<Tool>, ProbeError> {
    let loopback = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || !((url.scheme() == "https") || (url.scheme() == "http" && loopback))
    {
        return Err(ProbeError::InvalidDestination);
    }

    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(budget)
        .build()
        .map_err(|_| ProbeError::Client)?;
    let transport = StreamableHttpClientTransport::with_client(
        client,
        StreamableHttpClientTransportConfig::with_uri(url.as_str()),
    );

    tokio::time::timeout(budget, async {
        let service = ().serve(transport).await.map_err(|_| ProbeError::Initialization)?;
        let tools = service
            .list_all_tools_with_max_pages(20)
            .await
            .map(|merged| merged.items)
            .map_err(|_| ProbeError::Discovery);
        let _ = service.cancel().await;
        tools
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
