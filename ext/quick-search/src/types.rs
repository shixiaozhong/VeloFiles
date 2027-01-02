use nsh_core::prelude::*;

/// Opaque per-volume checkpoint and invalidation keys, never file sizes.
#[derive(Debug, Clone, Default, JsObject, serde::Serialize, serde::Deserialize)]
pub struct FolderSizeChanges {
    /// Empty if this volume cannot be tracked.
    pub cursor: String,
    pub reset: bool,
    pub keys: Vec<String>,
    pub subtrees: Vec<String>,
    #[serde(default)]
    pub mft_ready: bool,
}

#[derive(Debug, Clone, Default, JsObject)]
pub struct IndexedFolderBatch {
    pub totals: Vec<IndexedFolderTotal>,
    pub deferred: Vec<String>,
    pub checks: u32,
    pub rechecked: u32,
    pub denied: u32,
    pub unavailable: u32,
    pub check_ms: f64,
}

#[derive(Debug, Clone, JsObject)]
pub struct IndexedFolderTotal {
    pub path: String,
    pub bytes: f64,
    pub file_count: u32,
}

/// Drive roots grouped by the live size table state, independent of name indexing.
#[derive(Debug, Clone, Default, PartialEq, JsObject, serde::Serialize, serde::Deserialize)]
pub struct FolderSizeIndexStatus {
    pub ready: Vec<String>,
    pub building: Vec<String>,
    pub pending: Vec<String>,
    pub scan: Vec<String>,
}

/// Current state of the background quick-search index and app launcher.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct IndexStatus {
    /// Lifecycle state: `"idle"`, `"indexing"`, `"ready"`, or `"error"`.
    pub state: String,
    /// Active indexing backend: `"service"`, `"ntfs-mft"`, `"fallback"`, or `"idle"`.
    pub mode: String,
    /// Whether the current process has Windows Administrator elevation.
    pub is_elevated: bool,
    /// Whether the background `VeloFilesIndexService` Windows service is installed on this machine.
    pub service_installed: bool,
    /// Whether the UI is currently connected to the live `VeloFilesIndexService` Named Pipe.
    pub service_connected: bool,
    /// Whether the connected service is older than the bundled copy (or differs for legacy services).
    pub service_update_available: bool,
    /// Number of indexed files and folders currently searchable in memory.
    pub indexed_files: u32,
    /// Number of indexed launchable applications and tools.
    pub indexed_apps: u32,
    /// Indexed volume roots or directory roots (e.g. `["C:\\", "D:\\"]`).
    pub indexed_volumes: Vec<String>,
    /// Temporarily excluded until a fresh journal checkpoint is available.
    pub resyncing_volumes: Option<Vec<String>>,
    /// Completed drive recoveries in this search generation.
    pub recovery_revision: Option<u32>,
    /// Absent when disabled, using user-folder fallback, or connected to a legacy service.
    pub folder_size_index: Option<FolderSizeIndexStatus>,
    /// Elapsed time (ms) of the last completed full index scan.
    pub scan_ms: f64,
    /// Whether real-time NTFS USN Journal incremental monitoring is active.
    pub usn_watching: bool,
    /// Optional diagnostic message when indexing failed or fell back.
    pub error: Option<String>,
}

/// A single search hit returned by [`crate::QuickSearch::search`].
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct SearchHit {
    /// Stable identifier (canonical path or app launch target).
    pub id: String,
    /// Item kind: `"app"`, `"file"`, or `"folder"`.
    pub kind: String,
    /// Display name (app title or file/folder name).
    pub name: String,
    /// Full filesystem path or shell launch target.
    pub path: String,
    /// Parent directory path (or category subtitle for built-in system tools).
    pub parent_dir: String,
    /// Lowercase file extension without leading dot, empty for folders/apps.
    pub extension: String,
    /// Relevance score used for sorting (higher is better).
    pub score: i32,
}

/// Search response returned by [`crate::QuickSearch::search`].
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct SearchResponse {
    /// Ranked matching items up to the requested limit.
    pub items: Vec<SearchHit>,
    /// Total native latency, including worker dispatch and final result handling.
    pub elapsed_ms: f64,
    /// Time waiting for the blocking executor and shared search pool.
    pub queue_ms: f64,
    /// Search work, including index synchronization and service round trips.
    pub execution_ms: f64,
    /// Final merge, ranking and handoff back from the blocking worker.
    pub return_ms: f64,
    /// Total indexed files currently in the search corpus.
    pub total_indexed: u32,
    /// Optional inline calculator result when the query is a math expression.
    pub calc_result: Option<String>,
}

/// Persisted most-recently/frequently-used boost entry hydrated from app storage.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct MruEntry {
    /// Normalized target path or command identifier.
    pub path: String,
    /// Usage frequency count.
    pub count: u32,
}
