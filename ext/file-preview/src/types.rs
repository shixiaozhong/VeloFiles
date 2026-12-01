use nsh_core::prelude::*;

/// High-level rendering mode for a previewed file system entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum PreviewMode {
    /// Previewable raster image (png, jpg, jpeg, gif, webp, bmp, ico).
    Image,
    /// Markdown document (.md, .mdx).
    Markdown,
    /// Source code or structured config file.
    Code,
    /// Plain text file.
    Text,
    /// Binary or unsupported media/archive/executable file.
    Binary,
    /// Directory summary.
    Directory,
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
    /// Text content for `Markdown`, `Code`, or `Text` modes (empty otherwise).
    pub content: String,
    /// Whether `content` was truncated to `max_bytes`.
    pub truncated: bool,
    /// Total file size in bytes (0 for directories).
    pub total_bytes: f64,
    /// Number of lines in `content` (0 for non-text modes).
    pub line_count: u32,
    /// Language hint for `Code` / `Markdown` (e.g. `"rust"`, `"typescript"`, `"json"`), empty otherwise.
    pub language: String,
    /// Local `file://` URL for `Image` mode (empty otherwise).
    pub file_url: String,
    /// Direct entry count for `Directory` mode (0 otherwise).
    pub child_count: u32,
}
