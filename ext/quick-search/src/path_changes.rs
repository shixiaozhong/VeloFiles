//! Live name updates for path-keyed volumes. Windows reports the moved
//! directory itself, but does not report the new paths of its descendants.
use crate::{
    ntfs,
    volume::{NTFS_ROOT_FRN, VolumeIndex, stable_path_frn},
};
use std::{
    collections::{HashMap, HashSet},
    os::windows::fs::MetadataExt,
    path::Path,
    sync::{Arc, RwLock},
    time::Duration,
};
use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

#[derive(Default)]
struct Batch {
    touched: Vec<u64>,
    additions: Vec<(String, bool)>,
    children: Vec<(u64, u64, String, bool)>,
}

impl Batch {
    fn read(root: &Path, events: Vec<(String, bool)>, active: &dyn Fn() -> bool) -> Self {
        // Last notification wins, including case-only renames. A changed
        // ancestor subsumes all nested notifications in the same buffer.
        let mut paths = HashMap::new();
        for (rel, added) in events {
            if rel.is_empty() || rel.split('\\').any(ntfs::skip_search_name) {
                continue;
            }
            let id = rel.split('\\').fold(NTFS_ROOT_FRN, stable_path_frn);
            paths.insert(id, (rel, added));
        }
        let mut batch = Self::default();
        for (&id, (rel, added)) in &paths {
            if !active() {
                break;
            }
            let mut parent = NTFS_ROOT_FRN;
            let mut depth = 0;
            let covered = rel.split('\\').any(|name| {
                parent = stable_path_frn(parent, name);
                depth += 1;
                parent != id && paths.contains_key(&parent)
            });
            if covered || depth > 27 {
                continue;
            }
            batch.touched.push(id);
            if !added {
                continue;
            }
            let path = root.join(rel);
            let Ok(meta) = path.symlink_metadata() else {
                continue;
            };
            if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
                continue;
            }
            batch.additions.push((rel.clone(), meta.is_dir()));
            if meta.is_dir() {
                ntfs::walk_subtree(&path, id, depth, &mut batch.children, active);
            }
        }
        batch
    }

    fn apply(self, v: &mut VolumeIndex) {
        let removed: Vec<_> = self
            .touched
            .iter()
            .copied()
            .filter(|id| v.dirs.contains_key(id))
            .collect();
        if !removed.is_empty() {
            let mut old = HashMap::<_, Vec<_>>::new();
            for (&id, dir) in &v.dirs {
                old.entry(dir.parent_frn()).or_default().push(id);
            }
            crate::mft::refs::clear_children(v, &old, removed, HashSet::new());
        }
        for id in self.touched {
            v.remove(id);
        }
        for (rel, dir) in self.additions {
            v.upsert_relative_path(&rel, dir);
        }
        for (id, parent, name, dir) in self.children {
            v.upsert(id, parent, name, dir);
        }
    }
}

pub fn spawn_path_watcher<T: Send + Sync + 'static>(
    root: String,
    corpus: Arc<RwLock<T>>,
    current: impl Fn(&T) -> bool + Send + 'static,
    volumes: fn(&mut T) -> &mut [VolumeIndex],
) {
    let _ = std::thread::Builder::new()
        .name(format!("watch-{root}"))
        .spawn(move || {
            let active = || current(&corpus.read().unwrap_or_else(|e| e.into_inner()));
            let publish = |batch: Option<Batch>| {
                let mut guard = corpus.write().unwrap_or_else(|e| e.into_inner());
                if current(&guard)
                    && let Some(v) = volumes(&mut guard).iter_mut().find(|v| v.root == root)
                    && !v.defer_path_update()
                {
                    match batch {
                        Some(batch) => batch.apply(v),
                        None => {
                            crate::diagnostics::record(&v.root, format_args!("watch=interrupted"));
                            v.request_resync();
                        }
                    }
                }
            };
            while active() {
                ntfs::watch_non_ntfs_volume(
                    &root,
                    || !active(),
                    |events| {
                        // Do all filesystem I/O outside the shared write lock.
                        let batch = Batch::read(Path::new(&root), events, &active);
                        if !batch.touched.is_empty() {
                            publish(Some(batch));
                        }
                    },
                );
                if !active() {
                    break;
                }
                // Overflow or disconnect can lose notifications.
                publish(None);
                std::thread::sleep(Duration::from_secs(2));
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn live_move_rekeys_descendants_and_reuse_does_not_revive_deleted_names() {
        let root = std::env::temp_dir().join(format!("vf-path-batch-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let new = root.join(r"other\after");
        fs::create_dir_all(new.join("deep")).unwrap();
        fs::create_dir(new.join(".git")).unwrap();
        fs::write(new.join(r"deep\needle"), b"test").unwrap();
        fs::create_dir(root.join("before")).unwrap();
        let mut v = VolumeIndex::new(root.to_string_lossy().into_owned());
        v.upsert_relative_path(r"before\deep\needle", false);
        v.upsert_relative_path(r"before\removed", false);
        v.upsert_relative_path(r"other\sibling", false);
        let events = vec![
            ("before".into(), false),
            (r"other\after".into(), true),
            (r"other\after\deep".into(), true),
            ("before".into(), true),
            (r"other\after\.git\config".into(), true),
        ];
        let batch = Batch::read(&root, events, &|| true);
        assert_eq!(batch.additions.len(), 2);
        batch.apply(&mut v);
        let files = |v: &VolumeIndex| {
            v.records()
                .filter(|(_, r)| !r.is_dir())
                .map(|(_, r)| std::path::PathBuf::from(v.resolve_paths(r).unwrap().0))
                .collect::<HashSet<_>>()
        };
        assert_eq!(v.live_count, 6);
        assert_eq!(
            files(&v),
            HashSet::from([root.join(r"other\sibling"), new.join(r"deep\needle")])
        );
        Batch::read(&root, vec![(r"other\after".into(), false)], &|| true).apply(&mut v);
        assert_eq!(v.live_count, 3);
        assert_eq!(files(&v), HashSet::from([root.join(r"other\sibling")]));
        fs::remove_file(new.join(r"deep\needle")).unwrap();
        for dir in [
            new.join("deep"),
            new.join(".git"),
            new,
            root.join("other"),
            root.join("before"),
            root,
        ] {
            fs::remove_dir(dir).unwrap();
        }
    }
}
