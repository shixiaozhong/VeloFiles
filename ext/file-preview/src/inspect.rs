use std::fs;
use std::io::Read;
use std::path::Path;

use crate::types::{FilePreviewResult, PreviewMode, TextPreview};

/// Returns `true` when `ext` (case-insensitive, with or without leading dot) is a raster image
/// supported directly by NSH's `<Image>` renderer.
pub fn is_previewable_image_ext(ext: &str) -> bool {
    let clean = ext.trim_start_matches('.').to_ascii_lowercase();
    matches!(
        clean.as_str(),
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "ico"
    )
}

/// Maps a lowercase extension to a human-readable code/markup language identifier.
pub fn language_for_ext(ext: &str) -> &'static str {
    match ext {
        "rs" => "rust",
        "ts" => "typescript",
        "tsx" => "tsx",
        "js" | "mjs" | "cjs" => "javascript",
        "jsx" => "jsx",
        "py" => "python",
        "go" => "go",
        "c" | "h" => "c",
        "cc" | "cpp" | "hpp" => "cpp",
        "java" => "java",
        "cs" => "csharp",
        "swift" => "swift",
        "kt" => "kotlin",
        "rb" => "ruby",
        "php" => "php",
        "json" => "json",
        "toml" => "toml",
        "yaml" | "yml" => "yaml",
        "xml" | "svg" => "xml",
        "html" | "htm" => "html",
        "css" => "css",
        "scss" => "scss",
        "sql" => "sql",
        "sh" | "bash" | "zsh" => "shell",
        "ps1" => "powershell",
        "bat" | "cmd" => "batch",
        "ini" | "cfg" | "conf" | "env" => "ini",
        "md" | "mdx" => "markdown",
        _ => "",
    }
}

/// Returns `true` for extensions that should skip text decoding and render directly as binary.
fn is_known_binary_ext(ext: &str) -> bool {
    matches!(
        ext,
        "zip" | "tar" | "gz" | "tgz" | "bz2" | "xz" | "7z" | "rar" | "zst"
            | "mp3" | "wav" | "flac" | "aac" | "m4a" | "ogg" | "opus"
            | "mp4" | "mkv" | "mov" | "avi" | "webm" | "wmv" | "m4v"
            | "exe" | "msi" | "dll" | "so" | "dylib" | "app" | "bin" | "deb" | "rpm"
            | "pdf" | "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx"
            | "ttf" | "otf" | "woff" | "woff2"
    )
}

/// Converts a local filesystem path into a properly encoded `file://` URL.
pub fn path_to_file_url(path: &str) -> String {
    let normalized = path.replace('\\', "/");
    let encoded: String = normalized
        .split('/')
        .map(encode_uri_segment)
        .collect::<Vec<_>>()
        .join("/");
    if encoded.starts_with('/') {
        format!("file://{encoded}")
    } else {
        format!("file:///{encoded}")
    }
}

fn encode_uri_segment(seg: &str) -> String {
    // Preserve Windows drive letters like `C:` unencoded.
    if seg.len() == 2 && seg.as_bytes()[0].is_ascii_alphabetic() && seg.as_bytes()[1] == b':' {
        return seg.to_owned();
    }
    let mut out = String::with_capacity(seg.len());
    for byte in seg.bytes() {
        let safe = byte.is_ascii_alphanumeric()
            || matches!(byte, b'-' | b'_' | b'.' | b'~' | b'!' | b'\'' | b'(' | b')' | b'*');
        if safe {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// Reads up to `max_bytes` of a file as UTF-8 text, detecting binary data via NUL bytes.
pub fn read_text(path: &str, max_bytes: u32) -> Result<TextPreview, String> {
    let target = Path::new(path);
    let meta = fs::metadata(target).map_err(|e| format!("Cannot read file: {e}"))?;
    if meta.is_dir() {
        return Err("Path is a directory".to_owned());
    }
    let total_bytes = meta.len() as f64;
    let limit = (max_bytes as usize).clamp(256, 256 * 1024);

    let mut file = fs::File::open(target).map_err(|e| format!("Cannot open file: {e}"))?;
    let mut buf = vec![0u8; limit + 1];
    let n = file.read(&mut buf).map_err(|e| format!("Read failed: {e}"))?;
    let truncated = n > limit;
    let slice = &buf[..n.min(limit)];

    if slice.contains(&0) {
        return Ok(TextPreview {
            content: String::new(),
            truncated: false,
            is_binary: true,
            total_bytes,
            line_count: 0,
        });
    }

    let content = String::from_utf8_lossy(slice).into_owned();
    let line_count = if content.is_empty() {
        0
    } else {
        content.lines().count() as u32
    };

    Ok(TextPreview {
        content,
        truncated,
        is_binary: false,
        total_bytes,
        line_count,
    })
}

/// Inspects `path` and returns the appropriate preview payload for Quick Look / preview panes.
pub fn inspect(path: &str, max_bytes: u32) -> Result<FilePreviewResult, String> {
    let target = Path::new(path);
    let meta = fs::metadata(target).map_err(|e| format!("Cannot inspect \"{path}\": {e}"))?;

    if meta.is_dir() {
        let child_count = fs::read_dir(target)
            .map(|iter| iter.flatten().count() as u32)
            .unwrap_or(0);
        return Ok(FilePreviewResult {
            mode: PreviewMode::Directory,
            content: String::new(),
            truncated: false,
            total_bytes: 0.0,
            line_count: 0,
            language: String::new(),
            file_url: String::new(),
            child_count,
        });
    }

    let total_bytes = meta.len() as f64;
    let ext = target
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();

    if is_previewable_image_ext(&ext) {
        return Ok(FilePreviewResult {
            mode: PreviewMode::Image,
            content: String::new(),
            truncated: false,
            total_bytes,
            line_count: 0,
            language: String::new(),
            file_url: path_to_file_url(path),
            child_count: 0,
        });
    }

    if is_known_binary_ext(&ext) {
        return Ok(FilePreviewResult {
            mode: PreviewMode::Binary,
            content: String::new(),
            truncated: false,
            total_bytes,
            line_count: 0,
            language: String::new(),
            file_url: String::new(),
            child_count: 0,
        });
    }

    let text = read_text(path, max_bytes)?;
    if text.is_binary {
        return Ok(FilePreviewResult {
            mode: PreviewMode::Binary,
            content: String::new(),
            truncated: false,
            total_bytes,
            line_count: 0,
            language: String::new(),
            file_url: String::new(),
            child_count: 0,
        });
    }

    let lang = language_for_ext(&ext);
    let mode = if ext == "md" || ext == "mdx" {
        PreviewMode::Markdown
    } else if !lang.is_empty() {
        PreviewMode::Code
    } else {
        PreviewMode::Text
    };

    Ok(FilePreviewResult {
        mode,
        content: text.content,
        truncated: text.truncated,
        total_bytes: text.total_bytes,
        line_count: text.line_count,
        language: lang.to_owned(),
        file_url: String::new(),
        child_count: 0,
    })
}
