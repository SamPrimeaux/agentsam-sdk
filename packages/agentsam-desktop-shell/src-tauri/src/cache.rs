//! Delete Local Cache: disposable cache only, never user data.
//!
//! Safety contract (see `docs/native-menu-matrix.md`, "Delete Local Cache"):
//! the ONLY tree this module may empty is Tauri's `app_cache_dir()` for this
//! app's own bundle identifier, and only after every guard below passes.
//! Anything unexpected is a refusal, not a best-effort delete:
//!
//! - the path is absolute, has no `..`, and its final component is exactly
//!   the runtime bundle identifier (never a home, data, or project folder);
//! - it does not overlap (equal, ancestor, or descendant) any protected tree:
//!   app data, app config, app local data, or app log dirs. This matters on
//!   Windows, where Tauri resolves `app_cache_dir()` and
//!   `app_local_data_dir()` to the SAME `%LOCALAPPDATA%\<identifier>` folder
//!   that also holds webview website data — there, deletion is refused
//!   outright instead of wiping sessions/local storage;
//! - when it exists it is a real directory, not a symlink, and its canonical
//!   location is still inside the user's home directory (a symlinked cache
//!   parent pointing elsewhere is refused, never followed);
//! - deletion empties the cache root but keeps the root itself, and never
//!   follows symlinks inside it: a link is removed, its target is untouched.
//!
//! Projects, files, sessions, credentials (OS keychain), settings, identity
//! data, CAD projects/artifacts, the embedded-browser profile, and webview
//! website data (localStorage / IndexedDB offline outbox) all live outside
//! `app_cache_dir()` (audited in the menu matrix) and must stay that way.
//! Future developers: do not add paths here. A new deletable location needs
//! proof it is disposable cache, a protected-tree audit, and tests like the
//! ones below proving sentinel user data survives.
use std::path::{Component, Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CacheDeleteReport {
    /// Files, links, and directories removed from inside the cache root.
    pub removed_entries: usize,
}

/// Locations that must never be deleted, supplied by the caller from Tauri's
/// path resolver so this module stays testable without an `AppHandle`.
#[derive(Debug, Clone, Default)]
pub struct ProtectedPaths {
    /// Trees that must not overlap the cache dir in either direction
    /// (app data / config / local data / log dirs).
    pub trees: Vec<PathBuf>,
    /// The user's home dir. The cache legitimately lives inside it, so home
    /// is a container check instead: the canonical cache dir must be a
    /// strict descendant of home, never home itself or an ancestor of it.
    pub home: Option<PathBuf>,
}

fn refuse(reason: &str, path: &Path) -> String {
    format!("cache_delete_refused:{reason}:{}", path.display())
}

fn normal_components(path: &Path) -> Option<Vec<String>> {
    let mut parts = Vec::new();
    for component in path.components() {
        match component {
            Component::Normal(part) => parts.push(part.to_string_lossy().into_owned()),
            Component::RootDir | Component::Prefix(_) | Component::CurDir => {}
            Component::ParentDir => return None,
        }
    }
    Some(parts)
}

/// True when `a` equals, contains, or is contained by `b` (component-wise,
/// never string-prefix, so `…/app-cache-evil` does not match `…/app-cache`).
fn overlaps(a: &Path, b: &Path) -> bool {
    a == b || a.starts_with(b) || b.starts_with(a)
}

/// Canonical form when the path exists; otherwise canonical parent + name,
/// so a not-yet-created protected tree still compares correctly against a
/// symlinked cache parent.
fn canonical_or_parent(path: &Path) -> Option<PathBuf> {
    if let Ok(canonical) = path.canonicalize() {
        return Some(canonical);
    }
    let parent = path.parent()?;
    let name = path.file_name()?;
    parent.canonicalize().ok().map(|p| p.join(name))
}

fn validate_shape(cache_dir: &Path, identifier: &str) -> Result<(), String> {
    if identifier.is_empty()
        || identifier == "."
        || identifier == ".."
        || !identifier
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
    {
        return Err(refuse("invalid_identifier", cache_dir));
    }
    if !cache_dir.is_absolute() {
        return Err(refuse("not_absolute", cache_dir));
    }
    // No `..` anywhere, and enough depth that this cannot be `/<id>` or
    // `/home/<id>`: real cache dirs are `<home>/Library/Caches/<id>` (macOS),
    // `<home>/.cache/<id>` (Linux), `%LOCALAPPDATA%\<id>` (Windows).
    let parts =
        normal_components(cache_dir).ok_or_else(|| refuse("parent_component", cache_dir))?;
    if parts.len() < 3 {
        return Err(refuse("too_shallow", cache_dir));
    }
    if cache_dir
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        != Some(identifier.to_owned())
    {
        return Err(refuse("identifier_mismatch", cache_dir));
    }
    Ok(())
}

fn validate_protected(cache_dir: &Path, protected: &ProtectedPaths) -> Result<(), String> {
    let canonical_cache = canonical_or_parent(cache_dir);
    for tree in &protected.trees {
        if overlaps(cache_dir, tree) {
            return Err(refuse("overlaps_protected", cache_dir));
        }
        if let (Some(cache), Some(tree)) = (&canonical_cache, canonical_or_parent(tree)) {
            if overlaps(cache, &tree) {
                return Err(refuse("overlaps_protected", cache_dir));
            }
        }
    }
    if let Some(home) = &protected.home {
        if cache_dir == home || home.starts_with(cache_dir) {
            return Err(refuse("is_home_or_ancestor", cache_dir));
        }
        // Only meaningful once the dir exists; a missing cache is a no-op.
        if cache_dir.exists() {
            if let (Some(cache), Some(home)) = (&canonical_cache, canonical_or_parent(home)) {
                if cache == &home || !cache.starts_with(&home) {
                    return Err(refuse("outside_home", cache_dir));
                }
            }
        }
    }
    Ok(())
}

/// Remove one entry without ever following a symlink: links and files are
/// unlinked, real directories are emptied depth-first then removed.
/// Sibling failures are collected so one locked file cannot strand the rest
/// of the cache, and the caller still hears that deletion was partial.
fn remove_entry(path: &Path, removed: &mut usize, errors: &mut Vec<String>) {
    let metadata = match std::fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return,
        Err(error) => {
            errors.push(format!("{}: {error}", path.display()));
            return;
        }
    };
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        match std::fs::remove_file(path) {
            Ok(()) => *removed += 1,
            Err(error) => errors.push(format!("{}: {error}", path.display())),
        }
        return;
    }
    match std::fs::read_dir(path) {
        Ok(entries) => {
            for entry in entries {
                match entry {
                    Ok(entry) => remove_entry(&entry.path(), removed, errors),
                    Err(error) => errors.push(format!("{}: {error}", path.display())),
                }
            }
        }
        Err(error) => {
            errors.push(format!("{}: {error}", path.display()));
            return;
        }
    }
    match std::fs::remove_dir(path) {
        Ok(()) => *removed += 1,
        Err(error) => errors.push(format!("{}: {error}", path.display())),
    }
}

/// Empty this app's disposable cache directory. The root itself is kept so
/// the running app and webview keep a valid cache location. A missing cache
/// dir is success (nothing to delete). Every guard failure is an `Err` and
/// deletes nothing.
pub fn delete_disposable_cache(
    cache_dir: &Path,
    identifier: &str,
    protected: &ProtectedPaths,
) -> Result<CacheDeleteReport, String> {
    validate_shape(cache_dir, identifier)?;
    validate_protected(cache_dir, protected)?;

    let metadata = match std::fs::symlink_metadata(cache_dir) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(CacheDeleteReport { removed_entries: 0 });
        }
        Err(error) => return Err(format!("cache_delete_failed:{error}")),
    };
    if metadata.file_type().is_symlink() {
        return Err(refuse("cache_root_is_symlink", cache_dir));
    }
    if !metadata.is_dir() {
        return Err(refuse("cache_root_not_directory", cache_dir));
    }

    let mut removed = 0usize;
    let mut errors = Vec::new();
    let entries =
        std::fs::read_dir(cache_dir).map_err(|error| format!("cache_delete_failed:{error}"))?;
    for entry in entries {
        match entry {
            Ok(entry) => remove_entry(&entry.path(), &mut removed, &mut errors),
            Err(error) => errors.push(error.to_string()),
        }
    }
    if errors.is_empty() {
        Ok(CacheDeleteReport {
            removed_entries: removed,
        })
    } else {
        Err(format!(
            "cache_delete_partial:{removed}_entries_removed:{}",
            errors.join("; ")
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    const ID: &str = "com.inneranimalmedia.local-studio";
    static NEXT: AtomicUsize = AtomicUsize::new(0);

    /// Fixture mirroring the macOS layout:
    ///   <home>/Library/Caches/<id>/…        disposable cache
    ///   <home>/Library/Application Support/<id>/…  protected app data
    ///   <home>/Documents/project/…          user project files
    struct Fixture {
        root: PathBuf,
        home: PathBuf,
        cache: PathBuf,
        app_data: PathBuf,
        project: PathBuf,
    }

    impl Fixture {
        fn new(name: &str) -> Self {
            let root = std::env::temp_dir().join(format!(
                "agentsam-cache-test-{}-{}-{name}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            let home = root.join("home").join("sam");
            let cache = home.join("Library").join("Caches").join(ID);
            let app_data = home.join("Library").join("Application Support").join(ID);
            let project = home.join("Documents").join("project");
            for dir in [&cache, &app_data, &project] {
                std::fs::create_dir_all(dir).unwrap();
            }
            // Sentinel user data that must survive every test.
            std::fs::write(app_data.join("identity.sqlite"), "session").unwrap();
            std::fs::write(app_data.join("credentials.json"), "secret").unwrap();
            std::fs::write(project.join("main.rs"), "user file").unwrap();
            Self {
                root,
                home,
                cache,
                app_data,
                project,
            }
        }

        fn protected(&self) -> ProtectedPaths {
            ProtectedPaths {
                trees: vec![self.app_data.clone()],
                home: Some(self.home.clone()),
            }
        }

        fn assert_user_data_intact(&self) {
            assert_eq!(
                std::fs::read_to_string(self.app_data.join("identity.sqlite")).unwrap(),
                "session"
            );
            assert_eq!(
                std::fs::read_to_string(self.app_data.join("credentials.json")).unwrap(),
                "secret"
            );
            assert_eq!(
                std::fs::read_to_string(self.project.join("main.rs")).unwrap(),
                "user file"
            );
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn empties_cache_contents_and_keeps_root_and_user_data() {
        let fx = Fixture::new("happy");
        std::fs::create_dir_all(fx.cache.join("WebKit").join("CacheStorage")).unwrap();
        std::fs::write(
            fx.cache.join("WebKit").join("CacheStorage").join("blob"),
            "x",
        )
        .unwrap();
        std::fs::write(fx.cache.join("http-cache.bin"), "x").unwrap();

        let report = delete_disposable_cache(&fx.cache, ID, &fx.protected()).unwrap();

        assert_eq!(report.removed_entries, 4);
        assert!(fx.cache.is_dir(), "cache root is kept for the running app");
        assert_eq!(std::fs::read_dir(&fx.cache).unwrap().count(), 0);
        fx.assert_user_data_intact();
    }

    #[test]
    fn missing_cache_dir_is_a_no_op_success() {
        let fx = Fixture::new("missing");
        std::fs::remove_dir_all(&fx.cache).unwrap();
        let report = delete_disposable_cache(&fx.cache, ID, &fx.protected()).unwrap();
        assert_eq!(report.removed_entries, 0);
        fx.assert_user_data_intact();
    }

    #[test]
    fn refuses_cache_equal_to_protected_local_data_windows_overlap() {
        // Windows: app_cache_dir() == app_local_data_dir(). Deleting would
        // wipe webview website data and sessions, so it must refuse.
        let fx = Fixture::new("windows-overlap");
        let local_data = fx.home.join("AppData").join("Local").join(ID);
        std::fs::create_dir_all(local_data.join("EBWebView")).unwrap();
        std::fs::write(
            local_data.join("EBWebView").join("Local Storage"),
            "session",
        )
        .unwrap();
        let protected = ProtectedPaths {
            trees: vec![fx.app_data.clone(), local_data.clone()],
            home: Some(fx.home.clone()),
        };

        let error = delete_disposable_cache(&local_data, ID, &protected).unwrap_err();

        assert!(error.contains("overlaps_protected"), "{error}");
        assert_eq!(
            std::fs::read_to_string(local_data.join("EBWebView").join("Local Storage")).unwrap(),
            "session"
        );
        fx.assert_user_data_intact();
    }

    #[test]
    fn refuses_cache_ancestor_or_descendant_of_protected_tree() {
        let fx = Fixture::new("ancestor");
        // Ancestor: a path that contains the protected tree.
        let ancestor = fx.home.join("Library").join("Application Support");
        let protected = ProtectedPaths {
            trees: vec![fx.app_data.clone()],
            home: Some(fx.home.clone()),
        };
        // Final component differs from the identifier, and it overlaps:
        // either guard alone must refuse before anything is touched.
        assert!(delete_disposable_cache(&ancestor, ID, &protected).is_err());
        // Descendant: identifier-shaped folder inside protected app data.
        let descendant = fx.app_data.join("nested").join(ID);
        std::fs::create_dir_all(&descendant).unwrap();
        std::fs::write(descendant.join("keep"), "x").unwrap();
        let error = delete_disposable_cache(&descendant, ID, &protected).unwrap_err();
        assert!(error.contains("overlaps_protected"), "{error}");
        assert!(descendant.join("keep").exists());
        fx.assert_user_data_intact();
    }

    #[test]
    fn refuses_identifier_mismatch_relative_and_shallow_paths() {
        let fx = Fixture::new("shape");
        for bad in [
            fx.home.clone(),
            fx.project.clone(),
            fx.home.join("Library").join("Caches"),
            PathBuf::from(format!("Library/Caches/{ID}")),
            PathBuf::from(format!("/{ID}")),
            fx.home.join("..").join(ID),
        ] {
            assert!(
                delete_disposable_cache(&bad, ID, &fx.protected()).is_err(),
                "must refuse {}",
                bad.display()
            );
        }
        assert!(delete_disposable_cache(&fx.cache, "", &fx.protected()).is_err());
        assert!(delete_disposable_cache(&fx.cache, "../evil", &fx.protected()).is_err());
        fx.assert_user_data_intact();
    }

    #[test]
    fn refuses_cache_root_that_is_a_file() {
        let fx = Fixture::new("file-root");
        std::fs::remove_dir_all(&fx.cache).unwrap();
        std::fs::write(&fx.cache, "not a dir").unwrap();
        let error = delete_disposable_cache(&fx.cache, ID, &fx.protected()).unwrap_err();
        assert!(error.contains("cache_root_not_directory"), "{error}");
        assert_eq!(std::fs::read_to_string(&fx.cache).unwrap(), "not a dir");
        fx.assert_user_data_intact();
    }

    #[cfg(unix)]
    #[test]
    fn refuses_symlinked_cache_root_and_never_touches_target() {
        let fx = Fixture::new("symlink-root");
        std::fs::remove_dir_all(&fx.cache).unwrap();
        std::os::unix::fs::symlink(&fx.app_data, &fx.cache).unwrap();

        let error = delete_disposable_cache(&fx.cache, ID, &fx.protected()).unwrap_err();

        assert!(error.contains("refused"), "{error}");
        assert!(fx
            .cache
            .symlink_metadata()
            .unwrap()
            .file_type()
            .is_symlink());
        fx.assert_user_data_intact();
    }

    #[cfg(unix)]
    #[test]
    fn removes_symlinks_inside_cache_without_following_them() {
        let fx = Fixture::new("symlink-child");
        std::os::unix::fs::symlink(&fx.app_data, fx.cache.join("linked-data")).unwrap();
        std::os::unix::fs::symlink(fx.project.join("main.rs"), fx.cache.join("linked-file"))
            .unwrap();
        std::fs::write(fx.cache.join("real-cache.bin"), "x").unwrap();

        let report = delete_disposable_cache(&fx.cache, ID, &fx.protected()).unwrap();

        assert_eq!(report.removed_entries, 3);
        assert_eq!(std::fs::read_dir(&fx.cache).unwrap().count(), 0);
        fx.assert_user_data_intact();
    }

    #[cfg(unix)]
    #[test]
    fn refuses_cache_redirected_outside_home_by_symlinked_parent() {
        let fx = Fixture::new("symlink-parent");
        let outside = fx.root.join("outside").join(ID);
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("keep"), "x").unwrap();
        let caches_parent = fx.home.join("Library").join("Caches");
        std::fs::remove_dir_all(&caches_parent).unwrap();
        std::os::unix::fs::symlink(fx.root.join("outside"), &caches_parent).unwrap();
        // cache path now resolves to <root>/outside/<id>, outside home.
        let error = delete_disposable_cache(&fx.cache, ID, &fx.protected()).unwrap_err();
        assert!(error.contains("outside_home"), "{error}");
        assert_eq!(std::fs::read_to_string(outside.join("keep")).unwrap(), "x");
        fx.assert_user_data_intact();
    }
}
