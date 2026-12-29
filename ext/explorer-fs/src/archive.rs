mod browse;
mod compress;
mod extract;

use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use nsh_core::prelude::*;

use crate::types::{ArchiveJobKind, ArchiveJobProgress, TransferJobState};

pub use browse::{extract_archive_entries, list_archive_dir};
pub use compress::{compress_entries, compress_to_zip, start_compress_job};
pub use extract::extract_archive_with_conflicts;
pub use extract::{
    extract_archive, inspect_extract_conflicts, start_extract_job, start_extract_job_with_conflicts,
};

pub(super) const ARCHIVE_CHUNK_SIZE: usize = 128 * 1024;
const NOOP_CURRENT_NAME: &str = "";

pub(super) const ERR_PASSWORD_REQUIRED: &str = "ARCHIVE_PASSWORD_REQUIRED:";
pub(super) const ERR_INVALID_PASSWORD: &str = "ARCHIVE_INVALID_PASSWORD:";

pub(super) fn password_required_err(detail: &str) -> String {
    format!("{ERR_PASSWORD_REQUIRED} {detail}")
}

pub(super) fn invalid_password_err(detail: &str) -> String {
    format!("{ERR_INVALID_PASSWORD} {detail}")
}

pub(super) fn has_non_empty_password(password: Option<&str>) -> bool {
    password.is_some_and(|p| !p.is_empty())
}

pub(super) fn archive_worker_threads(max_threads: usize) -> u32 {
    std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1)
        .min(max_threads)
        .max(1) as u32
}

/// Decodes raw ZIP filename bytes with UTF-8 first, then falls back to GB18030/GBK (legacy
/// Windows Chinese ZIP tools where UTF-8 flag bit 11 is unset and `zip`'s default CP437 decoder
/// would produce box-drawing mojibake), then Big5, Shift-JIS, and finally `fallback_name`.
pub(super) fn decode_zip_name_bytes(name_raw: &[u8], fallback_name: &str) -> String {
    if let Ok(utf8) = std::str::from_utf8(name_raw) {
        return utf8.to_owned();
    }
    let (gb_decoded, _, gb_errors) = encoding_rs::GB18030.decode(name_raw);
    if !gb_errors {
        return gb_decoded.into_owned();
    }
    let (big5_decoded, _, big5_errors) = encoding_rs::BIG5.decode(name_raw);
    if !big5_errors {
        return big5_decoded.into_owned();
    }
    let (sjis_decoded, _, sjis_errors) = encoding_rs::SHIFT_JIS.decode(name_raw);
    if !sjis_errors {
        return sjis_decoded.into_owned();
    }
    if !fallback_name.is_empty() && !fallback_name.contains('\u{FFFD}') {
        return fallback_name.to_owned();
    }
    gb_decoded.into_owned()
}

/// Decodes and validates a ZIP entry's relative path so unsafe traversal (`..`, root, drive
/// prefixes, NUL bytes) is blocked while preserving GBK/GB18030 filenames cleanly.
pub(super) fn safe_zip_rel_path(name_raw: &[u8], fallback_name: &str) -> Result<PathBuf, String> {
    let decoded = decode_zip_name_bytes(name_raw, fallback_name);
    if decoded.contains('\0') {
        return Err(format!("Blocked unsafe path in ZIP: {decoded}"));
    }
    let normalized = decoded.replace('\\', "/");
    let mut rel = PathBuf::new();
    for comp in Path::new(&normalized).components() {
        match comp {
            Component::Normal(part) => rel.push(part),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(format!("Blocked unsafe path in ZIP: {decoded}"));
            }
        }
    }
    Ok(rel)
}

pub(super) fn open_zip_entry<'a, R: Read + io::Seek>(
    archive: &'a mut zip::ZipArchive<R>,
    index: usize,
    encrypted: bool,
    password: Option<&str>,
) -> Result<zip::read::ZipFile<'a, R>, String> {
    if encrypted {
        let Some(pw) = password.filter(|s| !s.is_empty()) else {
            return Err(password_required_err("This ZIP archive is encrypted."));
        };
        match archive.by_index_decrypt(index, pw.as_bytes()) {
            Ok(file) => Ok(file),
            Err(zip::result::ZipError::InvalidPassword) => {
                Err(invalid_password_err("Incorrect password for ZIP archive."))
            }
            Err(zip::result::ZipError::UnsupportedArchive(msg))
                if msg.to_ascii_lowercase().contains("password") =>
            {
                Err(invalid_password_err("Incorrect password for ZIP archive."))
            }
            Err(e) => Err(format!("Could not decrypt ZIP entry: {e}")),
        }
    } else {
        match archive.by_index(index) {
            Ok(file) => Ok(file),
            Err(zip::result::ZipError::UnsupportedArchive(msg))
                if msg.to_ascii_lowercase().contains("password") =>
            {
                Err(password_required_err("This ZIP archive is encrypted."))
            }
            Err(e) => Err(format!("Could not read ZIP entry: {e}")),
        }
    }
}

pub(super) fn sevenz_password(password: Option<&str>) -> sevenz_rust2::Password {
    match password.filter(|s| !s.is_empty()) {
        Some(pw) => sevenz_rust2::Password::from(pw),
        None => sevenz_rust2::Password::empty(),
    }
}

pub(super) fn classify_sevenz_error(err: &sevenz_rust2::Error, has_password: bool) -> String {
    use sevenz_rust2::Error as SzErr;
    match err {
        SzErr::PasswordRequired => password_required_err("This 7z archive is encrypted."),
        SzErr::MaybeBadPassword(_) => {
            if has_password {
                invalid_password_err("Incorrect password for 7z archive.")
            } else {
                password_required_err("This 7z archive is encrypted.")
            }
        }
        SzErr::ChecksumVerificationFailed
        | SzErr::NextHeaderCrcMismatch
        | SzErr::BadTerminatedStreamsInfo(_)
        | SzErr::BadTerminatedHeader(_)
        | SzErr::BadTerminatedPackInfo(_)
        | SzErr::BadTerminatedUnpackInfo
        | SzErr::BadTerminatedSubStreamsInfo
            if has_password =>
        {
            invalid_password_err("Incorrect password for 7z archive.")
        }
        other => format!("Could not read 7z archive: {other}"),
    }
}

pub(super) fn classify_rar_error(err: &unrar_rs::RarError, has_password: bool) -> String {
    use unrar_rs::RarError;
    match err {
        RarError::EncryptedArchive | RarError::EncryptedMember { .. } => {
            if has_password {
                invalid_password_err("Incorrect password for RAR archive.")
            } else {
                password_required_err("This RAR archive is encrypted.")
            }
        }
        RarError::InvalidPassword | RarError::WrongPassword { .. } => {
            if has_password {
                invalid_password_err("Incorrect password for RAR archive.")
            } else {
                password_required_err("This RAR archive is encrypted.")
            }
        }
        RarError::DataCrcMismatch { .. } | RarError::Blake2Mismatch { .. } if has_password => {
            invalid_password_err("Incorrect password for RAR archive.")
        }
        other => format!("Could not read RAR archive: {other}"),
    }
}

pub(super) fn open_rar_archive(
    src: &Path,
    password: Option<&str>,
) -> Result<unrar_rs::RarArchive, String> {
    let file = File::open(src).map_err(|e| format!("Could not open RAR archive: {e}"))?;
    let has_pw = has_non_empty_password(password);
    let res = match password.filter(|s| !s.is_empty()) {
        Some(pw) => unrar_rs::RarArchive::open_with_password(file, pw),
        None => unrar_rs::RarArchive::open(file),
    };
    res.map_err(|e| classify_rar_error(&e, has_pw))
}

/// Locates an installed native 7-Zip CLI (`7z.exe` / `7z`) once per process to accelerate
/// large solid `.7z` extractions while keeping pure-Rust `sevenz-rust2` as universal fallback.
pub(super) fn find_native_7z_cli() -> Option<&'static Path> {
    static NATIVE_7Z: OnceLock<Option<PathBuf>> = OnceLock::new();
    NATIVE_7Z
        .get_or_init(|| {
            #[cfg(windows)]
            {
                let candidates = [
                    PathBuf::from(r"C:\Program Files\7-Zip\7z.exe"),
                    PathBuf::from(r"C:\Program Files (x86)\7-Zip\7z.exe"),
                ];
                for c in candidates {
                    if c.is_file() {
                        return Some(c);
                    }
                }
                if let Some(path_var) = std::env::var_os("PATH") {
                    for dir in std::env::split_paths(&path_var) {
                        let exe = dir.join("7z.exe");
                        if exe.is_file() {
                            return Some(exe);
                        }
                    }
                }
                None
            }
            #[cfg(not(windows))]
            {
                if let Some(path_var) = std::env::var_os("PATH") {
                    for dir in std::env::split_paths(&path_var) {
                        let bin = dir.join("7z");
                        if bin.is_file() {
                            return Some(bin);
                        }
                    }
                }
                None
            }
        })
        .as_deref()
}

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

pub(super) enum ArchiveStop {
    Cancelled,
    Error(String),
}

#[derive(Clone)]
pub(super) struct ArchiveProgressCtx {
    cancel: Arc<AtomicBool>,
    pub(super) total_bytes: Arc<AtomicU64>,
    pub(super) processed_bytes: Arc<AtomicU64>,
    total_items: Arc<AtomicU32>,
    processed_items: Arc<AtomicU32>,
    current_name: Arc<Mutex<String>>,
}

impl ArchiveProgressCtx {
    pub(super) fn noop() -> Self {
        Self {
            cancel: Arc::new(AtomicBool::new(false)),
            total_bytes: Arc::new(AtomicU64::new(0)),
            processed_bytes: Arc::new(AtomicU64::new(0)),
            total_items: Arc::new(AtomicU32::new(0)),
            processed_items: Arc::new(AtomicU32::new(0)),
            current_name: Arc::new(Mutex::new(NOOP_CURRENT_NAME.to_owned())),
        }
    }

    pub(super) fn is_cancelled(&self) -> bool {
        self.cancel.load(Ordering::Relaxed)
    }

    pub(super) fn check_cancelled(&self) -> Result<(), ArchiveStop> {
        if self.is_cancelled() {
            Err(ArchiveStop::Cancelled)
        } else {
            Ok(())
        }
    }

    pub(super) fn set_totals(&self, total_bytes: u64, total_items: u32) {
        self.total_bytes.store(total_bytes, Ordering::Relaxed);
        self.total_items.store(total_items, Ordering::Relaxed);
    }

    pub(super) fn add_processed_bytes(&self, delta: u64) {
        self.processed_bytes.fetch_add(delta, Ordering::Relaxed);
    }

    pub(super) fn inc_processed_items(&self) {
        self.processed_items.fetch_add(1, Ordering::Relaxed);
    }

    pub(super) fn add_processed_items(&self, delta: u32) {
        if delta > 0 {
            self.processed_items.fetch_add(delta, Ordering::Relaxed);
        }
    }

    pub(super) fn set_current_name(&self, name: &str) {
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

    pub(super) fn wrap_err(&self, msg: String) -> ArchiveStop {
        if self.is_cancelled() {
            ArchiveStop::Cancelled
        } else {
            ArchiveStop::Error(msg)
        }
    }
}

pub(super) struct ArchiveJob {
    pub(super) id: u32,
    kind: ArchiveJobKind,
    pub(super) ctx: ArchiveProgressCtx,
    pub(super) state: Mutex<ArchiveJobStatus>,
}

pub(super) struct ArchiveJobStatus {
    pub(super) state: TransferJobState,
    pub(super) output_path: Option<String>,
    pub(super) error: Option<String>,
}

static NEXT_ARCHIVE_JOB_ID: AtomicU32 = AtomicU32::new(1);
static ARCHIVE_JOBS: OnceLock<Mutex<HashMap<u32, Arc<ArchiveJob>>>> = OnceLock::new();

fn jobs_map() -> &'static Mutex<HashMap<u32, Arc<ArchiveJob>>> {
    ARCHIVE_JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(super) struct ProgressReader<R> {
    inner: R,
    ctx: ArchiveProgressCtx,
    count_bytes: bool,
}

impl<R> ProgressReader<R> {
    pub(super) fn new(inner: R, ctx: ArchiveProgressCtx, count_bytes: bool) -> Self {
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

pub(super) struct DirCache {
    created: HashSet<PathBuf>,
}

impl DirCache {
    pub(super) fn new() -> Self {
        Self {
            created: HashSet::new(),
        }
    }

    pub(super) fn ensure_dir(&mut self, dir: &Path) -> io::Result<()> {
        if self.created.contains(dir) {
            return Ok(());
        }
        fs::create_dir_all(dir)?;
        self.created.insert(dir.to_path_buf());
        Ok(())
    }

    pub(super) fn invalidate(&mut self, dir: &Path) {
        self.created.remove(dir);
    }
}

pub(super) fn copy_reader_to_file_chunked<R: Read + ?Sized>(
    reader: &mut R,
    out_path: &Path,
    buf: &mut [u8],
    ctx: &ArchiveProgressCtx,
    count_bytes: bool,
) -> Result<(), ArchiveStop> {
    copy_reader_to_file_chunked_abortable(reader, out_path, buf, ctx, count_bytes, None)
}

pub(super) fn copy_reader_to_file_chunked_abortable<R: Read + ?Sized>(
    reader: &mut R,
    out_path: &Path,
    buf: &mut [u8],
    ctx: &ArchiveProgressCtx,
    count_bytes: bool,
    abort: Option<&AtomicBool>,
) -> Result<(), ArchiveStop> {
    let is_aborted = || ctx.is_cancelled() || abort.is_some_and(|a| a.load(Ordering::Relaxed));
    if is_aborted() {
        return Err(ArchiveStop::Cancelled);
    }
    let copy_res = (|| -> Result<(), ArchiveStop> {
        let mut out_file = File::create(out_path)
            .map_err(|e| ctx.wrap_err(format!("Could not write file: {e}")))?;
        loop {
            if is_aborted() {
                return Err(ArchiveStop::Cancelled);
            }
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

pub(super) fn safe_join(base: &Path, rel: &Path) -> Result<PathBuf, String> {
    let mut out = base.to_path_buf();
    for comp in rel.components() {
        match comp {
            Component::Normal(part) => out.push(part),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(format!("Blocked unsafe path in archive: {}", rel.display()));
            }
        }
    }
    Ok(out)
}

pub(super) fn unique_archive_path(dest_dir: &Path, stem: &str, ext: &str) -> PathBuf {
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

pub(super) fn unique_folder_path(dest_dir: &Path, name: &str) -> PathBuf {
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

pub(super) fn normalize_rel_entry(raw: &str) -> String {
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

pub(super) fn is_tar_archive(lower: &str) -> bool {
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

pub(super) fn register_job(kind: ArchiveJobKind, initial_name: String) -> Arc<ArchiveJob> {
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

pub(crate) fn extract_fresh(source: &str, dest: &str) -> Result<(), String> {
    std::fs::create_dir(dest).map_err(|e| format!("Cannot reserve {dest}: {e}"))?;
    let result = extract_archive_with_conflicts(
        source,
        dest,
        false,
        vec![],
        crate::types::ConflictPolicy::KeepBoth,
        None,
    );
    if result.is_err() {
        // Never recursively remove output that may already contain user data.
        let _ = std::fs::remove_dir(dest);
    }
    result.map(|_| ())
}

#[cfg(test)]
#[test]
fn organizer_never_overwrites_an_existing_or_newly_claimed_destination() {
    let root = std::env::temp_dir().join(format!("vf-fresh-{}", std::process::id()));
    std::fs::create_dir(&root).unwrap();
    let input = root.join("item.txt");
    std::fs::write(&input, "archive").unwrap();
    let zip = compress_to_zip(&[input.to_str().unwrap().into()], root.to_str().unwrap()).unwrap();
    let target = root.join("unpacked");
    extract_fresh(&zip, target.to_str().unwrap()).unwrap();
    let output = target.join("item.txt");
    assert_eq!(std::fs::read_to_string(&output).unwrap(), "archive");
    std::fs::write(&output, "original").unwrap();
    assert!(extract_fresh(&zip, target.to_str().unwrap()).is_err());
    assert_eq!(std::fs::read_to_string(&output).unwrap(), "original");
    assert!(std::path::Path::new(&zip).is_file());
    std::fs::remove_dir_all(root).unwrap();
}
