//! Bounded directory invalidation history for clients reusing recursive folder sizes.
use crate::FolderSizeChanges;
use crate::volume::VolumeIndex;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

#[path = "../../shared/folder_size_key.rs"]
mod key;

const MAX_KEYS: usize = 8192;

#[derive(Debug, Default)]
pub(crate) struct History {
    // Start recording on the first size query. Search-only users pay no path resolution cost.
    last_query: Option<Instant>,
    epoch: String,
    floor: i64,
    latest: HashMap<(String, bool), i64>,
    pub(crate) layout: crate::mft::State,
    #[cfg(windows)]
    pub(crate) refs: crate::mft::State<[u8; 16], u64>,
    // Only IDs observed by live link checks. Never persist per-file lengths.
    #[cfg(windows)]
    pub(crate) linked: std::sync::Arc<std::sync::Mutex<std::collections::HashSet<[u8; 16]>>>,
}

impl History {
    pub(crate) fn reset(&mut self) {
        self.layout.discard();
        #[cfg(windows)]
        self.refs.discard();
        *self = Self {
            layout: std::mem::take(&mut self.layout),
            #[cfg(windows)]
            refs: std::mem::take(&mut self.refs),
            ..Default::default()
        };
    }

    pub fn active(&mut self) -> bool {
        if self
            .last_query
            .is_some_and(|t| t.elapsed() > Duration::from_secs(300))
        {
            *self = Self::default();
        }
        self.last_query.is_some()
    }

    fn record(&mut self, path: &str, subtree: bool, usn: i64) {
        if self.latest.len() >= MAX_KEYS {
            self.latest.clear();
            self.floor = usn.saturating_add(1);
        }
        self.latest.insert((key::change_key(path), subtree), usn);
    }

    pub(crate) fn expire_keys(&mut self, next: i64) {
        self.latest.clear();
        self.floor = next;
        #[cfg(windows)]
        if let Ok(mut links) = self.linked.lock() {
            links.clear();
        }
    }
    pub(crate) fn since(&mut self, journal: u64, next: i64, cursor: &str) -> FolderSizeChanges {
        static EPOCH_SEQ: AtomicU64 = AtomicU64::new(1);
        if !self.active() {
            let seq = EPOCH_SEQ.fetch_add(1, Ordering::Relaxed);
            self.epoch = format!("{journal:x}-{}-{seq}", std::process::id());
            self.floor = next;
        }
        self.last_query = Some(Instant::now());
        let from = cursor
            .split_once(':')
            .and_then(|(epoch, pos)| (epoch == self.epoch).then_some(pos)?.parse::<i64>().ok())
            .filter(|n| *n >= self.floor && *n <= next);
        let mut result = FolderSizeChanges {
            cursor: format!("{}:{next}", self.epoch),
            reset: from.is_none(),
            ..Default::default()
        };
        if let Some(start) = from.filter(|n| *n < next) {
            for ((key, subtree), usn) in &self.latest {
                if *usn >= start {
                    if *subtree {
                        result.subtrees.push(key.clone());
                    } else {
                        result.keys.push(key.clone());
                    }
                }
            }
        }
        result
    }
}

impl VolumeIndex {
    // Resolve before upsert/remove, including the OLD_NAME half of a move.
    pub(crate) fn record_size_change(&mut self, parent: u64, directory: Option<&str>, usn: i64) {
        let Some(path) = self.resolve_directory(parent, false) else {
            // An omitted system directory or a long path cannot be mapped to
            // client keys. Expire those keys, but the full parent ID was
            // already queued for refresh. This is not a gap in the journal.
            self.size_changes.expire_keys(usn.saturating_add(1));
            return;
        };
        self.record_size_path(path, directory, usn)
    }
    pub(crate) fn record_size_path(&mut self, mut path: String, directory: Option<&str>, usn: i64) {
        if let Some(name) = directory {
            let child = format!("{}\\{name}", path.trim_end_matches('\\'));
            self.size_changes.record(&child, true, usn);
        }
        while !path.is_empty() {
            self.size_changes.record(&path, false, usn);
            let Some(i) = path.trim_end_matches('\\').rfind('\\') else {
                break;
            };
            path.truncate(i);
        }
    }
}

/// NTFS shares the search cursor. ReFS uses a dedicated V3 size cursor.
/// Never acknowledge a partial catch-up or a failed read.
pub fn volume_changes(volumes: &mut [VolumeIndex], root: &str, cursor: &str) -> FolderSizeChanges {
    let Some(vol) = volumes
        .iter_mut()
        .find(|v| (v.journal_id != 0 || v.is_resyncing()) && v.root.eq_ignore_ascii_case(root))
    else {
        return Default::default();
    };
    #[cfg(windows)]
    if vol.sizes_only
        && !vol.is_resyncing()
        && !vol.size_changes.active()
        && crate::search_snapshot::refresh_cursor(vol).is_none()
    {
        vol.request_resync();
        return Default::default();
    }
    if crate::ntfs::poll_usn_updates(vol).is_none() {
        return Default::default();
    }
    let mut changes = vol.size_changes.since(vol.journal_id, vol.next_usn, cursor);
    #[cfg(windows)]
    if vol.refs_serial.is_some() {
        changes.mft_ready = vol
            .size_changes
            .refs
            .prepare(&vol.root, vol.journal_id, vol.next_usn);
        return changes;
    }
    changes.mft_ready = vol
        .size_changes
        .layout
        .prepare(&vol.root, vol.journal_id, vol.next_usn);
    changes
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::service_ipc::{PipeRequest, PipeResponse};
    use crate::volume::NTFS_ROOT_FRN;

    #[test]
    fn expire_keys_prunes_linked_ids_and_resets_use_monotonic_epochs() {
        let mut h = History::default();
        let first = h.since(7, 10, "").cursor;
        #[cfg(windows)]
        {
            h.linked.lock().unwrap().insert([1u8; 16]);
            assert_eq!(h.linked.lock().unwrap().len(), 1);
        }
        h.expire_keys(11);
        #[cfg(windows)]
        assert!(h.linked.lock().unwrap().is_empty());

        h.reset();
        let second = h.since(7, 12, "").cursor;
        assert_ne!(
            first.split_once(':').unwrap().0,
            second.split_once(':').unwrap().0
        );
    }

    #[test]
    fn file_edits_and_moves_invalidate_ancestors_and_both_names() {
        let mut vol = VolumeIndex::new("F:\\".into());
        vol.push_bulk(10, NTFS_ROOT_FRN, "Projects", true);
        vol.push_bulk(11, 10, "Rust", true);
        vol.push_bulk(12, 10, "Web", true);
        vol.finalize_scan();
        let start = vol.size_changes.since(123, 100, "");
        assert!(start.reset);
        vol.record_size_change(11, None, 100);
        let edit = vol.size_changes.since(123, 102, &start.cursor);
        assert!(!edit.reset);
        assert!(edit.keys.contains(&key::change_key("f:/projects/RUST")));
        assert!(edit.keys.contains(&key::change_key("f:/projects")));
        assert!(!edit.keys.contains(&key::change_key("f:/projects/web")));
        assert!(edit.subtrees.is_empty());
        vol.record_size_change(11, Some("old"), 102);
        vol.record_size_change(12, Some("new"), 104);
        let moved = vol.size_changes.since(123, 105, &edit.cursor);
        assert!(
            moved
                .subtrees
                .contains(&key::change_key("f:/projects/rust/old"))
        );
        assert!(
            moved
                .subtrees
                .contains(&key::change_key("f:/projects/web/new"))
        );
        assert!(
            vol.size_changes
                .since(123, 105, &moved.cursor)
                .keys
                .is_empty()
        );
        let req = PipeRequest::FolderSizeChanges {
            root: vol.root,
            cursor: edit.cursor,
        };
        let _: PipeRequest = serde_json::from_str(&serde_json::to_string(&req).unwrap()).unwrap();
        let wire =
            serde_json::to_string(&PipeResponse::FolderSizeChanges { changes: moved }).unwrap();
        assert!(!wire.contains("Projects"));
        assert!(matches!(
            serde_json::from_str(&wire),
            Ok(PipeResponse::FolderSizeChanges { .. })
        ));
    }

    #[test]
    fn gaps_and_index_replacements_require_a_fresh_scan() {
        let mut vol = VolumeIndex::new("F:\\".into());
        assert!(
            volume_changes(std::slice::from_mut(&mut vol), "f:\\", "")
                .cursor
                .is_empty()
        );
        let start = vol.size_changes.since(123, 100, "");
        for i in 0..=MAX_KEYS {
            vol.size_changes
                .record(&format!("f:\\{i}"), false, 100 + i as i64);
        }
        let reset = vol.size_changes.since(123, 10000, &start.cursor);
        assert!(reset.reset);
        vol.record_size_change(9999, None, 10000);
        assert!(vol.size_changes.active());
        assert!(vol.size_changes.since(123, 10001, &reset.cursor).reset);
        assert!(History::default().since(124, 10001, &reset.cursor).reset);
    }
}
