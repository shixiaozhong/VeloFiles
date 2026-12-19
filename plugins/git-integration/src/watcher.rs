//! Debounced recursive Git repository watcher backed by Windows `ReadDirectoryChangesW`
//! with overlapped I/O, immediate cancel-on-stop handle release, and `.gitignore` / `.git`
//! noise filtering.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use crate::cache;
use crate::discovery::{normalize_path_key, normalize_rel_key, resolve_git_dir};

const MAX_WATCHED_REPOS: usize = 16;
const DEBOUNCE_QUIET: Duration = Duration::from_millis(320);
const DEBOUNCE_MAX_WAIT: Duration = Duration::from_millis(1400);

struct DirtyWindow {
    repo_root: String,
    first_at: Instant,
    last_at: Instant,
}

fn pending_dirty() -> &'static Mutex<HashMap<String, DirtyWindow>> {
    static MAP: OnceLock<Mutex<HashMap<String, DirtyWindow>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

fn mark_repo_dirty(repo_key: &str, repo_root: &str) {
    let now = Instant::now();
    let mut map = pending_dirty().lock().unwrap_or_else(|e| e.into_inner());
    map.entry(repo_key.to_owned())
        .and_modify(|win| {
            win.last_at = now;
        })
        .or_insert(DirtyWindow {
            repo_root: repo_root.to_owned(),
            first_at: now,
            last_at: now,
        });
}

/// Determines whether a filesystem event relative to a watched repo root (or linked `gitdir`)
/// should be filtered out to prevent build-artifact or lockfile churn.
pub(crate) fn should_ignore_event(repo_key: &str, raw_rel: &str, is_external_gitdir: bool) -> bool {
    let unified = raw_rel.replace('\\', "/");
    let rel = normalize_rel_key(&unified);
    if rel.is_empty() {
        return true;
    }

    if is_external_gitdir {
        return is_noisy_git_meta_path(&rel);
    }

    if rel == ".git" {
        return true;
    }
    if let Some(git_sub) = rel.strip_prefix(".git/") {
        return is_noisy_git_meta_path(git_sub);
    }

    // Drop events under paths already known to be `.gitignore`-matched (e.g. `target/`, `node_modules/`).
    cache::is_known_ignored(repo_key, &rel)
}

fn is_noisy_git_meta_path(git_sub: &str) -> bool {
    if git_sub.is_empty() {
        return true;
    }
    if git_sub == "objects"
        || git_sub.starts_with("objects/")
        || git_sub == "logs"
        || git_sub.starts_with("logs/")
        || git_sub == "hooks"
        || git_sub.starts_with("hooks/")
        || git_sub == "info"
        || git_sub.starts_with("info/")
        || git_sub.ends_with(".lock")
        || git_sub == "gc.pid"
        || git_sub == "commit_editmsg"
    {
        return true;
    }
    false
}

/// Parses Windows `FILE_NOTIFY_INFORMATION` records from a raw `ReadDirectoryChangesW` buffer.
pub(crate) fn parse_notify_filenames(buf: &[u8], transferred: usize) -> Vec<String> {
    let limit = transferred.min(buf.len());
    let mut out = Vec::new();
    let mut offset: usize = 0;

    while offset + 12 <= limit {
        let next_entry = u32::from_le_bytes([
            buf[offset],
            buf[offset + 1],
            buf[offset + 2],
            buf[offset + 3],
        ]) as usize;
        let name_len_bytes = u32::from_le_bytes([
            buf[offset + 8],
            buf[offset + 9],
            buf[offset + 10],
            buf[offset + 11],
        ]) as usize;

        let name_start = offset + 12;
        let name_end = name_start.saturating_add(name_len_bytes);
        if name_end <= limit && name_len_bytes >= 2 {
            let u16_count = name_len_bytes / 2;
            let mut wide = Vec::with_capacity(u16_count);
            for i in 0..u16_count {
                let p = name_start + i * 2;
                wide.push(u16::from_le_bytes([buf[p], buf[p + 1]]));
            }
            if let Ok(name) = String::from_utf16(&wide) {
                if !name.is_empty() {
                    out.push(name);
                }
            }
        }

        if next_entry == 0 {
            break;
        }
        let next_offset = offset.saturating_add(next_entry);
        if next_offset <= offset || next_offset > limit {
            break;
        }
        offset = next_offset;
    }

    out
}

#[cfg(windows)]
mod win {
    use super::*;
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::thread::{self, JoinHandle};

    const INVALID_HANDLE_VALUE: isize = -1;
    const FILE_LIST_DIRECTORY: u32 = 0x0001;
    const FILE_SHARE_READ: u32 = 0x0000_0001;
    const FILE_SHARE_WRITE: u32 = 0x0000_0002;
    const FILE_SHARE_DELETE: u32 = 0x0000_0004;
    const OPEN_EXISTING: u32 = 3;
    const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
    const FILE_FLAG_OVERLAPPED: u32 = 0x4000_0000;
    const NOTIFY_FILTER: u32 = 0x0000_0001 // FILE_NOTIFY_CHANGE_FILE_NAME
        | 0x0000_0002 // FILE_NOTIFY_CHANGE_DIR_NAME
        | 0x0000_0008 // FILE_NOTIFY_CHANGE_SIZE
        | 0x0000_0010; // FILE_NOTIFY_CHANGE_LAST_WRITE
    const WAIT_OBJECT_0: u32 = 0;
    const INFINITE: u32 = 0xFFFF_FFFF;

    #[repr(C)]
    struct Overlapped {
        internal: usize,
        internal_high: usize,
        offset: u32,
        offset_high: u32,
        h_event: isize,
    }

    unsafe extern "system" {
        fn CreateFileW(
            lp_file_name: *const u16,
            dw_desired_access: u32,
            dw_share_mode: u32,
            lp_security_attributes: *mut c_void,
            dw_creation_disposition: u32,
            dw_flags_and_attributes: u32,
            h_template_file: *mut c_void,
        ) -> isize;
        fn CreateEventW(
            lp_event_attributes: *mut c_void,
            b_manual_reset: i32,
            b_initial_state: i32,
            lp_name: *const u16,
        ) -> isize;
        fn SetEvent(h_event: isize) -> i32;
        fn ResetEvent(h_event: isize) -> i32;
        fn CloseHandle(h_object: isize) -> i32;
        fn CancelIoEx(h_file: isize, lp_overlapped: *const Overlapped) -> i32;
        fn ReadDirectoryChangesW(
            h_directory: isize,
            lp_buffer: *mut c_void,
            n_buffer_length: u32,
            b_watch_subtree: i32,
            dw_notify_filter: u32,
            lp_bytes_returned: *mut u32,
            lp_overlapped: *mut Overlapped,
            lp_completion_routine: *const c_void,
        ) -> i32;
        fn GetOverlappedResult(
            h_file: isize,
            lp_overlapped: *const Overlapped,
            lp_number_of_bytes_transferred: *mut u32,
            b_wait: i32,
        ) -> i32;
        fn WaitForMultipleObjects(
            n_count: u32,
            lp_handles: *const isize,
            b_wait_all: i32,
            dw_milliseconds: u32,
        ) -> u32;
    }

    struct SubtreeWatcher {
        stop_flag: Arc<AtomicBool>,
        stop_event: isize,
        thread: Option<JoinHandle<()>>,
    }

    impl SubtreeWatcher {
        fn spawn(
            watch_dir: &Path,
            repo_key: String,
            repo_root: String,
            is_external_gitdir: bool,
        ) -> Option<Self> {
            if !watch_dir.is_dir() {
                return None;
            }
            let wide: Vec<u16> = watch_dir.as_os_str().encode_wide().chain(Some(0)).collect();
            let dir_handle = unsafe {
                CreateFileW(
                    wide.as_ptr(),
                    FILE_LIST_DIRECTORY,
                    FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                    std::ptr::null_mut(),
                    OPEN_EXISTING,
                    FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OVERLAPPED,
                    std::ptr::null_mut(),
                )
            };
            if dir_handle == INVALID_HANDLE_VALUE || dir_handle == 0 {
                return None;
            }

            let io_event = unsafe { CreateEventW(std::ptr::null_mut(), 1, 0, std::ptr::null()) };
            if io_event == 0 {
                unsafe {
                    CloseHandle(dir_handle);
                }
                return None;
            }

            let stop_event = unsafe { CreateEventW(std::ptr::null_mut(), 1, 0, std::ptr::null()) };
            if stop_event == 0 {
                unsafe {
                    CloseHandle(io_event);
                    CloseHandle(dir_handle);
                }
                return None;
            }

            let stop_flag = Arc::new(AtomicBool::new(false));
            let loop_stop_flag = Arc::clone(&stop_flag);

            let thread = match thread::Builder::new()
                .name("velofiles-git-watch".into())
                .spawn(move || {
                    watch_loop(
                        dir_handle,
                        io_event,
                        stop_event,
                        loop_stop_flag,
                        repo_key,
                        repo_root,
                        is_external_gitdir,
                    );
                }) {
                Ok(t) => t,
                Err(_) => {
                    unsafe {
                        CloseHandle(stop_event);
                        CloseHandle(io_event);
                        CloseHandle(dir_handle);
                    }
                    return None;
                }
            };

            Some(Self {
                stop_flag,
                stop_event,
                thread: Some(thread),
            })
        }

        fn signal_stop(&self) {
            self.stop_flag.store(true, Ordering::Release);
            unsafe {
                SetEvent(self.stop_event);
            }
        }

        fn stop(mut self) {
            self.signal_stop();
            if let Some(handle) = self.thread.take() {
                let _ = handle.join();
            }
            unsafe {
                CloseHandle(self.stop_event);
            }
        }
    }

    fn watch_loop(
        dir_handle: isize,
        io_event: isize,
        stop_event: isize,
        stop_flag: Arc<AtomicBool>,
        repo_key: String,
        repo_root: String,
        is_external_gitdir: bool,
    ) {
        // 32 KB DWORD-aligned buffer reduces overflow frequency on bulk checkouts while satisfying ReadDirectoryChangesW alignment.
        let mut buf_u32 = vec![0u32; 8 * 1024];
        let buf_byte_len = (buf_u32.len() * std::mem::size_of::<u32>()) as u32;
        let mut overlapped = Box::new(Overlapped {
            internal: 0,
            internal_high: 0,
            offset: 0,
            offset_high: 0,
            h_event: io_event,
        });
        // Place `stop_event` at index 0 so Win32 `WaitForMultipleObjects` always prioritizes
        // stop requests over a continuous write flood on `io_event`.
        let handles = [stop_event, io_event];

        loop {
            if stop_flag.load(Ordering::Acquire) {
                break;
            }
            overlapped.internal = 0;
            overlapped.internal_high = 0;
            overlapped.offset = 0;
            overlapped.offset_high = 0;
            overlapped.h_event = io_event;

            unsafe {
                ResetEvent(io_event);
            }

            let ok = unsafe {
                ReadDirectoryChangesW(
                    dir_handle,
                    buf_u32.as_mut_ptr().cast::<c_void>(),
                    buf_byte_len,
                    1, // watch entire repository subtree
                    NOTIFY_FILTER,
                    std::ptr::null_mut(),
                    &mut *overlapped as *mut Overlapped,
                    std::ptr::null(),
                )
            };
            if ok == 0 {
                break;
            }

            let wait = unsafe { WaitForMultipleObjects(2, handles.as_ptr(), 0, INFINITE) };
            if wait == WAIT_OBJECT_0 + 1 && !stop_flag.load(Ordering::Acquire) {
                let mut transferred: u32 = 0;
                let got = unsafe {
                    GetOverlappedResult(
                        dir_handle,
                        &*overlapped as *const Overlapped,
                        &mut transferred,
                        0,
                    )
                };
                if got == 0 {
                    mark_repo_dirty(&repo_key, &repo_root);
                    break;
                }

                if transferred == 0 {
                    // Kernel buffer overflow (e.g. bulk checkout/rebase): always refresh repo.
                    mark_repo_dirty(&repo_key, &repo_root);
                } else {
                    let bytes = unsafe {
                        std::slice::from_raw_parts(
                            buf_u32.as_ptr().cast::<u8>(),
                            buf_byte_len as usize,
                        )
                    };
                    let names = parse_notify_filenames(bytes, transferred as usize);
                    let relevant = names.is_empty()
                        || names
                            .iter()
                            .any(|n| !should_ignore_event(&repo_key, n, is_external_gitdir));
                    if relevant {
                        mark_repo_dirty(&repo_key, &repo_root);
                    }
                }
            } else {
                unsafe {
                    CancelIoEx(dir_handle, &*overlapped as *const Overlapped);
                    let mut transferred: u32 = 0;
                    GetOverlappedResult(
                        dir_handle,
                        &*overlapped as *const Overlapped,
                        &mut transferred,
                        1,
                    );
                }
                break;
            }
        }

        unsafe {
            CloseHandle(io_event);
            CloseHandle(dir_handle);
        }
    }

    pub(super) struct RepoWatchGroup {
        watchers: Vec<SubtreeWatcher>,
    }

    impl RepoWatchGroup {
        fn spawn(repo_key: String, repo_root: String) -> Option<Self> {
            let root_path = Path::new(&repo_root);
            let mut watchers = Vec::new();
            let main_watcher =
                SubtreeWatcher::spawn(root_path, repo_key.clone(), repo_root.clone(), false)?;
            watchers.push(main_watcher);

            // Linked worktrees/submodules store `.git` metadata outside `repo_root`; watch that too.
            if let Some(git_dir) = resolve_git_dir(root_path) {
                let git_dir_key = normalize_path_key(&git_dir.to_string_lossy());
                let inside_prefix = if repo_key.ends_with('\\') {
                    repo_key.clone()
                } else {
                    format!("{repo_key}\\")
                };
                if !git_dir_key.is_empty()
                    && git_dir_key != repo_key
                    && !git_dir_key.starts_with(&inside_prefix)
                {
                    if let Some(meta_watcher) =
                        SubtreeWatcher::spawn(&git_dir, repo_key, repo_root, true)
                    {
                        watchers.push(meta_watcher);
                    }
                }
            }

            Some(Self { watchers })
        }

        fn signal_stop(&self) {
            for w in &self.watchers {
                w.signal_stop();
            }
        }

        fn stop(self) {
            for w in self.watchers {
                w.stop();
            }
        }
    }

    fn active_watchers() -> &'static Mutex<HashMap<String, RepoWatchGroup>> {
        static MAP: OnceLock<Mutex<HashMap<String, RepoWatchGroup>>> = OnceLock::new();
        MAP.get_or_init(|| Mutex::new(HashMap::new()))
    }

    static WATCHER_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

    fn stop_groups(groups: Vec<RepoWatchGroup>, sync_join: bool) {
        if groups.is_empty() {
            return;
        }
        for g in &groups {
            g.signal_stop();
        }
        if sync_join {
            for w in groups {
                w.stop();
            }
        } else {
            let _ = std::thread::Builder::new()
                .name("velofiles-git-watch-stop".to_owned())
                .spawn(move || {
                    for w in groups {
                        w.stop();
                    }
                });
        }
    }

    pub(super) fn set_watched_repos_impl(repo_roots: Vec<String>) {
        let epoch = WATCHER_GEN.fetch_add(1, std::sync::atomic::Ordering::AcqRel) + 1;
        let mut desired: HashMap<String, String> = HashMap::new();
        for p in repo_roots {
            if desired.len() >= MAX_WATCHED_REPOS {
                break;
            }
            let key = normalize_path_key(&p);
            if !key.is_empty() && !desired.contains_key(&key) {
                desired.insert(key, p);
            }
        }

        let mut to_stop = Vec::new();
        let mut to_start = Vec::new();

        {
            let mut active = active_watchers().lock().unwrap_or_else(|e| e.into_inner());
            let stale_keys: Vec<String> = active
                .keys()
                .filter(|k| !desired.contains_key(*k))
                .cloned()
                .collect();
            for k in stale_keys {
                if let Some(w) = active.remove(&k) {
                    to_stop.push(w);
                }
            }
            for (k, path) in desired {
                if !active.contains_key(&k) {
                    to_start.push((k, path));
                }
            }
        }

        // Offload thread joins off the UI thread (sync in unit tests so tempdir cleanup sees released handles).
        stop_groups(to_stop, cfg!(test));

        if to_start.is_empty() {
            return;
        }

        let spawn_and_insert = move || {
            let mut started = Vec::new();
            for (k, path) in to_start {
                if WATCHER_GEN.load(std::sync::atomic::Ordering::Acquire) != epoch {
                    break;
                }
                if let Some(group) = RepoWatchGroup::spawn(k.clone(), path) {
                    started.push((k, group));
                }
            }

            if !started.is_empty() {
                let mut discarded = Vec::new();
                {
                    let mut active = active_watchers().lock().unwrap_or_else(|e| e.into_inner());
                    if WATCHER_GEN.load(std::sync::atomic::Ordering::Acquire) != epoch {
                        discarded.extend(started.into_iter().map(|(_, g)| g));
                    } else {
                        for (k, group) in started {
                            if let Some(old) = active.insert(k, group) {
                                discarded.push(old);
                            }
                        }
                    }
                }
                stop_groups(discarded, cfg!(test));
            }
        };

        if cfg!(test) {
            spawn_and_insert();
        } else {
            let _ = std::thread::Builder::new()
                .name("velofiles-git-watch-open".to_owned())
                .spawn(spawn_and_insert);
        }
    }

    pub(super) fn stop_all_watchers_impl() {
        WATCHER_GEN.fetch_add(1, std::sync::atomic::Ordering::AcqRel);
        let drained: Vec<RepoWatchGroup> = {
            let mut active = active_watchers().lock().unwrap_or_else(|e| e.into_inner());
            active.drain().map(|(_, v)| v).collect()
        };
        stop_groups(drained, cfg!(test));
        let mut dirty = pending_dirty().lock().unwrap_or_else(|e| e.into_inner());
        dirty.clear();
    }

    pub(super) fn unwatch_under_impl(paths: &[String]) {
        if paths.is_empty() {
            return;
        }
        let targets: Vec<String> = paths
            .iter()
            .map(|p| normalize_path_key(p))
            .filter(|k| !k.is_empty())
            .collect();
        if targets.is_empty() {
            return;
        }
        let with_sep = |base: &str| {
            if base.ends_with('\\') {
                base.to_owned()
            } else {
                format!("{base}\\")
            }
        };
        let to_stop: Vec<RepoWatchGroup> = {
            let mut active = active_watchers().lock().unwrap_or_else(|e| e.into_inner());
            let matched: Vec<String> = active
                .keys()
                .filter(|k| {
                    let k_pref = with_sep(k);
                    targets.iter().any(|t| {
                        *k == t || k.starts_with(&with_sep(t)) || t.starts_with(&k_pref)
                    })
                })
                .cloned()
                .collect();
            matched
                .into_iter()
                .filter_map(|k| active.remove(&k))
                .collect()
        };
        // Synchronous join guarantees OS directory handles are closed before delete/trash runs.
        stop_groups(to_stop, true);
    }

    #[cfg(test)]
    pub(super) fn watched_repo_count_impl() -> u32 {
        let active = active_watchers().lock().unwrap_or_else(|e| e.into_inner());
        active.len() as u32
    }
}

#[cfg(not(windows))]
mod non_win {
    use super::*;

    pub(super) fn set_watched_repos_impl(_repo_roots: Vec<String>) {}

    pub(super) fn stop_all_watchers_impl() {
        let mut dirty = pending_dirty().lock().unwrap_or_else(|e| e.into_inner());
        dirty.clear();
    }

    pub(super) fn unwatch_under_impl(_paths: &[String]) {}

    #[cfg(test)]
    pub(super) fn watched_repo_count_impl() -> u32 {
        0
    }
}

/// Replaces the set of actively watched Git repository roots (bounded and cleanly releasing removed handles).
pub fn set_watched_repos(repo_roots: Vec<String>) {
    #[cfg(windows)]
    win::set_watched_repos_impl(repo_roots);
    #[cfg(not(windows))]
    non_win::set_watched_repos_impl(repo_roots);
}

/// Stops all active repository watchers immediately and releases every OS directory handle.
pub fn stop_all_watchers() {
    #[cfg(windows)]
    win::stop_all_watchers_impl();
    #[cfg(not(windows))]
    non_win::stop_all_watchers_impl();
}

/// Synchronously releases Git directory watcher handles overlapping any of `paths`.
pub fn unwatch_under(paths: &[String]) {
    #[cfg(windows)]
    win::unwatch_under_impl(paths);
    #[cfg(not(windows))]
    non_win::unwatch_under_impl(paths);
}

/// Returns the count of currently watched repository roots.
#[cfg(test)]
pub fn watched_repo_count() -> u32 {
    #[cfg(windows)]
    {
        win::watched_repo_count_impl()
    }
    #[cfg(not(windows))]
    {
        non_win::watched_repo_count_impl()
    }
}

/// Drains repository roots whose debounced change window has settled and invalidates their cached status.
pub fn take_dirty_repos() -> Vec<String> {
    let now = Instant::now();
    let ready: Vec<(String, String)> = {
        let mut map = pending_dirty().lock().unwrap_or_else(|e| e.into_inner());
        let keys: Vec<String> = map
            .iter()
            .filter_map(|(k, win)| {
                let quiet = now.duration_since(win.last_at) >= DEBOUNCE_QUIET;
                let max_wait = now.duration_since(win.first_at) >= DEBOUNCE_MAX_WAIT;
                if quiet || max_wait {
                    Some(k.clone())
                } else {
                    None
                }
            })
            .collect();
        keys.into_iter()
            .filter_map(|k| map.remove(&k).map(|win| (k, win.repo_root)))
            .collect()
    };

    for (_, root) in &ready {
        cache::invalidate_repo_only(root);
    }

    ready.into_iter().map(|(_, root)| root).collect()
}
