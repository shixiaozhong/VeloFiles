//! Built-in virtual Windows system commands and shell app launcher helpers.

use std::path::{Path, PathBuf};

use crate::pinyin_util::{pinyin_full, pinyin_initials};

/// Compact indexed virtual command entry ready for fast fuzzy + pinyin search.
#[derive(Debug, Clone)]
pub struct AppRecord {
    pub name: Box<str>,
    pub keywords_lower: Box<str>,
    pub pinyin_init: Option<Box<str>>,
    pub pinyin_all: Option<Box<str>>,
    pub path: Box<str>,
    pub subtitle: Box<str>,
    pub extension: Box<str>,
    pub priority: i32,
}

/// Returns curated virtual Windows system utilities (e.g. `ms-settings:`, `wt.exe`, `calc.exe`)
/// that are not ordinary shortcuts on disk. Real Start Menu shortcuts, Desktop shortcuts, and
/// portable `.exe` executables live in the unified real-time file index (`VolumeIndex`).
pub fn scan_applications() -> Vec<AppRecord> {
    builtin_system_tools()
        .iter()
        .map(|(name, target, keywords, subtitle)| {
            make_app_record(
                name,
                target,
                subtitle,
                keywords,
                if target.ends_with(".exe") { "exe" } else { "" },
                18,
            )
        })
        .collect()
}

/// Returns `true` when `s` starts with a multi-character URI scheme such as `ms-settings:` or
/// `https:` (excluding single-letter Windows drive prefixes like `C:\`).
#[allow(dead_code)]
fn has_uri_scheme(s: &str) -> bool {
    let Some((scheme, _)) = s.split_once(':') else {
        return false;
    };
    scheme.len() >= 2
        && scheme.as_bytes()[0].is_ascii_alphabetic()
        && scheme
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.'))
}

/// Validates and normalizes an app/shortcut/URI launch target and resolves its working directory
/// (`lpDirectory`) to the parent folder for local executables/shortcuts.
#[allow(dead_code)]
pub(crate) fn prepare_app_launch(raw: &str) -> Result<(String, Option<PathBuf>), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Cannot launch an empty target.".to_owned());
    }
    if has_uri_scheme(trimmed) {
        return Ok((trimmed.to_owned(), None));
    }
    let norm = trimmed.replace('/', "\\");
    let p = Path::new(&norm);
    if !norm.starts_with("::")
        && (p.is_absolute() || norm.contains('\\') || norm.starts_with('.'))
        && !p.exists()
    {
        return Err(format!("“{raw}” does not exist."));
    }
    let working_dir = if p.is_dir() {
        Some(p.to_path_buf())
    } else {
        p.parent()
            .filter(|parent| !parent.as_os_str().is_empty() && parent.is_dir())
            .map(Path::to_path_buf)
    };
    Ok((norm, working_dir))
}

#[cfg(windows)]
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Launches an application, `.lnk` shortcut, `.url`, or shell URI (`ms-settings:`) without flashing a console.
pub fn launch_app(target: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::System::Com::{
            COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoInitializeEx, CoUninitialize,
        };
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, SW_SHOWNORMAL};
        use windows::core::PCWSTR;

        let (resolved_target, working_dir) = prepare_app_launch(target)?;
        let owner_raw = unsafe { GetForegroundWindow() }.0 as isize;
        let display = target.to_owned();
        let (tx, rx) = std::sync::mpsc::sync_channel::<Result<(), String>>(1);

        std::thread::Builder::new()
            .name("quick-search-launch".to_owned())
            .spawn(move || {
                struct ComGuard(bool);
                impl Drop for ComGuard {
                    fn drop(&mut self) {
                        if self.0 {
                            unsafe { CoUninitialize() };
                        }
                    }
                }

                let hr = unsafe {
                    CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE)
                };
                let _com = ComGuard(hr.is_ok());

                let file_w = wide(&resolved_target);
                let dir_w = working_dir.as_ref().map(|d| wide(&d.to_string_lossy()));
                let res = unsafe {
                    ShellExecuteW(
                        HWND(owner_raw as *mut _),
                        PCWSTR::null(),
                        PCWSTR(file_w.as_ptr()),
                        PCWSTR::null(),
                        dir_w
                            .as_ref()
                            .map_or(PCWSTR::null(), |d| PCWSTR(d.as_ptr())),
                        SW_SHOWNORMAL,
                    )
                };

                let code = res.0 as isize;
                let out = if code > 32 {
                    Ok(())
                } else {
                    Err(format!(
                        "Failed to launch “{display}” (ShellExecuteW error code {code})"
                    ))
                };
                let _ = tx.send(out);
            })
            .map_err(|e| format!("Failed to launch “{target}”: {e}"))?;

        match rx.recv_timeout(std::time::Duration::from_millis(500)) {
            Ok(res) => res,
            Err(_) => Ok(()),
        }
    }
    #[cfg(not(windows))]
    {
        Err(format!(
            "App launching is not configured on this OS for “{target}”"
        ))
    }
}

fn make_app_record(
    name: &str,
    path: &str,
    subtitle: &str,
    keywords: &str,
    extension: &str,
    priority: i32,
) -> AppRecord {
    let combined_for_pinyin = if keywords.is_empty() {
        name.to_owned()
    } else {
        format!("{name} {keywords}")
    };
    AppRecord {
        name: name.into(),
        keywords_lower: keywords.to_lowercase().into_boxed_str(),
        pinyin_init: pinyin_initials(&combined_for_pinyin),
        pinyin_all: pinyin_full(&combined_for_pinyin),
        path: path.into(),
        subtitle: subtitle.into(),
        extension: extension.into(),
        priority,
    }
}

fn builtin_system_tools() -> &'static [(&'static str, &'static str, &'static str, &'static str)] {
    &[
        (
            "Windows Terminal",
            "wt.exe",
            "wt terminal shell console 终端",
            "System Tool",
        ),
        (
            "Command Prompt",
            "cmd.exe",
            "cmd dos console 命令行",
            "System Tool",
        ),
        (
            "PowerShell",
            "powershell.exe",
            "ps pwsh shell 终端",
            "System Tool",
        ),
        ("Notepad", "notepad.exe", "txt editor 记事本", "System Tool"),
        ("Calculator", "calc.exe", "calc math 计算器", "System Tool"),
        (
            "Task Manager",
            "taskmgr.exe",
            "taskmgr process cpu 任务管理器",
            "System Tool",
        ),
        (
            "Control Panel",
            "control.exe",
            "control settings 控制面板",
            "System Tool",
        ),
        (
            "Windows Settings",
            "ms-settings:",
            "settings system 系统设置",
            "System Tool",
        ),
        (
            "Registry Editor",
            "regedit.exe",
            "regedit registry 注册表",
            "System Tool",
        ),
        ("Paint", "mspaint.exe", "mspaint draw 画图", "System Tool"),
        (
            "Snipping Tool",
            "snippingtool.exe",
            "screenshot snip 截图",
            "System Tool",
        ),
        (
            "Device Manager",
            "devmgmt.msc",
            "devmgmt hardware 设备管理器",
            "System Tool",
        ),
        (
            "Services",
            "services.msc",
            "services daemon 服务",
            "System Tool",
        ),
        (
            "Resource Monitor",
            "resmon.exe",
            "resmon perf 资源监视器",
            "System Tool",
        ),
        (
            "Disk Management",
            "diskmgmt.msc",
            "diskmgmt partition 磁盘管理",
            "System Tool",
        ),
        (
            "File Explorer (Windows)",
            "explorer.exe",
            "explorer 资源管理器",
            "System Tool",
        ),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prepare_app_launch_handles_uris_bare_tools_and_local_files() {
        let (uri, uri_dir) = prepare_app_launch("ms-settings:").unwrap();
        assert_eq!(uri, "ms-settings:");
        assert_eq!(uri_dir, None);

        for tool in ["wt.exe", "devmgmt.msc"] {
            let (target, dir) = prepare_app_launch(tool).unwrap();
            assert_eq!(target, tool);
            assert_eq!(dir, None);
        }

        assert!(prepare_app_launch("   ").is_err());
        assert!(prepare_app_launch(r"Z:\definitely_missing_velofiles_app\tool.exe").is_err());

        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("velofiles_launch_app_{stamp}"));
        std::fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("portable.exe");
        std::fs::write(&exe, b"stub").unwrap();

        let (resolved, working_dir) = prepare_app_launch(&exe.to_string_lossy()).unwrap();
        assert_eq!(resolved, exe.to_string_lossy());
        assert_eq!(working_dir.as_deref(), Some(dir.as_path()));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
