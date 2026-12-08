//! Per-repository LRU cache with single-flight deduplication and metadata fingerprint checks.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use crate::discovery::{find_repo_root, git_meta_fingerprint, normalize_path_key};
use crate::status::{RepoStatusData, scan_repo};

const MAX_REPO_CACHE: usize = 32;
const MAX_ROOT_CACHE: usize = 512;
const ERROR_COOLDOWN: Duration = Duration::from_secs(20);
const FINGERPRINT_RECHECK_AGE: Duration = Duration::from_millis(800);
const MAX_CACHE_TTL: Duration = Duration::from_secs(30);

struct InFlightGuard {
    key: String,
    active: bool,
}

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        if self.active {
            let mut state = cache().state.lock().unwrap_or_else(|e| e.into_inner());
            state.in_flight.remove(&self.key);
            cache().cv.notify_all();
        }
    }
}

struct CachedRepo {
    data: Arc<RepoStatusData>,
    last_used: Instant,
}

struct RepoCacheState {
    repos: HashMap<String, CachedRepo>,
    roots: HashMap<String, Option<PathBuf>>,
    in_flight: HashSet<String>,
    error_cooldowns: HashMap<String, Instant>,
}

struct RepoCache {
    state: Mutex<RepoCacheState>,
    cv: Condvar,
}

fn cache() -> &'static RepoCache {
    static INSTANCE: OnceLock<RepoCache> = OnceLock::new();
    INSTANCE.get_or_init(|| RepoCache {
        state: Mutex::new(RepoCacheState {
            repos: HashMap::new(),
            roots: HashMap::new(),
            in_flight: HashSet::new(),
            error_cooldowns: HashMap::new(),
        }),
        cv: Condvar::new(),
    })
}

/// Resolves and caches the nearest enclosing Git repository root for `dir`.
pub fn cached_find_repo_root(dir: &Path) -> Option<PathBuf> {
    let key = normalize_path_key(&dir.to_string_lossy());
    if key.is_empty() {
        return None;
    }
    {
        let state = cache().state.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(found) = state.roots.get(&key) {
            return found.clone();
        }
    }
    let found = find_repo_root(dir);
    let mut state = cache().state.lock().unwrap_or_else(|e| e.into_inner());
    if state.roots.len() >= MAX_ROOT_CACHE {
        state.roots.clear();
    }
    state.roots.insert(key, found.clone());
    found
}

/// Fetches a cached or freshly scanned [`RepoStatusData`] for `repo_root`,
/// coalescing concurrent scans for the same repository.
pub fn get_or_scan_repo(
    repo_root: &Path,
    timeout: Duration,
    force: bool,
) -> Result<Arc<RepoStatusData>, String> {
    let key = normalize_path_key(&repo_root.to_string_lossy());
    if key.is_empty() {
        return Err("Empty repository path".to_owned());
    }

    loop {
        let mut state = cache().state.lock().unwrap_or_else(|e| e.into_inner());

        // Check error cooldown unless explicitly forced.
        if !force {
            if let Some(&until) = state.error_cooldowns.get(&key) {
                if Instant::now() < until {
                    return Err("Repository scan in cooldown after previous error".to_owned());
                }
                state.error_cooldowns.remove(&key);
            }
        }

        // Check existing cache entry.
        if !force {
            if let Some(entry) = state.repos.get_mut(&key) {
                let age = entry.data.computed_at.elapsed();
                if age < FINGERPRINT_RECHECK_AGE {
                    entry.last_used = Instant::now();
                    return Ok(Arc::clone(&entry.data));
                }
                if age < MAX_CACHE_TTL {
                    let cached_fp = entry.data.fingerprint;
                    let cached_data = Arc::clone(&entry.data);
                    drop(state);

                    let current_fp = git_meta_fingerprint(repo_root);
                    if current_fp != 0 && current_fp == cached_fp {
                        let mut st2 = cache().state.lock().unwrap_or_else(|e| e.into_inner());
                        if let Some(e2) = st2.repos.get_mut(&key) {
                            e2.last_used = Instant::now();
                        }
                        return Ok(cached_data);
                    }

                    // Fingerprint changed -> re-acquire and proceed to rescan.
                    state = cache().state.lock().unwrap_or_else(|e| e.into_inner());
                }
            }
        }

        // Wait if another worker is already scanning this exact repository.
        if state.in_flight.contains(&key) {
            while state.in_flight.contains(&key) {
                state = cache().cv.wait(state).unwrap_or_else(|e| e.into_inner());
            }
            if !force {
                if let Some(entry) = state.repos.get_mut(&key) {
                    if entry.data.computed_at.elapsed() < MAX_CACHE_TTL {
                        entry.last_used = Instant::now();
                        return Ok(Arc::clone(&entry.data));
                    }
                }
            }
            continue;
        }

        state.in_flight.insert(key.clone());
        drop(state);
        break;
    }

    let mut guard = InFlightGuard {
        key: key.clone(),
        active: true,
    };

    // Run `git status` outside the lock.
    let result = scan_repo(repo_root, timeout);

    let mut state = cache().state.lock().unwrap_or_else(|e| e.into_inner());
    state.in_flight.remove(&key);
    guard.active = false;

    let out = match result {
        Ok(data) => {
            state.error_cooldowns.remove(&key);
            let arc = Arc::new(data);
            if state.repos.len() >= MAX_REPO_CACHE && !state.repos.contains_key(&key) {
                if let Some(oldest_key) = state
                    .repos
                    .iter()
                    .min_by_key(|(_, v)| v.last_used)
                    .map(|(k, _)| k.clone())
                {
                    state.repos.remove(&oldest_key);
                }
            }
            state.repos.insert(
                key,
                CachedRepo {
                    data: Arc::clone(&arc),
                    last_used: Instant::now(),
                },
            );
            Ok(arc)
        }
        Err(err) => {
            let now = Instant::now();
            if state.error_cooldowns.len() >= MAX_REPO_CACHE * 2 {
                state.error_cooldowns.retain(|_, until| *until > now);
            }
            state
                .error_cooldowns
                .insert(key, now + ERROR_COOLDOWN);
            Err(err)
        }
    };

    cache().cv.notify_all();
    out
}

/// Returns true when `rel_posix_path` (or any ancestor prefix) is already known to be
/// `.gitignore`-matched in the cached snapshot for `repo_root_key`.
pub fn is_known_ignored(repo_root_key: &str, rel_posix_path: &str) -> bool {
    if repo_root_key.is_empty() || rel_posix_path.is_empty() {
        return false;
    }
    let state = cache().state.lock().unwrap_or_else(|e| e.into_inner());
    let Some(entry) = state.repos.get(repo_root_key) else {
        return false;
    };
    let set = &entry.data.ignored_paths;
    if set.is_empty() {
        return false;
    }
    if set.contains(rel_posix_path) {
        return true;
    }
    let mut cur = rel_posix_path;
    while let Some(idx) = cur.rfind('/') {
        cur = &cur[..idx];
        if set.contains(cur) {
            return true;
        }
    }
    false
}

/// Invalidates only the cached status snapshot & cooldown for `repo_root`,
/// preserving directory-to-repo discovery entries.
pub fn invalidate_repo_only(repo_root: &str) {
    let key = normalize_path_key(repo_root);
    if key.is_empty() {
        return;
    }
    let mut state = cache().state.lock().unwrap_or_else(|e| e.into_inner());
    state.repos.remove(&key);
    state.error_cooldowns.remove(&key);
}

/// Invalidates cached repository status and discovery records overlapping `path`.
pub fn invalidate_path(path: &str) {
    let target = normalize_path_key(path);
    if target.is_empty() {
        return;
    }

    let mut state = cache().state.lock().unwrap_or_else(|e| e.into_inner());
    #[cfg(windows)]
    let sep = '\\';
    #[cfg(not(windows))]
    let sep = '/';

    let with_sep = |base: &str| {
        if base.ends_with(sep) {
            base.to_owned()
        } else {
            format!("{base}{sep}")
        }
    };
    let target_prefix = with_sep(&target);

    let overlaps = |k: &str| {
        k == target
            || k.starts_with(&target_prefix)
            || target.starts_with(&with_sep(k))
    };

    state.repos.retain(|k, _| !overlaps(k));
    state.roots.retain(|k, _| !overlaps(k));
    state.error_cooldowns.retain(|k, _| !overlaps(k));
}

/// Clears all cached repository statuses, discovery lookups, and error cooldowns.
pub fn clear_all() {
    let mut state = cache().state.lock().unwrap_or_else(|e| e.into_inner());
    state.repos.clear();
    state.roots.clear();
    state.error_cooldowns.clear();
}
