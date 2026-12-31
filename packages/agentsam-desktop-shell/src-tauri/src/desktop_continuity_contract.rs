//! Explicit, no-copy continuity of native AgentSam state across macOS bundle IDs.
//! OS WebKit, preferences, Keychain, caches and workspace handoffs remain scoped
//! to their original owners. No data store is opened by this startup guard.

use std::{
    fs,
    path::{Path, PathBuf},
};

pub(crate) const CURRENT: &str = "com.inneranimalmedia.agentsam";
const LEGACY: &str = "com.inneranimalmedia.local-studio";
const MARKER: &str = ".com.inneranimalmedia.agentsam.bundle-continuity.json";
const SCHEMA: &str = "agentsam.desktop.bundle-continuity.v1";

#[derive(serde::Deserialize)]
struct RootIdentity {
    device: String,
    inode: String,
}
#[derive(serde::Deserialize)]
struct Receipt {
    schema: String,
    current_bundle_id: String,
    legacy_bundle_id: String,
    mode: String,
    legacy_root: Option<RootIdentity>,
    os_reauthentication_acknowledged: bool,
}

fn metadata(path: &Path) -> Result<Option<fs::Metadata>, &'static str> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => Err("desktop-continuity-unsafe-root"),
        Ok(meta) => Ok(Some(meta)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("desktop-continuity-unreadable-root"),
    }
}
fn directory(path: &Path) -> Result<Option<fs::Metadata>, &'static str> {
    match metadata(path)? {
        Some(meta) if !meta.is_dir() => Err("desktop-continuity-unsafe-root"),
        other => Ok(other),
    }
}
fn durable(root: &Path) -> Result<bool, &'static str> {
    if directory(root)?.is_none() {
        return Ok(false);
    }
    for entry in fs::read_dir(root).map_err(|_| "desktop-continuity-unreadable-root")? {
        let entry = entry.map_err(|_| "desktop-continuity-unreadable-root")?;
        let kind = entry
            .file_type()
            .map_err(|_| "desktop-continuity-unreadable-root")?;
        if entry.file_name() != "handoffs" || !kind.is_dir() {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Validate only the known native owner locations; never enumerate their contents.
fn validate_owner_paths(root: &Path) -> Result<(), &'static str> {
    if directory(root)?.is_none() {
        return Ok(());
    }
    for (relative, is_file) in [
        (".agentsam/content-library", false),
        (".agentsam/content-grants.json", true),
        ("cad/projects", false),
        ("cad/artifacts", false),
        ("identity.sqlite", true),
        ("identity.sqlite-wal", true),
        ("identity.sqlite-shm", true),
        ("browser/chrome-profile", false),
        ("handoffs", false),
    ] {
        let components: Vec<_> = relative.split('/').collect();
        let mut path = root.to_path_buf();
        for (index, segment) in components.iter().enumerate() {
            path.push(segment);
            let Some(meta) = metadata(&path)? else {
                break;
            };
            let expected_file = is_file && index + 1 == components.len();
            if (expected_file && !meta.is_file()) || (!expected_file && !meta.is_dir()) {
                return Err("desktop-continuity-unsafe-root");
            }
        }
    }
    Ok(())
}
fn legacy_os_data(home: &Path) -> Result<bool, &'static str> {
    let library = home.join("Library");
    let webkit = library.join("WebKit");
    let preferences = library.join("Preferences");
    directory(&webkit)?;
    directory(&preferences)?;
    let legacy_webkit = directory(&webkit.join(LEGACY))?.is_some();
    let legacy_prefs = match metadata(&preferences.join(format!("{LEGACY}.plist")))? {
        Some(meta) if !meta.is_file() => return Err("desktop-continuity-unsafe-root"),
        Some(_) => true,
        None => false,
    };
    Ok(legacy_webkit || legacy_prefs)
}

// Deliberately independent of arbitrary configuration paths and account IDs.
// This is the same fixed marker/metadata contract used by the SDK CLI.
#[cfg(unix)]
pub(crate) fn select_native_root(home: &Path) -> Result<(PathBuf, bool), &'static str> {
    use std::os::unix::fs::MetadataExt;
    let home_meta = directory(home)?.ok_or("desktop-continuity-home-unavailable")?;
    let library = home.join("Library");
    directory(&library)?;
    let parent = library.join("Application Support");
    directory(&parent)?;
    let legacy = parent.join(LEGACY);
    let current = parent.join(CURRENT);
    validate_owner_paths(&legacy)?;
    validate_owner_paths(&current)?;
    let legacy_durable = durable(&legacy)?;
    let current_durable = durable(&current)?;
    let legacy_os = legacy_os_data(home)?;
    let marker = parent.join(MARKER);
    let Some(meta) = metadata(&marker)? else {
        if legacy_durable || legacy_os {
            return Err("desktop-continuity-preparation-required");
        }
        return Ok((current, false));
    };
    if !meta.is_file()
        || meta.len() > 2048
        || meta.mode() & 0o077 != 0
        || meta.uid() != home_meta.uid()
        || meta.nlink() != 1
    {
        return Err("desktop-continuity-marker-invalid");
    }
    // The only file read is the bounded, user-authorized continuity receipt.
    use std::io::Read;
    let file = fs::File::open(&marker).map_err(|_| "desktop-continuity-marker-invalid")?;
    let opened = file
        .metadata()
        .map_err(|_| "desktop-continuity-marker-invalid")?;
    if opened.dev() != meta.dev()
        || opened.ino() != meta.ino()
        || !opened.is_file()
        || opened.len() > 2048
        || opened.uid() != meta.uid()
        || opened.mode() & 0o077 != 0
        || opened.nlink() != 1
    {
        return Err("desktop-continuity-marker-invalid");
    }
    let mut raw = Vec::new();
    file.take(2049)
        .read_to_end(&mut raw)
        .map_err(|_| "desktop-continuity-marker-invalid")?;
    if raw.len() > 2048 {
        return Err("desktop-continuity-marker-invalid");
    }
    let receipt: Receipt =
        serde_json::from_slice(&raw).map_err(|_| "desktop-continuity-marker-invalid")?;
    if receipt.schema != SCHEMA
        || receipt.current_bundle_id != CURRENT
        || receipt.legacy_bundle_id != LEGACY
        || !receipt.os_reauthentication_acknowledged
    {
        return Err("desktop-continuity-marker-invalid");
    }
    match receipt.mode.as_str() {
        "retain_legacy" => {
            if current_durable {
                return Err("desktop-continuity-conflicting-current-state");
            }
            let meta = directory(&legacy)?.ok_or("desktop-continuity-legacy-root-missing")?;
            let expected = receipt
                .legacy_root
                .ok_or("desktop-continuity-marker-invalid")?;
            if expected.device != meta.dev().to_string() || expected.inode != meta.ino().to_string()
            {
                return Err("desktop-continuity-marker-invalid");
            }
            Ok((legacy, true))
        }
        "fresh_native" if !legacy_durable && receipt.legacy_root.is_none() => Ok((current, false)),
        _ => Err("desktop-continuity-conflicting-state"),
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let home = std::env::temp_dir().join(format!(
                "agentsam-continuity-{}-{}",
                std::process::id(),
                rand::random::<u64>()
            ));
            fs::create_dir_all(home.join("Library/Application Support")).unwrap();
            Self(home)
        }
        fn parent(&self) -> PathBuf {
            self.0.join("Library/Application Support")
        }
        fn legacy(&self) -> PathBuf {
            self.parent().join(LEGACY)
        }
        fn current(&self) -> PathBuf {
            self.parent().join(CURRENT)
        }
        fn prepare(&self) {
            let root = fs::metadata(self.legacy()).unwrap();
            let marker = serde_json::json!({"schema": SCHEMA, "current_bundle_id": CURRENT, "legacy_bundle_id": LEGACY,
                "mode":"retain_legacy", "legacy_root": {"device":root.dev().to_string(), "inode":root.ino().to_string()},
                "os_reauthentication_acknowledged":true});
            fs::write(self.parent().join(MARKER), marker.to_string()).unwrap();
            fs::set_permissions(
                self.parent().join(MARKER),
                fs::Permissions::from_mode(0o600),
            )
            .unwrap();
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    #[test]
    fn clean_install_selects_current_root_and_never_creates_data() {
        let f = Fixture::new();
        assert_eq!(select_native_root(&f.0), Ok((f.current(), false)));
        assert!(!f.current().exists());
    }
    #[test]
    fn legacy_root_requires_explicit_preparation_and_is_not_copied() {
        let f = Fixture::new();
        fs::create_dir_all(f.legacy()).unwrap();
        fs::write(f.legacy().join("synthetic.db"), "unchanged").unwrap();
        assert_eq!(
            select_native_root(&f.0),
            Err("desktop-continuity-preparation-required")
        );
        f.prepare();
        assert_eq!(select_native_root(&f.0), Ok((f.legacy(), true)));
        assert!(!f.current().exists());
        fs::create_dir_all(f.current().join("handoffs")).unwrap();
        assert_eq!(select_native_root(&f.0), Ok((f.legacy(), true)));
        fs::write(f.current().join("unrelated-data"), "preserve").unwrap();
        assert_eq!(
            select_native_root(&f.0),
            Err("desktop-continuity-conflicting-current-state")
        );
    }
    #[test]
    fn replaced_root_and_unsafe_marker_fail_closed() {
        let f = Fixture::new();
        fs::create_dir_all(f.legacy()).unwrap();
        fs::write(f.legacy().join("synthetic.db"), "unchanged").unwrap();
        f.prepare();
        fs::rename(f.legacy(), f.parent().join("backup")).unwrap();
        fs::create_dir_all(f.legacy()).unwrap();
        assert_eq!(
            select_native_root(&f.0),
            Err("desktop-continuity-marker-invalid")
        );
        fs::set_permissions(f.parent().join(MARKER), fs::Permissions::from_mode(0o644)).unwrap();
        assert_eq!(
            select_native_root(&f.0),
            Err("desktop-continuity-marker-invalid")
        );
    }
    #[test]
    fn legacy_os_data_without_native_data_requires_acknowledgment() {
        let f = Fixture::new();
        fs::create_dir_all(f.0.join("Library/WebKit").join(LEGACY)).unwrap();
        assert_eq!(
            select_native_root(&f.0),
            Err("desktop-continuity-preparation-required")
        );
    }
}
