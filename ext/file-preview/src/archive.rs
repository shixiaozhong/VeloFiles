use std::fs::File;
use std::io::{self, BufReader, Read};
use std::path::Path;

use flate2::read::GzDecoder;
use zip::ZipArchive;

use crate::types::ArchiveEntryInfo;

/// Returns `true` when `path` is a supported archive format for content listing preview.
pub fn is_previewable_archive(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    lower.ends_with(".zip")
        || lower.ends_with(".7z")
        || lower.ends_with(".tar")
        || lower.ends_with(".tar.gz")
        || lower.ends_with(".tgz")
        || lower.ends_with(".tar.bz2")
        || lower.ends_with(".tbz2")
        || lower.ends_with(".tar.xz")
        || lower.ends_with(".txz")
        || lower.ends_with(".tar.zst")
        || lower.ends_with(".tzst")
}

/// Lists up to `max_entries` inside an archive along with the total entry count.
pub fn list_archive_entries(
    path: &Path,
    max_entries: usize,
) -> Result<(Vec<ArchiveEntryInfo>, u32), String> {
    let lower = path.to_string_lossy().to_ascii_lowercase();
    if lower.ends_with(".zip") {
        list_zip(path, max_entries)
    } else if lower.ends_with(".7z") {
        list_7z(path, max_entries)
    } else if lower.ends_with(".tar") {
        let file = File::open(path).map_err(|e| format!("Cannot open TAR: {e}"))?;
        list_tar(BufReader::new(file), max_entries)
    } else if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") {
        let file = File::open(path).map_err(|e| format!("Cannot open TAR.GZ: {e}"))?;
        list_tar(GzDecoder::new(BufReader::new(file)), max_entries)
    } else if lower.ends_with(".tar.bz2") || lower.ends_with(".tbz2") {
        let file = File::open(path).map_err(|e| format!("Cannot open TAR.BZ2: {e}"))?;
        list_tar(bzip2_rs::DecoderReader::new(BufReader::new(file)), max_entries)
    } else if lower.ends_with(".tar.xz") || lower.ends_with(".txz") {
        let file = File::open(path).map_err(|e| format!("Cannot open TAR.XZ: {e}"))?;
        let mut reader = BufReader::new(file);
        let mut decoded = Vec::new();
        lzma_rs::xz_decompress(&mut reader, &mut decoded)
            .map_err(|e| format!("Cannot decompress TAR.XZ: {e}"))?;
        list_tar(io::Cursor::new(decoded), max_entries)
    } else if lower.ends_with(".tar.zst") || lower.ends_with(".tzst") {
        let file = File::open(path).map_err(|e| format!("Cannot open TAR.ZST: {e}"))?;
        let decoder = ruzstd::StreamingDecoder::new(BufReader::new(file))
            .map_err(|e| format!("Cannot open ZST stream: {e}"))?;
        list_tar(decoder, max_entries)
    } else {
        Err("Unsupported archive format".to_owned())
    }
}

fn list_zip(path: &Path, max_entries: usize) -> Result<(Vec<ArchiveEntryInfo>, u32), String> {
    let file = File::open(path).map_err(|e| format!("Cannot open ZIP: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("Invalid ZIP: {e}"))?;
    let total = archive.len() as u32;
    let limit = archive.len().min(max_entries);
    let mut items = Vec::with_capacity(limit);

    for i in 0..limit {
        if let Ok(entry) = archive.by_index(i) {
            items.push(ArchiveEntryInfo {
                name: entry.name().to_owned(),
                is_dir: entry.is_dir(),
                size: if entry.is_dir() { 0.0 } else { entry.size() as f64 },
            });
        }
    }
    Ok((items, total))
}

fn list_7z(path: &Path, max_entries: usize) -> Result<(Vec<ArchiveEntryInfo>, u32), String> {
    let reader = sevenz_rust::SevenZReader::open(path, sevenz_rust::Password::empty())
        .map_err(|e| format!("Invalid 7z archive: {e}"))?;
    let files = &reader.archive().files;
    let total = files.len() as u32;
    let items = files
        .iter()
        .take(max_entries)
        .map(|f| ArchiveEntryInfo {
            name: f.name().to_owned(),
            is_dir: f.is_directory(),
            size: if f.is_directory() { 0.0 } else { f.size() as f64 },
        })
        .collect();
    Ok((items, total))
}

fn list_tar<R: Read>(reader: R, max_entries: usize) -> Result<(Vec<ArchiveEntryInfo>, u32), String> {
    let mut archive = tar::Archive::new(reader);
    let entries = archive
        .entries()
        .map_err(|e| format!("Cannot read TAR entries: {e}"))?;
    let mut items = Vec::new();
    let mut total = 0u32;

    for entry_res in entries {
        let Ok(entry) = entry_res else {
            continue;
        };
        total = total.saturating_add(1);
        if items.len() < max_entries {
            let name = entry
                .path()
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_default();
            let is_dir = entry.header().entry_type().is_dir();
            let size = if is_dir {
                0.0
            } else {
                entry.size() as f64
            };
            items.push(ArchiveEntryInfo { name, is_dir, size });
        }
    }
    Ok((items, total))
}
