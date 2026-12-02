//! Standalone Windows Background Index Service (`nsh-index-service.exe`).
//!
//! Runs under `LocalSystem` via Windows SCM to maintain a real-time full-disk NTFS MFT + USN
//! Journal file index and serve millisecond queries to the non-elevated NSH File Explorer UI over
//! a local-only Named Pipe (`\\.\pipe\nsh-file-explorer-index-v1`).
//!
//! Modes:
//! - (no args): Windows Service Control Manager entry point
//! - `--install`: Copy to `%ProgramData%\NshFileExplorer\nsh-index-service.exe`, register SCM service, and start it
//! - `--uninstall`: Stop and delete `NshIndexService`
//! - `--console`: Run the index + Named Pipe server in the foreground for diagnostics

#[cfg(windows)]
mod service_app {
    use std::collections::HashMap;
    use std::fs::{self, File, OpenOptions};
    use std::io::{BufRead, BufReader, Write};
    use std::mem::size_of;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::io::FromRawHandle;
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::{Arc, RwLock};
    use std::time::{Duration, Instant};

    use quick_search::svc_runtime::{
        PIPE_NAME, PipeHit, PipeRequest, PipeResponse, SERVICE_DISPLAY_NAME, SERVICE_NAME,
        VolumeIndex, installed_service_exe_path, list_fixed_drives, parse_query, poll_usn_updates,
        scan_fixed_volume, search_volumes_raw, watch_non_ntfs_volume,
    };
    use windows::Win32::Foundation::{
        CloseHandle, ERROR_PIPE_CONNECTED, FALSE, GetLastError, HANDLE, HLOCAL,
        INVALID_HANDLE_VALUE, LocalFree, NO_ERROR,
    };
    use windows::Win32::Security::Authorization::{
        ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
    };
    use windows::Win32::Security::{PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES};
    use windows::Win32::Storage::FileSystem::{FlushFileBuffers, PIPE_ACCESS_DUPLEX};
    use windows::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, PIPE_READMODE_BYTE,
        PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_UNLIMITED_INSTANCES, PIPE_WAIT,
    };
    use windows::Win32::System::Services::{
        RegisterServiceCtrlHandlerExW, SERVICE_ACCEPT_SHUTDOWN, SERVICE_ACCEPT_STOP,
        SERVICE_CONTROL_INTERROGATE, SERVICE_CONTROL_SHUTDOWN, SERVICE_CONTROL_STOP,
        SERVICE_RUNNING, SERVICE_START_PENDING, SERVICE_STATUS, SERVICE_STATUS_CURRENT_STATE,
        SERVICE_STATUS_HANDLE, SERVICE_STOP_PENDING, SERVICE_STOPPED, SERVICE_TABLE_ENTRYW,
        SERVICE_WIN32_OWN_PROCESS, SetServiceStatus, StartServiceCtrlDispatcherW,
    };
    use windows::Win32::System::Threading::{GetCurrentProcess, SetProcessWorkingSetSize};
    use windows::core::{PCWSTR, PWSTR};

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    /// Release the in-memory index back to ~3-5 MB standby after 12s with no UI heartbeat.
    const IDLE_STANDBY_MS: u64 = 12_000;

    static STOP_FLAG: AtomicBool = AtomicBool::new(false);
    static STATUS_HANDLE: std::sync::Mutex<Option<isize>> = std::sync::Mutex::new(None);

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

    struct SharedService {
        corpus: Arc<RwLock<ServiceCorpus>>,
        epoch: Arc<AtomicU64>,
        boot: Instant,
        last_activity_ms: Arc<AtomicU64>,
    }

    impl SharedService {
        fn new() -> Self {
            Self {
                corpus: Arc::new(RwLock::new(ServiceCorpus::default())),
                epoch: Arc::new(AtomicU64::new(0)),
                boot: Instant::now(),
                last_activity_ms: Arc::new(AtomicU64::new(0)),
            }
        }

        fn touch_activity(&self) {
            self.last_activity_ms
                .store(monotonic_ms(self.boot), Ordering::Release);
        }

        fn wake_if_standby(&self) {
            self.touch_activity();
            let needs_wake = {
                let guard = self.corpus.read().unwrap_or_else(|e| e.into_inner());
                guard.state == "standby"
            };
            if needs_wake {
                self.trigger_scan(Vec::new());
            }
        }

        fn enter_standby(&self) {
            self.epoch.fetch_add(1, Ordering::AcqRel);
            {
                let mut guard = self.corpus.write().unwrap_or_else(|e| e.into_inner());
                if guard.state == "standby" && guard.volumes.is_empty() {
                    return;
                }
                guard.volumes = Vec::new();
                guard.state = "standby".to_owned();
                guard.scan_ms = 0.0;
                guard.usn_watching = false;
                guard.error = None;
            }
            trim_working_set();
        }

        fn trigger_scan(&self, include_drives: Vec<String>) {
            let my_epoch = self.epoch.fetch_add(1, Ordering::AcqRel) + 1;
            {
                let mut guard = self.corpus.write().unwrap_or_else(|e| e.into_inner());
                guard.state = "indexing".to_owned();
                guard.usn_watching = false;
                guard.error = None;
            }

            let corpus = Arc::clone(&self.corpus);
            let epoch = Arc::clone(&self.epoch);
            let boot = self.boot;
            let last_activity_ms = Arc::clone(&self.last_activity_ms);

            let _ = std::thread::Builder::new()
                .name("svc-mft-scanner".to_owned())
                .spawn(move || {
                    let started = Instant::now();
                    let drives = list_fixed_drives(&include_drives);
                    let non_ntfs_roots: Vec<String> = drives
                        .iter()
                        .filter(|d| !d.is_ntfs)
                        .map(|d| d.root.clone())
                        .collect();
                    let results: Vec<Result<VolumeIndex, String>> = std::thread::scope(|scope| {
                        let handles: Vec<_> = drives
                            .iter()
                            .map(|drv| scope.spawn(move || scan_fixed_volume(drv)))
                            .collect();
                        handles
                            .into_iter()
                            .map(|h| {
                                h.join().unwrap_or_else(|_| {
                                    Err("Volume scan worker panicked".to_owned())
                                })
                            })
                            .collect()
                    });

                    if epoch.load(Ordering::Acquire) != my_epoch || STOP_FLAG.load(Ordering::Acquire) {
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

                    let has_usn = vols.iter().any(|v| v.journal_id != 0);
                    let elapsed_ms = (started.elapsed().as_secs_f64() * 1000.0 * 10.0).round() / 10.0;
                    {
                        let mut guard = corpus.write().unwrap_or_else(|e| e.into_inner());
                        guard.volumes = vols;
                        guard.state = "ready".to_owned();
                        guard.scan_ms = elapsed_ms;
                        guard.usn_watching = has_usn || !non_ntfs_roots.is_empty();
                        guard.error = if errs.is_empty() {
                            None
                        } else {
                            Some(errs.join("; "))
                        };
                    }
                    last_activity_ms.store(monotonic_ms(boot), Ordering::Release);

                    // Spawn live ReadDirectoryChangesW watchers for non-NTFS fixed drives (e.g. ReFS Dev Drive).
                    for root in non_ntfs_roots {
                        let c = Arc::clone(&corpus);
                        let ep = Arc::clone(&epoch);
                        let _ = std::thread::Builder::new()
                            .name(format!("svc-watch-{}", root.trim_end_matches('\\')))
                            .spawn(move || {
                                let root_key = root.to_lowercase();
                                watch_non_ntfs_volume(
                                    &root,
                                    || {
                                        STOP_FLAG.load(Ordering::Acquire)
                                            || ep.load(Ordering::Acquire) != my_epoch
                                    },
                                    |rel, is_delete, is_dir| {
                                        let mut guard = c.write().unwrap_or_else(|e| e.into_inner());
                                        if let Some(vol) = guard
                                            .volumes
                                            .iter_mut()
                                            .find(|v| v.root.to_lowercase() == root_key)
                                        {
                                            if is_delete {
                                                vol.remove_relative_path(&rel);
                                            } else {
                                                vol.upsert_relative_path(&rel, is_dir);
                                            }
                                        }
                                    },
                                );
                            });
                    }

                    if has_usn {
                        while !STOP_FLAG.load(Ordering::Acquire)
                            && epoch.load(Ordering::Acquire) == my_epoch
                        {
                            std::thread::sleep(Duration::from_millis(1200));
                            if STOP_FLAG.load(Ordering::Acquire)
                                || epoch.load(Ordering::Acquire) != my_epoch
                            {
                                break;
                            }
                            let mut guard = corpus.write().unwrap_or_else(|e| e.into_inner());
                            for vol in &mut guard.volumes {
                                if vol.journal_id != 0 {
                                    let _ = poll_usn_updates(vol);
                                }
                            }
                        }
                    }
                });
        }

        fn handle_request(&self, req: PipeRequest) -> PipeResponse {
            match req {
                PipeRequest::Heartbeat => {
                    self.wake_if_standby();
                    PipeResponse::Ack {
                        message: "ok".to_owned(),
                    }
                }
                PipeRequest::Status => {
                    self.wake_if_standby();
                    let guard = self.corpus.read().unwrap_or_else(|e| e.into_inner());
                    let indexed_files: u32 = guard
                        .volumes
                        .iter()
                        .map(|v| v.live_count)
                        .sum();
                    let indexed_volumes = guard.volumes.iter().map(|v| v.root.clone()).collect();
                    PipeResponse::Status {
                        state: guard.state.clone(),
                        indexed_files,
                        indexed_volumes,
                        scan_ms: guard.scan_ms,
                        usn_watching: guard.usn_watching,
                        error: guard.error.clone(),
                    }
                }
                PipeRequest::Rebuild { include_drives } => {
                    self.touch_activity();
                    self.trigger_scan(include_drives);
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
                    self.wake_if_standby();
                    let started = Instant::now();
                    let parsed = parse_query(&query, &scope);
                    let guard = self.corpus.read().unwrap_or_else(|e| e.into_inner());
                    let total_indexed: u32 = guard
                        .volumes
                        .iter()
                        .map(|v| v.live_count)
                        .sum();
                    let empty_mru: HashMap<String, u32> = HashMap::new();
                    let hits = search_volumes_raw(
                        &guard.volumes,
                        &empty_mru,
                        &parsed,
                        &current_dir,
                        (limit as usize).clamp(1, 200),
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
                        elapsed_ms,
                        total_indexed,
                    }
                }
            }
        }
    }

    fn to_wide(s: &str) -> Vec<u16> {
        std::ffi::OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    fn run_sc(args: &[&str]) -> std::io::Result<std::process::ExitStatus> {
        Command::new("sc.exe")
            .args(args)
            .creation_flags(CREATE_NO_WINDOW)
            .status()
    }

    /// Copies the service binary into `%ProgramData%\NshFileExplorer`, registers, and starts SCM service.
    pub fn install_self() -> Result<(), String> {
        let current = std::env::current_exe()
            .map_err(|e| format!("Failed to locate current binary: {e}"))?;
        let target = installed_service_exe_path();

        let same_binary = current
            .to_string_lossy()
            .eq_ignore_ascii_case(&target.to_string_lossy());

        // Stop any existing instance before overwriting binary.
        let _ = run_sc(&["stop", SERVICE_NAME]);
        for _ in 0..20 {
            std::thread::sleep(Duration::from_millis(120));
            if same_binary {
                break;
            }
            if let Some(parent) = target.parent() {
                let _ = fs::create_dir_all(parent);
            }
            if fs::copy(&current, &target).is_ok() {
                break;
            }
        }

        if !same_binary && !target.exists() {
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("Failed to create ProgramData folder: {e}"))?;
            }
            fs::copy(&current, &target)
                .map_err(|e| format!("Failed to copy service binary to {}: {e}", target.display()))?;
        }

        let _ = run_sc(&["delete", SERVICE_NAME]);
        std::thread::sleep(Duration::from_millis(250));

        let target_str = target.to_string_lossy().into_owned();
        let status = run_sc(&[
            "create",
            SERVICE_NAME,
            "binPath=",
            &target_str,
            "start=",
            "auto",
            "DisplayName=",
            SERVICE_DISPLAY_NAME,
        ])
        .map_err(|e| format!("Failed to invoke sc.exe create: {e}"))?;
        if !status.success() {
            return Err(format!("sc.exe create failed with exit code {:?}", status.code()));
        }

        let _ = run_sc(&[
            "description",
            SERVICE_NAME,
            "Maintains a real-time NTFS MFT/USN file index for NSH File Explorer Quick Search.",
        ]);
        let _ = run_sc(&[
            "failure",
            SERVICE_NAME,
            "reset=",
            "86400",
            "actions=",
            "restart/5000/restart/15000/\"\"/0",
        ]);

        let start_status =
            run_sc(&["start", SERVICE_NAME]).map_err(|e| format!("Failed to start service: {e}"))?;
        if !start_status.success() {
            return Err(format!(
                "sc.exe start failed with exit code {:?}",
                start_status.code()
            ));
        }

        Ok(())
    }

    /// Stops and deletes `NshIndexService` and removes the installed executable when possible.
    pub fn uninstall_self() -> Result<(), String> {
        let _ = run_sc(&["stop", SERVICE_NAME]);
        std::thread::sleep(Duration::from_millis(400));
        let _ = run_sc(&["delete", SERVICE_NAME]);
        let target = installed_service_exe_path();
        if target.exists() {
            let _ = fs::remove_file(&target);
        }
        Ok(())
    }

    /// Runs the Named Pipe server + on-demand NTFS/ReFS indexer until `STOP_FLAG` is set.
    ///
    /// Starts in low-memory `"standby"` (~3-5 MB), wakes automatically when VeloFiles connects,
    /// and releases all index memory back to standby 12s after the last UI heartbeat.
    pub fn run_server_loop() {
        let svc = Arc::new(SharedService::new());
        trim_working_set();

        // Idle watchdog: releases index memory shortly after VeloFiles exits.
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
                        let is_active = {
                            let guard = svc_watch
                                .corpus
                                .read()
                                .unwrap_or_else(|e| e.into_inner());
                            guard.state != "standby"
                        };
                        if !is_active {
                            continue;
                        }
                        let now = monotonic_ms(svc_watch.boot);
                        let last = svc_watch.last_activity_ms.load(Ordering::Acquire);
                        if now.saturating_sub(last) >= IDLE_STANDBY_MS {
                            svc_watch.enter_standby();
                        }
                    }
                });
        }

        let pipe_w = to_wide(PIPE_NAME);
        // Allow Authenticated Users (normal non-elevated desktop user) Read+Write,
        // LocalSystem & Administrators Full Access; reject remote clients via pipe flag.
        let sddl_w = to_wide("D:(A;;GRGW;;;AU)(A;;GA;;;SY)(A;;GA;;;BA)");

        while !STOP_FLAG.load(Ordering::Acquire) {
            let mut sd = PSECURITY_DESCRIPTOR::default();
            let sd_ok = unsafe {
                ConvertStringSecurityDescriptorToSecurityDescriptorW(
                    PCWSTR(sddl_w.as_ptr()),
                    SDDL_REVISION_1,
                    &mut sd,
                    None,
                )
            }
            .is_ok();

            let sa = SECURITY_ATTRIBUTES {
                nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: sd.0,
                bInheritHandle: FALSE,
            };

            let handle = unsafe {
                CreateNamedPipeW(
                    PCWSTR(pipe_w.as_ptr()),
                    PIPE_ACCESS_DUPLEX,
                    PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                    PIPE_UNLIMITED_INSTANCES,
                    65536,
                    16384,
                    0,
                    if sd_ok { Some(&sa) } else { None },
                )
            };

            if sd_ok && !sd.0.is_null() {
                unsafe {
                    let _ = LocalFree(HLOCAL(sd.0));
                }
            }

            if handle == INVALID_HANDLE_VALUE || handle.is_invalid() {
                std::thread::sleep(Duration::from_millis(250));
                continue;
            }

            let connected = unsafe {
                match ConnectNamedPipe(handle, None) {
                    Ok(()) => true,
                    Err(_) => GetLastError() == ERROR_PIPE_CONNECTED,
                }
            };

            if !connected || STOP_FLAG.load(Ordering::Acquire) {
                unsafe {
                    let _ = DisconnectNamedPipe(handle);
                    let _ = CloseHandle(handle);
                }
                continue;
            }

            let svc_clone = Arc::clone(&svc);
            let raw_handle = handle.0 as usize;
            let _ = std::thread::Builder::new()
                .name("svc-pipe-worker".to_owned())
                .spawn(move || handle_client(raw_handle, svc_clone));
        }
    }

    fn handle_client(raw_handle: usize, svc: Arc<SharedService>) {
        let handle = HANDLE(raw_handle as *mut std::ffi::c_void);
        let mut file = unsafe { File::from_raw_handle(handle.0 as _) };
        let mut line = String::new();
        {
            let mut reader = BufReader::new(&file);
            if reader.read_line(&mut line).is_err() || line.trim().is_empty() {
                unsafe {
                    let _ = DisconnectNamedPipe(handle);
                }
                return;
            }
        }

        let response = match serde_json::from_str::<PipeRequest>(line.trim()) {
            Ok(req) => svc.handle_request(req),
            Err(e) => PipeResponse::Error {
                message: format!("Malformed IPC request: {e}"),
            },
        };

        if let Ok(mut json) = serde_json::to_string(&response) {
            json.push('\n');
            let _ = file.write_all(json.as_bytes());
            let _ = file.flush();
            // FlushFileBuffers blocks until the client reads all bytes from the pipe buffer
            // so DisconnectNamedPipe never truncates large search responses.
            unsafe {
                let _ = FlushFileBuffers(handle);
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
                STOP_FLAG.store(true, Ordering::Release);
                // Wake blocked ConnectNamedPipe immediately with a quick local connect.
                let _ = OpenOptions::new().read(true).write(true).open(PIPE_NAME);
                NO_ERROR.0
            }
            SERVICE_CONTROL_INTERROGATE => NO_ERROR.0,
            _ => NO_ERROR.0,
        }
    }

    unsafe extern "system" fn service_main(_argc: u32, _argv: *mut PWSTR) {
        let name_w = to_wide(SERVICE_NAME);
        let Ok(handle) = (unsafe {
            RegisterServiceCtrlHandlerExW(
                PCWSTR(name_w.as_ptr()),
                Some(service_ctrl_handler),
                None,
            )
        }) else {
            return;
        };
        if let Ok(mut g) = STATUS_HANDLE.lock() {
            *g = Some(handle.0 as isize);
        }

        set_scm_state(SERVICE_START_PENDING, 1);
        set_scm_state(SERVICE_RUNNING, 0);

        run_server_loop();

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
        if args.iter().any(|a| a == "--install") {
            if let Err(e) = service_app::install_self() {
                eprintln!("Install failed: {e}");
                std::process::exit(1);
            }
            return;
        }
        if args.iter().any(|a| a == "--uninstall") {
            if let Err(e) = service_app::uninstall_self() {
                eprintln!("Uninstall failed: {e}");
                std::process::exit(1);
            }
            return;
        }
        if args.iter().any(|a| a == "--console") {
            eprintln!("Running NSH Index Service in console mode…");
            service_app::run_server_loop();
            return;
        }
        if let Err(e) = service_app::run_as_windows_service() {
            eprintln!("{e}");
            std::process::exit(1);
        }
    }
    #[cfg(not(windows))]
    {
        eprintln!("nsh-index-service is only supported on Windows.");
    }
}
