use serde::{Deserialize, Serialize};

/// High-level category of a file system entry, used for icons and type labels.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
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
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    /// Indices in the ordered rule set, never written for ordinary collections.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub matched_rules: Vec<usize>,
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
    /// `Some(true)` on Windows when a directory carries `READONLY` or `SYSTEM` attributes
    /// (indicating Windows Shell / `desktop.ini` / cloud provider custom folder icons).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub has_custom_icon: Option<bool>,
}

/// Logical combination mode for evaluating conditions in a smart collection query.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SmartMatchMode {
    /// Entry must satisfy every condition (logical AND).
    All,
    /// Entry must satisfy at least one condition (logical OR).
    Any,
}

/// Entry attribute evaluated by a smart collection condition.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SmartConditionField {
    /// Entry file or folder display name.
    Name,
    /// Lowercase file extension without leading dot.
    Extension,
    /// Semantic file category (`FileKind`).
    Category,
    /// File size in bytes.
    Size,
    /// Entry last-modified timestamp relative to now.
    Modified,
    /// Whether the entry is a file or folder.
    EntryType,
    /// Finder-style colored tag membership.
    Tag,
}

/// Comparison operator applied to a smart collection condition field.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SmartConditionOp {
    /// Name contains substring.
    Contains,
    /// Name does not contain substring.
    NotContains,
    /// Name starts with prefix.
    StartsWith,
    /// Name ends with suffix.
    EndsWith,
    /// Name matches exact string.
    Equals,
    /// Name matches `*` / `?` wildcard glob pattern.
    Glob,
    /// Name matches regular expression.
    Regex,
    /// Extension is inside comma-separated set.
    In,
    /// Extension is not inside comma-separated set.
    NotIn,
    /// Category or entry type equals target.
    Is,
    /// Category or entry type does not equal target.
    IsNot,
    /// File size strictly greater than threshold.
    Gt,
    /// File size greater than or equal to threshold.
    Gte,
    /// File size strictly less than threshold.
    Lt,
    /// File size less than or equal to threshold.
    Lte,
    /// Modified within the last N days.
    WithinDays,
    /// Last modified more than N days ago.
    OlderThanDays,
    /// Entry carries at least one colored tag.
    HasAny,
    /// Entry carries a specific tag color.
    HasColor,
    /// Entry has no colored tags.
    Untagged,
}

/// One condition clause evaluated during a smart collection query.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmartConditionInput {
    /// Target entry attribute to test.
    pub field: SmartConditionField,
    /// Comparison operator.
    pub op: SmartConditionOp,
    /// String operand (pattern, comma-separated extensions, category, tag color, or `"file"`/`"folder"`).
    pub value: String,
    /// Numeric operand (size threshold in bytes or relative days).
    pub number_value: Option<f64>,
    /// Optional case-sensitivity flag for name comparisons (defaults to `false`).
    pub case_sensitive: Option<bool>,
}

/// Tagged filesystem path snapshot passed into Rust for tag-based smart collection queries.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmartTaggedEntry {
    /// Absolute filesystem path.
    pub path: String,
    /// Assigned lowercase tag color identifiers.
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleFilter {
    pub max_depth: u32,
    pub match_mode: SmartMatchMode,
    pub conditions: Vec<SmartConditionInput>,
}

/// Query request describing a multi-directory smart collection scan.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmartQueryRequest {
    #[serde(default)]
    pub rules: Vec<RuleFilter>,
    /// Include non-matching entries for the watcher baseline.
    #[serde(default)]
    pub snapshot: bool,
    /// One or more absolute directory roots to scan.
    pub roots: Vec<String>,
    /// Whether to recurse into subdirectories.
    pub recursive: bool,
    /// Maximum traversal depth when `recursive` is enabled (`1` = direct children only).
    pub max_depth: u32,
    /// Whether hidden files and folders should be included.
    pub include_hidden: bool,
    /// Logical combination mode (`all` or `any`).
    pub match_mode: SmartMatchMode,
    /// Conditions evaluated against each discovered entry.
    pub conditions: Vec<SmartConditionInput>,
    /// Maximum number of matching entries to return before truncating (`0` uses default 2000).
    pub max_results: u32,
    /// Tagged path snapshot used when any condition evaluates `Tag`.
    pub tagged_entries: Vec<SmartTaggedEntry>,
}

/// Outcome of a multi-directory smart collection query.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmartQueryResult {
    /// Matching file system entries (deduplicated across overlapping roots).
    pub entries: Vec<FileEntry>,
    /// Total entries visited before completion or truncation.
    pub scanned_count: u32,
    /// `true` when matching stopped early upon hitting `max_results`.
    pub truncated: bool,
    /// Query wall-clock duration in milliseconds.
    pub elapsed_ms: f64,
    /// Configured root paths that did not exist or were not readable directories.
    pub missing_roots: Vec<String>,
}
