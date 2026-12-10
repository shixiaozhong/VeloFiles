//! Per-user Windows Shell folder handler & Win+E integration (HKCU, zero UAC, reversible).

use nsh_core::prelude::*;

/// Current Windows Shell integration state for VeloFiles.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ShellIntegrationStatus {
    /// True when running as a packaged standalone VeloFiles executable on Windows.
    pub available: bool,
    /// Full path to the current executable.
    pub exe_path: String,
    /// True when HKCU registers this executable as the default folder handler.
    pub default_folder_handler: bool,
    /// True when HKCU routes Win+E / File Explorer taskbar icon to this executable.
    pub win_e_handler: bool,
}

#[cfg(windows)]
mod imp {
    use super::ShellIntegrationStatus;
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use windows::Win32::Foundation::ERROR_SUCCESS;
    use windows::Win32::System::Registry::{
        HKEY, HKEY_CURRENT_USER, KEY_QUERY_VALUE, REG_SZ, REG_VALUE_TYPE, RegCloseKey,
        RegCreateKeyW, RegDeleteKeyW, RegOpenKeyExW, RegQueryValueExW, RegSetValueExW,
    };
    use windows::Win32::UI::Shell::{SHCNE_ASSOCCHANGED, SHCNF_IDLIST, SHChangeNotify};
    use windows::core::PCWSTR;

    const FOLDER_CMD_KEY: &str = r"Software\Classes\Folder\shell\open\command";
    const FOLDER_EXPLORE_CMD_KEY: &str = r"Software\Classes\Folder\shell\explore\command";
    const DIRECTORY_CMD_KEY: &str = r"Software\Classes\Directory\shell\open\command";
    const WIN_E_CMD_KEY: &str =
        r"Software\Classes\CLSID\{52205fd8-5dfb-447d-801a-d0b52f2e83e1}\shell\opennewwindow\command";

    fn to_wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    fn current_exe_info() -> (bool, String) {
        let Ok(path) = std::env::current_exe() else {
            return (false, String::new());
        };
        let exe_str = path.to_string_lossy().to_string();
        let stem = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let is_dev_host = stem.is_empty()
            || stem == "nsh"
            || stem.starts_with("nsh-")
            || stem.starts_with("nsh_")
            || stem == "cargo"
            || stem.contains("test")
            || stem.contains("runner");
        (!is_dev_host && Path::new(&exe_str).is_file(), exe_str)
    }

    fn read_default_reg_sz(subkey: &str) -> Option<String> {
        let wide_key = to_wide(subkey);
        let mut hkey = HKEY::default();
        let rc = unsafe {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR(wide_key.as_ptr()),
                0,
                KEY_QUERY_VALUE,
                &mut hkey,
            )
        };
        if rc != ERROR_SUCCESS {
            return None;
        }
        let mut reg_type = REG_VALUE_TYPE(0);
        let mut byte_len = 0u32;
        let rc_len = unsafe {
            RegQueryValueExW(
                hkey,
                PCWSTR::null(),
                None,
                Some(&mut reg_type),
                None,
                Some(&mut byte_len),
            )
        };
        if rc_len != ERROR_SUCCESS || byte_len < 2 || reg_type != REG_SZ {
            unsafe {
                let _ = RegCloseKey(hkey);
            }
            return None;
        }
        let mut buf = vec![0u16; (byte_len as usize).div_ceil(2)];
        let rc_val = unsafe {
            RegQueryValueExW(
                hkey,
                PCWSTR::null(),
                None,
                Some(&mut reg_type),
                Some(buf.as_mut_ptr() as *mut u8),
                Some(&mut byte_len),
            )
        };
        unsafe {
            let _ = RegCloseKey(hkey);
        }
        if rc_val != ERROR_SUCCESS {
            return None;
        }
        while buf.last() == Some(&0) {
            buf.pop();
        }
        Some(String::from_utf16_lossy(&buf))
    }

    fn write_command_key(subkey: &str, command: &str) -> Result<(), String> {
        let wide_key = to_wide(subkey);
        let mut hkey = HKEY::default();
        let rc = unsafe { RegCreateKeyW(HKEY_CURRENT_USER, PCWSTR(wide_key.as_ptr()), &mut hkey) };
        if rc != ERROR_SUCCESS {
            return Err(format!("Failed to create registry key {subkey}: {rc:?}"));
        }

        let wide_cmd = to_wide(command);
        let cmd_bytes = unsafe {
            std::slice::from_raw_parts(wide_cmd.as_ptr() as *const u8, wide_cmd.len() * 2)
        };
        let rc_cmd = unsafe { RegSetValueExW(hkey, PCWSTR::null(), 0, REG_SZ, Some(cmd_bytes)) };

        // Set empty DelegateExecute so Windows Shell executes our command instead of delegating to Explorer.
        let wide_delegate = to_wide("DelegateExecute");
        let empty_wide: [u16; 1] = [0];
        let empty_bytes =
            unsafe { std::slice::from_raw_parts(empty_wide.as_ptr() as *const u8, 2) };
        let rc_del = unsafe {
            RegSetValueExW(
                hkey,
                PCWSTR(wide_delegate.as_ptr()),
                0,
                REG_SZ,
                Some(empty_bytes),
            )
        };

        unsafe {
            let _ = RegCloseKey(hkey);
        }

        if rc_cmd != ERROR_SUCCESS {
            return Err(format!("Failed to set command value for {subkey}: {rc_cmd:?}"));
        }
        if rc_del != ERROR_SUCCESS {
            return Err(format!("Failed to set DelegateExecute for {subkey}: {rc_del:?}"));
        }
        Ok(())
    }

    fn delete_key_if_exists(subkey: &str) {
        let wide_key = to_wide(subkey);
        unsafe {
            // RegDeleteKeyW only deletes empty keys, so pruning parent keys is safe and never
            // removes unrelated user registrations.
            let _ = RegDeleteKeyW(HKEY_CURRENT_USER, PCWSTR(wide_key.as_ptr()));
        }
    }

    fn notify_shell_assoc_changed() {
        unsafe {
            SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None);
        }
    }

    fn command_matches_exe(cmd: Option<String>, exe_path: &str) -> bool {
        if exe_path.is_empty() {
            return false;
        }
        cmd.map(|v| v.to_ascii_lowercase().contains(&exe_path.to_ascii_lowercase()))
            .unwrap_or(false)
    }

    pub fn status() -> ShellIntegrationStatus {
        let (available, exe_path) = current_exe_info();
        let default_folder_handler =
            command_matches_exe(read_default_reg_sz(FOLDER_CMD_KEY), &exe_path);
        let win_e_handler = command_matches_exe(read_default_reg_sz(WIN_E_CMD_KEY), &exe_path);
        ShellIntegrationStatus {
            available,
            exe_path,
            default_folder_handler,
            win_e_handler,
        }
    }

    /// Returns command-line arguments passed to the packaged VeloFiles executable on cold start
    /// (excluding argv[0]), or an empty list when running inside the `nsh` dev/test runner.
    pub fn launch_args() -> Vec<String> {
        let (available, _) = current_exe_info();
        if !available {
            return Vec::new();
        }
        std::env::args().skip(1).collect()
    }

    pub fn set_default_folder_handler(enabled: bool) -> Result<bool, String> {
        let (available, exe_path) = current_exe_info();
        if enabled {
            if !available {
                return Err("UNAVAILABLE: packaged release build required".to_owned());
            }
            let cmd = format!("\"{exe_path}\" \"%1\"");
            write_command_key(FOLDER_CMD_KEY, &cmd)?;
            write_command_key(FOLDER_EXPLORE_CMD_KEY, &cmd)?;
            write_command_key(DIRECTORY_CMD_KEY, &cmd)?;
            notify_shell_assoc_changed();
            Ok(true)
        } else {
            delete_key_if_exists(FOLDER_CMD_KEY);
            delete_key_if_exists(r"Software\Classes\Folder\shell\open");
            delete_key_if_exists(FOLDER_EXPLORE_CMD_KEY);
            delete_key_if_exists(r"Software\Classes\Folder\shell\explore");
            delete_key_if_exists(r"Software\Classes\Folder\shell");
            delete_key_if_exists(r"Software\Classes\Folder");

            delete_key_if_exists(DIRECTORY_CMD_KEY);
            delete_key_if_exists(r"Software\Classes\Directory\shell\open");
            delete_key_if_exists(r"Software\Classes\Directory\shell");
            delete_key_if_exists(r"Software\Classes\Directory");

            notify_shell_assoc_changed();
            Ok(false)
        }
    }

    pub fn set_win_e_handler(enabled: bool) -> Result<bool, String> {
        let (available, exe_path) = current_exe_info();
        if enabled {
            if !available {
                return Err("UNAVAILABLE: packaged release build required".to_owned());
            }
            let cmd = format!("\"{exe_path}\"");
            write_command_key(WIN_E_CMD_KEY, &cmd)?;
            notify_shell_assoc_changed();
            Ok(true)
        } else {
            delete_key_if_exists(WIN_E_CMD_KEY);
            delete_key_if_exists(
                r"Software\Classes\CLSID\{52205fd8-5dfb-447d-801a-d0b52f2e83e1}\shell\opennewwindow",
            );
            delete_key_if_exists(
                r"Software\Classes\CLSID\{52205fd8-5dfb-447d-801a-d0b52f2e83e1}\shell",
            );
            delete_key_if_exists(
                r"Software\Classes\CLSID\{52205fd8-5dfb-447d-801a-d0b52f2e83e1}",
            );
            notify_shell_assoc_changed();
            Ok(false)
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use super::ShellIntegrationStatus;

    pub fn status() -> ShellIntegrationStatus {
        ShellIntegrationStatus {
            available: false,
            exe_path: String::new(),
            default_folder_handler: false,
            win_e_handler: false,
        }
    }

    pub fn launch_args() -> Vec<String> {
        Vec::new()
    }

    pub fn set_default_folder_handler(_enabled: bool) -> Result<bool, String> {
        Err("UNAVAILABLE: Windows only".to_owned())
    }

    pub fn set_win_e_handler(_enabled: bool) -> Result<bool, String> {
        Err("UNAVAILABLE: Windows only".to_owned())
    }
}

pub use imp::{launch_args, set_default_folder_handler, set_win_e_handler, status};
