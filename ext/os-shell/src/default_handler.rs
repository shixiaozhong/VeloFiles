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
    /// True when this executable owns a File Explorer launch verb (including legacy installs).
    pub win_e_handler: bool,
    /// Windows has a direct File Explorer launch handler in this process's session.
    pub direct_launch_active: bool,
}

/// Canonical `HKCU\...\Run` value name written by VeloFiles on Windows.
pub(crate) const AUTOSTART_VALUE_NAME: &str = "VeloFiles";
/// Legacy `HKCU\...\Run` value name previously written using the bundle identifier.
pub(crate) const LEGACY_AUTOSTART_VALUE_NAME: &str = "io.github.shixiaozhong.velofiles";
/// Command-line flag passed when Windows launches VeloFiles automatically at user sign-in.
pub(crate) const AUTOSTART_FLAG: &str = "--autostart";

/// Formats the Windows `Run` registry command line for login auto-start.
pub(crate) fn format_autostart_command(exe_path: &str) -> String {
    format!("\"{exe_path}\" {AUTOSTART_FLAG}")
}

/// Extracts the leading executable path token from a Windows command line (quoted or unquoted).
fn extract_command_executable(cmd: &str) -> &str {
    let trimmed = cmd.trim();
    if let Some(rest) = trimmed.strip_prefix('"') {
        if let Some(end) = rest.find('"') {
            return &rest[..end];
        }
        return rest;
    }
    trimmed.split_whitespace().next().unwrap_or("")
}

/// Returns true when a Windows command line targets `exe_path` (case-insensitive).
pub(crate) fn command_targets_exe(cmd: &str, exe_path: &str) -> bool {
    if exe_path.is_empty() {
        return false;
    }
    let cmd_exe = extract_command_executable(cmd);
    if cmd_exe.is_empty() {
        return false;
    }
    cmd_exe.eq_ignore_ascii_case(exe_path)
}

/// Returns true when `cmd` already passes `--autostart` (or `/autostart` / `-autostart`).
pub(crate) fn command_has_autostart_flag(cmd: &str) -> bool {
    let trimmed = cmd.trim();
    let after_exe = if let Some(rest) = trimmed.strip_prefix('"') {
        rest.find('"').map(|i| &rest[i + 1..]).unwrap_or("")
    } else {
        trimmed
            .find(char::is_whitespace)
            .map(|i| &trimmed[i..])
            .unwrap_or("")
    };
    after_exe.split_whitespace().any(|tok| {
        let cleaned = tok.trim_matches('"');
        cleaned.eq_ignore_ascii_case(AUTOSTART_FLAG)
            || cleaned.eq_ignore_ascii_case("/autostart")
            || cleaned.eq_ignore_ascii_case("-autostart")
    })
}

/// Returns true when a `HKCU\...\Run` entry belongs to VeloFiles (either matching the current
/// executable path or using one of VeloFiles' own value names pointing at `velofiles.exe`).
pub(crate) fn is_velofiles_run_entry(value_name: &str, cmd: &str, exe_path: &str) -> bool {
    if command_targets_exe(cmd, exe_path) {
        return true;
    }
    if value_name.eq_ignore_ascii_case(AUTOSTART_VALUE_NAME)
        || value_name.eq_ignore_ascii_case(LEGACY_AUTOSTART_VALUE_NAME)
    {
        let cmd_exe = extract_command_executable(cmd);
        let lower = cmd_exe.to_ascii_lowercase();
        return lower.ends_with("velofiles.exe") || lower.ends_with("velofiles");
    }
    false
}

/// Decodes a Windows `StartupApproved\Run` `REG_BINARY` payload: an odd first byte (`0x03`, `0x05`,
/// etc.) indicates the user disabled the item in Task Manager or Windows Settings → Startup.
pub(crate) fn is_startup_approved_disabled(bytes: &[u8]) -> bool {
    bytes.first().map(|b| (b & 1) == 1).unwrap_or(false)
}

#[cfg(windows)]
mod imp {
    use super::{
        AUTOSTART_VALUE_NAME, ShellIntegrationStatus, command_has_autostart_flag,
        command_targets_exe, format_autostart_command, is_startup_approved_disabled,
        is_velofiles_run_entry,
    };
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use windows::Win32::Foundation::{
        ERROR_FILE_NOT_FOUND, ERROR_MORE_DATA, ERROR_NO_MORE_ITEMS, ERROR_SUCCESS, WIN32_ERROR,
    };
    use windows::Win32::System::Registry::{
        HKEY, HKEY_CURRENT_USER, KEY_QUERY_VALUE, KEY_READ, KEY_SET_VALUE, REG_BINARY,
        REG_EXPAND_SZ, REG_SZ, REG_VALUE_TYPE, RRF_RT_ANY, RegCloseKey, RegCreateKeyW,
        RegDeleteKeyW, RegDeleteValueW, RegEnumValueW, RegGetValueW, RegOpenKeyExW,
        RegQueryInfoKeyW, RegQueryValueExW, RegSetValueExW,
    };
    use windows::Win32::System::RemoteDesktop::ProcessIdToSessionId;
    use windows::Win32::System::Threading::GetCurrentProcessId;
    use windows::Win32::UI::Shell::{SHCNE_ASSOCCHANGED, SHCNF_IDLIST, SHChangeNotify};
    use windows::core::{PCWSTR, PWSTR};

    const FOLDER_CMD_KEY: &str = r"Software\Classes\Folder\shell\open\command";
    const FOLDER_EXPLORE_CMD_KEY: &str = r"Software\Classes\Folder\shell\explore\command";
    const DIRECTORY_CMD_KEY: &str = r"Software\Classes\Directory\shell\open\command";
    const WIN_E_CMD_KEY: &str = r"Software\Classes\CLSID\{52205fd8-5dfb-447d-801a-d0b52f2e83e1}\shell\opennewwindow\command";
    // The pinned File Explorer shortcut's default verb is "open", distinct from Win+E.
    const EXPLORER_OPEN_CMD_KEY: &str =
        r"Software\Classes\CLSID\{52205fd8-5dfb-447d-801a-d0b52f2e83e1}\shell\open\command";
    const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    const STARTUP_APPROVED_RUN_KEY: &str =
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";

    fn to_wide(s: &str) -> Vec<u16> {
        OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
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

    fn read_reg_sz(subkey: &str, name: &str) -> Option<String> {
        let wide_key = to_wide(subkey);
        let wide_name = to_wide(name);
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
                PCWSTR(wide_name.as_ptr()),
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
                PCWSTR(wide_name.as_ptr()),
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

    fn delete_key_if_exists(subkey: &str) {
        let wide_key = to_wide(subkey);
        unsafe {
            let _ = RegDeleteKeyW(HKEY_CURRENT_USER, PCWSTR(wide_key.as_ptr()));
        }
    }

    fn notify_shell_assoc_changed() {
        unsafe {
            SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None);
        }
    }

    const FOLDER_KEYS: [&str; 3] = [FOLDER_CMD_KEY, FOLDER_EXPLORE_CMD_KEY, DIRECTORY_CMD_KEY];

    // Old versions suppressed DelegateExecute on Directory as well as Folder. Directory
    // normally has no system delegate. Do not touch custom commands or nonempty delegates.
    fn migrate_directory_delegate(key: &str, command: &str) -> Result<bool, String> {
        if !read_reg_sz(key, "").is_some_and(|cmd| cmd.eq_ignore_ascii_case(command))
            || read_reg_sz(key, "DelegateExecute").as_deref() != Some("")
        {
            return Ok(false);
        }
        delete_named_reg_value(key, "DelegateExecute");
        if !value_missing(key, "DelegateExecute") {
            return Err("Could not remove the old Directory delegate override".to_owned());
        }
        Ok(true)
    }

    const SESSION_INFO: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\SessionInfo";

    fn session_has_direct_launch(root: &str, session: u32) -> bool {
        // The marker's data is opaque. Only a successful lookup means it exists.
        let key = format!(r"{root}\{session}\DirectLaunchHandlers");
        value_status(&key, "microsoft.windows.explorer") == ERROR_SUCCESS
    }

    fn direct_launch_active() -> bool {
        // Use the process session, including RDP, rather than assuming the console session.
        let mut session = 0;
        unsafe { ProcessIdToSessionId(GetCurrentProcessId(), &mut session) }.is_ok()
            && session_has_direct_launch(SESSION_INFO, session)
    }

    pub fn status() -> ShellIntegrationStatus {
        let (available, exe_path) = current_exe_info();
        let default_folder_handler = FOLDER_KEYS.iter().any(|key| owns_verb(key, &exe_path));
        // Leave the switch available for removal even if another app changed one verb.
        let win_e_handler =
            owns_verb(WIN_E_CMD_KEY, &exe_path) || owns_verb(EXPLORER_OPEN_CMD_KEY, &exe_path);
        ShellIntegrationStatus {
            available,
            exe_path,
            default_folder_handler,
            win_e_handler,
            direct_launch_active: direct_launch_active(),
        }
    }

    /// Returns command-line arguments passed to the packaged VeloFiles executable on cold start
    /// (excluding argv[0]), or an empty list when running inside the `nsh` dev/test runner.
    pub fn launch_args() -> Vec<String> {
        let (available, exe_path) = current_exe_info();
        if !available {
            return Vec::new();
        }
        // Run once on packaged cold start, never on a settings/status query.
        let command = format!("\"{exe_path}\" \"%1\"");
        match migrate_directory_delegate(DIRECTORY_CMD_KEY, &command) {
            Ok(true) => notify_shell_assoc_changed(),
            Ok(false) => {}
            Err(err) => crate::logging::write_log("warn", "shell", &err),
        }
        std::env::args_os()
            .skip(1)
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect()
    }

    fn update_folder_verbs(keys: [&str; 3], exe_path: &str, enabled: bool) -> Result<(), String> {
        if !enabled {
            // Leave other handlers and custom values in place, including in partially
            // replaced installations. Try all three even if a removal fails.
            let mut result = Ok(());
            for key in keys {
                result = result.and(remove_verb(key, exe_path));
            }
            return result;
        }

        let command = format!("\"{exe_path}\" \"%1\"");
        let directory = keys[2];
        migrate_directory_delegate(directory, &command)?;
        let mut added = Vec::new();
        for key in keys {
            match install_command(key, exe_path, &command, key != directory) {
                Ok(true) => added.push(key),
                Ok(false) => {}
                Err(err) => {
                    for previous in added {
                        remove_verb(previous, exe_path)?;
                    }
                    return Err(err);
                }
            }
        }
        Ok(())
    }

    pub fn set_default_folder_handler(enabled: bool) -> Result<bool, String> {
        let (available, exe_path) = current_exe_info();
        if !available {
            return Err("UNAVAILABLE: packaged release build required".to_owned());
        }
        let result = update_folder_verbs(FOLDER_KEYS, &exe_path, enabled);
        notify_shell_assoc_changed();
        result.map(|()| enabled)
    }

    fn enum_run_values() -> Vec<(String, String)> {
        let wide_key = to_wide(RUN_KEY);
        let mut hkey = HKEY::default();
        let rc = unsafe {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR(wide_key.as_ptr()),
                0,
                KEY_READ,
                &mut hkey,
            )
        };
        if rc != ERROR_SUCCESS {
            return Vec::new();
        }
        let mut out = Vec::new();
        let mut index = 0u32;
        loop {
            let mut name_buf = vec![0u16; 256];
            let mut name_len = name_buf.len() as u32;
            let mut value_type = 0u32;
            let mut data_buf = vec![0u8; 2048];
            let mut data_len = data_buf.len() as u32;

            let rc_enum = unsafe {
                RegEnumValueW(
                    hkey,
                    index,
                    PWSTR(name_buf.as_mut_ptr()),
                    &mut name_len,
                    None,
                    Some(&mut value_type),
                    Some(data_buf.as_mut_ptr()),
                    Some(&mut data_len),
                )
            };
            if rc_enum == ERROR_NO_MORE_ITEMS {
                break;
            }
            if rc_enum == ERROR_MORE_DATA {
                // Retry once with expanded buffers for unusually long command lines.
                let mut big_name = vec![0u16; (name_len as usize).saturating_add(2).max(512)];
                let mut big_name_len = big_name.len() as u32;
                let mut big_data = vec![0u8; (data_len as usize).saturating_add(4).max(4096)];
                let mut big_data_len = big_data.len() as u32;
                let rc_retry = unsafe {
                    RegEnumValueW(
                        hkey,
                        index,
                        PWSTR(big_name.as_mut_ptr()),
                        &mut big_name_len,
                        None,
                        Some(&mut value_type),
                        Some(big_data.as_mut_ptr()),
                        Some(&mut big_data_len),
                    )
                };
                index += 1;
                if rc_retry != ERROR_SUCCESS {
                    continue;
                }
                name_buf = big_name;
                name_len = big_name_len;
                data_buf = big_data;
                data_len = big_data_len;
            } else {
                index += 1;
                if rc_enum != ERROR_SUCCESS {
                    continue;
                }
            }

            let vtype = REG_VALUE_TYPE(value_type);
            if vtype != REG_SZ && vtype != REG_EXPAND_SZ {
                continue;
            }
            let name = String::from_utf16_lossy(&name_buf[..name_len as usize]);
            let u16_count = (data_len as usize) / 2;
            let mut wide_val = Vec::with_capacity(u16_count);
            for chunk in data_buf[..u16_count * 2].as_chunks::<2>().0 {
                wide_val.push(u16::from_le_bytes([chunk[0], chunk[1]]));
            }
            while wide_val.last() == Some(&0) {
                wide_val.pop();
            }
            out.push((name, String::from_utf16_lossy(&wide_val)));
        }
        unsafe {
            let _ = RegCloseKey(hkey);
        }
        out
    }

    fn is_run_value_disabled_by_windows(value_name: &str) -> bool {
        let wide_key = to_wide(STARTUP_APPROVED_RUN_KEY);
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
            return false;
        }
        let wide_name = to_wide(value_name);
        let mut reg_type = REG_VALUE_TYPE(0);
        let mut byte_len = 0u32;
        let rc_len = unsafe {
            RegQueryValueExW(
                hkey,
                PCWSTR(wide_name.as_ptr()),
                None,
                Some(&mut reg_type),
                None,
                Some(&mut byte_len),
            )
        };
        if rc_len != ERROR_SUCCESS || byte_len == 0 || reg_type != REG_BINARY {
            unsafe {
                let _ = RegCloseKey(hkey);
            }
            return false;
        }
        let mut buf = vec![0u8; byte_len as usize];
        let rc_val = unsafe {
            RegQueryValueExW(
                hkey,
                PCWSTR(wide_name.as_ptr()),
                None,
                Some(&mut reg_type),
                Some(buf.as_mut_ptr()),
                Some(&mut byte_len),
            )
        };
        unsafe {
            let _ = RegCloseKey(hkey);
        }
        if rc_val != ERROR_SUCCESS {
            return false;
        }
        is_startup_approved_disabled(&buf[..byte_len as usize])
    }

    fn write_named_reg_sz(subkey: &str, value_name: &str, value: &str) -> Result<(), String> {
        let wide_key = to_wide(subkey);
        let mut hkey = HKEY::default();
        let rc = unsafe { RegCreateKeyW(HKEY_CURRENT_USER, PCWSTR(wide_key.as_ptr()), &mut hkey) };
        if rc != ERROR_SUCCESS {
            return Err(format!("Failed to create registry key {subkey}: {rc:?}"));
        }
        let wide_name = to_wide(value_name);
        let wide_val = to_wide(value);
        let val_bytes = unsafe {
            std::slice::from_raw_parts(wide_val.as_ptr() as *const u8, wide_val.len() * 2)
        };
        let rc_set =
            unsafe { RegSetValueExW(hkey, PCWSTR(wide_name.as_ptr()), 0, REG_SZ, Some(val_bytes)) };
        unsafe {
            let _ = RegCloseKey(hkey);
        }
        if rc_set != ERROR_SUCCESS {
            return Err(format!(
                "Failed to write registry value {subkey}\\{value_name}: {rc_set:?}"
            ));
        }
        Ok(())
    }

    fn delete_named_reg_value(subkey: &str, value_name: &str) {
        let wide_key = to_wide(subkey);
        let mut hkey = HKEY::default();
        let rc = unsafe {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR(wide_key.as_ptr()),
                0,
                KEY_SET_VALUE,
                &mut hkey,
            )
        };
        if rc != ERROR_SUCCESS {
            return;
        }
        let wide_name = to_wide(value_name);
        unsafe {
            let _ = RegDeleteValueW(hkey, PCWSTR(wide_name.as_ptr()));
            let _ = RegCloseKey(hkey);
        }
    }

    /// Inspects Windows `HKCU\...\Run` for VeloFiles, migrating any enabled legacy entry to include
    /// `--autostart` under the canonical `VeloFiles` value name without overriding a Task Manager
    /// disable state. Returns `"enabled"`, `"disabled_by_os"`, or `"absent"`.
    pub fn sync_windows_launch_at_login() -> String {
        let (available, exe_path) = current_exe_info();
        if !available {
            return "absent".to_owned();
        }
        let matches: Vec<(String, String)> = enum_run_values()
            .into_iter()
            .filter(|(name, cmd)| is_velofiles_run_entry(name, cmd, &exe_path))
            .collect();
        if matches.is_empty() {
            return "absent".to_owned();
        }
        let enabled_matches: Vec<&(String, String)> = matches
            .iter()
            .filter(|(name, _)| !is_run_value_disabled_by_windows(name))
            .collect();
        if enabled_matches.is_empty() {
            return "disabled_by_os".to_owned();
        }

        let already_canonical = matches.len() == 1
            && matches[0].0 == AUTOSTART_VALUE_NAME
            && command_targets_exe(&matches[0].1, &exe_path)
            && command_has_autostart_flag(&matches[0].1);

        if !already_canonical {
            let desired = format_autostart_command(&exe_path);
            if write_named_reg_sz(RUN_KEY, AUTOSTART_VALUE_NAME, &desired).is_ok() {
                for (name, _) in &matches {
                    if name != AUTOSTART_VALUE_NAME {
                        delete_named_reg_value(RUN_KEY, name);
                        delete_named_reg_value(STARTUP_APPROVED_RUN_KEY, name);
                    }
                }
            }
        }
        "enabled".to_owned()
    }

    /// Enables or disables VeloFiles' Windows login auto-start entry (`HKCU\...\Run\VeloFiles`),
    /// always passing `--autostart` and removing any duplicate legacy entries.
    pub fn set_windows_launch_at_login(enabled: bool) -> Result<bool, String> {
        let (available, exe_path) = current_exe_info();
        if !available {
            return Err("UNAVAILABLE: packaged release build required".to_owned());
        }
        let matches: Vec<(String, String)> = enum_run_values()
            .into_iter()
            .filter(|(name, cmd)| is_velofiles_run_entry(name, cmd, &exe_path))
            .collect();

        if enabled {
            let desired = format_autostart_command(&exe_path);
            write_named_reg_sz(RUN_KEY, AUTOSTART_VALUE_NAME, &desired)?;
            // Clear any prior Windows Task Manager disabled flag for our entry since the user
            // explicitly turned launch-at-login on inside VeloFiles Settings.
            delete_named_reg_value(STARTUP_APPROVED_RUN_KEY, AUTOSTART_VALUE_NAME);
            for (name, _) in &matches {
                if name != AUTOSTART_VALUE_NAME {
                    delete_named_reg_value(RUN_KEY, name);
                    delete_named_reg_value(STARTUP_APPROVED_RUN_KEY, name);
                }
            }
            Ok(true)
        } else {
            for (name, _) in &matches {
                delete_named_reg_value(RUN_KEY, name);
                delete_named_reg_value(STARTUP_APPROVED_RUN_KEY, name);
            }
            delete_named_reg_value(RUN_KEY, AUTOSTART_VALUE_NAME);
            delete_named_reg_value(STARTUP_APPROVED_RUN_KEY, AUTOSTART_VALUE_NAME);
            Ok(false)
        }
    }

    fn owns_verb(key: &str, exe_path: &str) -> bool {
        read_reg_sz(key, "").is_some_and(|cmd| command_targets_exe(&cmd, exe_path))
    }

    // A failed REG_SZ read can also mean access denied or a different value type.
    // Only a definite absence allows us to install a new override.
    fn value_missing(key: &str, name: &str) -> bool {
        value_status(key, name) == ERROR_FILE_NOT_FOUND
    }

    fn value_status(key: &str, name: &str) -> WIN32_ERROR {
        let key = to_wide(key);
        let name = to_wide(name);
        unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                PCWSTR(key.as_ptr()),
                PCWSTR(name.as_ptr()),
                RRF_RT_ANY,
                None,
                None,
                None,
            )
        }
    }

    /// Returns true only for a newly installed verb, so an earlier registration
    /// survives rollback if the second write fails.
    fn install_verb(key: &str, exe_path: &str) -> Result<bool, String> {
        install_command(key, exe_path, &format!("\"{exe_path}\""), true)
    }

    fn install_command(
        key: &str,
        exe_path: &str,
        command: &str,
        override_delegate: bool,
    ) -> Result<bool, String> {
        let delegate_matches = if override_delegate {
            read_reg_sz(key, "DelegateExecute").as_deref() == Some("")
        } else {
            value_missing(key, "DelegateExecute")
        };
        if delegate_matches && owns_verb(key, exe_path) {
            return Ok(false);
        }
        if !value_missing(key, "") || !value_missing(key, "DelegateExecute") {
            return Err(format!(
                "Cannot replace an existing File Explorer handler at {key}"
            ));
        }
        write_named_reg_sz(key, "", command)?;
        if override_delegate && let Err(err) = write_named_reg_sz(key, "DelegateExecute", "") {
            remove_verb(key, exe_path)?;
            return Err(err);
        }
        Ok(true)
    }

    fn remove_verb(key: &str, exe_path: &str) -> Result<(), String> {
        if !owns_verb(key, exe_path) {
            return Ok(());
        }
        if read_reg_sz(key, "DelegateExecute").as_deref() == Some("") {
            delete_named_reg_value(key, "DelegateExecute");
            if !value_missing(key, "DelegateExecute") {
                return Err(format!("Could not clear DelegateExecute at {key}"));
            }
        }
        delete_named_reg_value(key, "");
        if !value_missing(key, "") {
            return Err(format!(
                "Could not remove the File Explorer command at {key}"
            ));
        }
        prune_command_keys(key);
        Ok(())
    }

    // Match the uninstaller: remove the empty override and its empty parents
    // only as far as the class. RegDeleteKeyW alone also deletes named values.
    fn prune_command_keys(mut key: &str) {
        for _ in 0..4 {
            let wide = to_wide(key);
            let mut handle = HKEY::default();
            let (mut children, mut values) = (0, 0);
            unsafe {
                if RegOpenKeyExW(
                    HKEY_CURRENT_USER,
                    PCWSTR(wide.as_ptr()),
                    0,
                    KEY_READ,
                    &mut handle,
                ) != ERROR_SUCCESS
                {
                    break;
                }
                let rc = RegQueryInfoKeyW(
                    handle,
                    PWSTR::null(),
                    None,
                    None,
                    Some(&mut children),
                    None,
                    None,
                    Some(&mut values),
                    None,
                    None,
                    None,
                    None,
                );
                let _ = RegCloseKey(handle);
                if rc != ERROR_SUCCESS || children != 0 || values != 0 {
                    break;
                }
            }
            delete_key_if_exists(key);
            let Some((parent, _)) = key.rsplit_once('\\') else {
                break;
            };
            key = parent;
        }
    }

    fn update_explorer_verbs(
        win_e: &str,
        icon: &str,
        exe_path: &str,
        enabled: bool,
    ) -> Result<(), String> {
        if enabled {
            let added_icon = install_verb(icon, exe_path)?;
            if let Err(err) = install_verb(win_e, exe_path) {
                if added_icon {
                    remove_verb(icon, exe_path)?;
                }
                return Err(err);
            }
        } else {
            // Attempt both even if Windows refuses one of the removals.
            let icon_result = remove_verb(icon, exe_path);
            let win_e_result = remove_verb(win_e, exe_path);
            icon_result.and(win_e_result)?;
        }
        Ok(())
    }

    // Older releases wrote only opennewwindow. Migrate when binding the existing
    // shortcut, never from a status query or an unrelated folder association.
    fn migrate_icon(win_e: &str, icon: &str, exe_path: &str) -> Result<bool, String> {
        if !owns_verb(win_e, exe_path)
            || read_reg_sz(win_e, "DelegateExecute").as_deref() != Some("")
        {
            return Ok(false);
        }
        install_verb(icon, exe_path)
    }

    pub(crate) fn prepare_win_e_listener(exe_path: &str) -> bool {
        match migrate_icon(WIN_E_CMD_KEY, EXPLORER_OPEN_CMD_KEY, exe_path) {
            Ok(true) => notify_shell_assoc_changed(),
            Ok(false) => {}
            // A conflicting icon association must not break an existing shortcut.
            Err(err) => crate::logging::write_log("warn", "explorer_icon", &err),
        }
        owns_verb(WIN_E_CMD_KEY, exe_path)
    }

    pub fn set_win_e_handler(enabled: bool) -> Result<bool, String> {
        let (available, exe_path) = current_exe_info();
        if !available {
            return Err("UNAVAILABLE: packaged release build required".to_owned());
        }
        let result =
            update_explorer_verbs(WIN_E_CMD_KEY, EXPLORER_OPEN_CMD_KEY, &exe_path, enabled);
        notify_shell_assoc_changed();
        result?;
        if owns_verb(WIN_E_CMD_KEY, &exe_path) != enabled
            || owns_verb(EXPLORER_OPEN_CMD_KEY, &exe_path) != enabled
        {
            return Err("Could not update the Win+E registration".to_owned());
        }
        Ok(enabled)
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use windows::Win32::System::Registry::RegDeleteTreeW;

        const EXE: &str = r"C:\Test Install\VeloFiles.exe";

        fn write_command_key(key: &str, command: &str) -> Result<(), String> {
            write_named_reg_sz(key, "", command)?;
            write_named_reg_sz(key, "DelegateExecute", "")
        }

        impl TestKeys {
            fn new() -> Self {
                let id = windows::core::GUID::new().unwrap();
                Self(format!(r"Software\VeloFilesTest-{id:?}"))
            }
        }

        #[test]
        fn direct_launch_requires_explorer_in_the_requested_session() {
            let root = TestKeys::new();
            let key = format!(r"{}\7\DirectLaunchHandlers", root.0);
            assert!(!session_has_direct_launch(&root.0, 7));
            write_named_reg_sz(&key, "another.app", "1").unwrap();
            assert!(!session_has_direct_launch(&root.0, 7));
            write_named_reg_sz(&key, "Microsoft.Windows.Explorer", "").unwrap();
            assert!(session_has_direct_launch(&root.0, 7));
            assert!(!session_has_direct_launch(&root.0, 1));
            delete_named_reg_value(&key, "Microsoft.Windows.Explorer");
            assert!(!session_has_direct_launch(&root.0, 7));
        }

        #[test]
        fn directory_open_keeps_native_delegate_behavior_on_enable_and_upgrade() {
            let root = TestKeys::new();
            let paths = FOLDER_KEYS.map(|key| format!(r"{}\{key}", root.0));
            let keys = paths.each_ref().map(String::as_str);
            let [open, explore, directory] = keys;
            let command = format!("\"{EXE}\" \"%1\"");
            update_folder_verbs(keys, EXE, true).unwrap();
            for key in keys {
                assert_eq!(read_reg_sz(key, "").unwrap(), command);
            }
            for key in [open, explore] {
                assert_eq!(read_reg_sz(key, "DelegateExecute").unwrap(), "");
            }
            assert!(value_missing(directory, "DelegateExecute"));
            write_named_reg_sz(directory, "DelegateExecute", "").unwrap();
            assert!(!migrate_directory_delegate(directory, "other.exe").unwrap());
            assert!(migrate_directory_delegate(directory, &command).unwrap());
            assert!(!migrate_directory_delegate(directory, &command).unwrap());
            assert_eq!(read_reg_sz(directory, "").unwrap(), command);
            write_named_reg_sz(directory, "DelegateExecute", "another-handler").unwrap();
            assert!(!migrate_directory_delegate(directory, &command).unwrap());
            update_folder_verbs(keys, EXE, false).unwrap();
            assert_eq!(
                read_reg_sz(directory, "DelegateExecute").unwrap(),
                "another-handler"
            );
            for key in keys {
                assert!(value_missing(key, ""));
            }
        }

        #[test]
        fn folder_conflict_rolls_back_without_removing_another_handler() {
            let root = TestKeys::new();
            let paths = FOLDER_KEYS.map(|key| format!(r"{}\{key}", root.0));
            let keys = paths.each_ref().map(String::as_str);
            let [open, explore, directory] = keys;
            let other = format!("\"other.exe\" \"{EXE}\"");
            write_command_key(directory, &other).unwrap();
            assert!(update_folder_verbs(keys, EXE, true).is_err());
            assert!(value_missing(open, ""));
            assert!(value_missing(explore, ""));
            update_folder_verbs(keys, EXE, false).unwrap();
            assert_eq!(read_reg_sz(directory, "").unwrap(), other);
            assert_eq!(read_reg_sz(directory, "DelegateExecute").unwrap(), "");
        }

        struct TestKeys(String);

        impl Drop for TestKeys {
            fn drop(&mut self) {
                let root = to_wide(&self.0);
                unsafe {
                    let _ = RegDeleteTreeW(HKEY_CURRENT_USER, PCWSTR(root.as_ptr()));
                }
            }
        }

        fn with_keys(test: impl FnOnce(&str, &str)) {
            // Exercise real HKCU value types and pruning, never the active Shell classes.
            let root = TestKeys::new();
            let win_e = format!(r"{}\{}", root.0, WIN_E_CMD_KEY);
            let icon = format!(r"{}\{}", root.0, EXPLORER_OPEN_CMD_KEY);
            test(&win_e, &icon);
        }

        #[test]
        fn shell_resolves_default_icon_action_without_a_folder_argument() {
            use windows::Win32::UI::Shell::{
                ASSOCF_NONE, ASSOCSTR_COMMAND, AssocQueryStringByKeyW,
            };

            with_keys(|win_e, icon| {
                update_explorer_verbs(win_e, icon, EXE, true).unwrap();
                let class = to_wide(icon.strip_suffix(r"\shell\open\command").unwrap());
                let mut handle = HKEY::default();
                let mut buf = [0u16; 512];
                let mut len = buf.len() as u32;
                unsafe {
                    RegOpenKeyExW(
                        HKEY_CURRENT_USER,
                        PCWSTR(class.as_ptr()),
                        0,
                        KEY_READ,
                        &mut handle,
                    )
                    .ok()
                    .unwrap();
                    // Null verb asks Windows for the default action, not OpenNewWindow.
                    let result = AssocQueryStringByKeyW(
                        ASSOCF_NONE,
                        ASSOCSTR_COMMAND,
                        handle,
                        PCWSTR::null(),
                        PWSTR(buf.as_mut_ptr()),
                        &mut len,
                    );
                    let _ = RegCloseKey(handle);
                    result.ok().unwrap();
                }
                assert_eq!(
                    String::from_utf16_lossy(&buf[..len as usize - 1]),
                    format!("\"{EXE}\"")
                );
            });
        }

        #[test]
        fn explorer_verbs_enable_and_disable_together() {
            with_keys(|win_e, icon| {
                update_explorer_verbs(win_e, icon, EXE, true).unwrap();
                update_explorer_verbs(win_e, icon, EXE, true).unwrap();
                for key in [win_e, icon] {
                    assert_eq!(read_reg_sz(key, "").unwrap(), format!("\"{EXE}\""));
                    assert_eq!(read_reg_sz(key, "DelegateExecute").unwrap(), "");
                }
                write_named_reg_sz(icon, "Keep", "custom").unwrap();
                update_explorer_verbs(win_e, icon, EXE, false).unwrap();
                for key in [win_e, icon] {
                    assert!(value_missing(key, ""));
                    assert!(value_missing(key, "DelegateExecute"));
                }
                assert_eq!(read_reg_sz(icon, "Keep").unwrap(), "custom");
                assert!(!migrate_icon(win_e, icon, EXE).unwrap());
            });
        }

        #[test]
        fn explorer_icon_migrates_only_this_install_once() {
            with_keys(|win_e, icon| {
                assert!(!migrate_icon(win_e, icon, EXE).unwrap());
                write_command_key(win_e, &format!("\"{EXE}\"")).unwrap();
                assert!(!migrate_icon(win_e, icon, r"C:\Other\VeloFiles.exe").unwrap());
                assert!(migrate_icon(win_e, icon, EXE).unwrap());
                assert!(owns_verb(icon, EXE));
                assert!(!migrate_icon(win_e, icon, EXE).unwrap());
                write_named_reg_sz(icon, "DelegateExecute", "other").unwrap();
                update_explorer_verbs(win_e, icon, EXE, false).unwrap();
                assert!(value_missing(icon, ""));
                assert_eq!(read_reg_sz(icon, "DelegateExecute").unwrap(), "other");
            });
        }

        #[test]
        fn explorer_verbs_keep_foreign_handlers_and_roll_back_partial_enable() {
            with_keys(|win_e, icon| {
                let other = format!("\"C:\\Other\\VeloFiles.exe\" \"{EXE}\"");
                write_command_key(win_e, &other).unwrap();
                assert!(update_explorer_verbs(win_e, icon, EXE, true).is_err());
                assert!(value_missing(icon, ""));
                assert!(value_missing(icon, "DelegateExecute"));
                assert_eq!(read_reg_sz(win_e, "").unwrap(), other);

                write_command_key(win_e, &format!("\"{EXE}\"")).unwrap();
                write_command_key(icon, &other).unwrap();
                assert!(migrate_icon(win_e, icon, EXE).is_err());
                update_explorer_verbs(win_e, icon, EXE, false).unwrap();
                assert!(value_missing(win_e, ""));
                assert_eq!(read_reg_sz(icon, "").unwrap(), other);
                assert_eq!(read_reg_sz(icon, "DelegateExecute").unwrap(), "");
            });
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
            direct_launch_active: false,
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

    pub fn sync_windows_launch_at_login() -> String {
        "absent".to_owned()
    }

    pub fn set_windows_launch_at_login(_enabled: bool) -> Result<bool, String> {
        Err("UNAVAILABLE: Windows only".to_owned())
    }
}

#[cfg(windows)]
pub(crate) use imp::prepare_win_e_listener;

pub use imp::{
    launch_args, set_default_folder_handler, set_win_e_handler, set_windows_launch_at_login,
    status, sync_windows_launch_at_login,
};
