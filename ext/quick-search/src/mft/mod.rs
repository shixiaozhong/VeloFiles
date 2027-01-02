//! Directory-only NTFS and ReFS snapshots. Files are folded into their parent as layout
//! pages arrive. No filenames or per-file size array survive the enumeration.
use crate::volume::{FRN_MASK, NTFS_ROOT_FRN, VolumeIndex};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, OnceLock, RwLock};
use std::time::{Duration, Instant};

mod aggregate;
#[cfg(windows)]
pub(crate) mod refs;

// NTFS enumeration and ReFS traversal are both I/O heavy. Queue only
// workers, never callers holding a volume or service lock.
#[cfg(windows)]
fn load_one_at_a_time<T>(active: impl Fn() -> bool, load: impl FnOnce() -> Option<T>) -> Option<T> {
    static SLOT: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _permit = SLOT.lock().unwrap_or_else(|e| e.into_inner());
    if !active() {
        return None;
    }
    load()
}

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
pub(crate) mod snapshot;
#[cfg(test)]
mod tests;
#[cfg(windows)]
pub(crate) mod windows;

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
                        let active = || weak.strong_count() != 0;
                        let queued = Instant::now();
                        let snapshot = load_one_at_a_time(active, || {
                            let start = Instant::now();
                            let table = I::load(&root, journal, next, &active);
                            let outcome = if !active() {
                                "cancelled"
                            } else if table.is_some() {
                                "ready"
                            } else {
                                "failed"
                            };
                            crate::diagnostics::record(
                                &root,
                                format_args!(
                                    "sizes={outcome} queue_ms={} elapsed_ms={}",
                                    start.duration_since(queued).as_millis(),
                                    start.elapsed().as_millis()
                                ),
                            );
                            table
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

/// Passive snapshot. Do not call prepare(), poll the journal or take a table lock
/// on a heartbeat, even if the user has expanded the maintenance panel.
pub fn size_index_status(volumes: &[VolumeIndex]) -> crate::FolderSizeIndexStatus {
    fn group<'a, I, S>(
        state: &State<I, S>,
        status: &'a mut crate::FolderSizeIndexStatus,
    ) -> &'a mut Vec<String> {
        match &state.build {
            None if state.started.is_none() => &mut status.pending,
            None => &mut status.scan,
            Some(build) => match build.get() {
                None => &mut status.building,
                Some(Some(_))
                    if !matches!(
                        state.batch.as_ref().and_then(|b| b.done.get()),
                        Some(Err(()))
                    ) =>
                {
                    &mut status.ready
                }
                _ => &mut status.scan,
            },
        }
    }

    let mut status = crate::FolderSizeIndexStatus::default();
    for vol in volumes {
        if vol.is_resyncing() {
            status.building.push(vol.root.clone());
            continue;
        }
        if vol.journal_id == 0 {
            status.scan.push(vol.root.clone());
            continue;
        }
        #[cfg(windows)]
        if vol.refs_serial.is_some() {
            group(&vol.size_changes.refs, &mut status).push(vol.root.clone());
            continue;
        }
        group(&vol.size_changes.layout, &mut status).push(vol.root.clone());
    }
    status
}

/// The pipe can impersonate its caller without retaining the search lock.
pub struct Query<I = u64, S = u32> {
    root: String,
    table: Shared<I, S>,
    dirty: Arc<HashSet<I>>,
    pending: Arc<HashSet<I>>,
    #[cfg(windows)]
    linked: Arc<std::sync::Mutex<HashSet<[u8; 16]>>>,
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
        #[cfg(windows)]
        linked: vol.size_changes.linked.clone(),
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
            linked: Default::default(),
        }
    }

    #[cfg(test)]
    pub(crate) fn run(&self, ids: &[u64], serial: u32) -> Vec<Total> {
        self.check(ids, serial, false, None).totals
    }
    pub(crate) fn check(
        &self,
        ids: &[u64],
        serial: u32,
        extended: bool,
        client: Option<&std::fs::File>,
    ) -> Checked<u64> {
        if ids.is_empty()
            || ids.len() > MAX_REQUEST
            || self.table.try_read().map_or(true, |t| t.serial != serial)
        {
            return Default::default();
        }
        let Some(allowed) = windows::access(&self.root, serial) else {
            return Default::default();
        };
        self.checked_with(ids, extended, &allowed, None, client)
    }
}

#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
pub struct Checked<I> {
    pub totals: Vec<Total<I>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub deferred: Vec<I>,
    #[serde(default)]
    pub checks: u32,
    #[serde(default)]
    pub denied: u32,
    #[serde(default)]
    pub unavailable: u32,
    #[serde(default)]
    pub rechecked: u32,
    #[serde(default)]
    pub check_us: u64,
}

#[cfg(windows)]
type DirectRead<'a, I> = dyn Fn(&[(I, Vec<I>)], Instant) -> Option<(u64, u32)> + Sync + 'a;

#[cfg(windows)]
impl<I: Key, S> Query<I, S> {
    // A second, smaller request can spend more time on large trees. All
    // proofs live only for this impersonation. Never resume a client offset.
    #[cfg(test)]
    fn authorized(
        &self,
        ids: &[I],
        extended: bool,
        allowed: &(impl Fn(I) -> bool + Sync),
    ) -> Checked<I> {
        self.checked_with(ids, extended, allowed, None, None)
    }

    fn checked_with(
        &self,
        ids: &[I],
        extended: bool,
        allowed: &(impl Fn(I) -> bool + Sync),
        reread: Option<&DirectRead<'_, I>>,
        client: Option<&std::fs::File>,
    ) -> Checked<I> {
        let limit = if extended { 65_536 } else { MAX_CHECKS };
        let duration = Duration::from_millis(if extended { 1500 } else { 100 });
        let start = Instant::now();
        let mut result = Checked::default();
        for &id in ids {
            let remaining = limit - result.checks as usize;
            if remaining == 0 || start.elapsed() >= duration {
                result.deferred.push(id);
                continue;
            }
            let plan = {
                let Ok(t) = self.table.try_read() else {
                    result.deferred.push(id);
                    continue;
                };
                if t.subtree_len(id) > remaining
                    || (reread.is_some() && !extended && t.subtree_len(id) == 0)
                {
                    result.deferred.push(id);
                    continue;
                }
                t.checked_plan(
                    id,
                    remaining,
                    &self.dirty,
                    &self.pending,
                    reread.is_some() && extended,
                )
            };
            let Some((total, checks, gaps)) = plan else {
                result.unavailable += 1;
                continue;
            };
            use std::sync::atomic::{AtomicU32, Ordering};
            let checking = Instant::now();
            let attempts = AtomicU32::new(0);
            let verified = windows::checked_chunks(&checks, 128, client, |group| {
                for &dir in group {
                    if start.elapsed() >= duration {
                        return None;
                    }
                    attempts.fetch_add(1, Ordering::Relaxed);
                    if !allowed(dir) {
                        return None;
                    }
                }
                Some((0, 0))
            });
            result.check_us += checking.elapsed().as_micros() as u64;
            result.checks += attempts.into_inner();
            if verified.is_none() {
                if start.elapsed() >= duration {
                    result.deferred.push(id);
                } else {
                    result.denied += 1;
                }
                continue;
            }
            let mut final_total = total.clone();
            if !gaps.is_empty() {
                let sums = windows::checked_chunks(&gaps, 8, client, |part| {
                    reread?(part, start + duration)
                });
                let Some((bytes, files)) = sums.and_then(|(b, f)| {
                    Some((total.bytes.checked_add(b)?, total.files.checked_add(f)?))
                }) else {
                    if start.elapsed() >= duration {
                        result.deferred.push(id);
                    } else {
                        result.unavailable += 1;
                    }
                    continue;
                };
                result.rechecked += gaps.len() as u32;
                final_total.bytes = bytes;
                final_total.files = files;
            }
            // Recheck the tree after long-running checks, without holding
            // the index lock over any filesystem calls.
            if extended
                && !self.table.try_read().is_ok_and(|t| {
                    t.checked_plan(
                        id,
                        checks.len(),
                        &self.dirty,
                        &self.pending,
                        reread.is_some(),
                    )
                    .is_some_and(|(now, dirs, current)| {
                        now == total && dirs == checks && gaps == current
                    })
                })
            {
                result.unavailable += 1;
                continue;
            }
            result.totals.push(final_total);
        }

        result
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
    pub static SEARCH_FIXTURE_DIR: OnceLock<std::path::PathBuf> = OnceLock::new();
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

#[cfg(all(test, windows))]
#[test]
fn size_table_loads_are_serialized_and_cancelled_waiters_skip_io() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let running = AtomicUsize::new(0);
    std::thread::scope(|s| {
        for _ in 0..3 {
            s.spawn(|| {
                load_one_at_a_time(
                    || true,
                    || {
                        assert_eq!(running.fetch_add(1, Ordering::SeqCst), 0);
                        std::thread::sleep(Duration::from_millis(10));
                        running.fetch_sub(1, Ordering::SeqCst);
                        Some(())
                    },
                )
            });
        }
    });
    assert_eq!(
        load_one_at_a_time::<()>(|| false, || panic!("cancelled")),
        None
    );
}
