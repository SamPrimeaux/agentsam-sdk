# AgentSam desktop connections: implementation handoff

This is a separate design reference added to the existing identity/PWA package. Do not deploy the preview as a production service. Integrate its original AgentSam styling and interactions into the existing settings architecture.

## Desktop
- Access this computer: current computer status, allow remote access (server + host enforcement), authorized controllers, individual revoke, connect device, opt-in plugged-in awake policy.
- Your remote computers: actual connection grants owned by the account, verified online/offline/last seen, connect to another computer, manual code redemption, connection check, revoke and reconnect.
- SSH connections: use existing local SSH config/agent or explicit identity reference from a native file picker. Hostname, optional port, username/alias, display name, connect, edit, disconnect, delete, verified result. Never upload private SSH keys to a webview/cloud. Do not disable known_hosts verification; prompt the user to verify new host fingerprints, reject changed keys. Validate inputs and use argument arrays, not shell interpolation. Local file references remain local. No "No Auth" mode; agent/config mode is still authenticated.
- Native app lifecycle: allow remote access and wake toggles must apply real scoped runtime configuration; clear power assertion when disabled, unplugged, or policy changes. Do not promise waking a powered-off machine. Use existing transport and daemon, not an external IAM MCP dependency.

## Pairing challenge protocol
Use existing runtime enrollment/connection tables and device keys rather than an independent platform. RFC 8628 is a useful device authorization pattern, but this is a separate application-specific connection grant, not automatically an OAuth device grant.

Conceptual flow:
1. Authenticated host (account + enrolled installation + active device key) requests a pending access grant for this specific host and requested scope.
2. Trusted Worker generates 192-bit random public request reference, optional 8-character human code, expiry, revision. Use dedicated cryptographic randomness and dedicated server HMAC key. Store keyed MACs, not plaintext codes. If using eight-digit email PIN, send only to verified account identity; it is a separate challenge revision/purpose. Never put PINs into outbox logs, metrics, URLs or generic events.
3. Return server-configured verification URI and code to authorized host only with no-store. Use a QR encoder locally (reuse installed SDK library, or add a reviewed package such as qrcode; Swift Core Image CIQRCodeGenerator for truly native views). Encode the configured trusted HTTPS verification URL and opaque request reference. Use a standard black-on-white 4-module quiet zone, sufficient pixel size and error correction; no external QR rendering APIs. Optional logo outside modules first; if logo inside, test multiple physical cameras, brightness and sizes. Do not encode bearer session/access tokens or private device codes. Example URI has opaque reference in fragment; frontend posts reference to server and preserves login continuity in server state, not query-logged secrets.
4. Phone camera opens trusted HTTPS link; native app universal-link handoff only if configured and verified, otherwise web/PWA. QR reference merely locates a request. User signs in as intended account, sees computer, requesting app/device and scope. Explicit approve/deny. Atomically bind claiming client/session and public key to pending request (first claim does not equal authorization); have host confirm exact claimed client and scope with existing required step-up / signed device-key challenge. Manual code redemption follows identical consent. Account mismatch, stale/rotated requests, wrong device, revoked host or disabled remote access fail.
5. Server consumes pending request once, persists scoped revocable connection grant and credential issuance result. Implement atomic conditional update/transaction and idempotent receipt; enforce expiry and attempt counts at write boundary. Check policy and host key on commit. Client proves possession where required; browser session and credentials remain separate from the host key. No plaintext bearer token passed via QR/email/code.
6. Both views update from authenticated existing status endpoint, polling with backoff (proposed >=5s) or existing authenticated push transport. Server verifies actual runtime reachability independently of the grant. Show pending/claimed/approved/connected/expired/denied/revoked/offline correctly.
7. Regenerate/cancel invalidates prior revision, including email PIN and QR for that revision. Grant revoke or disable closes/denies live channels and dependent credentials. Preserve established grants across app restart where policy permits.

## Backend contract (proposed, reconcile actual routes)
- createPairing(hostInstallationId, scopes, method) → request reference, display code if applicable, verification URL, expires_at, status, poll_after.
- claimPairing(opaqueRef OR manualCode) → authenticated, bound pending request with target/consent metadata.
- requestEmailPin(claim context) → masked destination, expiry, resend time; delivery state from provider. Use Resend/Cloudflare adapter only after configured. QR/manual host pairing remains usable without email service.
- confirmPairing(request, client/host challenge proofs) → atomic grant and receipt.
- getPairingStatus(request), cancelPairing(request), rotatePairing(request).
- listConnections, setRemoteAccess, revokeConnection, checkConnection.
- listSshProfiles, add/update/removeSshProfile, open/close/checkSshConnection via native command/IPC scopes.

Do not mistake these names for discovered routes. Inspect existing Worker device enrollment, auth flow, connection grants, native proof-of-possession, terminal instances, agent policy and SDK API client. Use existing service authority. Design schema only after inventory; account_id canonical, installation/host id, client identity, scopes, state, expirations, attempt budget, revision, host/client key binding, MAC key version, issued/consumed/revoked timestamps. Store account-scoped keyed lookup MAC for manual code (unique among active requests, regenerate on collision) and distinct challenge-bound MAC for verification; never search plaintext codes. Enforce distributed per-account/IP/flow rate limits and atomic per-request attempt budget. Proposed 10-minute lifetime, 5 failed attempts and 30-second resend cooldown; adjust after threat review. Machine-readable error codes and user-readable recovery. Email OTP alone is not phishing-resistant MFA.

## Included code
pairing-reference/challenges.mjs gives tested, standalone Web Crypto functions for unbiased 8-digit email PIN, unbiased 8-character manual code, 192-bit reference, trusted HTTPS URL, HMAC binding and verification. It is not a full backend. No D1 writes, network service, login, QR renderer or grants are implemented in this file. Integrate only after reviewing against current SDK. The locally generated sample connection code in the design preview deliberately has no server record and is never a production credential.

## Acceptance
- Both physical phone camera and desktop QR reading tests; QR payload opens verified origin and only the intended pending request.
- QR / manual code / email PIN paths resolve the same grant model; actual authorized action from phone PWA to installed Mac.
- Expired, reused, wrong-account, wrong-host, wrong-client, changed scope, disabled remote access, rotated code, concurrent confirmation and unauthorized status reads all fail.
- Real revoked grant stops active access, even if the UI has stale state. Restart preserves valid access without repeated login.
- Clean DMG install and native SSH configuration on a fresh system; no developer-specific paths or dependency on personal runtime.
- PWA and native app share existing canonical provider and identity state; no fixture controls or demo statuses shipped.
