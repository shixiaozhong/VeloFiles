//! Repository root discovery, worktree `.git` file resolution, drive-type filtering,
//! and lightweight `.git` metadata fingerprinting.

use std::collections::hash_map::DefaultHasher;
use std::fs;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

/// Normalizes a filesystem path into a canonical lookup key.
pub fn normalize_path_key(path: &str) -> String {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    #[cfg(windows)]
    {
        let mut s = trimmed.replace('/', "\\").to_lowercase();
        while s.len() > 3 && s.ends_with('\\') {
            s.pop();
        }
        s
    }
    #[cfg(not(windows))]
    {
        let mut s = trimmed.to_owned();
        while s.len() > 1 && s.ends_with('/') {
            s.pop();
        }
        s
    }
}

/// Normalizes a repo-relative POSIX path for case-consistent lookups across platforms.
pub fn normalize_rel_key(rel: &str) -> String {
    let trimmed = rel.trim_matches('/');
    #[cfg(windows)]
    {
        trimmed.replace('\\', "/").to_lowercase()
    }
    #[cfg(not(windows))]
    {
        trimmed.to_owned()
    }
}

/// Computes the normalized repo-relative key for `entry_path` inside `repo_root`.
pub fn repo_relative_key(repo_root: &Path, entry_path: &Path) -> Option<String> {
    let root_norm = normalize_path_key(&repo_root.to_string_lossy());
    let entry_norm = normalize_path_key(&entry_path.to_string_lossy());

    if entry_norm == root_norm {
        return Some(String::new());
    }

    #[cfg(windows)]
    let sep = '\\';
    #[cfg(not(windows))]
    let sep = '/';

    let rest = if root_norm.ends_with(sep) {
        entry_norm.strip_prefix(&root_norm)?
    } else {
        let remainder = entry_norm.strip_prefix(&root_norm)?;
        remainder.strip_prefix(sep)?
    };

    Some(normalize_rel_key(rest))
}

/// Returns true when `dir` directly contains a `.git` folder or worktree `.git` file.
pub fn has_git_marker(dir: &Path) -> bool {
    let marker = dir.join(".git");
    fs::metadata(&marker).is_ok()
}

/// Walks upward from `start` to locate the nearest enclosing Git repository root.
pub fn find_repo_root(start: &Path) -> Option<PathBuf> {
    let mut cur = if start.is_file() {
        start.parent()?.to_path_buf()
    } else {
        start.to_path_buf()
    };

    for _ in 0..64 {
        if has_git_marker(&cur) {
            return Some(cur);
        }
        if !cur.pop() {
            break;
        }
    }
    None
}

fn normalize_lexical_path(path: &Path) -> PathBuf {
    use std::path::Component;
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                if !out.pop() {
                    out.push(comp.as_os_str());
                }
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// Resolves the actual `.git` metadata directory (supporting standard repos, worktrees, and submodules).
pub fn resolve_git_dir(repo_root: &Path) -> Option<PathBuf> {
    let dot_git = repo_root.join(".git");
    let meta = fs::metadata(&dot_git).ok()?;
    if meta.is_dir() {
        return Some(dot_git);
    }
    if meta.is_file() {
        let content = fs::read_to_string(&dot_git).ok()?;
        let line = content.lines().next()?.trim();
        let raw = line.strip_prefix("gitdir:")?.trim();
        let candidate = PathBuf::from(raw);
        if candidate.is_absolute() {
            return Some(normalize_lexical_path(&candidate));
        }
        return Some(normalize_lexical_path(&repo_root.join(candidate)));
    }
    None
}

fn hash_file_meta(path: &Path, hasher: &mut DefaultHasher) {
    if let Ok(meta) = fs::metadata(path) {
        1u8.hash(hasher);
        meta.len().hash(hasher);
        if let Ok(mtime) = meta.modified() {
            if let Ok(dur) = mtime.duration_since(UNIX_EPOCH) {
                dur.as_secs().hash(hasher);
                dur.subsec_nanos().hash(hasher);
            }
        }
    } else {
        0u8.hash(hasher);
    }
}

/// Computes a fast metadata fingerprint over `.git/HEAD`, `.git/index`, active branch ref, and `packed-refs`.
pub fn git_meta_fingerprint(repo_root: &Path) -> u64 {
    let Some(git_dir) = resolve_git_dir(repo_root) else {
        return 0;
    };
    let mut hasher = DefaultHasher::new();
    let head_path = git_dir.join("HEAD");
    hash_file_meta(&head_path, &mut hasher);
    hash_file_meta(&git_dir.join("index"), &mut hasher);
    hash_file_meta(&git_dir.join("packed-refs"), &mut hasher);
    hash_file_meta(&git_dir.join("MERGE_HEAD"), &mut hasher);
    hash_file_meta(&git_dir.join("REBASE_HEAD"), &mut hasher);

    if let Ok(head_text) = fs::read_to_string(&head_path) {
        let trimmed = head_text.trim();
        trimmed.hash(&mut hasher);
        if let Some(ref_rel) = trimmed.strip_prefix("ref:") {
            let ref_rel = ref_rel.trim();
            // For linked worktrees, refs may live under commondir.
            let direct_ref = git_dir.join(ref_rel);
            if direct_ref.exists() {
                hash_file_meta(&direct_ref, &mut hasher);
            } else if let Ok(common_raw) = fs::read_to_string(git_dir.join("commondir")) {
                let common_dir = git_dir.join(common_raw.trim());
                hash_file_meta(&common_dir.join(ref_rel), &mut hasher);
                hash_file_meta(&common_dir.join("packed-refs"), &mut hasher);
            }
        }
    }

    hasher.finish()
}

/// Returns true if `path` resides on a local fixed (or RAM) drive, skipping UNC network shares.
pub fn is_local_fixed_drive(path: &str) -> bool {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return false;
    }

    #[cfg(windows)]
    {
        let normalized = trimmed
            .strip_prefix(r"\\?\")
            .or_else(|| trimmed.strip_prefix(r"\\.\"))
            .unwrap_or(trimmed);
        if normalized.starts_with("\\\\") || normalized.starts_with("//") {
            return false;
        }
        let bytes = normalized.as_bytes();
        if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
            let drive_letter = (bytes[0] as char).to_ascii_uppercase();
            let root: Vec<u16> = format!("{drive_letter}:\\\0").encode_utf16().collect();
            const DRIVE_FIXED: u32 = 3;
            const DRIVE_RAMDISK: u32 = 6;
            unsafe extern "system" {
                fn GetDriveTypeW(lp_root_path_name: *const u16) -> u32;
            }
            let kind = unsafe { GetDriveTypeW(root.as_ptr()) };
            return kind == DRIVE_FIXED || kind == DRIVE_RAMDISK;
        }
        false
    }

    #[cfg(not(windows))]
    {
        let _ = trimmed;
        true
    }
}
