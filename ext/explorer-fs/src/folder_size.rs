use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use crate::types::{FolderSizeEntry, FolderSizeJobProgress};

struct FolderSizeState {
    done: bool,
    cancelled: bool,
    completed_folders: u32,
    ready: Vec<FolderSizeEntry>,
}

struct FolderSizeJob {
    id: u32,
    total_folders: u32,
    cancel: Arc<AtomicBool>,
    state: Mutex<FolderSizeState>,
}

static NEXT_FOLDER_SIZE_JOB_ID: AtomicU32 = AtomicU32::new(1);
static FOLDER_SIZE_JOBS: OnceLock<Mutex<HashMap<u32, Arc<FolderSizeJob>>>> = OnceLock::new();

fn jobs_map() -> &'static Mutex<HashMap<u32, Arc<FolderSizeJob>>> {
    FOLDER_SIZE_JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn walk_folder_size(dir: &Path, cancel: &AtomicBool) -> Option<(f64, u32)> {
    if cancel.load(Ordering::Relaxed) {
        return None;
    }
    let root_meta = match fs::symlink_metadata(dir) {
        Ok(m) => m,
        Err(_) => return Some((0.0, 0)),
    };
    if root_meta.file_type().is_symlink() || !root_meta.is_dir() {
        return Some((0.0, 0));
    }

    let mut total_bytes = 0.0f64;
    let mut file_count = 0u32;
    let mut stack: Vec<PathBuf> = vec![dir.to_path_buf()];
    let mut inspected = 0u32;

    while let Some(current) = stack.pop() {
        if cancel.load(Ordering::Relaxed) {
            return None;
        }
        let Ok(entries) = fs::read_dir(&current) else {
            continue;
        };
        for item in entries.flatten() {
            inspected = inspected.wrapping_add(1);
            if inspected & 63 == 0 && cancel.load(Ordering::Relaxed) {
                return None;
            }
            // Skip symlinks and Windows directory junctions to avoid cycles or double-counting.
            let Ok(ft) = item.file_type() else {
                continue;
            };
            if ft.is_symlink() {
                continue;
            }
            let item_path = item.path();
            let Ok(meta) = fs::symlink_metadata(&item_path) else {
                continue;
            };
            if meta.file_type().is_symlink() {
                continue;
            }
            if meta.is_dir() {
                stack.push(item_path);
            } else {
                file_count = file_count.saturating_add(1);
                total_bytes += meta.len() as f64;
            }
        }
    }

    Some((total_bytes, file_count))
}

fn run_folder_size_job(job: Arc<FolderSizeJob>, paths: Vec<String>) {
    for raw_path in paths {
        if job.cancel.load(Ordering::Relaxed) {
            if let Ok(mut guard) = job.state.lock() {
                guard.cancelled = true;
                guard.done = true;
            }
            return;
        }
        let Some((bytes, file_count)) = walk_folder_size(Path::new(&raw_path), &job.cancel) else {
            if let Ok(mut guard) = job.state.lock() {
                guard.cancelled = true;
                guard.done = true;
            }
            return;
        };
        if let Ok(mut guard) = job.state.lock() {
            guard.ready.push(FolderSizeEntry {
                path: raw_path,
                bytes,
                file_count,
            });
            guard.completed_folders = guard.completed_folders.saturating_add(1);
        }
    }

    if let Ok(mut guard) = job.state.lock() {
        guard.done = true;
    }
}

/// Starts a background recursive size calculation job for `paths` and returns its `job_id`.
pub fn start_folder_size_job(paths: Vec<String>) -> u32 {
    let job_id = NEXT_FOLDER_SIZE_JOB_ID.fetch_add(1, Ordering::Relaxed);
    let total_folders = paths.len() as u32;
    let job = Arc::new(FolderSizeJob {
        id: job_id,
        total_folders,
        cancel: Arc::new(AtomicBool::new(false)),
        state: Mutex::new(FolderSizeState {
            done: paths.is_empty(),
            cancelled: false,
            completed_folders: 0,
            ready: Vec::new(),
        }),
    });

    if let Ok(mut guard) = jobs_map().lock() {
        guard.insert(job_id, Arc::clone(&job));
    }

    if !paths.is_empty() {
        std::thread::spawn(move || {
            run_folder_size_job(job, paths);
        });
    }

    job_id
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
    }
}

/// Cancels if still running and releases memory held by a background folder-size job.
pub fn release_folder_size_job(job_id: u32) {
    if let Ok(mut guard) = jobs_map().lock()
        && let Some(job) = guard.remove(&job_id)
    {
        job.cancel.store(true, Ordering::Relaxed);
    }
}

/// Cancels and releases all active background folder-size jobs.
pub fn cancel_all_folder_size_jobs() {
    if let Ok(mut guard) = jobs_map().lock() {
        for (_, job) in guard.drain() {
            job.cancel.store(true, Ordering::Relaxed);
        }
    }
}
