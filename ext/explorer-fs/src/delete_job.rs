use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use crate::types::{DeleteJobProgress, TransferJobState};

struct DeleteSnapshot {
    state: TransferJobState,
    current_name: String,
    removed_top_level: Vec<String>,
    error: Option<String>,
}

struct DeleteJob {
    id: u32,
    cancel: Arc<AtomicBool>,
    total_items: Arc<AtomicU32>,
    processed_items: Arc<AtomicU32>,
    total_bytes: Arc<AtomicU64>,
    deleted_bytes: Arc<AtomicU64>,
    snapshot: Mutex<DeleteSnapshot>,
}

enum DeleteStop {
    Cancelled,
    Error(String),
}

static NEXT_DELETE_JOB_ID: AtomicU32 = AtomicU32::new(1);
static DELETE_JOBS: OnceLock<Mutex<HashMap<u32, Arc<DeleteJob>>>> = OnceLock::new();

fn delete_jobs_map() -> &'static Mutex<HashMap<u32, Arc<DeleteJob>>> {
    DELETE_JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// True for symlinks and Windows junctions/mount points, WITHOUT matching CfApi cloud placeholders
/// (e.g. OneDrive/iCloud folders which carry `FILE_ATTRIBUTE_REPARSE_POINT` with cloud tags).
fn is_symlink_or_junction(meta: &fs::Metadata) -> bool {
    let ft = meta.file_type();
    if ft.is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::FileTypeExt;
        if ft.is_symlink_dir() || ft.is_symlink_file() {
            return true;
        }
    }
    false
}

/// True when `fs::remove_dir` (`RemoveDirectoryW`) must be used instead of `fs::remove_file`.
fn is_dir_or_dir_symlink(meta: &fs::Metadata) -> bool {
    if meta.is_dir() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::FileTypeExt;
        if meta.file_type().is_symlink_dir() {
            return true;
        }
    }
    false
}

fn clear_readonly_if_needed(path: &Path) {
    if let Ok(meta) = fs::symlink_metadata(path) {
        let mut perms = meta.permissions();
        if perms.readonly() {
            perms.set_readonly(false);
            let _ = fs::set_permissions(path, perms);
        }
    }
}

fn display_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string_lossy().into_owned())
}

fn scan_targets(
    paths: &[PathBuf],
    cancel: &AtomicBool,
    total_items: &AtomicU32,
    total_bytes: &AtomicU64,
) -> Result<(), DeleteStop> {
    let mut stack: Vec<PathBuf> = paths.iter().rev().cloned().collect();
    while let Some(cur) = stack.pop() {
        if cancel.load(Ordering::Relaxed) {
            return Err(DeleteStop::Cancelled);
        }
        let Ok(meta) = fs::symlink_metadata(&cur) else {
            continue;
        };
        total_items.fetch_add(1, Ordering::Relaxed);
        if is_symlink_or_junction(&meta) {
            continue;
        }
        if meta.is_file() {
            total_bytes.fetch_add(meta.len(), Ordering::Relaxed);
        } else if meta.is_dir()
            && let Ok(entries) = fs::read_dir(&cur)
        {
            for entry in entries.flatten() {
                stack.push(entry.path());
            }
        }
    }
    Ok(())
}

fn remove_single_entry(
    path: &Path,
    meta: &fs::Metadata,
    job: &DeleteJob,
) -> Result<(), DeleteStop> {
    if job.cancel.load(Ordering::Relaxed) {
        return Err(DeleteStop::Cancelled);
    }
    if let Ok(mut snap) = job.snapshot.lock() {
        snap.current_name = display_name(path);
    }
    if is_dir_or_dir_symlink(meta) {
        if let Err(e) = fs::remove_dir(path) {
            if e.kind() == std::io::ErrorKind::PermissionDenied {
                clear_readonly_if_needed(path);
                fs::remove_dir(path).map_err(|e2| {
                    DeleteStop::Error(format!("Could not delete “{}”: {e2}", path.display()))
                })?;
            } else {
                return Err(DeleteStop::Error(format!(
                    "Could not delete “{}”: {e}",
                    path.display()
                )));
            }
        }
    } else {
        let len = if is_symlink_or_junction(meta) {
            0
        } else {
            meta.len()
        };
        if let Err(e) = fs::remove_file(path) {
            if e.kind() == std::io::ErrorKind::PermissionDenied {
                clear_readonly_if_needed(path);
                fs::remove_file(path).map_err(|e2| {
                    DeleteStop::Error(format!("Could not delete “{}”: {e2}", path.display()))
                })?;
            } else {
                return Err(DeleteStop::Error(format!(
                    "Could not delete “{}”: {e}",
                    path.display()
                )));
            }
        }
        if len > 0 {
            job.deleted_bytes.fetch_add(len, Ordering::Relaxed);
        }
    }
    job.processed_items.fetch_add(1, Ordering::Relaxed);
    Ok(())
}

fn delete_path_iterative(root: &Path, job: &DeleteJob) -> Result<(), DeleteStop> {
    let meta = match fs::symlink_metadata(root) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => {
            return Err(DeleteStop::Error(format!(
                "Could not inspect “{}”: {e}",
                root.display()
            )));
        }
    };

    if is_symlink_or_junction(&meta) || !meta.is_dir() {
        return remove_single_entry(root, &meta, job);
    }

    // Iterative post-order traversal: (path, children_expanded)
    let mut stack: Vec<(PathBuf, bool)> = vec![(root.to_path_buf(), false)];
    while let Some((cur, expanded)) = stack.pop() {
        if job.cancel.load(Ordering::Relaxed) {
            return Err(DeleteStop::Cancelled);
        }
        let meta = match fs::symlink_metadata(&cur) {
            Ok(m) => m,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => {
                return Err(DeleteStop::Error(format!(
                    "Could not inspect “{}”: {e}",
                    cur.display()
                )));
            }
        };

        if !meta.is_dir() || is_symlink_or_junction(&meta) || expanded {
            remove_single_entry(&cur, &meta, job)?;
            continue;
        }

        stack.push((cur.clone(), true));
        let entries = fs::read_dir(&cur)
            .map_err(|e| DeleteStop::Error(format!("Could not read “{}”: {e}", cur.display())))?;
        for entry in entries {
            if job.cancel.load(Ordering::Relaxed) {
                return Err(DeleteStop::Cancelled);
            }
            let child = entry
                .map_err(|e| DeleteStop::Error(format!("Could not read “{}”: {e}", cur.display())))?;
            stack.push((child.path(), false));
        }
    }

    Ok(())
}

fn run_delete_job(job: Arc<DeleteJob>, paths: Vec<String>) {
    crate::watch::unwatch_under(&paths);
    let path_bufs: Vec<PathBuf> = paths.iter().map(PathBuf::from).collect();

    if let Err(stop) = scan_targets(&path_bufs, &job.cancel, &job.total_items, &job.total_bytes) {
        finish_with_stop(&job, stop);
        return;
    }

    for (raw, pb) in paths.iter().zip(path_bufs.iter()) {
        if let Err(stop) = delete_path_iterative(pb, &job) {
            finish_with_stop(&job, stop);
            return;
        }
        if let Ok(mut snap) = job.snapshot.lock() {
            snap.removed_top_level.push(raw.clone());
        }
    }

    if let Ok(mut snap) = job.snapshot.lock() {
        snap.state = TransferJobState::Done;
        snap.current_name.clear();
    }
}

fn finish_with_stop(job: &DeleteJob, stop: DeleteStop) {
    if let Ok(mut snap) = job.snapshot.lock() {
        match stop {
            DeleteStop::Cancelled => {
                snap.state = TransferJobState::Cancelled;
            }
            DeleteStop::Error(msg) => {
                snap.state = TransferJobState::Error;
                snap.error = Some(msg);
            }
        }
    }
}

pub fn start_delete_job(paths: Vec<String>) -> u32 {
    let id = NEXT_DELETE_JOB_ID.fetch_add(1, Ordering::Relaxed);
    let initial_name = paths
        .first()
        .map(|p| display_name(Path::new(p)))
        .unwrap_or_default();
    let job = Arc::new(DeleteJob {
        id,
        cancel: Arc::new(AtomicBool::new(false)),
        total_items: Arc::new(AtomicU32::new(0)),
        processed_items: Arc::new(AtomicU32::new(0)),
        total_bytes: Arc::new(AtomicU64::new(0)),
        deleted_bytes: Arc::new(AtomicU64::new(0)),
        snapshot: Mutex::new(DeleteSnapshot {
            state: TransferJobState::Running,
            current_name: initial_name,
            removed_top_level: Vec::new(),
            error: None,
        }),
    });

    if let Ok(mut map) = delete_jobs_map().lock() {
        map.insert(id, Arc::clone(&job));
    }

    #[cfg(not(target_arch = "wasm32"))]
    {
        std::thread::spawn(move || run_delete_job(job, paths));
    }
    #[cfg(target_arch = "wasm32")]
    {
        run_delete_job(job, paths);
    }

    id
}

pub fn poll_delete_job(job_id: u32) -> Option<DeleteJobProgress> {
    let job = delete_jobs_map().lock().ok()?.get(&job_id).cloned()?;
    let snap = job.snapshot.lock().ok()?;
    Some(DeleteJobProgress {
        job_id: job.id,
        state: snap.state,
        total_items: job.total_items.load(Ordering::Relaxed),
        processed_items: job.processed_items.load(Ordering::Relaxed),
        total_bytes: job.total_bytes.load(Ordering::Relaxed) as f64,
        deleted_bytes: job.deleted_bytes.load(Ordering::Relaxed) as f64,
        current_name: snap.current_name.clone(),
        removed_top_level: snap.removed_top_level.clone(),
        error: snap.error.clone(),
    })
}

pub fn cancel_delete_job(job_id: u32) {
    if let Ok(map) = delete_jobs_map().lock()
        && let Some(job) = map.get(&job_id)
    {
        job.cancel.store(true, Ordering::Relaxed);
    }
}

pub fn release_delete_job(job_id: u32) {
    if let Ok(mut map) = delete_jobs_map().lock()
        && let Some(job) = map.remove(&job_id)
    {
        job.cancel.store(true, Ordering::Relaxed);
    }
}

pub fn cancel_all_delete_jobs() {
    if let Ok(mut map) = delete_jobs_map().lock() {
        for (_, job) in map.drain() {
            job.cancel.store(true, Ordering::Relaxed);
        }
    }
}
