//! Totals live in the caller process. Only a successful journal checkpoint
//! authorizes reads. The key used for lookup is always the actual path.
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

#[path = "../../../shared/folder_size_key.rs"]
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

impl Cache {
    pub fn get(&self, path: &Path) -> Option<Total> {
        self.values.get(path).map(|(_, total)| *total)
    }

    pub fn insert(&mut self, epoch: u64, path: &Path, total: Total) {
        // Never put an old scan back after the UI invalidated its inputs.
        if self.epoch != epoch {
            return;
        }
        if let Some(entry) = self.values.get_mut(path) {
            entry.1 = total;
            return;
        }
        if self.values.len() >= MAX_DIRS
            && let Some(old) = self.order.pop_front()
        {
            self.values.remove(&old);
        }
        self.order.push_back(path.to_owned());
        self.values.insert(
            path.to_owned(),
            (change_key(&path.to_string_lossy()), total),
        );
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
    let keys: HashSet<_> = keys.into_iter().collect();
    let subtrees: HashSet<_> = subtrees.into_iter().collect();
    let matches = |path: &Path, key: &str| {
        if reset {
            return path
                .to_string_lossy()
                .get(..root.len())
                .is_some_and(|p| p.eq_ignore_ascii_case(&root));
        }
        keys.contains(key)
            || (!subtrees.is_empty()
                && path
                    .ancestors()
                    .any(|p| subtrees.contains(&change_key(&p.to_string_lossy()))))
    };
    CACHE.lock().unwrap().invalidate(matches);
    displayed
        .into_iter()
        .filter(|p| matches(Path::new(p), &change_key(p)))
        .collect()
}

pub(crate) fn forget(paths: Vec<String>) {
    let mut cache = CACHE.lock().unwrap();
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
            let normalized = path.to_string_lossy().to_lowercase();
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
