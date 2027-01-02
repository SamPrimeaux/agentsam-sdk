# Resource & Context Plane — implementation checkpoint, 2027-01-01

Status: **first data-plane wave implemented, locally verified; not production-ready**.
This checkpoint extends the existing [storage authority](../architecture/STORAGE.md)
and [context contracts](../CONTEXT.md); it creates no new database, account
authority, storage binding, credential registry, or deployment service.

## Baseline and integration boundary

* Upstream main at discovery: `f6c5acc70`.
* Prior composer branch: `origin/fix/composer-companion-refinement-20270101`,
  head `3fc907f4d`, three commits not on main; no open or closed PR found
  for that head at discovery. Main was eight commits ahead of its merge base.
* Combined baseline: `1c1bdfdd8`, conflict-free integration of main with the
  prior composer branch. Main and the user's dirty payments/identity checkout
  were not modified. Review this cumulative branch as a draft, not a release.
* The initial repository scan identified filename-matching composer/attachment
  source primarily in Local Studio, agentsam-workbench, ecommerce CMS and
  Design Canvas. This is a bounded inventory, not proof of all runtime paths.

## Existing owners and application integration inventory

| Layer | Observed owner(s) | Current wave |
|---|---|---|
| Account-scoped original attachments and project relationships | Local Studio `work-project-context.js`, `agentsam_attachments`, private ARTIFACTS R2; `work-service.js` resolves active account membership | HEAD, range, version checks implemented |
| Hosted Chat, Work, Code / Desktop / mobile shell | Local Studio `composer.tsx`, `ProjectComposerControls.tsx`, `chat-images.ts`, `composer-library-picker.tsx`, `store.ts`; prior composer branch contains common UI and references | Native Code binary negotiation integrated; layout and device parity not verified |
| Capability picker | `PluginPicker.tsx`, `composer-capability-reference.ts`, workbench `agent/capability-catalog.ts` | Existing dynamic selection tests rerun; not an exhaustive registry/access audit |
| Reusable workbench | `packages/agentsam-workbench/src/agent/Composer.tsx`, `ContextualComposer.tsx` | Discovered; no new duplicate composer |
| Asset contract | `packages/agentsam-assets-core/src/{index,input,kinds,limits}.ts` | Reuse rather than add a registry; unified original/derivative versioning remains open |
| Existing stored library + registered media | `work-library-resources.js`, `work-r2-read.js`; native bucket + OAuth-specific reads | Separate legacy record/ownership paths need reconciliation before range adoption |
| Native paired machine filesystem | agentsamd `internal/fsapi`, existing authenticated `/v1/fs/create` | Streaming binary variant and capacity + integrity checks on macOS/Linux |
| Hosted machine dispatch | `chat-machine-tools.js`, registered RC binding, runtime protocol | Existing registered JSON write retained; 20 MiB ceiling remains until governed data-plane adapter exists |
| Browser extension | Local Studio Chrome extension and browser handoff (main #1590) | Discovery only; no binary transfer parity proof |
| CLI/SDK + native runtime | `packages/runtime-protocol`, `src/context`, `protocol/context`, agentsamd native filesystem | Existing runtime protocol tests pass; no CLI resource-transfer integration claim |
| Context budget/retrieval | `src/context/{budget,compact,resolve,rehydrate,project-card,result-policy}.js`, `protocol/context/*.schema.json` | Existing authority preserved; no model-context virtualization implementation yet |
| CMS | ecommerce CMS `backend/agentsam/attachments.js`, `frontend/static/js/agentsam-composer.js`, `agent-composer-menu.js`, separate workbench composer | Discover and converge on existing asset and authorization contracts; no publishing change |
| Design Canvas | `apps/design-canvas/src/creative-artifact-store.ts` | No original/derived-resource migration; needs resource adapters |
| CAD, SamSketch, CoPro applications | application manifests in `apps/cad-creator`, `apps/samsketch`, `apps/agentsam-copro-studio`; `packages/copro-storage` | Identified, not integrated; preserve native project/file semantics |
| Workflows, hooks, deployment, media, external libraries | Existing application/registry adapters and resource stores | Remaining discovery and actual integration required; do not infer parity from names |

## Implemented vertical slice

* Account authorization remains before any original access. `GET /api/work/attachments/:id/file`
  streams the original as before, with original digest, size and storage ETag.
  HEAD reads only storage metadata. Single byte ranges use R2 range retrieval
  with a conditional ETag; valid ranges return 206 plus Content-Range and exact
  length, invalid/unsatisfiable ranges 416. If-Range mismatch returns the whole
  current object; a changed object during a conditional read returns 409.
  No model-provided delivery URL. Full-object hash is not a partial-range hash.
* Existing authenticated native `POST /v1/fs/create` negotiates binary support
  via `GET /v1/fs/capabilities` (`binary_create: true`). Content-Type
  application/octet-stream uses path, byte count and SHA-256 query parameters.
  It checks destination capacity on macOS/Linux, streams into a same-directory
  private temp file, verifies count and SHA-256, syncs and atomically links
  without overwriting an existing destination. A matching existing regular
  file can return an idempotent receipt; mismatched content conflicts. On
  unsupported filesystems/OS it fails explicitly. The existing JSON create
  contract stays compatible.
* Local Code discovers the capability before staging. It uses a Blob body
  rather than Base64 JSON for capable daemons and verifies returned size/hash.
  Legacy daemons retain their prior request limits and receive an explicit
  upgrade message. No cross-lane or post-failure fallback. Downloads now
  accept the task cancellation signal. Original browser Blob acquisition
  remains, and remote downloads may still use WebCrypto buffering; this is
  not yet complete zero-copy end-to-end streaming.
* No DB migration, new grants, credential changes, production deployment or
  package publication. The existing authenticated filesystem path has its
  existing OS-user authority; it is not a new account-scoped filesystem ACL.

## Verified evidence

Run from repository root:

```sh
node --test apps/local-studio/backend/worker/conversation-attachments.test.mjs   apps/local-studio/scripts/local-code-attachments.test.mjs   apps/local-studio/scripts/composer-capabilities.test.mjs
(cd apps/agentsam-go-worker/runtime && go test ./internal/fsapi ./internal/runtimeops)
(cd apps/agentsam-go-worker/runtime && go test -v ./internal/fsapi -run TestBinaryCreate -count=1)
```

* 18 focused Node tests passed (mocked R2, real SQLite, mocked client dispatch).
* Go native filesystem + runtime-operation suites passed. A real local
  loopback HTTP handler wrote and verified 37,748,736 bytes (36 MiB) in about
  112 ms on the iMac. This is synthetic in-process test evidence, not WAN,
  production R2 or installed-daemon throughput. Tests include capacity,
  unauthorized calls, invalid/short data, corrupt digest, non-overwrite,
  idempotent receipt, private mode and temp cleanup.
* The 35 MiB Local Code client fixture validates selection of binary mode
  without legacy Base64 dispatch; it is a mocked transport test.
* Wider suite: 28 passed, six failed. Two Worker suites could not load the
  uninstalled `@inneranimalmedia/agentsam-connector-cloudflare` package.
  Four presentation assertions fail identically on an unmodified archive
  of the combined baseline: attachment cards, expanded Work composer, Side
  Stage header toggle, and dock/resize behavior. Do not weaken those tests.
* Internal volume around 97% used; avoided a full dependency reinstall or
  all-platform rebuild. No browser/iOS, live R2, remote/sandbox, full CI,
  installed release or production verification claim.

## Remaining waves and acceptance gates

1. Finish owner and resource contract inventory (including artifact/library
   legacy owner fields, grants and lifecycle). Do not change authority by
   migration guesswork; reconcile with the actual identity schema.
2. Governed streaming and resume in all runtime lanes: durable transfer
   checkpoint, destination reservation/quotas, multipart ingestion,
   interrupted-transfer resumption, per-chunk and final integrity,
   cancellation/reconciliation, retained receipt, cleanup after restart,
   storage-version binding and scoped delivery credentials. Native binary
   create currently restarts an interrupted upload; range retrieval is a
   building block, not a complete upload-resume protocol. Concurrent
   transfers have no aggregate durable capacity reservation yet.
3. Eliminate hosted RC's 20 MiB JSON materialization path through the existing
   authorized runtime dispatch/binding contract; do not tunnel data through
   terminal commands or bypass operation approvals.
4. Integrate resource-aware extraction, indexing, retrieval, context budgeting
   and provider adaptation with existing context contracts; persist stable
   versioned references instead of full original bytes in prompts.
5. Converge composers and registry-driven capability/resource selection,
   responsive layout, draft persistence and progress/recovery across
   Chat/Work/Code, Desktop/PWA/mobile and CMS, preserving domain UX.
6. Wire workflow output references, private CMS assets/drafts, deployment
   artifact manifests and native creative/CAD resources to canonical resource
   resolution. Publication remains a separately approved operation.
7. Finish real device and live integration acceptance: 20 images plus mixed
   documents/code/long paste; large original through local/remote/sandbox;
   deterministic resume after disconnect; cross-account and revoked grant
   rejection; CMS private original not published; actual workflow/deployment
   receipts; benchmarks for memory, bandwidth, context and inference spend;
   release gates and review. No release claim until these pass.

This branch is a first reversible integration wave, not a completed universal
resource plane. Continue from verified code and evidence, not from a fresh audit.


## Follow-up: local-first custody and explicit promotion

The founder clarified that selecting or pasting a resource must not automatically
create R2 objects and D1 attachment rows. Resource identity, physical location,
execution accessibility and durability are independent. The previous composer
repair's unconditional upload during file selection has been replaced.

* The existing account-scoped IndexedDB content provider stages byte-identical
  device originals for Chat/Work/Code draft selection. A local storage/quota
  failure is surfaced, never converted into a cloud upload. New references carry
  their account scope and SHA-256; legacy unscoped device references retain the
  narrowly guarded compatibility read path.
* A draft card displays its custody and exposes an explicit upload action for a
  private durable original. Promotion verifies the original hash, size and
  returned owner, preserves logical attachment identity and retains the local
  draft if the upload fails. Existing durable references do not re-upload.
* Local Code still stages task files via the existing native binary path where
  negotiated. Hosted machine materialization requires a durable reference and
  refuses device-local sources with a recovery instruction; it does not
  silently upload files in a model tool call. Project-context attachment upload
  remains a separate explicit durable action. Model/provider conversion on send
  may still send necessary content to the selected service; that is not a
  durable R2 registration.
* Device-original read/upload/delete and head use individual IndexedDB records,
  not whole-library byte hydration. A direct Blob reader avoids temporary
  delivery-object URL creation for every original read. Existing general
  content-library list/warm behavior is unchanged and should be reviewed
  separately. A missing device-local original in earlier conversation history
  is represented accurately rather than blocking a new turn; required current
  inputs and integrity/authorization errors remain strict.
* Both browser and packaged WebView selection currently use this same local
  IndexedDB adapter. The native daemon provides verified execution staging,
  not a finished native-persistent resource cache. Still required: a shared
  native storage adapter with actual disk/volume selection, reservation and
  cache leases, bounded eviction and startup reconciliation; browser quota
  awareness; explicit cache-vs-durable retention tracking; direct file-handle
  references where supported; removal of the hosted 20 MiB transfer ceiling;
  native and remote parity, and actual UI/device verification. Do not delete
  originals based on age until custody and reference/lease evidence prove
  they are disposable.

Follow-up checks (source-only test doubles for browser storage and network;
no full app dependency reinstall on the critically low-space Mac):

```sh
node --test apps/local-studio/scripts/{attachment-custody,indexeddb-original-custody,local-code-attachments,composer-capabilities}.test.mjs   apps/local-studio/backend/worker/conversation-attachments.test.mjs
tsc --noEmit --strict --lib es2023,dom --target es2022 --module nodenext   apps/local-studio/frontend/src/lib/content/chat-attachment-custody.ts
```

The first cumulative CI run also found the inherited nonportable home-directory
fixture and nine icon-only controls lacking the shared accessible action helper.
Those are corrected using a portable fixture and the existing IconAction
primitive; the mail presentation test now verifies its actual accessible-label
and tooltip contract rather than requiring raw button markup.

## Batch 3: user-directed placement, bounded staging, verified native imports

Founder clarification: external storage is used only when the user selects it.
Agents do not enumerate or choose alternative volumes, redirect a failed write,
relocate originals, or promote them to hosted storage. The canonical storage
architecture now records this invariant.

- Composer estimates available device-origin quota before reading an original.
  An insufficient estimate rejects the attachment, and a missing estimate is
  advisory: the actual IndexedDB write is authoritative. No eviction, storage
  permission request, or alternate destination is triggered. Conversation
  staging writes one original without populating the delivery URL cache.
- Content asset listing warms only the local provider refs referenced by the
  returned page; explicit all-assets listing warms only those assets' refs.
  Unrelated composer originals and other accounts' originals are not loaded
  through this path. The lower-level provider inventory list still has a
  whole-inventory warming path; fully bounded/cursor-based delivery caching is
  separate follow-up work.
- Existing native Rust LocalContentHost import operations now stream selected
  files in bounded 64 KiB chunks into an adjacent private staging directory,
  check destination free capacity on Unix, validate source size/mtime, sync and
  re-read the staged bytes, and return a SHA-256/size receipt. Atomic hard-link
  publication avoids overwriting existing names even if imports race. An
  unsupported destination primitive fails explicitly; there is no fallback to
  another volume or non-atomic copying. Source files remain in place. The
  existing browser-import Base64 boundary still applies; the native picker
  avoids that boundary. Failed in-process imports clean their own stage; crash
  reconciliation and persistent opaque-file ref/account lease integration are
  not implemented here. No destination configuration or user data was moved.
- Validation: 27 focused JS tests, strict TS helper/adapter type check, and
  five Rust contract tests using the real source module and existing cached
  dependencies in a temporary offline harness (capacity, contention, receipt,
  failure cleanup, source preservation). Full Tauri build not run locally:
  offline dependency resolution requires an uncached aes crate. New direct
  Unix libc use refers to an already locked transitive dependency. Full desktop
  and browser integration, cross-device local references, session cache leases,
  large streamed reads, context virtualization and hosted remote/sandbox
  parity remain open. This is not a desktop release.

## Batch 4: persistent references, leased caches and lane-neutral context

This wave implements the four resource-plane follow-ups without changing
storage placement authority. A selected external original stays where the user
selected it. Neither agent planning nor a failed transfer is permission to pick
another volume, copy an original to the cloud, or register an R2/D1 asset.

- **Persistent native originals:** the existing desktop content-grant document
  now holds opaque, account-labelled file-reference grants for explicitly
  picked originals. The Unix native bridge fingerprints canonical regular
  files, hashes with bounded reads, and returns a reference rather than a path
  or duplicate. Each range reopens and verifies the original identity; a
  changed, removed or substituted file requires reselection. Browser/drop
  inputs retain the existing IndexedDB custody path. Full reads verify SHA-256.
  Native grants are a device-local capability, not an online account membership
  proof. Non-Unix uses the existing browser path; no failed-native-read fallback.
- **Session cache lifecycle:** persisted composer drafts contain scoped logical
  references, not preview URLs; reconciliation marks missing/unverified originals
  without deleting them. A bounded in-memory derivative cache protects active
  leases and reclaims only released/expired entries. Local Code scratch copies
  have a signed, account-bound lease journal recorded before staging; a terminal
  receipt or confirmed pre-execution failure releases it. Reconciliation can
  recover released scratch copies with matching hashes, never unknown, pending,
  unsigned, changed or other-account resources. Original sources remain intact.
  Reconciliation is deliberately bounded and runs on the next Local Code run.
- **Attachment context virtualization:** current explicit attachments are
  hydrated; prior attachments are represented by logical metadata and hydrated
  only when the current prompt names their exact filename or resource ID,
  within a three-resource/40 MiB historical budget. Conversion proceeds
  sequentially; text excerpts can reuse verified derivative leases. Explicit
  attachment reads can request bounded byte ranges via native or version-pinned
  hosted reads. Legacy/browser originals use verified full-read fallback.
  This is attachment-context virtualization, not semantic indexing of every
  domain, conversation compaction or arbitrary access-grant inference.
- **Transfer parity:** the existing authenticated filesystem.write operation
  now carries a private verified binary source for the agentsamd adapter.
  Approval binds account, destination, attachment ID, digest, size and version;
  every retry reauthorizes/revalidates the source. The selected local, remote or
  sandbox connection negotiates binary creation, streams the original directly
  to the daemon and verifies its no-overwrite receipt. No Base64/alternate-lane
  fallback is permitted after an attempted transfer. Missing capability,
  unversioned legacy attachment or unsupported adapter fails explicitly.
  Interruption retries restart the stream on the same destination; daemon
  publication is idempotent. Persistent upload byte-offset resume is not
  implemented. Existing composer size and provider limits still apply.

Validation: 124 focused JS tests passed (including actual Worker authorization
and viewer tests, draft/cache/reconciliation, context selection, and simulated
24 MiB streamed transfers across all three lanes with lost-receipt retry).
Strict TypeScript checks passed for the new resource helpers and lease journal.
Six isolated Rust tests passed against the real native content modules with
cached dependencies. The prior Go binary endpoint was verified using a real
36 MiB local loopback test; this wave does not change that endpoint. Full Tauri
build and packaged desktop verification still require uncached dependencies and
more disk headroom. Live remote and sandbox transfer acceptance remains gated
on an reachable registered VM and sandbox. No production deployment, database
migration, external drive move, or package publication was performed.

The prior PR dependency-health check reported an incomplete advisory lookup
for internmap@2.0.3, not a reported vulnerability; the CI gate stays enabled.
