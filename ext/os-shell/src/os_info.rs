//! Accurate host OS version detection (distinguishing Windows 11 build >= 22000 from Windows 10).

/// Formats a user-facing Windows version label from `CurrentBuildNumber` and optional `DisplayVersion`.
///
/// Microsoft keeps `ProductName` as `"Windows 10 ..."` in the registry on many Windows 11 builds,
/// so build number (`>= 22000`) is the canonical discriminator for Windows 11.
pub fn format_windows_version_label(
    build_number: u32,
    display_version: Option<&str>,
) -> Option<String> {
    if build_number == 0 {
        return None;
    }
    let family = if build_number >= 22000 {
        "Windows 11"
    } else if build_number >= 10240 {
        "Windows 10"
    } else {
        "Windows"
    };
    let dv = display_version.map(str::trim).filter(|s| !s.is_empty());
    match dv {
        Some(ver) => Some(format!("{family} {ver} (Build {build_number})")),
        None => Some(format!("{family} (Build {build_number})")),
    }
}

#[cfg(windows)]
pub fn os_version_label() -> Option<String> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows::Win32::Foundation::ERROR_SUCCESS;
    use windows::Win32::System::Registry::{
        HKEY, HKEY_LOCAL_MACHINE, KEY_QUERY_VALUE, REG_SZ, REG_VALUE_TYPE, RegCloseKey,
        RegOpenKeyExW, RegQueryValueExW,
    };
    use windows::core::PCWSTR;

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

    fn read_reg_sz(hkey: HKEY, name: &str) -> Option<String> {
        let name_w = to_wide(name);
        let mut kind = REG_VALUE_TYPE::default();
        let mut bytes: u32 = 0;
        let rc = unsafe {
            RegQueryValueExW(
                hkey,
                PCWSTR(name_w.as_ptr()),
                None,
                Some(&mut kind),
                None,
                Some(&mut bytes),
            )
        };
        if rc != ERROR_SUCCESS || kind != REG_SZ || !(2..=4096).contains(&bytes) {
            return None;
        }
        let mut buf = vec![0u16; (bytes as usize).div_ceil(2)];
        let rc2 = unsafe {
            RegQueryValueExW(
                hkey,
                PCWSTR(name_w.as_ptr()),
                None,
                Some(&mut kind),
                Some(buf.as_mut_ptr().cast::<u8>()),
                Some(&mut bytes),
            )
        };
        if rc2 != ERROR_SUCCESS {
            return None;
        }
        let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        let s = String::from_utf16_lossy(&buf[..len]).trim().to_owned();
        (!s.is_empty()).then_some(s)
    }

    let subkey_w = to_wide(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion");
    let mut hkey = HKEY::default();
    let rc = unsafe {
        RegOpenKeyExW(
            HKEY_LOCAL_MACHINE,
            PCWSTR(subkey_w.as_ptr()),
            0,
            KEY_QUERY_VALUE,
            &mut hkey,
        )
    };
    if rc != ERROR_SUCCESS {
        return None;
    }
    let _guard = RegKeyGuard(hkey);

    let build_str =
        read_reg_sz(hkey, "CurrentBuildNumber").or_else(|| read_reg_sz(hkey, "CurrentBuild"))?;
    let build_number: u32 = build_str.parse().ok()?;
    let display_version =
        read_reg_sz(hkey, "DisplayVersion").or_else(|| read_reg_sz(hkey, "ReleaseId"));

    format_windows_version_label(build_number, display_version.as_deref())
}

#[cfg(not(windows))]
pub fn os_version_label() -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn distinguishes_windows_11_and_windows_10_by_build_number() {
        assert_eq!(
            format_windows_version_label(26100, Some("24H2")).as_deref(),
            Some("Windows 11 24H2 (Build 26100)")
        );
        assert_eq!(
            format_windows_version_label(22000, None).as_deref(),
            Some("Windows 11 (Build 22000)")
        );
        assert_eq!(
            format_windows_version_label(19045, Some("22H2")).as_deref(),
            Some("Windows 10 22H2 (Build 19045)")
        );
        assert_eq!(format_windows_version_label(0, Some("24H2")), None);
    }

    #[cfg(windows)]
    #[test]
    fn reads_host_windows_version_label() {
        let label = os_version_label().expect("expected Windows registry version label");
        assert!(
            label.starts_with("Windows 10") || label.starts_with("Windows 11"),
            "unexpected Windows label: {label}"
        );
    }
}
