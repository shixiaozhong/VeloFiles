use std::collections::{HashMap, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread;
use std::time::Instant;

use crate::tree::{DiskArena, classify_category};
use crate::types::{DiskNodeView, ScanProgress};

const MAX_RETAINED_SCANS: usize = 8;

struct ScannedEntry {
    name: String,
    path_str: String,
    path_buf: PathBuf,
    is_dir: bool,
    size: u64,
    category: &'static str,
}

struct WorkQueue {
    queue: VecDeque<(usize, PathBuf)>,
    active_workers: usize,
    finished: bool,
}

#[derive(Clone)]
enum ScanLifecycle {
    Scanning,
    Done,
    Cancelled,
    Error(String),
}

struct ScanJob {
    id: u32,
    root_path: String,
    started_at: Instant,
    cancel: AtomicBool,
    scanned_files: AtomicU64,
    scanned_dirs: AtomicU64,
    scanned_bytes: AtomicU64,
    skipped_errors: AtomicU64,
    finished_ms: Mutex<Option<f64>>,
    status: Mutex<ScanLifecycle>,
    arena: Mutex<Option<DiskArena>>,
}

static NEXT_SCAN_ID: AtomicU32 = AtomicU32::new(1);

fn registry() -> &'static Mutex<HashMap<u32, Arc<ScanJob>>> {
    static MAP: OnceLock<Mutex<HashMap<u32, Arc<ScanJob>>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

fn is_reparse_point(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}

fn read_directory_entries(dir_path: &Path, job: &ScanJob) -> (Vec<ScannedEntry>, u64) {
    let mut entries = Vec::new();
    let mut local_errors = 0u64;

    let read_dir = match fs::read_dir(dir_path) {
        Ok(rd) => rd,
        Err(_) => return (entries, 1),
    };

    for entry_res in read_dir {
        if job.cancel.load(Ordering::Relaxed) {
            break;
        }
        let Ok(entry) = entry_res else {
            local_errors += 1;
            continue;
        };
        let child_path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        let Ok(meta) = fs::symlink_metadata(&child_path) else {
            local_errors += 1;
            continue;
        };
        // Skip junctions & symbolic links so directory graphs cannot cycle or double-count.
        if meta.file_type().is_symlink() || is_reparse_point(&meta) {
            continue;
        }
        let path_str = child_path.to_string_lossy().into_owned();
        if meta.is_dir() {
            job.scanned_dirs.fetch_add(1, Ordering::Relaxed);
            entries.push(ScannedEntry {
                name,
                path_str,
                path_buf: child_path,
                is_dir: true,
                size: 0,
                category: "folder",
            });
        } else {
            let size = meta.len();
            let ext = child_path
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.to_ascii_lowercase())
                .unwrap_or_default();
            let category = classify_category(&ext);
            job.scanned_files.fetch_add(1, Ordering::Relaxed);
            job.scanned_bytes.fetch_add(size, Ordering::Relaxed);
            entries.push(ScannedEntry {
                name,
                path_str,
                path_buf: child_path,
                is_dir: false,
                size,
                category,
            });
        }
    }

    (entries, local_errors)
}

fn finish_job(job: &ScanJob, lifecycle: ScanLifecycle, arena: Option<DiskArena>) {
    if let Some(a) = arena
        && let Ok(mut guard) = job.arena.lock()
    {
        *guard = Some(a);
    }
    if let Ok(mut ms) = job.finished_ms.lock()
        && ms.is_none()
    {
        *ms = Some(job.started_at.elapsed().as_secs_f64() * 1000.0);
    }
    if let Ok(mut st) = job.status.lock() {
        *st = lifecycle;
    }
}

fn run_scan_worker(job: Arc<ScanJob>, root: PathBuf) {
    let root_meta = match fs::symlink_metadata(&root) {
        Ok(m) => m,
        Err(e) => {
            finish_job(
                &job,
                ScanLifecycle::Error(format!("Could not access “{}”: {e}", job.root_path)),
                None,
            );
            return;
        }
    };
    if !root_meta.is_dir() {
        finish_job(
            &job,
            ScanLifecycle::Error(format!("“{}” is not a directory.", job.root_path)),
            None,
        );
        return;
    }

    let worker_count = thread::available_parallelism()
        .map(|n| n.get().clamp(2, 8))
        .unwrap_or(4);

    let shared_q = Arc::new((
        Mutex::new(WorkQueue {
            queue: VecDeque::from([(0usize, root)]),
            active_workers: 0,
            finished: false,
        }),
        Condvar::new(),
    ));
    let arena_lock = Arc::new(Mutex::new(DiskArena::new(&job.root_path)));

    let mut handles = Vec::with_capacity(worker_count);
    for _ in 0..worker_count {
        let q_pair = Arc::clone(&shared_q);
        let j = Arc::clone(&job);
        let a_lock = Arc::clone(&arena_lock);
        handles.push(thread::spawn(move || {
            loop {
                let (dir_id, dir_path) = {
                    let (lock, cv) = &*q_pair;
                    let mut guard = match lock.lock() {
                        Ok(g) => g,
                        Err(_) => return,
                    };
                    loop {
                        if j.cancel.load(Ordering::Acquire) {
                            guard.finished = true;
                            cv.notify_all();
                            return;
                        }
                        if let Some(next) = guard.queue.pop_front() {
                            guard.active_workers += 1;
                            break next;
                        }
                        if guard.active_workers == 0 || guard.finished {
                            guard.finished = true;
                            cv.notify_all();
                            return;
                        }
                        guard = match cv.wait(guard) {
                            Ok(g) => g,
                            Err(_) => return,
                        };
                    }
                };

                let (entries, errors) = read_directory_entries(&dir_path, &j);
                if errors > 0 {
                    j.skipped_errors.fetch_add(errors, Ordering::Relaxed);
                }

                let mut subdirs: Vec<(usize, PathBuf)> = Vec::new();
                if !j.cancel.load(Ordering::Acquire)
                    && let Ok(mut arena) = a_lock.lock()
                {
                    for item in entries {
                        let node_id = arena.add_node(
                            dir_id,
                            item.name,
                            item.path_str,
                            item.is_dir,
                            item.size,
                            item.category,
                        );
                        if item.is_dir {
                            subdirs.push((node_id, item.path_buf));
                        }
                    }
                }

                let (lock, cv) = &*q_pair;
                if let Ok(mut guard) = lock.lock() {
                    guard.active_workers = guard.active_workers.saturating_sub(1);
                    if !subdirs.is_empty() && !guard.finished && !j.cancel.load(Ordering::Acquire) {
                        for sub in subdirs {
                            guard.queue.push_back(sub);
                        }
                        cv.notify_all();
                    } else if guard.queue.is_empty() && guard.active_workers == 0 {
                        guard.finished = true;
                        cv.notify_all();
                    }
                }
            }
        }));
    }

    for h in handles {
        let _ = h.join();
    }

    if job.cancel.load(Ordering::Acquire) {
        finish_job(&job, ScanLifecycle::Cancelled, None);
        return;
    }

    let Ok(mut arena) = arena_lock.lock() else {
        finish_job(
            &job,
            ScanLifecycle::Error("Directory scan lock poisoned".to_owned()),
            None,
        );
        return;
    };
    let mut completed = std::mem::replace(&mut *arena, DiskArena::new(&job.root_path));
    drop(arena);
    completed.finalize();
    finish_job(&job, ScanLifecycle::Done, Some(completed));
}

fn prune_finished_jobs(map: &mut HashMap<u32, Arc<ScanJob>>) {
    if map.len() < MAX_RETAINED_SCANS {
        return;
    }
    let mut finished_ids: Vec<u32> = map
        .iter()
        .filter_map(|(&id, job)| {
            let is_done = job
                .status
                .lock()
                .map(|s| !matches!(*s, ScanLifecycle::Scanning))
                .unwrap_or(true);
            is_done.then_some(id)
        })
        .collect();
    finished_ids.sort_unstable();
    while map.len() >= MAX_RETAINED_SCANS
        && let Some(oldest) = finished_ids.first().copied()
    {
        finished_ids.remove(0);
        map.remove(&oldest);
    }
}

/// Starts an asynchronous multi-threaded directory space scan rooted at `root_path`.
pub fn start_scan(root_path: String) -> Result<u32, String> {
    let trimmed = root_path.trim();
    if trimmed.is_empty() {
        return Err("Root path cannot be empty.".to_owned());
    }
    let clean_root = trimmed.to_owned();
    let root_buf = PathBuf::from(&clean_root);
    let scan_id = NEXT_SCAN_ID.fetch_add(1, Ordering::AcqRel);

    let job = Arc::new(ScanJob {
        id: scan_id,
        root_path: clean_root,
        started_at: Instant::now(),
        cancel: AtomicBool::new(false),
        scanned_files: AtomicU64::new(0),
        scanned_dirs: AtomicU64::new(0),
        scanned_bytes: AtomicU64::new(0),
        skipped_errors: AtomicU64::new(0),
        finished_ms: Mutex::new(None),
        status: Mutex::new(ScanLifecycle::Scanning),
        arena: Mutex::new(None),
    });

    if let Ok(mut map) = registry().lock() {
        prune_finished_jobs(&mut map);
        map.insert(scan_id, Arc::clone(&job));
    }

    thread::spawn(move || {
        run_scan_worker(job, root_buf);
    });

    Ok(scan_id)
}

/// Cancels an active scan job.
pub fn cancel_scan(scan_id: u32) {
    if let Ok(map) = registry().lock()
        && let Some(job) = map.get(&scan_id)
    {
        job.cancel.store(true, Ordering::Release);
    }
}

/// Cancels and drops all active or completed scan jobs.
pub fn cancel_all() {
    if let Ok(mut map) = registry().lock() {
        for job in map.values() {
            job.cancel.store(true, Ordering::Release);
        }
        map.clear();
    }
}

/// Polls current progress and totals for a scan job.
pub fn poll_status(scan_id: u32) -> ScanProgress {
    let job = registry()
        .lock()
        .ok()
        .and_then(|map| map.get(&scan_id).cloned());
    let Some(job) = job else {
        return ScanProgress {
            scan_id,
            state: "error".to_owned(),
            root_path: String::new(),
            scanned_files: 0.0,
            scanned_dirs: 0.0,
            scanned_bytes: 0.0,
            skipped_errors: 0.0,
            elapsed_ms: 0.0,
            error: Some("Scan session was not found.".to_owned()),
        };
    };

    let (state, error) = match job.status.lock().map(|s| s.clone()) {
        Ok(ScanLifecycle::Scanning) => ("scanning".to_owned(), None),
        Ok(ScanLifecycle::Done) => ("done".to_owned(), None),
        Ok(ScanLifecycle::Cancelled) => ("cancelled".to_owned(), None),
        Ok(ScanLifecycle::Error(msg)) => ("error".to_owned(), Some(msg)),
        Err(_) => ("error".to_owned(), Some("Scan state lock poisoned".to_owned())),
    };

    let elapsed_ms = job
        .finished_ms
        .lock()
        .ok()
        .and_then(|ms| *ms)
        .unwrap_or_else(|| job.started_at.elapsed().as_secs_f64() * 1000.0);

    ScanProgress {
        scan_id: job.id,
        state,
        root_path: job.root_path.clone(),
        scanned_files: job.scanned_files.load(Ordering::Relaxed) as f64,
        scanned_dirs: job.scanned_dirs.load(Ordering::Relaxed) as f64,
        scanned_bytes: job.scanned_bytes.load(Ordering::Relaxed) as f64,
        skipped_errors: job.skipped_errors.load(Ordering::Relaxed) as f64,
        elapsed_ms,
        error,
    }
}

/// Inspects a directory node inside a completed scan, returning breadcrumbs, ranked children,
/// Treemap hierarchy rows, file-type breakdown, and largest individual files.
pub fn inspect_node(
    scan_id: u32,
    node_path: String,
    max_children: u32,
    treemap_depth: u32,
    treemap_limit: u32,
) -> Result<DiskNodeView, String> {
    let job = registry()
        .lock()
        .map_err(|_| "Scan registry lock poisoned".to_owned())?
        .get(&scan_id)
        .cloned()
        .ok_or_else(|| "Scan session was not found.".to_owned())?;

    let arena_guard = job
        .arena
        .lock()
        .map_err(|_| "Scan tree lock poisoned".to_owned())?;
    let arena = arena_guard
        .as_ref()
        .ok_or_else(|| "Scan results are not ready yet.".to_owned())?;

    arena.inspect_node(
        scan_id,
        &node_path,
        max_children,
        treemap_depth,
        treemap_limit,
    )
}

/// Removes a deleted file or directory from the cached scan tree without rescanning the disk.
pub fn remove_path(scan_id: u32, target_path: String) -> bool {
    let job = registry()
        .lock()
        .ok()
        .and_then(|map| map.get(&scan_id).cloned());
    let Some(job) = job else {
        return false;
    };
    let Ok(mut guard) = job.arena.lock() else {
        return false;
    };
    let Some(arena) = guard.as_mut() else {
        return false;
    };
    arena.remove_path(&target_path)
}
