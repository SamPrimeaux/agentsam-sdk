# @inneranimalmedia/copro-storage

Account-scoped, local-first project and original-media persistence for CoPro/MovieMode.

## Local device storage

- BrowserIndexedDbProjectStore persists project documents outside localStorage.
- BrowserIndexedDbMediaStore stores original File/Blob bytes separately from the timeline document.
- BrowserOpfsMediaStore stores originals in the browser's origin-private local filesystem.
- FallbackMediaStore uses IndexedDB first and OPFS when IndexedDB is unavailable or runs out of quota.
- FallbackProjectStore mirrors project documents across durable local adapters.

MovieMode resolves the authenticated account namespace before opening local stores. Project and media databases are account-scoped, so two AgentSam users sharing one browser profile do not see each other's new local projects. The previous unscoped localStorage projects and media database are migrated once to the first account that claims that legacy data; the originals are retained.

The app requests persistent browser storage after a successful write. OPFS and IndexedDB live on the user's device; no cloud account is required for local-only users. After the first authenticated launch, the account namespace is cached for that browser tab session so an offline refresh can continue using the same device store; an unauthenticated 401/403 never falls back to another user's cached namespace.

## User-provisioned cloud storage

RemoteCoProProjectStore and RemoteCoProMediaStore use the authenticated Local Studio storage API. MirrorProjectStore and MirrorMediaStore always keep a local copy first, then sync to the user's selected default provider.

The Worker resolves the provider from user_storage_provider_preferences and verifies actual write access before using it:

- Google Drive: uses the user's connected Google account and the drive.file (or full drive) scope. If no folder is configured, it creates an AgentSam CoPro folder in that user's Drive.
- Cloudflare R2: uses the selected Cloudflare account and configured bucket/prefix. It requires R2 object read/write permission.
- Local / OPFS: used automatically when no remote provider is selected, or when the selected remote provider is disconnected or lacks permissions.
- A single enabled provider can be selected automatically. If multiple providers are enabled without one default, MovieMode asks for a default and keeps saving locally in the meantime.
- The Device Folder (File System Access API) target is not wired into MovieMode yet; selecting it currently falls back to persistent OPFS/IndexedDB and displays a notice.

A saved preference is not treated as proof of access. If the selected provider cannot be verified, MovieMode continues saving locally and displays the reason instead of silently pretending cloud sync succeeded.

Remote media uploads through the Worker are currently limited to 90 MiB per source file. Larger originals remain safely saved on the local device and show a cloud-sync warning; chunked cloud uploads are a follow-up item. The local source file is never discarded because a cloud upload failed. Transient failed uploads are marked pending and retried automatically (up to three per media-library refresh) after the provider reconnects. Files over the current cloud limit are marked as local-only and keep a visible warning instead of retrying forever.

## Project and media contract

Projects remain serializable copro.project.v1 documents. Original media bytes live in the media store and are referenced by stable asset IDs. list() returns metadata for remote assets; get()/loadMany() fetches bytes only when a project needs them. This avoids downloading every cloud video just to render the project gallery.

The package does not silently fall back to volatile memory when durable storage is unavailable. A storage failure is surfaced to the host so the user can resolve it before closing the project.
