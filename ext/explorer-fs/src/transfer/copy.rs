use super::planner::choose_transfer_workers;
use super::{TransferJob, TransferStop, wait_if_paused};
use crate::copy_snapshot::CopySnapshot;
use crate::ops::{copy_metadata, resolve_transfer_target, transfer_target, walk_copy_tree};
use crate::types::{ConflictPolicy, TransferKind, TransferPair};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Condvar, Mutex};

pub(super) const CHUNK_SIZE: usize = 256 * 1024;

fn copy_file_chunked(
    src: &Path,
    dst: &Path,
    buf: &mut [u8],
    transferred: &AtomicU64,
    pause: &(Mutex<bool>, Condvar),
    cancel: &AtomicBool,
    abort: Option<&AtomicBool>,
    snapshot: Option<&CopySnapshot>,
) -> Result<(), TransferStop> {
    wait_if_paused(pause, cancel, abort)?;
    // A queued file may have become a link since the planning pass.
    copy_metadata(src)?;
    let mut reader = fs::File::open(src)
        .map_err(|e| TransferStop::Error(format!("Could not read “{}”: {e}", src.display())))?;
    let mut writer = fs::File::create_new(dst)
        .map_err(|e| TransferStop::Error(format!("Could not create file: {e}")))?;

    let mut content = snapshot.map(|_| blake3::Hasher::new());
    let copy_result = (|| -> Result<(), TransferStop> {
        loop {
            wait_if_paused(pause, cancel, abort)?;
            let read_len = reader
                .read(buf)
                .map_err(|e| TransferStop::Error(format!("Could not read file: {e}")))?;
            if read_len == 0 {
                break;
            }
            writer
                .write_all(&buf[..read_len])
                .map_err(|e| TransferStop::Error(format!("Could not write file: {e}")))?;
            if let Some(hash) = &mut content {
                hash.update(&buf[..read_len]);
            }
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
    if let (Some(snapshot), Some(hash)) = (snapshot, content) {
        snapshot.record(dst, Some(hash.finalize()));
    }
    Ok(())
}

struct FileCopyTask {
    src: PathBuf,
    dst: PathBuf,
    size: u64,
}

pub(super) fn copy_recursive_chunked(
    src: &Path,
    dst: &Path,
    buf: &mut [u8],
    job: &TransferJob,
    item_bytes: u64,
    abort: Option<&AtomicBool>,
    allow_parallel: bool,
    snapshot: Option<&CopySnapshot>,
) -> Result<(), TransferStop> {
    let transferred = job.transferred_bytes.as_ref();
    let pause = job.pause.as_ref();
    let cancel = job.cancel.as_ref();
    wait_if_paused(pause, cancel, abort)?;
    let meta = copy_metadata(src)?;
    if !meta.is_dir() {
        if item_bytes == 0 {
            job.total_bytes.fetch_add(meta.len(), Ordering::Relaxed);
        }
        return copy_file_chunked(src, dst, buf, transferred, pause, cancel, abort, snapshot);
    }

    let mut dirs = Vec::new();
    let mut files = Vec::new();
    let mut total_bytes = 0u64;
    walk_copy_tree(
        src,
        || wait_if_paused(pause, cancel, abort),
        |child, meta| {
            let target = dst.join(child.strip_prefix(src).map_err(|e| e.to_string())?);
            if meta.is_dir() {
                dirs.push(target);
            } else {
                let size = meta.len();
                total_bytes = total_bytes.saturating_add(size);
                files.push(FileCopyTask {
                    src: child.to_owned(),
                    dst: target,
                    size,
                });
            }
            Ok(())
        },
    )?;

    // A predicted rename can cross a mount point. Reuse the copy plan's
    // size before dispatching workers instead of scanning the tree again.
    if item_bytes == 0 {
        job.total_bytes.fetch_add(total_bytes, Ordering::Relaxed);
    }

    fs::create_dir(dst)
        .map_err(|e| TransferStop::Error(format!("Could not create directory: {e}")))?;

    if let Some(snapshot) = snapshot {
        snapshot.record(dst, None);
    }
    let copied = (|| -> Result<(), TransferStop> {
        for dir in &dirs {
            wait_if_paused(pause, cancel, abort)?;
            fs::create_dir(dir)
                .map_err(|e| TransferStop::Error(format!("Could not create directory: {e}")))?;
            if let Some(snapshot) = snapshot {
                snapshot.record(dir, None);
            }
        }

        let workers = if allow_parallel {
            choose_transfer_workers(files.len(), total_bytes)
        } else {
            1
        };

        if workers <= 1 {
            for task in &files {
                copy_file_chunked(
                    &task.src,
                    &task.dst,
                    buf,
                    transferred,
                    pause,
                    cancel,
                    abort,
                    snapshot,
                )?;
            }
            return Ok(());
        }

        // Longest-Processing-Time-first ordering keeps all cores busy until completion.
        files.sort_unstable_by(|a, b| b.size.cmp(&a.size));

        let next_idx = AtomicUsize::new(0);
        let local_abort = AtomicBool::new(false);
        let first_err: Mutex<Option<TransferStop>> = Mutex::new(None);
        let tasks_slice: &[FileCopyTask] = &files;

        let run_worker = |worker_buf: &mut [u8]| {
            loop {
                if local_abort.load(Ordering::Acquire)
                    || cancel.load(Ordering::Acquire)
                    || abort.is_some_and(|a| a.load(Ordering::Acquire))
                {
                    break;
                }
                let idx = next_idx.fetch_add(1, Ordering::Relaxed);
                let Some(task) = tasks_slice.get(idx) else {
                    break;
                };
                if let Err(stop) = copy_file_chunked(
                    &task.src,
                    &task.dst,
                    worker_buf,
                    transferred,
                    pause,
                    cancel,
                    Some(&local_abort),
                    snapshot,
                ) {
                    local_abort.store(true, Ordering::Release);
                    if let Ok(mut guard) = first_err.lock()
                        && guard.is_none()
                    {
                        *guard = Some(stop);
                    }
                    break;
                }
            }
        };

        std::thread::scope(|scope| {
            for _ in 1..workers {
                scope.spawn(|| {
                    let mut worker_buf = vec![0u8; CHUNK_SIZE];
                    run_worker(&mut worker_buf);
                });
            }
            run_worker(buf);
        });

        if let Ok(mut guard) = first_err.lock()
            && let Some(stop) = guard.take()
        {
            return Err(stop);
        }
        wait_if_paused(pause, cancel, abort)?;
        Ok(())
    })();

    if let Err(stop) = copied {
        let _ = fs::remove_dir_all(dst);
        return Err(stop);
    }
    Ok(())
}

pub(super) fn execute_planned_target(
    src: &Path,
    dst: &Path,
    kind: TransferKind,
    overwrite: bool,
    item_bytes: u64,
    buf: &mut [u8],
    job: &TransferJob,
    abort: Option<&AtomicBool>,
    allow_parallel: bool,
) -> Result<TransferPair, TransferStop> {
    wait_if_paused(&job.pause, &job.cancel, abort)?;
    let snapshot = (matches!(kind, TransferKind::Copy) && !overwrite).then(CopySnapshot::new);
    let mut copied = false;
    let cleanup = transfer_target(src, dst, kind, overwrite, || {
        copied = true;
        copy_recursive_chunked(
            src,
            dst,
            buf,
            job,
            item_bytes,
            abort,
            allow_parallel,
            snapshot.as_ref(),
        )
    })?;
    if !copied && item_bytes > 0 {
        // Different prefixes can also refer to the same volume.
        job.total_bytes.fetch_sub(item_bytes, Ordering::Relaxed);
    }
    Ok(TransferPair {
        from: src.to_string_lossy().into_owned(),
        to: dst.to_string_lossy().into_owned(),
        copy_snapshot: snapshot.and_then(CopySnapshot::finish),
        cleanup,
    })
}

pub(super) fn transfer_one_chunked(
    src_str: &str,
    dest: &Path,
    kind: TransferKind,
    policy: ConflictPolicy,
    item_bytes: u64,
    buf: &mut [u8],
    job: &TransferJob,
) -> Result<Option<(TransferPair, bool)>, TransferStop> {
    wait_if_paused(&job.pause, &job.cancel, None)?;
    let src = Path::new(src_str);
    let Some((dst, overwrite)) = resolve_transfer_target(src, dest, policy)? else {
        return Ok(None);
    };
    let pair =
        execute_planned_target(src, &dst, kind, overwrite, item_bytes, buf, job, None, true)?;
    Ok(Some((pair, overwrite)))
}
