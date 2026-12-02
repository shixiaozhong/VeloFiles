use std::fs::{self, File};
use std::io::{self, BufReader, Read, Write};
use std::path::{Component, Path, PathBuf};

use flate2::Compression;
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use nsh_core::prelude::*;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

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

/// Returns `true` when `path` has a supported archive extension for extraction.
pub fn is_supported_archive(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    lower.ends_with(".zip")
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

/// Compresses `sources` (files and/or directories) into an archive of `format` inside `dest_dir`,
/// using `archive_name` (when non-empty) or deriving one from the selection.
pub fn compress_entries(
    sources: &[String],
    dest_dir: &str,
    format: ArchiveFormat,
    archive_name: Option<&str>,
) -> Result<String, String> {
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

    let out_path = unique_archive_path(dest, &stem, ext);
    match format {
        ArchiveFormat::Zip => write_zip(sources, &out_path)?,
        ArchiveFormat::SevenZ => write_7z(sources, &out_path)?,
        ArchiveFormat::Tar => write_tar(sources, &out_path)?,
        ArchiveFormat::TarGz => write_tar_gz(sources, &out_path)?,
        ArchiveFormat::TarXz => write_tar_xz(sources, &out_path)?,
    }

    Ok(out_path.to_string_lossy().into_owned())
}

/// Compresses `sources` into a `.zip` file inside `dest_dir`.
pub fn compress_to_zip(sources: &[String], dest_dir: &str) -> Result<String, String> {
    compress_entries(sources, dest_dir, ArchiveFormat::Zip, None)
}

fn write_zip(sources: &[String], out_path: &Path) -> Result<(), String> {
    let file = File::create(out_path)
        .map_err(|e| format!("Could not create archive “{}”: {e}", out_path.display()))?;
    let mut writer = ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

    for src_str in sources {
        let src = Path::new(src_str);
        if !src.exists() {
            continue;
        }
        let root_name = src
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| format!("Invalid path: {src_str}"))?;
        add_path_to_zip(&mut writer, src, Path::new(root_name), options)?;
    }

    writer
        .finish()
        .map_err(|e| format!("Could not finalize ZIP archive: {e}"))?;
    Ok(())
}

fn write_7z(sources: &[String], out_path: &Path) -> Result<(), String> {
    let mut writer = sevenz_rust::SevenZWriter::create(out_path)
        .map_err(|e| format!("Could not create 7z archive “{}”: {e}", out_path.display()))?;
    for src_str in sources {
        let src = Path::new(src_str);
        if !src.exists() {
            continue;
        }
        let root_name = src
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| format!("Invalid path: {src_str}"))?;
        add_path_to_7z(&mut writer, src, Path::new(root_name))?;
    }
    writer
        .finish()
        .map_err(|e| format!("Could not finalize 7z archive: {e}"))?;
    Ok(())
}

fn add_path_to_7z<W: Write + io::Seek>(
    writer: &mut sevenz_rust::SevenZWriter<W>,
    src: &Path,
    rel: &Path,
) -> Result<(), String> {
    let rel_str = rel.to_string_lossy().replace('\\', "/");
    if src.is_dir() {
        let entry = sevenz_rust::SevenZArchiveEntry::from_path(src, rel_str);
        writer
            .push_archive_entry::<&[u8]>(entry, None)
            .map_err(|e| format!("Could not add folder to 7z: {e}"))?;
        let entries = fs::read_dir(src).map_err(|e| format!("Could not read folder: {e}"))?;
        for item in entries.flatten() {
            add_path_to_7z(writer, &item.path(), &rel.join(item.file_name()))?;
        }
    } else {
        let entry = sevenz_rust::SevenZArchiveEntry::from_path(src, rel_str);
        let file = File::open(src).map_err(|e| format!("Could not open file: {e}"))?;
        writer
            .push_archive_entry(entry, Some(file))
            .map_err(|e| format!("Could not add file to 7z: {e}"))?;
    }
    Ok(())
}

fn append_sources_to_tar<W: Write>(
    builder: &mut tar::Builder<W>,
    sources: &[String],
) -> Result<(), String> {
    for src_str in sources {
        let src = Path::new(src_str);
        if !src.exists() {
            continue;
        }
        let root_name = src
            .file_name()
            .ok_or_else(|| format!("Invalid path: {src_str}"))?;
        if src.is_dir() {
            builder
                .append_dir_all(root_name, src)
                .map_err(|e| format!("Could not add folder to TAR: {e}"))?;
        } else {
            builder
                .append_path_with_name(src, root_name)
                .map_err(|e| format!("Could not add file to TAR: {e}"))?;
        }
    }
    builder
        .finish()
        .map_err(|e| format!("Could not finalize TAR archive: {e}"))?;
    Ok(())
}

fn write_tar(sources: &[String], out_path: &Path) -> Result<(), String> {
    let file = File::create(out_path)
        .map_err(|e| format!("Could not create TAR archive: {e}"))?;
    let mut builder = tar::Builder::new(file);
    append_sources_to_tar(&mut builder, sources)
}

fn write_tar_gz(sources: &[String], out_path: &Path) -> Result<(), String> {
    let file = File::create(out_path)
        .map_err(|e| format!("Could not create TAR.GZ archive: {e}"))?;
    let encoder = GzEncoder::new(file, Compression::default());
    let mut builder = tar::Builder::new(encoder);
    append_sources_to_tar(&mut builder, sources)?;
    let encoder = builder
        .into_inner()
        .map_err(|e| format!("Could not flush TAR stream: {e}"))?;
    encoder
        .finish()
        .map_err(|e| format!("Could not finalize GZIP stream: {e}"))?;
    Ok(())
}

fn write_tar_xz(sources: &[String], out_path: &Path) -> Result<(), String> {
    let mut tar_buf = Vec::new();
    {
        let mut builder = tar::Builder::new(&mut tar_buf);
        append_sources_to_tar(&mut builder, sources)?;
    }
    let mut out_file = File::create(out_path)
        .map_err(|e| format!("Could not create TAR.XZ archive: {e}"))?;
    let mut cursor = io::Cursor::new(tar_buf);
    lzma_rs::xz_compress(&mut cursor, &mut out_file)
        .map_err(|e| format!("Could not compress TAR.XZ archive: {e}"))?;
    out_file
        .flush()
        .map_err(|e| format!("Could not flush TAR.XZ archive: {e}"))?;
    Ok(())
}

/// Extracts `archive_path` into `dest_dir` (or a new `<stem>` subfolder inside `dest_dir`
/// when `into_subfolder` is `true`), returning the final destination directory path.
pub fn extract_archive(
    archive_path: &str,
    dest_dir: &str,
    into_subfolder: bool,
) -> Result<String, String> {
    let src = Path::new(archive_path);
    if !src.is_file() {
        return Err(format!("Archive “{archive_path}” does not exist."));
    }
    let base_dest = Path::new(dest_dir);
    if !base_dest.is_dir() {
        return Err(format!("Destination “{dest_dir}” is not a directory."));
    }

    let target_dir = if into_subfolder {
        let folder = unique_folder_path(base_dest, &archive_stem(src));
        fs::create_dir_all(&folder)
            .map_err(|e| format!("Could not create extraction folder: {e}"))?;
        folder
    } else {
        base_dest.to_path_buf()
    };

    let lower = archive_path.to_ascii_lowercase();
    if lower.ends_with(".zip") {
        extract_zip(src, &target_dir)?;
    } else if lower.ends_with(".7z") {
        extract_7z(src, &target_dir)?;
    } else if lower.ends_with(".tar") {
        let file = File::open(src).map_err(|e| format!("Could not open archive: {e}"))?;
        extract_tar_reader(BufReader::new(file), &target_dir)?;
    } else if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") {
        let file = File::open(src).map_err(|e| format!("Could not open archive: {e}"))?;
        extract_tar_reader(GzDecoder::new(BufReader::new(file)), &target_dir)?;
    } else if lower.ends_with(".tar.bz2") || lower.ends_with(".tbz2") {
        let file = File::open(src).map_err(|e| format!("Could not open archive: {e}"))?;
        let decoder = bzip2_rs::DecoderReader::new(BufReader::new(file));
        extract_tar_reader(decoder, &target_dir)?;
    } else if lower.ends_with(".tar.xz") || lower.ends_with(".txz") {
        let file = File::open(src).map_err(|e| format!("Could not open archive: {e}"))?;
        let mut reader = BufReader::new(file);
        let mut decoded = Vec::new();
        lzma_rs::xz_decompress(&mut reader, &mut decoded)
            .map_err(|e| format!("Could not decompress .xz archive: {e}"))?;
        extract_tar_reader(io::Cursor::new(decoded), &target_dir)?;
    } else if lower.ends_with(".tar.zst") || lower.ends_with(".tzst") {
        let file = File::open(src).map_err(|e| format!("Could not open archive: {e}"))?;
        let decoder = ruzstd::StreamingDecoder::new(BufReader::new(file))
            .map_err(|e| format!("Could not open .zst stream: {e}"))?;
        extract_tar_reader(decoder, &target_dir)?;
    } else if lower.ends_with(".gz") {
        extract_single_gz(src, &target_dir)?;
    } else if lower.ends_with(".rar") {
        extract_with_system_tar(src, &target_dir)?;
    } else {
        return Err("Unsupported archive format.".to_owned());
    }

    Ok(target_dir.to_string_lossy().into_owned())
}

fn add_path_to_zip(
    writer: &mut ZipWriter<File>,
    src: &Path,
    rel: &Path,
    options: SimpleFileOptions,
) -> Result<(), String> {
    let rel_str = rel.to_string_lossy().replace('\\', "/");
    if src.is_dir() {
        let dir_entry = if rel_str.ends_with('/') {
            rel_str
        } else {
            format!("{rel_str}/")
        };
        writer
            .add_directory(dir_entry, options)
            .map_err(|e| format!("Could not add folder to ZIP: {e}"))?;
        let entries = fs::read_dir(src).map_err(|e| format!("Could not read folder: {e}"))?;
        for entry in entries.flatten() {
            let child_src = entry.path();
            let child_rel = rel.join(entry.file_name());
            add_path_to_zip(writer, &child_src, &child_rel, options)?;
        }
    } else {
        writer
            .start_file(rel_str, options)
            .map_err(|e| format!("Could not add file to ZIP: {e}"))?;
        let mut f = File::open(src).map_err(|e| format!("Could not read file: {e}"))?;
        io::copy(&mut f, writer).map_err(|e| format!("Could not write file to ZIP: {e}"))?;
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

fn extract_zip(src: &Path, dest: &Path) -> Result<(), String> {
    let file = File::open(src).map_err(|e| format!("Could not open ZIP: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("Invalid ZIP archive: {e}"))?;

    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("Could not read ZIP entry: {e}"))?;
        let Some(rel) = entry.enclosed_name().map(|p| p.to_path_buf()) else {
            return Err(format!("Blocked unsafe path in ZIP: {}", entry.name()));
        };
        let out_path = safe_join(dest, &rel)?;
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
    }
    Ok(())
}

fn extract_7z(src: &Path, dest: &Path) -> Result<(), String> {
    sevenz_rust::decompress_file(src, dest)
        .map_err(|e| format!("Could not extract 7z archive: {e}"))
}

fn extract_tar_reader<R: Read>(reader: R, dest: &Path) -> Result<(), String> {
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
        let out_path = safe_join(dest, &rel)?;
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
                .map_err(|e| format!("Could not extract TAR entry: {e}"))?;
        }
    }
    Ok(())
}

fn extract_single_gz(src: &Path, dest: &Path) -> Result<(), String> {
    let file = File::open(src).map_err(|e| format!("Could not open .gz file: {e}"))?;
    let mut decoder = GzDecoder::new(BufReader::new(file));
    let out_name = archive_stem(src);
    let out_path = dest.join(out_name);
    let mut out_file =
        File::create(&out_path).map_err(|e| format!("Could not write output file: {e}"))?;
    io::copy(&mut decoder, &mut out_file)
        .map_err(|e| format!("Could not decompress .gz file: {e}"))?;
    out_file
        .flush()
        .map_err(|e| format!("Could not flush output file: {e}"))?;
    Ok(())
}

fn extract_with_system_tar(src: &Path, dest: &Path) -> Result<(), String> {
    use std::process::Command;

    let mut cmd = Command::new("tar");
    cmd.arg("-xf").arg(src).arg("-C").arg(dest);

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let output = cmd
        .output()
        .map_err(|e| format!("Could not invoke system tar for RAR extraction: {e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "RAR extraction failed (requires Windows 11 23H2+ libarchive or unrar): {}",
            stderr.trim()
        ));
    }
    Ok(())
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
