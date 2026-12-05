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
use crate::types::{FilePreviewResult, PreviewMode, ThreeMfSummary};

fn normalize_zip_path(raw: &str) -> String {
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

fn read_archive_entry_bytes(
    archive_path: &Path,
    entry_name: &str,
    limit: usize,
) -> Result<(Vec<u8>, f64, bool), String> {
    let lower = archive_path.to_string_lossy().to_ascii_lowercase();
    if lower.ends_with(".zip") || lower.ends_with(".3mf") {
        read_zip_entry_bytes(archive_path, entry_name, limit)
    } else if lower.ends_with(".7z") {
        read_7z_entry_bytes(archive_path, entry_name, limit)
    } else if lower.ends_with(".tar") {
        let file = File::open(archive_path).map_err(|e| format!("Cannot open TAR: {e}"))?;
        read_tar_entry_bytes(BufReader::new(file), entry_name, limit)
    } else if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") {
        let file = File::open(archive_path).map_err(|e| format!("Cannot open TAR.GZ: {e}"))?;
        read_tar_entry_bytes(GzDecoder::new(BufReader::new(file)), entry_name, limit)
    } else if lower.ends_with(".tar.bz2") || lower.ends_with(".tbz2") {
        let file = File::open(archive_path).map_err(|e| format!("Cannot open TAR.BZ2: {e}"))?;
        read_tar_entry_bytes(
            bzip2_rs::DecoderReader::new(BufReader::new(file)),
            entry_name,
            limit,
        )
    } else if lower.ends_with(".tar.xz") || lower.ends_with(".txz") {
        let file = File::open(archive_path).map_err(|e| format!("Cannot open TAR.XZ: {e}"))?;
        let mut reader = BufReader::new(file);
        let mut decoded = Vec::new();
        lzma_rs::xz_decompress(&mut reader, &mut decoded)
            .map_err(|e| format!("Cannot decompress TAR.XZ: {e}"))?;
        read_tar_entry_bytes(io::Cursor::new(decoded), entry_name, limit)
    } else if lower.ends_with(".tar.zst") || lower.ends_with(".tzst") {
        let file = File::open(archive_path).map_err(|e| format!("Cannot open TAR.ZST: {e}"))?;
        let decoder = ruzstd::StreamingDecoder::new(BufReader::new(file))
            .map_err(|e| format!("Cannot open ZST stream: {e}"))?;
        read_tar_entry_bytes(decoder, entry_name, limit)
    } else if lower.ends_with(".rar") {
        read_rar_entry_bytes(archive_path, entry_name, limit)
    } else {
        Err(
            "Inline entry inspection is supported for ZIP, 3MF, 7z, TAR.*, and RAR archives."
                .to_owned(),
        )
    }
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

    let (raw_bytes, total_bytes, is_dir) = read_archive_entry_bytes(archive_path, entry_name, limit)?;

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
        table: None,
        model3d: None,
    };

    if is_dir {
        return Ok(empty(PreviewMode::Directory));
    }

    // Image entry inside archive (e.g. Metadata/plate_1.png inside 3MF)
    if is_previewable_image_ext(&ext) {
        // Re-read full image bytes (up to 16 MB) and cache to temp file for <Image>
        let full_bytes = if (total_bytes as usize) <= raw_bytes.len() {
            raw_bytes
        } else {
            read_archive_entry_bytes(archive_path, entry_name, 16 * 1024 * 1024)?.0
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
    } else if lower.ends_with(".7z") {
        extract_7z_entry_to_file(archive_path, entry_name, &out_file)?;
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
    } else if lower.ends_with(".rar") {
        extract_rar_entry_to_file(archive_path, entry_name, &out_file)?;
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
    let target = normalize_zip_path(entry_name);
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
        if normalize_zip_path(&name) == target {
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

fn find_rar_member_name(archive_path: &Path, entry_name: &str) -> Result<(String, bool), String> {
    use std::process::{Command, Stdio};

    let target = normalize_zip_path(entry_name);
    let mut cmd = Command::new("tar");
    cmd.arg("-tf")
        .arg(archive_path)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let output = cmd
        .output()
        .map_err(|e| format!("Cannot invoke system tar for RAR preview: {e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Cannot inspect RAR archive: {}", stderr.trim()));
    }
    let list = String::from_utf8_lossy(&output.stdout);
    for line in list.lines() {
        let raw = line.trim_end_matches('\r');
        if normalize_zip_path(raw) == target {
            return Ok((raw.to_owned(), raw.ends_with('/')));
        }
    }
    Err(format!("Entry “{entry_name}” not found in RAR archive."))
}

fn read_rar_entry_bytes(
    archive_path: &Path,
    entry_name: &str,
    limit: usize,
) -> Result<(Vec<u8>, f64, bool), String> {
    use std::process::{Command, Stdio};

    let (raw_member, is_dir) = find_rar_member_name(archive_path, entry_name)?;
    if is_dir {
        return Ok((Vec::new(), 0.0, true));
    }

    let mut cmd = Command::new("tar");
    cmd.arg("-xOf")
        .arg(archive_path)
        .arg(&raw_member)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Cannot invoke system tar for RAR preview: {e}"))?;
    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Could not capture RAR entry stream.".to_owned())?;

    let mut buf = Vec::with_capacity(limit.min(64 * 1024));
    let mut extra = [0u8; 1];
    stdout
        .by_ref()
        .take(limit as u64)
        .read_to_end(&mut buf)
        .map_err(|e| format!("Failed reading RAR entry: {e}"))?;
    let has_more = stdout.read(&mut extra).unwrap_or(0) > 0;
    drop(stdout);
    if has_more {
        let _ = child.kill();
    }
    let status = child.wait();
    if !has_more
        && let Ok(s) = status
        && !s.success()
    {
        let mut err_buf = String::new();
        if let Some(mut stderr) = child.stderr.take() {
            let _ = stderr.read_to_string(&mut err_buf);
        }
        return Err(format!("Failed extracting RAR entry: {}", err_buf.trim()));
    }
    let total = if has_more {
        (buf.len() + 1) as f64
    } else {
        buf.len() as f64
    };
    Ok((buf, total, false))
}

fn extract_rar_entry_to_file(
    archive_path: &Path,
    entry_name: &str,
    out_file: &Path,
) -> Result<(), String> {
    use std::process::{Command, Stdio};

    let (raw_member, is_dir) = find_rar_member_name(archive_path, entry_name)?;
    if is_dir {
        return Err("Cannot open a directory entry externally.".to_owned());
    }
    let mut cmd = Command::new("tar");
    cmd.arg("-xOf")
        .arg(archive_path)
        .arg(&raw_member)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let output = cmd
        .output()
        .map_err(|e| format!("Cannot invoke system tar for RAR extraction: {e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Could not extract RAR entry: {}", stderr.trim()));
    }
    fs::write(out_file, &output.stdout)
        .map_err(|e| format!("Could not write temp file: {e}"))?;
    Ok(())
}

fn read_zip_entry_bytes(
    archive_path: &Path,
    entry_name: &str,
    limit: usize,
) -> Result<(Vec<u8>, f64, bool), String> {
    let file = File::open(archive_path).map_err(|e| format!("Cannot open archive: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("Invalid archive: {e}"))?;
    let target = normalize_zip_path(entry_name);
    let mut matched_idx = None;
    for i in 0..archive.len() {
        if let Ok(e) = archive.by_index(i)
            && normalize_zip_path(e.name()) == target
        {
            matched_idx = Some(i);
            break;
        }
    }
    let entry = match matched_idx {
        Some(idx) => archive
            .by_index(idx)
            .map_err(|e| format!("Entry “{entry_name}” not found: {e}"))?,
        None => archive
            .by_name(entry_name)
            .map_err(|e| format!("Entry “{entry_name}” not found: {e}"))?,
    };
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
    let target = normalize_zip_path(entry_name);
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
        if normalize_zip_path(&name) == target {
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

fn read_7z_entry_bytes(
    archive_path: &Path,
    entry_name: &str,
    limit: usize,
) -> Result<(Vec<u8>, f64, bool), String> {
    let target = normalize_zip_path(entry_name);
    let mut reader = sevenz_rust::SevenZReader::open(archive_path, sevenz_rust::Password::empty())
        .map_err(|e| format!("Cannot open 7z archive: {e}"))?;
    let mut matched: Option<(Vec<u8>, f64, bool)> = None;
    let mut read_err: Option<String> = None;

    let res = reader.for_each_entries(|entry, entry_reader| {
        if normalize_zip_path(entry.name()) != target {
            return Ok(true);
        }
        if entry.is_directory() {
            matched = Some((Vec::new(), 0.0, true));
            return Ok(false);
        }
        let total = entry.size() as f64;
        let mut buf = Vec::with_capacity((entry.size() as usize).min(limit));
        if let Err(e) = entry_reader.take(limit as u64).read_to_end(&mut buf) {
            read_err = Some(format!("Failed reading 7z entry: {e}"));
            return Ok(false);
        }
        matched = Some((buf, total, false));
        Ok(false)
    });

    if let Some(err) = read_err {
        return Err(err);
    }
    res.map_err(|e| format!("Failed reading 7z archive: {e}"))?;
    matched.ok_or_else(|| format!("Entry “{entry_name}” not found in 7z archive."))
}

fn extract_7z_entry_to_file(
    archive_path: &Path,
    entry_name: &str,
    out_file: &Path,
) -> Result<(), String> {
    let target = normalize_zip_path(entry_name);
    let mut reader = sevenz_rust::SevenZReader::open(archive_path, sevenz_rust::Password::empty())
        .map_err(|e| format!("Cannot open 7z archive: {e}"))?;
    let mut found = false;
    let mut op_err: Option<String> = None;

    let res = reader.for_each_entries(|entry, entry_reader| {
        if normalize_zip_path(entry.name()) != target {
            return Ok(true);
        }
        if entry.is_directory() {
            op_err = Some("Cannot open a directory entry externally.".to_owned());
            return Ok(false);
        }
        let mut dst = match File::create(out_file) {
            Ok(f) => f,
            Err(e) => {
                op_err = Some(format!("Could not write temp file: {e}"));
                return Ok(false);
            }
        };
        if let Err(e) = io::copy(entry_reader, &mut dst) {
            op_err = Some(format!("Could not extract 7z entry: {e}"));
            return Ok(false);
        }
        found = true;
        Ok(false)
    });

    if let Some(err) = op_err {
        return Err(err);
    }
    res.map_err(|e| format!("Failed extracting 7z archive: {e}"))?;
    if !found {
        return Err(format!("Entry “{entry_name}” not found in 7z archive."));
    }
    Ok(())
}

fn parse_3mf_xml_metadata(xml: &str) -> (String, String, String) {
    let extract_tag = |wanted_name: &str| -> String {
        let lower_xml = xml.to_ascii_lowercase();
        let needle_dq = format!("name=\"{}\"", wanted_name.to_ascii_lowercase());
        let needle_sq = format!("name='{}'", wanted_name.to_ascii_lowercase());
        let pos = lower_xml.find(&needle_dq).or_else(|| lower_xml.find(&needle_sq));
        let Some(idx) = pos else {
            return String::new();
        };
        let Some(gt_rel) = xml[idx..].find('>') else {
            return String::new();
        };
        let content_start = idx + gt_rel + 1;
        let Some(end_rel) = lower_xml[content_start..].find("</metadata>") else {
            return String::new();
        };
        xml[content_start..content_start + end_rel].trim().to_owned()
    };

    (
        extract_tag("Title"),
        extract_tag("Designer"),
        extract_tag("Application"),
    )
}

/// Inspects a `.3mf` package and extracts embedded thumbnail, slicer/model metadata, and structure stats.
pub fn inspect_3mf_summary(path: &Path) -> Result<ThreeMfSummary, String> {
    let lower_path = path.to_string_lossy().to_ascii_lowercase();
    if !lower_path.ends_with(".3mf") {
        return Err("Summary inspection is only supported for .3mf files.".to_owned());
    }
    let file = File::open(path).map_err(|e| format!("Cannot open 3MF archive: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("Invalid 3MF archive: {e}"))?;

    let mut model_count = 0u32;
    let mut gcode_count = 0u32;
    let mut image_count = 0u32;
    let total_entries = archive.len() as u32;
    let mut total_uncompressed_bytes = 0.0f64;
    let mut has_models_dir = false;
    let mut has_metadata_dir = false;
    let mut model_xml_entry: Option<String> = None;
    let mut slice_config_entry: Option<String> = None;

    for i in 0..archive.len() {
        if let Ok(entry) = archive.by_index(i) {
            let norm = normalize_zip_path(entry.name());
            let lower = norm.to_ascii_lowercase();
            if lower == "3d" || lower.starts_with("3d/") {
                has_models_dir = true;
            }
            if lower == "metadata" || lower.starts_with("metadata/") {
                has_metadata_dir = true;
            }
            if !entry.is_dir() {
                total_uncompressed_bytes += entry.size() as f64;
                if lower.ends_with(".model") {
                    model_count = model_count.saturating_add(1);
                    if model_xml_entry.is_none() || lower == "3d/3dmodel.model" {
                        model_xml_entry = Some(entry.name().to_owned());
                    }
                } else if lower.ends_with(".gcode") {
                    gcode_count = gcode_count.saturating_add(1);
                } else if is_previewable_image_ext(
                    Path::new(&lower)
                        .extension()
                        .and_then(|e| e.to_str())
                        .unwrap_or_default(),
                ) {
                    image_count = image_count.saturating_add(1);
                }
                if lower == "metadata/slice_info.config" {
                    slice_config_entry = Some(entry.name().to_owned());
                }
            }
        }
    }

    let (mut title, mut designer, mut application) = (String::new(), String::new(), String::new());
    if let Some(model_name) = model_xml_entry
        && let Ok(entry) = archive.by_name(&model_name)
    {
        let mut header_bytes = Vec::new();
        let _ = entry.take(64 * 1024).read_to_end(&mut header_bytes);
        let raw_header = String::from_utf8_lossy(&header_bytes);
        let lower_header = raw_header.to_ascii_lowercase();
        let cutoff = lower_header
            .find("<resources")
            .or_else(|| lower_header.find("<mesh"))
            .unwrap_or(raw_header.len());
        (title, designer, application) = parse_3mf_xml_metadata(&raw_header[..cutoff]);
    }

    if application.is_empty()
        && let Some(cfg_name) = slice_config_entry
        && let Ok(entry) = archive.by_name(&cfg_name)
    {
        let mut cfg_bytes = Vec::new();
        let _ = entry.take(16 * 1024).read_to_end(&mut cfg_bytes);
        let cfg_text = String::from_utf8_lossy(&cfg_bytes);
        for line in cfg_text.lines().take(40) {
            let trimmed = line.trim();
            if trimmed.contains("BambuStudio") {
                application = "Bambu Studio".to_owned();
                break;
            } else if trimmed.contains("OrcaSlicer") {
                application = "OrcaSlicer".to_owned();
                break;
            } else if trimmed.contains("PrusaSlicer") {
                application = "PrusaSlicer".to_owned();
                break;
            }
        }
    }

    drop(archive);
    let thumbnail_url = extract_3mf_thumbnail(path).unwrap_or_default();

    Ok(ThreeMfSummary {
        title,
        designer,
        application,
        thumbnail_url,
        model_count,
        gcode_count,
        image_count,
        total_entries,
        total_uncompressed_bytes,
        has_models_dir,
        has_metadata_dir,
    })
}
