//! Directory-only NTFS snapshot. Files are folded into their parent as layout
//! pages arrive. No filenames or per-file size array survive the enumeration.
use crate::volume::{FRN_MASK, NTFS_ROOT_FRN, VolumeIndex};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

#[cfg(any(windows, test))]
mod layout;
#[cfg(windows)]
mod snapshot;
#[cfg(test)]
mod tests;
#[cfg(windows)]
mod windows;

pub const MAX_REQUEST: usize = 256;
const MAX_DIRS: usize = 1_000_000;
pub(crate) const MAX_DIRTY: usize = 32_768;
const MAX_CHECKS: usize = 4096;

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
pub struct Total {
    pub id: u64,
    pub bytes: u64,
    pub files: u32,
}

#[derive(Debug, Default)]
struct Directory {
    bytes: u64,
    files: u32,
    children: Vec<u64>,
    present: bool,
    incomplete: bool,
}

#[derive(Debug, Default)]
struct Table {
    // Use the full NTFS file ID including its sequence number. A recycled
    // record must never serve the previous directory's total.
    dirs: HashMap<u64, Directory>,
    serial: u32,
}

impl Table {
    fn sum(
        &self,
        id: u64,
        dirty: &HashSet<u64>,
        allowed: &mut impl FnMut(u64) -> bool,
    ) -> Option<Total> {
        let mut stack = vec![id];
        let mut seen = HashSet::new();
        let mut total = Total {
            id,
            bytes: 0,
            files: 0,
        };
        while let Some(current) = stack.pop() {
            let dir = self.dirs.get(&current)?;
            if !dir.present
                || dir.incomplete
                || dirty.contains(&(current & FRN_MASK))
                || !seen.insert(current)
                || seen.len() + stack.len() + dir.children.len() > MAX_CHECKS
            {
                return None;
            }
            total.bytes = total.bytes.checked_add(dir.bytes)?;
            total.files = total.files.checked_add(dir.files)?;
            stack.extend_from_slice(&dir.children);
        }
        // Reject a dirty or unsupported branch before doing any filesystem I/O.
        if !allowed(id) || !seen.into_iter().filter(|&child| child != id).all(allowed) {
            return None;
        }
        Some(total)
    }
}

type Build = Arc<OnceLock<Option<Arc<Table>>>>;

#[derive(Default, Debug)]
pub(crate) struct State {
    build: Option<Build>,
    dirty: Arc<HashSet<u64>>,
    started: Option<Instant>,
}

impl State {
    // All mutations are serialized with the existing search journal. Track
    // writes from the start of the read, including changes made mid-build.
    pub(crate) fn invalidate(&mut self, parent: u64, directory: Option<u64>) {
        if self.build.is_none() {
            return;
        }
        let dirty = Arc::make_mut(&mut self.dirty);
        dirty.insert(parent & FRN_MASK);
        if let Some(id) = directory {
            dirty.insert(id & FRN_MASK);
        }
        if dirty.len() > MAX_DIRTY {
            self.discard();
        }
    }

    pub(crate) fn discard(&mut self) {
        // Preserve the last start time across journal gaps and hard-link churn.
        // A busy volume must not launch a fresh full read on every poll.
        self.build = None;
        self.dirty = Default::default();
    }

    pub(crate) fn prepare(&mut self, root: &str, journal: u64, next: i64) -> bool {
        #[cfg(windows)]
        {
            if self.build.is_none()
                && self
                    .started
                    .is_none_or(|t| t.elapsed() >= Duration::from_secs(60))
            {
                self.started = Some(Instant::now());
                let result = Build::default();
                let weak = Arc::downgrade(&result);
                let root = root.to_owned();
                if std::thread::Builder::new()
                    .name("folder-size-layout".into())
                    .spawn(move || {
                        let snapshot = snapshot::load_or_build(&root, journal, next, || {
                            weak.strong_count() != 0
                        });
                        if let Some(slot) = weak.upgrade() {
                            let _ = slot.set(snapshot.map(Arc::new));
                        }
                    })
                    .is_ok()
                {
                    self.build = Some(result);
                }
            }
            if matches!(self.build.as_deref().and_then(OnceLock::get), Some(None)) {
                self.discard();
            }
        }
        #[cfg(not(windows))]
        let _ = (root, journal, next);
        self.table().is_some()
    }

    fn table(&self) -> Option<&Arc<Table>> {
        self.build.as_ref()?.get()?.as_ref()
    }
}

/// A cheap snapshot of one volume. Never keep the search lock across
/// filesystem access or while acting as a named pipe client.
pub struct Query {
    root: String,
    table: Arc<Table>,
    dirty: Arc<HashSet<u64>>,
}

pub fn query(volumes: &[VolumeIndex], root: &str) -> Option<Query> {
    let vol = volumes
        .iter()
        .find(|v| v.journal_id != 0 && v.root.eq_ignore_ascii_case(root))?;
    let state = &vol.size_changes.layout;
    Some(Query {
        root: vol.root.clone(),
        table: state.table()?.clone(),
        dirty: state.dirty.clone(),
    })
}

#[cfg(windows)]
pub(crate) use windows::identify;
#[cfg(windows)]
pub use windows::serve;

#[cfg(windows)]
impl Query {
    pub(crate) fn run(&self, ids: &[u64], serial: u32) -> Vec<Total> {
        if ids.is_empty() || ids.len() > MAX_REQUEST || self.table.serial != serial {
            return vec![];
        }
        let Some(mut allowed) = windows::access(&self.root, serial) else {
            return vec![];
        };
        let start = Instant::now();
        let mut budget = MAX_CHECKS;
        let mut totals = Vec::new();
        for &id in ids {
            if budget == 0 || start.elapsed() >= Duration::from_millis(100) {
                break;
            }
            if let Some(total) = self.table.sum(id, &self.dirty, &mut |dir| {
                if budget == 0 || start.elapsed() >= Duration::from_millis(100) {
                    return false;
                }
                budget -= 1;
                allowed(dir)
            }) {
                totals.push(total);
            }
        }
        totals
    }
}
