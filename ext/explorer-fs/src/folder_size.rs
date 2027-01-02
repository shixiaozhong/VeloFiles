use std::collections::{HashMap, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};

use crate::size_cache::{CACHE, Total};
use crate::types::{FolderSizeEntry, FolderSizeJobProgress};
use nsh_core::prelude::Stop;
use tokio::sync::mpsc;

struct FolderSizeState {
    done: bool,
    cancelled: bool,
    completed_folders: u32,
    ready: Vec<FolderSizeEntry>,
    wake: Option<mpsc::Sender<()>>,
}

impl FolderSizeState {
    fn notify(&self) {
        if let Some(wake) = &self.wake {
            // A queued wake already covers every entry not yet drained.
            let _ = wake.try_send(());
        }
    }

    fn finish(&mut self, cancelled: bool) {
        self.cancelled = cancelled;
        self.done = true;
        self.notify();
        self.wake = None;
    }
}

struct WorkQueueState {
    items: VecDeque<Arc<FolderAccum>>,
    active_workers: usize,
}

struct WorkQueue {
    state: Mutex<WorkQueueState>,
    cvar: Condvar,
}

impl WorkQueue {
    fn new(initial: VecDeque<Arc<FolderAccum>>) -> Self {
        Self {
            state: Mutex::new(WorkQueueState {
                items: initial,
                active_workers: 0,
            }),
            cvar: Condvar::new(),
        }
    }

    fn notify_all(&self) {
        let _guard = self.state.lock();
        self.cvar.notify_all();
    }
}

struct FolderAccum {
    path: PathBuf,
    parent: Option<Arc<FolderAccum>>,
    incomplete: AtomicBool,
    bytes: AtomicU64,
    file_count: AtomicU32,
    pending_dirs: AtomicUsize,
}

impl FolderAccum {
    fn new(path: PathBuf, parent: Option<Arc<Self>>) -> Arc<Self> {
        Arc::new(Self {
            path,
            parent,
            incomplete: AtomicBool::new(false),
            bytes: AtomicU64::new(0),
            file_count: AtomicU32::new(0),
            pending_dirs: AtomicUsize::new(1),
        })
    }
}

struct FolderSizeJob {
    id: u32,
    total_folders: u32,
    cancel: Arc<AtomicBool>,
    queue: Arc<WorkQueue>,
    state: Mutex<FolderSizeState>,
}

static NEXT_FOLDER_SIZE_JOB_ID: AtomicU32 = AtomicU32::new(1);
static FOLDER_SIZE_JOBS: OnceLock<Mutex<HashMap<u32, Arc<FolderSizeJob>>>> = OnceLock::new();

fn jobs_map() -> &'static Mutex<HashMap<u32, Arc<FolderSizeJob>>> {
    FOLDER_SIZE_JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}

struct DirScanOutcome {
    incomplete: bool,
    bytes: u64,
    file_count: u32,
    subdirs: Vec<PathBuf>,
}

#[cfg(windows)]
fn build_win32_search_pattern(dir: &Path) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;

    let raw = dir.as_os_str();
    let mut wide: Vec<u16> = raw.encode_wide().collect();
    // Normalize forward slashes to backslashes for Win32 FindFirstFileExW.
    for ch in &mut wide {
        if *ch == b'/' as u16 {
            *ch = b'\\' as u16;
        }
    }
    while wide.len() > 1 && *wide.last().unwrap() == b'\\' as u16 {
        // Keep trailing slash on drive root like `C:\`.
        if wide.len() == 3 && wide[1] == b':' as u16 {
            break;
        }
        wide.pop();
    }

    let already_extended = wide.len() >= 4
        && wide[0] == b'\\' as u16
        && wide[1] == b'\\' as u16
        && (wide[2] == b'?' as u16 || wide[2] == b'.' as u16)
        && wide[3] == b'\\' as u16;

    // Prepend extended-length prefix when approaching MAX_PATH so deep trees never fail.
    if !already_extended && wide.len() >= 240 {
        let is_unc = wide.len() >= 2 && wide[0] == b'\\' as u16 && wide[1] == b'\\' as u16;
        let mut prefixed = Vec::with_capacity(wide.len() + 10);
        if is_unc {
            for &b in b"\\\\?\\UNC\\" {
                prefixed.push(b as u16);
            }
            prefixed.extend_from_slice(&wide[2..]);
        } else {
            for &b in b"\\\\?\\" {
                prefixed.push(b as u16);
            }
            prefixed.extend_from_slice(&wide);
        }
        wide = prefixed;
    }

    if wide.last().copied() != Some(b'\\' as u16) {
        wide.push(b'\\' as u16);
    }
    wide.push(b'*' as u16);
    wide.push(0);
    wide
}

/// Scans a single directory level on Windows using `FindFirstFileExW(FindExInfoBasic,
/// FIND_FIRST_EX_LARGE_FETCH)` — avoids 8.3 name generation, uses large kernel buffers, and
/// reads file sizes & attributes directly from `WIN32_FIND_DATAW` with zero per-file syscalls.
#[cfg(windows)]
fn scan_single_dir(dir: &Path, cancel: &AtomicBool) -> Option<DirScanOutcome> {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;
    use windows::Win32::Foundation::INVALID_HANDLE_VALUE;
    use windows::Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT, FIND_FIRST_EX_LARGE_FETCH,
        FindClose, FindExInfoBasic, FindExSearchNameMatch, FindFirstFileExW, FindNextFileW,
        WIN32_FIND_DATAW,
    };
    use windows::core::PCWSTR;

    const IO_REPARSE_TAG_MOUNT_POINT: u32 = 0xA000_0003;
    const IO_REPARSE_TAG_SYMLINK: u32 = 0xA000_000C;

    if cancel.load(Ordering::Relaxed) {
        return None;
    }

    let pattern = build_win32_search_pattern(dir);
    let mut data = WIN32_FIND_DATAW::default();
    let handle = unsafe {
        FindFirstFileExW(
            PCWSTR(pattern.as_ptr()),
            FindExInfoBasic,
            (&mut data as *mut WIN32_FIND_DATAW).cast(),
            FindExSearchNameMatch,
            None,
            FIND_FIRST_EX_LARGE_FETCH,
        )
    };
    let handle = match handle {
        Ok(h) => h,
        Err(error) => {
            return Some(DirScanOutcome {
                // A valid, empty directory can have no matching entries.
                incomplete: error.code()
                    != windows::Win32::Foundation::ERROR_FILE_NOT_FOUND.to_hresult()
                    || !dir.is_dir(),
                bytes: 0,
                file_count: 0,
                subdirs: Vec::new(),
            });
        }
    };
    if handle == INVALID_HANDLE_VALUE {
        return Some(DirScanOutcome {
            incomplete: true,
            bytes: 0,
            file_count: 0,
            subdirs: Vec::new(),
        });
    }

    struct FindHandleGuard(windows::Win32::Foundation::HANDLE);
    impl Drop for FindHandleGuard {
        fn drop(&mut self) {
            let _ = unsafe { FindClose(self.0) };
        }
    }
    let _guard = FindHandleGuard(handle);
    let incomplete;

    let mut bytes = 0u64;
    let mut file_count = 0u32;
    let mut subdirs = Vec::new();
    let mut inspected = 0u32;

    loop {
        inspected = inspected.wrapping_add(1);
        if inspected & 63 == 0 && cancel.load(Ordering::Relaxed) {
            return None;
        }

        let name = &data.cFileName;
        let is_dot =
            name[0] == b'.' as u16 && (name[1] == 0 || (name[1] == b'.' as u16 && name[2] == 0));

        if !is_dot {
            let attrs = data.dwFileAttributes;
            let is_reparse = (attrs & FILE_ATTRIBUTE_REPARSE_POINT.0) != 0;
            let is_symlink_or_junction = is_reparse
                && matches!(
                    data.dwReserved0,
                    IO_REPARSE_TAG_SYMLINK | IO_REPARSE_TAG_MOUNT_POINT
                );

            if !is_symlink_or_junction {
                if (attrs & FILE_ATTRIBUTE_DIRECTORY.0) != 0 {
                    let len = name.iter().position(|&c| c == 0).unwrap_or(name.len());
                    let os_name = OsString::from_wide(&name[..len]);
                    subdirs.push(dir.join(os_name));
                } else {
                    file_count = file_count.saturating_add(1);
                    let size = ((data.nFileSizeHigh as u64) << 32) | (data.nFileSizeLow as u64);
                    bytes = bytes.saturating_add(size);
                }
            }
        }

        if let Err(error) = unsafe { FindNextFileW(handle, &mut data) } {
            incomplete =
                error.code() != windows::Win32::Foundation::ERROR_NO_MORE_FILES.to_hresult();
            break;
        }
    }

    Some(DirScanOutcome {
        incomplete,
        bytes,
        file_count,
        subdirs,
    })
}

#[cfg(not(windows))]
fn scan_single_dir(dir: &Path, cancel: &AtomicBool) -> Option<DirScanOutcome> {
    if cancel.load(Ordering::Relaxed) {
        return None;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return Some(DirScanOutcome {
            incomplete: true,
            bytes: 0,
            file_count: 0,
            subdirs: Vec::new(),
        });
    };

    let mut bytes = 0u64;
    let mut file_count = 0u32;
    let mut subdirs = Vec::new();
    let mut inspected = 0u32;

    let mut incomplete = false;
    for item in entries {
        let Ok(item) = item else {
            incomplete = true;
            continue;
        };
        inspected = inspected.wrapping_add(1);
        if inspected & 63 == 0 && cancel.load(Ordering::Relaxed) {
            return None;
        }
        let Ok(ft) = item.file_type() else {
            incomplete = true;
            continue;
        };
        if ft.is_symlink() {
            continue;
        }
        if ft.is_dir() {
            subdirs.push(item.path());
        } else if let Ok(meta) = item.metadata() {
            file_count = file_count.saturating_add(1);
            bytes = bytes.saturating_add(meta.len());
        } else {
            incomplete = true;
        }
    }

    Some(DirScanOutcome {
        incomplete,
        bytes,
        file_count,
        subdirs,
    })
}

fn emit_completed_folder(job: &FolderSizeJob, entry: FolderSizeEntry) {
    if let Ok(mut guard) = job.state.lock() {
        guard.ready.push(entry);
        guard.completed_folders = guard.completed_folders.saturating_add(1);
        if guard.ready.len() == 1 {
            guard.notify();
        }
    }
}

// The last child owns propagation. Only requested roots publish UI progress.
fn complete(job: &FolderSizeJob, mut dir: Arc<FolderAccum>, epoch: Option<u64>, mut cached: bool) {
    loop {
        let total = Total {
            bytes: dir.bytes.load(Ordering::Acquire),
            files: dir.file_count.load(Ordering::Acquire),
        };
        let incomplete = dir.incomplete.load(Ordering::Acquire);
        if !incomplete
            && !cached
            && let Some(epoch) = epoch
        {
            CACHE.lock().unwrap().insert(epoch, &dir.path, total);
        }
        let Some(parent) = dir.parent.clone() else {
            emit_completed_folder(
                job,
                FolderSizeEntry {
                    path: dir.path.to_string_lossy().into_owned(),
                    bytes: total.bytes as f64,
                    file_count: total.files,
                    incomplete,
                },
            );
            return;
        };
        if incomplete {
            parent.incomplete.store(true, Ordering::Relaxed);
        }
        parent.bytes.fetch_add(total.bytes, Ordering::Relaxed);
        parent.file_count.fetch_add(total.files, Ordering::Relaxed);
        if parent.pending_dirs.fetch_sub(1, Ordering::AcqRel) != 1 {
            return;
        }
        dir = parent;
        cached = false;
    }
}

fn worker_loop(job: Arc<FolderSizeJob>, epoch: Option<u64>) {
    // This worker owns its thread until exit. Never change a UI or shared pool thread.
    #[cfg(windows)]
    {
        use windows::Win32::System::Threading::{
            GetCurrentThread, SetThreadPriority, THREAD_MODE_BACKGROUND_BEGIN,
        };
        if let Err(err) =
            unsafe { SetThreadPriority(GetCurrentThread(), THREAD_MODE_BACKGROUND_BEGIN) }
        {
            eprintln!("Failed to lower background scan priority: {err}");
        }
    }
    loop {
        let next_item = {
            let Ok(mut guard) = job.queue.state.lock() else {
                return;
            };
            loop {
                if job.cancel.load(Ordering::Relaxed) {
                    return;
                }
                if let Some(item) = guard.items.pop_front() {
                    guard.active_workers += 1;
                    break Some(item);
                }
                if guard.active_workers == 0 {
                    break None;
                }
                guard = match job.queue.cvar.wait(guard) {
                    Ok(g) => g,
                    Err(_) => return,
                };
            }
        };

        let Some(mut dir) = next_item else { return };
        // Follow one child locally and offer the other branches to idle workers.
        loop {
            if job.cancel.load(Ordering::Relaxed) {
                break;
            }
            let hit = epoch.and_then(|_| CACHE.lock().unwrap().get(&dir.path));
            if let Some(total) = hit {
                dir.bytes.store(total.bytes, Ordering::Relaxed);
                dir.file_count.store(total.files, Ordering::Relaxed);
                complete(&job, dir, epoch, true);
                break;
            }
            let Some(mut outcome) = scan_single_dir(&dir.path, &job.cancel) else {
                break;
            };
            dir.bytes.store(outcome.bytes, Ordering::Relaxed);
            dir.file_count.store(outcome.file_count, Ordering::Relaxed);
            dir.incomplete.store(outcome.incomplete, Ordering::Relaxed);
            dir.pending_dirs
                .store(outcome.subdirs.len(), Ordering::Relaxed);
            let Some(next) = outcome.subdirs.pop() else {
                complete(&job, dir, epoch, false);
                break;
            };
            if !outcome.subdirs.is_empty() {
                let mut guard = job.queue.state.lock().unwrap();
                guard.items.extend(
                    outcome
                        .subdirs
                        .into_iter()
                        .map(|path| FolderAccum::new(path, Some(dir.clone()))),
                );
                drop(guard);
                job.queue.cvar.notify_all();
            }
            dir = FolderAccum::new(next, Some(dir));
        }
        if let Ok(mut guard) = job.queue.state.lock() {
            guard.active_workers = guard.active_workers.saturating_sub(1);
            if guard.items.is_empty() && guard.active_workers == 0 {
                job.queue.cvar.notify_all();
            }
        }
    }
}

fn run_folder_size_job(job: Arc<FolderSizeJob>, paths: Vec<String>, epoch: Option<u64>) {
    let mut initial_work = VecDeque::new();

    for raw_path in paths {
        if job.cancel.load(Ordering::Relaxed) {
            if let Ok(mut guard) = job.state.lock() {
                guard.finish(true);
            }
            return;
        }

        let dir = Path::new(&raw_path);
        let is_valid_dir = fs::symlink_metadata(dir)
            .map(|m| !m.file_type().is_symlink() && m.is_dir())
            .unwrap_or(false);

        if !is_valid_dir {
            emit_completed_folder(
                &job,
                FolderSizeEntry {
                    path: raw_path,
                    incomplete: true,
                    bytes: 0.0,
                    file_count: 0,
                },
            );
            continue;
        }

        initial_work.push_back(FolderAccum::new(PathBuf::from(raw_path), None));
    }

    if !initial_work.is_empty() {
        if let Ok(mut guard) = job.queue.state.lock() {
            guard.items = initial_work;
        }
        let worker_count = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(2)
            .clamp(2, 4);

        let mut handles = Vec::with_capacity(worker_count - 1);
        for _ in 1..worker_count {
            let job_clone = Arc::clone(&job);
            if let Ok(handle) = std::thread::Builder::new()
                .name("folder-size".to_owned())
                .spawn(move || worker_loop(job_clone, epoch))
            {
                handles.push(handle);
            }
        }

        worker_loop(Arc::clone(&job), epoch);

        for handle in handles {
            let _ = handle.join();
        }
    }

    if let Ok(mut guard) = job.state.lock() {
        guard.finish(job.cancel.load(Ordering::Relaxed));
    }
}

fn register_job(total_folders: u32) -> Arc<FolderSizeJob> {
    let job_id = NEXT_FOLDER_SIZE_JOB_ID.fetch_add(1, Ordering::Relaxed);
    let job = Arc::new(FolderSizeJob {
        id: job_id,
        total_folders,
        cancel: Arc::new(AtomicBool::new(false)),
        queue: Arc::new(WorkQueue::new(VecDeque::new())),
        state: Mutex::new(FolderSizeState {
            done: total_folders == 0,
            cancelled: false,
            completed_folders: 0,
            ready: Vec::new(),
            wake: None,
        }),
    });

    if let Ok(mut guard) = jobs_map().lock() {
        guard.insert(job_id, Arc::clone(&job));
    }
    job
}

/// Starts a background recursive size calculation job for `paths` and returns its `job_id`.
pub fn start_folder_size_job(paths: Vec<String>) -> u32 {
    start_job(paths, false)
}

pub fn start_job(paths: Vec<String>, indexed: bool) -> u32 {
    let epoch = indexed.then(|| CACHE.lock().unwrap().epoch);
    let job = register_job(paths.len() as u32);
    let job_id = job.id;
    if !paths.is_empty() {
        std::thread::spawn(move || {
            run_folder_size_job(job, paths, epoch);
        });
    }

    job_id
}

/// One subscriber per job, matching the single reader that drains ready entries.
/// The reader takes its initial snapshot after subscribing, even for a finished job.
pub fn subscribe(job_id: u32) -> Result<(mpsc::Receiver<()>, Stop), String> {
    let job = jobs_map()
        .lock()
        .ok()
        .and_then(|jobs| jobs.get(&job_id).cloned())
        .ok_or("Folder size job is unavailable")?;
    let mut state = job
        .state
        .lock()
        .map_err(|_| "Folder size state is unavailable")?;
    let (tx, rx) = mpsc::channel(1);
    if state.done {
        return Ok((rx, Stop::default()));
    }
    if state.wake.is_some() {
        return Err("Folder size job already has a listener".into());
    }
    state.wake = Some(tx);
    let job = Arc::downgrade(&job);
    let stop = Stop::new(move || {
        if let Some(job) = job.upgrade()
            && let Ok(mut state) = job.state.lock()
        {
            state.wake = None;
        }
    });
    Ok((rx, stop))
}

/// Polls progress for a background folder-size job and drains newly finished folder entries.
pub fn poll_folder_size_job(job_id: u32) -> Option<FolderSizeJobProgress> {
    let job = jobs_map()
        .lock()
        .ok()
        .and_then(|guard| guard.get(&job_id).cloned())?;
    let mut guard = job.state.lock().ok()?;
    let newly_completed = std::mem::take(&mut guard.ready);
    Some(FolderSizeJobProgress {
        job_id: job.id,
        done: guard.done,
        cancelled: guard.cancelled,
        total_folders: job.total_folders,
        completed_folders: guard.completed_folders,
        newly_completed,
    })
}

/// Requests cancellation of an active background folder-size job.
pub fn cancel_folder_size_job(job_id: u32) {
    if let Ok(guard) = jobs_map().lock()
        && let Some(job) = guard.get(&job_id)
    {
        job.cancel.store(true, Ordering::Relaxed);
        job.queue.notify_all();
    }
}

/// Cancels if still running and releases memory held by a background folder-size job.
pub fn release_folder_size_job(job_id: u32) {
    if let Ok(mut guard) = jobs_map().lock()
        && let Some(job) = guard.remove(&job_id)
    {
        job.cancel.store(true, Ordering::Relaxed);
        job.queue.notify_all();
    }
}

/// Cancels and releases all active background folder-size jobs.
pub fn cancel_all_folder_size_jobs() {
    if let Ok(mut guard) = jobs_map().lock() {
        for (_, job) in guard.drain() {
            job.cancel.store(true, Ordering::Relaxed);
            job.queue.notify_all();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use mpsc::error::TryRecvError;

    fn scan_indexed(root: &Path) -> FolderSizeEntry {
        let id = start_job(vec![root.to_string_lossy().into_owned()], true);
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        loop {
            assert!(std::time::Instant::now() < deadline);
            let mut result = poll_folder_size_job(id).unwrap();
            if let Some(entry) = result.newly_completed.pop() {
                assert_eq!(result.total_folders, 1);
                assert_eq!(result.completed_folders, 1);
                release_folder_size_job(id);
                return entry;
            }
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
    }

    #[test]
    fn scan_distinguishes_empty_unavailable_and_partial_totals() {
        let root = std::env::temp_dir().join(format!("vf-scan-partial-{}", std::process::id()));
        let empty = root.join("empty");
        fs::create_dir(&root).unwrap();
        fs::create_dir(&empty).unwrap();
        assert!(!scan_indexed(&empty).incomplete);
        let denied = root.join("unavailable");
        assert!(scan_indexed(&denied).incomplete);
        // Simulate a child disappearing between enumeration and traversal.
        let job = register_job(1);
        let parent = FolderAccum::new(root.clone(), None);
        parent.bytes.store(12, Ordering::Relaxed);
        let child = FolderAccum::new(denied.clone(), Some(parent));
        child.incomplete.store(
            scan_single_dir(&denied, &job.cancel).unwrap().incomplete,
            Ordering::Relaxed,
        );
        let epoch = CACHE.lock().unwrap().epoch;
        complete(&job, child, Some(epoch), false);
        let entry = poll_folder_size_job(job.id)
            .unwrap()
            .newly_completed
            .pop()
            .unwrap();
        assert!(entry.incomplete);
        assert_eq!(entry.bytes, 12.0);
        assert!(CACHE.lock().unwrap().get(&root).is_none());
        release_folder_size_job(job.id);
        fs::remove_dir(empty).unwrap();
        fs::remove_dir(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "changes list permissions on an isolated temporary directory"]
    fn folder_size_retries_after_access_is_restored() {
        fn access(path: &Path, blocked: bool) -> bool {
            let tool =
                PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32/icacls.exe");
            let args = if blocked {
                ["/deny", "*S-1-1-0:(RD)"]
            } else {
                ["/remove:d", "*S-1-1-0"]
            };
            std::process::Command::new(tool)
                .arg(path)
                .args(args)
                .output()
                .is_ok_and(|out| out.status.success())
        }
        struct Fixture(PathBuf);
        impl Drop for Fixture {
            fn drop(&mut self) {
                let child = self.0.join("restricted");
                let _ = access(&child, false);
                let _ = fs::remove_file(child.join("hidden"));
                let _ = fs::remove_file(self.0.join("visible"));
                let _ = fs::remove_dir(child);
                let _ = fs::remove_dir(&self.0);
            }
        }
        let root = std::env::temp_dir().join(format!("vf-size-acl-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let _fixture = Fixture(root.clone());
        let child = root.join("restricted");
        fs::create_dir(&child).unwrap();
        fs::write(root.join("visible"), b"abc").unwrap();
        fs::write(child.join("hidden"), b"defg").unwrap();
        assert!(access(&child, true));
        let denied = scan_indexed(&child);
        assert!(denied.incomplete && denied.file_count == 0);
        let partial = scan_indexed(&root);
        assert!(partial.incomplete && partial.bytes == 3.0);
        assert!(access(&child, false));
        let full = scan_indexed(&root);
        assert!(!full.incomplete && full.bytes == 7.0 && full.file_count == 2);
    }

    #[test]
    fn scan_reuses_complete_children_and_only_recounts_dirty_branches() {
        let _guard = crate::size_cache::CACHE_TEST.lock().unwrap();
        let root = std::env::temp_dir().join(format!("velofiles-cache-{}", std::process::id()));
        let a = root.join("a");
        let b = root.join("b");
        let leaf = a.join("leaf");
        fs::create_dir_all(&leaf).unwrap();
        fs::create_dir_all(&b).unwrap();
        fs::write(leaf.join("file"), b"123").unwrap();
        fs::write(b.join("file"), b"4567").unwrap();
        let first = scan_indexed(&root);
        assert_eq!((first.bytes, first.file_count), (7.0, 2));
        assert_eq!(CACHE.lock().unwrap().get(&leaf).unwrap().bytes, 3);
        fs::write(leaf.join("file"), b"changed").unwrap();
        assert_eq!(scan_indexed(&leaf).bytes, 3.0);
        crate::size_cache::forget(vec![leaf.join("file").to_string_lossy().into_owned()]);
        assert!(CACHE.lock().unwrap().get(&a).is_none());
        assert!(CACHE.lock().unwrap().get(&root).is_none());
        assert_eq!(CACHE.lock().unwrap().get(&b).unwrap().bytes, 4);
        let updated = scan_indexed(&root);
        assert_eq!((updated.bytes, updated.file_count), (11.0, 2));
        crate::size_cache::forget(vec![root.to_string_lossy().into_owned()]);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn folder_size_notifications_coalesce_until_drained_and_wake_on_finish() {
        let job = register_job(2);
        let (mut rx, _stop) = subscribe(job.id).unwrap();
        assert_eq!(rx.try_recv(), Err(TryRecvError::Empty));
        for path in ["a", "b"] {
            emit_completed_folder(
                &job,
                FolderSizeEntry {
                    path: path.into(),
                    incomplete: false,
                    bytes: 0.0,
                    file_count: 0,
                },
            );
        }
        assert_eq!(rx.try_recv(), Ok(()));
        assert_eq!(rx.try_recv(), Err(TryRecvError::Empty));
        let snapshot = poll_folder_size_job(job.id).unwrap();
        assert_eq!(snapshot.newly_completed.len(), 2);
        assert!(!snapshot.done);
        job.state.lock().unwrap().finish(false);
        assert_eq!(rx.try_recv(), Ok(()));
        assert_eq!(rx.try_recv(), Err(TryRecvError::Disconnected));
        assert!(poll_folder_size_job(job.id).unwrap().done);
        release_folder_size_job(job.id);
    }

    #[test]
    fn folder_size_unsubscribe_does_not_cancel_the_scan() {
        let job = register_job(1);
        let (mut rx, stop) = subscribe(job.id).unwrap();
        drop(stop);
        assert_eq!(rx.try_recv(), Err(TryRecvError::Disconnected));
        assert!(!job.cancel.load(Ordering::Relaxed));
        let (mut rx, _stop) = subscribe(job.id).unwrap();
        job.state.lock().unwrap().finish(true);
        assert_eq!(rx.try_recv(), Ok(()));
        assert!(poll_folder_size_job(job.id).unwrap().cancelled);
        let (mut late, _) = subscribe(job.id).unwrap();
        assert_eq!(late.try_recv(), Err(TryRecvError::Disconnected));
        release_folder_size_job(job.id);
    }
}
