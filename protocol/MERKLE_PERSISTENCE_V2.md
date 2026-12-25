# AgentSam Merkle Persistence v2

Persistence is a host concern layered on top of the portable Merkle protocol. Version 2 hard-cuts persisted ownership to `account_id + repository_id` and removes user/workspace/tenant ownership aliases.

## Authority split

```text
root_hash       = filesystem/content authority
metadata_root   = semantic/index authority
policy_hash     = capture-scope authority
account_id      = authenticated ownership authority
repository_id   = canonical repository-registry identity
```

A checkout path, workspace, or user identity must never become `repository_id`. For registered Git repositories, the SDK may derive the canonical provider identity directly from the Git remote (for example `github:owner/repo`), matching the `code_repositories.id` convention; local repositories may fall back to the committed project manifest.

The optional searchable index table remains `agentsam_fs_merkle_snapshots`. Full manifests may be stored under the provider-neutral object prefix `agentsam_fs_merkle_snapshots/`.

Typical keys are:

```text
agentsam_fs_merkle_snapshots/<account_id>/<repository_id>/<snapshot_id>.json
```

The hosting application chooses physical storage and database bindings. The SDK never owns cloud credentials and never invents account or repository authority.

## CLI publication

```sh
agentsam login
agentsam merkle snapshot . --semantic --out .agentsam/merkle.json
agentsam merkle persist .agentsam/merkle.json \
  --storage-account "$ACCOUNT_ID" \
  --wrangler-config path/to/wrangler.toml \
  --capture-kind deploy \
  --deployment-id "$DEPLOYMENT_ID"
```

The CLI verifies `account_id` from live authenticated AgentSam account context and resolves `repository_id` from Git/provider identity, with the committed project manifest as fallback for local repositories. Programmatic hosts still pass authenticated `account_id + repository_id` directly to `buildMerklePersistencePlan`. For non-deploy captures, execution provenance remains required through a connection or runtime lease. `--dry-run` emits the exact storage/index plan without writes; `--r2-only` uploads the manifest without a D1 index write.

Version 1 used `owner_user_id` / `repo_id` and is superseded for current company persistence.

## Local checkpoint and remote authority

Snapshot capture is local even with connection/lease provenance. Only an explicit
`persist` command or `snapshot --persist` can publish. No inherited Wrangler
config is accepted. Pass `--storage-account <verified-account-id>` and
`--wrangler-config <absolute-file>`. Live SDK account context must match the
selected account. The explicit host/operator path also requires a machine-local,
mode-0600 `~/.agentsam/merkle/storage.json` allowlist (example placeholders):

```json
{"schema":"agentsam.merkle.storage.v1","destinations":[{"account_id":"YOUR_ACCOUNT_ID","config_path":"/absolute/customer/wrangler.jsonc","environment":null,"storage_bucket":"CUSTOMER_BUCKET","database_name":"CUSTOMER_DB"}]}
```

A customer must use their own authorized Cloudflare credentials and storage.
This is not a hosted ingestion API or proof of managed storage entitlement.
An explicit Wrangler environment never falls back to the base bindings.

For autonomous capture, an operator can create mode-0600
`.agentsam/merkle/autonomous.json` in this checkout:
```json
{"schema":"agentsam.merkle.autonomous.v1","enabled":true,"account_id":"YOUR_ACCOUNT_ID"}
```
The existing session-end hooks then make bounded local filesystem checkpoints in
the ignored `.agentsam/merkle/checkpoints/<account-namespace>/` directory. The
configured account is only a local namespace, not a verified remote identity.
No D1 or R2 write is made by this hook. The hook reports the content/policy roots,
not a CI result. The default capacity is 20 manifests per local account namespace;
set `max_checkpoints` between 1 and 1000 to change it. At capacity the hook stops
capturing; it never automatically deletes existing evidence.

New remote snapshot IDs bind the account, repository, exact manifest, provenance,
parent and destination. D1 retries do not mutate existing snapshots. Parent
references must be ready and have matching account and repository reference.
The bytes uploaded are the validated canonical manifest bytes and their SHA-256
is the indexed manifest hash. A failed or uncertain index write leaves the object
for reconciliation rather than deleting data that may already be referenced.
Git observed at publication is not evidence of the Git state at capture.
