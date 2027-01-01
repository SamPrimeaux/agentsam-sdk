# AgentSam Browser Companion — development integration

Manifest V3 Chrome side panel, native OAuth/PKCE handoff and the existing
account-authorized chat route. The extension uses the single browser action
contract. A private Durable Object in agentsam-go-worker relays typed results
and actions; the Studio Worker validates the extension origin, session,
membership and active registry tools before dispatch. No raw code execution.

## Build and verify

From the repository root on macOS:

```sh
node_modules/.bin/tsc -p apps/local-studio/chrome-extension/tsconfig.json
node --test apps/local-studio/chrome-extension/test/*.test.mjs
node --test packages/identity/tests/native-oauth-handoff.test.mjs
node --test apps/agentsam-go-worker/worker/test/browser-relay.integration.test.mjs
node apps/local-studio/chrome-extension/build.mjs
```

The development artifact is in `build/unpacked` and
`build/agentsam-tab-handoff-dev.zip`. The public manifest key pins the
development extension ID. Web Store ID must be independently confirmed before
publication, and the exact registered Chromium callback must match it.

## Deployment and interactive acceptance

1. Deploy the Go Worker Durable Object migration before deploying Studio's
   cross-script binding; use normal release gates. Never expose the DO through
   a public Go Worker endpoint.
2. In Chrome, load `build/unpacked` via Extensions → Manage Extensions →
   Developer mode. Verify the ID matches the Studio configured exact callback.
3. Open a regular website, then AgentSam's side panel. Connect with Google.
   Confirm account identity, available models and a streamed chat response.
4. Enable browser control on a test page and grant only that site's access.
   Ask AgentSam to navigate within that origin and read the resulting page.
   Observe the actual URL and tool results; stop and revoke the grant.
5. Verify disconnect revokes the session. Test a second account, stale session,
   revoked site grant, forbidden origin and reconnect.

The relay presently routes registered navigate/read tools only; the packaged
executor also supports fixed click/type/select/scroll and controlled tabs, but
these are not advertised to models pending registered authorization and live
acceptance. Screenshots are deliberately unsupported until sensitive capture
redaction is proven. The session credential is stored only in trusted extension
session storage (browser restart requires reauthentication). Socket work ends
when the side panel closes; durable long-task handoff and cross-device continuation are not complete.
Visible messages are saved using the existing account-owned chat transcript
endpoint; raw page snapshots are intentionally not archived by this client. This is not yet a Web Store submission build.
