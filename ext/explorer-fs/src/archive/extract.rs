use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use flate2::read::GzDecoder;
use zip::ZipArchive;

use crate::types::{
    ArchiveJobKind, ConflictPolicy, ExtractConflictItem, ExtractConflictRule, FileEntry,
    TransferJobState,
};

use super::browse::{list_rar_entries_raw, list_tar_entries_raw};
use super::{
    ARCHIVE_CHUNK_SIZE, ArchiveJob, ArchiveProgressCtx, ArchiveStop, DirCache, ProgressReader,
    archive_stem, copy_reader_to_file_chunked, copy_reader_to_file_chunked_abortable,
    is_supported_archive, is_tar_archive, normalize_rel_entry, register_job, safe_join,
    unique_folder_path,
};

const ZIP_PARALLEL_MIN_TASKS: usize = 4;
const ZIP_PARALLEL_MIN_FILES_ANY_SIZE: usize = 32;
const ZIP_PARALLEL_MIN_BYTES: u64 = 4 * 1024 * 1024;
const ZIP_PARALLEL_MAX_WORKERS: usize = 8;

fn unique_destination_reserved(
    dest_dir: &Path,
    name: &str,
    reserved: &HashSet<String>,
) -> PathBuf {
    let is_taken = |p: &Path| {
        p.exists() || reserved.contains(&p.to_string_lossy().to_ascii_lowercase())
    };
    let initial = dest_dir.join(name);
    if !is_taken(&initial) {
        return initial;
    }
    let path = Path::new(name);
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or(name);
    let ext = path.extension().and_then(|e| e.to_str());

    for n in 1u64.. {
        let candidate_name = match ext {
            Some(e) if !e.is_empty() => {
                if n == 1 {
                    format!("{stem} - Copy.{e}")
                } else {
                    format!("{stem} - Copy ({n}).{e}")
                }
            }
            _ => {
                if n == 1 {
                    format!("{name} - Copy")
                } else {
                    format!("{name} - Copy ({n})")
                }
            }
        };
        let candidate = dest_dir.join(candidate_name);
        if !is_taken(&candidate) {
            return candidate;
        }
    }
    dest_dir.join(format!("{name} - Copy"))
}

#[derive(Debug, Clone)]
pub(super) struct ExtractConflictResolver {
    by_rel: HashMap<String, ConflictPolicy>,
    default_policy: ConflictPolicy,
}

impl ExtractConflictResolver {
    pub(super) fn overwrite_all() -> Self {
        Self {
            by_rel: HashMap::new(),
            default_policy: ConflictPolicy::Overwrite,
        }
    }

    pub(super) fn from_rules(
        rules: Vec<ExtractConflictRule>,
        default_policy: ConflictPolicy,
    ) -> Self {
        let mut by_rel = HashMap::with_capacity(rules.len());
        for rule in rules {
            let norm = normalize_rel_entry(&rule.relative_path);
            if !norm.is_empty() {
                by_rel.insert(norm.to_ascii_lowercase(), rule.policy);
            }
        }
        Self {
            by_rel,
            default_policy,
        }
    }

    fn policy_for(&self, rel_norm: &str) -> ConflictPolicy {
        self.by_rel
            .get(&rel_norm.to_ascii_lowercase())
            .copied()
            .unwrap_or(self.default_policy)
    }

    fn needs_staging(&self) -> bool {
        self.default_policy != ConflictPolicy::Overwrite
            || self
                .by_rel
                .values()
                .any(|p| *p != ConflictPolicy::Overwrite)
    }

    fn resolve_file_output(
        &self,
        rel_norm: &str,
        out_path: &Path,
        ctx: &ArchiveProgressCtx,
        dir_cache: &mut DirCache,
    ) -> Result<Option<PathBuf>, ArchiveStop> {
        let Ok(meta) = fs::symlink_metadata(out_path) else {
            return Ok(Some(out_path.to_path_buf()));
        };

        match self.policy_for(rel_norm) {
            ConflictPolicy::Skip => Ok(None),
            ConflictPolicy::KeepBoth => {
                let parent = out_path.parent().unwrap_or_else(|| Path::new("."));
                let name = out_path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("file");
                Ok(Some(crate::ops::unique_destination(parent, name)))
            }
            ConflictPolicy::Overwrite => {
                if meta.is_dir() {
                    fs::remove_dir_all(out_path).map_err(|e| {
                        ctx.wrap_err(format!("Could not replace existing folder: {e}"))
                    })?;
                    dir_cache.invalidate(out_path);
                }
                Ok(Some(out_path.to_path_buf()))
            }
        }
    }

    fn ensure_dir_entry(
        &self,
        rel_norm: &str,
        out_path: &Path,
        ctx: &ArchiveProgressCtx,
        dir_cache: &mut DirCache,
    ) -> Result<(), ArchiveStop> {
        if let Ok(meta) = fs::symlink_metadata(out_path) {
            if meta.is_dir() {
                let _ = dir_cache.ensure_dir(out_path);
                return Ok(());
            }
            match self.policy_for(rel_norm) {
                ConflictPolicy::Skip | ConflictPolicy::KeepBoth => return Ok(()),
                ConflictPolicy::Overwrite => {
                    fs::remove_file(out_path).map_err(|e| {
                        ctx.wrap_err(format!("Could not replace existing file with folder: {e}"))
                    })?;
                }
            }
        }
        dir_cache
            .ensure_dir(out_path)
            .map_err(|e| ctx.wrap_err(format!("Could not create directory: {e}")))
    }
}

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = y - if m <= 2 { 1 } else { 0 };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn zip_datetime_to_unix_ms(dt: zip::DateTime, fallback_ms: f64) -> f64 {
    let year = i64::from(dt.year());
    let month = i64::from(dt.month());
    let day = i64::from(dt.day());
    if year < 1980 || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return fallback_ms;
    }
    let days = days_from_civil(year, month, day);
    let secs = days * 86_400
        + i64::from(dt.hour()) * 3_600
        + i64::from(dt.minute()) * 60
        + i64::from(dt.second());
    (secs as f64) * 1000.0
}

fn build_archive_file_entry(
    archive_path: &str,
    rel_norm: &str,
    is_dir: bool,
    size: f64,
    modified_ms: f64,
) -> FileEntry {
    let name = rel_norm.rsplit('/').next().unwrap_or(rel_norm).to_owned();
    let extension = if is_dir {
        String::new()
    } else {
        Path::new(&name)
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_default()
    };
    let kind = crate::ops::classify_kind(is_dir, &extension);
    FileEntry {
        name,
        path: format!("archive://{archive_path}|{rel_norm}"),
        is_dir,
        is_hidden: false,
        size: if is_dir { 0.0 } else { size },
        modified_ms,
        extension,
        kind,
    }
}

fn build_disk_file_entry(path: &Path) -> Option<FileEntry> {
    let meta = fs::metadata(path).or_else(|_| fs::symlink_metadata(path)).ok()?;
    let name = path.file_name()?.to_string_lossy().into_owned();
    let is_dir = meta.is_dir();
    let size = if is_dir { 0.0 } else { meta.len() as f64 };
    let modified_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as f64)
        .unwrap_or(0.0);
    let extension = if is_dir {
        String::new()
    } else {
        path.extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_default()
    };
    let kind = crate::ops::classify_kind(is_dir, &extension);
    Some(FileEntry {
        name,
        path: path.to_string_lossy().into_owned(),
        is_dir,
        is_hidden: false,
        size,
        modified_ms,
        extension,
        kind,
    })
}

/// Inspects an archive against `dest_dir` and returns destination collisions that would occur
/// when extracting directly into `dest_dir` (`into_subfolder = false`).
pub fn inspect_extract_conflicts(
    archive_path: &str,
    dest_dir: &str,
) -> Result<Vec<ExtractConflictItem>, String> {
    let (src, dest) = validate_extract_target(archive_path, dest_dir, false)?;
    let archive_modified_ms = fs::metadata(&src)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as f64)
        .unwrap_or(0.0);

    let lower = archive_path.to_ascii_lowercase();
    let mut raw_entries: Vec<(String, bool, f64, f64)> = Vec::new();

    if lower.ends_with(".zip") || lower.ends_with(".3mf") {
        let file = File::open(&src).map_err(|e| format!("Could not open ZIP: {e}"))?;
        let mut archive =
            ZipArchive::new(file).map_err(|e| format!("Invalid ZIP archive: {e}"))?;
        for i in 0..archive.len() {
            let Ok(entry) = archive.by_index_raw(i) else {
                continue;
            };
            let Some(rel) = entry.enclosed_name().map(|p| p.to_path_buf()) else {
                continue;
            };
            let norm = normalize_rel_entry(&rel.to_string_lossy());
            if norm.is_empty() {
                continue;
            }
            let modified_ms = entry
                .last_modified()
                .map(|dt| zip_datetime_to_unix_ms(dt, archive_modified_ms))
                .unwrap_or(archive_modified_ms);
            raw_entries.push((norm, entry.is_dir(), entry.size() as f64, modified_ms));
        }
    } else if lower.ends_with(".7z") {
        let reader = sevenz_rust::SevenZReader::open(&src, sevenz_rust::Password::empty())
            .map_err(|e| format!("Invalid 7z archive: {e}"))?;
        for entry in &reader.archive().files {
            let norm = normalize_rel_entry(entry.name());
            if norm.is_empty() {
                continue;
            }
            raw_entries.push((
                norm,
                entry.is_directory(),
                entry.size() as f64,
                archive_modified_ms,
            ));
        }
    } else if is_tar_archive(&lower) {
        for (norm, is_dir, size) in list_tar_entries_raw(&src, &lower)? {
            raw_entries.push((norm, is_dir, size, archive_modified_ms));
        }
    } else if lower.ends_with(".gz") {
        let out_name = normalize_rel_entry(&archive_stem(&src));
        if !out_name.is_empty() {
            let size = fs::metadata(&src).map(|m| m.len() as f64).unwrap_or(0.0);
            raw_entries.push((out_name, false, size, archive_modified_ms));
        }
    } else if lower.ends_with(".rar") {
        for (norm, is_dir, size) in list_rar_entries_raw(&src)? {
            raw_entries.push((norm, is_dir, size, archive_modified_ms));
        }
    } else {
        return Err("Unsupported archive format.".to_owned());
    }

    let mut conflicts = Vec::new();
    let mut seen = HashSet::new();

    for (rel_norm, is_dir, size, modified_ms) in raw_entries {
        let Ok(out_path) = safe_join(&dest, Path::new(&rel_norm)) else {
            continue;
        };
        let Some(existing) = build_disk_file_entry(&out_path) else {
            continue;
        };
        // Merging archive files into an existing destination folder is normal; only report a
        // directory entry as a conflict if it collides with an existing regular file.
        if is_dir && existing.is_dir {
            continue;
        }
        let key = rel_norm.to_ascii_lowercase();
        if !seen.insert(key) {
            continue;
        }
        let source = build_archive_file_entry(archive_path, &rel_norm, is_dir, size, modified_ms);
        conflicts.push(ExtractConflictItem {
            relative_path: rel_norm,
            source,
            existing,
        });
    }

    Ok(conflicts)
}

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

fn drain_reader_chunked<R: Read + ?Sized>(
    reader: &mut R,
    buf: &mut [u8],
    ctx: &ArchiveProgressCtx,
    count_bytes: bool,
) -> Result<(), ArchiveStop> {
    loop {
        ctx.check_cancelled()?;
        let n = reader
            .read(buf)
            .map_err(|e| ctx.wrap_err(format!("Could not read skipped entry: {e}")))?;
        if n == 0 {
            break;
        }
        if count_bytes {
            ctx.add_processed_bytes(n as u64);
        }
    }
    Ok(())
}

fn run_extract_inner(
    src: &Path,
    target_dir: &Path,
    ctx: &ArchiveProgressCtx,
    resolver: &ExtractConflictResolver,
) -> Result<(), ArchiveStop> {
    ctx.check_cancelled()?;
    let lower = src.to_string_lossy().to_ascii_lowercase();
    if lower.ends_with(".zip") || lower.ends_with(".3mf") {
        extract_zip(src, target_dir, ctx, resolver)
    } else if lower.ends_with(".7z") {
        extract_7z(src, target_dir, ctx, resolver)
    } else if lower.ends_with(".tar") {
        let (reader, size) = open_archive_progress_reader(src, ctx)?;
        ctx.set_totals(size, 0);
        extract_tar_reader(BufReader::new(reader), target_dir, ctx, false, resolver)
    } else if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") {
        let (reader, size) = open_archive_progress_reader(src, ctx)?;
        ctx.set_totals(size, 0);
        extract_tar_reader(
            GzDecoder::new(BufReader::new(reader)),
            target_dir,
            ctx,
            false,
            resolver,
        )
    } else if lower.ends_with(".tar.bz2") || lower.ends_with(".tbz2") {
        let (reader, size) = open_archive_progress_reader(src, ctx)?;
        ctx.set_totals(size, 0);
        let decoder = bzip2_rs::DecoderReader::new(BufReader::new(reader));
        extract_tar_reader(decoder, target_dir, ctx, false, resolver)
    } else if lower.ends_with(".tar.xz") || lower.ends_with(".txz") {
        let (reader, size) = open_archive_progress_reader(src, ctx)?;
        ctx.set_totals(size, 0);
        let mut buffered = BufReader::new(reader);
        let mut decoded = Vec::new();
        lzma_rs::xz_decompress(&mut buffered, &mut decoded)
            .map_err(|e| ctx.wrap_err(format!("Could not decompress .xz archive: {e}")))?;
        ctx.check_cancelled()?;
        extract_tar_reader(io::Cursor::new(decoded), target_dir, ctx, false, resolver)
    } else if lower.ends_with(".tar.zst") || lower.ends_with(".tzst") {
        let (reader, size) = open_archive_progress_reader(src, ctx)?;
        ctx.set_totals(size, 0);
        let decoder = ruzstd::StreamingDecoder::new(BufReader::new(reader))
            .map_err(|e| ctx.wrap_err(format!("Could not open .zst stream: {e}")))?;
        extract_tar_reader(decoder, target_dir, ctx, false, resolver)
    } else if lower.ends_with(".gz") {
        extract_single_gz(src, target_dir, ctx, resolver)
    } else if lower.ends_with(".rar") {
        ctx.set_totals(0, 0);
        if let Some(name) = src.file_name().and_then(|n| n.to_str()) {
            ctx.set_current_name(name);
        }
        extract_rar_with_conflicts(src, target_dir, ctx, resolver)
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
    extract_archive_with_conflicts(
        archive_path,
        dest_dir,
        into_subfolder,
        Vec::new(),
        ConflictPolicy::Overwrite,
    )
}

/// Synchronous extraction supporting explicit per-entry conflict policies.
pub fn extract_archive_with_conflicts(
    archive_path: &str,
    dest_dir: &str,
    into_subfolder: bool,
    conflict_rules: Vec<ExtractConflictRule>,
    default_policy: ConflictPolicy,
) -> Result<String, String> {
    let (src, target_dir) = validate_extract_target(archive_path, dest_dir, into_subfolder)?;
    if into_subfolder {
        fs::create_dir_all(&target_dir)
            .map_err(|e| format!("Could not create extraction folder: {e}"))?;
    }
    let ctx = ArchiveProgressCtx::noop();
    let resolver = if into_subfolder {
        ExtractConflictResolver::overwrite_all()
    } else {
        ExtractConflictResolver::from_rules(conflict_rules, default_policy)
    };
    if let Err(stop) = run_extract_inner(&src, &target_dir, &ctx, &resolver) {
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

struct ZipExtractTask {
    index: usize,
    final_path: PathBuf,
    display_name: String,
    uncompressed_size: u64,
}

fn choose_zip_worker_count(task_count: usize, active_bytes: u64) -> usize {
    if task_count < ZIP_PARALLEL_MIN_TASKS {
        return 1;
    }
    let worth_parallel = task_count >= ZIP_PARALLEL_MIN_FILES_ANY_SIZE
        || active_bytes >= ZIP_PARALLEL_MIN_BYTES;
    if !worth_parallel {
        return 1;
    }
    let avail = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1);
    avail.min(ZIP_PARALLEL_MAX_WORKERS).min(task_count).max(1)
}

fn run_zip_worker_loop<R: Read + io::Seek>(
    archive: &mut ZipArchive<R>,
    tasks: &[ZipExtractTask],
    next_idx: &AtomicUsize,
    abort: &AtomicBool,
    first_err: &Mutex<Option<ArchiveStop>>,
    ctx: &ArchiveProgressCtx,
) {
    let mut buf = vec![0u8; ARCHIVE_CHUNK_SIZE];
    loop {
        if abort.load(Ordering::Relaxed) || ctx.is_cancelled() {
            break;
        }
        let pos = next_idx.fetch_add(1, Ordering::Relaxed);
        let Some(task) = tasks.get(pos) else {
            break;
        };
        let mut entry = match archive.by_index(task.index) {
            Ok(e) => e,
            Err(e) => {
                abort.store(true, Ordering::Relaxed);
                if let Ok(mut guard) = first_err.lock()
                    && guard.is_none()
                {
                    *guard = Some(ctx.wrap_err(format!("Could not read ZIP entry: {e}")));
                }
                break;
            }
        };
        ctx.set_current_name(&task.display_name);
        if let Err(stop) = copy_reader_to_file_chunked_abortable(
            &mut entry,
            &task.final_path,
            &mut buf,
            ctx,
            true,
            Some(abort),
        ) {
            abort.store(true, Ordering::Relaxed);
            if let Ok(mut guard) = first_err.lock()
                && guard.is_none()
            {
                *guard = Some(stop);
            }
            break;
        }
        ctx.inc_processed_items();
    }
}

fn extract_zip(
    src: &Path,
    dest: &Path,
    ctx: &ArchiveProgressCtx,
    resolver: &ExtractConflictResolver,
) -> Result<(), ArchiveStop> {
    let file =
        File::open(src).map_err(|e| ArchiveStop::Error(format!("Could not open ZIP: {e}")))?;
    let mut archive = ZipArchive::new(BufReader::with_capacity(64 * 1024, file))
        .map_err(|e| ArchiveStop::Error(format!("Invalid ZIP archive: {e}")))?;

    // Phase 1: Single fast Central Directory pass (by_index_raw, no decoder init) to
    // validate paths, create all directories, resolve conflict policies, and deduplicate
    // destination paths so worker threads never contend on the same output file.
    let mut total_bytes = 0u64;
    let mut total_items = 0u32;
    let mut skipped_bytes = 0u64;
    let mut skipped_items = 0u32;
    let mut active_bytes = 0u64;

    let mut dir_cache = DirCache::new();
    let _ = dir_cache.ensure_dir(dest);

    let mut tasks: Vec<ZipExtractTask> = Vec::with_capacity(archive.len());
    let mut reserved_paths: HashSet<String> = HashSet::with_capacity(archive.len());
    let mut task_slot_by_path: HashMap<String, usize> = HashMap::with_capacity(archive.len());

    for i in 0..archive.len() {
        ctx.check_cancelled()?;
        let (rel, is_dir, raw_size, display_name) = {
            let raw = archive
                .by_index_raw(i)
                .map_err(|e| ctx.wrap_err(format!("Could not read ZIP entry: {e}")))?;
            let Some(rel) = raw.enclosed_name().map(|p| p.to_path_buf()) else {
                return Err(ArchiveStop::Error(format!(
                    "Blocked unsafe path in ZIP: {}",
                    raw.name()
                )));
            };
            (rel, raw.is_dir(), raw.size(), raw.name().to_owned())
        };
        let rel_norm = normalize_rel_entry(&rel.to_string_lossy());
        let out_path = safe_join(dest, &rel).map_err(ArchiveStop::Error)?;

        if is_dir {
            resolver.ensure_dir_entry(&rel_norm, &out_path, ctx, &mut dir_cache)?;
            continue;
        }

        total_bytes = total_bytes.saturating_add(raw_size);
        total_items = total_items.saturating_add(1);

        let policy = resolver.policy_for(&rel_norm);
        let out_key = out_path.to_string_lossy().to_ascii_lowercase();
        let exists_on_disk = fs::symlink_metadata(&out_path).ok();
        let already_planned = reserved_paths.contains(&out_key);

        let final_path = if exists_on_disk.is_some() || already_planned {
            match policy {
                ConflictPolicy::Skip => {
                    skipped_bytes = skipped_bytes.saturating_add(raw_size);
                    skipped_items = skipped_items.saturating_add(1);
                    continue;
                }
                ConflictPolicy::KeepBoth => {
                    let parent = out_path.parent().unwrap_or_else(|| Path::new("."));
                    let name = out_path
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("file");
                    unique_destination_reserved(parent, name, &reserved_paths)
                }
                ConflictPolicy::Overwrite => {
                    if let Some(meta) = exists_on_disk
                        && meta.is_dir()
                    {
                        fs::remove_dir_all(&out_path).map_err(|e| {
                            ctx.wrap_err(format!("Could not replace existing folder: {e}"))
                        })?;
                        dir_cache.invalidate(&out_path);
                    }
                    out_path
                }
            }
        } else {
            out_path
        };

        if let Some(parent) = final_path.parent() {
            dir_cache.ensure_dir(parent).map_err(|e| {
                ctx.wrap_err(format!("Could not create parent directory: {e}"))
            })?;
        }

        let final_key = final_path.to_string_lossy().to_ascii_lowercase();
        if let Some(&prev_slot) = task_slot_by_path.get(&final_key) {
            // Duplicate archive path with Overwrite: supersede earlier entry cleanly.
            let prev = &mut tasks[prev_slot];
            skipped_bytes = skipped_bytes.saturating_add(prev.uncompressed_size);
            skipped_items = skipped_items.saturating_add(1);
            active_bytes = active_bytes
                .saturating_sub(prev.uncompressed_size)
                .saturating_add(raw_size);
            *prev = ZipExtractTask {
                index: i,
                final_path,
                display_name,
                uncompressed_size: raw_size,
            };
        } else {
            let slot = tasks.len();
            reserved_paths.insert(final_key.clone());
            task_slot_by_path.insert(final_key, slot);
            active_bytes = active_bytes.saturating_add(raw_size);
            tasks.push(ZipExtractTask {
                index: i,
                final_path,
                display_name,
                uncompressed_size: raw_size,
            });
        }
    }

    ctx.set_totals(total_bytes, total_items);
    if skipped_bytes > 0 {
        ctx.add_processed_bytes(skipped_bytes);
    }
    ctx.add_processed_items(skipped_items);

    if tasks.is_empty() {
        return Ok(());
    }

    // Phase 2: Serial extraction for small archives, or work-stealing parallel extraction
    // sorted largest-first (LPT) so large entries start immediately and all cores finish together.
    let worker_count = choose_zip_worker_count(tasks.len(), active_bytes);
    if worker_count <= 1 {
        let mut buf = vec![0u8; ARCHIVE_CHUNK_SIZE];
        for task in &tasks {
            ctx.check_cancelled()?;
            let mut entry = archive
                .by_index(task.index)
                .map_err(|e| ctx.wrap_err(format!("Could not read ZIP entry: {e}")))?;
            ctx.set_current_name(&task.display_name);
            copy_reader_to_file_chunked(&mut entry, &task.final_path, &mut buf, ctx, true)?;
            ctx.inc_processed_items();
        }
        return Ok(());
    }

    tasks.sort_unstable_by(|a, b| b.uncompressed_size.cmp(&a.uncompressed_size));

    let next_idx = AtomicUsize::new(0);
    let abort = AtomicBool::new(false);
    let first_err: Mutex<Option<ArchiveStop>> = Mutex::new(None);
    let tasks_slice: &[ZipExtractTask] = &tasks;

    std::thread::scope(|scope| {
        for _ in 1..worker_count {
            scope.spawn(|| {
                let f = match File::open(src) {
                    Ok(f) => f,
                    Err(e) => {
                        abort.store(true, Ordering::Relaxed);
                        if let Ok(mut guard) = first_err.lock()
                            && guard.is_none()
                        {
                            *guard = Some(ArchiveStop::Error(format!(
                                "Could not open ZIP for parallel extraction: {e}"
                            )));
                        }
                        return;
                    }
                };
                let mut worker_archive = match ZipArchive::new(BufReader::with_capacity(64 * 1024, f)) {
                    Ok(a) => a,
                    Err(e) => {
                        abort.store(true, Ordering::Relaxed);
                        if let Ok(mut guard) = first_err.lock()
                            && guard.is_none()
                        {
                            *guard = Some(ArchiveStop::Error(format!(
                                "Invalid ZIP archive in worker: {e}"
                            )));
                        }
                        return;
                    }
                };
                run_zip_worker_loop(
                    &mut worker_archive,
                    tasks_slice,
                    &next_idx,
                    &abort,
                    &first_err,
                    ctx,
                );
            });
        }

        // Reuse the already-opened archive on the coordinator thread as worker #0.
        run_zip_worker_loop(&mut archive, tasks_slice, &next_idx, &abort, &first_err, ctx);
    });

    if let Ok(mut guard) = first_err.lock()
        && let Some(stop) = guard.take()
    {
        return Err(stop);
    }
    ctx.check_cancelled()?;
    Ok(())
}

fn extract_7z(
    src: &Path,
    dest: &Path,
    ctx: &ArchiveProgressCtx,
    resolver: &ExtractConflictResolver,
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
    let mut dir_cache = DirCache::new();
    let _ = dir_cache.ensure_dir(dest);
    let mut stop_err: Option<ArchiveStop> = None;

    let res = reader.for_each_entries(|entry, entry_reader| {
        if ctx.is_cancelled() {
            stop_err = Some(ArchiveStop::Cancelled);
            return Ok(false);
        }
        let rel = Path::new(entry.name());
        let rel_norm = normalize_rel_entry(entry.name());
        let out_path = match safe_join(dest, rel) {
            Ok(p) => p,
            Err(msg) => {
                stop_err = Some(ArchiveStop::Error(msg));
                return Ok(false);
            }
        };
        if entry.is_directory() {
            if let Err(stop) = resolver.ensure_dir_entry(&rel_norm, &out_path, ctx, &mut dir_cache) {
                stop_err = Some(stop);
                return Ok(false);
            }
            return Ok(true);
        }

        let final_path = match resolver.resolve_file_output(&rel_norm, &out_path, ctx, &mut dir_cache) {
            Ok(Some(p)) => p,
            Ok(None) => {
                ctx.set_current_name(entry.name());
                if let Err(stop) = drain_reader_chunked(entry_reader, &mut buf, ctx, true) {
                    stop_err = Some(stop);
                    return Ok(false);
                }
                ctx.inc_processed_items();
                return Ok(true);
            }
            Err(stop) => {
                stop_err = Some(stop);
                return Ok(false);
            }
        };

        if let Some(parent) = final_path.parent()
            && let Err(e) = dir_cache.ensure_dir(parent)
        {
            stop_err = Some(ArchiveStop::Error(format!(
                "Could not create parent directory: {e}"
            )));
            return Ok(false);
        }
        ctx.set_current_name(entry.name());
        if let Err(stop) =
            copy_reader_to_file_chunked(entry_reader, &final_path, &mut buf, ctx, true)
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
    resolver: &ExtractConflictResolver,
) -> Result<(), ArchiveStop> {
    let mut archive = tar::Archive::new(reader);
    let entries = archive
        .entries()
        .map_err(|e| ctx.wrap_err(format!("Could not read TAR entries: {e}")))?;
    let mut buf = vec![0u8; ARCHIVE_CHUNK_SIZE];
    let mut dir_cache = DirCache::new();
    let _ = dir_cache.ensure_dir(dest);

    for entry_res in entries {
        ctx.check_cancelled()?;
        let mut entry =
            entry_res.map_err(|e| ctx.wrap_err(format!("Invalid TAR entry: {e}")))?;
        let rel = entry
            .path()
            .map_err(|e| ctx.wrap_err(format!("Invalid TAR path: {e}")))?
            .into_owned();
        let rel_norm = normalize_rel_entry(&rel.to_string_lossy());
        let out_path = safe_join(dest, &rel).map_err(ArchiveStop::Error)?;

        if entry.header().entry_type().is_dir() {
            resolver.ensure_dir_entry(&rel_norm, &out_path, ctx, &mut dir_cache)?;
        } else if entry.header().entry_type().is_file() {
            let Some(final_path) =
                resolver.resolve_file_output(&rel_norm, &out_path, ctx, &mut dir_cache)?
            else {
                ctx.set_current_name(&rel.to_string_lossy());
                if count_bytes {
                    ctx.add_processed_bytes(entry.size());
                }
                ctx.inc_processed_items();
                continue;
            };
            if let Some(parent) = final_path.parent() {
                dir_cache.ensure_dir(parent).map_err(|e| {
                    ctx.wrap_err(format!("Could not create parent directory: {e}"))
                })?;
            }
            ctx.set_current_name(&rel.to_string_lossy());
            copy_reader_to_file_chunked(&mut entry, &final_path, &mut buf, ctx, count_bytes)?;
            ctx.inc_processed_items();
        }
    }
    Ok(())
}

fn extract_single_gz(
    src: &Path,
    dest: &Path,
    ctx: &ArchiveProgressCtx,
    resolver: &ExtractConflictResolver,
) -> Result<(), ArchiveStop> {
    let (reader, size) = open_archive_progress_reader(src, ctx)?;
    ctx.set_totals(size, 1);
    let out_name = archive_stem(src);
    let rel_norm = normalize_rel_entry(&out_name);
    ctx.set_current_name(&out_name);
    let mut dir_cache = DirCache::new();
    let _ = dir_cache.ensure_dir(dest);
    let out_path = safe_join(dest, Path::new(&out_name)).map_err(ArchiveStop::Error)?;
    let Some(final_path) =
        resolver.resolve_file_output(&rel_norm, &out_path, ctx, &mut dir_cache)?
    else {
        ctx.add_processed_bytes(size);
        ctx.inc_processed_items();
        return Ok(());
    };
    let mut decoder = GzDecoder::new(BufReader::new(reader));
    let mut buf = vec![0u8; ARCHIVE_CHUNK_SIZE];
    copy_reader_to_file_chunked(&mut decoder, &final_path, &mut buf, ctx, false)?;
    ctx.inc_processed_items();
    Ok(())
}

fn merge_staged_dir(
    stage_root: &Path,
    cur_stage: &Path,
    dest_root: &Path,
    ctx: &ArchiveProgressCtx,
    resolver: &ExtractConflictResolver,
    dir_cache: &mut DirCache,
) -> Result<(), ArchiveStop> {
    let entries = fs::read_dir(cur_stage)
        .map_err(|e| ctx.wrap_err(format!("Could not read staged RAR entries: {e}")))?;
    for entry_res in entries {
        ctx.check_cancelled()?;
        let entry = entry_res
            .map_err(|e| ctx.wrap_err(format!("Could not read staged RAR entry: {e}")))?;
        let staged_path = entry.path();
        let rel = staged_path
            .strip_prefix(stage_root)
            .map_err(|e| ArchiveStop::Error(format!("Invalid staged path: {e}")))?;
        let rel_norm = normalize_rel_entry(&rel.to_string_lossy());
        let out_path = safe_join(dest_root, rel).map_err(ArchiveStop::Error)?;

        let meta = fs::symlink_metadata(&staged_path)
            .map_err(|e| ctx.wrap_err(format!("Could not inspect staged file: {e}")))?;
        if meta.is_dir() {
            resolver.ensure_dir_entry(&rel_norm, &out_path, ctx, dir_cache)?;
            merge_staged_dir(stage_root, &staged_path, dest_root, ctx, resolver, dir_cache)?;
        } else {
            let Some(final_path) =
                resolver.resolve_file_output(&rel_norm, &out_path, ctx, dir_cache)?
            else {
                ctx.inc_processed_items();
                continue;
            };
            if let Some(parent) = final_path.parent() {
                dir_cache.ensure_dir(parent).map_err(|e| {
                    ctx.wrap_err(format!("Could not create parent directory: {e}"))
                })?;
            }
            ctx.set_current_name(&rel_norm);
            if fs::rename(&staged_path, &final_path).is_err() {
                fs::copy(&staged_path, &final_path)
                    .map_err(|e| ctx.wrap_err(format!("Could not write extracted RAR file: {e}")))?;
                let _ = fs::remove_file(&staged_path);
            }
            ctx.inc_processed_items();
        }
    }
    Ok(())
}

fn extract_rar_with_conflicts(
    src: &Path,
    dest: &Path,
    ctx: &ArchiveProgressCtx,
    resolver: &ExtractConflictResolver,
) -> Result<(), ArchiveStop> {
    if !resolver.needs_staging() {
        return extract_with_system_tar(src, dest, ctx);
    }

    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let stage = dest.join(format!(".velofiles-extract-stage-{}-{stamp}", std::process::id()));
    fs::create_dir_all(&stage)
        .map_err(|e| ArchiveStop::Error(format!("Could not create RAR staging folder: {e}")))?;

    let mut dir_cache = DirCache::new();
    let _ = dir_cache.ensure_dir(dest);
    let res = extract_with_system_tar(src, &stage, ctx)
        .and_then(|_| merge_staged_dir(&stage, &stage, dest, ctx, resolver, &mut dir_cache));
    let _ = fs::remove_dir_all(&stage);
    res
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
    resolver: ExtractConflictResolver,
) {
    if into_subfolder && let Err(e) = fs::create_dir_all(&target_dir) {
        if let Ok(mut guard) = job.state.lock() {
            guard.error = Some(format!("Could not create extraction folder: {e}"));
            guard.state = TransferJobState::Error;
        }
        return;
    }

    let res = run_extract_inner(&src, &target_dir, &job.ctx, &resolver);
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
    start_extract_job_with_conflicts(
        archive_path,
        dest_dir,
        into_subfolder,
        Vec::new(),
        ConflictPolicy::Overwrite,
    )
}

/// Starts an asynchronous background extraction job with per-entry conflict policies
/// and returns its `job_id`.
pub fn start_extract_job_with_conflicts(
    archive_path: String,
    dest_dir: String,
    into_subfolder: bool,
    conflict_rules: Vec<ExtractConflictRule>,
    default_policy: ConflictPolicy,
) -> Result<u32, String> {
    let (src, target_dir) = validate_extract_target(&archive_path, &dest_dir, into_subfolder)?;
    let initial_name = src
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default()
        .to_owned();
    let job = register_job(ArchiveJobKind::Extract, initial_name);
    let job_id = job.id;
    let resolver = if into_subfolder {
        ExtractConflictResolver::overwrite_all()
    } else {
        ExtractConflictResolver::from_rules(conflict_rules, default_policy)
    };
    std::thread::spawn(move || {
        run_extract_job(job, src, target_dir, into_subfolder, resolver);
    });
    Ok(job_id)
}
