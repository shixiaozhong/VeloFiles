//! Process elevation detection and Administrator relaunch (`runas`) on Windows.

/// Returns `true` if the current process runs with Administrator elevation on Windows
/// (or as root on Unix).
pub fn is_elevated() -> bool {
    #[cfg(windows)]
    {
        use std::mem::size_of;
        use windows::Win32::Foundation::{CloseHandle, HANDLE};
        use windows::Win32::Security::{
            GetTokenInformation, TOKEN_ELEVATION, TOKEN_QUERY, TokenElevation,
        };
        use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

        unsafe {
            let mut token = HANDLE::default();
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).is_err() {
                return false;
            }
            let mut elevation = TOKEN_ELEVATION::default();
            let mut ret_len = 0u32;
            let ok = GetTokenInformation(
                token,
                TokenElevation,
                Some((&mut elevation as *mut TOKEN_ELEVATION).cast()),
                size_of::<TOKEN_ELEVATION>() as u32,
                &mut ret_len,
            )
            .is_ok();
            let _ = CloseHandle(token);
            ok && elevation.TokenIsElevated != 0
        }
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// Relaunches the current executable with UAC Administrator elevation (`runas`) on Windows.
///
/// When running via `nsh run`, this elevates the host binary with the exact same arguments and
/// working directory. Returns `Ok(())` once the elevated process has been spawned.
pub fn relaunch_as_admin() -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
        use windows::core::PCWSTR;

        fn to_wide(s: &OsStr) -> Vec<u16> {
            s.encode_wide().chain(std::iter::once(0)).collect()
        }

        let exe = std::env::current_exe()
            .map_err(|e| format!("Could not resolve current executable: {e}"))?;
        let args: String = std::env::args_os()
            .skip(1)
            .map(|a| {
                let s = a.to_string_lossy();
                if s.contains(' ') || s.contains('\t') || s.is_empty() {
                    format!("\"{}\"", s.replace('"', "\\\""))
                } else {
                    s.into_owned()
                }
            })
            .collect::<Vec<_>>()
            .join(" ");
        let cwd = std::env::current_dir().ok();

        let verb_w = to_wide(OsStr::new("runas"));
        let exe_w = to_wide(exe.as_os_str());
        let args_w = to_wide(OsStr::new(&args));
        let cwd_w = cwd.as_ref().map(|d| to_wide(d.as_os_str()));

        let res = unsafe {
            ShellExecuteW(
                HWND::default(),
                PCWSTR(verb_w.as_ptr()),
                PCWSTR(exe_w.as_ptr()),
                if args.is_empty() {
                    PCWSTR::null()
                } else {
                    PCWSTR(args_w.as_ptr())
                },
                cwd_w
                    .as_ref()
                    .map(|w| PCWSTR(w.as_ptr()))
                    .unwrap_or(PCWSTR::null()),
                SW_SHOWNORMAL,
            )
        };
        if (res.0 as isize) > 32 {
            Ok(())
        } else {
            Err("Administrator elevation was cancelled or denied by Windows UAC.".to_owned())
        }
    }
    #[cfg(not(windows))]
    {
        Err("Administrator elevation is only supported on Windows.".to_owned())
    }
}
