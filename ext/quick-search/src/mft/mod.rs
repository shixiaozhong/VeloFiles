//! Directory-only NTFS snapshot. Files are folded into their parent as layout
//! pages arrive. No filenames or per-file size array survive the enumeration.
use crate::volume::{FRN_MASK, NTFS_ROOT_FRN, VolumeIndex};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, OnceLock, RwLock};
use std::time::{Duration, Instant};

mod aggregate;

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

#[cfg_attr(test, derive(Clone))]
#[derive(Debug, Default)]
struct Directory {
    parent: u64,
    branch: Option<Box<aggregate::Branch>>,
    bytes: u64,
    files: u32,
    present: bool,
    incomplete: bool,
}

#[cfg_attr(test, derive(Clone))]
#[derive(Debug, Default)]
struct Table {
    // Use the full NTFS file ID including its sequence number. A recycled
    // record must never serve the previous directory's total.
    dirs: HashMap<u64, Directory>,
    serial: u32,
}

type Shared = Arc<RwLock<Table>>;
type Build = Arc<OnceLock<Option<Shared>>>;

#[derive(Default, Debug)]
struct Batch {
    ids: Arc<HashSet<u64>>,
    // True if the table still needs saving. An error invalidates the generation.
    done: OnceLock<Result<bool, ()>>,
}

#[derive(Default, Debug)]
pub(crate) struct State {
    build: Option<Build>,
    dirty: Arc<HashSet<u64>>,
    batch: Option<Arc<Batch>>,
    started: Option<Instant>,
    attempted: Option<Instant>,
    unsaved: bool,
}

impl State {
    // Keep the sequence bits for OpenFileById. An event arriving while a
    // refresh is in flight goes into the NEXT batch, even for the same ID.
    pub(crate) fn invalidate(&mut self, parent: u64, directory: Option<u64>) {
        if self.build.is_none() {
            return;
        }
        let dirty = Arc::make_mut(&mut self.dirty);
        dirty.insert(parent);
        if let Some(id) = directory {
            dirty.insert(id);
        }
        if dirty.len() + self.batch.as_ref().map_or(0, |b| b.ids.len()) > MAX_DIRTY {
            self.discard();
        }
    }

    pub(crate) fn discard(&mut self) {
        #[cfg(feature = "service-tests")]
        if self.build.is_some() {
            eprintln!(
                "Discarding layout, ready={}, queued={}",
                self.table().is_some(),
                self.dirty.len()
            );
        }
        self.build = None;
        self.batch = None;
        self.dirty = Default::default();
        self.unsaved = false;
        self.attempted = None;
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
                self.attempted = self.started;
                let result = Build::default();
                let weak = Arc::downgrade(&result);
                let root = root.to_owned();

                if std::thread::Builder::new()
                    .name("folder-size-layout".into())
                    .spawn(move || {
                        windows::background();
                        let snapshot = snapshot::load_or_build(&root, journal, next, || {
                            weak.strong_count() != 0
                        });
                        if let Some(slot) = weak.upgrade() {
                            let _ = slot.set(snapshot.map(|t| Arc::new(RwLock::new(t))));
                        }
                    })
                    .is_ok()
                {
                    self.build = Some(result);
                }
            }
            if matches!(self.build.as_deref().and_then(OnceLock::get), Some(None)) {
                #[cfg(feature = "service-tests")]
                eprintln!("Layout worker returned no usable table");
                self.discard();
            }
        }
        #[cfg(not(windows))]
        let _ = (root, journal, next);
        self.table().is_some()
    }

    fn table(&self) -> Option<&Shared> {
        self.build.as_ref()?.get()?.as_ref()
    }

    // Called only after a successful drain, while the search cursor is
    // serialized. Never schedule filesystem work for a search-only volume.
    #[cfg(windows)]
    pub(crate) fn maintain(&mut self, root: &str, journal: u64, next: i64) {
        if let Some(batch) = &self.batch {
            match batch.done.get() {
                None => return,
                Some(Err(())) => {
                    self.discard();
                    return;
                }
                Some(Ok(unsaved)) => {
                    self.unsaved = *unsaved;
                }
            }
            self.batch = None;
        }
        let Some(table) = self.table().cloned() else {
            return;
        };
        let save = (self.unsaved || !self.dirty.is_empty())
            && self
                .attempted
                .is_none_or(|t| t.elapsed() >= Duration::from_secs(30));
        if !save && self.dirty.is_empty() {
            return;
        }
        if save {
            self.attempted = Some(Instant::now());
        }
        let batch = Arc::new(Batch {
            ids: std::mem::take(&mut self.dirty),
            ..Default::default()
        });
        let weak = Arc::downgrade(self.build.as_ref().unwrap());
        let job = batch.clone();
        let mut unsaved = self.unsaved;
        let root = root.to_owned();

        if std::thread::Builder::new()
            .name("folder-size-refresh".into())
            .spawn(move || {
                windows::background();
                let active = || weak.strong_count() != 0;
                let result = (|| {
                    let serial = table.read().ok()?.serial;
                    if !job.ids.is_empty() {
                        let updates = windows::refresh(&root, serial, &job.ids, &active)?;
                        if !active() {
                            return None;
                        }
                        let mut writer = table.write().ok()?;
                        let Some(changed) = writer.replace(updates) else {
                            writer.dirs.clear();
                            return None;
                        };
                        unsaved |= changed;
                    }
                    if unsaved
                        && save
                        && snapshot::checkpoint(&table, journal, next, &active).is_some()
                    {
                        unsaved = false;
                    }
                    Some(unsaved)
                })();
                let _ = job.done.set(result.ok_or(()));
            })
            .is_ok()
        {
            self.batch = Some(batch);
        } else {
            self.discard();
        }
    }
}

/// The pipe can impersonate its caller without retaining the search lock.
pub struct Query {
    root: String,
    table: Shared,
    dirty: Arc<HashSet<u64>>,
    pending: Arc<HashSet<u64>>,
}

pub fn query(volumes: &[VolumeIndex], root: &str) -> Option<Query> {
    let vol = volumes
        .iter()
        .find(|v| v.journal_id != 0 && v.root.eq_ignore_ascii_case(root))?;
    let state = &vol.size_changes.layout;
    let pending = match &state.batch {
        Some(b) => match b.done.get() {
            Some(Err(())) => return None,
            None => b.ids.clone(),
            _ => Default::default(),
        },
        None => Default::default(),
    };
    Some(Query {
        root: vol.root.clone(),
        table: state.table()?.clone(),
        dirty: state.dirty.clone(),
        pending,
    })
}

#[cfg(windows)]
pub(crate) use windows::identify;
#[cfg(windows)]
pub use windows::serve;

#[cfg(windows)]
impl Query {
    #[cfg(test)]
    fn fixture(root: &str, mut table: Table) -> Self {
        table.index().unwrap();
        Self {
            root: root.into(),
            table: Arc::new(RwLock::new(table)),
            dirty: Default::default(),
            pending: Default::default(),
        }
    }

    pub(crate) fn run(&self, ids: &[u64], serial: u32) -> Vec<Total> {
        if ids.is_empty()
            || ids.len() > MAX_REQUEST
            || self.table.try_read().map_or(true, |t| t.serial != serial)
        {
            return vec![];
        }
        let Some(mut allowed) = windows::access(&self.root, serial) else {
            return vec![];
        };
        let start = Instant::now();
        let mut budget = MAX_CHECKS;
        let mut totals = Vec::new();
        let mut authorized = HashSet::new();
        for &id in ids {
            if budget == 0 || start.elapsed() >= Duration::from_millis(100) {
                break;
            }
            let plan = self
                .table
                .try_read()
                .ok()
                .and_then(|t| t.plan(id, MAX_CHECKS, &self.dirty, &self.pending));
            if let Some((total, checks)) = plan
                && checks.into_iter().all(|dir| {
                    if authorized.contains(&dir) {
                        return true;
                    }
                    if budget == 0 || start.elapsed() >= Duration::from_millis(100) {
                        return false;
                    }
                    budget -= 1;
                    allowed(dir) && authorized.insert(dir)
                })
            {
                totals.push(total);
            }
        }
        totals
    }
}

#[cfg(all(windows, feature = "service-tests"))]
pub mod fixtures {
    use super::*;
    pub static RESTORED: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    pub fn fixture_cursor(vol: &VolumeIndex, path: &std::path::Path) -> Option<i64> {
        let serial = vol.size_changes.layout.table()?.read().ok()?.serial;
        snapshot::stored_cursor(path, serial, vol.journal_id, vol.next_usn)
    }
    pub static FIXTURE_DIR: OnceLock<std::path::PathBuf> = OnceLock::new();
    pub fn fixture_ids(root: &str, paths: &[String]) -> Option<(u32, Vec<(u64, usize)>)> {
        identify(root, paths)
    }
    pub fn layout_stats(vol: &VolumeIndex) -> Option<(usize, usize)> {
        let t = vol.size_changes.layout.table()?.read().ok()?;
        let bytes = t.dirs.capacity() * size_of::<(u64, Directory)>()
            + t.dirs
                .values()
                .filter_map(|n| n.branch.as_ref())
                .map(|b| size_of::<aggregate::Branch>() + b.children.capacity() * 8)
                .sum::<usize>();
        Some((t.dirs.len(), bytes))
    }
    pub fn release_fixture_layout(vol: &mut VolumeIndex) {
        vol.size_changes = Default::default();
    }
}
