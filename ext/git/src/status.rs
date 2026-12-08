//! Porcelain v2 parser, folder bubbling rollup, and per-entry Git status resolution.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use crate::cli;
use crate::discovery::{
    git_meta_fingerprint, normalize_path_key, normalize_rel_key, repo_relative_key,
};
use crate::types::{GitEntryStatus, GitRepoSummary, GitStatusKind};

/// Cached status snapshot for a single Git repository.
#[derive(Debug, Clone)]
pub struct RepoStatusData {
    pub repo_root: PathBuf,
    pub summary: GitRepoSummary,
    /// Repo-relative normalized file path -> dirty status.
    pub file_statuses: HashMap<String, GitStatusKind>,
    /// Repo-relative normalized dir path (`""` = repo root) -> highest-priority bubbled dirty status.
    pub dir_statuses: HashMap<String, GitStatusKind>,
    /// Repo-relative normalized untracked directory paths (e.g. `"new_dir"` from `? new_dir/`).
    pub untracked_dirs: HashSet<String>,
    /// Repo-relative normalized ignored file or directory paths (from `! ...`).
    pub ignored_paths: HashSet<String>,
    /// Metadata fingerprint of `.git/HEAD` + `.git/index` at scan time.
    pub fingerprint: u64,
    /// Timestamp when this snapshot was computed.
    pub computed_at: Instant,
}

impl RepoStatusData {
    /// Returns the aggregated status of the repository root itself.
    pub fn root_status(&self) -> GitStatusKind {
        self.dir_statuses
            .get("")
            .copied()
            .unwrap_or(GitStatusKind::Clean)
    }

    /// Resolves the TortoiseGit-style status for an entry inside this repository.
    pub fn resolve_entry(
        &self,
        entry_path: &str,
        is_dir: bool,
        include_ignored: bool,
    ) -> GitEntryStatus {
        let Some(rel) = repo_relative_key(&self.repo_root, Path::new(entry_path)) else {
            return GitEntryStatus {
                path: entry_path.to_owned(),
                status: GitStatusKind::None,
                is_repo_root: false,
                branch: None,
                ahead: 0,
                behind: 0,
            };
        };

        if rel.is_empty() {
            return GitEntryStatus {
                path: entry_path.to_owned(),
                status: self.root_status(),
                is_repo_root: true,
                branch: if self.summary.branch.is_empty() {
                    None
                } else {
                    Some(self.summary.branch.clone())
                },
                ahead: self.summary.ahead,
                behind: self.summary.behind,
            };
        }

        // Never paint badges onto the `.git` metadata directory or files inside it.
        if rel == ".git" || rel.starts_with(".git/") {
            return GitEntryStatus {
                path: entry_path.to_owned(),
                status: GitStatusKind::None,
                is_repo_root: false,
                branch: None,
                ahead: 0,
                behind: 0,
            };
        }

        let status = if is_dir {
            self.resolve_dir_rel(&rel, include_ignored)
        } else {
            self.resolve_file_rel(&rel, include_ignored)
        };

        GitEntryStatus {
            path: entry_path.to_owned(),
            status,
            is_repo_root: false,
            branch: None,
            ahead: 0,
            behind: 0,
        }
    }

    fn matches_prefix_set(set: &HashSet<String>, rel: &str) -> bool {
        if set.is_empty() {
            return false;
        }
        if set.contains(rel) {
            return true;
        }
        let mut cur = rel;
        while let Some(idx) = cur.rfind('/') {
            cur = &cur[..idx];
            if set.contains(cur) {
                return true;
            }
        }
        false
    }

    fn resolve_dir_rel(&self, rel: &str, include_ignored: bool) -> GitStatusKind {
        if let Some(&dirty) = self.dir_statuses.get(rel) {
            return dirty;
        }
        if Self::matches_prefix_set(&self.untracked_dirs, rel) {
            return GitStatusKind::Untracked;
        }
        if Self::matches_prefix_set(&self.ignored_paths, rel) {
            return if include_ignored {
                GitStatusKind::Ignored
            } else {
                GitStatusKind::None
            };
        }
        GitStatusKind::Clean
    }

    fn resolve_file_rel(&self, rel: &str, include_ignored: bool) -> GitStatusKind {
        if let Some(&dirty) = self.file_statuses.get(rel) {
            return dirty;
        }
        if Self::matches_prefix_set(&self.untracked_dirs, rel) {
            return GitStatusKind::Untracked;
        }
        if Self::matches_prefix_set(&self.ignored_paths, rel) {
            return if include_ignored {
                GitStatusKind::Ignored
            } else {
                GitStatusKind::None
            };
        }
        GitStatusKind::Clean
    }
}

/// Runs `git status --porcelain=v2 --branch -z --untracked-files=normal --ignored=matching`
/// for `repo_root` and returns the aggregated status snapshot.
pub fn scan_repo(repo_root: &Path, timeout: Duration) -> Result<RepoStatusData, String> {
    let fp_before = git_meta_fingerprint(repo_root);
    let raw = cli::run_git(
        repo_root,
        &[
            "status",
            "--porcelain=v2",
            "--branch",
            "-z",
            "--untracked-files=normal",
            "--ignored=matching",
        ],
        timeout,
    )?;
    let fp_after = git_meta_fingerprint(repo_root);
    let fingerprint = if fp_after != 0 { fp_after } else { fp_before };
    Ok(parse_porcelain_v2(repo_root, &raw, fingerprint))
}

fn bubble_ancestors(dir_statuses: &mut HashMap<String, GitStatusKind>, rel_path: &str, status: GitStatusKind) {
    if status.dirty_rank() == 0 {
        return;
    }
    // Always bubble to repository root `""`.
    dir_statuses
        .entry(String::new())
        .and_modify(|cur| *cur = cur.merge_dirty(status))
        .or_insert(status);

    let mut cur = rel_path;
    while let Some(idx) = cur.rfind('/') {
        cur = &cur[..idx];
        dir_statuses
            .entry(cur.to_owned())
            .and_modify(|cur_st| *cur_st = cur_st.merge_dirty(status))
            .or_insert(status);
    }
}

/// Splits off the first `field_count` space-delimited tokens, returning them plus the exact remainder.
fn split_fields_and_tail(record: &str, field_count: usize) -> Option<(Vec<&str>, &str)> {
    let mut fields = Vec::with_capacity(field_count);
    let mut rest = record;
    for _ in 0..field_count {
        let idx = rest.find(' ')?;
        fields.push(&rest[..idx]);
        rest = &rest[idx + 1..];
    }
    Some((fields, rest))
}

fn classify_xy(xy: &str, sub: &str) -> (GitStatusKind, bool, bool) {
    let bytes = xy.as_bytes();
    let x = bytes.first().copied().unwrap_or(b'.');
    let y = bytes.get(1).copied().unwrap_or(b'.');

    let staged = x != b'.';
    let modified_or_deleted = matches!(x, b'M' | b'T' | b'R' | b'C' | b'D')
        || matches!(y, b'M' | b'T' | b'D');

    // Submodule worktree-only untracked changes (`S..U`) show as untracked unless modified/committed.
    if sub.starts_with('S') && x == b'.' && y == b'M' {
        let sb = sub.as_bytes();
        let has_commit_or_tracked_dirty =
            sb.get(1) == Some(&b'C') || sb.get(2) == Some(&b'M');
        if !has_commit_or_tracked_dirty && sb.get(3) == Some(&b'U') {
            return (GitStatusKind::Untracked, false, false);
        }
    }

    let kind = if x == b'D' || y == b'D' {
        GitStatusKind::Deleted
    } else if matches!(y, b'M' | b'T') || matches!(x, b'M' | b'T' | b'R' | b'C') {
        GitStatusKind::Modified
    } else if x == b'A' {
        GitStatusKind::Added
    } else {
        GitStatusKind::Modified
    };

    (kind, staged, modified_or_deleted)
}

/// Parses NUL-delimited `git status --porcelain=v2 --branch -z` output into [`RepoStatusData`].
pub fn parse_porcelain_v2(repo_root: &Path, raw: &[u8], fingerprint: u64) -> RepoStatusData {
    let mut branch_head = String::new();
    let mut branch_oid = String::new();
    let mut detached = false;
    let mut ahead: u32 = 0;
    let mut behind: u32 = 0;

    let mut modified_count: u32 = 0;
    let mut staged_count: u32 = 0;
    let mut untracked_count: u32 = 0;
    let mut conflict_count: u32 = 0;

    let mut file_statuses: HashMap<String, GitStatusKind> = HashMap::new();
    let mut dir_statuses: HashMap<String, GitStatusKind> = HashMap::new();
    let mut untracked_dirs: HashSet<String> = HashSet::new();
    let mut ignored_paths: HashSet<String> = HashSet::new();

    let mut records = raw.split(|&b| b == 0);
    while let Some(rec_bytes) = records.next() {
        if rec_bytes.is_empty() {
            continue;
        }
        let rec = String::from_utf8_lossy(rec_bytes);

        if let Some(header) = rec.strip_prefix("# ") {
            if let Some(head) = header.strip_prefix("branch.head ") {
                let h = head.trim();
                if h == "(detached)" {
                    detached = true;
                } else {
                    branch_head = h.to_owned();
                }
            } else if let Some(oid) = header.strip_prefix("branch.oid ") {
                let o = oid.trim();
                if o != "(initial)" {
                    branch_oid = o.to_owned();
                }
            } else if let Some(ab) = header.strip_prefix("branch.ab ") {
                for tok in ab.split_whitespace() {
                    if let Some(a) = tok.strip_prefix('+') {
                        ahead = a.parse::<u32>().unwrap_or(0);
                    } else if let Some(b) = tok.strip_prefix('-') {
                        behind = b.parse::<u32>().unwrap_or(0);
                    }
                }
            }
            continue;
        }

        if rec.starts_with("1 ") {
            // 1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
            if let Some((fields, path_raw)) = split_fields_and_tail(&rec, 8) {
                let xy = fields[1];
                let sub = fields[2];
                let (kind, staged, is_mod) = classify_xy(xy, sub);
                if staged {
                    staged_count += 1;
                }
                if is_mod {
                    modified_count += 1;
                } else if kind == GitStatusKind::Untracked {
                    untracked_count += 1;
                }
                let rel = normalize_rel_key(path_raw);
                if !rel.is_empty() {
                    file_statuses
                        .entry(rel.clone())
                        .and_modify(|cur| *cur = cur.merge_dirty(kind))
                        .or_insert(kind);
                    if sub.starts_with('S') {
                        dir_statuses
                            .entry(rel.clone())
                            .and_modify(|cur| *cur = cur.merge_dirty(kind))
                            .or_insert(kind);
                    }
                    bubble_ancestors(&mut dir_statuses, &rel, kind);
                }
            }
            continue;
        }

        if rec.starts_with("2 ") {
            // 2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path>\0<origPath>
            let _orig_path = records.next();
            if let Some((fields, path_raw)) = split_fields_and_tail(&rec, 9) {
                let xy = fields[1];
                let sub = fields[2];
                let (kind, staged, is_mod) = classify_xy(xy, sub);
                if staged {
                    staged_count += 1;
                }
                if is_mod {
                    modified_count += 1;
                }
                let rel = normalize_rel_key(path_raw);
                if !rel.is_empty() {
                    file_statuses
                        .entry(rel.clone())
                        .and_modify(|cur| *cur = cur.merge_dirty(kind))
                        .or_insert(kind);
                    bubble_ancestors(&mut dir_statuses, &rel, kind);
                }
            }
            continue;
        }

        if rec.starts_with("u ") {
            // u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
            if let Some((_fields, path_raw)) = split_fields_and_tail(&rec, 10) {
                conflict_count += 1;
                let rel = normalize_rel_key(path_raw);
                if !rel.is_empty() {
                    file_statuses.insert(rel.clone(), GitStatusKind::Conflict);
                    bubble_ancestors(&mut dir_statuses, &rel, GitStatusKind::Conflict);
                }
            }
            continue;
        }

        if let Some(path_raw) = rec.strip_prefix("? ") {
            untracked_count += 1;
            let is_dir_entry = path_raw.ends_with('/');
            let rel = normalize_rel_key(path_raw);
            if !rel.is_empty() {
                if is_dir_entry {
                    untracked_dirs.insert(rel.clone());
                    dir_statuses
                        .entry(rel.clone())
                        .and_modify(|cur| *cur = cur.merge_dirty(GitStatusKind::Untracked))
                        .or_insert(GitStatusKind::Untracked);
                } else {
                    file_statuses
                        .entry(rel.clone())
                        .and_modify(|cur| *cur = cur.merge_dirty(GitStatusKind::Untracked))
                        .or_insert(GitStatusKind::Untracked);
                }
                bubble_ancestors(&mut dir_statuses, &rel, GitStatusKind::Untracked);
            }
            continue;
        }

        if let Some(path_raw) = rec.strip_prefix("! ") {
            let rel = normalize_rel_key(path_raw);
            if !rel.is_empty() {
                ignored_paths.insert(rel);
            }
            continue;
        }
    }

    let branch = if detached {
        if branch_oid.len() >= 7 {
            branch_oid[..7].to_owned()
        } else if !branch_oid.is_empty() {
            branch_oid
        } else {
            "HEAD".to_owned()
        }
    } else if !branch_head.is_empty() {
        branch_head
    } else {
        "HEAD".to_owned()
    };

    let is_clean = conflict_count == 0
        && modified_count == 0
        && staged_count == 0
        && untracked_count == 0
        && dir_statuses.is_empty();

    let summary = GitRepoSummary {
        repo_root: repo_root.to_string_lossy().into_owned(),
        branch,
        detached,
        ahead,
        behind,
        modified_count,
        staged_count,
        untracked_count,
        conflict_count,
        is_clean,
    };

    let _ = normalize_path_key(&summary.repo_root);

    RepoStatusData {
        repo_root: repo_root.to_path_buf(),
        summary,
        file_statuses,
        dir_statuses,
        untracked_dirs,
        ignored_paths,
        fingerprint,
        computed_at: Instant::now(),
    }
}
