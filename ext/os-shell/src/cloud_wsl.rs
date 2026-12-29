//! Cloud storage folder detection (OneDrive, iCloud, Dropbox, Google Drive, Proton, MEGA,
//! Nutstore, Nextcloud, Synology, Windows CfApi sync roots) and Windows Subsystem for Linux
//! (WSL) distribution discovery via HKCU Registry (zero console flashes, never boots stopped VMs).

use std::collections::HashSet;
use std::path::Path;

use nsh_core::prelude::*;

/// A detected local cloud storage sync root folder.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct CloudDriveItem {
    /// Normalized provider key (e.g. `"onedrive"`, `"icloud"`, `"dropbox"`, `"google-drive"`, `"proton"`, `"mega"`, `"nutstore"`, `"nextcloud"`, `"synology"`, `"box"`, `"baidu"`, `"aliyun"`, `"cloud"`).
    pub provider: String,
    /// User-facing display label shown in the sidebar.
    pub label: String,
    /// Absolute local directory path on disk.
    pub path: String,
}

/// An installed Windows Subsystem for Linux (WSL) distribution.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct WslDistroItem {
    /// Distribution name (e.g. `"Ubuntu"`, `"Ubuntu-24.04"`, `"Debian"`).
    pub name: String,
    /// UNC root path (e.g. `"\\\\wsl.localhost\\Ubuntu"`).
    pub path: String,
    /// WSL architecture version (`1` or `2`).
    pub version: u32,
    /// True when this distribution is configured as the default WSL distribution.
    pub is_default: bool,
}

pub fn normalize_path_key(path: &str) -> String {
    let unified = path.trim().replace('/', "\\");
    let trimmed = unified.trim_end_matches('\\');
    if trimmed.len() == 2 && trimmed.as_bytes()[1] == b':' {
        format!("{}\\", trimmed.to_ascii_lowercase())
    } else {
        trimmed.to_ascii_lowercase()
    }
}

pub fn clean_cloud_path(raw: &str) -> String {
    let expanded = expand_env_vars(raw.trim());
    let trimmed = expanded.trim().trim_end_matches(['\\', '/']);
    if trimmed.len() == 2 && trimmed.as_bytes()[1] == b':' {
        format!("{trimmed}\\")
    } else {
        trimmed.to_owned()
    }
}

fn has_word_token(hay: &str, token: &str) -> bool {
    hay.split(|c: char| !c.is_ascii_alphanumeric())
        .any(|part| part == token)
}

pub fn classify_cloud_provider(label: &str, path: &str) -> String {
    let hay = format!("{} {}", label, path).to_ascii_lowercase();
    if hay.contains("onedrive") {
        "onedrive".to_owned()
    } else if hay.contains("icloud") {
        "icloud".to_owned()
    } else if hay.contains("dropbox") {
        "dropbox".to_owned()
    } else if hay.contains("google drive")
        || hay.contains("googledrive")
        || hay.contains("drivefs")
        || hay.ends_with("my drive")
        || hay.contains("\\my drive")
    {
        "google-drive".to_owned()
    } else if hay.contains("proton") {
        "proton".to_owned()
    } else if hay.contains("megasync") || has_word_token(&hay, "mega") {
        "mega".to_owned()
    } else if hay.contains("nextcloud") {
        "nextcloud".to_owned()
    } else if hay.contains("owncloud") {
        "owncloud".to_owned()
    } else if hay.contains("nutstore") || label.contains("坚果云") || path.contains("坚果云")
    {
        "nutstore".to_owned()
    } else if hay.contains("synology") {
        "synology".to_owned()
    } else if hay.contains("pcloud") {
        "pcloud".to_owned()
    } else if hay.contains("baidu") || label.contains("百度网盘") || path.contains("百度网盘")
    {
        "baidu".to_owned()
    } else if hay.contains("aliyun")
        || hay.contains("alidrive")
        || label.contains("阿里云盘")
        || path.contains("阿里云盘")
    {
        "aliyun".to_owned()
    } else if hay.contains("box sync") || hay.contains("box drive") || has_word_token(&hay, "box") {
        "box".to_owned()
    } else {
        "cloud".to_owned()
    }
}

pub fn parse_dropbox_info_json(raw: &str) -> Vec<(String, String)> {
    let Ok(val) = serde_json::from_str::<serde_json::Value>(raw) else {
        return Vec::new();
    };
    let Some(obj) = val.as_object() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    if let Some(p) = obj
        .get("personal")
        .and_then(|v| v.get("path"))
        .and_then(|v| v.as_str())
    {
        let trimmed = p.trim();
        if !trimmed.is_empty() {
            out.push(("Dropbox".to_owned(), trimmed.to_owned()));
        }
    }
    if let Some(p) = obj
        .get("business")
        .and_then(|v| v.get("path"))
        .and_then(|v| v.as_str())
    {
        let trimmed = p.trim();
        if !trimmed.is_empty() {
            out.push(("Dropbox Business".to_owned(), trimmed.to_owned()));
        }
    }
    out
}

pub fn should_skip_wsl_distro(name: &str) -> bool {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed.contains('\\')
        || trimmed.contains('/')
        || trimmed.contains('\0')
    {
        return true;
    }
    let lower = trimmed.to_ascii_lowercase();
    lower == "docker-desktop"
        || lower == "docker-desktop-data"
        || lower.starts_with("rancher-desktop-data")
}

pub fn format_wsl_unc_path(name: &str) -> String {
    format!(r"\\wsl.localhost\{}", name.trim())
}

fn expand_env_vars(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(start) = rest.find('%') {
        out.push_str(&rest[..start]);
        let after_start = &rest[start + 1..];
        if let Some(end) = after_start.find('%') {
            let var_name = &after_start[..end];
            if !var_name.is_empty()
                && let Ok(val) = std::env::var(var_name)
            {
                out.push_str(&val);
            } else {
                out.push('%');
                out.push_str(var_name);
                out.push('%');
            }
            rest = &after_start[end + 1..];
        } else {
            out.push_str(&rest[start..]);
            return out;
        }
    }
    out.push_str(rest);
    out
}

fn push_cloud_if_valid(
    out: &mut Vec<CloudDriveItem>,
    seen: &mut HashSet<String>,
    provider: Option<String>,
    label: String,
    raw_path: String,
) {
    let clean = clean_cloud_path(&raw_path);
    if clean.is_empty() {
        return;
    }
    let p = Path::new(&clean);
    if !p.is_dir() {
        return;
    }
    let key = normalize_path_key(&clean);
    if !seen.insert(key) {
        return;
    }
    let final_label = if label.trim().is_empty() {
        p.file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| clean.clone())
    } else {
        label.trim().to_owned()
    };
    let final_provider = provider.unwrap_or_else(|| classify_cloud_provider(&final_label, &clean));
    out.push(CloudDriveItem {
        provider: final_provider,
        label: final_label,
        path: clean,
    });
}

fn sort_cloud_drives(items: &mut [CloudDriveItem]) {
    items.sort_by(|a, b| {
        let rank = |p: &str| match p {
            "onedrive" => 0u8,
            "icloud" => 1,
            "dropbox" => 2,
            "google-drive" => 3,
            "proton" => 4,
            "mega" => 5,
            "nutstore" => 6,
            "nextcloud" => 7,
            "synology" => 8,
            _ => 9,
        };
        rank(&a.provider).cmp(&rank(&b.provider)).then_with(|| {
            a.label
                .to_ascii_lowercase()
                .cmp(&b.label.to_ascii_lowercase())
        })
    });
}

fn sort_wsl_distros(items: &mut [WslDistroItem]) {
    items.sort_by(|a, b| {
        b.is_default.cmp(&a.is_default).then_with(|| {
            a.name
                .to_ascii_lowercase()
                .cmp(&b.name.to_ascii_lowercase())
        })
    });
}

#[cfg(windows)]
mod win_impl {
    use super::*;
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows::Win32::Foundation::{ERROR_NO_MORE_ITEMS, ERROR_SUCCESS};
    use windows::Win32::System::Registry::{
        HKEY, HKEY_CURRENT_USER, KEY_ENUMERATE_SUB_KEYS, KEY_QUERY_VALUE, REG_DWORD, REG_EXPAND_SZ,
        REG_SZ, REG_VALUE_TYPE, RegCloseKey, RegEnumKeyExW, RegOpenKeyExW, RegQueryValueExW,
    };
    use windows::core::{PCWSTR, PWSTR};

    struct RegKeyGuard(HKEY);
    impl Drop for RegKeyGuard {
        fn drop(&mut self) {
            unsafe {
                let _ = RegCloseKey(self.0);
            }
        }
    }

    fn to_wide(s: &str) -> Vec<u16> {
        OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    fn open_hkcu(
        subkey: &str,
        access: windows::Win32::System::Registry::REG_SAM_FLAGS,
    ) -> Option<RegKeyGuard> {
        let wide = to_wide(subkey);
        let mut hkey = HKEY::default();
        let rc = unsafe {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR(wide.as_ptr()),
                0,
                access,
                &mut hkey,
            )
        };
        if rc == ERROR_SUCCESS {
            Some(RegKeyGuard(hkey))
        } else {
            None
        }
    }

    fn enum_subkeys(hkey: HKEY) -> Vec<String> {
        let mut names = Vec::new();
        let mut idx = 0u32;
        let mut buf = [0u16; 260];
        loop {
            let mut len = buf.len() as u32;
            let rc = unsafe {
                RegEnumKeyExW(
                    hkey,
                    idx,
                    PWSTR(buf.as_mut_ptr()),
                    &mut len,
                    None,
                    PWSTR::null(),
                    None,
                    None,
                )
            };
            if rc == ERROR_NO_MORE_ITEMS || rc != ERROR_SUCCESS {
                break;
            }
            names.push(String::from_utf16_lossy(&buf[..len as usize]));
            idx += 1;
        }
        names
    }

    fn query_reg_string(hkey: HKEY, value_name: Option<&str>) -> Option<String> {
        let wide_name = value_name.map(to_wide);
        let name_ptr = match &wide_name {
            Some(w) => PCWSTR(w.as_ptr()),
            None => PCWSTR::null(),
        };
        let mut reg_type = REG_VALUE_TYPE(0);
        let mut byte_len = 0u32;
        let rc_len = unsafe {
            RegQueryValueExW(
                hkey,
                name_ptr,
                None,
                Some(&mut reg_type),
                None,
                Some(&mut byte_len),
            )
        };
        if rc_len != ERROR_SUCCESS
            || byte_len < 2
            || (reg_type != REG_SZ && reg_type != REG_EXPAND_SZ)
        {
            return None;
        }
        let mut buf = vec![0u16; (byte_len as usize).div_ceil(2)];
        let rc_val = unsafe {
            RegQueryValueExW(
                hkey,
                name_ptr,
                None,
                Some(&mut reg_type),
                Some(buf.as_mut_ptr() as *mut u8),
                Some(&mut byte_len),
            )
        };
        if rc_val != ERROR_SUCCESS {
            return None;
        }
        while buf.last() == Some(&0) {
            buf.pop();
        }
        let raw = String::from_utf16_lossy(&buf);
        if reg_type == REG_EXPAND_SZ {
            Some(expand_env_vars(&raw))
        } else {
            Some(raw)
        }
    }

    fn query_reg_dword(hkey: HKEY, value_name: &str) -> Option<u32> {
        let wide_name = to_wide(value_name);
        let mut reg_type = REG_VALUE_TYPE(0);
        let mut val = 0u32;
        let mut byte_len = std::mem::size_of::<u32>() as u32;
        let rc = unsafe {
            RegQueryValueExW(
                hkey,
                PCWSTR(wide_name.as_ptr()),
                None,
                Some(&mut reg_type),
                Some(&mut val as *mut u32 as *mut u8),
                Some(&mut byte_len),
            )
        };
        if rc == ERROR_SUCCESS && reg_type == REG_DWORD {
            Some(val)
        } else {
            None
        }
    }

    fn collect_onedrive_accounts(out: &mut Vec<CloudDriveItem>, seen: &mut HashSet<String>) {
        if let Some(root) = open_hkcu(
            r"Software\Microsoft\OneDrive\Accounts",
            KEY_QUERY_VALUE | KEY_ENUMERATE_SUB_KEYS,
        ) {
            for account in enum_subkeys(root.0) {
                let sub = format!(r"Software\Microsoft\OneDrive\Accounts\{account}");
                let Some(key) = open_hkcu(&sub, KEY_QUERY_VALUE) else {
                    continue;
                };
                let Some(folder) = query_reg_string(key.0, Some("UserFolder")) else {
                    continue;
                };
                let display_name = query_reg_string(key.0, Some("DisplayName"))
                    .unwrap_or_default()
                    .trim()
                    .to_owned();
                let label = if display_name.is_empty() {
                    if account.eq_ignore_ascii_case("personal") {
                        "OneDrive".to_owned()
                    } else {
                        format!("OneDrive - {account}")
                    }
                } else if display_name.to_ascii_lowercase().contains("onedrive") {
                    display_name
                } else {
                    format!("OneDrive - {display_name}")
                };
                push_cloud_if_valid(out, seen, Some("onedrive".to_owned()), label, folder);
            }
        }

        // Env var fallbacks catch single-account setups if registry keys differ.
        for (env_key, default_label) in [
            ("OneDriveConsumer", "OneDrive"),
            ("OneDriveCommercial", "OneDrive - Work"),
            ("OneDrive", "OneDrive"),
        ] {
            if let Ok(path) = std::env::var(env_key) {
                push_cloud_if_valid(
                    out,
                    seen,
                    Some("onedrive".to_owned()),
                    default_label.to_owned(),
                    path,
                );
            }
        }
    }

    fn collect_explorer_namespace_clouds(
        out: &mut Vec<CloudDriveItem>,
        seen: &mut HashSet<String>,
    ) {
        let Some(ns_root) = open_hkcu(
            r"Software\Microsoft\Windows\CurrentVersion\Explorer\Desktop\NameSpace",
            KEY_QUERY_VALUE | KEY_ENUMERATE_SUB_KEYS,
        ) else {
            return;
        };

        for clsid in enum_subkeys(ns_root.0) {
            if !clsid.starts_with('{') {
                continue;
            }
            let clsid_path = format!(r"Software\Classes\CLSID\{clsid}");
            let Some(clsid_key) = open_hkcu(&clsid_path, KEY_QUERY_VALUE) else {
                continue;
            };
            // Respect user unpinning from Explorer Navigation Pane.
            if query_reg_dword(clsid_key.0, "System.IsPinnedToNameSpaceTree") == Some(0) {
                continue;
            }
            let bag_path = format!(r"{clsid_path}\Instance\InitPropertyBag");
            let Some(bag_key) = open_hkcu(&bag_path, KEY_QUERY_VALUE) else {
                continue;
            };
            let Some(target_folder) = query_reg_string(bag_key.0, Some("TargetFolderPath")) else {
                continue;
            };
            let label = query_reg_string(clsid_key.0, None)
                .filter(|s| !s.trim().is_empty())
                .or_else(|| {
                    let ns_item = format!(
                        r"Software\Microsoft\Windows\CurrentVersion\Explorer\Desktop\NameSpace\{clsid}"
                    );
                    open_hkcu(&ns_item, KEY_QUERY_VALUE)
                        .and_then(|k| query_reg_string(k.0, None))
                        .filter(|s| !s.trim().is_empty())
                })
                .unwrap_or_default();

            push_cloud_if_valid(out, seen, None, label, target_folder);
        }
    }

    fn collect_dropbox_info(out: &mut Vec<CloudDriveItem>, seen: &mut HashSet<String>) {
        for env_var in ["APPDATA", "LOCALAPPDATA"] {
            let Ok(base) = std::env::var(env_var) else {
                continue;
            };
            let info_path = Path::new(&base).join("Dropbox").join("info.json");
            let Ok(raw) = std::fs::read_to_string(&info_path) else {
                continue;
            };
            for (label, path) in parse_dropbox_info_json(&raw) {
                push_cloud_if_valid(out, seen, Some("dropbox".to_owned()), label, path);
            }
        }
    }

    fn collect_known_profile_folders(out: &mut Vec<CloudDriveItem>, seen: &mut HashSet<String>) {
        let Ok(profile) = std::env::var("USERPROFILE") else {
            return;
        };
        let home = Path::new(&profile);
        let candidates: &[(&str, &str, &str)] = &[
            ("iCloudDrive", "icloud", "iCloud Drive"),
            ("iCloud Drive", "icloud", "iCloud Drive"),
            ("Dropbox", "dropbox", "Dropbox"),
            ("Google Drive", "google-drive", "Google Drive"),
            ("My Drive", "google-drive", "Google Drive"),
            ("Proton Drive", "proton", "Proton Drive"),
            ("MEGA", "mega", "MEGA"),
            ("MEGAsync", "mega", "MEGA"),
            ("Box", "box", "Box"),
            ("Nextcloud", "nextcloud", "Nextcloud"),
            ("ownCloud", "owncloud", "ownCloud"),
            ("Nutstore", "nutstore", "Nutstore"),
            ("坚果云", "nutstore", "坚果云"),
            ("我的坚果云", "nutstore", "我的坚果云"),
            ("SynologyDrive", "synology", "Synology Drive"),
            ("Synology Drive", "synology", "Synology Drive"),
            ("pCloudDrive", "pcloud", "pCloud"),
            ("pCloud", "pcloud", "pCloud"),
            ("BaiduNetdisk", "baidu", "Baidu Netdisk"),
            ("百度网盘", "baidu", "百度网盘"),
            ("AliyunDrive", "aliyun", "Aliyun Drive"),
            ("阿里云盘", "aliyun", "阿里云盘"),
        ];
        for (folder, provider, label) in candidates {
            let candidate = home.join(folder);
            if candidate.is_dir() {
                push_cloud_if_valid(
                    out,
                    seen,
                    Some((*provider).to_owned()),
                    (*label).to_owned(),
                    candidate.to_string_lossy().into_owned(),
                );
            }
        }
    }

    pub fn list_cloud_drives() -> Vec<CloudDriveItem> {
        let mut out = Vec::new();
        let mut seen = HashSet::new();
        collect_onedrive_accounts(&mut out, &mut seen);
        collect_explorer_namespace_clouds(&mut out, &mut seen);
        collect_dropbox_info(&mut out, &mut seen);
        collect_known_profile_folders(&mut out, &mut seen);
        sort_cloud_drives(&mut out);
        out
    }

    pub fn list_wsl_distros() -> Vec<WslDistroItem> {
        let Some(lxss) = open_hkcu(
            r"Software\Microsoft\Windows\CurrentVersion\Lxss",
            KEY_QUERY_VALUE | KEY_ENUMERATE_SUB_KEYS,
        ) else {
            return Vec::new();
        };
        let default_guid = query_reg_string(lxss.0, Some("DefaultDistribution"))
            .unwrap_or_default()
            .trim()
            .to_owned();

        let mut distros = Vec::new();
        let mut seen_names = HashSet::new();
        for guid in enum_subkeys(lxss.0) {
            let sub_path = format!(r"Software\Microsoft\Windows\CurrentVersion\Lxss\{guid}");
            let Some(key) = open_hkcu(&sub_path, KEY_QUERY_VALUE) else {
                continue;
            };
            // State == 1 means installed; skip installing (0), uninstalling (3), or broken entries.
            if let Some(state) = query_reg_dword(key.0, "State")
                && state != 1
            {
                continue;
            }
            let Some(raw_name) = query_reg_string(key.0, Some("DistributionName")) else {
                continue;
            };
            let name = raw_name.trim().to_owned();
            if should_skip_wsl_distro(&name) {
                continue;
            }
            if !seen_names.insert(name.to_ascii_lowercase()) {
                continue;
            }
            let version = match query_reg_dword(key.0, "Version") {
                Some(1) => 1,
                Some(v) if v >= 2 => v,
                _ => {
                    // WSL 2 sets bit 3 (0x8) in Flags on older registry entries.
                    let flags = query_reg_dword(key.0, "Flags").unwrap_or(0);
                    if (flags & 0x8) != 0 { 2 } else { 1 }
                }
            };
            let is_default = !default_guid.is_empty() && guid.eq_ignore_ascii_case(&default_guid);
            distros.push(WslDistroItem {
                path: format_wsl_unc_path(&name),
                name,
                version,
                is_default,
            });
        }
        sort_wsl_distros(&mut distros);
        distros
    }
}

#[cfg(not(windows))]
mod unix_impl {
    use super::*;

    pub fn list_cloud_drives() -> Vec<CloudDriveItem> {
        let Ok(home_str) = std::env::var("HOME") else {
            return Vec::new();
        };
        let home = Path::new(&home_str);
        let mut out = Vec::new();
        let mut seen = HashSet::new();
        for (folder, provider, label) in [
            ("Dropbox", "dropbox", "Dropbox"),
            ("OneDrive", "onedrive", "OneDrive"),
            ("Google Drive", "google-drive", "Google Drive"),
            ("Nextcloud", "nextcloud", "Nextcloud"),
        ] {
            let p = home.join(folder);
            if p.is_dir() {
                push_cloud_if_valid(
                    &mut out,
                    &mut seen,
                    Some(provider.to_owned()),
                    label.to_owned(),
                    p.to_string_lossy().into_owned(),
                );
            }
        }
        sort_cloud_drives(&mut out);
        out
    }

    pub fn list_wsl_distros() -> Vec<WslDistroItem> {
        Vec::new()
    }
}

pub fn list_cloud_drives() -> Vec<CloudDriveItem> {
    #[cfg(windows)]
    {
        win_impl::list_cloud_drives()
    }
    #[cfg(not(windows))]
    {
        unix_impl::list_cloud_drives()
    }
}

pub fn list_wsl_distros() -> Vec<WslDistroItem> {
    #[cfg(windows)]
    {
        win_impl::list_wsl_distros()
    }
    #[cfg(not(windows))]
    {
        unix_impl::list_wsl_distros()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_known_cloud_providers() {
        assert_eq!(
            classify_cloud_provider("OneDrive - Personal", r"C:\Users\a\OneDrive"),
            "onedrive"
        );
        assert_eq!(
            classify_cloud_provider("iCloud Drive", r"C:\Users\a\iCloudDrive"),
            "icloud"
        );
        assert_eq!(
            classify_cloud_provider("Dropbox", r"C:\Users\a\Dropbox"),
            "dropbox"
        );
        assert_eq!(
            classify_cloud_provider("Google Drive", r"G:\My Drive"),
            "google-drive"
        );
        assert_eq!(
            classify_cloud_provider("Proton Drive", r"C:\Users\a\Proton Drive"),
            "proton"
        );
        assert_eq!(
            classify_cloud_provider("我的坚果云", r"D:\坚果云"),
            "nutstore"
        );
        assert_eq!(
            classify_cloud_provider("Synology Drive", r"D:\SynologyDrive"),
            "synology"
        );
        assert_eq!(
            classify_cloud_provider("Nextcloud", r"D:\Nextcloud"),
            "nextcloud"
        );
        assert_eq!(
            classify_cloud_provider("百度网盘", r"D:\BaiduNetdisk"),
            "baidu"
        );
        assert_eq!(
            classify_cloud_provider("阿里云盘", r"D:\AliyunDrive"),
            "aliyun"
        );
        assert_eq!(classify_cloud_provider("Custom Sync", r"D:\Sync"), "cloud");
        assert_eq!(
            classify_cloud_provider("Sandbox", r"D:\VirtualBox\Inbox"),
            "cloud"
        );
        assert_eq!(
            classify_cloud_provider("Box Drive", r"C:\Users\a\Box"),
            "box"
        );
        assert_eq!(classify_cloud_provider("MEGA", r"C:\Users\a\MEGA"), "mega");
    }

    #[test]
    fn preserves_drive_roots_and_unifies_slashes() {
        assert_eq!(clean_cloud_path(r"G:\"), r"G:\");
        assert_eq!(clean_cloud_path("P:/"), r"P:\");
        assert_eq!(
            clean_cloud_path(r"C:\Users\demo\OneDrive\"),
            r"C:\Users\demo\OneDrive"
        );
        assert_eq!(
            normalize_path_key("C:/Users/Demo/Dropbox/"),
            r"c:\users\demo\dropbox"
        );
        assert_eq!(normalize_path_key(r"G:\"), r"g:\");
    }

    #[test]
    fn parses_dropbox_info_json_personal_and_business() {
        let json = r#"{
            "personal": { "path": "C:\\Users\\demo\\Dropbox" },
            "business": { "path": "D:\\Work\\Dropbox (Acme)" }
        }"#;
        let parsed = parse_dropbox_info_json(json);
        assert_eq!(
            parsed,
            vec![
                ("Dropbox".to_owned(), r"C:\Users\demo\Dropbox".to_owned()),
                (
                    "Dropbox Business".to_owned(),
                    r"D:\Work\Dropbox (Acme)".to_owned()
                ),
            ]
        );
        assert!(parse_dropbox_info_json("not-json").is_empty());
    }

    #[test]
    fn filters_internal_docker_wsl_distros_and_sorts_default_first() {
        assert!(should_skip_wsl_distro("docker-desktop"));
        assert!(should_skip_wsl_distro("docker-desktop-data"));
        assert!(should_skip_wsl_distro("  "));
        assert!(should_skip_wsl_distro(r"bad\name"));
        assert!(should_skip_wsl_distro("bad/name"));
        assert!(!should_skip_wsl_distro("Ubuntu-24.04"));
        assert!(!should_skip_wsl_distro("Debian"));
        assert_eq!(
            format_wsl_unc_path("Ubuntu-24.04"),
            r"\\wsl.localhost\Ubuntu-24.04"
        );

        let mut list = vec![
            WslDistroItem {
                name: "Debian".to_owned(),
                path: format_wsl_unc_path("Debian"),
                version: 2,
                is_default: false,
            },
            WslDistroItem {
                name: "Ubuntu-24.04".to_owned(),
                path: format_wsl_unc_path("Ubuntu-24.04"),
                version: 2,
                is_default: true,
            },
            WslDistroItem {
                name: "Arch".to_owned(),
                path: format_wsl_unc_path("Arch"),
                version: 2,
                is_default: false,
            },
        ];
        sort_wsl_distros(&mut list);
        assert_eq!(
            list.iter().map(|d| d.name.as_str()).collect::<Vec<_>>(),
            vec!["Ubuntu-24.04", "Arch", "Debian"]
        );
    }
}
