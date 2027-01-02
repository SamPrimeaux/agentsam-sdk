//! Local opaque capabilities for explicitly selected originals. The existing
//! content-grants document owns them; neither paths nor storage selection are
//! exposed to the model. A replaced/missing original fails closed.
use rand::{distributions::Alphanumeric, Rng};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs::{self, File, Metadata, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

pub(super) const RANGE_LIMIT: u64 = 512 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
struct Fingerprint {
    bytes: u64,
    modified_ns: u128,
    device: u64,
    inode: u64,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub(super) struct NativeOriginal {
    pub id: String,
    pub account_id: String,
    pub name: String,
    path: PathBuf,
    fingerprint: Fingerprint,
    pub sha256: String,
}
impl NativeOriginal {
    pub fn bytes(&self) -> u64 {
        self.fingerprint.bytes
    }
}

fn random_suffix() -> String {
    rand::thread_rng()
        .sample_iter(&Alphanumeric)
        .take(32)
        .map(char::from)
        .collect()
}

#[cfg(unix)]
fn fingerprint(meta: &Metadata) -> Result<Fingerprint, String> {
    use std::os::unix::fs::MetadataExt;
    if !meta.is_file() {
        return Err("native_original_not_file".into());
    }
    let modified_ns = meta
        .modified()
        .map_err(|_| "native_original_stat")?
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| "native_original_stat")?
        .as_nanos();
    Ok(Fingerprint {
        bytes: meta.len(),
        modified_ns,
        device: meta.dev(),
        inode: meta.ino(),
    })
}
#[cfg(not(unix))]
fn fingerprint(_: &Metadata) -> Result<Fingerprint, String> {
    Err("native_original_identity_unsupported".into())
}

fn open_file(path: &Path) -> Result<File, String> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    options
        .open(path)
        .map_err(|_| "native_original_unavailable".into())
}

pub(super) fn capture(account_id: &str, selected: &Path) -> Result<NativeOriginal, String> {
    if account_id.trim().is_empty() {
        return Err("native_original_account_required".into());
    }
    let path = selected
        .canonicalize()
        .map_err(|_| "native_original_unavailable")?;
    let mut file = open_file(&path)?;
    let before = fingerprint(&file.metadata().map_err(|_| "native_original_stat")?)?;
    let mut sha = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    let mut size = 0u64;
    loop {
        let n = file.read(&mut buf).map_err(|_| "native_original_read")?;
        if n == 0 {
            break;
        }
        size = size.checked_add(n as u64).ok_or("native_original_size")?;
        if size > before.bytes {
            return Err("native_original_changed".into());
        }
        sha.update(&buf[..n]);
    }
    if size != before.bytes
        || before != fingerprint(&file.metadata().map_err(|_| "native_original_stat")?)?
    {
        return Err("native_original_changed".into());
    }
    Ok(NativeOriginal {
        id: format!("localoriginal_{}", random_suffix()),
        account_id: account_id.into(),
        name: selected
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "original".into()),
        path,
        fingerprint: before,
        sha256: format!("{:x}", sha.finalize()),
    })
}

pub(super) fn read_range(
    record: &NativeOriginal,
    account: &str,
    offset: u64,
    limit: u64,
) -> Result<Vec<u8>, String> {
    if account.is_empty() || record.account_id != account {
        return Err("native_original_account_mismatch".into());
    }
    if offset > record.bytes() || limit == 0 || limit > RANGE_LIMIT {
        return Err("native_original_range_invalid".into());
    }
    let mut file = open_file(&record.path)?;
    if record.fingerprint != fingerprint(&file.metadata().map_err(|_| "native_original_stat")?)? {
        return Err("native_original_changed".into());
    }
    let mut data = vec![0; limit.min(record.bytes() - offset) as usize];
    file.seek(SeekFrom::Start(offset))
        .map_err(|_| "native_original_seek")?;
    file.read_exact(&mut data)
        .map_err(|_| "native_original_changed")?;
    if record.fingerprint != fingerprint(&file.metadata().map_err(|_| "native_original_stat")?)? {
        return Err("native_original_changed".into());
    }
    Ok(data)
}

pub(super) fn read_document(path: &Path) -> Result<Value, String> {
    match fs::read(path) {
        Ok(bytes) => {
            let value: Value = serde_json::from_slice(&bytes).map_err(|_| "grants_json")?;
            if !value.is_object() {
                return Err("grants_json".into());
            }
            Ok(value)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(json!({"roots": []})),
        Err(_) => Err("grants_read".into()),
    }
}

/// Serialize under the host's grants-document lock. Atomic replacement avoids
/// an interrupted write destroying the existing granted roots or originals.
pub(super) fn write_document(path: &Path, value: &Value) -> Result<(), String> {
    let parent = path.parent().ok_or("grants_path")?;
    let temp = parent.join(format!(".content-grants-{}.tmp", random_suffix()));
    let result = (|| {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temp).map_err(|_| "grants_create")?;
        let bytes = serde_json::to_vec(value).map_err(|_| "grants_json")?;
        file.write_all(&bytes).map_err(|_| "grants_write")?;
        file.sync_all().map_err(|_| "grants_sync")?;
        drop(file);
        fs::rename(&temp, path).map_err(|_| "grants_commit")?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}

pub(super) fn add_records(path: &Path, records: &[NativeOriginal]) -> Result<(), String> {
    let mut value = read_document(path)?;
    if value.get("originals").is_none() {
        value["originals"] = json!({});
    }
    let originals = value["originals"].as_object_mut().ok_or("grants_json")?;
    for record in records {
        if originals.contains_key(&record.id) {
            return Err("native_original_ref_conflict".into());
        }
        originals.insert(
            record.id.clone(),
            serde_json::to_value(record).map_err(|_| "grants_json")?,
        );
    }
    write_document(path, &value)
}

pub(super) fn lookup(path: &Path, account: &str, id: &str) -> Result<NativeOriginal, String> {
    let value = read_document(path)?;
    let record: NativeOriginal = serde_json::from_value(
        value
            .get("originals")
            .and_then(|r| r.get(id))
            .cloned()
            .ok_or("native_original_unavailable")?,
    )
    .map_err(|_| "grants_json")?;
    if record.id != id || account.is_empty() || record.account_id != account {
        return Err("native_original_account_mismatch".into());
    }
    Ok(record)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    #[test]
    fn persistent_reference_and_ranges_preserve_source_and_reject_replacement() {
        let dir = std::env::temp_dir().join(format!("agentsam-native-ref-{}", random_suffix()));
        fs::create_dir(&dir).unwrap();
        let file = dir.join("drawing.dat");
        let registry = dir.join("content-grants.json");
        let bytes = b"original bytes";
        fs::write(&file, bytes).unwrap();
        write_document(&registry, &json!({"roots":[{"id":"existing"}]})).unwrap();
        let record = capture("acct_a", &file).unwrap();
        add_records(&registry, &[record.clone()]).unwrap();
        let reopened = lookup(&registry, "acct_a", &record.id).unwrap();
        assert_eq!(reopened.sha256, format!("{:x}", Sha256::digest(bytes)));
        assert_eq!(read_range(&reopened, "acct_a", 3, 4).unwrap(), &bytes[3..7]);
        assert!(lookup(&registry, "acct_b", &record.id).is_err());
        assert_eq!(
            read_document(&registry).unwrap()["roots"][0]["id"],
            "existing"
        );
        assert_eq!(fs::read(&file).unwrap(), bytes);
        fs::rename(&file, dir.join("old")).unwrap();
        fs::write(&file, bytes).unwrap();
        assert_eq!(
            read_range(&reopened, "acct_a", 0, 4).unwrap_err(),
            "native_original_changed"
        );
        fs::remove_dir_all(&dir).unwrap();
    }
}
