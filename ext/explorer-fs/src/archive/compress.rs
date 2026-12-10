use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::num::NonZeroU64;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::Ordering;

use flate2::Compression;
use flate2::write::GzEncoder;
use zip::write::{FileOptions, SimpleFileOptions};
use zip::{AesMode, CompressionMethod, ZipWriter};

use crate::types::{ArchiveJobKind, TransferJobState};

use super::{
    ARCHIVE_CHUNK_SIZE, ArchiveFormat, ArchiveJob, ArchiveProgressCtx, ArchiveStop, ProgressReader,
    archive_worker_threads, register_job, unique_archive_path,
};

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
    password: Option<&str>,
    ctx: &ArchiveProgressCtx,
) -> Result<(), ArchiveStop> {
    let (total_bytes, total_items) = measure_compress_sources(sources, ctx)?;
    ctx.set_totals(total_bytes, total_items);
    let pw = password.filter(|s| !s.is_empty());

    match format {
        ArchiveFormat::Zip => write_zip(sources, out_path, pw, ctx),
        ArchiveFormat::SevenZ => write_7z(sources, out_path, total_bytes, pw, ctx),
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
    password: Option<&str>,
) -> Result<String, String> {
    let out_path = validate_compress_target(sources, dest_dir, format, archive_name)?;
    let ctx = ArchiveProgressCtx::noop();
    if let Err(stop) = run_compress_inner(sources, &out_path, format, password, &ctx) {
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
    compress_entries(sources, dest_dir, ArchiveFormat::Zip, None, None)
}

fn write_zip(
    sources: &[String],
    out_path: &Path,
    password: Option<&str>,
    ctx: &ArchiveProgressCtx,
) -> Result<(), ArchiveStop> {
    let file = File::create(out_path).map_err(|e| {
        ArchiveStop::Error(format!(
            "Could not create archive “{}”: {e}",
            out_path.display()
        ))
    })?;
    let mut writer = ZipWriter::new(file);
    let base_options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    let options = match password {
        Some(pw) => base_options.with_aes_encryption(AesMode::Aes256, pw),
        None => base_options,
    };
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

fn add_path_to_zip<'a>(
    writer: &mut ZipWriter<File>,
    src: &Path,
    rel: &Path,
    options: FileOptions<'a, ()>,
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
        let mut f =
            File::open(src).map_err(|e| ctx.wrap_err(format!("Could not read file: {e}")))?;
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

fn write_7z(
    sources: &[String],
    out_path: &Path,
    total_bytes: u64,
    password: Option<&str>,
    ctx: &ArchiveProgressCtx,
) -> Result<(), ArchiveStop> {
    let mut writer = sevenz_rust2::ArchiveWriter::create(out_path).map_err(|e| {
        ArchiveStop::Error(format!(
            "Could not create 7z archive “{}”: {e}",
            out_path.display()
        ))
    })?;
    let threads = archive_worker_threads(8);
    let lzma2_cfg: sevenz_rust2::EncoderConfiguration =
        if threads > 1 && total_bytes >= 512 * 1024 {
            sevenz_rust2::encoder_options::Lzma2Options::from_level_mt(
                6,
                threads,
                8 * 1024 * 1024,
            )
            .into()
        } else {
            sevenz_rust2::encoder_options::Lzma2Options::from_level(6).into()
        };
    if let Some(pw) = password {
        let aes_cfg: sevenz_rust2::EncoderConfiguration =
            sevenz_rust2::encoder_options::AesEncoderOptions::new(sevenz_rust2::Password::from(pw))
                .into();
        writer.set_content_methods(vec![aes_cfg, lzma2_cfg]);
        writer.set_encrypt_header(true);
    } else {
        writer.set_content_methods(vec![lzma2_cfg]);
    }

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
    writer: &mut sevenz_rust2::ArchiveWriter<W>,
    src: &Path,
    rel: &Path,
    ctx: &ArchiveProgressCtx,
) -> Result<(), ArchiveStop> {
    ctx.check_cancelled()?;
    let rel_str = rel.to_string_lossy().replace('\\', "/");
    if src.is_dir() {
        let entry = sevenz_rust2::ArchiveEntry::from_path(src, rel_str);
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
        let entry = sevenz_rust2::ArchiveEntry::from_path(src, rel_str);
        let file =
            File::open(src).map_err(|e| ctx.wrap_err(format!("Could not open file: {e}")))?;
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
    let out_file = File::create(out_path)
        .map_err(|e| ArchiveStop::Error(format!("Could not create TAR.XZ archive: {e}")))?;
    let threads = archive_worker_threads(8);
    if threads > 1 && raw_bytes >= 2 * 1024 * 1024 {
        let mut opts = lzma_rust2::XzOptions::with_preset(6);
        opts.block_size = NonZeroU64::new(4 * 1024 * 1024);
        let encoder = lzma_rust2::XzWriterMt::new(out_file, opts, threads)
            .map_err(|e| ctx.wrap_err(format!("Could not initialize TAR.XZ stream: {e}")))?;
        let mut builder = tar::Builder::new(encoder);
        append_sources_to_tar(&mut builder, sources, ctx)?;
        ctx.check_cancelled()?;
        let encoder = builder
            .into_inner()
            .map_err(|e| ctx.wrap_err(format!("Could not flush TAR stream: {e}")))?;
        let mut file = encoder
            .finish()
            .map_err(|e| ctx.wrap_err(format!("Could not finalize TAR.XZ archive: {e}")))?;
        file.flush()
            .map_err(|e| ctx.wrap_err(format!("Could not flush TAR.XZ archive: {e}")))?;
    } else {
        let encoder = lzma_rust2::XzWriter::new(out_file, lzma_rust2::XzOptions::with_preset(6))
            .map_err(|e| ctx.wrap_err(format!("Could not initialize TAR.XZ stream: {e}")))?;
        let mut builder = tar::Builder::new(encoder);
        append_sources_to_tar(&mut builder, sources, ctx)?;
        ctx.check_cancelled()?;
        let encoder = builder
            .into_inner()
            .map_err(|e| ctx.wrap_err(format!("Could not flush TAR stream: {e}")))?;
        let mut file = encoder
            .finish()
            .map_err(|e| ctx.wrap_err(format!("Could not finalize TAR.XZ archive: {e}")))?;
        file.flush()
            .map_err(|e| ctx.wrap_err(format!("Could not flush TAR.XZ archive: {e}")))?;
    }
    Ok(())
}

fn run_compress_job(
    job: Arc<ArchiveJob>,
    sources: Vec<String>,
    out_path: PathBuf,
    format: ArchiveFormat,
    password: Option<String>,
) {
    let res = run_compress_inner(&sources, &out_path, format, password.as_deref(), &job.ctx);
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

/// Starts an asynchronous background compression job and returns its `job_id`.
pub fn start_compress_job(
    sources: Vec<String>,
    dest_dir: String,
    format: ArchiveFormat,
    archive_name: Option<String>,
    password: Option<String>,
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
        run_compress_job(job, sources, out_path, format, password);
    });
    Ok(job_id)
}
