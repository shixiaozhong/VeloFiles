//! Directory-only NTFS and ReFS snapshots. Files are folded into their parent as layout
//! pages arrive. No filenames or per-file size array survive the enumeration.
use crate::volume::{FRN_MASK, NTFS_ROOT_FRN, VolumeIndex};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, OnceLock, RwLock};
use std::time::{Duration, Instant};

mod aggregate;
#[cfg(windows)]
pub(crate) mod refs;

pub trait Key: Copy + Ord + std::hash::Hash + Default + Send + Sync + 'static {}
impl Key for u64 {}
impl Key for [u8; 16] {}

#[cfg(windows)]
pub(crate) trait Backend<S>: Key {
    fn load(
        root: &str,
        journal: u64,
        next: i64,
        active: &(dyn Fn() -> bool + Sync),
    ) -> Option<Table<Self, S>>;
    fn refresh(
        root: &str,
        serial: S,
        ids: &HashSet<Self>,
        active: &dyn Fn() -> bool,
    ) -> Option<HashMap<Self, Directory<Self>>>;
    fn save(
        table: &Shared<Self, S>,
        journal: u64,
        next: i64,
        active: &dyn Fn() -> bool,
    ) -> Option<()>;
}

#[cfg(windows)]
impl Backend<u32> for u64 {
    fn load(
        root: &str,
        journal: u64,
        next: i64,
        active: &(dyn Fn() -> bool + Sync),
    ) -> Option<Table> {
        snapshot::load_or_build(root, journal, next, active)
    }
    fn refresh(
        root: &str,
        serial: u32,
        ids: &HashSet<Self>,
        active: &dyn Fn() -> bool,
    ) -> Option<HashMap<Self, Directory>> {
        windows::refresh(root, serial, ids, active)
    }
    fn save(table: &Shared, journal: u64, next: i64, active: &dyn Fn() -> bool) -> Option<()> {
        snapshot::checkpoint(table, journal, next, active)
    }
}
#[cfg(not(windows))]
pub(crate) trait Backend<S>: Key {}
#[cfg(not(windows))]
impl Backend<u32> for u64 {}

#[cfg(all(windows, test))]
mod refs_probe;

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
pub struct Total<I = u64> {
    pub id: I,
    pub bytes: u64,
    pub files: u32,
}

#[cfg_attr(test, derive(Clone))]
#[derive(Debug, Default)]
pub(crate) struct Directory<I = u64> {
    parent: I,
    branch: Option<Box<aggregate::Branch<I>>>,
    bytes: u64,
    files: u32,
    present: bool,
    incomplete: bool,
}

#[cfg_attr(test, derive(Clone))]
#[derive(Debug, Default)]
pub(crate) struct Table<I = u64, S = u32> {
    // Use the full NTFS file ID including its sequence number. A recycled
    // record must never serve the previous directory's total.
    dirs: HashMap<I, Directory<I>>,
    serial: S,
}

type Shared<I = u64, S = u32> = Arc<RwLock<Table<I, S>>>;
type Build<I = u64, S = u32> = Arc<OnceLock<Option<Shared<I, S>>>>;

#[derive(Default, Debug)]
struct Batch<I> {
    ids: Arc<HashSet<I>>,
    // True if the table still needs saving. An error invalidates the generation.
    done: OnceLock<Result<bool, ()>>,
}

#[derive(Default, Debug)]
pub(crate) struct State<I = u64, S = u32> {
    build: Option<Build<I, S>>,
    dirty: Arc<HashSet<I>>,
    batch: Option<Arc<Batch<I>>>,
    started: Option<Instant>,
    attempted: Option<Instant>,
    unsaved: bool,
}

impl<I: Backend<S>, S: Copy + Send + Sync + 'static> State<I, S> {
    // Keep the sequence bits for OpenFileById. An event arriving while a
    // refresh is in flight goes into the NEXT batch, even for the same ID.
    pub(crate) fn invalidate(&mut self, parent: I, directory: Option<I>) {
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
                        let snapshot = I::load(&root, journal, next, &|| weak.strong_count() != 0);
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

    fn table(&self) -> Option<&Shared<I, S>> {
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
                        let updates = I::refresh(&root, serial, &job.ids, &active)?;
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
                    if unsaved && save && I::save(&table, journal, next, &active).is_some() {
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
pub struct Query<I = u64, S = u32> {
    root: String,
    table: Shared<I, S>,
    dirty: Arc<HashSet<I>>,
    pending: Arc<HashSet<I>>,
}

pub fn query(volumes: &[VolumeIndex], root: &str) -> Option<Query> {
    let vol = volumes
        .iter()
        .find(|v| v.journal_id != 0 && v.root.eq_ignore_ascii_case(root))?;
    make_query(vol, &vol.size_changes.layout)
}
fn make_query<I: Backend<S>, S: Copy + Send + Sync + 'static>(
    vol: &VolumeIndex,
    state: &State<I, S>,
) -> Option<Query<I, S>> {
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
        self.authorized(ids, &mut allowed)
    }
}

#[cfg(windows)]
impl<I: Key, S> Query<I, S> {
    fn authorized(&self, ids: &[I], allowed: &mut impl FnMut(I) -> bool) -> Vec<Total<I>> {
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
        if let Some(serial) = vol.refs_serial {
            return refs::stored_cursor(path, (serial, vol.journal_id, vol.next_usn));
        }
        let serial = vol.size_changes.layout.table()?.read().ok()?.serial;
        snapshot::stored_cursor(path, serial, vol.journal_id, vol.next_usn)
    }
    pub static FIXTURE_DIR: OnceLock<std::path::PathBuf> = OnceLock::new();
    pub fn fixture_ids(root: &str, paths: &[String]) -> Option<(u32, Vec<(u64, usize)>)> {
        identify(root, paths)
    }
    pub fn refs_stats(vol: &VolumeIndex) -> Option<(usize, usize)> {
        let t = vol.size_changes.refs.table()?.read().ok()?;
        let bytes = t.dirs.capacity() * size_of::<(refs::Id, Directory<refs::Id>)>()
            + t.dirs
                .values()
                .filter_map(|n| n.branch.as_ref())
                .map(|b| size_of::<aggregate::Branch<refs::Id>>() + b.children.capacity() * 16)
                .sum::<usize>();
        Some((t.dirs.len(), bytes))
    }
    pub fn layout_stats(vol: &VolumeIndex) -> Option<(usize, usize)> {
        let t = vol.size_changes.layout.table()?.read().ok()?;
        let bytes = t.dirs.capacity() * size_of::<(u64, Directory)>()
            + t.dirs
                .values()
                .filter_map(|n| n.branch.as_ref())
                .map(|b| size_of::<aggregate::Branch<u64>>() + b.children.capacity() * 8)
                .sum::<usize>();
        Some((t.dirs.len(), bytes))
    }
    pub fn release_fixture_layout(vol: &mut VolumeIndex) {
        vol.size_changes = Default::default();
    }
}
