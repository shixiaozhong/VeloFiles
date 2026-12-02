use std::collections::hash_map::DefaultHasher;
use std::fs::{self, File};
use std::hash::{Hash, Hasher};
use std::io::{self, BufRead, BufReader, Read};
use std::path::Path;
use std::time::UNIX_EPOCH;

use flate2::read::GzDecoder;
use zip::ZipArchive;

use crate::inspect::{is_previewable_image_ext, language_for_ext, path_to_file_url};
use crate::table;
use crate::types::{ArchiveEntryInfo, FilePreviewResult, PreviewMode};

/// Returns `true` when `path` is a supported archive format (including `.3mf`) for content listing preview.
pub fn is_previewable_archive(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    lower.ends_with(".zip")
        || lower.ends_with(".3mf")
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

fn normalize_zip_path(raw: &str) -> String {
    raw.trim_start_matches('/').replace('\\', "/")
}

/// Extracts and caches an embedded thumbnail from a `.3mf` archive (`Metadata/thumbnail.png`,
/// `Metadata/plate_1.png`, etc.), returning its `file:///` URL when present.
pub fn extract_3mf_thumbnail(path: &Path) -> Option<String> {
    let lower_path = path.to_string_lossy().to_ascii_lowercase();
    if !lower_path.ends_with(".3mf") {
        return None;
    }
    let file = File::open(path).ok()?;
    let mut archive = ZipArchive::new(file).ok()?;

    let candidates = [
        "metadata/thumbnail.png",
        "metadata/plate_1.png",
        "metadata/top_1.png",
    ];
    let mut found_entry: Option<String> = None;
    for wanted in candidates {
        for i in 0..archive.len() {
            if let Ok(entry) = archive.by_index(i) {
                if normalize_zip_path(entry.name()).to_ascii_lowercase() == wanted {
                    found_entry = Some(entry.name().to_owned());
                    break;
                }
            }
        }
        if found_entry.is_some() {
            break;
        }
    }
    if found_entry.is_none() {
        for i in 0..archive.len() {
            if let Ok(entry) = archive.by_index(i) {
                let lower = normalize_zip_path(entry.name()).to_ascii_lowercase();
                if lower.ends_with(".png")
                    && (lower.contains("thumbnail") || lower.contains("plate_"))
                {
                    found_entry = Some(entry.name().to_owned());
                    break;
                }
            }
        }
    }
    let entry_name = found_entry?;

    let mtime = fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let mut hasher = DefaultHasher::new();
    path.to_string_lossy().hash(&mut hasher);
    mtime.hash(&mut hasher);
    entry_name.hash(&mut hasher);

    let cache_dir = std::env::temp_dir().join("nsh-file-preview-3mf");
    let _ = fs::create_dir_all(&cache_dir);
    let out_file = cache_dir.join(format!("{:016x}.png", hasher.finish()));

    if !out_file.is_file() {
        let mut entry = archive.by_name(&entry_name).ok()?;
        let mut bytes = Vec::new();
        entry.read_to_end(&mut bytes).ok()?;
        if bytes.is_empty() {
            return None;
        }
        fs::write(&out_file, &bytes).ok()?;
    }

    if out_file.is_file() {
        Some(path_to_file_url(&out_file.to_string_lossy()))
    } else {
        None
    }
}

/// Reads and inspects a single entry inside an archive (`.3mf`, `.zip`, `.tar.*`) for inline preview.
pub fn inspect_archive_entry(
    archive_path: &Path,
    entry_name: &str,
    max_bytes: u32,
) -> Result<FilePreviewResult, String> {
    let lower = archive_path.to_string_lossy().to_ascii_lowercase();
    let limit = (max_bytes as usize).clamp(256, 256 * 1024);

    let ext = Path::new(entry_name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();

    // Smart streaming structural summary for large `.model` XML files inside `.3mf` / `.zip`
    if ext == "model" && (lower.ends_with(".3mf") || lower.ends_with(".zip")) {
        if let Ok(Some(summary)) = try_summarize_zip_model(archive_path, entry_name, limit) {
            return Ok(summary);
        }
    }

    let (raw_bytes, total_bytes, is_dir) = if lower.ends_with(".zip") || lower.ends_with(".3mf") {
        read_zip_entry_bytes(archive_path, entry_name, limit)?
    } else if lower.ends_with(".tar") {
        let file = File::open(archive_path).map_err(|e| format!("Cannot open TAR: {e}"))?;
        read_tar_entry_bytes(BufReader::new(file), entry_name, limit)?
    } else if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") {
        let file = File::open(archive_path).map_err(|e| format!("Cannot open TAR.GZ: {e}"))?;
        read_tar_entry_bytes(GzDecoder::new(BufReader::new(file)), entry_name, limit)?
    } else {
        return Err("Inline entry inspection is supported for ZIP, 3MF, TAR, and TAR.GZ archives.".to_owned());
    };

    let empty = |mode: PreviewMode| FilePreviewResult {
        mode,
        content: String::new(),
        truncated: false,
        total_bytes,
        line_count: 0,
        language: String::new(),
        file_url: String::new(),
        pdf_page_count: 0,
        child_count: 0,
        archive_entries: Vec::new(),
        archive_total_entries: 0,
        table: None,
        model3d: None,
    };

    if is_dir {
        return Ok(empty(PreviewMode::Directory));
    }

    // Image entry inside archive (e.g. Metadata/plate_1.png inside 3MF)
    if is_previewable_image_ext(&ext) {
        // Re-read full image bytes (up to 16 MB) and cache to temp file for <Image>
        let full_bytes = if lower.ends_with(".zip") || lower.ends_with(".3mf") {
            read_zip_entry_bytes(archive_path, entry_name, 16 * 1024 * 1024)?.0
        } else {
            raw_bytes
        };
        let mut hasher = DefaultHasher::new();
        archive_path.to_string_lossy().hash(&mut hasher);
        entry_name.hash(&mut hasher);
        full_bytes.len().hash(&mut hasher);

        let cache_dir = std::env::temp_dir().join("nsh-file-preview-entries");
        let _ = fs::create_dir_all(&cache_dir);
        let out_file = cache_dir.join(format!("{:016x}.{ext}", hasher.finish()));
        if !out_file.is_file() {
            fs::write(&out_file, &full_bytes)
                .map_err(|e| format!("Cannot cache archive image: {e}"))?;
        }
        let mut res = empty(PreviewMode::Image);
        res.file_url = path_to_file_url(&out_file.to_string_lossy());
        return Ok(res);
    }

    // Binary check
    if raw_bytes.contains(&0) {
        return Ok(empty(PreviewMode::Binary));
    }

    let truncated = (total_bytes as usize) > raw_bytes.len();
    let content = String::from_utf8_lossy(&raw_bytes).into_owned();
    let line_count = if content.is_empty() {
        0
    } else {
        content.lines().count() as u32
    };

    if ext == "csv" || ext == "tsv" {
        let delim = if ext == "tsv" { '\t' } else { ',' };
        let parsed = table::parse_delimited_table(&content, delim, 200);
        let mut res = empty(PreviewMode::Table);
        res.truncated = truncated || parsed.truncated;
        res.line_count = line_count;
        res.table = Some(parsed);
        return Ok(res);
    }

    if ext == "md" || ext == "mdx" {
        let mut res = empty(PreviewMode::Markdown);
        res.content = content;
        res.truncated = truncated;
        res.line_count = line_count;
        res.language = "markdown".to_owned();
        return Ok(res);
    }

    // Infer helpful language for 3MF/XML/JSON/config files
    let lang = match ext.as_str() {
        "model" | "rels" | "xml" => "xml",
        "config" => {
            let trimmed = content.trim_start();
            if trimmed.starts_with('{') || trimmed.starts_with('[') {
                "json"
            } else if trimmed.starts_with('<') {
                "xml"
            } else {
                "ini"
            }
        }
        other => language_for_ext(other),
    };

    let mode = if !lang.is_empty() {
        PreviewMode::Code
    } else {
        PreviewMode::Text
    };
    let mut res = empty(mode);
    res.content = content;
    res.truncated = truncated;
    res.line_count = line_count;
    res.language = lang.to_owned();
    Ok(res)
}

fn try_summarize_zip_model(
    archive_path: &Path,
    entry_name: &str,
    limit: usize,
) -> Result<Option<FilePreviewResult>, String> {
    let file = File::open(archive_path).map_err(|e| format!("Cannot open archive: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("Invalid archive: {e}"))?;
    let entry = archive
        .by_name(entry_name)
        .map_err(|e| format!("Entry “{entry_name}” not found: {e}"))?;
    if entry.is_dir() || (entry.size() as usize) <= limit {
        return Ok(None);
    }

    let total_bytes = entry.size() as f64;
    let (content, total_lines) = summarize_large_model_xml(BufReader::new(entry), 15, 256 * 1024);

    Ok(Some(FilePreviewResult {
        mode: PreviewMode::Code,
        content,
        truncated: true,
        total_bytes,
        line_count: total_lines,
        language: "xml".to_owned(),
        file_url: String::new(),
        pdf_page_count: 0,
        child_count: 0,
        archive_entries: Vec::new(),
        archive_total_entries: 0,
        table: None,
        model3d: None,
    }))
}

#[derive(PartialEq, Eq)]
enum XmlBlock {
    Normal,
    Vertices,
    Triangles,
}

/// Streams a large 3MF `.model` XML file and preserves its full structural skeleton
/// (`<metadata>`, `<object>`, `<components>`, `<build>`, closing tags), while condensing
/// huge `<vertices>` and `<triangles>` lists to `sample_limit` sample elements + exact counts.
///
/// Returns `(summarized_xml, original_total_line_count)`.
pub fn summarize_large_model_xml<R: BufRead>(
    mut reader: R,
    sample_limit: usize,
    max_output_bytes: usize,
) -> (String, u32) {
    let mut out = String::with_capacity(16 * 1024);
    let mut line = String::new();
    let mut state = XmlBlock::Normal;
    let mut kept = 0usize;
    let mut skipped = 0usize;
    let mut sample_indent = String::new();
    let mut capped = false;
    let mut total_lines = 0u32;

    loop {
        line.clear();
        let n = match reader.read_line(&mut line) {
            Ok(0) | Err(_) => break,
            Ok(n) => n,
        };
        let _ = n;
        total_lines = total_lines.saturating_add(1);
        let trimmed = line.trim();

        match state {
            XmlBlock::Normal => {
                if !capped {
                    out.push_str(&line);
                    if out.len() >= max_output_bytes {
                        out.push_str("\n<!-- ... output size limit reached ... -->\n");
                        capped = true;
                    }
                }
                if trimmed.starts_with("<vertices")
                    && !trimmed.ends_with("/>")
                    && !trimmed.contains("</vertices>")
                {
                    state = XmlBlock::Vertices;
                    kept = 0;
                    skipped = 0;
                    sample_indent.clear();
                } else if trimmed.starts_with("<triangles")
                    && !trimmed.ends_with("/>")
                    && !trimmed.contains("</triangles>")
                {
                    state = XmlBlock::Triangles;
                    kept = 0;
                    skipped = 0;
                    sample_indent.clear();
                }
            }
            XmlBlock::Vertices => {
                if trimmed.contains("</vertices>") {
                    if !capped {
                        if skipped > 0 {
                            let indent = if sample_indent.is_empty() {
                                "        "
                            } else {
                                sample_indent.as_str()
                            };
                            out.push_str(&format!(
                                "{indent}<!-- ... {skipped} more <vertex> elements omitted (total {}) ... -->\n",
                                kept + skipped
                            ));
                        }
                        out.push_str(&line);
                    }
                    state = XmlBlock::Normal;
                } else if trimmed.starts_with("<vertex") {
                    if kept < sample_limit {
                        if sample_indent.is_empty() {
                            let ws_len = line.len() - line.trim_start().len();
                            sample_indent.push_str(&line[..ws_len]);
                        }
                        if !capped {
                            out.push_str(&line);
                        }
                        kept += 1;
                    } else {
                        skipped += 1;
                    }
                } else if !capped {
                    out.push_str(&line);
                }
            }
            XmlBlock::Triangles => {
                if trimmed.contains("</triangles>") {
                    if !capped {
                        if skipped > 0 {
                            let indent = if sample_indent.is_empty() {
                                "        "
                            } else {
                                sample_indent.as_str()
                            };
                            out.push_str(&format!(
                                "{indent}<!-- ... {skipped} more <triangle> elements omitted (total {}) ... -->\n",
                                kept + skipped
                            ));
                        }
                        out.push_str(&line);
                    }
                    state = XmlBlock::Normal;
                } else if trimmed.starts_with("<triangle") {
                    if kept < sample_limit {
                        if sample_indent.is_empty() {
                            let ws_len = line.len() - line.trim_start().len();
                            sample_indent.push_str(&line[..ws_len]);
                        }
                        if !capped {
                            out.push_str(&line);
                        }
                        kept += 1;
                    } else {
                        skipped += 1;
                    }
                } else if !capped {
                    out.push_str(&line);
                }
            }
        }
    }

    let cleaned = out.trim_end_matches(['\r', '\n']).to_owned();
    (cleaned, total_lines)
}

/// Extracts a single file from an archive (`.3mf`, `.zip`, `.tar`, `.tar.gz`, `.tar.bz2`,
/// `.tar.xz`, `.tar.zst`) into a temporary directory preserving its basename & extension,
/// returning the extracted file's absolute path so external apps can open it.
pub fn extract_entry_to_temp(archive_path: &Path, entry_name: &str) -> Result<String, String> {
    let lower = archive_path.to_string_lossy().to_ascii_lowercase();
    let base_name = Path::new(entry_name)
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| !n.is_empty())
        .ok_or_else(|| format!("Invalid archive entry name: “{entry_name}”"))?;

    let mtime = fs::metadata(archive_path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let mut hasher = DefaultHasher::new();
    archive_path.to_string_lossy().hash(&mut hasher);
    mtime.hash(&mut hasher);
    entry_name.hash(&mut hasher);

    let out_dir = std::env::temp_dir()
        .join("nsh-file-preview-open")
        .join(format!("{:016x}", hasher.finish()));
    fs::create_dir_all(&out_dir)
        .map_err(|e| format!("Could not create temp preview folder: {e}"))?;
    let out_file = out_dir.join(base_name);

    if lower.ends_with(".zip") || lower.ends_with(".3mf") {
        let file = File::open(archive_path).map_err(|e| format!("Cannot open archive: {e}"))?;
        let mut archive = ZipArchive::new(file).map_err(|e| format!("Invalid archive: {e}"))?;
        let mut entry = archive
            .by_name(entry_name)
            .map_err(|e| format!("Entry “{entry_name}” not found: {e}"))?;
        if entry.is_dir() {
            return Err("Cannot open a directory entry externally.".to_owned());
        }
        let mut dst = File::create(&out_file)
            .map_err(|e| format!("Could not write temp file: {e}"))?;
        io::copy(&mut entry, &mut dst)
            .map_err(|e| format!("Could not extract archive entry: {e}"))?;
    } else if lower.ends_with(".tar") {
        let file = File::open(archive_path).map_err(|e| format!("Cannot open TAR: {e}"))?;
        extract_tar_entry_to_file(BufReader::new(file), entry_name, &out_file)?;
    } else if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") {
        let file = File::open(archive_path).map_err(|e| format!("Cannot open TAR.GZ: {e}"))?;
        extract_tar_entry_to_file(GzDecoder::new(BufReader::new(file)), entry_name, &out_file)?;
    } else if lower.ends_with(".tar.bz2") || lower.ends_with(".tbz2") {
        let file = File::open(archive_path).map_err(|e| format!("Cannot open TAR.BZ2: {e}"))?;
        extract_tar_entry_to_file(
            bzip2_rs::DecoderReader::new(BufReader::new(file)),
            entry_name,
            &out_file,
        )?;
    } else if lower.ends_with(".tar.xz") || lower.ends_with(".txz") {
        let file = File::open(archive_path).map_err(|e| format!("Cannot open TAR.XZ: {e}"))?;
        let mut reader = BufReader::new(file);
        let mut decoded = Vec::new();
        lzma_rs::xz_decompress(&mut reader, &mut decoded)
            .map_err(|e| format!("Cannot decompress TAR.XZ: {e}"))?;
        extract_tar_entry_to_file(io::Cursor::new(decoded), entry_name, &out_file)?;
    } else if lower.ends_with(".tar.zst") || lower.ends_with(".tzst") {
        let file = File::open(archive_path).map_err(|e| format!("Cannot open TAR.ZST: {e}"))?;
        let decoder = ruzstd::StreamingDecoder::new(BufReader::new(file))
            .map_err(|e| format!("Cannot open ZST stream: {e}"))?;
        extract_tar_entry_to_file(decoder, entry_name, &out_file)?;
    } else {
        return Err("Opening entries directly is not supported for this archive format yet.".to_owned());
    }

    Ok(out_file.to_string_lossy().into_owned())
}

fn extract_tar_entry_to_file<R: Read>(
    reader: R,
    entry_name: &str,
    out_file: &Path,
) -> Result<(), String> {
    let mut archive = tar::Archive::new(reader);
    let entries = archive
        .entries()
        .map_err(|e| format!("Cannot read TAR entries: {e}"))?;
    for entry_res in entries {
        let Ok(mut entry) = entry_res else {
            continue;
        };
        let name = entry
            .path()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default();
        if name == entry_name {
            if entry.header().entry_type().is_dir() {
                return Err("Cannot open a directory entry externally.".to_owned());
            }
            let mut dst = File::create(out_file)
                .map_err(|e| format!("Could not write temp file: {e}"))?;
            io::copy(&mut entry, &mut dst)
                .map_err(|e| format!("Could not extract TAR entry: {e}"))?;
            return Ok(());
        }
    }
    Err(format!("Entry “{entry_name}” not found in TAR archive."))
}

fn read_zip_entry_bytes(
    archive_path: &Path,
    entry_name: &str,
    limit: usize,
) -> Result<(Vec<u8>, f64, bool), String> {
    let file = File::open(archive_path).map_err(|e| format!("Cannot open archive: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("Invalid archive: {e}"))?;
    let entry = archive
        .by_name(entry_name)
        .map_err(|e| format!("Entry “{entry_name}” not found: {e}"))?;
    if entry.is_dir() {
        return Ok((Vec::new(), 0.0, true));
    }
    let total = entry.size() as f64;
    let mut buf = Vec::with_capacity((entry.size() as usize).min(limit));
    entry
        .take(limit as u64)
        .read_to_end(&mut buf)
        .map_err(|e| format!("Failed reading archive entry: {e}"))?;
    Ok((buf, total, false))
}

fn read_tar_entry_bytes<R: Read>(
    reader: R,
    entry_name: &str,
    limit: usize,
) -> Result<(Vec<u8>, f64, bool), String> {
    let mut archive = tar::Archive::new(reader);
    let entries = archive
        .entries()
        .map_err(|e| format!("Cannot read TAR entries: {e}"))?;
    for entry_res in entries {
        let Ok(entry) = entry_res else {
            continue;
        };
        let name = entry
            .path()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default();
        if name == entry_name {
            if entry.header().entry_type().is_dir() {
                return Ok((Vec::new(), 0.0, true));
            }
            let total = entry.size() as f64;
            let mut buf = Vec::with_capacity((entry.size() as usize).min(limit));
            entry
                .take(limit as u64)
                .read_to_end(&mut buf)
                .map_err(|e| format!("Failed reading TAR entry: {e}"))?;
            return Ok((buf, total, false));
        }
    }
    Err(format!("Entry “{entry_name}” not found in TAR archive."))
}

/// Lists up to `max_entries` inside an archive along with the total entry count.
pub fn list_archive_entries(
    path: &Path,
    max_entries: usize,
) -> Result<(Vec<ArchiveEntryInfo>, u32), String> {
    let lower = path.to_string_lossy().to_ascii_lowercase();
    if lower.ends_with(".zip") || lower.ends_with(".3mf") {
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
