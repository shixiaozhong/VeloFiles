use std::borrow::Cow;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Instant;

use crate::types::{DeleteFailure, DeleteJobProgress, TransferJobState};

const DELETE_PARALLEL_MIN_LEAVES: usize = 64;
const DELETE_PARALLEL_MAX_WORKERS: usize = 8;
const DELETE_WORKER_BATCH_SIZE: usize = 16;
const CURRENT_NAME_THROTTLE_MS: u64 = 40;

struct DeleteSnapshot {
    state: TransferJobState,
    current_name: String,
    removed_top_level: Vec<String>,
    failures: Vec<DeleteFailure>,
    error: Option<String>,
}

struct DeleteJob {
    id: u32,
    started_at: Instant,
    last_name_update_ms: AtomicU64,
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

struct LeafEntry {
    path: PathBuf,
    is_dir_symlink: bool,
    bytes: u64,
}

struct TopLevelPlan {
    raw_path: String,
    leaves: Vec<LeafEntry>,
    /// Real directories in post-order (deepest descendants before their parents).
    dirs_post_order: Vec<PathBuf>,
}

static NEXT_DELETE_JOB_ID: AtomicU32 = AtomicU32::new(1);
static DELETE_JOBS: OnceLock<Mutex<HashMap<u32, Arc<DeleteJob>>>> = OnceLock::new();

fn delete_jobs_map() -> &'static Mutex<HashMap<u32, Arc<DeleteJob>>> {
    DELETE_JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// On Windows, transparently applies the extended-length `\\?\` prefix for long absolute paths
/// (>= 240 UTF-16/UTF-8 units) so deeply nested folders (e.g. `node_modules`) never hit MAX_PATH.
#[cfg(windows)]
fn to_fs_path(path: &Path) -> Cow<'_, Path> {
    let raw = path.to_string_lossy();
    if raw.len() < 240 || raw.starts_with(r"\\?\") || raw.starts_with(r"\\.\") {
        return Cow::Borrowed(path);
    }
    let normalized = raw.replace('/', "\\");
    if let Some(unc_rest) = normalized.strip_prefix(r"\\") {
        Cow::Owned(PathBuf::from(format!(r"\\?\UNC\{unc_rest}")))
    } else if normalized.as_bytes().get(1) == Some(&b':') {
        Cow::Owned(PathBuf::from(format!(r"\\?\{normalized}")))
    } else {
        Cow::Borrowed(path)
    }
}

#[cfg(not(windows))]
fn to_fs_path(path: &Path) -> Cow<'_, Path> {
    Cow::Borrowed(path)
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

fn clear_readonly_if_needed(fs_path: &Path) {
    if let Ok(meta) = fs::symlink_metadata(fs_path) {
        let mut perms = meta.permissions();
        if perms.readonly() {
            // Windows only clears FILE_ATTRIBUTE_READONLY here; the Unix world-writable concern does not apply.
            #[allow(clippy::permissions_set_readonly_false)]
            perms.set_readonly(false);
            let _ = fs::set_permissions(fs_path, perms);
        }
    }
}

fn display_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string_lossy().into_owned())
}

fn maybe_update_current_name(job: &DeleteJob, path: &Path) {
    let elapsed_ms = job.started_at.elapsed().as_millis() as u64;
    let prev = job.last_name_update_ms.load(Ordering::Relaxed);
    if prev != 0 && elapsed_ms.saturating_sub(prev) < CURRENT_NAME_THROTTLE_MS {
        return;
    }
    if job
        .last_name_update_ms
        .compare_exchange(
            prev,
            elapsed_ms.max(1),
            Ordering::Relaxed,
            Ordering::Relaxed,
        )
        .is_ok()
        && let Ok(mut snap) = job.snapshot.try_lock()
    {
        snap.current_name = display_name(path);
    }
}

/// Single-pass iterative traversal that both computes exact progress totals and collects
/// all leaf entries + post-order directories so deletion never walks the tree a second time.
fn scan_top_level_plan(raw_path: String, job: &DeleteJob) -> Result<TopLevelPlan, DeleteStop> {
    if job.cancel.load(Ordering::Relaxed) {
        return Err(DeleteStop::Cancelled);
    }
    let root = PathBuf::from(&raw_path);
    let mut plan = TopLevelPlan {
        raw_path,
        leaves: Vec::new(),
        dirs_post_order: Vec::new(),
    };

    let root_fs = to_fs_path(&root);
    let root_meta = match fs::symlink_metadata(root_fs.as_ref()) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(plan),
        Err(e) => {
            return Err(DeleteStop::Error(format!(
                "Could not inspect “{}”: {e}",
                root.display()
            )));
        }
    };

    if is_symlink_or_junction(&root_meta) || !root_meta.is_dir() {
        let is_link = is_symlink_or_junction(&root_meta);
        let bytes = if is_link { 0 } else { root_meta.len() };
        job.total_items.fetch_add(1, Ordering::Relaxed);
        if bytes > 0 {
            job.total_bytes.fetch_add(bytes, Ordering::Relaxed);
        }
        plan.leaves.push(LeafEntry {
            path: root,
            is_dir_symlink: is_dir_or_dir_symlink(&root_meta),
            bytes,
        });
        return Ok(plan);
    }

    // Iterative DFS collecting directories in pre-order (reversing at the end yields post-order:
    // every descendant directory is guaranteed to appear before its parent).
    let mut dir_stack: Vec<PathBuf> = vec![root];
    let mut dirs_pre_order: Vec<PathBuf> = Vec::new();

    while let Some(dir_path) = dir_stack.pop() {
        if job.cancel.load(Ordering::Relaxed) {
            return Err(DeleteStop::Cancelled);
        }
        job.total_items.fetch_add(1, Ordering::Relaxed);
        dirs_pre_order.push(dir_path.clone());

        let dir_fs = to_fs_path(&dir_path);
        let entries = match fs::read_dir(dir_fs.as_ref()) {
            Ok(rd) => rd,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => {
                return Err(DeleteStop::Error(format!(
                    "Could not read “{}”: {e}",
                    dir_path.display()
                )));
            }
        };

        for entry_res in entries {
            if job.cancel.load(Ordering::Relaxed) {
                return Err(DeleteStop::Cancelled);
            }
            let entry = entry_res.map_err(|e| {
                DeleteStop::Error(format!("Could not read “{}”: {e}", dir_path.display()))
            })?;
            let child_path = dir_path.join(entry.file_name());

            // On Windows `DirEntry::metadata()` reuses WIN32_FIND_DATA from FindNextFileW
            // without an extra kernel stat call and does not follow symlinks.
            let meta = match entry.metadata() {
                Ok(m) => m,
                Err(_) => match fs::symlink_metadata(to_fs_path(&child_path).as_ref()) {
                    Ok(m) => m,
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                    Err(e) => {
                        return Err(DeleteStop::Error(format!(
                            "Could not inspect “{}”: {e}",
                            child_path.display()
                        )));
                    }
                },
            };

            if is_symlink_or_junction(&meta) {
                job.total_items.fetch_add(1, Ordering::Relaxed);
                plan.leaves.push(LeafEntry {
                    path: child_path,
                    is_dir_symlink: is_dir_or_dir_symlink(&meta),
                    bytes: 0,
                });
            } else if meta.is_dir() {
                dir_stack.push(child_path);
            } else {
                let bytes = meta.len();
                job.total_items.fetch_add(1, Ordering::Relaxed);
                if bytes > 0 {
                    job.total_bytes.fetch_add(bytes, Ordering::Relaxed);
                }
                plan.leaves.push(LeafEntry {
                    path: child_path,
                    is_dir_symlink: false,
                    bytes,
                });
            }
        }
    }

    dirs_pre_order.reverse();
    plan.dirs_post_order = dirs_pre_order;
    Ok(plan)
}

fn remove_leaf(
    leaf: &LeafEntry,
    job: &DeleteJob,
    abort: Option<&AtomicBool>,
) -> Result<(), DeleteStop> {
    if job.cancel.load(Ordering::Relaxed) || abort.is_some_and(|a| a.load(Ordering::Relaxed)) {
        return Err(DeleteStop::Cancelled);
    }
    maybe_update_current_name(job, &leaf.path);

    let fs_path = to_fs_path(&leaf.path);
    let res = if leaf.is_dir_symlink {
        fs::remove_dir(fs_path.as_ref())
    } else {
        fs::remove_file(fs_path.as_ref())
    };

    if let Err(e) = res {
        match e.kind() {
            std::io::ErrorKind::NotFound => {}
            std::io::ErrorKind::PermissionDenied => {
                clear_readonly_if_needed(fs_path.as_ref());
                let retry = if leaf.is_dir_symlink {
                    fs::remove_dir(fs_path.as_ref())
                } else {
                    fs::remove_file(fs_path.as_ref())
                };
                if let Err(e2) = retry
                    && e2.kind() != std::io::ErrorKind::NotFound
                {
                    return Err(DeleteStop::Error(format!(
                        "Could not delete “{}”: {e2}",
                        leaf.path.display()
                    )));
                }
            }
            _ => {
                return Err(DeleteStop::Error(format!(
                    "Could not delete “{}”: {e}",
                    leaf.path.display()
                )));
            }
        }
    }

    if leaf.bytes > 0 {
        job.deleted_bytes.fetch_add(leaf.bytes, Ordering::Relaxed);
    }
    job.processed_items.fetch_add(1, Ordering::Relaxed);
    Ok(())
}

fn remove_empty_dir(dir_path: &Path, job: &DeleteJob) -> Result<(), DeleteStop> {
    if job.cancel.load(Ordering::Relaxed) {
        return Err(DeleteStop::Cancelled);
    }
    maybe_update_current_name(job, dir_path);

    let fs_path = to_fs_path(dir_path);
    if let Err(e) = fs::remove_dir(fs_path.as_ref()) {
        match e.kind() {
            std::io::ErrorKind::NotFound => {}
            std::io::ErrorKind::PermissionDenied => {
                clear_readonly_if_needed(fs_path.as_ref());
                if let Err(e2) = fs::remove_dir(fs_path.as_ref())
                    && e2.kind() != std::io::ErrorKind::NotFound
                {
                    return Err(DeleteStop::Error(format!(
                        "Could not delete “{}”: {e2}",
                        dir_path.display()
                    )));
                }
            }
            _ => {
                return Err(DeleteStop::Error(format!(
                    "Could not delete “{}”: {e}",
                    dir_path.display()
                )));
            }
        }
    }

    job.processed_items.fetch_add(1, Ordering::Relaxed);
    Ok(())
}

fn choose_delete_worker_count(leaf_count: usize) -> usize {
    if leaf_count < DELETE_PARALLEL_MIN_LEAVES {
        return 1;
    }
    let avail = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1);
    let by_work = (leaf_count / DELETE_WORKER_BATCH_SIZE).max(1);
    avail.min(DELETE_PARALLEL_MAX_WORKERS).min(by_work).max(1)
}

fn delete_leaves_parallel(leaves: &[LeafEntry], job: &DeleteJob) -> Result<(), DeleteStop> {
    let worker_count = choose_delete_worker_count(leaves.len());
    if worker_count <= 1 {
        let mut first_err: Option<String> = None;
        for leaf in leaves {
            match remove_leaf(leaf, job, None) {
                Ok(()) => {}
                Err(DeleteStop::Cancelled) => return Err(DeleteStop::Cancelled),
                Err(DeleteStop::Error(msg)) => {
                    if first_err.is_none() {
                        first_err = Some(msg);
                    }
                }
            }
        }
        return match first_err {
            Some(msg) => Err(DeleteStop::Error(msg)),
            None => Ok(()),
        };
    }

    let next_idx = AtomicUsize::new(0);
    let abort = AtomicBool::new(false);
    let first_err: Mutex<Option<DeleteStop>> = Mutex::new(None);

    let run_worker = || {
        loop {
            if abort.load(Ordering::Relaxed) || job.cancel.load(Ordering::Relaxed) {
                break;
            }
            let start = next_idx.fetch_add(DELETE_WORKER_BATCH_SIZE, Ordering::Relaxed);
            if start >= leaves.len() {
                break;
            }
            let end = (start + DELETE_WORKER_BATCH_SIZE).min(leaves.len());
            for leaf in &leaves[start..end] {
                match remove_leaf(leaf, job, Some(&abort)) {
                    Ok(()) => {}
                    Err(DeleteStop::Cancelled) => {
                        abort.store(true, Ordering::Relaxed);
                        if let Ok(mut guard) = first_err.lock() {
                            *guard = Some(DeleteStop::Cancelled);
                        }
                        return;
                    }
                    Err(DeleteStop::Error(msg)) => {
                        if let Ok(mut guard) = first_err.lock()
                            && guard.is_none()
                        {
                            *guard = Some(DeleteStop::Error(msg));
                        }
                    }
                }
            }
        }
    };

    std::thread::scope(|scope| {
        for _ in 1..worker_count {
            scope.spawn(run_worker);
        }
        run_worker();
    });

    if job.cancel.load(Ordering::Relaxed) {
        return Err(DeleteStop::Cancelled);
    }
    if let Ok(mut guard) = first_err.lock()
        && let Some(stop) = guard.take()
    {
        return Err(stop);
    }
    Ok(())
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

fn run_delete_job(job: Arc<DeleteJob>, paths: Vec<String>) {
    crate::watch::unwatch_under(&paths);

    let mut failures = Vec::new();

    // Phase 1: Single-pass scan producing both exact progress totals and flat deletion plans.
    let mut plans = Vec::with_capacity(paths.len());
    for raw in paths {
        match scan_top_level_plan(raw.clone(), &job) {
            Ok(plan) => plans.push(plan),
            Err(DeleteStop::Cancelled) => {
                finish_with_stop(&job, DeleteStop::Cancelled);
                return;
            }
            Err(DeleteStop::Error(msg)) => {
                failures.push(DeleteFailure {
                    path: raw,
                    error: msg,
                });
            }
        }
    }

    // Phase 2: Delete all leaf files (parallelized for large trees), then remove emptied folders
    // bottom-up without walking the filesystem a second time. Continue past individual errors so
    // the rest of the batch still completes; cancellation still aborts immediately.
    for plan in plans {
        let mut plan_error = None;
        match delete_leaves_parallel(&plan.leaves, &job) {
            Ok(()) => {}
            Err(DeleteStop::Cancelled) => {
                finish_with_stop(&job, DeleteStop::Cancelled);
                return;
            }
            Err(DeleteStop::Error(msg)) => {
                plan_error.get_or_insert(msg);
            }
        }
        for dir in &plan.dirs_post_order {
            match remove_empty_dir(dir, &job) {
                Ok(()) => {}
                Err(DeleteStop::Cancelled) => {
                    finish_with_stop(&job, DeleteStop::Cancelled);
                    return;
                }
                Err(DeleteStop::Error(msg)) => {
                    plan_error.get_or_insert(msg);
                }
            }
        }
        if let Some(error) = plan_error {
            failures.push(DeleteFailure {
                path: plan.raw_path,
                error,
            });
        } else if let Ok(mut snap) = job.snapshot.lock() {
            snap.removed_top_level.push(plan.raw_path);
        }
    }

    if let Ok(mut snap) = job.snapshot.lock() {
        if job.cancel.load(Ordering::Relaxed) {
            snap.state = TransferJobState::Cancelled;
        } else if let Some(first) = failures.first() {
            snap.state = TransferJobState::Error;
            snap.error = Some(first.error.clone());
            snap.failures = failures;
        } else {
            snap.state = TransferJobState::Done;
        }
        snap.current_name.clear();
    }
}

fn new_delete_job(id: u32, paths: &[String]) -> Arc<DeleteJob> {
    let initial_name = paths
        .first()
        .map(|p| display_name(Path::new(p)))
        .unwrap_or_default();
    Arc::new(DeleteJob {
        id,
        started_at: Instant::now(),
        last_name_update_ms: AtomicU64::new(0),
        cancel: Arc::new(AtomicBool::new(false)),
        total_items: Arc::new(AtomicU32::new(0)),
        processed_items: Arc::new(AtomicU32::new(0)),
        total_bytes: Arc::new(AtomicU64::new(0)),
        deleted_bytes: Arc::new(AtomicU64::new(0)),
        snapshot: Mutex::new(DeleteSnapshot {
            state: TransferJobState::Running,
            current_name: initial_name,
            removed_top_level: Vec::new(),
            failures: Vec::new(),
            error: None,
        }),
    })
}

pub fn start_delete_job(paths: Vec<String>) -> u32 {
    let id = NEXT_DELETE_JOB_ID.fetch_add(1, Ordering::Relaxed);
    let job = new_delete_job(id, &paths);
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
        failures: snap.failures.clone(),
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::make_temp_dir;

    #[cfg(windows)]
    #[test]
    fn delete_job_continues_after_locked_leaf_in_small_and_parallel_trees() {
        use std::os::windows::fs::OpenOptionsExt;

        for count in [3, DELETE_PARALLEL_MIN_LEAVES + 32] {
            let root = make_temp_dir("partial_delete");
            let folder = root.join("folder");
            fs::create_dir(&folder).unwrap();
            for i in 0..count {
                fs::write(folder.join(format!("{i:03}")), b"x").unwrap();
            }
            let locked = folder.join("000");
            let handle = fs::OpenOptions::new()
                .read(true)
                .share_mode(0)
                .open(&locked)
                .unwrap();
            let next = root.join("next.txt");
            fs::write(&next, b"y").unwrap();
            let paths = vec![folder.display().to_string(), next.display().to_string()];
            let job = new_delete_job(1, &paths);
            run_delete_job(job.clone(), paths);
            let snap = job.snapshot.lock().unwrap();
            assert_eq!(snap.state, TransferJobState::Error);
            assert!(snap.error.as_ref().unwrap().contains("000"));
            assert_eq!(snap.failures.len(), 1);
            assert_eq!(snap.failures[0].path, folder.display().to_string());
            assert!(snap.failures[0].error.contains("000"));
            assert_eq!(snap.removed_top_level, [next.display().to_string()]);
            assert_eq!(job.processed_items.load(Ordering::Relaxed), count as u32);
            assert!(locked.exists() && !next.exists());
            assert_eq!(fs::read_dir(&folder).unwrap().count(), 1);
            drop(handle);
            fs::remove_dir_all(root).unwrap();
        }
    }

    #[test]
    fn delete_job_skips_a_scan_error_and_honours_cancellation_before_scanning() {
        let root = make_temp_dir("delete_scan");
        let valid = root.join("next.txt");
        fs::write(&valid, b"x").unwrap();
        let paths = vec![String::from("invalid\0path"), valid.display().to_string()];
        let cancelled = new_delete_job(1, &paths);
        cancelled.cancel.store(true, Ordering::Relaxed);
        run_delete_job(cancelled.clone(), paths.clone());
        assert_eq!(
            cancelled.snapshot.lock().unwrap().state,
            TransferJobState::Cancelled
        );
        assert_eq!(cancelled.total_items.load(Ordering::Relaxed), 0);
        assert!(valid.exists());

        let job = new_delete_job(2, &paths);
        run_delete_job(job.clone(), paths);
        let snap = job.snapshot.lock().unwrap();
        assert_eq!(snap.state, TransferJobState::Error);
        assert_eq!(snap.failures[0].path, "invalid\0path");
        assert_eq!(snap.removed_top_level, [valid.display().to_string()]);
        assert!(!valid.exists());
        fs::remove_dir(root).unwrap();
    }
}
