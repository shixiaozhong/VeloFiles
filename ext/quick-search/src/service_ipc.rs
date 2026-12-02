//! Wire protocol and Windows Named Pipe client/installer for `NshIndexService`.

use serde::{Deserialize, Serialize};

/// Local Windows Named Pipe endpoint served by `nsh-index-service.exe`.
pub const PIPE_NAME: &str = r"\\.\pipe\nsh-file-explorer-index-v1";

/// Windows Service Control Manager (SCM) service identifier.
pub const SERVICE_NAME: &str = "NshIndexService";

/// Friendly Windows SCM display name.
pub const SERVICE_DISPLAY_NAME: &str = "NSH File Explorer Index Service";

/// Request message sent from the non-elevated UI process to the background index service.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "cmd", rename_all = "snake_case")]
pub enum PipeRequest {
    Status,
    Heartbeat,
    Rebuild {
        #[serde(default)]
        include_drives: Vec<String>,
    },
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
    Status {
        state: String,
        indexed_files: u32,
        indexed_volumes: Vec<String>,
        scan_ms: f64,
        usn_watching: bool,
        error: Option<String>,
    },
    Search {
        items: Vec<PipeHit>,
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

/// Sends a single JSON-line request to the running `NshIndexService` Named Pipe and reads one JSON-line response.
pub fn send_request(req: &PipeRequest) -> Result<PipeResponse, String> {
    #[cfg(windows)]
    {
        use std::fs::OpenOptions;
        use std::io::{BufRead, BufReader, Write};
        use std::os::windows::ffi::OsStrExt;
        use windows::Win32::System::Pipes::WaitNamedPipeW;
        use windows::core::PCWSTR;

        let wide: Vec<u16> = std::ffi::OsStr::new(PIPE_NAME)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();

        // Quick 180ms wait if another request is momentarily holding an instance.
        let _ = unsafe { WaitNamedPipeW(PCWSTR(wide.as_ptr()), 180) };

        let mut file = OpenOptions::new()
            .read(true)
            .write(true)
            .open(PIPE_NAME)
            .map_err(|e| format!("Index service not reachable: {e}"))?;

        let mut payload =
            serde_json::to_string(req).map_err(|e| format!("Failed to encode IPC request: {e}"))?;
        payload.push('\n');
        file.write_all(payload.as_bytes())
            .map_err(|e| format!("Failed to write IPC request: {e}"))?;
        file.flush()
            .map_err(|e| format!("Failed to flush IPC request: {e}"))?;

        let mut reader = BufReader::new(file);
        let mut line = String::new();
        reader
            .read_line(&mut line)
            .map_err(|e| format!("Failed to read IPC response: {e}"))?;
        if line.trim().is_empty() {
            return Err("Empty response from index service".to_owned());
        }
        serde_json::from_str::<PipeResponse>(line.trim())
            .map_err(|e| format!("Invalid IPC response: {e}"))
    }
    #[cfg(not(windows))]
    {
        let _ = req;
        Err("Windows index service is only supported on Windows.".to_owned())
    }
}

/// Returns `true` when `NshIndexService` is currently installed in `%ProgramData%` or reachable via Named Pipe.
pub fn is_service_installed() -> bool {
    #[cfg(windows)]
    {
        if send_request(&PipeRequest::Status).is_ok() {
            return true;
        }
        installed_service_exe_path().exists()
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// Target install path for the background service binary: `%ProgramData%\NshFileExplorer\nsh-index-service.exe`.
pub fn installed_service_exe_path() -> std::path::PathBuf {
    let base = std::env::var("ProgramData").unwrap_or_else(|_| r"C:\ProgramData".to_owned());
    std::path::PathBuf::from(base)
        .join("NshFileExplorer")
        .join("nsh-index-service.exe")
}

/// Locates `nsh-index-service.exe` across installed location, executable folder, and dev build targets.
pub fn locate_service_binary() -> Option<std::path::PathBuf> {
    let mut candidates = Vec::new();

    // 1. Next to the running app executable (packaged app distribution).
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("nsh-index-service.exe"));
        }
    }

    // 2. Development workspace release / debug builds (via compile-time crate manifest dir).
    let manifest_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    candidates.push(
        manifest_dir
            .join("target")
            .join("release")
            .join("nsh-index-service.exe"),
    );
    candidates.push(
        manifest_dir
            .join("target")
            .join("debug")
            .join("nsh-index-service.exe"),
    );

    // 3. Relative to cwd.
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(
            cwd.join("ext")
                .join("quick-search")
                .join("target")
                .join("release")
                .join("nsh-index-service.exe"),
        );
    }

    // 4. Already installed binary in ProgramData.
    candidates.push(installed_service_exe_path());

    candidates.into_iter().find(|p| p.is_file())
}

/// Triggers a single Windows UAC prompt to install and start `NshIndexService` (`LocalSystem`).
pub fn install_service() -> Result<(), String> {
    #[cfg(windows)]
    {
        let bin = locate_service_binary().ok_or_else(|| {
            "Could not locate nsh-index-service.exe. Build it first with cargo build --release --bin nsh-index-service."
                .to_owned()
        })?;
        run_elevated_service_cmd(&bin, "--install")
    }
    #[cfg(not(windows))]
    {
        Err("Windows index service is only supported on Windows.".to_owned())
    }
}

/// Triggers a single Windows UAC prompt to stop and remove `NshIndexService`.
pub fn uninstall_service() -> Result<(), String> {
    #[cfg(windows)]
    {
        let bin = locate_service_binary().ok_or_else(|| {
            "Could not locate nsh-index-service.exe to run uninstall.".to_owned()
        })?;
        run_elevated_service_cmd(&bin, "--uninstall")
    }
    #[cfg(not(windows))]
    {
        Err("Windows index service is only supported on Windows.".to_owned())
    }
}

#[cfg(windows)]
fn run_elevated_service_cmd(bin: &std::path::Path, arg: &str) -> Result<(), String> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_HIDE;
    use windows::core::PCWSTR;

    fn to_wide(s: &OsStr) -> Vec<u16> {
        s.encode_wide().chain(std::iter::once(0)).collect()
    }

    let verb_w = to_wide(OsStr::new("runas"));
    let exe_w = to_wide(bin.as_os_str());
    let arg_w = to_wide(OsStr::new(arg));

    let res = unsafe {
        ShellExecuteW(
            HWND::default(),
            PCWSTR(verb_w.as_ptr()),
            PCWSTR(exe_w.as_ptr()),
            PCWSTR(arg_w.as_ptr()),
            PCWSTR::null(),
            SW_HIDE,
        )
    };
    if (res.0 as isize) > 32 {
        Ok(())
    } else {
        Err("UAC elevation was cancelled or denied.".to_owned())
    }
}
