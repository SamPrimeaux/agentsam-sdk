# Workload federation — opt-in hosted implementation

The Identity authorization server accepts RFC 8693 exchanges at its **existing** token endpoint (Local Studio's discovery currently advertises `/oauth/mcp/token`). It adds no second authorization server, signing keyring, resource registry, or credential store. If no trust mappings are configured, exchange is not advertised or served. The issuer's public JWKS continues to represent its current/retained issuer keys; interactive users keep their existing OIDC and OAuth grants.

## Trust is configuration, not a claim

The Local Studio hosting adapter reads explicit platform-registrar-owned data from the active registered resource's
`identity_oauth_resources.metadata_json.workload_federation`. The APP manifest does not hold account or credential trust mappings. The host rechecks registry authority and includes the trust configuration in its product-cache revision. Invalid optional configuration disables exchange rather than normal OAuth.
The mapping is disabled for any other issuer. An absent mapping is not authorization.
Example shape (all identifiers below are examples, **not provisioning or active
trust grants**):

```json
{
  "issuer": "https://agentsam.example.test",
  "inbound": [
    {
      "issuer": "https://token.actions.githubusercontent.com",
      "subject": "repo:example/project:ref:refs/heads/main",
      "audience": "agentsam-workload-exchange",
      "claims": { "repository_id": "101", "repository_owner_id": "20" },
      "accountId": "existing-account-id",
      "parentCredentialId": "existing-approved-delegation-root-id",
      "subjectType": "repo",
      "subjectId": "existing-owned-repository-id",
      "scopes": ["repo.read"],
      "ttlSeconds": 120
    },
    {
      "issuer": "https://accounts.google.com",
      "subject": "12345678901234567890",
      "audience": "agentsam-workload-exchange",
      "claims": { "email": "worker@example.iam.gserviceaccount.com" },
      "accountId": "existing-account-id",
      "parentCredentialId": "existing-approved-delegation-root-id",
      "subjectType": "instance",
      "subjectId": "existing-owned-instance-id",
      "scopes": ["terminal.read"],
      "ttlSeconds": 120
    }
  ],
  "outbound": [
    {
      "accountId": "existing-account-id",
      "credentialId": "existing-approved-service-credential-id",
      "subject": "workload:example-worker",
      "audience": "openai-workload-audience",
      "ttlSeconds": 120
    }
  ]
}
```

Validate the real account, credential IDs, approved delegation ceilings, repo/instance ownership, and registered scopes **before** enabling trust. GitHub trust requires stable repository and owner IDs as well as the exact subject, and uses the existing atomic replay store. Additional exact claims can restrict the workflow or branch. Google trust uses the exact service account numeric subject, authorized party, verified service account email and dedicated audience. A service account shared among multiple VMs establishes service-account identity, not exclusive VM identity; assign a dedicated service account where one VM is intended. Google metadata ID tokens without jti may be reused until expiry, and exchanged credentials are bounded by the delegated parent, supplied token expiry, configured TTL and existing policy. All mappings use explicit scope ceilings; wildcard grants are refused.

Only GitHub Actions and the Google service-account issuer are currently supported inbound. Key retrieval uses provider-pinned HTTPS URLs, does not accept token-controlled key locations or redirects, and bounds response size/time. No untrusted client can choose the mapped owner, root or credential subject.

Inbound: exchange a provider JWT for the existing short-lived Account-owned service credential (`brk_*`, through the canonical delegation authority); these new credentials are scoped to the existing subject and scopes, not a new OAuth MCP bearer family. AgentSam's token endpoint audience is the dedicated hosting issuer.

Outbound: exchange a verified, explicitly mapped `brk_*` for an RS256 workload JWT with dedicated external audience and workload subject. The token cannot be used as an AgentSam access token and does not contain human claims. ASRust-bound hosts continue consulting the existing ASRust credential authority; issuer signing remains the current vault-backed WebCrypto implementation pending ASRust issuer-signing custody migration. Workload JWT lifetime is no more than five minutes and never outlives the source credential. An already-issued external token may remain valid until its TTL after revocation.

## SDK

```js
import { createWorkloadIdentityClient, createOpenAIWorkloadTokenProvider } from '@inneranimalmedia/agentsam-sdk';

const identity = createWorkloadIdentityClient({
  issuer: configuredIssuer,
  tokenEndpoint: verifiedIssuerDiscovery.token_endpoint,
});
const workloadIdentity = {
  getSubjectToken: async () => identity.issue({
    serviceCredential: await resolveExistingServiceCredential(),
    audience: configuredOpenAIAudience,
  }),
  identityProviderId: configuredProviderId,
  serviceAccountId: configuredServiceAccountId,
};
const provider = createOpenAIWorkloadTokenProvider(workloadIdentity);
const { token, expiresAt } = await provider.getToken(); // memory-only, renew proactively
```

The existing OpenAI Responses adapter also accepts the `workloadIdentity` option
above, obtains an access token per request as needed, and never falls back to
an API key if configured federation fails. Tokens are sent only to the
configured issuer's token endpoint or pinned OpenAI endpoints with no redirects.
To authenticate GitHub Actions/GCP to AgentSam, acquire the external workload
JWT for the exact configured audience and call
`identity.exchange({identityToken, scopes})`.

OpenAI organization configuration must provide a matching custom OIDC identity provider and project service-account mapping with the exact issuer, dedicated audience, JWKS and subject; see the [OpenAI workload exchange reference](https://developers.openai.com/api/reference/workload-identity-federation). AgentSam's current published public keyset is used. No production trust records or OpenAI mapping are created by this code.

## Verification boundary

Local tests establish signed-assertion verification, scope and account isolation, replay policy, expiry, disabled metadata, host-only root delegation, and OpenAI exchange/cache behavior with controlled fixtures. Deployment, actual GitHub Actions/GCP token exchange, real OpenAI credential exchange and a model request require explicit real trust/provider configuration. They must be proven as separate acceptance receipts; do not advertise the integration as operational without them.
