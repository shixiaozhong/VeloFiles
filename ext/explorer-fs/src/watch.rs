//! Real-time directory change watcher backed by Windows `ReadDirectoryChangesW`
//! with overlapped I/O and immediate cancel-on-stop semantics.

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

#[cfg(windows)]
use std::collections::HashMap;

#[cfg(windows)]
use std::ffi::c_void;
#[cfg(windows)]
use std::os::windows::ffi::OsStrExt;
#[cfg(windows)]
use std::path::Path;
#[cfg(windows)]
use std::thread::{self, JoinHandle};

static CHANGE_SEQ: AtomicU64 = AtomicU64::new(0);
static TAKEN_SEQ: AtomicU64 = AtomicU64::new(0);

fn dirty_dirs() -> &'static Mutex<HashSet<String>> {
    static DIRTY: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    DIRTY.get_or_init(|| Mutex::new(HashSet::new()))
}

// A reconnected directory may contain files that predate the new subscription.
// Consumers must rebuild their baseline before acting on further arrivals.
fn rebound_dirs() -> &'static Mutex<HashSet<String>> {
    static REBOUND: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    REBOUND.get_or_init(|| Mutex::new(HashSet::new()))
}

pub fn take_rebound_dirs() -> Vec<String> {
    rebound_dirs()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .drain()
        .collect()
}

fn normalize_key(path: &str) -> String {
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

#[cfg(windows)]
mod win {
    use super::*;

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
        | 0x0000_0004 // FILE_NOTIFY_CHANGE_ATTRIBUTES
        | 0x0000_0008 // FILE_NOTIFY_CHANGE_SIZE
        | 0x0000_0010; // FILE_NOTIFY_CHANGE_LAST_WRITE
    const WAIT_OBJECT_0: u32 = 0;
    const WAIT_TIMEOUT: u32 = 258;
    const HEALTH_INTERVAL: u32 = if cfg!(test) { 100 } else { 2_000 };
    /// Change buffer per request. 16 KB overflows on folders with thousands of entries.
    const WATCH_BUFFER_BYTES: usize = 64 * 1024;
    /// `GetOverlappedResult` reports a dropped change buffer with these errors. Redirected
    /// (SMB/NAS) paths also answer every change-notify request with `ERROR_MORE_DATA` at once,
    /// even when nothing changed, which the watcher must treat as "notifications unavailable".
    const ERROR_MORE_DATA: u32 = 234;
    const ERROR_NOTIFY_ENUM_DIR: u32 = 1022;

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

    pub(super) struct DirWatcher {
        pub(super) recursive: bool,
        stop_flag: Arc<AtomicBool>,
        stop_event: isize,
        thread: Option<JoinHandle<()>>,
    }

    impl DirWatcher {
        pub(super) fn spawn(path: String, key: String, recursive: bool) -> Option<Self> {
            let wide: Vec<u16> = Path::new(&path)
                .as_os_str()
                .encode_wide()
                .chain(Some(0))
                .collect();
            let io_event = unsafe { CreateEventW(std::ptr::null_mut(), 1, 0, std::ptr::null()) };
            if io_event == 0 {
                return None;
            }

            let stop_event = unsafe { CreateEventW(std::ptr::null_mut(), 1, 0, std::ptr::null()) };
            if stop_event == 0 {
                unsafe {
                    CloseHandle(io_event);
                }
                return None;
            }

            let stop_flag = Arc::new(AtomicBool::new(false));
            let loop_stop_flag = Arc::clone(&stop_flag);

            let thread = match thread::Builder::new()
                .name("velofiles-dir-watch".into())
                .spawn(move || {
                    // The stop event interrupts both a pending read and retry backoff.
                    let mut retry = 0u32;
                    let mut reconnecting = false;
                    while !loop_stop_flag.load(Ordering::Acquire) {
                        if let Some(dir) = open_dir(&wide) {
                            let outcome = watch_loop(
                                dir,
                                io_event,
                                stop_event,
                                &loop_stop_flag,
                                &key,
                                recursive,
                                &wide,
                                reconnecting,
                            );
                            unsafe {
                                CloseHandle(dir);
                            }
                            if loop_stop_flag.load(Ordering::Acquire) {
                                break;
                            }
                            match outcome {
                                WatchExit::Stopped | WatchExit::Unsupported => break,
                                WatchExit::Lost => {
                                    // A working watch broke (handle unbound or read error): refresh
                                    // once, then reconnect with backoff. The successful re-arm
                                    // reports a rebound so consumers rebuild their baseline.
                                    reconnecting = true;
                                    retry = 0;
                                    mark_dirty(&key);
                                }
                            }
                        } else {
                            if loop_stop_flag.load(Ordering::Acquire) {
                                break;
                            }
                            // The directory does not exist right now: refresh once so a pane
                            // showing it notices, then keep retrying with backoff and report a
                            // rebound if it appears again.
                            if !reconnecting {
                                reconnecting = true;
                                mark_dirty(&key);
                            }
                        }
                        let delay = retry_delay_ms(retry);
                        retry = retry.saturating_add(1);
                        if unsafe { WaitForMultipleObjects(1, &stop_event, 0, delay) }
                            != WAIT_TIMEOUT
                        {
                            break;
                        }
                    }
                    unsafe {
                        CloseHandle(io_event);
                    }
                }) {
                Ok(t) => t,
                Err(_) => {
                    unsafe {
                        CloseHandle(stop_event);
                        CloseHandle(io_event);
                    }
                    return None;
                }
            };

            Some(Self {
                recursive,
                stop_flag,
                stop_event,
                thread: Some(thread),
            })
        }

        pub(super) fn signal_stop(&self) {
            self.stop_flag.store(true, Ordering::Release);
            unsafe {
                SetEvent(self.stop_event);
            }
        }

        pub(super) fn stop(mut self) {
            self.signal_stop();
            if let Some(handle) = self.thread.take() {
                let _ = handle.join();
            }
            unsafe {
                CloseHandle(self.stop_event);
            }
        }
    }

    fn open_dir(wide: &[u16]) -> Option<isize> {
        let handle = unsafe {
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
        (handle != INVALID_HANDLE_VALUE && handle != 0).then_some(handle)
    }

    fn directory_id(handle: isize) -> Option<(u32, u32, u32)> {
        use windows::Win32::Foundation::HANDLE;
        use windows::Win32::Storage::FileSystem::{
            BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle,
        };
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        unsafe { GetFileInformationByHandle(HANDLE(handle as *mut c_void), &mut info) }.ok()?;
        Some((
            info.dwVolumeSerialNumber,
            info.nFileIndexHigh,
            info.nFileIndexLow,
        ))
    }

    fn still_bound(wide: &[u16], original: Option<(u32, u32, u32)>) -> bool {
        let Some(current) = open_dir(wide) else {
            return false;
        };
        let id = directory_id(current);
        unsafe {
            CloseHandle(current);
        }
        id == original
    }

    fn retry_delay_ms(retry: u32) -> u32 {
        250u32 << retry.min(5)
    }

    /// What a failed `ReadDirectoryChangesW` completion means for the watch.
    #[derive(Debug, PartialEq)]
    pub(super) enum ReadFailure {
        /// Buffer overflow on a healthy watch: contents were dropped, but something changed.
        Changed,
        /// Repeated overflow after a working subscription. Keep the handle, but pace retries.
        Backoff(u32),
        /// A previously healthy watch failed; reconnect.
        Lost,
        /// Notifications appear unavailable on this location; stop watching quietly.
        Unsupported,
        /// First immediate failure; try once more before giving up.
        Retry,
    }

    #[derive(Default)]
    pub(super) struct ReadHealth {
        healthy: bool,
        failures: u32,
    }

    impl ReadHealth {
        // A real notification or a read that stayed pending proves the subscription
        // is working again. Report any changes coalesced during backoff.
        pub(super) fn recovered(&mut self) -> bool {
            let missed_changes = self.healthy && self.failures >= 2;
            self.healthy = true;
            self.failures = 0;
            missed_changes
        }

        pub(super) fn failure(&mut self, err: u32) -> ReadFailure {
            self.failures = self.failures.saturating_add(1);
            if !self.healthy {
                return if self.failures == 1 {
                    ReadFailure::Retry
                } else {
                    ReadFailure::Unsupported
                };
            }
            if err != ERROR_MORE_DATA && err != ERROR_NOTIFY_ENUM_DIR {
                return ReadFailure::Lost;
            }
            if self.failures == 1 {
                ReadFailure::Changed
            } else {
                ReadFailure::Backoff(retry_delay_ms(self.failures - 2))
            }
        }
    }

    /// How a single watch session ended.
    enum WatchExit {
        /// Stop requested by the caller.
        Stopped,
        /// A working watch broke (directory unbound/replaced, or the read failed); the caller
        /// should mark the directory dirty and reconnect.
        Lost,
        /// The location cannot deliver change notifications: requests fail immediately on
        /// every attempt (some SMB/NAS shares answer every change-notify with ERROR_MORE_DATA).
        /// Retrying would spin and keep the folder permanently reloading, so the caller stops.
        Unsupported,
    }

    fn watch_loop(
        dir_handle: isize,
        io_event: isize,
        stop_event: isize,
        stop_flag: &AtomicBool,
        key: &str,
        recursive: bool,
        wide: &[u16],
        reconnecting: bool,
    ) -> WatchExit {
        let identity = directory_id(dir_handle);
        let mut armed = false;
        let mut health = ReadHealth::default();
        let mut checked = std::time::Instant::now();
        let mut buf = vec![0u8; WATCH_BUFFER_BYTES];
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
                return WatchExit::Stopped;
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
                    buf.as_mut_ptr().cast::<c_void>(),
                    buf.len() as u32,
                    if recursive { 1 } else { 0 },
                    NOTIFY_FILTER,
                    std::ptr::null_mut(),
                    &mut *overlapped as *mut Overlapped,
                    std::ptr::null(),
                )
            };
            if ok == 0 {
                return if armed || !still_bound(wide, identity) {
                    WatchExit::Lost
                } else {
                    WatchExit::Unsupported
                };
            }

            if !armed && reconnecting {
                rebound_dirs()
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .insert(key.to_owned());
                mark_dirty(key);
            }
            armed = true;
            // Keep the same overlapped read alive across health checks. A renamed
            // directory handle still reports changes, but now at the wrong path.
            let wait = loop {
                let result =
                    unsafe { WaitForMultipleObjects(2, handles.as_ptr(), 0, HEALTH_INTERVAL) };
                if result == WAIT_OBJECT_0 {
                    break result;
                }
                if result == WAIT_TIMEOUT
                    || checked.elapsed().as_millis() >= HEALTH_INTERVAL as u128
                {
                    if !still_bound(wide, identity) {
                        break WAIT_TIMEOUT;
                    }
                    // A path identity check alone says nothing about the notification
                    // stream. In particular, the retry delay also advances this clock.
                    if result == WAIT_TIMEOUT && health.recovered() {
                        mark_dirty(key);
                    }
                    checked = std::time::Instant::now();
                }
                if result != WAIT_TIMEOUT {
                    break result;
                }
            };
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
                    let err = std::io::Error::last_os_error().raw_os_error().unwrap_or(0) as u32;
                    match health.failure(err) {
                        ReadFailure::Changed => {
                            // Change buffer overflowed: contents were dropped, but the directory
                            // did change. Refresh once and re-arm.
                            mark_dirty(key);
                            continue;
                        }
                        ReadFailure::Backoff(delay) => {
                            if unsafe { WaitForMultipleObjects(1, &stop_event, 0, delay) }
                                != WAIT_TIMEOUT
                            {
                                return WatchExit::Stopped;
                            }
                            continue;
                        }
                        ReadFailure::Lost => return WatchExit::Lost,
                        ReadFailure::Unsupported => {
                            return if still_bound(wide, identity) {
                                WatchExit::Unsupported
                            } else {
                                WatchExit::Lost
                            };
                        }
                        ReadFailure::Retry => continue,
                    }
                }
                // Even if transferred == 0 (kernel buffer overflow), directory changed.
                health.recovered();
                mark_dirty(key);
            } else {
                // Stop requested (WAIT_OBJECT_0), an unexpected wait error, or the health check
                // found the directory unbound: cancel pending I/O and wait for completion so the
                // kernel never writes into freed `buf`/`overlapped`.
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
                if wait == WAIT_OBJECT_0 || stop_flag.load(Ordering::Acquire) {
                    return WatchExit::Stopped;
                }
                // The root can be replaced before the first notification or health check.
                // Reopen by path even when this handle never delivered a successful read.
                return WatchExit::Lost;
            }
        }
    }

    fn mark_dirty(key: &str) {
        if let Ok(mut set) = dirty_dirs().lock() {
            set.insert(key.to_owned());
        }
        CHANGE_SEQ.fetch_add(1, Ordering::Release);
    }

    pub(super) fn watchers() -> &'static Mutex<HashMap<String, DirWatcher>> {
        static WATCHERS: OnceLock<Mutex<HashMap<String, DirWatcher>>> = OnceLock::new();
        WATCHERS.get_or_init(|| Mutex::new(HashMap::new()))
    }

    pub(super) static WATCHER_GEN: AtomicU64 = AtomicU64::new(0);

    pub(super) fn stop_watchers(list: Vec<DirWatcher>, sync_join: bool) {
        if list.is_empty() {
            return;
        }
        for w in &list {
            w.signal_stop();
        }
        if sync_join {
            for w in list {
                w.stop();
            }
        } else {
            let _ = thread::Builder::new()
                .name("velofiles-dir-watch-stop".into())
                .spawn(move || {
                    for w in list {
                        w.stop();
                    }
                });
        }
    }
}

/// Replaces the active set of watched directories, starting new watchers and stopping
/// obsolete ones cleanly so handles are never leaked when navigating away.
pub fn set_watched_dirs(paths: Vec<String>) {
    set_watched_dirs_ex(paths, Vec::new());
}

/// Replaces the active set of watched directories, supporting both immediate-only (`paths`)
/// and subtree-recursive (`recursive_paths`) OS directory watchers.
pub fn set_watched_dirs_ex(paths: Vec<String>, recursive_paths: Vec<String>) {
    #[cfg(windows)]
    {
        let epoch = win::WATCHER_GEN.fetch_add(1, Ordering::AcqRel) + 1;
        let mut desired: HashMap<String, (String, bool)> = HashMap::new();
        for p in paths {
            let key = normalize_key(&p);
            if !key.is_empty() {
                desired.entry(key).or_insert((p, false));
            }
        }
        for p in recursive_paths {
            let key = normalize_key(&p);
            if !key.is_empty() {
                desired
                    .entry(key)
                    .and_modify(|e| e.1 = true)
                    .or_insert((p, true));
            }
        }

        let mut to_stop = Vec::new();
        let mut to_start = Vec::new();

        if let Ok(mut map) = win::watchers().lock() {
            let obsolete: Vec<String> = map
                .iter()
                .filter(|(k, w)| match desired.get(*k) {
                    Some((_, rec)) => w.recursive != *rec,
                    None => true,
                })
                .map(|(k, _)| k.clone())
                .collect();
            for k in obsolete {
                if let Some(w) = map.remove(&k) {
                    to_stop.push(w);
                }
            }
            for (k, (raw, rec)) in desired {
                if !map.contains_key(&k) {
                    to_start.push((k, raw, rec));
                }
            }
        }

        // Stop removed watchers off the caller/UI thread so rapid folder switching never stalls on join().
        win::stop_watchers(to_stop, cfg!(test));

        if to_start.is_empty() {
            return;
        }

        let spawn_and_insert = move || {
            let mut started = Vec::new();
            for (k, raw, rec) in to_start {
                if win::WATCHER_GEN.load(Ordering::Acquire) != epoch {
                    break;
                }
                if let Some(w) = win::DirWatcher::spawn(raw, k.clone(), rec) {
                    started.push((k, w));
                }
            }

            if started.is_empty() {
                return;
            }

            let mut discarded = Vec::new();
            if let Ok(mut map) = win::watchers().lock() {
                if win::WATCHER_GEN.load(Ordering::Acquire) != epoch {
                    discarded.extend(started.into_iter().map(|(_, w)| w));
                } else {
                    for (k, w) in started {
                        if let Some(old) = map.insert(k, w) {
                            discarded.push(old);
                        }
                    }
                }
            } else {
                discarded.extend(started.into_iter().map(|(_, w)| w));
            }
            win::stop_watchers(discarded, cfg!(test));
        };

        if cfg!(test) {
            spawn_and_insert();
        } else {
            let _ = thread::Builder::new()
                .name("velofiles-dir-watch-open".into())
                .spawn(spawn_and_insert);
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (paths, recursive_paths);
    }
}

/// Returns normalized paths of watched directories that changed since the last call.
/// Lock-free when no changes occurred.
pub fn take_dir_changes() -> Vec<String> {
    let seq = CHANGE_SEQ.load(Ordering::Acquire);
    if seq == TAKEN_SEQ.load(Ordering::Relaxed) {
        return Vec::new();
    }
    TAKEN_SEQ.store(seq, Ordering::Relaxed);
    match dirty_dirs().lock() {
        Ok(mut set) => set.drain().collect(),
        Err(_) => Vec::new(),
    }
}

/// Stops active directory watchers whose root equals or is nested under any path in `paths`,
/// releasing Windows directory handles synchronously before deletion without disturbing unrelated watchers.
pub fn unwatch_under(paths: &[String]) {
    if paths.is_empty() {
        return;
    }
    let prefixes: Vec<String> = paths
        .iter()
        .map(|p| normalize_key(p))
        .filter(|k| !k.is_empty())
        .collect();
    if prefixes.is_empty() {
        return;
    }

    #[cfg(windows)]
    {
        let mut to_stop = Vec::new();
        if let Ok(mut map) = win::watchers().lock() {
            let matching: Vec<String> = map
                .keys()
                .filter(|k| {
                    prefixes.iter().any(|pref| {
                        *k == pref
                            || (k.starts_with(pref.as_str())
                                && k.as_bytes().get(pref.len()) == Some(&b'\\'))
                    })
                })
                .cloned()
                .collect();
            for k in matching {
                if let Some(w) = map.remove(&k) {
                    rebound_dirs()
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .insert(k);
                    to_stop.push(w);
                }
            }
        }
        win::stop_watchers(to_stop, true);
    }
    #[cfg(not(windows))]
    {
        let _ = prefixes;
    }
}

/// Stops all active directory watchers and releases their OS handles immediately.
pub fn stop_all_watchers() {
    let _ = take_rebound_dirs();
    #[cfg(windows)]
    {
        win::WATCHER_GEN.fetch_add(1, Ordering::AcqRel);
        let removed: Vec<win::DirWatcher> = match win::watchers().lock() {
            Ok(mut map) => map.drain().map(|(_, w)| w).collect(),
            Err(_) => Vec::new(),
        };
        // Offload thread joins off the UI thread during app quit so slow/stalled
        // filesystem redirectors (e.g. WSL/SMB) can never deadlock process shutdown.
        win::stop_watchers(removed, cfg!(test));
    }
    if let Ok(mut set) = dirty_dirs().lock() {
        set.clear();
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::win::{ReadFailure, ReadHealth};

    #[test]
    fn classifies_change_notification_failures() {
        for err in [234, 1022, 5] {
            let mut health = ReadHealth::default();
            assert_eq!(health.failure(err), ReadFailure::Retry);
            assert_eq!(health.failure(err), ReadFailure::Unsupported);
        }
        let mut health = ReadHealth::default();
        health.recovered();
        assert_eq!(health.failure(5), ReadFailure::Lost);
    }

    #[test]
    fn repeated_overflow_after_success_backs_off_until_recovery() {
        let mut health = ReadHealth::default();
        assert!(!health.recovered());
        assert_eq!(health.failure(234), ReadFailure::Changed);
        for delay in [250, 500, 1000, 2000, 4000, 8000, 8000] {
            assert_eq!(health.failure(234), ReadFailure::Backoff(delay));
        }
        assert!(health.recovered());
        assert!(!health.recovered());
        assert_eq!(health.failure(1022), ReadFailure::Changed);
        assert_eq!(health.failure(1022), ReadFailure::Backoff(250));
        assert_eq!(health.failure(5), ReadFailure::Lost);
    }
}
