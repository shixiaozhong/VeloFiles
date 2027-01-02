//! Totals live in the caller process. Only a successful journal checkpoint
//! authorizes reads. The key used for lookup is always the actual path.
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

#[path = "../../shared/folder_size_key.rs"]
mod key;
use key::change_key;

const MAX_DIRS: usize = 32_768;
pub(crate) static CACHE: LazyLock<Mutex<Cache>> = LazyLock::new(Default::default);
#[cfg(test)]
pub(crate) static CACHE_TEST: Mutex<()> = Mutex::new(());

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Total {
    pub bytes: u64,
    pub files: u32,
}

#[derive(Default)]
pub(crate) struct Cache {
    pub epoch: u64,
    values: HashMap<PathBuf, (String, Total)>,
    order: VecDeque<PathBuf>,
}

fn normalize_cache_path(path: &Path) -> PathBuf {
    let raw = path.to_string_lossy();
    let replaced = raw.replace('/', "\\");
    let trimmed = if replaced.len() > 3 {
        replaced.trim_end_matches('\\')
    } else {
        replaced.as_str()
    };
    #[cfg(windows)]
    {
        PathBuf::from(trimmed.to_lowercase())
    }
    #[cfg(not(windows))]
    {
        PathBuf::from(trimmed)
    }
}

impl Cache {
    pub fn get(&self, path: &Path) -> Option<Total> {
        let key = normalize_cache_path(path);
        self.values.get(&key).map(|(_, total)| *total)
    }

    pub fn insert(&mut self, epoch: u64, path: &Path, total: Total) {
        // Never put an old scan back after the UI invalidated its inputs.
        if self.epoch != epoch {
            return;
        }
        let key = normalize_cache_path(path);
        if let Some(entry) = self.values.get_mut(&key) {
            entry.1 = total;
            return;
        }
        if self.values.len() >= MAX_DIRS
            && let Some(old) = self.order.pop_front()
        {
            self.values.remove(&old);
        }
        self.order.push_back(key.clone());
        self.values
            .insert(key, (change_key(&path.to_string_lossy()), total));
    }

    fn invalidate(&mut self, mut matches: impl FnMut(&Path, &str) -> bool) {
        self.epoch = self.epoch.wrapping_add(1);
        self.values.retain(|p, (k, _)| !matches(p, k));
        self.order.retain(|p| self.values.contains_key(p));
    }
}

pub(crate) fn apply(
    root: String,
    reset: bool,
    keys: Vec<String>,
    subtrees: Vec<String>,
    displayed: Vec<String>,
) -> Vec<String> {
    let norm_root = root.replace('/', "\\").to_lowercase();
    let keys: HashSet<_> = keys.into_iter().collect();
    let subtrees: HashSet<_> = subtrees.into_iter().collect();
    let matches = |path: &Path, key: &str| {
        if reset {
            let norm = path.to_string_lossy().replace('/', "\\").to_lowercase();
            return norm.starts_with(&norm_root);
        }
        keys.contains(key)
            || (!subtrees.is_empty()
                && path
                    .ancestors()
                    .any(|p| subtrees.contains(&change_key(&p.to_string_lossy()))))
    };
    CACHE
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .invalidate(matches);
    displayed
        .into_iter()
        .filter(|p| matches(Path::new(p), &change_key(p)))
        .collect()
}

pub(crate) fn forget(paths: Vec<String>) {
    let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if paths.is_empty() {
        cache.invalidate(|_, _| true);
        return;
    }
    let roots: HashSet<_> = paths
        .iter()
        .map(|s| {
            s.trim_end_matches(['\\', '/'])
                .replace('/', "\\")
                .to_lowercase()
        })
        .collect();
    let ancestors: HashSet<_> = paths
        .iter()
        .flat_map(|p| Path::new(p).ancestors())
        .map(|p| change_key(&p.to_string_lossy()))
        .collect();
    cache.invalidate(|path, key| {
        ancestors.contains(key) || {
            let normalized = path.to_string_lossy().replace('/', "\\").to_lowercase();
            Path::new(&normalized)
                .ancestors()
                .any(|a| roots.contains(a.to_string_lossy().trim_end_matches('\\')))
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn case_and_slash_variants_share_cache_and_invalidate_cleanly() {
        let _guard = CACHE_TEST.lock().unwrap_or_else(|e| e.into_inner());
        forget(vec![]);
        let epoch = CACHE.lock().unwrap_or_else(|e| e.into_inner()).epoch;
        let expected = Total {
            bytes: 99,
            files: 3,
        };
        CACHE.lock().unwrap_or_else(|e| e.into_inner()).insert(
            epoch,
            Path::new(r"C:\Repo\Src"),
            expected,
        );
        assert_eq!(
            CACHE
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get(Path::new("c:/repo/src/")),
            Some(expected)
        );
        forget(vec!["c:/repo".to_owned()]);
        assert_eq!(
            CACHE
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get(Path::new(r"C:\Repo\Src")),
            None
        );
    }

    #[test]
    fn invalidated_scan_cannot_resurrect_stale_sizes() {
        let mut cache = Cache::default();
        let path = Path::new("old");
        let epoch = cache.epoch;
        cache.invalidate(|_, _| true);
        cache.insert(epoch, path, Total::default());
        assert_eq!(cache.get(path), None);
    }

    #[test]
    #[cfg(windows)]
    fn replay_distinguishes_ancestors_from_removed_subtrees() {
        let _guard = CACHE_TEST.lock().unwrap();
        let paths = [
            "d:\\repo",
            "d:\\repo\\src",
            "d:\\repo\\src\\nested",
            "d:\\repo\\build",
            "e:\\repo",
        ];
        let displayed = || paths.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let removed = apply(
            "d:\\".into(),
            false,
            vec![change_key("D:/Repo")],
            vec![change_key("d:\\repo\\SRC")],
            displayed(),
        );
        assert_eq!(removed, paths[..3]);
        assert_eq!(
            apply("d:\\".into(), true, vec![], vec![], displayed()),
            paths[..4]
        );
    }
}
