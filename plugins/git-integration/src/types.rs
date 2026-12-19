//! Serializable DTO types for the `official.git-integration` sidecar service plugin.

use serde::{Deserialize, Serialize};

/// TortoiseGit-style status classification for a file or folder.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GitStatusKind {
    /// Not inside a Git repository, skipped, or status unavailable.
    #[default]
    None,
    /// Tracked and clean relative to `HEAD` (no dirty descendants).
    Clean,
    /// Matched by `.gitignore` (only emitted when ignored badges are enabled).
    Ignored,
    /// Untracked file or directory (or folder containing untracked items).
    Untracked,
    /// Staged newly added file (or folder containing staged additions).
    Added,
    /// Deleted in index or working tree (or folder containing deletions).
    Deleted,
    /// Modified, renamed, or type-changed (or folder containing modifications).
    Modified,
    /// Unmerged merge conflict (highest bubbling priority).
    Conflict,
}

impl GitStatusKind {
    /// Bubbling priority rank for dirty states (higher wins when aggregating folders).
    pub const fn dirty_rank(self) -> u8 {
        match self {
            Self::Conflict => 5,
            Self::Modified => 4,
            Self::Deleted => 3,
            Self::Added => 2,
            Self::Untracked => 1,
            Self::Clean | Self::Ignored | Self::None => 0,
        }
    }

    /// Returns whichever dirty status has higher priority.
    pub const fn merge_dirty(self, other: Self) -> Self {
        if other.dirty_rank() > self.dirty_rank() {
            other
        } else {
            self
        }
    }
}

/// Detected host Git CLI environment details.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitEnvironment {
    /// Whether a working `git` executable is available.
    pub available: bool,
    /// Parsed Git version string (e.g. `"2.47.1.windows.1"`), or empty when unavailable.
    pub version: String,
    /// Resolved executable path (or `"git"`), or empty when unavailable.
    pub executable_path: String,
    /// Diagnostic error message when unavailable.
    pub error: Option<String>,
}

/// Resolved Git status for a single file or directory entry.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitEntryStatus {
    /// Original entry path supplied by the caller.
    pub path: String,
    /// Aggregated TortoiseGit-style status for this entry.
    pub status: GitStatusKind,
    /// True when this entry is itself the root directory of a Git repository.
    pub is_repo_root: bool,
    /// Current branch name (populated for repository roots).
    pub branch: Option<String>,
    /// Commits ahead of upstream (populated for repository roots).
    pub ahead: u32,
    /// Commits behind upstream (populated for repository roots).
    pub behind: u32,
}

/// Repository-level branch and change counts for the currently browsed directory.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitRepoSummary {
    /// Canonical repository working-tree root path.
    pub repo_root: String,
    /// Active branch name, or short commit hash when `HEAD` is detached.
    pub branch: String,
    /// True when `HEAD` is detached.
    pub detached: bool,
    /// Commits ahead of upstream.
    pub ahead: u32,
    /// Commits behind upstream.
    pub behind: u32,
    /// Number of modified, renamed, or deleted entries.
    pub modified_count: u32,
    /// Number of staged entries (index != HEAD).
    pub staged_count: u32,
    /// Number of untracked entries.
    pub untracked_count: u32,
    /// Number of unmerged conflict entries.
    pub conflict_count: u32,
    /// True when the working tree has no dirty, untracked, or conflicted items.
    pub is_clean: bool,
}

/// Incremental poll snapshot returned for an active directory Git status job.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitPollSnapshot {
    /// Identifier of the polled job.
    pub job_id: u32,
    /// True once all work for this job has finished or been cancelled.
    pub done: bool,
    /// Summary for the enclosing repository when browsing inside one.
    pub repo_summary: Option<GitRepoSummary>,
    /// Newly resolved entry statuses since the previous poll.
    pub updates: Vec<GitEntryStatus>,
}
