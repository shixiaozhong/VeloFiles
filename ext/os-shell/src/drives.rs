use nsh_core::prelude::*;

/// Information about a mounted drive or root volume.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct DriveInfo {
    /// Volume display name (e.g. `"Local Disk (C:)"`).
    pub label: String,
    /// Root path (e.g. `"C:\\"` or `"/"`).
    pub path: String,
    /// Total capacity in bytes (0 if unavailable).
    pub total_bytes: f64,
    /// Available free space in bytes (0 if unavailable).
    pub free_bytes: f64,
}

#[cfg(windows)]
pub fn list_drives() -> Vec<DriveInfo> {
    use std::path::Path;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetLogicalDrives() -> u32;
        fn GetDiskFreeSpaceExW(
            lp_directory_name: *const u16,
            lp_free_bytes_available_to_caller: *mut u64,
            lp_total_number_of_bytes: *mut u64,
            lp_total_number_of_free_bytes: *mut u64,
        ) -> i32;
        fn GetVolumeInformationW(
            lp_root_path_name: *const u16,
            lp_volume_name_buffer: *mut u16,
            n_volume_name_size: u32,
            lp_volume_serial_number: *mut u32,
            lp_maximum_component_length: *mut u32,
            lp_file_system_flags: *mut u32,
            lp_file_system_name_buffer: *mut u16,
            n_file_system_name_size: u32,
        ) -> i32;
    }

    let mask = unsafe { GetLogicalDrives() };
    let mut drives = Vec::new();
    for (bit, letter) in (b'A'..=b'Z').enumerate() {
        if mask != 0 && (mask & (1u32 << bit)) == 0 {
            continue;
        }
        let root = format!("{}:\\", letter as char);
        if mask == 0 && !Path::new(&root).exists() {
            continue;
        }
        let wide: Vec<u16> = root.encode_utf16().chain(std::iter::once(0)).collect();
        let mut free_avail = 0u64;
        let mut total = 0u64;
        let mut total_free = 0u64;
        let ok = unsafe {
            GetDiskFreeSpaceExW(
                wide.as_ptr(),
                &mut free_avail,
                &mut total,
                &mut total_free,
            )
        };

        let mut vol_buf = [0u16; 260];
        let vol_ok = unsafe {
            GetVolumeInformationW(
                wide.as_ptr(),
                vol_buf.as_mut_ptr(),
                vol_buf.len() as u32,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                0,
            )
        };
        let vol_name = if vol_ok != 0 {
            let len = vol_buf.iter().position(|&c| c == 0).unwrap_or(0);
            String::from_utf16_lossy(&vol_buf[..len])
        } else {
            String::new()
        };

        let label = if vol_name.trim().is_empty() {
            format!("Local Disk ({}:)", letter as char)
        } else {
            format!("{} ({}:)", vol_name.trim(), letter as char)
        };

        drives.push(DriveInfo {
            label,
            path: root,
            total_bytes: if ok != 0 { total as f64 } else { 0.0 },
            free_bytes: if ok != 0 { free_avail as f64 } else { 0.0 },
        });
    }
    drives
}

#[cfg(not(windows))]
pub fn list_drives() -> Vec<DriveInfo> {
    vec![DriveInfo {
        label: "Root".to_owned(),
        path: "/".to_owned(),
        total_bytes: 0.0,
        free_bytes: 0.0,
    }]
}
