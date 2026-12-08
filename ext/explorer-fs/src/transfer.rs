use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};

use crate::ops::{remove_path_impl, same_existing_path, unique_destination, unique_temp_backup};
use crate::types::{
    ConflictPolicy, TransferJobProgress, TransferJobState, TransferKind, TransferPair,
    TransferPlanItem,
};

const CHUNK_SIZE: usize = 256 * 1024;

struct JobSnapshot {
    state: TransferJobState,
    processed_items: u32,
    current_name: String,
    completed: Vec<TransferPair>,
    overwritten_destinations: Vec<String>,
    skipped_count: u32,
    error: Option<String>,
}

struct TransferJob {
    id: u32,
    total_items: u32,
    cancel: Arc<AtomicBool>,
    pause: Arc<(Mutex<bool>, Condvar)>,
    total_bytes: Arc<AtomicU64>,
    transferred_bytes: Arc<AtomicU64>,
    snapshot: Mutex<JobSnapshot>,
}

enum TransferStop {
    Cancelled,
    Error(String),
}

fn wait_if_paused(
    pause: &(Mutex<bool>, Condvar),
    cancel: &AtomicBool,
) -> Result<(), TransferStop> {
    if cancel.load(Ordering::Acquire) {
        return Err(TransferStop::Cancelled);
    }
    let (lock, cv) = pause;
    let mut paused = match lock.lock() {
        Ok(g) => g,
        Err(e) => e.into_inner(),
    };
    while *paused && !cancel.load(Ordering::Acquire) {
        paused = match cv.wait(paused) {
            Ok(g) => g,
            Err(e) => e.into_inner(),
        };
    }
    if cancel.load(Ordering::Acquire) {
        return Err(TransferStop::Cancelled);
    }
    Ok(())
}

fn signal_cancel(job: &TransferJob) {
    let mut paused = match job.pause.0.lock() {
        Ok(g) => g,
        Err(e) => e.into_inner(),
    };
    job.cancel.store(true, Ordering::Release);
    *paused = false;
    job.pause.1.notify_all();
}

static NEXT_JOB_ID: AtomicU32 = AtomicU32::new(1);
static JOBS: OnceLock<Mutex<HashMap<u32, Arc<TransferJob>>>> = OnceLock::new();

fn jobs_map() -> &'static Mutex<HashMap<u32, Arc<TransferJob>>> {
    JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn measure_path_bytes(
    path: &Path,
    pause: &(Mutex<bool>, Condvar),
    cancel: &AtomicBool,
) -> Result<u64, TransferStop> {
    wait_if_paused(pause, cancel)?;
    let meta = match fs::metadata(path) {
        Ok(m) => m,
        Err(_) => return Ok(0),
    };
    if !meta.is_dir() {
        return Ok(meta.len());
    }
    let mut total = 0u64;
    if let Ok(entries) = fs::read_dir(path) {
        for entry in entries.flatten() {
            total = total.saturating_add(measure_path_bytes(&entry.path(), pause, cancel)?);
        }
    }
    Ok(total)
}

fn copy_file_chunked(
    src: &Path,
    dst: &Path,
    buf: &mut [u8],
    transferred: &AtomicU64,
    pause: &(Mutex<bool>, Condvar),
    cancel: &AtomicBool,
) -> Result<(), TransferStop> {
    wait_if_paused(pause, cancel)?;
    let mut reader = fs::File::open(src)
        .map_err(|e| TransferStop::Error(format!("Could not read “{}”: {e}", src.display())))?;
    let mut writer = fs::File::create_new(dst)
        .map_err(|e| TransferStop::Error(format!("Could not create file: {e}")))?;

    let copy_result = (|| -> Result<(), TransferStop> {
        loop {
            wait_if_paused(pause, cancel)?;
            let read_len = reader
                .read(buf)
                .map_err(|e| TransferStop::Error(format!("Could not read file: {e}")))?;
            if read_len == 0 {
                break;
            }
            writer
                .write_all(&buf[..read_len])
                .map_err(|e| TransferStop::Error(format!("Could not write file: {e}")))?;
            transferred.fetch_add(read_len as u64, Ordering::Relaxed);
        }
        writer
            .flush()
            .map_err(|e| TransferStop::Error(format!("Could not flush file: {e}")))?;
        Ok(())
    })();

    drop(writer);
    drop(reader);

    if let Err(stop) = copy_result {
        let _ = fs::remove_file(dst);
        return Err(stop);
    }
    Ok(())
}

fn copy_recursive_chunked(
    src: &Path,
    dst: &Path,
    buf: &mut [u8],
    transferred: &AtomicU64,
    pause: &(Mutex<bool>, Condvar),
    cancel: &AtomicBool,
) -> Result<(), TransferStop> {
    wait_if_paused(pause, cancel)?;
    if src.is_dir() {
        fs::create_dir(dst)
            .map_err(|e| TransferStop::Error(format!("Could not create directory: {e}")))?;
        let copied = (|| -> Result<(), TransferStop> {
            let entries = fs::read_dir(src)
                .map_err(|e| TransferStop::Error(e.to_string()))?;
            for entry in entries {
                wait_if_paused(pause, cancel)?;
                let child = entry.map_err(|e| TransferStop::Error(e.to_string()))?;
                copy_recursive_chunked(
                    &child.path(),
                    &dst.join(child.file_name()),
                    buf,
                    transferred,
                    pause,
                    cancel,
                )?;
            }
            Ok(())
        })();
        if let Err(stop) = copied {
            let _ = fs::remove_dir_all(dst);
            return Err(stop);
        }
        Ok(())
    } else {
        copy_file_chunked(src, dst, buf, transferred, pause, cancel)
    }
}

fn move_path_chunked(
    src: &Path,
    dst: &Path,
    item_bytes: u64,
    buf: &mut [u8],
    transferred: &AtomicU64,
    pause: &(Mutex<bool>, Condvar),
    cancel: &AtomicBool,
) -> Result<(), TransferStop> {
    wait_if_paused(pause, cancel)?;
    match fs::rename(src, dst) {
        Ok(()) => {
            transferred.fetch_add(item_bytes, Ordering::Relaxed);
            return Ok(());
        }
        Err(e) if e.kind() == std::io::ErrorKind::CrossesDevices => {}
        Err(e) => {
            return Err(TransferStop::Error(format!(
                "Could not move “{}”: {e}",
                src.display()
            )));
        }
    }
    copy_recursive_chunked(src, dst, buf, transferred, pause, cancel)?;
    remove_path_impl(src).map_err(TransferStop::Error)
}

fn transfer_one_chunked(
    src_str: &str,
    dest: &Path,
    kind: TransferKind,
    policy: ConflictPolicy,
    item_bytes: u64,
    buf: &mut [u8],
    transferred: &AtomicU64,
    pause: &(Mutex<bool>, Condvar),
    cancel: &AtomicBool,
) -> Result<Option<(TransferPair, bool)>, TransferStop> {
    wait_if_paused(pause, cancel)?;
    let src = Path::new(src_str);
    let metadata = fs::metadata(src).map_err(|e| TransferStop::Error(e.to_string()))?;
    let name = src
        .file_name()
        .ok_or_else(|| TransferStop::Error(format!("Invalid source path: {src_str}")))?;
    if metadata.is_dir() {
        let parent = dest
            .canonicalize()
            .map_err(|e| TransferStop::Error(e.to_string()))?;
        let original = src
            .canonicalize()
            .map_err(|e| TransferStop::Error(e.to_string()))?;
        if parent.starts_with(original) {
            return Err(TransferStop::Error(
                "Cannot transfer a folder into itself.".to_owned(),
            ));
        }
    }

    let exact_dst = dest.join(name);
    if !exact_dst.exists() {
        match kind {
            TransferKind::Copy => {
                copy_recursive_chunked(src, &exact_dst, buf, transferred, pause, cancel)?
            }
            TransferKind::Move => {
                move_path_chunked(src, &exact_dst, item_bytes, buf, transferred, pause, cancel)?
            }
        }
        return Ok(Some((
            TransferPair {
                from: src_str.to_owned(),
                to: exact_dst.to_string_lossy().into_owned(),
            },
            false,
        )));
    }

    match policy {
        ConflictPolicy::Skip => Ok(None),
        ConflictPolicy::KeepBoth => {
            let dst = unique_destination(dest, &name.to_string_lossy());
            match kind {
                TransferKind::Copy => {
                    copy_recursive_chunked(src, &dst, buf, transferred, pause, cancel)?
                }
                TransferKind::Move => {
                    move_path_chunked(src, &dst, item_bytes, buf, transferred, pause, cancel)?
                }
            }
            Ok(Some((
                TransferPair {
                    from: src_str.to_owned(),
                    to: dst.to_string_lossy().into_owned(),
                },
                false,
            )))
        }
        ConflictPolicy::Overwrite => {
            if same_existing_path(src, &exact_dst) {
                return Err(TransferStop::Error(
                    "Cannot overwrite an item with itself.".to_owned(),
                ));
            }
            let backup = unique_temp_backup(dest);
            fs::rename(&exact_dst, &backup).map_err(|e| {
                TransferStop::Error(format!(
                    "Could not prepare overwrite for “{}”: {e}",
                    exact_dst.display()
                ))
            })?;
            let res = match kind {
                TransferKind::Copy => {
                    copy_recursive_chunked(src, &exact_dst, buf, transferred, pause, cancel)
                }
                TransferKind::Move => {
                    move_path_chunked(src, &exact_dst, item_bytes, buf, transferred, pause, cancel)
                }
            };
            match res {
                Ok(()) => {
                    let _ = remove_path_impl(&backup);
                    Ok(Some((
                        TransferPair {
                            from: src_str.to_owned(),
                            to: exact_dst.to_string_lossy().into_owned(),
                        },
                        true,
                    )))
                }
                Err(stop) => {
                    let _ = remove_path_impl(&exact_dst);
                    let _ = fs::rename(&backup, &exact_dst);
                    Err(stop)
                }
            }
        }
    }
}

fn run_transfer_job(
    job: Arc<TransferJob>,
    items: Vec<TransferPlanItem>,
    dest_dir: PathBuf,
    kind: TransferKind,
) {
    // Pass 1: estimate total bytes across all non-skipped entries.
    let mut item_sizes = Vec::with_capacity(items.len());
    let mut grand_total = 0u64;
    for item in &items {
        if wait_if_paused(&job.pause, &job.cancel).is_err() {
            if let Ok(mut snap) = job.snapshot.lock() {
                snap.state = TransferJobState::Cancelled;
            }
            return;
        }
        let src = Path::new(&item.source);
        let skip_existing = matches!(item.policy, ConflictPolicy::Skip)
            && src
                .file_name()
                .map(|n| dest_dir.join(n).exists())
                .unwrap_or(false);
        if skip_existing {
            item_sizes.push(0);
            continue;
        }
        match measure_path_bytes(src, &job.pause, &job.cancel) {
            Ok(bytes) => {
                item_sizes.push(bytes);
                grand_total = grand_total.saturating_add(bytes);
            }
            Err(TransferStop::Cancelled) => {
                if let Ok(mut snap) = job.snapshot.lock() {
                    snap.state = TransferJobState::Cancelled;
                }
                return;
            }
            Err(TransferStop::Error(_)) => {
                item_sizes.push(0);
            }
        }
    }
    job.total_bytes.store(grand_total, Ordering::Relaxed);

    // Pass 2: execute items sequentially with chunked progress.
    let mut buf = vec![0u8; CHUNK_SIZE];
    for (idx, item) in items.iter().enumerate() {
        let name = Path::new(&item.source)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| item.source.clone());
        if let Ok(mut snap) = job.snapshot.lock() {
            snap.current_name = name;
        }

        let item_bytes = item_sizes.get(idx).copied().unwrap_or(0);
        match transfer_one_chunked(
            &item.source,
            &dest_dir,
            kind,
            item.policy,
            item_bytes,
            &mut buf,
            &job.transferred_bytes,
            &job.pause,
            &job.cancel,
        ) {
            Ok(Some((pair, was_overwritten))) => {
                if let Ok(mut snap) = job.snapshot.lock() {
                    if was_overwritten {
                        snap.overwritten_destinations.push(pair.to.clone());
                    }
                    snap.completed.push(pair);
                    snap.processed_items += 1;
                }
            }
            Ok(None) => {
                if let Ok(mut snap) = job.snapshot.lock() {
                    snap.skipped_count += 1;
                    snap.processed_items += 1;
                }
            }
            Err(TransferStop::Cancelled) => {
                if let Ok(mut snap) = job.snapshot.lock() {
                    snap.state = TransferJobState::Cancelled;
                }
                return;
            }
            Err(TransferStop::Error(msg)) => {
                if let Ok(mut snap) = job.snapshot.lock() {
                    snap.error = Some(format!("“{}”: {msg}", item.source));
                    snap.state = TransferJobState::Error;
                }
                return;
            }
        }
    }

    job.transferred_bytes.store(grand_total, Ordering::Relaxed);
    if let Ok(mut snap) = job.snapshot.lock() {
        snap.state = TransferJobState::Done;
    }
}

pub fn start_transfer_job(
    items: Vec<TransferPlanItem>,
    dest_dir: String,
    kind: TransferKind,
) -> Result<u32, String> {
    let dest = PathBuf::from(&dest_dir);
    if !dest.is_dir() {
        return Err(format!("Destination “{dest_dir}” is not a directory."));
    }
    let job_id = NEXT_JOB_ID.fetch_add(1, Ordering::Relaxed);
    let first_name = items
        .first()
        .and_then(|item| Path::new(&item.source).file_name())
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();

    let job = Arc::new(TransferJob {
        id: job_id,
        total_items: items.len() as u32,
        cancel: Arc::new(AtomicBool::new(false)),
        pause: Arc::new((Mutex::new(false), Condvar::new())),
        total_bytes: Arc::new(AtomicU64::new(0)),
        transferred_bytes: Arc::new(AtomicU64::new(0)),
        snapshot: Mutex::new(JobSnapshot {
            state: TransferJobState::Running,
            processed_items: 0,
            current_name: first_name,
            completed: Vec::new(),
            overwritten_destinations: Vec::new(),
            skipped_count: 0,
            error: None,
        }),
    });

    if let Ok(mut guard) = jobs_map().lock() {
        guard.insert(job_id, Arc::clone(&job));
    }

    std::thread::spawn(move || {
        run_transfer_job(job, items, dest, kind);
    });

    Ok(job_id)
}

pub fn poll_transfer_job(job_id: u32) -> Option<TransferJobProgress> {
    let job = jobs_map()
        .lock()
        .ok()
        .and_then(|guard| guard.get(&job_id).cloned())?;
    let snap = job.snapshot.lock().ok()?;
    Some(TransferJobProgress {
        job_id: job.id,
        state: snap.state,
        total_bytes: job.total_bytes.load(Ordering::Relaxed) as f64,
        transferred_bytes: job.transferred_bytes.load(Ordering::Relaxed) as f64,
        total_items: job.total_items,
        processed_items: snap.processed_items,
        current_name: snap.current_name.clone(),
        completed: snap.completed.clone(),
        overwritten_destinations: snap.overwritten_destinations.clone(),
        skipped_count: snap.skipped_count,
        error: snap.error.clone(),
    })
}

pub fn pause_transfer_job(job_id: u32) {
    if let Ok(guard) = jobs_map().lock()
        && let Some(job) = guard.get(&job_id)
    {
        if let Ok(mut paused) = job.pause.0.lock() {
            *paused = true;
        }
        if let Ok(mut snap) = job.snapshot.lock()
            && snap.state == TransferJobState::Running
        {
            snap.state = TransferJobState::Paused;
        }
    }
}

pub fn resume_transfer_job(job_id: u32) {
    if let Ok(guard) = jobs_map().lock()
        && let Some(job) = guard.get(&job_id)
    {
        if let Ok(mut paused) = job.pause.0.lock() {
            *paused = false;
        }
        if let Ok(mut snap) = job.snapshot.lock()
            && snap.state == TransferJobState::Paused
        {
            snap.state = TransferJobState::Running;
        }
        job.pause.1.notify_all();
    }
}

pub fn cancel_transfer_job(job_id: u32) {
    if let Ok(guard) = jobs_map().lock()
        && let Some(job) = guard.get(&job_id)
    {
        signal_cancel(job);
    }
}

pub fn release_transfer_job(job_id: u32) {
    if let Ok(mut guard) = jobs_map().lock()
        && let Some(job) = guard.remove(&job_id)
    {
        signal_cancel(&job);
    }
}

pub fn cancel_all_transfer_jobs() {
    if let Ok(mut guard) = jobs_map().lock() {
        for (_, job) in guard.drain() {
            signal_cancel(&job);
        }
    }
}
