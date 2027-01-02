//! Standalone Windows Background Index Service (`VeloFilesIndexService.exe`).
//!
//! Runs under `LocalSystem` via Windows SCM to maintain a real-time full-disk NTFS MFT + USN
//! Journal file index and serve millisecond queries to the non-elevated VeloFiles UI over
//! a local-only Named Pipe (`\\.\pipe\velofiles-index-v1`).
//!
//! Modes:
//! - (no args): Windows Service Control Manager entry point
//! - `--install` / `--install-managed` / `--update-managed`: Copy to
//!   `%ProgramData%\VeloFiles\VeloFilesIndexService.exe`, remove any legacy `NshIndexService`,
//!   register SCM service, and start it
//! - `--uninstall` / `--uninstall-managed`: Stop and delete `VeloFilesIndexService` (and any legacy
//!   `NshIndexService`)
//! - `--console`: Run the index + Named Pipe server in the foreground for diagnostics

#[cfg(windows)]
#[path = "service/setup.rs"]
mod setup;

#[cfg(windows)]
mod service_app {
    #[cfg(all(test, feature = "service-tests"))]
    mod maintenance_tests {
        include!("service/maintenance_tests.rs");
    }

    mod search_access {
        include!("service/search_access.rs");
    }

    use std::collections::HashMap;
    use std::fs::File;
    use std::mem::size_of;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::io::{AsRawHandle, FromRawHandle};
    use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
    use std::sync::{Arc, OnceLock, RwLock};
    use std::time::{Duration, Instant};

    use quick_search::svc_runtime::{
        PIPE_NAME, PipeHit, PipeRequest, PipeResponse, SERVICE_NAME, VolumeIndex,
        list_fixed_drives, parse_query, poll_usn_updates, search_volumes_raw, spawn_path_watcher,
    };
    use windows::Win32::Foundation::{
        CloseHandle, ERROR_BROKEN_PIPE, ERROR_IO_PENDING, ERROR_PIPE_CONNECTED, FALSE,
        GetLastError, HANDLE, HLOCAL, INVALID_HANDLE_VALUE, LocalFree, NO_ERROR, WAIT_OBJECT_0,
        WAIT_TIMEOUT,
    };
    use windows::Win32::Security::Authorization::{
        ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
    };
    use windows::Win32::Security::{PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES};
    use windows::Win32::Storage::FileSystem::{
        FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_FLAG_OVERLAPPED, PIPE_ACCESS_DUPLEX, ReadFile,
        WriteFile,
    };
    use windows::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};
    use windows::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, PIPE_READMODE_BYTE,
        PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_WAIT, PeekNamedPipe,
    };
    use windows::Win32::System::Services::{
        RegisterServiceCtrlHandlerExW, SERVICE_ACCEPT_SHUTDOWN, SERVICE_ACCEPT_STOP,
        SERVICE_CONTROL_INTERROGATE, SERVICE_CONTROL_SHUTDOWN, SERVICE_CONTROL_STOP,
        SERVICE_RUNNING, SERVICE_START_PENDING, SERVICE_STATUS, SERVICE_STATUS_CURRENT_STATE,
        SERVICE_STATUS_HANDLE, SERVICE_STOP_PENDING, SERVICE_STOPPED, SERVICE_TABLE_ENTRYW,
        SERVICE_WIN32_OWN_PROCESS, SetServiceStatus, StartServiceCtrlDispatcherW,
    };
    use windows::Win32::System::Threading::{
        CreateEventW, GetCurrentProcess, INFINITE, ResetEvent, SetEvent, SetProcessWorkingSetSize,
        WaitForMultipleObjects,
    };
    use windows::core::{PCWSTR, PWSTR};

    const PIPE_ACCEPTOR_WORKERS: usize = 4;
    const MAX_IPC_WORKERS: usize = 64;
    const MAX_IPC_REQUEST_BYTES: usize = 256 * 1024;
    const IPC_READ_TIMEOUT: Duration = Duration::from_secs(5);
    const IPC_WRITE_TIMEOUT: Duration = Duration::from_secs(5);
    const IPC_ERROR_WRITE_TIMEOUT: Duration = Duration::from_millis(500);
    const IPC_DRAIN_TIMEOUT: Duration = Duration::from_secs(2);
    // Allow Authenticated Users (normal non-elevated desktop user) Read+Write,
    // LocalSystem & Administrators Full Access; reject remote clients via pipe flag.
    const PIPE_SDDL: &str = "D:(A;;GRGW;;;AU)(A;;GA;;;SY)(A;;GA;;;BA)";
    /// Release the in-memory index back to ~3-5 MB standby after 20s with no UI heartbeat
    /// (i.e. when VeloFiles has completely exited).
    const IDLE_STANDBY_MS: u64 = 20_000;
    /// Enter low-memory light sleep (pause periodic USN polling & trim working set to ~5-15 MB)
    /// after 15s without searches, or immediately when the UI signals it is hidden in the tray.
    const LIGHT_SLEEP_IDLE_MS: u64 = 15_000;

    static STOP_FLAG: AtomicBool = AtomicBool::new(false);
    static STOP_EVENT: OnceLock<isize> = OnceLock::new();
    static ACTIVE_IPC_WORKERS: AtomicUsize = AtomicUsize::new(0);
    static STATUS_HANDLE: std::sync::Mutex<Option<isize>> = std::sync::Mutex::new(None);

    fn stop_event() -> Option<HANDLE> {
        let raw = *STOP_EVENT.get_or_init(|| {
            unsafe { CreateEventW(None, true, false, PCWSTR::null()) }
                .map(|h| h.0 as isize)
                .unwrap_or(0)
        });
        (raw != 0).then_some(HANDLE(raw as *mut std::ffi::c_void))
    }

    fn signal_stop() {
        STOP_FLAG.store(true, Ordering::Release);
        if let Some(ev) = stop_event() {
            unsafe {
                let _ = SetEvent(ev);
            }
        }
    }

    struct WorkerPermit;
    impl WorkerPermit {
        fn try_acquire() -> Option<Self> {
            let mut current = ACTIVE_IPC_WORKERS.load(Ordering::Acquire);
            loop {
                if current >= MAX_IPC_WORKERS {
                    return None;
                }
                match ACTIVE_IPC_WORKERS.compare_exchange_weak(
                    current,
                    current + 1,
                    Ordering::AcqRel,
                    Ordering::Acquire,
                ) {
                    Ok(_) => return Some(Self),
                    Err(actual) => current = actual,
                }
            }
        }
    }
    impl Drop for WorkerPermit {
        fn drop(&mut self) {
            ACTIVE_IPC_WORKERS.fetch_sub(1, Ordering::AcqRel);
        }
    }

    struct EventGuard(HANDLE);
    impl Drop for EventGuard {
        fn drop(&mut self) {
            if !self.0.is_invalid() && !self.0.0.is_null() {
                unsafe {
                    let _ = CloseHandle(self.0);
                }
            }
        }
    }

    fn monotonic_ms(boot: Instant) -> u64 {
        boot.elapsed().as_millis() as u64
    }

    fn trim_working_set() {
        unsafe {
            let _ = SetProcessWorkingSetSize(GetCurrentProcess(), usize::MAX, usize::MAX);
        }
    }

    struct ServiceCorpus {
        state: String,
        volumes: Vec<VolumeIndex>,
        scan_ms: f64,
        usn_watching: bool,
        error: Option<String>,
    }

    impl Default for ServiceCorpus {
        fn default() -> Self {
            Self {
                state: "standby".to_owned(),
                volumes: Vec::new(),
                scan_ms: 0.0,
                usn_watching: false,
                error: None,
            }
        }
    }

    include!("service/sessions.rs");

    struct SharedService {
        #[cfg(all(test, feature = "service-tests"))]
        test_drives: std::sync::OnceLock<Vec<String>>,
        sessions: std::sync::Mutex<Sessions>,
        want_sizes: Arc<AtomicBool>,
        corpus: Arc<RwLock<ServiceCorpus>>,
        epoch: Arc<AtomicU64>,
        boot: Instant,
        last_activity_ms: Arc<AtomicU64>,
        last_search_ms: Arc<AtomicU64>,
        last_usn_poll_ms: Arc<AtomicU64>,
        usn_sync_lock: Arc<std::sync::Mutex<()>>,
        is_standby: Arc<AtomicBool>,
        ui_idle: Arc<AtomicBool>,
        usn_needs_catchup: Arc<AtomicBool>,
        trimmed_since_activity: Arc<AtomicBool>,
    }

    impl SharedService {
        fn new() -> Self {
            Self {
                #[cfg(all(test, feature = "service-tests"))]
                test_drives: Default::default(),
                sessions: Default::default(),
                want_sizes: Default::default(),
                corpus: Arc::new(RwLock::new(ServiceCorpus::default())),
                epoch: Arc::new(AtomicU64::new(0)),
                boot: Instant::now(),
                last_activity_ms: Arc::new(AtomicU64::new(0)),
                last_search_ms: Arc::new(AtomicU64::new(0)),
                last_usn_poll_ms: Arc::new(AtomicU64::new(0)),
                usn_sync_lock: Arc::new(std::sync::Mutex::new(())),
                is_standby: Arc::new(AtomicBool::new(true)),
                ui_idle: Arc::new(AtomicBool::new(false)),
                usn_needs_catchup: Arc::new(AtomicBool::new(false)),
                trimmed_since_activity: Arc::new(AtomicBool::new(true)),
            }
        }

        fn touch_activity(&self) {
            self.last_activity_ms
                .store(monotonic_ms(self.boot), Ordering::Release);
        }

        fn touch_search_activity(&self) {
            let now = monotonic_ms(self.boot);
            self.last_activity_ms.store(now, Ordering::Release);
            self.last_search_ms.store(now, Ordering::Release);
            self.trimmed_since_activity.store(false, Ordering::Release);
        }

        fn is_light_sleeping(&self) -> bool {
            if self.ui_idle.load(Ordering::Acquire) {
                return true;
            }
            let now = monotonic_ms(self.boot);
            let last_search = self.last_search_ms.load(Ordering::Acquire);
            now.saturating_sub(last_search) >= LIGHT_SLEEP_IDLE_MS
        }

        fn maybe_trim_for_light_sleep(&self) {
            if self.is_standby.load(Ordering::Acquire) {
                return;
            }
            if !self.trimmed_since_activity.swap(true, Ordering::AcqRel) {
                trim_working_set();
            }
        }

        fn wake_if_standby(&self) {
            self.touch_activity();
            if self.is_standby.load(Ordering::Acquire) {
                let needs_wake = {
                    let guard = self.corpus.read().unwrap_or_else(|e| e.into_inner());
                    guard.state == "standby"
                };
                if needs_wake {
                    self.trigger_scan(Vec::new(), false, true);
                }
            }
        }

        fn enter_standby(&self) {
            self.epoch.fetch_add(1, Ordering::AcqRel);
            {
                let mut guard = self.corpus.write().unwrap_or_else(|e| e.into_inner());
                if guard.state == "standby" && guard.volumes.is_empty() {
                    self.is_standby.store(true, Ordering::Release);
                    return;
                }
                guard.volumes = Vec::new();
                guard.state = "standby".to_owned();
                guard.scan_ms = 0.0;
                guard.usn_watching = false;
                guard.error = None;
            }
            self.is_standby.store(true, Ordering::Release);
            self.usn_needs_catchup.store(false, Ordering::Release);
            self.trimmed_since_activity.store(true, Ordering::Release);
            trim_working_set();
        }

        fn sync_usn_if_stale(&self, min_interval_ms: u64) {
            sync_usn_volumes_shared(
                &self.corpus,
                &self.usn_sync_lock,
                &self.usn_needs_catchup,
                &self.last_usn_poll_ms,
                self.boot,
                min_interval_ms,
            );
        }

        fn trigger_scan(&self, include_drives: Vec<String>, force: bool, search: bool) {
            #[cfg(all(test, feature = "service-tests"))]
            let include_drives = self.test_drives.get().cloned().unwrap_or(include_drives);
            let want_sizes = Arc::clone(&self.want_sizes);
            let my_epoch = self.epoch.fetch_add(1, Ordering::AcqRel) + 1;
            self.is_standby.store(false, Ordering::Release);
            self.usn_needs_catchup.store(false, Ordering::Release);
            self.trimmed_since_activity.store(false, Ordering::Release);
            {
                let mut guard = self.corpus.write().unwrap_or_else(|e| e.into_inner());
                guard.volumes.clear();
                guard.state = "indexing".to_owned();
                guard.usn_watching = false;
                guard.error = None;
            }

            let corpus = Arc::clone(&self.corpus);
            let epoch = Arc::clone(&self.epoch);
            let boot = self.boot;
            let last_activity_ms = Arc::clone(&self.last_activity_ms);
            let last_search_ms = Arc::clone(&self.last_search_ms);
            let last_usn_poll_ms = Arc::clone(&self.last_usn_poll_ms);
            let usn_sync_lock = Arc::clone(&self.usn_sync_lock);
            let ui_idle = Arc::clone(&self.ui_idle);
            let usn_needs_catchup = Arc::clone(&self.usn_needs_catchup);
            let trimmed_since_activity = Arc::clone(&self.trimmed_since_activity);

            let _ = std::thread::Builder::new()
                .name("svc-mft-scanner".to_owned())
                .spawn(move || {
                    let started = Instant::now();
                    let drives = list_fixed_drives(&include_drives);
                    let non_ntfs_roots: Vec<String> = drives
                        .iter()
                        .filter(|d| search && !d.is_ntfs)
                        .map(|d| d.root.clone())
                        .collect();
                    let results = if !search {
                        quick_search::svc_runtime::size_volumes(&drives)
                            .into_iter()
                            .map(Ok)
                            .collect()
                    } else {
                        quick_search::svc_runtime::load_volumes(
                            &drives,
                            false, // Size tables are requested per drive, even on a cold ReFS scan.
                            force,
                            &|| {
                                epoch.load(Ordering::Acquire) == my_epoch
                                    && !STOP_FLAG.load(Ordering::Acquire)
                            },
                        )
                    };

                    if epoch.load(Ordering::Acquire) != my_epoch
                        || STOP_FLAG.load(Ordering::Acquire)
                    {
                        return;
                    }

                    let mut vols = Vec::new();
                    let mut errs = Vec::new();
                    for res in results {
                        match res {
                            Ok(v) => vols.push(v),
                            Err(e) => errs.push(e),
                        }
                    }

                    let failed = vols.is_empty();
                    let has_usn = vols.iter().any(|v| v.journal_id != 0 || v.is_resyncing());
                    let elapsed_ms =
                        (started.elapsed().as_secs_f64() * 1000.0 * 10.0).round() / 10.0;
                    {
                        let mut guard = corpus.write().unwrap_or_else(|e| e.into_inner());
                        if epoch.load(Ordering::Acquire) != my_epoch
                            || STOP_FLAG.load(Ordering::Acquire)
                        {
                            return;
                        }
                        if !want_sizes.load(Ordering::Acquire) {
                            for v in &mut vols {
                                v.release_sizes();
                            }
                        }
                        guard.volumes = vols;
                        guard.state = if failed { "error" } else { "ready" }.to_owned();
                        guard.scan_ms = elapsed_ms;
                        guard.usn_watching = has_usn || !non_ntfs_roots.is_empty();
                        guard.error = if errs.is_empty() {
                            None
                        } else {
                            Some(errs.join("; "))
                        };
                    }
                    if failed {
                        return;
                    }
                    let now = monotonic_ms(boot);
                    last_activity_ms.store(now, Ordering::Release);
                    last_usn_poll_ms.store(now, Ordering::Release);
                    // Trim temporary scan buffers right after initial indexing completes.
                    trimmed_since_activity.store(true, Ordering::Release);
                    trim_working_set();

                    // Spawn live ReadDirectoryChangesW watchers for non-NTFS fixed drives (e.g. ReFS Dev Drive).
                    for root in non_ntfs_roots {
                        let ep = Arc::clone(&epoch);
                        spawn_path_watcher(
                            root,
                            Arc::clone(&corpus),
                            move |_| {
                                !STOP_FLAG.load(Ordering::Acquire)
                                    && ep.load(Ordering::Acquire) == my_epoch
                            },
                            |c| &mut c.volumes,
                        );
                    }

                    if search && has_usn {
                        while !STOP_FLAG.load(Ordering::Acquire)
                            && epoch.load(Ordering::Acquire) == my_epoch
                        {
                            let quiet = ui_idle.load(Ordering::Acquire)
                                || monotonic_ms(boot)
                                    .saturating_sub(last_search_ms.load(Ordering::Acquire))
                                    >= LIGHT_SLEEP_IDLE_MS;
                            if quiet {
                                // Light sleep: stop touching index pages every 1.2s; catch up on demand
                                // right before the next Search executes.
                                usn_needs_catchup.store(true, Ordering::Release);
                                std::thread::sleep(Duration::from_secs(2));
                                continue;
                            }

                            std::thread::sleep(Duration::from_millis(1500));
                            if STOP_FLAG.load(Ordering::Acquire)
                                || epoch.load(Ordering::Acquire) != my_epoch
                            {
                                break;
                            }
                            if ui_idle.load(Ordering::Acquire) {
                                usn_needs_catchup.store(true, Ordering::Release);
                                continue;
                            }
                            sync_usn_volumes_shared(
                                &corpus,
                                &usn_sync_lock,
                                &usn_needs_catchup,
                                &last_usn_poll_ms,
                                boot,
                                0,
                            );
                        }
                    }
                });
        }

        fn handle_request(&self, req: PipeRequest, client: &File) -> PipeResponse {
            match req {
                PipeRequest::SearchSession { folder_sizes, idle } => {
                    self.session(client, true, folder_sizes, idle);
                    self.status_reply()
                }
                PipeRequest::Session {
                    search,
                    folder_sizes,
                    idle,
                } => {
                    self.session(client, search, folder_sizes, idle);
                    self.status_reply()
                }
                PipeRequest::Ping => self.status_reply(),
                PipeRequest::ResetSizes => {
                    let mut guard = self.corpus.write().unwrap_or_else(|e| e.into_inner());
                    for vol in &mut guard.volumes {
                        vol.release_sizes();
                    }
                    match quick_search::svc_runtime::reset_size_cache() {
                        Ok(_) => PipeResponse::Ack {
                            message: "ok".into(),
                        },
                        Err(message) => PipeResponse::Error { message },
                    }
                }
                PipeRequest::Inspect | PipeRequest::ClearCache => {
                    match quick_search::svc_runtime::manage_cache(matches!(
                        req,
                        PipeRequest::ClearCache
                    )) {
                        Ok(bytes) => PipeResponse::Cache { bytes },
                        Err(message) => PipeResponse::Error { message },
                    }
                }
                PipeRequest::RefsFolderSizeTotals {
                    root,
                    serial,
                    ids,
                    extended,
                } => {
                    let snapshot = {
                        let guard = self.corpus.read().unwrap_or_else(|e| e.into_inner());
                        if guard.state == "ready" {
                            quick_search::svc_runtime::refs_query(&guard.volumes, &root)
                        } else {
                            None
                        }
                    };
                    let batch = snapshot
                        .map(|q| {
                            quick_search::svc_runtime::serve_refs(client, q, &ids, serial, extended)
                        })
                        .unwrap_or_default();
                    PipeResponse::RefsFolderSizeTotals { batch }
                }
                PipeRequest::FolderSizeTotals {
                    root,
                    serial,
                    ids,
                    extended,
                } => {
                    let snapshot = {
                        let guard = self.corpus.read().unwrap_or_else(|e| e.into_inner());
                        if guard.state == "ready" {
                            quick_search::svc_runtime::layout_query(&guard.volumes, &root)
                        } else {
                            None
                        }
                    };
                    let batch = snapshot
                        .map(|q| {
                            quick_search::svc_runtime::serve_layout(
                                client, q, &ids, serial, extended,
                            )
                        })
                        .unwrap_or_default();
                    PipeResponse::FolderSizeTotals { batch }
                }
                PipeRequest::FolderSizeChanges { root, cursor } => {
                    let mut guard = self.corpus.write().unwrap_or_else(|e| e.into_inner());
                    let changes = if guard.state == "ready" {
                        quick_search::svc_runtime::volume_changes(
                            &mut guard.volumes,
                            &root,
                            &cursor,
                        )
                    } else {
                        Default::default()
                    };
                    PipeResponse::FolderSizeChanges { changes }
                }
                PipeRequest::Heartbeat { idle, folder_sizes } => {
                    let prev_idle = self.ui_idle.swap(idle, Ordering::AcqRel);
                    self.session(client, true, folder_sizes, idle);
                    if idle && (!prev_idle || !self.trimmed_since_activity.load(Ordering::Acquire))
                    {
                        self.maybe_trim_for_light_sleep();
                    }
                    PipeResponse::Ack {
                        message: "ok".to_owned(),
                    }
                }
                PipeRequest::SetIdle { idle } => {
                    self.ui_idle.store(idle, Ordering::Release);
                    self.touch_activity();
                    if idle {
                        self.usn_needs_catchup.store(true, Ordering::Release);
                        self.maybe_trim_for_light_sleep();
                    } else if !self.is_standby.load(Ordering::Acquire) {
                        // Pre-drain pending USN journal updates in the background as soon as the
                        // user wakes VeloFiles / Alt+Space; serialized via `usn_sync_lock` so an
                        // immediate Search waits for catch-up instead of racing past it.
                        let corpus = Arc::clone(&self.corpus);
                        let sync_lock = Arc::clone(&self.usn_sync_lock);
                        let catchup_flag = Arc::clone(&self.usn_needs_catchup);
                        let last_poll = Arc::clone(&self.last_usn_poll_ms);
                        let boot = self.boot;
                        let _ = std::thread::Builder::new()
                            .name("svc-usn-prewake".to_owned())
                            .spawn(move || {
                                sync_usn_volumes_shared(
                                    &corpus,
                                    &sync_lock,
                                    &catchup_flag,
                                    &last_poll,
                                    boot,
                                    250,
                                );
                            });
                    }
                    PipeResponse::Ack {
                        message: if idle { "idle" } else { "active" }.to_owned(),
                    }
                }
                PipeRequest::Status { folder_sizes } => {
                    self.session(
                        client,
                        true,
                        folder_sizes,
                        self.ui_idle.load(Ordering::Acquire),
                    );
                    self.status_reply()
                }
                PipeRequest::Rebuild { include_drives, .. } => {
                    self.touch_search_activity();
                    self.trigger_scan(include_drives, true, true);
                    PipeResponse::Ack {
                        message: "Rebuild triggered".to_owned(),
                    }
                }
                PipeRequest::Search {
                    query,
                    scope,
                    current_dir,
                    limit,
                } => {
                    // One pipe per query. The UI drops its end on cancellation. The
                    // borrowed server handle stays open until all pool work joins.
                    let disconnected = AtomicBool::new(false);
                    let last_probe = std::sync::Mutex::new(None::<Instant>);
                    let cancelled = || {
                        if STOP_FLAG.load(Ordering::Acquire) || disconnected.load(Ordering::Relaxed)
                        {
                            return true;
                        }
                        // Share a single periodic pipe check across all scan workers.
                        let Ok(mut last) = last_probe.try_lock() else {
                            return false;
                        };
                        if last.is_some_and(|t| t.elapsed() < Duration::from_millis(4)) {
                            return false;
                        }
                        *last = Some(Instant::now());
                        let gone = unsafe {
                            PeekNamedPipe(HANDLE(client.as_raw_handle()), None, 0, None, None, None)
                                .is_err()
                        };
                        disconnected.store(gone, Ordering::Relaxed);
                        gone
                    };
                    if cancelled() {
                        return PipeResponse::Error {
                            message: "Search cancelled".into(),
                        };
                    }
                    self.touch_search_activity();
                    self.wake_if_standby();
                    self.sync_usn_if_stale(250);
                    let started = Instant::now();
                    let (hits, queue_ms, total_indexed) = self.visible_hits(
                        client,
                        &query,
                        &scope,
                        &current_dir,
                        (limit as usize).clamp(1, 200),
                        &cancelled,
                    );
                    let pipe_hits = hits
                        .into_iter()
                        .map(|h| PipeHit {
                            id: h.id,
                            kind: h.kind,
                            name: h.name,
                            path: h.path,
                            parent_dir: h.parent_dir,
                            extension: h.extension,
                            score: h.score,
                        })
                        .collect();
                    let elapsed_ms =
                        (started.elapsed().as_secs_f64() * 1000.0 * 100.0).round() / 100.0;
                    PipeResponse::Search {
                        items: pipe_hits,
                        queue_ms,
                        elapsed_ms,
                        total_indexed,
                    }
                }
            }
        }
    }

    fn sync_usn_volumes_shared(
        corpus: &Arc<RwLock<ServiceCorpus>>,
        sync_lock: &Arc<std::sync::Mutex<()>>,
        usn_needs_catchup: &Arc<AtomicBool>,
        last_usn_poll_ms: &Arc<AtomicU64>,
        boot: Instant,
        min_interval_ms: u64,
    ) {
        let now = monotonic_ms(boot);
        if min_interval_ms > 0
            && !usn_needs_catchup.load(Ordering::Acquire)
            && now.saturating_sub(last_usn_poll_ms.load(Ordering::Acquire)) < min_interval_ms
        {
            return;
        }
        let _sync_guard = sync_lock.lock().unwrap_or_else(|e| e.into_inner());
        let now_after_lock = monotonic_ms(boot);
        if min_interval_ms > 0
            && !usn_needs_catchup.load(Ordering::Acquire)
            && now_after_lock.saturating_sub(last_usn_poll_ms.load(Ordering::Acquire))
                < min_interval_ms
        {
            return;
        }
        {
            let mut guard = corpus.write().unwrap_or_else(|e| e.into_inner());
            for vol in &mut guard.volumes {
                if vol.journal_id != 0 || vol.is_resyncing() {
                    let _ = poll_usn_updates(vol);
                }
            }
        }
        last_usn_poll_ms.store(monotonic_ms(boot), Ordering::Release);
        usn_needs_catchup.store(false, Ordering::Release);
    }

    fn to_wide(s: &str) -> Vec<u16> {
        std::ffi::OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    fn create_pipe_instance(pipe_w: &[u16], first: bool) -> Result<HANDLE, u32> {
        let sddl_w = to_wide(PIPE_SDDL);
        let mut sd = PSECURITY_DESCRIPTOR::default();
        if unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                PCWSTR(sddl_w.as_ptr()),
                SDDL_REVISION_1,
                &mut sd,
                None,
            )
        }
        .is_err()
            || sd.0.is_null()
        {
            return Err(unsafe { GetLastError().0 });
        }

        let sa = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: sd.0,
            bInheritHandle: FALSE,
        };

        let mut open_mode = PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED;
        if first {
            open_mode |= FILE_FLAG_FIRST_PIPE_INSTANCE;
        }
        let max_instances = (PIPE_ACCEPTOR_WORKERS + MAX_IPC_WORKERS) as u32;
        let handle = unsafe {
            CreateNamedPipeW(
                PCWSTR(pipe_w.as_ptr()),
                open_mode,
                PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                max_instances,
                65536,
                16384,
                0,
                Some(&sa),
            )
        };
        let err = unsafe { GetLastError().0 };
        unsafe {
            let _ = LocalFree(HLOCAL(sd.0));
        }
        if handle == INVALID_HANDLE_VALUE || handle.is_invalid() {
            return Err(err);
        }
        Ok(handle)
    }

    /// Runs the Named Pipe server + on-demand NTFS/ReFS indexer until `STOP_FLAG` is set.
    ///
    /// - Starts in low-memory `"standby"` (~3-5 MB) and wakes automatically when VeloFiles connects.
    /// - Enters light sleep (pausing periodic USN polls and trimming working set to ~5-15 MB) when
    ///   VeloFiles is idle in the tray or no searches have occurred for 15s, keeping instant search ready.
    /// - Releases all index memory back to standby 20s after VeloFiles exits (no heartbeats).
    pub fn run_server_loop(on_ready: impl FnOnce()) {
        STOP_FLAG.store(false, Ordering::Release);
        if let Some(ev) = stop_event() {
            unsafe {
                let _ = ResetEvent(ev);
            }
        }
        let pipe_w = to_wide(PIPE_NAME);
        let first_handle = match create_pipe_instance(&pipe_w, true) {
            Ok(h) => h,
            Err(err) => {
                eprintln!(
                    "VeloFilesIndexService failed to claim first pipe instance (win32 {err}); refusing to attach."
                );
                return;
            }
        };

        let svc = Arc::new(SharedService::new());
        trim_working_set();
        on_ready();

        // Idle watchdog: handles light-sleep working-set trimming and full standby after UI exit.
        {
            let svc_watch = Arc::clone(&svc);
            let _ = std::thread::Builder::new()
                .name("svc-idle-watchdog".to_owned())
                .spawn(move || {
                    while !STOP_FLAG.load(Ordering::Acquire) {
                        std::thread::sleep(Duration::from_secs(3));
                        if STOP_FLAG.load(Ordering::Acquire) {
                            break;
                        }
                        if svc_watch.is_standby.load(Ordering::Acquire) {
                            continue;
                        }
                        svc_watch.reconcile(None);
                        if svc_watch.is_light_sleeping() {
                            svc_watch.maybe_trim_for_light_sleep();
                        }
                    }
                });
        }

        let mut acceptors = Vec::with_capacity(PIPE_ACCEPTOR_WORKERS - 1);
        for idx in 1..PIPE_ACCEPTOR_WORKERS {
            let svc_accept = Arc::clone(&svc);
            if let Ok(join) = std::thread::Builder::new()
                .name(format!("svc-pipe-accept-{idx}"))
                .spawn(move || run_pipe_acceptor_loop(svc_accept, None))
            {
                acceptors.push(join);
            }
        }
        run_pipe_acceptor_loop(svc, Some(first_handle));
        for join in acceptors {
            let _ = join.join();
        }
    }

    fn connect_pipe_overlapped(handle: HANDLE, io_event: HANDLE) -> bool {
        let _ = unsafe { ResetEvent(io_event) };
        let mut ov = OVERLAPPED {
            hEvent: io_event,
            ..Default::default()
        };
        let connected = match unsafe { ConnectNamedPipe(handle, Some(&mut ov)) } {
            Ok(()) => true,
            Err(_) => {
                let err = unsafe { GetLastError() };
                if err == ERROR_PIPE_CONNECTED {
                    true
                } else if err == ERROR_IO_PENDING {
                    let wait = if let Some(stop_ev) = stop_event() {
                        let handles = [io_event, stop_ev];
                        unsafe { WaitForMultipleObjects(&handles, false, INFINITE) }
                    } else {
                        let handles = [io_event];
                        unsafe { WaitForMultipleObjects(&handles, false, INFINITE) }
                    };
                    if wait == WAIT_OBJECT_0 {
                        let mut transferred = 0u32;
                        unsafe { GetOverlappedResult(handle, &ov, &mut transferred, false) }.is_ok()
                    } else {
                        let mut transferred = 0u32;
                        unsafe {
                            let _ = CancelIoEx(handle, Some(&ov as *const OVERLAPPED));
                            let _ = GetOverlappedResult(handle, &ov, &mut transferred, true);
                        }
                        false
                    }
                } else {
                    false
                }
            }
        };
        connected && !STOP_FLAG.load(Ordering::Acquire)
    }

    fn run_pipe_acceptor_loop(svc: Arc<SharedService>, mut initial: Option<HANDLE>) {
        let pipe_w = to_wide(PIPE_NAME);
        let Ok(io_event_raw) = (unsafe { CreateEventW(None, true, false, PCWSTR::null()) }) else {
            if let Some(h) = initial.take() {
                unsafe {
                    let _ = CloseHandle(h);
                }
            }
            return;
        };
        let io_event = EventGuard(io_event_raw);

        while !STOP_FLAG.load(Ordering::Acquire) {
            let handle = match initial.take() {
                Some(h) => h,
                None => match create_pipe_instance(&pipe_w, false) {
                    Ok(h) => h,
                    Err(_) => {
                        std::thread::sleep(Duration::from_millis(100));
                        continue;
                    }
                },
            };

            if !connect_pipe_overlapped(handle, io_event.0) {
                unsafe {
                    let _ = DisconnectNamedPipe(handle);
                    let _ = CloseHandle(handle);
                }
                continue;
            }

            let Some(permit) = WorkerPermit::try_acquire() else {
                unsafe {
                    let _ = DisconnectNamedPipe(handle);
                    let _ = CloseHandle(handle);
                }
                continue;
            };

            let svc_clone = Arc::clone(&svc);
            let raw_handle = handle.0 as usize;
            if std::thread::Builder::new()
                .name("svc-pipe-worker".to_owned())
                .spawn(move || {
                    let _permit = permit;
                    handle_client(raw_handle, svc_clone);
                })
                .is_err()
            {
                unsafe {
                    let _ = DisconnectNamedPipe(handle);
                    let _ = CloseHandle(handle);
                }
            }
        }
    }

    fn wait_overlapped(
        handle: HANDLE,
        io_event: HANDLE,
        ov: &mut OVERLAPPED,
        deadline: Instant,
    ) -> Result<u32, u32> {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() || STOP_FLAG.load(Ordering::Acquire) {
            let mut transferred = 0u32;
            unsafe {
                let _ = CancelIoEx(handle, Some(ov as *const OVERLAPPED));
                let _ = GetOverlappedResult(handle, ov, &mut transferred, true);
            }
            return Err(WAIT_TIMEOUT.0);
        }
        let wait_ms = remaining.as_millis().clamp(1, u32::MAX as u128) as u32;
        let wait = if let Some(stop_ev) = stop_event() {
            let handles = [io_event, stop_ev];
            unsafe { WaitForMultipleObjects(&handles, false, wait_ms) }
        } else {
            let handles = [io_event];
            unsafe { WaitForMultipleObjects(&handles, false, wait_ms) }
        };
        let mut transferred = 0u32;
        if wait == WAIT_OBJECT_0 {
            unsafe { GetOverlappedResult(handle, ov, &mut transferred, false) }
                .map(|()| transferred)
                .map_err(|_| unsafe { GetLastError().0 })
        } else {
            unsafe {
                let _ = CancelIoEx(handle, Some(ov as *const OVERLAPPED));
                let _ = GetOverlappedResult(handle, ov, &mut transferred, true);
            }
            Err(WAIT_TIMEOUT.0)
        }
    }

    enum ReadLineError {
        TooLarge,
        Failed,
    }

    fn read_request_line(
        handle: HANDLE,
        io_event: HANDLE,
        max_bytes: usize,
        timeout: Duration,
    ) -> Result<String, ReadLineError> {
        let deadline = Instant::now() + timeout;
        let mut buf = Vec::with_capacity(512);
        let mut chunk = [0u8; 4096];
        loop {
            let _ = unsafe { ResetEvent(io_event) };
            let mut ov = OVERLAPPED {
                hEvent: io_event,
                ..Default::default()
            };
            let mut n = 0u32;
            let res = unsafe { ReadFile(handle, Some(&mut chunk), Some(&mut n), Some(&mut ov)) };
            let got = match res {
                Ok(()) => n as usize,
                Err(_) if unsafe { GetLastError() } == ERROR_IO_PENDING => {
                    match wait_overlapped(handle, io_event, &mut ov, deadline) {
                        Ok(t) => t as usize,
                        Err(code) if code == ERROR_BROKEN_PIPE.0 => 0,
                        Err(_) => return Err(ReadLineError::Failed),
                    }
                }
                Err(_) if unsafe { GetLastError() } == ERROR_BROKEN_PIPE => 0,
                Err(_) => return Err(ReadLineError::Failed),
            };
            if got == 0 {
                break;
            }
            if let Some(nl) = chunk[..got].iter().position(|&b| b == b'\n') {
                if buf.len() + nl > max_bytes {
                    return Err(ReadLineError::TooLarge);
                }
                buf.extend_from_slice(&chunk[..nl]);
                break;
            }
            if buf.len() + got > max_bytes {
                return Err(ReadLineError::TooLarge);
            }
            buf.extend_from_slice(&chunk[..got]);
        }
        String::from_utf8(buf).map_err(|_| ReadLineError::Failed)
    }

    fn write_all_overlapped(
        handle: HANDLE,
        io_event: HANDLE,
        bytes: &[u8],
        timeout: Duration,
    ) -> bool {
        let deadline = Instant::now() + timeout;
        let mut written = 0usize;
        while written < bytes.len() {
            let _ = unsafe { ResetEvent(io_event) };
            let mut ov = OVERLAPPED {
                hEvent: io_event,
                ..Default::default()
            };
            let mut n = 0u32;
            let res =
                unsafe { WriteFile(handle, Some(&bytes[written..]), Some(&mut n), Some(&mut ov)) };
            let step = match res {
                Ok(()) => n as usize,
                Err(_) if unsafe { GetLastError() } == ERROR_IO_PENDING => {
                    match wait_overlapped(handle, io_event, &mut ov, deadline) {
                        Ok(t) => t as usize,
                        Err(_) => return false,
                    }
                }
                Err(_) => return false,
            };
            if step == 0 {
                return false;
            }
            written += step;
        }
        true
    }

    // Wait briefly for the client to finish reading the response and close its pipe end
    // without risking an indefinite FlushFileBuffers hang against a stalled client.
    fn wait_client_close(handle: HANDLE, io_event: HANDLE, timeout: Duration) {
        let deadline = Instant::now() + timeout;
        let mut probe = [0u8; 1];
        let _ = unsafe { ResetEvent(io_event) };
        let mut ov = OVERLAPPED {
            hEvent: io_event,
            ..Default::default()
        };
        let mut n = 0u32;
        if unsafe { ReadFile(handle, Some(&mut probe), Some(&mut n), Some(&mut ov)) }.is_err()
            && unsafe { GetLastError() } == ERROR_IO_PENDING
        {
            let _ = wait_overlapped(handle, io_event, &mut ov, deadline);
        }
    }

    fn handle_client(raw_handle: usize, svc: Arc<SharedService>) {
        handle_client_with_limits(
            raw_handle,
            svc,
            MAX_IPC_REQUEST_BYTES,
            IPC_READ_TIMEOUT,
            IPC_WRITE_TIMEOUT,
            IPC_DRAIN_TIMEOUT,
        );
    }

    fn handle_client_with_limits(
        raw_handle: usize,
        svc: Arc<SharedService>,
        max_bytes: usize,
        read_timeout: Duration,
        write_timeout: Duration,
        drain_timeout: Duration,
    ) {
        let handle = HANDLE(raw_handle as *mut std::ffi::c_void);
        let file = unsafe { File::from_raw_handle(handle.0 as _) };
        let Ok(io_event_raw) = (unsafe { CreateEventW(None, true, false, PCWSTR::null()) }) else {
            unsafe {
                let _ = DisconnectNamedPipe(handle);
            }
            return;
        };
        let io_event = EventGuard(io_event_raw);

        let (response, reply_timeout, wait_drain) =
            match read_request_line(handle, io_event.0, max_bytes, read_timeout) {
                Ok(line) => {
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        unsafe {
                            let _ = DisconnectNamedPipe(handle);
                        }
                        return;
                    }
                    let resp = match serde_json::from_str::<PipeRequest>(trimmed) {
                        Ok(req) => svc.handle_request(req, &file),
                        Err(e) => PipeResponse::Error {
                            message: format!("Malformed IPC request: {e}"),
                        },
                    };
                    (resp, write_timeout, true)
                }
                Err(ReadLineError::TooLarge) => (
                    PipeResponse::Error {
                        message: "IPC request exceeded maximum size".to_owned(),
                    },
                    IPC_ERROR_WRITE_TIMEOUT,
                    false,
                ),
                Err(ReadLineError::Failed) => {
                    unsafe {
                        let _ = DisconnectNamedPipe(handle);
                    }
                    return;
                }
            };

        if let Ok(mut json) = serde_json::to_string(&response) {
            json.push('\n');
            if write_all_overlapped(handle, io_event.0, json.as_bytes(), reply_timeout)
                && wait_drain
            {
                wait_client_close(handle, io_event.0, drain_timeout);
            }
        }
        unsafe {
            let _ = DisconnectNamedPipe(handle);
        }
        // `file` closes the underlying HANDLE when dropped.
    }

    fn set_scm_state(state: SERVICE_STATUS_CURRENT_STATE, check_point: u32) {
        let handle_raw = match STATUS_HANDLE.lock() {
            Ok(g) => *g,
            Err(_) => None,
        };
        let Some(raw) = handle_raw else {
            return;
        };
        let controls = if state == SERVICE_RUNNING {
            SERVICE_ACCEPT_STOP | SERVICE_ACCEPT_SHUTDOWN
        } else {
            0
        };
        let status = SERVICE_STATUS {
            dwServiceType: SERVICE_WIN32_OWN_PROCESS,
            dwCurrentState: state,
            dwControlsAccepted: controls,
            dwWin32ExitCode: NO_ERROR.0,
            dwServiceSpecificExitCode: 0,
            dwCheckPoint: check_point,
            dwWaitHint: if state == SERVICE_RUNNING || state == SERVICE_STOPPED {
                0
            } else {
                3000
            },
        };
        unsafe {
            let _ = SetServiceStatus(SERVICE_STATUS_HANDLE(raw as *mut _), &status);
        }
    }

    unsafe extern "system" fn service_ctrl_handler(
        control: u32,
        _event_type: u32,
        _event_data: *mut std::ffi::c_void,
        _context: *mut std::ffi::c_void,
    ) -> u32 {
        match control {
            SERVICE_CONTROL_STOP | SERVICE_CONTROL_SHUTDOWN => {
                set_scm_state(SERVICE_STOP_PENDING, 1);
                signal_stop();
                NO_ERROR.0
            }
            SERVICE_CONTROL_INTERROGATE => NO_ERROR.0,
            _ => NO_ERROR.0,
        }
    }

    unsafe extern "system" fn service_main(_argc: u32, _argv: *mut PWSTR) {
        let name_w = to_wide(SERVICE_NAME);
        let Ok(handle) = (unsafe {
            RegisterServiceCtrlHandlerExW(PCWSTR(name_w.as_ptr()), Some(service_ctrl_handler), None)
        }) else {
            return;
        };
        if let Ok(mut g) = STATUS_HANDLE.lock() {
            *g = Some(handle.0 as isize);
        }

        set_scm_state(SERVICE_START_PENDING, 1);

        run_server_loop(|| set_scm_state(SERVICE_RUNNING, 0));

        set_scm_state(SERVICE_STOPPED, 0);
    }

    pub fn run_as_windows_service() -> Result<(), String> {
        let mut name_w = to_wide(SERVICE_NAME);
        let table = [
            SERVICE_TABLE_ENTRYW {
                lpServiceName: PWSTR(name_w.as_mut_ptr()),
                lpServiceProc: Some(service_main),
            },
            SERVICE_TABLE_ENTRYW {
                lpServiceName: PWSTR::null(),
                lpServiceProc: None,
            },
        ];
        unsafe { StartServiceCtrlDispatcherW(table.as_ptr()) }
            .map_err(|e| format!("StartServiceCtrlDispatcherW failed: {e}"))
    }
}

fn main() {
    #[cfg(windows)]
    {
        let args: Vec<String> = std::env::args().skip(1).collect();
        if let [arg] = args.as_slice()
            && matches!(
                arg.as_str(),
                "--install"
                    | "--uninstall"
                    | "--install-managed"
                    | "--update-managed"
                    | "--uninstall-managed"
            )
        {
            if let Err(reason) = setup::run(arg) {
                eprintln!("Index service setup failed: {reason:?}");
                std::process::exit(reason as i32);
            }
            return;
        }
        if args.iter().any(|a| a == "--console") {
            eprintln!("Running VeloFiles Index Service in console mode…");
            service_app::run_server_loop(|| {});
            return;
        }
        if let Err(e) = service_app::run_as_windows_service() {
            eprintln!("{e}");
            std::process::exit(1);
        }
    }
    #[cfg(not(windows))]
    {
        eprintln!("VeloFilesIndexService is only supported on Windows.");
    }
}
