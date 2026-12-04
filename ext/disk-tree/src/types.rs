use nsh_core::prelude::*;

/// Live or completed progress snapshot for a directory space scan.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ScanProgress {
    /// Handle identifying the scan job.
    pub scan_id: u32,
    /// Lifecycle state: `"scanning"`, `"done"`, `"cancelled"`, or `"error"`.
    pub state: String,
    /// Root path passed when starting the scan.
    pub root_path: String,
    /// Number of files visited so far.
    pub scanned_files: f64,
    /// Number of directories visited so far.
    pub scanned_dirs: f64,
    /// Cumulative bytes discovered so far.
    pub scanned_bytes: f64,
    /// Number of entries skipped due to permissions/junctions/I/O errors.
    pub skipped_errors: f64,
    /// Elapsed wall-clock time in milliseconds.
    pub elapsed_ms: f64,
    /// Error message when `state == "error"`.
    pub error: Option<String>,
}

/// One segment in the DiskTree drill-down breadcrumb bar.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct DiskBreadcrumb {
    /// Full path of this ancestor directory.
    pub path: String,
    /// Short display label.
    pub name: String,
    /// Total bytes aggregated under this directory.
    pub total_bytes: f64,
}

/// Direct child row of the currently focused directory.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct DiskChildItem {
    /// Full filesystem path.
    pub path: String,
    /// File or directory name.
    pub name: String,
    /// Whether this entry is a directory.
    pub is_dir: bool,
    /// Aggregated bytes (self size for files, subtree total for directories).
    pub size: f64,
    /// Total descendant file count (`1` for files).
    pub file_count: f64,
    /// Total descendant directory count (`0` for files).
    pub dir_count: f64,
    /// Fraction of the focused directory's total bytes (`0.0..=1.0`).
    pub share_of_parent: f64,
    /// Fraction of the scan root's total bytes (`0.0..=1.0`).
    pub share_of_root: f64,
    /// File/folder category (`"folder"`, `"media"`, `"code"`, `"archive"`, `"document"`, `"app"`, `"other"`).
    pub category: String,
    /// Last modification timestamp in Unix epoch seconds (`0` if unavailable).
    pub modified_secs: f64,
}

/// Flattened hierarchical node shaped for `nsh/base/plot`'s `<Treemap>`.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct TreemapItem {
    /// Unique stratified node ID.
    pub id: String,
    /// Parent node ID (`""` for top-level tiles under the focused root).
    pub parent: String,
    /// Display label.
    pub name: String,
    /// Real filesystem path represented by this tile (or parent folder for synthetic buckets).
    pub path: String,
    /// Target directory path to drill into on click (`""` for non-drillable tiles).
    pub drill_path: String,
    /// Leaf area weight used by `<Treemap>` (0 on group containers since groups sum leaves).
    pub value: f64,
    /// Actual byte size for labels and tooltips.
    pub total_bytes: f64,
    /// Whether this tile represents a directory.
    pub is_dir: bool,
    /// Category used for ordinal coloring.
    pub category: String,
    /// Number of descendant files represented.
    pub file_count: f64,
    /// True for synthetic `"Other (N items)"` aggregation buckets.
    pub is_other: bool,
    /// Last modification timestamp in Unix epoch seconds (`0` if unavailable).
    pub modified_secs: f64,
}

/// File-type storage breakdown within the focused directory subtree.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct CategoryBreakdown {
    /// Category key.
    pub category: String,
    /// Human-readable label (e.g. `"Media"`, `"Code"`).
    pub label: String,
    /// Total bytes across matching files.
    pub bytes: f64,
    /// Count of matching files.
    pub file_count: f64,
    /// Share of the focused directory's total bytes (`0.0..=1.0`).
    pub share: f64,
}

/// Top largest individual file inside the focused directory subtree.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct LargestFileItem {
    /// Full file path.
    pub path: String,
    /// File name.
    pub name: String,
    /// Direct parent directory path.
    pub parent_path: String,
    /// File size in bytes.
    pub size: f64,
    /// File category.
    pub category: String,
    /// Last modification timestamp in Unix epoch seconds (`0` if unavailable).
    pub modified_secs: f64,
}

/// Top subfolder containing the highest number of direct files inside the focused subtree.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct CrowdedFolderItem {
    /// Full directory path.
    pub path: String,
    /// Folder name.
    pub name: String,
    /// Direct parent directory path.
    pub parent_path: String,
    /// Count of files directly inside this directory.
    pub direct_files: f64,
    /// Total recursive files inside this directory subtree.
    pub total_files: f64,
    /// Total recursive bytes inside this directory subtree.
    pub size: f64,
    /// Last modification timestamp in Unix epoch seconds (`0` if unavailable).
    pub modified_secs: f64,
}

/// Full drill-down inspection snapshot for a scanned directory node.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct DiskNodeView {
    /// Scan handle ID.
    pub scan_id: u32,
    /// Focused directory path.
    pub path: String,
    /// Display name of the focused directory.
    pub name: String,
    /// Total bytes in the focused subtree.
    pub total_bytes: f64,
    /// Total files in the focused subtree.
    pub file_count: f64,
    /// Total directories in the focused subtree.
    pub dir_count: f64,
    /// Share relative to the scan root (`0.0..=1.0`).
    pub share_of_root: f64,
    /// Path breadcrumbs from scan root down to this directory.
    pub breadcrumbs: Vec<DiskBreadcrumb>,
    /// Ranked direct children sorted largest-first.
    pub children: Vec<DiskChildItem>,
    /// Total number of direct non-removed children before truncation.
    pub total_children_count: u32,
    /// Hierarchical rows formatted for `<Treemap>`.
    pub treemap_nodes: Vec<TreemapItem>,
    /// File-type category summary for the focused subtree.
    pub categories: Vec<CategoryBreakdown>,
    /// Largest individual files under the focused subtree.
    pub largest_files: Vec<LargestFileItem>,
    /// Large subfolders with the highest direct file count under the focused subtree.
    pub crowded_folders: Vec<CrowdedFolderItem>,
}

/// Result of filtering and searching files inside a scanned subtree.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct DiskSearchResult {
    /// Matching top files sorted largest-first up to the requested limit.
    pub items: Vec<LargestFileItem>,
    /// Total count of all matching files under the focused subtree before limit truncation.
    pub total_matches: f64,
    /// Cumulative bytes across all matching files under the focused subtree.
    pub total_bytes: f64,
}
