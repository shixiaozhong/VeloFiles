//! Wire protocol and Windows Named Pipe client/installer for `VeloFilesIndexService`.

use serde::{Deserialize, Serialize};

/// Local Windows Named Pipe endpoint served by `VeloFilesIndexService.exe`.
pub const PIPE_NAME: &str = r"\\.\pipe\velofiles-index-v1";

/// Windows Service Control Manager (SCM) service identifier.
pub const SERVICE_NAME: &str = "VeloFilesIndexService";

/// Friendly Windows SCM display name.
pub const SERVICE_DISPLAY_NAME: &str = "VeloFiles Index Service";

/// Executable filename for the standalone background index service.
pub const SERVICE_EXE_NAME: &str = "VeloFilesIndexService.exe";

include!(concat!(env!("OUT_DIR"), "/service_release.rs"));

/// Stable exit codes passed from the elevated helper to the unelevated app.
#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SetupFailure {
    Stage = 10,
    Stop = 11,
    Replace = 12,
    Register = 13,
    Start = 14,
    Rollback = 15,
    Uninstall = 16,
    Busy = 17,
    Restored = 18,
}

#[cfg(any(windows, test))]
fn setup_result(code: u32) -> Result<(), String> {
    use SetupFailure::*;
    let reason = match code {
        0 => return Ok(()),
        c if c == Stage as u32 => "Could not prepare the index service files.",
        c if c == Stop as u32 => "Could not stop the previous index service.",
        c if c == Replace as u32 => "Could not replace the index service executable.",
        c if c == Register as u32 => "Could not register the Windows index service.",
        c if c == Start as u32 => "The index service did not start or respond.",
        c if c == Rollback as u32 => {
            "Index service update and rollback failed. Check the Windows service and backup."
        }
        c if c == Uninstall as u32 => "Could not remove the index service or its files.",
        c if c == Busy as u32 => "Another index service operation is in progress.",
        c if c == Restored as u32 => {
            "Index service update failed. The previous version was restored."
        }
        _ => "Index service operation failed.",
    };
    Err(format!("{reason} (exit {code})"))
}

/// Legacy SCM service identifier cleaned up automatically during install/uninstall.
pub const LEGACY_SERVICE_NAME: &str = "NshIndexService";

/// Request message sent from the non-elevated UI process to the background index service.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "cmd", rename_all = "snake_case")]
pub enum PipeRequest {
    /// An older service will reject this command, never waking a full
    /// search index for a client that wants only directory totals.
    Session {
        search: bool,
        folder_sizes: bool,
        idle: bool,
    },
    /// Old servers reject this command without waking an unfiltered index.
    SearchSession {
        folder_sizes: bool,
        idle: bool,
    },
    Inspect,
    Ping,
    ClearCache,
    ResetSizes,
    RefsFolderSizeTotals {
        #[serde(default)]
        extended: bool,
        root: String,
        serial: u64,
        ids: Vec<[u8; 16]>,
    },
    FolderSizeTotals {
        #[serde(default)]
        extended: bool,
        root: String,
        serial: u32,
        ids: Vec<u64>,
    },
    FolderSizeChanges {
        root: String,
        cursor: String,
    },
    Status {
        #[serde(default)]
        folder_sizes: bool,
    },
    Heartbeat {
        #[serde(default)]
        folder_sizes: bool,
        #[serde(default)]
        idle: bool,
    },
    SetIdle {
        idle: bool,
    },
    Rebuild {
        #[serde(default)]
        folder_sizes: bool,
        #[serde(default)]
        include_drives: Vec<String>,
    },
    // A server can be replaced between the session probe and a query.
    // Accept legacy clients but never send a query that an old server could serve.
    #[serde(rename = "visible_search", alias = "search")]
    Search {
        query: String,
        scope: String,
        current_dir: String,
        limit: u32,
    },
}

/// Compact search hit serialized over the Named Pipe.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PipeHit {
    pub id: String,
    pub kind: String,
    pub name: String,
    pub path: String,
    pub parent_dir: String,
    pub extension: String,
    pub score: i32,
}

/// Response message returned by the background index service.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PipeResponse {
    Cache {
        bytes: u64,
    },
    RefsFolderSizeTotals {
        #[serde(flatten)]
        batch: crate::mft::Checked<[u8; 16]>,
    },
    FolderSizeTotals {
        #[serde(flatten)]
        batch: crate::mft::Checked<u64>,
    },
    FolderSizeChanges {
        changes: crate::types::FolderSizeChanges,
    },
    Status {
        state: String,
        indexed_files: u32,
        indexed_volumes: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        resyncing_volumes: Option<Vec<String>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        recovery_revision: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        folder_size_index: Option<Box<crate::FolderSizeIndexStatus>>,
        scan_ms: f64,
        usn_watching: bool,
        error: Option<String>,
        #[serde(default)]
        service_version: Option<String>,
        // All releases before the independent build counter are build zero.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        service_build: Option<u32>,
        #[serde(default)]
        filtered_search: bool,
    },
    Search {
        items: Vec<PipeHit>,
        #[serde(default)]
        queue_ms: f64,
        elapsed_ms: f64,
        total_indexed: u32,
    },
    Ack {
        message: String,
    },
    Error {
        message: String,
    },
}

impl PipeRequest {
    #[cfg(any(windows, test))]
    fn needs_impersonation(&self) -> bool {
        matches!(
            self,
            PipeRequest::Search { .. }
                | PipeRequest::FolderSizeTotals { .. }
                | PipeRequest::RefsFolderSizeTotals { .. }
        )
    }
}

#[cfg(windows)]
fn is_trusted_service_owner(owner: windows::Win32::Security::PSID) -> bool {
    use windows::Win32::Security::{
        CreateWellKnownSid, EqualSid, PSID, WinBuiltinAdministratorsSid, WinLocalSystemSid,
    };
    if owner.0.is_null() {
        return false;
    }
    for well_known in [WinLocalSystemSid, WinBuiltinAdministratorsSid] {
        let mut buf = [0u8; 68];
        let mut size = buf.len() as u32;
        let sid = PSID(buf.as_mut_ptr().cast());
        if unsafe { CreateWellKnownSid(well_known, None, sid, &mut size) }.is_ok()
            && unsafe { EqualSid(owner, sid) }.is_ok()
        {
            return true;
        }
    }
    false
}

#[cfg(windows)]
fn verify_pipe_server(handle: windows::Win32::Foundation::HANDLE) -> Result<(), String> {
    use windows::Win32::Foundation::{HLOCAL, LocalFree};
    use windows::Win32::Security::Authorization::{GetSecurityInfo, SE_KERNEL_OBJECT};
    use windows::Win32::Security::{OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID};

    let mut owner = PSID::default();
    let mut sd = PSECURITY_DESCRIPTOR::default();
    let err = unsafe {
        GetSecurityInfo(
            handle,
            SE_KERNEL_OBJECT,
            OWNER_SECURITY_INFORMATION,
            Some(&mut owner),
            None,
            None,
            None,
            Some(&mut sd),
        )
    };
    struct SdGuard(PSECURITY_DESCRIPTOR);
    impl Drop for SdGuard {
        fn drop(&mut self) {
            if !self.0.0.is_null() {
                unsafe {
                    let _ = LocalFree(HLOCAL(self.0.0));
                }
            }
        }
    }
    let _guard = SdGuard(sd);
    if err.0 != 0 {
        return Err(format!(
            "Could not verify index service pipe owner (win32 {})",
            err.0
        ));
    }
    if !is_trusted_service_owner(owner) {
        return Err("Refused untrusted index service pipe endpoint".to_owned());
    }
    Ok(())
}

#[cfg(windows)]
static SERVICE_SEEN_ONLINE: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

/// Sends a single JSON-line request to the running `VeloFilesIndexService` Named Pipe and reads one JSON-line response
/// using overlapped I/O with strict per-request timeouts so a wedged service can never block worker threads forever.
pub fn send_request(req: &PipeRequest) -> Result<PipeResponse, String> {
    send_cancellable(req, &|| false)
}

pub fn send_cancellable(
    req: &PipeRequest,
    cancelled: &dyn Fn() -> bool,
) -> Result<PipeResponse, String> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use std::sync::atomic::Ordering;
        use std::time::{Duration, Instant};
        use windows::Win32::Foundation::{
            CloseHandle, ERROR_IO_PENDING, ERROR_SEM_TIMEOUT, GetLastError, HANDLE,
            INVALID_HANDLE_VALUE, WAIT_OBJECT_0, WAIT_TIMEOUT,
        };
        use windows::Win32::Storage::FileSystem::{
            CreateFileW, FILE_FLAG_OVERLAPPED, FILE_FLAGS_AND_ATTRIBUTES, FILE_GENERIC_READ,
            FILE_GENERIC_WRITE, FILE_SHARE_NONE, OPEN_EXISTING, ReadFile, SECURITY_ANONYMOUS,
            SECURITY_IMPERSONATION, SECURITY_SQOS_PRESENT, WriteFile,
        };
        use windows::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};
        use windows::Win32::System::Pipes::WaitNamedPipeW;
        use windows::Win32::System::Threading::{CreateEventW, ResetEvent, WaitForSingleObject};
        use windows::core::PCWSTR;

        const ERROR_FILE_NOT_FOUND_CODE: u32 = 2;
        const ERROR_PIPE_BUSY_CODE: u32 = 231;

        struct HandleGuard(HANDLE);
        impl Drop for HandleGuard {
            fn drop(&mut self) {
                if !self.0.is_invalid() && !self.0.0.is_null() {
                    unsafe {
                        let _ = CloseHandle(self.0);
                    }
                }
            }
        }

        let wide: Vec<u16> = std::ffi::OsStr::new(PIPE_NAME)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();

        let is_search = matches!(req, PipeRequest::Search { .. });
        const POLL_MS: u32 = 8;
        let seen_online = SERVICE_SEEN_ONLINE.load(Ordering::Acquire);
        let max_attempts: usize = if seen_online { 12 } else { 3 };
        let mut last_err = String::new();
        let mut opened: Option<HandleGuard> = None;

        for attempt in 0..max_attempts {
            if cancelled() {
                return Err("Search cancelled".to_owned());
            }
            // Wait briefly if all pipe instances are momentarily busy, and retry across
            // single-instance CreateNamedPipeW rotation windows under concurrent UI/IPC load.
            let mut wait_left = 120u32;
            while wait_left > 0 {
                let ms = if is_search {
                    wait_left.min(POLL_MS)
                } else {
                    wait_left
                };
                let ready = unsafe { WaitNamedPipeW(PCWSTR(wide.as_ptr()), ms).as_bool() };
                let timed_out = !ready && unsafe { GetLastError() } == ERROR_SEM_TIMEOUT;
                if cancelled() {
                    return Err("Search cancelled".to_owned());
                }
                if !timed_out {
                    break;
                }
                wait_left -= ms;
            }
            let sqos = if req.needs_impersonation() {
                SECURITY_SQOS_PRESENT.0 | SECURITY_IMPERSONATION.0
            } else {
                SECURITY_SQOS_PRESENT.0 | SECURITY_ANONYMOUS.0
            };
            let handle_res = unsafe {
                CreateFileW(
                    PCWSTR(wide.as_ptr()),
                    (FILE_GENERIC_READ | FILE_GENERIC_WRITE).0,
                    FILE_SHARE_NONE,
                    None,
                    OPEN_EXISTING,
                    FILE_FLAGS_AND_ATTRIBUTES(FILE_FLAG_OVERLAPPED.0 | sqos),
                    HANDLE::default(),
                )
            };
            match handle_res {
                Ok(h) if h != INVALID_HANDLE_VALUE && !h.is_invalid() => {
                    opened = Some(HandleGuard(h));
                    break;
                }
                Ok(_) => {
                    last_err = "Index service returned invalid pipe handle".to_owned();
                    break;
                }
                Err(e) => {
                    let code = unsafe { GetLastError().0 };
                    last_err = format!("Index service not reachable: {e}");
                    let can_retry = code == ERROR_PIPE_BUSY_CODE
                        || (code == ERROR_FILE_NOT_FOUND_CODE && attempt + 1 < max_attempts);
                    if !can_retry || attempt + 1 >= max_attempts {
                        if code == ERROR_FILE_NOT_FOUND_CODE {
                            SERVICE_SEEN_ONLINE.store(false, Ordering::Release);
                        }
                        break;
                    }
                    let backoff_ms = match attempt {
                        0 => 1,
                        1 => 3,
                        2 => 5,
                        _ => 8,
                    };
                    std::thread::sleep(Duration::from_millis(backoff_ms));
                }
            }
        }

        let pipe = opened.ok_or(last_err)?;
        verify_pipe_server(pipe.0)?;
        SERVICE_SEEN_ONLINE.store(true, Ordering::Release);
        let io_event_raw = unsafe { CreateEventW(None, true, false, PCWSTR::null()) }
            .map_err(|e| format!("Failed to create IPC event: {e}"))?;
        let io_event = HandleGuard(io_event_raw);

        let timeout = match req {
            PipeRequest::Search { .. } => Duration::from_millis(6000),
            _ => Duration::from_millis(2500),
        };
        let deadline = Instant::now() + timeout;

        let wait_overlapped = |ov: &mut OVERLAPPED| -> Result<u32, String> {
            let mut transferred = 0;
            let reason = loop {
                if cancelled() {
                    break "Search cancelled";
                }
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    break "Timed out waiting for index service IPC response";
                }
                let wait_ms = remaining.as_millis().max(1) as u32;
                let wait_ms = if is_search {
                    wait_ms.min(POLL_MS)
                } else {
                    wait_ms
                };
                let wait = unsafe { WaitForSingleObject(io_event.0, wait_ms) };
                if wait == WAIT_OBJECT_0 {
                    unsafe { GetOverlappedResult(pipe.0, ov, &mut transferred, false) }
                        .map_err(|e| format!("IPC I/O failed: {e}"))?;
                    return Ok(transferred);
                }
                if wait != WAIT_TIMEOUT {
                    break "Failed to wait for index service IPC";
                }
            };
            // Drain the operation before dropping its stack buffer and closing the pipe.
            unsafe {
                let _ = CancelIoEx(pipe.0, Some(ov as *const OVERLAPPED));
                let _ = GetOverlappedResult(pipe.0, ov, &mut transferred, true);
            }
            Err(reason.to_owned())
        };

        let mut payload =
            serde_json::to_string(req).map_err(|e| format!("Failed to encode IPC request: {e}"))?;
        payload.push('\n');

        let mut written_total = 0usize;
        let payload_bytes = payload.as_bytes();
        while written_total < payload_bytes.len() {
            if cancelled() {
                return Err("Search cancelled".to_owned());
            }
            let _ = unsafe { ResetEvent(io_event.0) };
            let mut ov = OVERLAPPED {
                hEvent: io_event.0,
                ..Default::default()
            };
            let mut n: u32 = 0;
            let write_res = unsafe {
                WriteFile(
                    pipe.0,
                    Some(&payload_bytes[written_total..]),
                    Some(&mut n),
                    Some(&mut ov),
                )
            };
            let step = match write_res {
                Ok(()) => n,
                Err(_) if unsafe { GetLastError() } == ERROR_IO_PENDING => {
                    wait_overlapped(&mut ov)?
                }
                Err(e) => return Err(format!("Failed to write IPC request: {e}")),
            };
            if step == 0 {
                return Err("Index service closed pipe during request write".to_owned());
            }
            written_total += step as usize;
        }

        let mut response_bytes = Vec::with_capacity(4096);
        let mut chunk = [0u8; 8192];
        loop {
            if cancelled() {
                return Err("Search cancelled".to_owned());
            }
            let _ = unsafe { ResetEvent(io_event.0) };
            let mut ov = OVERLAPPED {
                hEvent: io_event.0,
                ..Default::default()
            };
            let mut n: u32 = 0;
            let read_res =
                unsafe { ReadFile(pipe.0, Some(&mut chunk), Some(&mut n), Some(&mut ov)) };
            let got = match read_res {
                Ok(()) => n as usize,
                Err(_) if unsafe { GetLastError() } == ERROR_IO_PENDING => {
                    wait_overlapped(&mut ov)? as usize
                }
                Err(_) => break,
            };
            if got == 0 {
                break;
            }
            if let Some(nl) = chunk[..got].iter().position(|&b| b == b'\n') {
                response_bytes.extend_from_slice(&chunk[..nl]);
                break;
            }
            response_bytes.extend_from_slice(&chunk[..got]);
            if response_bytes.len() > 8 * 1024 * 1024 {
                return Err("IPC response exceeded maximum size".to_owned());
            }
        }

        let line = String::from_utf8(response_bytes)
            .map_err(|e| format!("Invalid UTF-8 IPC response: {e}"))?;
        let trimmed = line.trim();
        if trimmed.is_empty() {
            return Err("Empty response from index service".to_owned());
        }
        serde_json::from_str::<PipeResponse>(trimmed)
            .map_err(|e| format!("Invalid IPC response: {e}"))
    }
    #[cfg(not(windows))]
    {
        let _ = (req, cancelled);
        Err("Windows index service is only supported on Windows.".to_owned())
    }
}

/// Checking installation must not wake a stopped indexer through a Status request.
pub fn is_service_installed() -> bool {
    cfg!(windows) && installed_service_exe_path().is_file()
}

fn program_data_dir() -> std::path::PathBuf {
    #[cfg(windows)]
    {
        use windows::Win32::System::Com::CoTaskMemFree;
        use windows::Win32::UI::Shell::{
            FOLDERID_ProgramData, KF_FLAG_DEFAULT, SHGetKnownFolderPath,
        };
        if let Ok(raw) =
            unsafe { SHGetKnownFolderPath(&FOLDERID_ProgramData, KF_FLAG_DEFAULT, None) }
        {
            let text = unsafe { raw.to_string() }.ok();
            unsafe { CoTaskMemFree(Some(raw.0.cast())) };
            if let Some(dir) = text.filter(|s| !s.is_empty()) {
                return std::path::PathBuf::from(dir);
            }
        }
    }
    std::path::PathBuf::from(r"C:\ProgramData")
}

/// Target install path for the background service binary: `%ProgramData%\VeloFiles\VeloFilesIndexService.exe`.
pub fn installed_service_exe_path() -> std::path::PathBuf {
    program_data_dir().join("VeloFiles").join(SERVICE_EXE_NAME)
}

/// Legacy install path cleaned up automatically when installing or uninstalling `VeloFilesIndexService`.
pub fn legacy_service_exe_path() -> std::path::PathBuf {
    program_data_dir()
        .join("NshFileExplorer")
        .join("nsh-index-service.exe")
}

/// Both the unelevated maintenance check and the serialized setup helper
/// must match the exact bundled service path recorded by the installer.
#[cfg(windows)]
pub fn owns_service(target: &std::path::Path, source: &std::path::Path) -> bool {
    std::fs::read_to_string(target.with_extension("owner")).is_ok_and(|p| {
        let owner = std::path::Path::new(&p);
        owner.is_absolute()
            && owner
                .iter()
                .map(|s| s.to_ascii_lowercase())
                .eq(source.iter().map(|s| s.to_ascii_lowercase()))
    })
}

// NSH preserves the project-relative windows.assets path under nsh/assets.
fn service_asset(app_dir: &std::path::Path) -> std::path::PathBuf {
    app_dir
        .join("nsh/assets/ext/quick-search/target/release")
        .join(SERVICE_EXE_NAME)
}

// A previous release build can predate the protocol used by the dev host.
// On equal timestamps prefer debug, the usual development profile.
#[cfg(any(debug_assertions, test))]
fn development_service(target: &std::path::Path) -> Option<std::path::PathBuf> {
    ["release", "debug"]
        .into_iter()
        .filter_map(|profile| {
            let path = target.join(profile).join(SERVICE_EXE_NAME);
            let meta = path.metadata().ok()?;
            meta.is_file().then(|| (meta.modified().ok(), path))
        })
        .max_by_key(|(modified, _)| *modified)
        .map(|(_, path)| path)
}

pub fn locate_bundled_service_binary() -> Option<std::path::PathBuf> {
    #[cfg(debug_assertions)]
    if let Some(path) =
        development_service(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("target"))
    {
        return Some(path);
    }

    // Packaged releases only elevate their app-relative asset, never a CWD candidate.
    let exe = std::env::current_exe().ok()?;
    let asset = service_asset(exe.parent()?);
    asset.is_file().then_some(asset)
}

/// Returns `true` when both files exist and their byte contents differ.
pub fn files_differ(a: &std::path::Path, b: &std::path::Path) -> bool {
    use std::io::Read;

    let (Ok(meta_a), Ok(meta_b)) = (std::fs::metadata(a), std::fs::metadata(b)) else {
        return false;
    };
    if !meta_a.is_file() || !meta_b.is_file() {
        return false;
    }
    if meta_a.len() != meta_b.len() {
        return true;
    }
    let (Ok(mut file_a), Ok(mut file_b)) = (std::fs::File::open(a), std::fs::File::open(b)) else {
        return false;
    };

    let mut buf_a = [0u8; 65_536];
    let mut buf_b = [0u8; 65_536];
    loop {
        let Ok(n_a) = file_a.read(&mut buf_a) else {
            return false;
        };
        let Ok(n_b) = file_b.read(&mut buf_b) else {
            return false;
        };
        if n_a != n_b {
            return true;
        }
        if n_a == 0 {
            return false;
        }
        if buf_a[..n_a] != buf_b[..n_b] {
            return true;
        }
    }
}

#[cfg(windows)]
#[derive(PartialEq, Eq)]
struct ServiceCompareKey {
    bundled: std::path::PathBuf,
    bundled_len: u64,
    bundled_mtime: Option<std::time::SystemTime>,
    installed_len: u64,
    installed_mtime: Option<std::time::SystemTime>,
}

#[cfg(windows)]
static SERVICE_DIFF_CACHE: std::sync::OnceLock<
    std::sync::Mutex<Option<(ServiceCompareKey, bool)>>,
> = std::sync::OnceLock::new();

/// Parses a semantic version string such as `"0.2.0"` or `"v1.3.2-rc.1"` into `(major, minor, patch)`.
pub fn parse_semver_tuple(raw: &str) -> Option<(u32, u32, u32)> {
    let trimmed = raw.trim().trim_start_matches(['v', 'V']);
    let core = trimmed.split(['-', '+']).next()?.trim();
    if core.is_empty() {
        return None;
    }
    let mut parts = core.split('.');
    let major: u32 = parts.next()?.parse().ok()?;
    let minor: u32 = match parts.next() {
        Some(p) => p.parse().ok()?,
        None => 0,
    };
    let patch: u32 = match parts.next() {
        Some(p) => p.parse().ok()?,
        None => 0,
    };
    Some((major, minor, patch))
}

/// Semver takes precedence. A legacy service with the same version but
/// no build number predates every numbered build.
pub fn compare_service_release(version: &str, build: Option<u32>) -> Option<std::cmp::Ordering> {
    let bundled = (
        parse_semver_tuple(BUNDLED_SERVICE_VERSION)?,
        BUNDLED_SERVICE_BUILD,
    );
    let running = (parse_semver_tuple(version)?, build.unwrap_or(0));
    Some(bundled.cmp(&running))
}

/// Only compare a live service. A stopped service's different bytes cannot establish upgrade order.
pub fn is_service_update_available(
    service_connected: bool,
    running_version: Option<&str>,
    running_build: Option<u32>,
) -> bool {
    #[cfg(windows)]
    {
        if !service_connected {
            return false;
        }
        let installed = installed_service_exe_path();
        if !installed.is_file() {
            return false;
        }
        let Some(bundled) = locate_bundled_service_binary() else {
            return false;
        };
        if bundled
            .to_string_lossy()
            .eq_ignore_ascii_case(&installed.to_string_lossy())
        {
            return false;
        }

        if let Some(order) = running_version.and_then(|v| compare_service_release(v, running_build))
        {
            return order.is_gt();
        }

        let (Ok(meta_b), Ok(meta_i)) = (std::fs::metadata(&bundled), std::fs::metadata(&installed))
        else {
            return false;
        };
        let key = ServiceCompareKey {
            bundled: bundled.clone(),
            bundled_len: meta_b.len(),
            bundled_mtime: meta_b.modified().ok(),
            installed_len: meta_i.len(),
            installed_mtime: meta_i.modified().ok(),
        };

        let cache = SERVICE_DIFF_CACHE.get_or_init(|| std::sync::Mutex::new(None));
        if let Ok(guard) = cache.lock()
            && let Some((cached_key, cached_val)) = guard.as_ref()
            && *cached_key == key
        {
            return *cached_val;
        }

        let differs = files_differ(&bundled, &installed);
        if let Ok(mut guard) = cache.lock() {
            *guard = Some((key, differs));
        }
        differs
    }
    #[cfg(not(windows))]
    {
        let _ = (service_connected, running_version, running_build);
        false
    }
}

#[cfg(windows)]
#[path = "managed_setup.rs"]
pub(crate) mod managed;

pub fn install_service() -> Result<(), String> {
    #[cfg(windows)]
    if managed::installed_copy() {
        return run_setup("--install-managed");
    }
    run_setup("--install")
}

pub fn uninstall_service() -> Result<(), String> {
    run_setup("--uninstall")
}

#[cfg(not(windows))]
fn run_setup(_: &str) -> Result<(), String> {
    Err("Windows index service is only supported on Windows.".to_owned())
}

// A legacy helper can exit successfully after reinstalling an obsolete service.
// Verify the running pipe from the client's side without waking the index.
#[cfg(any(windows, test))]
fn verify_setup(reply: Result<PipeResponse, String>) -> Result<(), String> {
    match reply {
        Ok(PipeResponse::Status {
            state,
            filtered_search: true,
            service_version: Some(version),
            service_build,
            ..
        }) if matches!(state.as_str(), "standby" | "indexing" | "ready")
            && compare_service_release(&version, service_build)
                .is_some_and(|order| !order.is_gt()) =>
        {
            Ok(())
        }
        Err(_) => Err("Index service did not respond after setup.".into()),
        _ => Err("Index service is incompatible after setup.".into()),
    }
}

#[cfg(windows)]
fn run_setup(arg: &str) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use windows::Win32::Foundation::{ERROR_CANCELLED, HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT};
    use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize};
    use windows::Win32::System::Threading::{GetExitCodeProcess, WaitForSingleObject};
    use windows::Win32::UI::Shell::{
        SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW, ShellExecuteExW,
    };
    use windows::Win32::UI::WindowsAndMessaging::SW_HIDE;
    use windows::core::{PCWSTR, w};

    let bin = locate_bundled_service_binary()
        .ok_or("VeloFilesIndexService.exe is missing from the app directory.")?;
    let exe: Vec<_> = bin.as_os_str().encode_wide().chain([0]).collect();
    let installing = matches!(arg, "--install" | "--install-managed" | "--update-managed");
    let arg: Vec<_> = arg.encode_utf16().chain([0]).collect();
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC,
        lpVerb: w!("runas"),
        lpFile: PCWSTR(exe.as_ptr()),
        lpParameters: PCWSTR(arg.as_ptr()),
        nShow: SW_HIDE.0,
        ..Default::default()
    };
    // Runs on a blocking worker, including the UAC prompt and process wait.
    unsafe {
        let initialized = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
        let launched = ShellExecuteExW(&mut info);
        if initialized {
            CoUninitialize();
        }
        launched.map_err(|err| {
            if err.code() == ERROR_CANCELLED.to_hresult() {
                "Index service operation cancelled.".to_owned()
            } else {
                format!("Could not launch index service setup: {err}")
            }
        })?;
        if info.hProcess.is_invalid() {
            return Err("No handle for index service setup.".to_owned());
        }
        let process = OwnedHandle::from_raw_handle(info.hProcess.0);
        let handle = HANDLE(process.as_raw_handle());
        match WaitForSingleObject(handle, 120_000) {
            WAIT_OBJECT_0 => {
                let mut code = 0;
                GetExitCodeProcess(handle, &mut code).map_err(|err| err.to_string())?;
                setup_result(code)
            }
            WAIT_TIMEOUT => {
                Err("Setup is still running. Check the service status later.".to_owned())
            }
            _ => Err(windows::core::Error::from_win32().to_string()),
        }
    }?;
    if installing {
        verify_setup(send_request(&PipeRequest::Ping))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        BUNDLED_SERVICE_BUILD, BUNDLED_SERVICE_VERSION, PipeResponse, compare_service_release,
        files_differ, parse_semver_tuple,
    };
    use std::fs;

    fn temp_path(name: &str) -> std::path::PathBuf {
        let mut p = std::env::temp_dir();
        p.push(format!(
            "velofiles_service_ipc_test_{}_{}",
            std::process::id(),
            name
        ));
        p
    }

    #[test]
    fn development_service_uses_most_recent_worktree_build() {
        let target = temp_path("profiles");
        let release = target.join("release").join(super::SERVICE_EXE_NAME);
        let debug = target.join("debug").join(super::SERVICE_EXE_NAME);
        let select = || super::development_service(&target);
        assert_eq!(select(), None);
        for path in [&release, &debug] {
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::File::create(path)
                .unwrap()
                .set_modified(std::time::UNIX_EPOCH)
                .unwrap();
            assert_eq!(select().as_ref(), Some(path));
        }
        fs::write(&release, "new release").unwrap();
        assert_eq!(select().as_ref(), Some(&release));
        fs::File::create(&release)
            .unwrap()
            .set_modified(std::time::UNIX_EPOCH)
            .unwrap();
        fs::write(&debug, "new debug").unwrap();
        assert_eq!(select().as_ref(), Some(&debug));
        fs::remove_dir_all(target).unwrap();
    }

    #[test]
    fn setup_requires_a_compatible_live_service_even_after_exit_zero() {
        let status = |state: &str, version: &str, filtered_search| {
            Ok(PipeResponse::Status {
                state: state.into(),
                indexed_files: 0,
                indexed_volumes: vec![],
                resyncing_volumes: None,
                recovery_revision: None,
                folder_size_index: None,
                scan_ms: 0.,
                usn_watching: false,
                error: None,
                service_version: Some(version.into()),
                service_build: Some(BUNDLED_SERVICE_BUILD),
                filtered_search,
            })
        };
        for state in ["standby", "indexing", "ready"] {
            assert!(super::verify_setup(status(state, BUNDLED_SERVICE_VERSION, true)).is_ok());
        }
        let mut old = status("ready", BUNDLED_SERVICE_VERSION, true);
        if let Ok(PipeResponse::Status { service_build, .. }) = &mut old {
            *service_build = None;
        }
        assert!(super::verify_setup(old).is_err());
        assert!(super::verify_setup(status("ready", BUNDLED_SERVICE_VERSION, false)).is_err());
        assert!(super::verify_setup(status("ready", "0.1.0", true)).is_err());
        assert!(
            super::verify_setup(Ok(PipeResponse::Error {
                message: "unknown ping".into()
            }))
            .is_err()
        );
        assert!(super::verify_setup(Err("offline".into())).is_err());
    }

    #[test]
    fn packaged_service_matches_windows_asset_in_app_manifest() {
        let manifest: serde_json::Value =
            serde_json::from_str(include_str!("../../../nsh.json")).unwrap();
        let app_dir = std::path::Path::new("VeloFiles");
        let expected = super::service_asset(app_dir);
        assert!(
            manifest["windows"]["assets"]
                .as_array()
                .unwrap()
                .iter()
                .any(|asset| {
                    app_dir.join("nsh/assets").join(asset.as_str().unwrap()) == expected
                })
        );
    }

    #[test]
    fn helper_exit_codes_distinguish_recovery_from_failure() {
        use super::{SetupFailure, setup_result};
        assert!(setup_result(0).is_ok());
        assert!(
            setup_result(SetupFailure::Restored as u32)
                .unwrap_err()
                .contains("restored")
        );
        assert!(
            setup_result(SetupFailure::Rollback as u32)
                .unwrap_err()
                .contains("rollback failed")
        );
        assert!(setup_result(109).unwrap_err().contains("109"));
    }

    #[test]
    fn same_version_build_order_and_legacy_migration() {
        let v = BUNDLED_SERVICE_VERSION;
        let b = BUNDLED_SERVICE_BUILD;
        assert!(compare_service_release(v, None).unwrap().is_gt());
        assert!(compare_service_release(v, Some(b - 1)).unwrap().is_gt());
        assert!(compare_service_release(v, Some(b)).unwrap().is_eq());
        assert!(compare_service_release(v, Some(b + 1)).unwrap().is_lt());
        assert!(!super::is_service_update_available(false, None, None));
    }

    #[test]
    fn files_differ_detects_identical_and_changed_binaries() {
        let a = temp_path("a.bin");
        let b = temp_path("b.bin");
        let c = temp_path("c.bin");
        let missing = temp_path("missing.bin");

        fs::write(&a, b"velofiles-service-v1-payload").unwrap();
        fs::write(&b, b"velofiles-service-v1-payload").unwrap();
        fs::write(&c, b"velofiles-service-v2-payload").unwrap();

        assert!(!files_differ(&a, &b));
        assert!(files_differ(&a, &c));

        fs::write(&c, b"shorter").unwrap();
        assert!(files_differ(&a, &c));
        assert!(!files_differ(&a, &missing));

        let _ = fs::remove_file(&a);
        let _ = fs::remove_file(&b);
        let _ = fs::remove_file(&c);
    }

    #[test]
    fn compares_service_versions_without_downgrading_newer_installed_service() {
        assert_eq!(parse_semver_tuple("0.2.0"), Some((0, 2, 0)));
        assert_eq!(parse_semver_tuple("v1.4.2-rc.1"), Some((1, 4, 2)));
        assert_eq!(parse_semver_tuple("2.1"), Some((2, 1, 0)));
        assert_eq!(parse_semver_tuple("invalid"), None);
        assert!(parse_semver_tuple(BUNDLED_SERVICE_VERSION).is_some());

        assert!(
            compare_service_release("0.6.1", Some(u32::MAX))
                .unwrap()
                .is_gt()
        );
        assert!(compare_service_release("999.0.0", None).unwrap().is_lt());
        assert_eq!(compare_service_release("invalid", None), None);
    }

    #[test]
    fn pipe_request_impersonation_is_least_privilege() {
        use super::PipeRequest;
        assert!(
            PipeRequest::Search {
                query: "a".into(),
                scope: "all".into(),
                current_dir: String::new(),
                limit: 10,
            }
            .needs_impersonation()
        );
        assert!(
            PipeRequest::FolderSizeTotals {
                extended: false,
                root: r"C:\".into(),
                serial: 1,
                ids: vec![1],
            }
            .needs_impersonation()
        );
        assert!(
            PipeRequest::RefsFolderSizeTotals {
                extended: false,
                root: r"D:\".into(),
                serial: 1,
                ids: vec![[0; 16]],
            }
            .needs_impersonation()
        );
        for req in [
            PipeRequest::Ping,
            PipeRequest::Inspect,
            PipeRequest::ClearCache,
            PipeRequest::ResetSizes,
            PipeRequest::Status {
                folder_sizes: false,
            },
            PipeRequest::Session {
                search: true,
                folder_sizes: true,
                idle: false,
            },
            PipeRequest::SearchSession {
                folder_sizes: false,
                idle: false,
            },
            PipeRequest::Heartbeat {
                folder_sizes: false,
                idle: false,
            },
            PipeRequest::SetIdle { idle: true },
            PipeRequest::FolderSizeChanges {
                root: r"C:\".into(),
                cursor: String::new(),
            },
            PipeRequest::Rebuild {
                folder_sizes: false,
                include_drives: vec![],
            },
        ] {
            assert!(
                !req.needs_impersonation(),
                "unexpected impersonation for {req:?}"
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn pipe_server_owner_verification_accepts_system_and_admins_only() {
        use super::{
            installed_service_exe_path, is_trusted_service_owner, legacy_service_exe_path,
        };
        use windows::Win32::Security::{
            CreateWellKnownSid, PSID, WinAuthenticatedUserSid, WinBuiltinAdministratorsSid,
            WinBuiltinUsersSid, WinLocalSystemSid, WinWorldSid,
        };

        assert!(!is_trusted_service_owner(PSID::default()));
        let check = |wk| {
            let mut buf = [0u8; 68];
            let mut size = buf.len() as u32;
            let sid = PSID(buf.as_mut_ptr().cast());
            unsafe { CreateWellKnownSid(wk, None, sid, &mut size) }.unwrap();
            is_trusted_service_owner(sid)
        };
        assert!(check(WinLocalSystemSid));
        assert!(check(WinBuiltinAdministratorsSid));
        assert!(!check(WinBuiltinUsersSid));
        assert!(!check(WinAuthenticatedUserSid));
        assert!(!check(WinWorldSid));

        assert!(installed_service_exe_path().is_absolute());
        assert!(legacy_service_exe_path().is_absolute());
    }

    #[test]
    fn legacy_status_payload_deserializes_cleanly() {
        // Legacy status payload missing `service_version` still deserializes cleanly
        let legacy_json = r#"{"kind":"status","state":"ready","indexed_files":10,"indexed_volumes":["C:\\"],"scan_ms":12.0,"usn_watching":true,"error":null}"#;
        let parsed: PipeResponse = serde_json::from_str(legacy_json).expect("legacy status");
        assert!(matches!(
            parsed,
            PipeResponse::Status {
                service_version: None,
                service_build: None,
                filtered_search: false,
                resyncing_volumes: None,
                recovery_revision: None,
                folder_size_index: None,
                ..
            }
        ));
    }
}
