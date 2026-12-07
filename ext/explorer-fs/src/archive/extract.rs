use std::fs::{self, File};
use std::io::{self, BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

use flate2::read::GzDecoder;
use zip::ZipArchive;

use crate::types::{ArchiveJobKind, TransferJobState};

use super::{
    ARCHIVE_CHUNK_SIZE, ArchiveJob, ArchiveProgressCtx, ArchiveStop, ProgressReader, archive_stem,
    copy_reader_to_file_chunked, is_supported_archive, register_job, safe_join, unique_folder_path,
};

fn validate_extract_target(
    archive_path: &str,
    dest_dir: &str,
    into_subfolder: bool,
) -> Result<(PathBuf, PathBuf), String> {
    let src = Path::new(archive_path);
    if !src.is_file() {
        return Err(format!("Archive “{archive_path}” does not exist."));
    }
    if !is_supported_archive(archive_path) {
        return Err("Unsupported archive format.".to_owned());
    }
    let base_dest = Path::new(dest_dir);
    if !base_dest.is_dir() {
        return Err(format!("Destination “{dest_dir}” is not a directory."));
    }

    let target_dir = if into_subfolder {
        unique_folder_path(base_dest, &archive_stem(src))
    } else {
        base_dest.to_path_buf()
    };

    Ok((src.to_path_buf(), target_dir))
}

fn open_archive_progress_reader(
    src: &Path,
    ctx: &ArchiveProgressCtx,
) -> Result<(ProgressReader<File>, u64), ArchiveStop> {
    let file =
        File::open(src).map_err(|e| ArchiveStop::Error(format!("Could not open archive: {e}")))?;
    let size = file.metadata().map(|m| m.len()).unwrap_or(0);
    Ok((ProgressReader::new(file, ctx.clone(), true), size))
}

fn run_extract_inner(
    src: &Path,
    target_dir: &Path,
    ctx: &ArchiveProgressCtx,
) -> Result<(), ArchiveStop> {
    ctx.check_cancelled()?;
    let lower = src.to_string_lossy().to_ascii_lowercase();
    if lower.ends_with(".zip") || lower.ends_with(".3mf") {
        extract_zip(src, target_dir, ctx)
    } else if lower.ends_with(".7z") {
        extract_7z(src, target_dir, ctx)
    } else if lower.ends_with(".tar") {
        let (reader, size) = open_archive_progress_reader(src, ctx)?;
        ctx.set_totals(size, 0);
        extract_tar_reader(BufReader::new(reader), target_dir, ctx, false)
    } else if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") {
        let (reader, size) = open_archive_progress_reader(src, ctx)?;
        ctx.set_totals(size, 0);
        extract_tar_reader(GzDecoder::new(BufReader::new(reader)), target_dir, ctx, false)
    } else if lower.ends_with(".tar.bz2") || lower.ends_with(".tbz2") {
        let (reader, size) = open_archive_progress_reader(src, ctx)?;
        ctx.set_totals(size, 0);
        let decoder = bzip2_rs::DecoderReader::new(BufReader::new(reader));
        extract_tar_reader(decoder, target_dir, ctx, false)
    } else if lower.ends_with(".tar.xz") || lower.ends_with(".txz") {
        let (reader, size) = open_archive_progress_reader(src, ctx)?;
        ctx.set_totals(size, 0);
        let mut buffered = BufReader::new(reader);
        let mut decoded = Vec::new();
        lzma_rs::xz_decompress(&mut buffered, &mut decoded)
            .map_err(|e| ctx.wrap_err(format!("Could not decompress .xz archive: {e}")))?;
        ctx.check_cancelled()?;
        extract_tar_reader(io::Cursor::new(decoded), target_dir, ctx, false)
    } else if lower.ends_with(".tar.zst") || lower.ends_with(".tzst") {
        let (reader, size) = open_archive_progress_reader(src, ctx)?;
        ctx.set_totals(size, 0);
        let decoder = ruzstd::StreamingDecoder::new(BufReader::new(reader))
            .map_err(|e| ctx.wrap_err(format!("Could not open .zst stream: {e}")))?;
        extract_tar_reader(decoder, target_dir, ctx, false)
    } else if lower.ends_with(".gz") {
        extract_single_gz(src, target_dir, ctx)
    } else if lower.ends_with(".rar") {
        ctx.set_totals(0, 0);
        if let Some(name) = src.file_name().and_then(|n| n.to_str()) {
            ctx.set_current_name(name);
        }
        extract_with_system_tar(src, target_dir, ctx)
    } else {
        Err(ArchiveStop::Error("Unsupported archive format.".to_owned()))
    }
}

/// Extracts `archive_path` into `dest_dir` (or a new `<stem>` subfolder inside `dest_dir`
/// when `into_subfolder` is `true`), returning the final destination directory path.
pub fn extract_archive(
    archive_path: &str,
    dest_dir: &str,
    into_subfolder: bool,
) -> Result<String, String> {
    let (src, target_dir) = validate_extract_target(archive_path, dest_dir, into_subfolder)?;
    if into_subfolder {
        fs::create_dir_all(&target_dir)
            .map_err(|e| format!("Could not create extraction folder: {e}"))?;
    }
    let ctx = ArchiveProgressCtx::noop();
    if let Err(stop) = run_extract_inner(&src, &target_dir, &ctx) {
        if into_subfolder {
            let _ = fs::remove_dir_all(&target_dir);
        }
        return match stop {
            ArchiveStop::Cancelled => Err("Extraction cancelled.".to_owned()),
            ArchiveStop::Error(msg) => Err(msg),
        };
    }
    Ok(target_dir.to_string_lossy().into_owned())
}

fn extract_zip(
    src: &Path,
    dest: &Path,
    ctx: &ArchiveProgressCtx,
) -> Result<(), ArchiveStop> {
    let file =
        File::open(src).map_err(|e| ArchiveStop::Error(format!("Could not open ZIP: {e}")))?;
    let mut archive = ZipArchive::new(file)
        .map_err(|e| ArchiveStop::Error(format!("Invalid ZIP archive: {e}")))?;

    let mut total_bytes = 0u64;
    let mut total_items = 0u32;
    for i in 0..archive.len() {
        ctx.check_cancelled()?;
        if let Ok(entry) = archive.by_index(i)
            && !entry.is_dir()
        {
            total_bytes = total_bytes.saturating_add(entry.size());
            total_items = total_items.saturating_add(1);
        }
    }
    ctx.set_totals(total_bytes, total_items);

    let mut buf = vec![0u8; ARCHIVE_CHUNK_SIZE];
    for i in 0..archive.len() {
        ctx.check_cancelled()?;
        let mut entry = archive
            .by_index(i)
            .map_err(|e| ctx.wrap_err(format!("Could not read ZIP entry: {e}")))?;
        let Some(rel) = entry.enclosed_name().map(|p| p.to_path_buf()) else {
            return Err(ArchiveStop::Error(format!(
                "Blocked unsafe path in ZIP: {}",
                entry.name()
            )));
        };
        let out_path = safe_join(dest, &rel).map_err(ArchiveStop::Error)?;
        if entry.is_dir() {
            fs::create_dir_all(&out_path)
                .map_err(|e| ctx.wrap_err(format!("Could not create directory: {e}")))?;
        } else {
            if let Some(parent) = out_path.parent() {
                fs::create_dir_all(parent).map_err(|e| {
                    ctx.wrap_err(format!("Could not create parent directory: {e}"))
                })?;
            }
            ctx.set_current_name(entry.name());
            copy_reader_to_file_chunked(&mut entry, &out_path, &mut buf, ctx, true)?;
            ctx.inc_processed_items();
        }
    }
    Ok(())
}

fn extract_7z(
    src: &Path,
    dest: &Path,
    ctx: &ArchiveProgressCtx,
) -> Result<(), ArchiveStop> {
    let mut reader = sevenz_rust::SevenZReader::open(src, sevenz_rust::Password::empty())
        .map_err(|e| ArchiveStop::Error(format!("Could not extract 7z archive: {e}")))?;

    let mut total_bytes = 0u64;
    let mut total_items = 0u32;
    for entry in &reader.archive().files {
        if !entry.is_directory() {
            total_bytes = total_bytes.saturating_add(entry.size());
            total_items = total_items.saturating_add(1);
        }
    }
    ctx.set_totals(total_bytes, total_items);

    let mut buf = vec![0u8; ARCHIVE_CHUNK_SIZE];
    let mut stop_err: Option<ArchiveStop> = None;

    let res = reader.for_each_entries(|entry, entry_reader| {
        if ctx.is_cancelled() {
            stop_err = Some(ArchiveStop::Cancelled);
            return Ok(false);
        }
        let rel = Path::new(entry.name());
        let out_path = match safe_join(dest, rel) {
            Ok(p) => p,
            Err(msg) => {
                stop_err = Some(ArchiveStop::Error(msg));
                return Ok(false);
            }
        };
        if entry.is_directory() {
            if let Err(e) = fs::create_dir_all(&out_path) {
                stop_err = Some(ArchiveStop::Error(format!("Could not create directory: {e}")));
                return Ok(false);
            }
            return Ok(true);
        }
        if let Some(parent) = out_path.parent()
            && let Err(e) = fs::create_dir_all(parent)
        {
            stop_err = Some(ArchiveStop::Error(format!(
                "Could not create parent directory: {e}"
            )));
            return Ok(false);
        }
        ctx.set_current_name(entry.name());
        if let Err(stop) = copy_reader_to_file_chunked(entry_reader, &out_path, &mut buf, ctx, true)
        {
            stop_err = Some(stop);
            return Ok(false);
        }
        ctx.inc_processed_items();
        Ok(true)
    });

    if let Some(stop) = stop_err {
        return Err(stop);
    }
    if ctx.is_cancelled() {
        return Err(ArchiveStop::Cancelled);
    }
    res.map_err(|e| ctx.wrap_err(format!("Could not extract 7z archive: {e}")))?;
    Ok(())
}

fn extract_tar_reader<R: Read>(
    reader: R,
    dest: &Path,
    ctx: &ArchiveProgressCtx,
    count_bytes: bool,
) -> Result<(), ArchiveStop> {
    let mut archive = tar::Archive::new(reader);
    let entries = archive
        .entries()
        .map_err(|e| ctx.wrap_err(format!("Could not read TAR entries: {e}")))?;
    let mut buf = vec![0u8; ARCHIVE_CHUNK_SIZE];

    for entry_res in entries {
        ctx.check_cancelled()?;
        let mut entry =
            entry_res.map_err(|e| ctx.wrap_err(format!("Invalid TAR entry: {e}")))?;
        let rel = entry
            .path()
            .map_err(|e| ctx.wrap_err(format!("Invalid TAR path: {e}")))?
            .into_owned();
        let out_path = safe_join(dest, &rel).map_err(ArchiveStop::Error)?;
        if entry.header().entry_type().is_dir() {
            fs::create_dir_all(&out_path)
                .map_err(|e| ctx.wrap_err(format!("Could not create directory: {e}")))?;
        } else if entry.header().entry_type().is_file() {
            if let Some(parent) = out_path.parent() {
                fs::create_dir_all(parent).map_err(|e| {
                    ctx.wrap_err(format!("Could not create parent directory: {e}"))
                })?;
            }
            ctx.set_current_name(&rel.to_string_lossy());
            copy_reader_to_file_chunked(&mut entry, &out_path, &mut buf, ctx, count_bytes)?;
            ctx.inc_processed_items();
        }
    }
    Ok(())
}

fn extract_single_gz(
    src: &Path,
    dest: &Path,
    ctx: &ArchiveProgressCtx,
) -> Result<(), ArchiveStop> {
    let (reader, size) = open_archive_progress_reader(src, ctx)?;
    ctx.set_totals(size, 1);
    let out_name = archive_stem(src);
    ctx.set_current_name(&out_name);
    let out_path = dest.join(out_name);
    let mut decoder = GzDecoder::new(BufReader::new(reader));
    let mut buf = vec![0u8; ARCHIVE_CHUNK_SIZE];
    copy_reader_to_file_chunked(&mut decoder, &out_path, &mut buf, ctx, false)?;
    ctx.inc_processed_items();
    Ok(())
}

fn extract_with_system_tar(
    src: &Path,
    dest: &Path,
    ctx: &ArchiveProgressCtx,
) -> Result<(), ArchiveStop> {
    use std::process::{Command, Stdio};

    let mut cmd = Command::new("tar");
    cmd.arg("-xf")
        .arg(src)
        .arg("-C")
        .arg(dest)
        .stdout(Stdio::null())
        .stderr(Stdio::piped());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd.spawn().map_err(|e| {
        ArchiveStop::Error(format!("Could not invoke system tar for RAR extraction: {e}"))
    })?;

    loop {
        if ctx.is_cancelled() {
            let _ = child.kill();
            let _ = child.wait();
            return Err(ArchiveStop::Cancelled);
        }
        match child.try_wait() {
            Ok(Some(_)) => {
                let output = child
                    .wait_with_output()
                    .map_err(|e| ArchiveStop::Error(format!("RAR extraction failed: {e}")))?;
                if !output.status.success() {
                    let stderr = String::from_utf8_lossy(&output.stderr);
                    return Err(ArchiveStop::Error(format!(
                        "RAR extraction failed (requires Windows 11 23H2+ libarchive or unrar): {}",
                        stderr.trim()
                    )));
                }
                return Ok(());
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(40)),
            Err(e) => {
                return Err(ArchiveStop::Error(format!("RAR extraction failed: {e}")));
            }
        }
    }
}

fn run_extract_job(
    job: Arc<ArchiveJob>,
    src: PathBuf,
    target_dir: PathBuf,
    into_subfolder: bool,
) {
    if into_subfolder && let Err(e) = fs::create_dir_all(&target_dir) {
        if let Ok(mut guard) = job.state.lock() {
            guard.error = Some(format!("Could not create extraction folder: {e}"));
            guard.state = TransferJobState::Error;
        }
        return;
    }

    let res = run_extract_inner(&src, &target_dir, &job.ctx);
    match res {
        Ok(()) => {
            let total = job.ctx.total_bytes.load(Ordering::Relaxed);
            if total > 0 {
                job.ctx.processed_bytes.store(total, Ordering::Relaxed);
            }
            if let Ok(mut guard) = job.state.lock() {
                guard.output_path = Some(target_dir.to_string_lossy().into_owned());
                guard.state = TransferJobState::Done;
            }
        }
        Err(ArchiveStop::Cancelled) => {
            if into_subfolder {
                let _ = fs::remove_dir_all(&target_dir);
            }
            if let Ok(mut guard) = job.state.lock() {
                guard.state = TransferJobState::Cancelled;
            }
        }
        Err(ArchiveStop::Error(msg)) => {
            if into_subfolder {
                let _ = fs::remove_dir_all(&target_dir);
            }
            if let Ok(mut guard) = job.state.lock() {
                guard.error = Some(msg);
                guard.state = TransferJobState::Error;
            }
        }
    }
}

/// Starts an asynchronous background extraction job and returns its `job_id`.
pub fn start_extract_job(
    archive_path: String,
    dest_dir: String,
    into_subfolder: bool,
) -> Result<u32, String> {
    let (src, target_dir) = validate_extract_target(&archive_path, &dest_dir, into_subfolder)?;
    let initial_name = src
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default()
        .to_owned();
    let job = register_job(ArchiveJobKind::Extract, initial_name);
    let job_id = job.id;
    std::thread::spawn(move || {
        run_extract_job(job, src, target_dir, into_subfolder);
    });
    Ok(job_id)
}
