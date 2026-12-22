//! Single-read text content cache for one inspect run.
//!
//! Enrichment used to re-read every text file from disk in each stage
//! (HTML in two stages, TS in three, Liquid in two). This cache loads each
//! absolute path at most once per run and shares the text with all stages.
//! Unreadable or non-UTF-8 files are memoized as missing so stages keep the
//! exact same skip behavior as a failed `read_to_string`.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::rc::Rc;

#[derive(Debug, Default)]
pub struct ContentCache {
    entries: HashMap<PathBuf, Option<Rc<String>>>,
}

impl ContentCache {
    pub fn get(&mut self, path: &Path) -> Option<Rc<String>> {
        if let Some(hit) = self.entries.get(path) {
            return hit.clone();
        }
        let value = std::fs::read_to_string(path).ok().map(Rc::new);
        self.entries.insert(path.to_path_buf(), value.clone());
        value
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.entries.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_files_are_memoized_as_missing() {
        let mut cache = ContentCache::default();
        let absent = Path::new("/definitely/not/here.txt");
        assert!(cache.get(absent).is_none());
        assert_eq!(cache.len(), 1);
        assert!(cache.get(absent).is_none());
        assert_eq!(cache.len(), 1);
    }

    #[test]
    fn stored_text_is_shared() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("a.txt");
        std::fs::write(&file, "hello").unwrap();
        let mut cache = ContentCache::default();
        let first = cache.get(&file).unwrap();
        let second = cache.get(&file).unwrap();
        assert!(Rc::ptr_eq(&first, &second));
    }
}
