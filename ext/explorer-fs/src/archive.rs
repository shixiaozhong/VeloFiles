use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, BufReader, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, UNIX_EPOCH};

use flate2::Compression;
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use nsh_core::prelude::*;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use crate::types::{ArchiveJobKind, ArchiveJobProgress, DirListing, FileEntry, TransferJobState};

const ARCHIVE_CHUNK_SIZE: usize = 128 * 1024;
const NOOP_CURRENT_NAME: &str = "";

/// Supported output archive formats for compression.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum ArchiveFormat {
    /// Standard `.zip` (Deflate).
    Zip,
    /// 7-Zip `.7z` (LZMA2).
    SevenZ,
    /// Uncompressed `.tar`.
    Tar,
    /// Gzip-compressed `.tar.gz`.
    TarGz,
    /// XZ/LZMA2-compressed `.tar.xz`.
    TarXz,
}

impl ArchiveFormat {
    pub fn extension(self) -> &'static str {
        match self {
            ArchiveFormat::Zip => ".zip",
            ArchiveFormat::SevenZ => ".7z",
            ArchiveFormat::Tar => ".tar",
            ArchiveFormat::TarGz => ".tar.gz",
            ArchiveFormat::TarXz => ".tar.xz",
        }
    }
}

enum ArchiveStop {
    Cancelled,
    Error(String),
}

#[derive(Clone)]
struct ArchiveProgressCtx {
    cancel: Arc<AtomicBool>,
    total_bytes: Arc<AtomicU64>,
    processed_bytes: Arc<AtomicU64>,
    total_items: Arc<AtomicU32>,
    processed_items: Arc<AtomicU32>,
    current_name: Arc<Mutex<String>>,
}

impl ArchiveProgressCtx {
    fn noop() -> Self {
        Self {
            cancel: Arc::new(AtomicBool::new(false)),
            total_bytes: Arc::new(AtomicU64::new(0)),
            processed_bytes: Arc::new(AtomicU64::new(0)),
            total_items: Arc::new(AtomicU32::new(0)),
            processed_items: Arc::new(AtomicU32::new(0)),
            current_name: Arc::new(Mutex::new(NOOP_CURRENT_NAME.to_owned())),
        }
    }

    fn is_cancelled(&self) -> bool {
        self.cancel.load(Ordering::Relaxed)
    }

    fn check_cancelled(&self) -> Result<(), ArchiveStop> {
        if self.is_cancelled() {
            Err(ArchiveStop::Cancelled)
        } else {
            Ok(())
        }
    }

    fn set_totals(&self, total_bytes: u64, total_items: u32) {
        self.total_bytes.store(total_bytes, Ordering::Relaxed);
        self.total_items.store(total_items, Ordering::Relaxed);
    }

    fn set_total_bytes(&self, total_bytes: u64) {
        self.total_bytes.store(total_bytes, Ordering::Relaxed);
    }

    fn add_processed_bytes(&self, delta: u64) {
        self.processed_bytes.fetch_add(delta, Ordering::Relaxed);
    }

    fn inc_processed_items(&self) {
        self.processed_items.fetch_add(1, Ordering::Relaxed);
    }

    fn set_current_name(&self, name: &str) {
        let display = Path::new(name)
            .file_name()
            .and_then(|n| n.to_str())
            .filter(|s| !s.is_empty())
            .unwrap_or(name);
        if let Ok(mut guard) = self.current_name.lock() {
            guard.clear();
            guard.push_str(display);
        }
    }

    fn wrap_err(&self, msg: String) -> ArchiveStop {
        if self.is_cancelled() {
            ArchiveStop::Cancelled
        } else {
            ArchiveStop::Error(msg)
        }
    }
}

struct ArchiveJob {
    id: u32,
    kind: ArchiveJobKind,
    ctx: ArchiveProgressCtx,
    state: Mutex<ArchiveJobStatus>,
}

struct ArchiveJobStatus {
    state: TransferJobState,
    output_path: Option<String>,
    error: Option<String>,
}

static NEXT_ARCHIVE_JOB_ID: AtomicU32 = AtomicU32::new(1);
static ARCHIVE_JOBS: OnceLock<Mutex<HashMap<u32, Arc<ArchiveJob>>>> = OnceLock::new();

fn jobs_map() -> &'static Mutex<HashMap<u32, Arc<ArchiveJob>>> {
    ARCHIVE_JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}

struct ProgressReader<R> {
    inner: R,
    ctx: ArchiveProgressCtx,
    count_bytes: bool,
}

impl<R> ProgressReader<R> {
    fn new(inner: R, ctx: ArchiveProgressCtx, count_bytes: bool) -> Self {
        Self {
            inner,
            ctx,
            count_bytes,
        }
    }
}

impl<R: Read> Read for ProgressReader<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.ctx.is_cancelled() {
            return Err(io::Error::new(
                io::ErrorKind::Interrupted,
                "Archive operation cancelled",
            ));
        }
        let max_len = buf.len().min(ARCHIVE_CHUNK_SIZE);
        let n = self.inner.read(&mut buf[..max_len])?;
        if self.ctx.is_cancelled() {
            return Err(io::Error::new(
                io::ErrorKind::Interrupted,
                "Archive operation cancelled",
            ));
        }
        if self.count_bytes && n > 0 {
            self.ctx.add_processed_bytes(n as u64);
        }
        Ok(n)
    }
}

fn copy_reader_to_file_chunked<R: Read + ?Sized>(
    reader: &mut R,
    out_path: &Path,
    buf: &mut [u8],
    ctx: &ArchiveProgressCtx,
    count_bytes: bool,
) -> Result<(), ArchiveStop> {
    ctx.check_cancelled()?;
    let copy_res = (|| -> Result<(), ArchiveStop> {
        let mut out_file = File::create(out_path)
            .map_err(|e| ctx.wrap_err(format!("Could not write file: {e}")))?;
        loop {
            ctx.check_cancelled()?;
            let n = reader
                .read(buf)
                .map_err(|e| ctx.wrap_err(format!("Could not extract file: {e}")))?;
            if n == 0 {
                break;
            }
            out_file
                .write_all(&buf[..n])
                .map_err(|e| ctx.wrap_err(format!("Could not write extracted file: {e}")))?;
            if count_bytes {
                ctx.add_processed_bytes(n as u64);
            }
        }
        out_file
            .flush()
            .map_err(|e| ctx.wrap_err(format!("Could not flush extracted file: {e}")))?;
        Ok(())
    })();

    if let Err(stop) = copy_res {
        let _ = fs::remove_file(out_path);
        return Err(stop);
    }
    Ok(())
}

/// Returns `true` when `path` has a supported archive extension for extraction.
pub fn is_supported_archive(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    lower.ends_with(".zip")
        || lower.ends_with(".3mf")
        || lower.ends_with(".7z")
        || lower.ends_with(".tar")
        || lower.ends_with(".tar.gz")
        || lower.ends_with(".tgz")
        || lower.ends_with(".gz")
        || lower.ends_with(".tar.bz2")
        || lower.ends_with(".tbz2")
        || lower.ends_with(".tar.xz")
        || lower.ends_with(".txz")
        || lower.ends_with(".tar.zst")
        || lower.ends_with(".tzst")
        || lower.ends_with(".rar")
}

/// Strips compound archive extensions (like `.tar.gz`) to derive a clean folder/archive stem.
pub fn archive_stem(path: &Path) -> String {
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("Archive");
    let lower = name.to_ascii_lowercase();
    for compound in [".tar.gz", ".tar.bz2", ".tar.xz", ".tar.zst"] {
        if lower.ends_with(compound) && name.len() > compound.len() {
            return name[..name.len() - compound.len()].to_owned();
        }
    }
    path.file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("Archive")
        .to_owned()
}

fn validate_compress_target(
    sources: &[String],
    dest_dir: &str,
    format: ArchiveFormat,
    archive_name: Option<&str>,
) -> Result<PathBuf, String> {
    if sources.is_empty() {
        return Err("No items selected to compress.".to_owned());
    }
    let dest = Path::new(dest_dir);
    if !dest.is_dir() {
        return Err(format!("Destination “{dest_dir}” is not a directory."));
    }

    let ext = format.extension();
    let stem = archive_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| {
            let lower = s.to_ascii_lowercase();
            if lower.ends_with(ext) && s.len() > ext.len() {
                s[..s.len() - ext.len()].to_owned()
            } else {
                s.to_owned()
            }
        })
        .unwrap_or_else(|| {
            if sources.len() == 1 {
                let p = Path::new(&sources[0]);
                p.file_stem()
                    .or_else(|| p.file_name())
                    .and_then(|s| s.to_str())
                    .unwrap_or("Archive")
                    .to_owned()
            } else {
                "Archive".to_owned()
            }
        });

    if stem.contains(['/', '\\', '\0']) {
        return Err("Archive name cannot contain path separators.".to_owned());
    }

    Ok(unique_archive_path(dest, &stem, ext))
}

fn measure_compress_sources(
    sources: &[String],
    ctx: &ArchiveProgressCtx,
) -> Result<(u64, u32), ArchiveStop> {
    let mut total_bytes = 0u64;
    let mut total_items = 0u32;

    fn visit(
        path: &Path,
        ctx: &ArchiveProgressCtx,
        total_bytes: &mut u64,
        total_items: &mut u32,
    ) -> Result<(), ArchiveStop> {
        ctx.check_cancelled()?;
        let Ok(meta) = fs::metadata(path) else {
            return Ok(());
        };
        if meta.is_dir() {
            if let Ok(entries) = fs::read_dir(path) {
                for entry in entries.flatten() {
                    visit(&entry.path(), ctx, total_bytes, total_items)?;
                }
            }
        } else {
            *total_bytes = total_bytes.saturating_add(meta.len());
            *total_items = total_items.saturating_add(1);
        }
        Ok(())
    }

    for src_str in sources {
        visit(Path::new(src_str), ctx, &mut total_bytes, &mut total_items)?;
    }
    Ok((total_bytes, total_items))
}

fn run_compress_inner(
    sources: &[String],
    out_path: &Path,
    format: ArchiveFormat,
    ctx: &ArchiveProgressCtx,
) -> Result<(), ArchiveStop> {
    let (total_bytes, total_items) = measure_compress_sources(sources, ctx)?;
    ctx.set_totals(total_bytes, total_items);

    match format {
        ArchiveFormat::Zip => write_zip(sources, out_path, ctx),
        ArchiveFormat::SevenZ => write_7z(sources, out_path, ctx),
        ArchiveFormat::Tar => write_tar(sources, out_path, ctx),
        ArchiveFormat::TarGz => write_tar_gz(sources, out_path, ctx),
        ArchiveFormat::TarXz => write_tar_xz(sources, out_path, total_bytes, ctx),
    }
}

/// Compresses `sources` (files and/or directories) into an archive of `format` inside `dest_dir`,
/// using `archive_name` (when non-empty) or deriving one from the selection.
pub fn compress_entries(
    sources: &[String],
    dest_dir: &str,
    format: ArchiveFormat,
    archive_name: Option<&str>,
) -> Result<String, String> {
    let out_path = validate_compress_target(sources, dest_dir, format, archive_name)?;
    let ctx = ArchiveProgressCtx::noop();
    if let Err(stop) = run_compress_inner(sources, &out_path, format, &ctx) {
        let _ = fs::remove_file(&out_path);
        return match stop {
            ArchiveStop::Cancelled => Err("Compression cancelled.".to_owned()),
            ArchiveStop::Error(msg) => Err(msg),
        };
    }
    Ok(out_path.to_string_lossy().into_owned())
}

/// Compresses `sources` into a `.zip` file inside `dest_dir`.
pub fn compress_to_zip(sources: &[String], dest_dir: &str) -> Result<String, String> {
    compress_entries(sources, dest_dir, ArchiveFormat::Zip, None)
}

fn write_zip(
    sources: &[String],
    out_path: &Path,
    ctx: &ArchiveProgressCtx,
) -> Result<(), ArchiveStop> {
    let file = File::create(out_path)
        .map_err(|e| ArchiveStop::Error(format!("Could not create archive “{}”: {e}", out_path.display())))?;
    let mut writer = ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    let mut buf = vec![0u8; ARCHIVE_CHUNK_SIZE];

    for src_str in sources {
        ctx.check_cancelled()?;
        let src = Path::new(src_str);
        if !src.exists() {
            continue;
        }
        let root_name = src
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| ArchiveStop::Error(format!("Invalid path: {src_str}")))?;
        add_path_to_zip(&mut writer, src, Path::new(root_name), options, &mut buf, ctx)?;
    }

    ctx.check_cancelled()?;
    writer
        .finish()
        .map_err(|e| ctx.wrap_err(format!("Could not finalize ZIP archive: {e}")))?;
    Ok(())
}

fn write_7z(
    sources: &[String],
    out_path: &Path,
    ctx: &ArchiveProgressCtx,
) -> Result<(), ArchiveStop> {
    let mut writer = sevenz_rust::SevenZWriter::create(out_path)
        .map_err(|e| ArchiveStop::Error(format!("Could not create 7z archive “{}”: {e}", out_path.display())))?;
    for src_str in sources {
        ctx.check_cancelled()?;
        let src = Path::new(src_str);
        if !src.exists() {
            continue;
        }
        let root_name = src
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| ArchiveStop::Error(format!("Invalid path: {src_str}")))?;
        add_path_to_7z(&mut writer, src, Path::new(root_name), ctx)?;
    }
    ctx.check_cancelled()?;
    writer
        .finish()
        .map_err(|e| ctx.wrap_err(format!("Could not finalize 7z archive: {e}")))?;
    Ok(())
}

fn add_path_to_7z<W: Write + io::Seek>(
    writer: &mut sevenz_rust::SevenZWriter<W>,
    src: &Path,
    rel: &Path,
    ctx: &ArchiveProgressCtx,
) -> Result<(), ArchiveStop> {
    ctx.check_cancelled()?;
    let rel_str = rel.to_string_lossy().replace('\\', "/");
    if src.is_dir() {
        let entry = sevenz_rust::SevenZArchiveEntry::from_path(src, rel_str);
        writer
            .push_archive_entry::<&[u8]>(entry, None)
            .map_err(|e| ctx.wrap_err(format!("Could not add folder to 7z: {e}")))?;
        let entries =
            fs::read_dir(src).map_err(|e| ctx.wrap_err(format!("Could not read folder: {e}")))?;
        for item in entries.flatten() {
            add_path_to_7z(writer, &item.path(), &rel.join(item.file_name()), ctx)?;
        }
    } else {
        ctx.set_current_name(&rel_str);
        let entry = sevenz_rust::SevenZArchiveEntry::from_path(src, rel_str);
        let file = File::open(src).map_err(|e| ctx.wrap_err(format!("Could not open file: {e}")))?;
        let reader = ProgressReader::new(file, ctx.clone(), true);
        writer
            .push_archive_entry(entry, Some(reader))
            .map_err(|e| ctx.wrap_err(format!("Could not add file to 7z: {e}")))?;
        ctx.inc_processed_items();
    }
    Ok(())
}

fn append_path_to_tar<W: Write>(
    builder: &mut tar::Builder<W>,
    src: &Path,
    rel: &Path,
    ctx: &ArchiveProgressCtx,
) -> Result<(), ArchiveStop> {
    ctx.check_cancelled()?;
    if src.is_dir() {
        builder
            .append_dir(rel, src)
            .map_err(|e| ctx.wrap_err(format!("Could not add folder to TAR: {e}")))?;
        let entries =
            fs::read_dir(src).map_err(|e| ctx.wrap_err(format!("Could not read folder: {e}")))?;
        for entry in entries.flatten() {
            append_path_to_tar(builder, &entry.path(), &rel.join(entry.file_name()), ctx)?;
        }
    } else {
        ctx.set_current_name(&rel.to_string_lossy());
        let file = File::open(src)
            .map_err(|e| ctx.wrap_err(format!("Could not open file for TAR: {e}")))?;
        let meta = file
            .metadata()
            .map_err(|e| ctx.wrap_err(format!("Could not stat file for TAR: {e}")))?;
        let mut header = tar::Header::new_gnu();
        header.set_metadata(&meta);
        header.set_cksum();
        let reader = ProgressReader::new(file.take(meta.len()), ctx.clone(), true);
        builder
            .append_data(&mut header, rel, reader)
            .map_err(|e| ctx.wrap_err(format!("Could not add file to TAR: {e}")))?;
        ctx.inc_processed_items();
    }
    Ok(())
}

fn append_sources_to_tar<W: Write>(
    builder: &mut tar::Builder<W>,
    sources: &[String],
    ctx: &ArchiveProgressCtx,
) -> Result<(), ArchiveStop> {
    for src_str in sources {
        ctx.check_cancelled()?;
        let src = Path::new(src_str);
        if !src.exists() {
            continue;
        }
        let root_name = src
            .file_name()
            .ok_or_else(|| ArchiveStop::Error(format!("Invalid path: {src_str}")))?;
        append_path_to_tar(builder, src, Path::new(root_name), ctx)?;
    }
    ctx.check_cancelled()?;
    builder
        .finish()
        .map_err(|e| ctx.wrap_err(format!("Could not finalize TAR archive: {e}")))?;
    Ok(())
}

fn write_tar(
    sources: &[String],
    out_path: &Path,
    ctx: &ArchiveProgressCtx,
) -> Result<(), ArchiveStop> {
    let file = File::create(out_path)
        .map_err(|e| ArchiveStop::Error(format!("Could not create TAR archive: {e}")))?;
    let mut builder = tar::Builder::new(file);
    append_sources_to_tar(&mut builder, sources, ctx)
}

fn write_tar_gz(
    sources: &[String],
    out_path: &Path,
    ctx: &ArchiveProgressCtx,
) -> Result<(), ArchiveStop> {
    let file = File::create(out_path)
        .map_err(|e| ArchiveStop::Error(format!("Could not create TAR.GZ archive: {e}")))?;
    let encoder = GzEncoder::new(file, Compression::default());
    let mut builder = tar::Builder::new(encoder);
    append_sources_to_tar(&mut builder, sources, ctx)?;
    ctx.check_cancelled()?;
    let encoder = builder
        .into_inner()
        .map_err(|e| ctx.wrap_err(format!("Could not flush TAR stream: {e}")))?;
    encoder
        .finish()
        .map_err(|e| ctx.wrap_err(format!("Could not finalize GZIP stream: {e}")))?;
    Ok(())
}

fn write_tar_xz(
    sources: &[String],
    out_path: &Path,
    raw_bytes: u64,
    ctx: &ArchiveProgressCtx,
) -> Result<(), ArchiveStop> {
    let mut tar_buf = Vec::new();
    {
        let mut builder = tar::Builder::new(&mut tar_buf);
        append_sources_to_tar(&mut builder, sources, ctx)?;
    }
    ctx.check_cancelled()?;
    ctx.set_total_bytes(raw_bytes.saturating_add(tar_buf.len() as u64));
    if let Some(name) = out_path.file_name().and_then(|n| n.to_str()) {
        ctx.set_current_name(name);
    }

    let mut out_file = File::create(out_path)
        .map_err(|e| ArchiveStop::Error(format!("Could not create TAR.XZ archive: {e}")))?;
    let reader = ProgressReader::new(io::Cursor::new(tar_buf), ctx.clone(), true);
    let mut buffered = BufReader::new(reader);
    lzma_rs::xz_compress(&mut buffered, &mut out_file)
        .map_err(|e| ctx.wrap_err(format!("Could not compress TAR.XZ archive: {e}")))?;
    ctx.check_cancelled()?;
    out_file
        .flush()
        .map_err(|e| ctx.wrap_err(format!("Could not flush TAR.XZ archive: {e}")))?;
    Ok(())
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

fn open_archive_progress_reader(
    src: &Path,
    ctx: &ArchiveProgressCtx,
) -> Result<(ProgressReader<File>, u64), ArchiveStop> {
    let file = File::open(src)
        .map_err(|e| ArchiveStop::Error(format!("Could not open archive: {e}")))?;
    let size = file.metadata().map(|m| m.len()).unwrap_or(0);
    Ok((ProgressReader::new(file, ctx.clone(), true), size))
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

fn add_path_to_zip(
    writer: &mut ZipWriter<File>,
    src: &Path,
    rel: &Path,
    options: SimpleFileOptions,
    buf: &mut [u8],
    ctx: &ArchiveProgressCtx,
) -> Result<(), ArchiveStop> {
    ctx.check_cancelled()?;
    let rel_str = rel.to_string_lossy().replace('\\', "/");
    if src.is_dir() {
        let dir_entry = if rel_str.ends_with('/') {
            rel_str
        } else {
            format!("{rel_str}/")
        };
        writer
            .add_directory(dir_entry, options)
            .map_err(|e| ctx.wrap_err(format!("Could not add folder to ZIP: {e}")))?;
        let entries =
            fs::read_dir(src).map_err(|e| ctx.wrap_err(format!("Could not read folder: {e}")))?;
        for entry in entries.flatten() {
            let child_src = entry.path();
            let child_rel = rel.join(entry.file_name());
            add_path_to_zip(writer, &child_src, &child_rel, options, buf, ctx)?;
        }
    } else {
        ctx.set_current_name(&rel_str);
        writer
            .start_file(rel_str, options)
            .map_err(|e| ctx.wrap_err(format!("Could not add file to ZIP: {e}")))?;
        let mut f = File::open(src).map_err(|e| ctx.wrap_err(format!("Could not read file: {e}")))?;
        loop {
            ctx.check_cancelled()?;
            let n = f
                .read(buf)
                .map_err(|e| ctx.wrap_err(format!("Could not read file: {e}")))?;
            if n == 0 {
                break;
            }
            writer
                .write_all(&buf[..n])
                .map_err(|e| ctx.wrap_err(format!("Could not write file to ZIP: {e}")))?;
            ctx.add_processed_bytes(n as u64);
        }
        ctx.inc_processed_items();
    }
    Ok(())
}

fn safe_join(base: &Path, rel: &Path) -> Result<PathBuf, String> {
    let mut out = base.to_path_buf();
    for comp in rel.components() {
        match comp {
            Component::Normal(part) => out.push(part),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(format!(
                    "Blocked unsafe path in archive: {}",
                    rel.display()
                ));
            }
        }
    }
    Ok(out)
}

fn extract_zip(
    src: &Path,
    dest: &Path,
    ctx: &ArchiveProgressCtx,
) -> Result<(), ArchiveStop> {
    let file = File::open(src)
        .map_err(|e| ArchiveStop::Error(format!("Could not open ZIP: {e}")))?;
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
                fs::create_dir_all(parent)
                    .map_err(|e| ctx.wrap_err(format!("Could not create parent directory: {e}")))?;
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
                fs::create_dir_all(parent)
                    .map_err(|e| ctx.wrap_err(format!("Could not create parent directory: {e}")))?;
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

    let mut child = cmd
        .spawn()
        .map_err(|e| ArchiveStop::Error(format!("Could not invoke system tar for RAR extraction: {e}")))?;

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

fn run_compress_job(
    job: Arc<ArchiveJob>,
    sources: Vec<String>,
    out_path: PathBuf,
    format: ArchiveFormat,
) {
    let res = run_compress_inner(&sources, &out_path, format, &job.ctx);
    match res {
        Ok(()) => {
            let total = job.ctx.total_bytes.load(Ordering::Relaxed);
            job.ctx.processed_bytes.store(total, Ordering::Relaxed);
            if let Ok(mut guard) = job.state.lock() {
                guard.output_path = Some(out_path.to_string_lossy().into_owned());
                guard.state = TransferJobState::Done;
            }
        }
        Err(ArchiveStop::Cancelled) => {
            let _ = fs::remove_file(&out_path);
            if let Ok(mut guard) = job.state.lock() {
                guard.state = TransferJobState::Cancelled;
            }
        }
        Err(ArchiveStop::Error(msg)) => {
            let _ = fs::remove_file(&out_path);
            if let Ok(mut guard) = job.state.lock() {
                guard.error = Some(msg);
                guard.state = TransferJobState::Error;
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

fn register_job(kind: ArchiveJobKind, initial_name: String) -> Arc<ArchiveJob> {
    let job_id = NEXT_ARCHIVE_JOB_ID.fetch_add(1, Ordering::Relaxed);
    let ctx = ArchiveProgressCtx {
        cancel: Arc::new(AtomicBool::new(false)),
        total_bytes: Arc::new(AtomicU64::new(0)),
        processed_bytes: Arc::new(AtomicU64::new(0)),
        total_items: Arc::new(AtomicU32::new(0)),
        processed_items: Arc::new(AtomicU32::new(0)),
        current_name: Arc::new(Mutex::new(initial_name)),
    };
    let job = Arc::new(ArchiveJob {
        id: job_id,
        kind,
        ctx,
        state: Mutex::new(ArchiveJobStatus {
            state: TransferJobState::Running,
            output_path: None,
            error: None,
        }),
    });
    if let Ok(mut guard) = jobs_map().lock() {
        guard.insert(job_id, Arc::clone(&job));
    }
    job
}

/// Starts an asynchronous background compression job and returns its `job_id`.
pub fn start_compress_job(
    sources: Vec<String>,
    dest_dir: String,
    format: ArchiveFormat,
    archive_name: Option<String>,
) -> Result<u32, String> {
    let out_path = validate_compress_target(&sources, &dest_dir, format, archive_name.as_deref())?;
    let initial_name = out_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default()
        .to_owned();
    let job = register_job(ArchiveJobKind::Compress, initial_name);
    let job_id = job.id;
    std::thread::spawn(move || {
        run_compress_job(job, sources, out_path, format);
    });
    Ok(job_id)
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

/// Returns live or final progress for an archive job (or `null` if released).
pub fn poll_archive_job(job_id: u32) -> Option<ArchiveJobProgress> {
    let job = jobs_map()
        .lock()
        .ok()
        .and_then(|guard| guard.get(&job_id).cloned())?;
    let status = job.state.lock().ok()?;
    let current_name = job
        .ctx
        .current_name
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    Some(ArchiveJobProgress {
        job_id: job.id,
        kind: job.kind,
        state: status.state,
        total_bytes: job.ctx.total_bytes.load(Ordering::Relaxed) as f64,
        processed_bytes: job.ctx.processed_bytes.load(Ordering::Relaxed) as f64,
        total_items: job.ctx.total_items.load(Ordering::Relaxed),
        processed_items: job.ctx.processed_items.load(Ordering::Relaxed),
        current_name,
        output_path: status.output_path.clone(),
        error: status.error.clone(),
    })
}

/// Requests cancellation of an active background archive job.
pub fn cancel_archive_job(job_id: u32) {
    if let Ok(guard) = jobs_map().lock()
        && let Some(job) = guard.get(&job_id)
    {
        job.ctx.cancel.store(true, Ordering::Relaxed);
    }
}

/// Cancels if still running and releases memory held by an archive job.
pub fn release_archive_job(job_id: u32) {
    if let Ok(mut guard) = jobs_map().lock()
        && let Some(job) = guard.remove(&job_id)
    {
        job.ctx.cancel.store(true, Ordering::Relaxed);
    }
}

/// Cancels and releases all active background archive jobs.
pub fn cancel_all_archive_jobs() {
    if let Ok(mut guard) = jobs_map().lock() {
        for (_, job) in guard.drain() {
            job.ctx.cancel.store(true, Ordering::Relaxed);
        }
    }
}

fn unique_archive_path(dest_dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let initial = dest_dir.join(format!("{stem}{ext}"));
    if !initial.exists() {
        return initial;
    }
    for n in 2..1000 {
        let candidate = dest_dir.join(format!("{stem} ({n}){ext}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    dest_dir.join(format!("{stem}_archive{ext}"))
}

fn unique_folder_path(dest_dir: &Path, name: &str) -> PathBuf {
    let initial = dest_dir.join(name);
    if !initial.exists() {
        return initial;
    }
    for n in 2..1000 {
        let candidate = dest_dir.join(format!("{name} ({n})"));
        if !candidate.exists() {
            return candidate;
        }
    }
    dest_dir.join(format!("{name}_extracted"))
}

fn normalize_rel_entry(raw: &str) -> String {
    let mut s = raw.replace('\\', "/");
    while let Some(rest) = s.strip_prefix("./") {
        s = rest.to_owned();
    }
    let trimmed = s.trim_matches('/');
    if trimmed == "." {
        String::new()
    } else {
        trimmed.to_owned()
    }
}

fn is_tar_archive(lower: &str) -> bool {
    lower.ends_with(".tar")
        || lower.ends_with(".tar.gz")
        || lower.ends_with(".tgz")
        || lower.ends_with(".tar.bz2")
        || lower.ends_with(".tbz2")
        || lower.ends_with(".tar.xz")
        || lower.ends_with(".txz")
        || lower.ends_with(".tar.zst")
        || lower.ends_with(".tzst")
}

fn collect_tar_entries<R: Read>(reader: R) -> Result<Vec<(String, bool, f64)>, String> {
    let mut archive = tar::Archive::new(reader);
    let entries = archive
        .entries()
        .map_err(|e| format!("Could not read TAR entries: {e}"))?;
    let mut raw_entries = Vec::new();
    for entry_res in entries {
        let Ok(entry) = entry_res else {
            continue;
        };
        let Ok(path) = entry.path() else {
            continue;
        };
        let norm = normalize_rel_entry(&path.to_string_lossy());
        if norm.is_empty() {
            continue;
        }
        let is_dir = entry.header().entry_type().is_dir();
        let size = if is_dir { 0.0 } else { entry.size() as f64 };
        raw_entries.push((norm, is_dir, size));
    }
    Ok(raw_entries)
}

fn list_tar_entries_raw(src: &Path, lower: &str) -> Result<Vec<(String, bool, f64)>, String> {
    if lower.ends_with(".tar") {
        let file = File::open(src).map_err(|e| format!("Could not open TAR archive: {e}"))?;
        collect_tar_entries(BufReader::new(file))
    } else if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") {
        let file = File::open(src).map_err(|e| format!("Could not open TAR.GZ archive: {e}"))?;
        collect_tar_entries(GzDecoder::new(BufReader::new(file)))
    } else if lower.ends_with(".tar.bz2") || lower.ends_with(".tbz2") {
        let file = File::open(src).map_err(|e| format!("Could not open TAR.BZ2 archive: {e}"))?;
        collect_tar_entries(bzip2_rs::DecoderReader::new(BufReader::new(file)))
    } else if lower.ends_with(".tar.xz") || lower.ends_with(".txz") {
        let file = File::open(src).map_err(|e| format!("Could not open TAR.XZ archive: {e}"))?;
        let mut reader = BufReader::new(file);
        let mut decoded = Vec::new();
        lzma_rs::xz_decompress(&mut reader, &mut decoded)
            .map_err(|e| format!("Could not decompress TAR.XZ archive: {e}"))?;
        collect_tar_entries(io::Cursor::new(decoded))
    } else if lower.ends_with(".tar.zst") || lower.ends_with(".tzst") {
        let file = File::open(src).map_err(|e| format!("Could not open TAR.ZST archive: {e}"))?;
        let decoder = ruzstd::StreamingDecoder::new(BufReader::new(file))
            .map_err(|e| format!("Could not open ZST stream: {e}"))?;
        collect_tar_entries(decoder)
    } else {
        Err("Unsupported TAR archive format.".to_owned())
    }
}

fn run_system_tar_output(args: &[&std::ffi::OsStr]) -> Result<Vec<u8>, String> {
    use std::process::{Command, Stdio};

    let mut cmd = Command::new("tar");
    cmd.args(args).stdout(Stdio::piped()).stderr(Stdio::piped());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let output = cmd
        .output()
        .map_err(|e| format!("Could not invoke system tar for RAR archive: {e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "RAR operation failed (requires Windows 11 23H2+ libarchive or unrar): {}",
            stderr.trim()
        ));
    }
    Ok(output.stdout)
}

fn parse_bsdtar_verbose_meta(tvf_line: &str, raw_name: &str) -> (bool, f64) {
    let trimmed = tvf_line.trim_end_matches(['\r', '\n']);
    let is_dir = raw_name.ends_with('/') || trimmed.starts_with('d');
    if is_dir {
        return (true, 0.0);
    }
    let clean_name = raw_name.trim_end_matches('/');
    let prefix = trimmed
        .strip_suffix(raw_name)
        .or_else(|| trimmed.strip_suffix(clean_name))
        .unwrap_or("");
    let tokens: Vec<&str> = prefix.split_whitespace().collect();
    // Standard bsdtar -tvf prefix: perms links owner group size month day time_or_year
    let size = if tokens.len() >= 4 {
        tokens[tokens.len() - 4].parse::<u64>().unwrap_or(0) as f64
    } else {
        0.0
    };
    (false, size)
}

fn list_rar_entries_raw(src: &Path) -> Result<Vec<(String, bool, f64)>, String> {
    let tf_out = run_system_tar_output(&[std::ffi::OsStr::new("-tf"), src.as_os_str()])?;
    let tf_text = String::from_utf8_lossy(&tf_out);
    let raw_names: Vec<&str> = tf_text
        .lines()
        .map(|l| l.trim_end_matches('\r'))
        .filter(|l| !l.is_empty())
        .collect();

    let tvf_lines: Vec<String> = run_system_tar_output(&[std::ffi::OsStr::new("-tvf"), src.as_os_str()])
        .ok()
        .map(|bytes| {
            String::from_utf8_lossy(&bytes)
                .lines()
                .map(|l| l.trim_end_matches('\r').to_owned())
                .filter(|l| !l.is_empty())
                .collect()
        })
        .unwrap_or_default();

    let use_tvf = tvf_lines.len() == raw_names.len();
    let mut entries = Vec::with_capacity(raw_names.len());
    for (idx, raw_name) in raw_names.iter().enumerate() {
        let norm = normalize_rel_entry(raw_name);
        if norm.is_empty() {
            continue;
        }
        let (is_dir, size) = if use_tvf {
            parse_bsdtar_verbose_meta(&tvf_lines[idx], raw_name)
        } else {
            (raw_name.ends_with('/'), 0.0)
        };
        entries.push((norm, is_dir, size));
    }
    Ok(entries)
}

/// Lists direct children (virtual folders and files) inside `.zip`, `.3mf`, `.7z`, `.tar.*`, or `.rar`.
pub fn list_archive_dir(archive_path: &str, inner_dir: &str) -> Result<DirListing, String> {
    let src = Path::new(archive_path);
    if !src.is_file() {
        return Err(format!("Archive “{archive_path}” does not exist."));
    }
    let archive_modified_ms = fs::metadata(src)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as f64)
        .unwrap_or(0.0);

    let lower = archive_path.to_ascii_lowercase();
    let mut raw_entries: Vec<(String, bool, f64)> = Vec::new();

    if lower.ends_with(".zip") || lower.ends_with(".3mf") {
        let file = File::open(src).map_err(|e| format!("Could not open archive: {e}"))?;
        let mut archive =
            ZipArchive::new(file).map_err(|e| format!("Invalid ZIP/3MF archive: {e}"))?;
        for i in 0..archive.len() {
            if let Ok(entry) = archive.by_index(i) {
                raw_entries.push((
                    normalize_rel_entry(entry.name()),
                    entry.is_dir(),
                    if entry.is_dir() { 0.0 } else { entry.size() as f64 },
                ));
            }
        }
    } else if lower.ends_with(".7z") {
        let reader = sevenz_rust::SevenZReader::open(src, sevenz_rust::Password::empty())
            .map_err(|e| format!("Invalid 7z archive: {e}"))?;
        for entry in &reader.archive().files {
            raw_entries.push((
                normalize_rel_entry(entry.name()),
                entry.is_directory(),
                if entry.is_directory() {
                    0.0
                } else {
                    entry.size() as f64
                },
            ));
        }
    } else if is_tar_archive(&lower) {
        raw_entries = list_tar_entries_raw(src, &lower)?;
    } else if lower.ends_with(".rar") {
        raw_entries = list_rar_entries_raw(src)?;
    } else {
        return Err(
            "Virtual directory browsing is supported for .zip, .7z, .3mf, .tar.*, and .rar archives."
                .to_owned(),
        );
    }

    let prefix = normalize_rel_entry(inner_dir);
    let prefix_slash = if prefix.is_empty() {
        String::new()
    } else {
        format!("{prefix}/")
    };

    let mut children: BTreeMap<String, (bool, f64)> = BTreeMap::new();
    for (norm, is_dir, size) in raw_entries {
        if norm.is_empty() {
            continue;
        }
        let rest = if prefix.is_empty() {
            norm.as_str()
        } else if let Some(stripped) = norm.strip_prefix(&prefix_slash) {
            stripped
        } else {
            continue;
        };
        if rest.is_empty() {
            continue;
        }

        if let Some(slash) = rest.find('/') {
            let child_name = &rest[..slash];
            if !child_name.is_empty() {
                children.insert(child_name.to_owned(), (true, 0.0));
            }
        } else if is_dir {
            children.insert(rest.to_owned(), (true, 0.0));
        } else {
            children.entry(rest.to_owned()).or_insert((false, size));
        }
    }

    let current_virtual = if prefix.is_empty() {
        format!("archive://{archive_path}")
    } else {
        format!("archive://{archive_path}|{prefix}")
    };

    let entries = children
        .into_iter()
        .map(|(name, (is_dir, size))| {
            let rel = if prefix.is_empty() {
                name.clone()
            } else {
                format!("{prefix}/{name}")
            };
            let ext = if is_dir {
                String::new()
            } else {
                Path::new(&name)
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.to_ascii_lowercase())
                    .unwrap_or_default()
            };
            FileEntry {
                name,
                path: format!("archive://{archive_path}|{rel}"),
                is_dir,
                is_hidden: false,
                size,
                modified_ms: archive_modified_ms,
                kind: crate::ops::classify_kind(is_dir, &ext),
                extension: ext,
            }
        })
        .collect();

    Ok(DirListing {
        path: current_virtual,
        entries,
    })
}

fn match_selected_target(entry_norm: &str, targets: &[String]) -> Option<(String, String)> {
    for target in targets {
        if entry_norm == target {
            let file_or_dir_name = target.rsplit('/').next().unwrap_or(target).to_owned();
            return Some((file_or_dir_name.clone(), file_or_dir_name));
        }
        let target_slash = format!("{target}/");
        if let Some(rest) = entry_norm.strip_prefix(&target_slash) {
            let folder_name = target.rsplit('/').next().unwrap_or(target);
            let rel_out = if rest.is_empty() {
                folder_name.to_owned()
            } else {
                format!("{folder_name}/{rest}")
            };
            return Some((folder_name.to_owned(), rel_out));
        }
    }
    None
}

fn extract_tar_entries_selective<R: Read>(
    reader: R,
    targets: &[String],
    dest: &Path,
    push_top: &mut impl FnMut(&str),
) -> Result<(), String> {
    let mut archive = tar::Archive::new(reader);
    let entries = archive
        .entries()
        .map_err(|e| format!("Could not read TAR entries: {e}"))?;
    for entry_res in entries {
        let mut entry = entry_res.map_err(|e| format!("Invalid TAR entry: {e}"))?;
        let rel = entry
            .path()
            .map_err(|e| format!("Invalid TAR path: {e}"))?
            .into_owned();
        let entry_norm = normalize_rel_entry(&rel.to_string_lossy());
        if entry_norm.is_empty() {
            continue;
        }
        let Some((top_name, rel_out)) = match_selected_target(&entry_norm, targets) else {
            continue;
        };
        let out_path = safe_join(dest, Path::new(&rel_out))?;
        if entry.header().entry_type().is_dir() {
            fs::create_dir_all(&out_path)
                .map_err(|e| format!("Could not create directory: {e}"))?;
        } else if entry.header().entry_type().is_file() {
            if let Some(parent) = out_path.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("Could not create parent directory: {e}"))?;
            }
            let mut out_file =
                File::create(&out_path).map_err(|e| format!("Could not write file: {e}"))?;
            io::copy(&mut entry, &mut out_file)
                .map_err(|e| format!("Could not extract file: {e}"))?;
        }
        push_top(&top_name);
    }
    Ok(())
}

fn extract_rar_entries_selective(
    src: &Path,
    targets: &[String],
    dest: &Path,
    push_top: &mut impl FnMut(&str),
) -> Result<(), String> {
    let tf_out = run_system_tar_output(&[std::ffi::OsStr::new("-tf"), src.as_os_str()])?;
    let tf_text = String::from_utf8_lossy(&tf_out);
    let mut matched_members: Vec<(String, String, String, bool)> = Vec::new();
    for raw_line in tf_text.lines() {
        let raw_name = raw_line.trim_end_matches('\r');
        if raw_name.is_empty() {
            continue;
        }
        let entry_norm = normalize_rel_entry(raw_name);
        if entry_norm.is_empty() {
            continue;
        }
        if let Some((top_name, rel_out)) = match_selected_target(&entry_norm, targets) {
            matched_members.push((
                raw_name.to_owned(),
                top_name,
                rel_out,
                raw_name.ends_with('/'),
            ));
        }
    }
    if matched_members.is_empty() {
        return Ok(());
    }

    let stamp = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let stage = std::env::temp_dir().join(format!("velofiles_rar_sel_{stamp}"));
    fs::create_dir_all(&stage)
        .map_err(|e| format!("Could not create temp extraction folder: {e}"))?;

    let mut args: Vec<std::ffi::OsString> = vec![
        "-xf".into(),
        src.as_os_str().to_os_string(),
        "-C".into(),
        stage.as_os_str().to_os_string(),
    ];
    for (raw_name, _, _, _) in &matched_members {
        args.push(raw_name.into());
    }
    let arg_refs: Vec<&std::ffi::OsStr> = args.iter().map(|s| s.as_os_str()).collect();
    let res = run_system_tar_output(&arg_refs).and_then(|_| {
        for (raw_name, top_name, rel_out, is_dir) in &matched_members {
            let staged_rel = normalize_rel_entry(raw_name);
            let staged_path = safe_join(&stage, Path::new(&staged_rel))?;
            let out_path = safe_join(dest, Path::new(rel_out))?;
            if *is_dir || staged_path.is_dir() {
                fs::create_dir_all(&out_path)
                    .map_err(|e| format!("Could not create directory: {e}"))?;
                push_top(top_name);
            } else if staged_path.is_file() {
                if let Some(parent) = out_path.parent() {
                    fs::create_dir_all(parent)
                        .map_err(|e| format!("Could not create parent directory: {e}"))?;
                }
                fs::copy(&staged_path, &out_path)
                    .map_err(|e| format!("Could not copy extracted RAR file: {e}"))?;
                push_top(top_name);
            }
        }
        Ok(())
    });

    let _ = fs::remove_dir_all(&stage);
    res
}

/// Extracts specific inner file or folder paths from `.zip`, `.3mf`, `.7z`, `.tar.*`, or `.rar` into `dest_dir`,
/// returning the top-level created paths inside `dest_dir`.
pub fn extract_archive_entries(
    archive_path: &str,
    entry_paths: &[String],
    dest_dir: &str,
) -> Result<Vec<String>, String> {
    let src = Path::new(archive_path);
    if !src.is_file() {
        return Err(format!("Archive “{archive_path}” does not exist."));
    }
    let dest = Path::new(dest_dir);
    if !dest.is_dir() {
        return Err(format!("Destination “{dest_dir}” is not a directory."));
    }

    let targets: Vec<String> = entry_paths
        .iter()
        .map(|s| normalize_rel_entry(s))
        .filter(|s| !s.is_empty())
        .collect();
    if targets.is_empty() {
        return Err("No archive entries specified for extraction.".to_owned());
    }

    let lower = archive_path.to_ascii_lowercase();
    let mut created_top: Vec<String> = Vec::new();
    let mut seen_top: HashSet<String> = HashSet::new();
    let mut push_top = |top_name: &str| {
        let top_path = dest.join(top_name);
        let key = top_path.to_string_lossy().to_ascii_lowercase();
        if seen_top.insert(key) {
            created_top.push(top_path.to_string_lossy().into_owned());
        }
    };

    if lower.ends_with(".zip") || lower.ends_with(".3mf") {
        let file = File::open(src).map_err(|e| format!("Could not open archive: {e}"))?;
        let mut archive =
            ZipArchive::new(file).map_err(|e| format!("Invalid ZIP/3MF archive: {e}"))?;
        for i in 0..archive.len() {
            let mut entry = archive
                .by_index(i)
                .map_err(|e| format!("Could not read ZIP entry: {e}"))?;
            let entry_norm = normalize_rel_entry(entry.name());
            if entry_norm.is_empty() {
                continue;
            }
            let Some((top_name, rel_out)) = match_selected_target(&entry_norm, &targets) else {
                continue;
            };
            let out_path = safe_join(dest, Path::new(&rel_out))?;
            if entry.is_dir() {
                fs::create_dir_all(&out_path)
                    .map_err(|e| format!("Could not create directory: {e}"))?;
            } else {
                if let Some(parent) = out_path.parent() {
                    fs::create_dir_all(parent)
                        .map_err(|e| format!("Could not create parent directory: {e}"))?;
                }
                let mut out_file =
                    File::create(&out_path).map_err(|e| format!("Could not write file: {e}"))?;
                io::copy(&mut entry, &mut out_file)
                    .map_err(|e| format!("Could not extract file: {e}"))?;
            }
            push_top(&top_name);
        }
    } else if lower.ends_with(".7z") {
        let mut reader = sevenz_rust::SevenZReader::open(src, sevenz_rust::Password::empty())
            .map_err(|e| format!("Invalid 7z archive: {e}"))?;
        let mut op_err: Option<String> = None;
        let res = reader.for_each_entries(|entry, entry_reader| {
            let entry_norm = normalize_rel_entry(entry.name());
            if entry_norm.is_empty() {
                return Ok(true);
            }
            let Some((top_name, rel_out)) = match_selected_target(&entry_norm, &targets) else {
                return Ok(true);
            };
            let out_path = match safe_join(dest, Path::new(&rel_out)) {
                Ok(p) => p,
                Err(msg) => {
                    op_err = Some(msg);
                    return Ok(false);
                }
            };
            if entry.is_directory() {
                if let Err(e) = fs::create_dir_all(&out_path) {
                    op_err = Some(format!("Could not create directory: {e}"));
                    return Ok(false);
                }
            } else {
                if let Some(parent) = out_path.parent()
                    && let Err(e) = fs::create_dir_all(parent)
                {
                    op_err = Some(format!("Could not create parent directory: {e}"));
                    return Ok(false);
                }
                let mut out_file = match File::create(&out_path) {
                    Ok(f) => f,
                    Err(e) => {
                        op_err = Some(format!("Could not write file: {e}"));
                        return Ok(false);
                    }
                };
                if let Err(e) = io::copy(entry_reader, &mut out_file) {
                    op_err = Some(format!("Could not extract file: {e}"));
                    return Ok(false);
                }
            }
            push_top(&top_name);
            Ok(true)
        });
        if let Some(err) = op_err {
            return Err(err);
        }
        res.map_err(|e| format!("Could not extract 7z entry: {e}"))?;
    } else if lower.ends_with(".tar") {
        let file = File::open(src).map_err(|e| format!("Could not open TAR archive: {e}"))?;
        extract_tar_entries_selective(BufReader::new(file), &targets, dest, &mut push_top)?;
    } else if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") {
        let file = File::open(src).map_err(|e| format!("Could not open TAR.GZ archive: {e}"))?;
        extract_tar_entries_selective(
            GzDecoder::new(BufReader::new(file)),
            &targets,
            dest,
            &mut push_top,
        )?;
    } else if lower.ends_with(".tar.bz2") || lower.ends_with(".tbz2") {
        let file = File::open(src).map_err(|e| format!("Could not open TAR.BZ2 archive: {e}"))?;
        extract_tar_entries_selective(
            bzip2_rs::DecoderReader::new(BufReader::new(file)),
            &targets,
            dest,
            &mut push_top,
        )?;
    } else if lower.ends_with(".tar.xz") || lower.ends_with(".txz") {
        let file = File::open(src).map_err(|e| format!("Could not open TAR.XZ archive: {e}"))?;
        let mut reader = BufReader::new(file);
        let mut decoded = Vec::new();
        lzma_rs::xz_decompress(&mut reader, &mut decoded)
            .map_err(|e| format!("Could not decompress TAR.XZ archive: {e}"))?;
        extract_tar_entries_selective(io::Cursor::new(decoded), &targets, dest, &mut push_top)?;
    } else if lower.ends_with(".tar.zst") || lower.ends_with(".tzst") {
        let file = File::open(src).map_err(|e| format!("Could not open TAR.ZST archive: {e}"))?;
        let decoder = ruzstd::StreamingDecoder::new(BufReader::new(file))
            .map_err(|e| format!("Could not open ZST stream: {e}"))?;
        extract_tar_entries_selective(decoder, &targets, dest, &mut push_top)?;
    } else if lower.ends_with(".rar") {
        extract_rar_entries_selective(src, &targets, dest, &mut push_top)?;
    } else {
        return Err(
            "Selective extraction is supported for .zip, .7z, .3mf, .tar.*, and .rar archives."
                .to_owned(),
        );
    }

    if created_top.is_empty() {
        return Err("None of the selected entries were found in the archive.".to_owned());
    }
    Ok(created_top)
}
