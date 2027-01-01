# AgentSam Chrome companion — developer handoff build

This is the existing Manifest V3 desktop handoff companion, now built from
TypeScript against the single AgentSam browser action contract. It is not yet
the authenticated side-panel chat or remote browser agent. Do not submit this
development package to the Chrome Web Store as the complete AgentSam Browser.

## Build and verify

From the SDK root on macOS with the existing workspace development dependencies
installed:

```sh
node_modules/.bin/tsc -p apps/local-studio/chrome-extension/tsconfig.json
node --test apps/local-studio/chrome-extension/test/page-actions.test.mjs
node apps/local-studio/chrome-extension/build.mjs
```

The last command produces `build/unpacked` and
`build/agentsam-tab-handoff-dev.zip` in this directory. The packaged icons are
resized from the official desktop icon master; the build validates the
production host against the existing application manifest.

## Test the handoff

1. Install AgentSam.app so its `agentsamstudio://` deep link is registered.
2. In Chrome open Extensions → Manage Extensions and enable Developer mode.
3. Choose Load unpacked and select this directory's **build/unpacked**.
4. Open an ordinary HTTP(S) site and select some public text. Click the
   extension and review the displayed URL, title, and selection.
5. Choose Open in AgentSam. The existing desktop receiver prepares an unsent
   draft. This does not submit a chat or run a model.

Only `activeTab` and `scripting` are requested. The handoff rejects
non-web URLs and embedded URL credentials, checks the origin again in the
isolated top-level page, omits query strings/fragments, and excludes selections
touching forms and editable controls. Page data is untrusted, and no automatic
model request occurs.

## Incomplete browser agent work

`src/page-actions.ts` is an isolated, packaged DOM-operation foundation with
targeted tests. It is deliberately **not wired to a remote listener** and is
not included in the handoff bundle. Its fixed read, click, type, scroll and
select operations do not accept arbitrary scripts. Protected-field heuristics
are not comprehensive payment/credential detection; a real browser client
must also enforce tab/origin grants, session identity, cancellation, sensitive
data safeguards and result validation on every dispatch. Navigation, tabs and
screenshots are not implemented as agent operations here.

A Chrome extension OAuth registration, pinned store ID, durable authenticated
relay, account-synced chat, optional site access, Stop, store assets and privacy
review must be implemented and proved before publishing. No privilege or
production registry row is activated by this developer package.
