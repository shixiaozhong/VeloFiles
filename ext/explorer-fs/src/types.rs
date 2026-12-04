use nsh_core::prelude::*;

/// High-level category of a file system entry, used for icons and type labels.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum FileKind {
    /// A directory.
    Folder,
    /// An image file (png, jpg, svg, webp, ...).
    Image,
    /// A source code or config file (rs, ts, tsx, json, toml, ...).
    Code,
    /// A document or text file (md, txt, pdf, docx, ...).
    Document,
    /// A compressed archive (zip, tar, gz, 7z, rar, ...).
    Archive,
    /// An audio file (mp3, wav, flac, ...).
    Audio,
    /// A video file (mp4, mkv, mov, ...).
    Video,
    /// An executable or binary (exe, msi, dll, sh, ...).
    Executable,
    /// Any other file.
    File,
}

/// A single entry (file or folder) inside a directory.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct FileEntry {
    /// Display file name.
    pub name: String,
    /// Full canonical or normalized path.
    pub path: String,
    /// Whether this entry is a directory.
    pub is_dir: bool,
    /// Whether this entry is hidden (dotfile or Windows hidden attribute).
    pub is_hidden: bool,
    /// File size in bytes (0 for directories).
    pub size: f64,
    /// Last modified time in Unix epoch milliseconds (0 if unavailable).
    pub modified_ms: f64,
    /// Lowercase file extension without leading dot, empty for folders or extensionless files.
    pub extension: String,
    /// Semantic category for icon and type display.
    pub kind: FileKind,
}

/// Result of listing a directory.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct DirListing {
    /// Normalized path of the listed directory.
    pub path: String,
    /// Entries inside the directory.
    pub entries: Vec<FileEntry>,
}

/// A clickable segment of a breadcrumb path.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct PathSegment {
    /// Label displayed in the breadcrumb bar.
    pub label: String,
    /// Full path navigated to when this segment is clicked.
    pub path: String,
}

/// A pinned quick-access location shown in the sidebar.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct QuickAccessItem {
    /// Stable identifier (e.g. `"home"`, `"desktop"`, `"documents"`).
    pub id: String,
    /// Display name.
    pub label: String,
    /// Absolute directory path.
    pub path: String,
}

/// Source and created/moved destination path for one copied or moved entry.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct TransferPair {
    /// Original path before the operation.
    pub from: String,
    /// Resulting destination path after the operation.
    pub to: String,
}

/// Operation to apply to the selected entries.
#[derive(Clone, Copy, PropEnum)]
pub enum TransferKind {
    /// Create copies in the destination.
    Copy,
    /// Relocate the original entries.
    Move,
}

/// How to resolve a destination name collision during copy or move.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum ConflictPolicy {
    /// Automatically pick a unique name (`name - Copy`) when the destination exists.
    KeepBoth,
    /// Replace the existing destination entry with the incoming entry.
    Overwrite,
    /// Skip transferring this entry when the destination already exists.
    Skip,
}

/// Outcome up to and including the first failed source.
#[derive(JsObject)]
pub struct TransferResult {
    /// Successfully transferred entries, in input order, with resolved destination names.
    pub completed: Vec<TransferPair>,
    /// First failure, including its source path, if the batch stopped early.
    pub error: Option<String>,
}
