//! Verified publication into the existing, caller-selected app library.
//! No volume discovery, migration, cloud fallback, or source deletion.
use rand::{distributions::Alphanumeric, Rng};
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

pub(super) struct OriginalReceipt {
    pub path: PathBuf,
    pub bytes: u64,
    pub sha256: String,
}

struct StagingDir(PathBuf);
impl Drop for StagingDir {
    fn drop(&mut self) {
        // Only our private operation directory, never user originals.
        let _ = fs::remove_file(self.0.join("original"));
        let _ = fs::remove_dir(&self.0);
    }
}

fn staging_dir(dir: &Path) -> Result<StagingDir, String> {
    let suffix: String = rand::thread_rng()
        .sample_iter(&Alphanumeric)
        .take(24)
        .map(char::from)
        .collect();
    let path = dir.join(format!(".agentsam-import-{suffix}"));
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder
        .create(&path)
        .map_err(|e| format!("import_stage:{e}"))?;
    Ok(StagingDir(path))
}

fn read_digest(mut reader: impl Read) -> io::Result<(u64, String)> {
    let mut sha = Sha256::new();
    let mut bytes = 0u64;
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = reader.read(&mut buf)?;
        if n == 0 {
            break;
        }
        bytes += n as u64;
        sha.update(&buf[..n]);
    }
    Ok((bytes, format!("{:x}", sha.finalize())))
}

/// Probe only the already-selected destination; never enumerate or choose drives.
#[cfg(unix)]
fn available_bytes(dir: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    let path = std::ffi::CString::new(dir.as_os_str().as_bytes()).ok()?;
    let mut stat = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    // SAFETY: path is NUL-terminated and stat points to writable storage.
    // The OS initializes stat on a successful call.
    if unsafe { libc::statvfs(path.as_ptr(), stat.as_mut_ptr()) } != 0 {
        return None;
    }
    let stat = unsafe { stat.assume_init() };
    Some((stat.f_bavail as u64).saturating_mul(stat.f_frsize as u64))
}

#[cfg(not(unix))]
fn available_bytes(_dir: &Path) -> Option<u64> {
    None
}

fn check_capacity(expected: u64, available: Option<u64>) -> Result<(), String> {
    if available.is_some_and(|bytes| bytes < expected) {
        return Err("original_destination_insufficient_space".into());
    }
    Ok(())
}

/// Atomic no-overwrite publication using an adjacent private staged file.
/// A filesystem lacking this atomic primitive returns an error. Never
/// silently switch volumes, replace a file, or use a non-atomic fallback.
pub(super) fn publish_original(
    dir: &Path,
    name: &str,
    mut reader: impl Read,
    expected_size: u64,
    validate_source: impl FnOnce() -> Result<(), String>,
) -> Result<OriginalReceipt, String> {
    let name = name.replace(['/', '\\'], "_");
    if name.is_empty() || name == "." || name == ".." || name.contains('\0') {
        return Err("invalid_original_name".into());
    }
    #[cfg(windows)]
    if name.contains(':') {
        return Err("invalid_original_name".into());
    }
    // An estimate is not a reservation; subsequent write/sync failures still
    // fail the transaction. Unknown capacity never changes the destination.
    check_capacity(expected_size, available_bytes(dir))?;
    let stage = staging_dir(dir)?;
    let staged = stage.0.join("original");
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut out = options
        .open(&staged)
        .map_err(|e| format!("import_create:{e}"))?;
    let mut sha = Sha256::new();
    let mut bytes = 0u64;
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = reader
            .read(&mut buf)
            .map_err(|e| format!("import_read:{e}"))?;
        if n == 0 {
            break;
        }
        bytes = bytes
            .checked_add(n as u64)
            .ok_or("original_size_overflow")?;
        if bytes > expected_size {
            return Err("original_size_changed".into());
        }
        out.write_all(&buf[..n])
            .map_err(|e| format!("import_write:{e}"))?;
        sha.update(&buf[..n]);
    }
    if bytes != expected_size {
        return Err("original_size_changed".into());
    }
    validate_source()?;
    out.sync_all().map_err(|e| format!("import_sync:{e}"))?;
    drop(out);
    let expected_hash = format!("{:x}", sha.finalize());
    let (actual_size, actual_hash) =
        read_digest(File::open(&staged).map_err(|e| format!("import_verify:{e}"))?)
            .map_err(|e| format!("import_verify:{e}"))?;
    if actual_size != bytes || actual_hash != expected_hash {
        return Err("original_verification_failed".into());
    }
    let stem = Path::new(&name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("file");
    let ext = Path::new(&name)
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| format!(".{s}"))
        .unwrap_or_default();
    for i in 0..10_000 {
        let dest = dir.join(if i == 0 {
            name.clone()
        } else {
            format!("{stem}-{i}{ext}")
        });
        match fs::hard_link(&staged, &dest) {
            Ok(()) => {
                return Ok(OriginalReceipt {
                    path: dest,
                    bytes,
                    sha256: actual_hash,
                })
            }
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("import_atomic_publish:{e}")),
        }
    }
    Err("unique_dest_exhausted".into())
}

pub(super) fn copy_original(
    dir: &Path,
    name: &str,
    source: &Path,
) -> Result<OriginalReceipt, String> {
    let file = File::open(source).map_err(|e| format!("import_open:{e}"))?;
    let before = file.metadata().map_err(|e| format!("import_stat:{e}"))?;
    if !before.is_file() {
        return Err("import_requires_file".into());
    }
    let mtime = before.modified().map_err(|e| format!("import_stat:{e}"))?;
    publish_original(dir, name, &file, before.len(), || {
        let after = file.metadata().map_err(|e| format!("import_stat:{e}"))?;
        if after.len() != before.len()
            || after.modified().map_err(|e| format!("import_stat:{e}"))? != mtime
        {
            return Err("original_changed_during_import".into());
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let suffix: String = rand::thread_rng()
                .sample_iter(&Alphanumeric)
                .take(24)
                .map(char::from)
                .collect();
            let path = std::env::temp_dir().join(format!("agentsam-original-test-{suffix}"));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    #[test]
    fn capacity_admission_does_not_select_a_destination() {
        assert!(check_capacity(10, Some(9)).is_err());
        assert!(check_capacity(10, Some(10)).is_ok());
        assert!(check_capacity(10, None).is_ok());
        #[cfg(unix)]
        {
            let fixture = Fixture::new();
            assert!(available_bytes(&fixture.0).is_some());
        }
    }
    #[test]
    fn simultaneous_imports_never_overwrite_each_other() {
        let fixture = Fixture::new();
        let dir = &fixture.0;
        std::thread::scope(|scope| {
            let first =
                scope.spawn(|| publish_original(dir, "same", &b"a"[..], 1, || Ok(())).unwrap());
            let second =
                scope.spawn(|| publish_original(dir, "same", &b"b"[..], 1, || Ok(())).unwrap());
            let a = first.join().unwrap();
            let b = second.join().unwrap();
            assert_ne!(a.path, b.path);
            assert_eq!(fs::read(a.path).unwrap(), b"a");
            assert_eq!(fs::read(b.path).unwrap(), b"b");
        });
        assert_eq!(fs::read_dir(dir).unwrap().count(), 2);
    }
    #[test]
    fn collision_keeps_existing_original_and_reports_verified_receipt() {
        let fixture = Fixture::new();
        let dir = &fixture.0;
        fs::write(dir.join("drawing.bin"), b"keep").unwrap();
        let data = vec![0xab; 2 * 1024 * 1024 + 17];
        let receipt =
            publish_original(dir, "drawing.bin", &data[..], data.len() as u64, || Ok(())).unwrap();
        assert_eq!(receipt.path, dir.join("drawing-1.bin"));
        assert_eq!(receipt.sha256, format!("{:x}", Sha256::digest(&data)));
        assert_eq!(receipt.bytes, data.len() as u64);
        assert_eq!(fs::read(&receipt.path).unwrap(), data);
        assert_eq!(fs::read(dir.join("drawing.bin")).unwrap(), b"keep");
        assert_eq!(fs::read_dir(dir).unwrap().count(), 2);
    }
    #[test]
    fn size_or_source_validation_failure_leaves_nothing_published() {
        let fixture = Fixture::new();
        let dir = &fixture.0;
        for expected in [1, 4] {
            assert!(publish_original(dir, "a", &b"abc"[..], expected, || Ok(())).is_err());
        }
        assert!(publish_original(dir, "a", &b"abc"[..], 3, || Err("changed".into())).is_err());
        assert!(publish_original(dir, "..", &b"abc"[..], 3, || Ok(())).is_err());
        assert_eq!(fs::read_dir(dir).unwrap().count(), 0);
    }
    #[test]
    fn copying_a_selected_file_does_not_move_or_modify_source() {
        let fixture = Fixture::new();
        let dir = &fixture.0;
        let source = dir.join("source");
        fs::write(&source, b"selected file").unwrap();
        let receipt = copy_original(dir, "copy", &source).unwrap();
        assert_eq!(fs::read(source).unwrap(), b"selected file");
        assert_eq!(fs::read(receipt.path).unwrap(), b"selected file");
    }
}
