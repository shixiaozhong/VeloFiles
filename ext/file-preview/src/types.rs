use nsh_core::prelude::*;

use crate::model3d::Model3dPreview;

/// High-level rendering mode for a previewed file system entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum PreviewMode {
    /// Previewable raster image (png, jpg, jpeg, gif, webp, bmp, ico).
    Image,
    /// Native video playback preview (.mp4, .mkv, .mov, .avi, .webm, .wmv, .m4v).
    Video,
    /// Native audio playback preview (.mp3, .wav, .flac, .aac, .m4a, .ogg, .opus, .wma).
    Audio,
    /// Rendered PDF document preview (page-by-page).
    Pdf,
    /// Interactive 3D model preview (.stl, .obj, .3mf, .glb, .gltf).
    Model3d,
    /// Markdown document (.md, .mdx) with resolved local relative image URLs.
    Markdown,
    /// Source code or structured config file.
    Code,
    /// Plain text file.
    Text,
    /// Delimited table (.csv, .tsv).
    Table,
    /// Archive contents listing (.zip, .7z, .tar, .tar.gz, .tar.bz2, .tar.xz, .tar.zst).
    Archive,
    /// Unsupported or binary file summary.
    Binary,
    /// Directory summary.
    Directory,
}

/// A single entry inside a previewed archive.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ArchiveEntryInfo {
    /// Relative path inside the archive.
    pub name: String,
    /// Whether this entry is a directory.
    pub is_dir: bool,
    /// Uncompressed size in bytes (0 for directories).
    pub size: f64,
}

/// Parsed tabular preview for `.csv` / `.tsv` files.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct TablePreview {
    /// Column headers (first row).
    pub headers: Vec<String>,
    /// Data rows (capped for fast rendering).
    pub rows: Vec<Vec<String>>,
    /// Total number of data rows in the read buffer.
    pub total_rows: u32,
    /// Whether rows or columns were truncated.
    pub truncated: bool,
}

/// Lightweight text preview result (used by the inline Details pane).
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct TextPreview {
    /// Preview text content (empty when binary).
    pub content: String,
    /// Whether the file was truncated to the requested byte limit.
    pub truncated: bool,
    /// Whether the file appears to contain binary data.
    pub is_binary: bool,
    /// Total file size in bytes.
    pub total_bytes: f64,
    /// Number of lines in `content` (0 when empty or binary).
    pub line_count: u32,
}

/// Rich inspection payload returned for Quick Look and preview surfaces.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct FilePreviewResult {
    /// Selected preview rendering mode.
    pub mode: PreviewMode,
    /// Text content for `Markdown`, `Code`, `Text`, or `Hex` modes (empty otherwise).
    pub content: String,
    /// Whether `content` was truncated to `max_bytes`.
    pub truncated: bool,
    /// Total file size in bytes (0 for directories).
    pub total_bytes: f64,
    /// Number of lines in `content` (0 for non-text modes).
    pub line_count: u32,
    /// Language hint for `Code` / `Markdown` (e.g. `"rust"`, `"typescript"`, `"json"`), empty otherwise.
    pub language: String,
    /// Local `file://` URL for `Image` or `Pdf` (page 1) mode (empty otherwise).
    pub file_url: String,
    /// Total page count for `Pdf` mode (0 otherwise).
    pub pdf_page_count: u32,
    /// Direct entry count for `Directory` mode (0 otherwise).
    pub child_count: u32,
    /// Listed entries for `Archive` mode (empty otherwise).
    pub archive_entries: Vec<ArchiveEntryInfo>,
    /// Total entry count inside the archive (may exceed `archive_entries.len()`).
    pub archive_total_entries: u32,
    /// Parsed table data for `Table` mode (`null` otherwise).
    pub table: Option<TablePreview>,
    /// Parsed 3D geometry & metadata for `Model3d` mode (`null` otherwise).
    pub model3d: Option<Model3dPreview>,
}
