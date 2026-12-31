use std::fs;
use std::io::Read;
use std::path::Path;

use crate::markdown;
use crate::pdf;
use crate::svg;
use crate::table;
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

/// Returns `true` when `ext` is a video format handled by NSH `<Video>`.
pub fn is_previewable_video_ext(ext: &str) -> bool {
    let clean = ext.trim_start_matches('.').to_ascii_lowercase();
    matches!(
        clean.as_str(),
        "mp4" | "mkv" | "mov" | "avi" | "webm" | "wmv" | "m4v"
    )
}

/// Returns `true` when `ext` is an audio format handled by NSH `AudioPlayer`.
pub fn is_previewable_audio_ext(ext: &str) -> bool {
    let clean = ext.trim_start_matches('.').to_ascii_lowercase();
    matches!(
        clean.as_str(),
        "mp3" | "wav" | "flac" | "aac" | "m4a" | "ogg" | "opus" | "wma"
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

/// Returns `true` for extensions that should skip UTF-8 text decoding and go directly to Hex view.
fn is_known_binary_ext(ext: &str) -> bool {
    matches!(
        ext,
        "zip"
            | "7z"
            | "3mf"
            | "tar"
            | "tgz"
            | "bz2"
            | "tbz2"
            | "xz"
            | "txz"
            | "zst"
            | "tzst"
            | "rar"
            | "gz"
            | "stl"
            | "glb"
            | "obj"
            | "gltf"
            | "mp3"
            | "wav"
            | "flac"
            | "aac"
            | "m4a"
            | "ogg"
            | "opus"
            | "wma"
            | "mp4"
            | "mkv"
            | "mov"
            | "avi"
            | "webm"
            | "wmv"
            | "m4v"
            | "exe"
            | "msi"
            | "dll"
            | "so"
            | "dylib"
            | "app"
            | "bin"
            | "deb"
            | "rpm"
            | "pdf"
            | "doc"
            | "docx"
            | "xls"
            | "xlsx"
            | "ppt"
            | "pptx"
            | "ttf"
            | "otf"
            | "woff"
            | "woff2"
    )
}

/// Use the same file path conversion as NSH's native url.pathToFileURL.
pub fn path_to_file_url(path: &str) -> String {
    url::Url::from_file_path(path)
        .map(String::from)
        .unwrap_or_default()
}

fn empty_result(mode: PreviewMode, total_bytes: f64) -> FilePreviewResult {
    FilePreviewResult {
        mode,
        content: String::new(),
        truncated: false,
        total_bytes,
        line_count: 0,
        language: String::new(),
        file_url: String::new(),
        svg_width: 0,
        svg_height: 0,
        pdf_page_count: 0,
        child_count: 0,
        table: None,
        kv_title: String::new(),
        kv_items: None,
        model3d: None,
    }
}

/// Reads up to `max_bytes` of a file as UTF-8 text, detecting binary data via NUL bytes.
pub fn read_text(path: &str, max_bytes: u32) -> Result<TextPreview, String> {
    read_text_limited(path, (max_bytes as usize).clamp(256, 256 * 1024))
}

fn read_text_limited(path: &str, limit: usize) -> Result<TextPreview, String> {
    let target = Path::new(path);
    let meta = fs::metadata(target).map_err(|e| format!("Cannot read file: {e}"))?;
    if meta.is_dir() {
        return Err("Path is a directory".to_owned());
    }
    let total_bytes = meta.len() as f64;
    let file = fs::File::open(target).map_err(|e| format!("Cannot open file: {e}"))?;
    let mut buf = Vec::with_capacity((meta.len() as usize).min(limit));
    file.take(limit as u64 + 1)
        .read_to_end(&mut buf)
        .map_err(|e| format!("Read failed: {e}"))?;
    let truncated = buf.len() > limit;
    let slice = &buf[..buf.len().min(limit)];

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
pub fn inspect(
    path: &str,
    max_bytes: u32,
    table_max_rows: Option<u32>,
) -> Result<FilePreviewResult, String> {
    let target = Path::new(path);
    let meta = fs::metadata(target).map_err(|e| format!("Cannot inspect \"{path}\": {e}"))?;

    if meta.is_dir() {
        let child_count = fs::read_dir(target)
            .map(|iter| iter.flatten().count() as u32)
            .unwrap_or(0);
        let mut res = empty_result(PreviewMode::Directory, 0.0);
        res.child_count = child_count;
        return Ok(res);
    }

    let total_bytes = meta.len() as f64;
    let ext = target
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();

    // 1. Raster images
    if is_previewable_image_ext(&ext) {
        let mut res = empty_result(PreviewMode::Image, total_bytes);
        res.file_url = path_to_file_url(path);
        return Ok(res);
    }

    // 1.5. SVG vector images (rasterize via resvg while keeping XML source for toggle/fallback)
    if ext == "svg"
        && let Ok(rendered) = svg::render_svg_file(target, 1600)
    {
        let text = read_text(path, max_bytes).ok();
        let mut res = empty_result(PreviewMode::Svg, total_bytes);
        res.file_url = rendered.image_url;
        res.svg_width = rendered.width;
        res.svg_height = rendered.height;
        res.language = "xml".to_owned();
        if let Some(t) = text
            && !t.is_binary
        {
            res.content = t.content;
            res.truncated = t.truncated;
            res.line_count = t.line_count;
        }
        return Ok(res);
    }

    // 1a. Native video & audio media
    if is_previewable_video_ext(&ext) {
        let mut res = empty_result(PreviewMode::Video, total_bytes);
        res.file_url = path_to_file_url(path);
        return Ok(res);
    }
    if is_previewable_audio_ext(&ext) {
        let mut res = empty_result(PreviewMode::Audio, total_bytes);
        res.file_url = path_to_file_url(path);
        return Ok(res);
    }

    // 1b. PDF documents (render page 1 via Windows WinRT PdfDocument)
    if ext == "pdf" {
        if let Ok(page) = pdf::render_pdf_page(target, 0, 1200) {
            let mut res = empty_result(PreviewMode::Pdf, total_bytes);
            res.file_url = page.image_url;
            res.pdf_page_count = page.page_count;
            return Ok(res);
        }
        return Ok(empty_result(PreviewMode::Binary, total_bytes));
    }

    // 2. Known binary / 3D model files (3D geometry is handled by optional preview workers) -> clean summary card
    if is_known_binary_ext(&ext) {
        return Ok(empty_result(PreviewMode::Binary, total_bytes));
    }

    // 4. Text-based inspection
    let delimiter = table::delimiter(&ext);
    let text = if delimiter.is_some() {
        read_text_limited(path, table::read_limit(max_bytes))?
    } else {
        read_text(path, max_bytes)?
    };
    if text.is_binary {
        return Ok(empty_result(PreviewMode::Binary, total_bytes));
    }

    // 5. CSV / TSV structured table preview
    if let Some(delimiter) = delimiter {
        let parsed =
            table::parse_delimited_table(&text.content, delimiter, table_max_rows, text.truncated);
        let mut res = empty_result(PreviewMode::Table, total_bytes);
        res.truncated = text.truncated || parsed.truncated;
        res.line_count = text.line_count;
        res.table = Some(parsed);
        return Ok(res);
    }

    // 6. Markdown with local relative image resolution
    if ext == "md" || ext == "mdx" {
        let resolved = markdown::resolve_relative_images(&text.content, target);
        let mut res = empty_result(PreviewMode::Markdown, text.total_bytes);
        res.content = resolved;
        res.truncated = text.truncated;
        res.line_count = text.line_count;
        res.language = "markdown".to_owned();
        return Ok(res);
    }

    // 7. Code or plain text
    let lang = language_for_ext(&ext);
    let mode = if !lang.is_empty() {
        PreviewMode::Code
    } else {
        PreviewMode::Text
    };
    let mut res = empty_result(mode, text.total_bytes);
    res.content = text.content;
    res.truncated = text.truncated;
    res.line_count = text.line_count;
    res.language = lang.to_owned();
    Ok(res)
}
