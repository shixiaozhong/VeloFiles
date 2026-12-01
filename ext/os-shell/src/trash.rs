use std::path::{Path, PathBuf};

pub fn trash_entries(paths: Vec<String>) -> Result<u32, String> {
    let existing: Vec<String> = paths
        .into_iter()
        .filter(|p| Path::new(p).exists())
        .collect();
    if existing.is_empty() {
        return Ok(0);
    }
    let count = existing.len() as u32;
    move_to_trash(&existing)?;
    Ok(count)
}

pub fn format_double_null_utf16(paths: &[String]) -> Vec<u16> {
    let mut buf = Vec::new();
    for p in paths {
        buf.extend(p.encode_utf16());
        buf.push(0);
    }
    buf.push(0);
    buf
}

#[cfg(windows)]
fn move_to_trash(paths: &[String]) -> Result<(), String> {
    const FO_DELETE: u32 = 3;
    const FOF_SILENT: u16 = 0x0004;
    const FOF_NOCONFIRMATION: u16 = 0x0010;
    const FOF_ALLOWUNDO: u16 = 0x0040;
    const FOF_NOERRORUI: u16 = 0x0400;

    #[cfg_attr(target_arch = "x86", repr(C, packed(1)))]
    #[cfg_attr(not(target_arch = "x86"), repr(C))]
    struct ShFileOpStructW {
        hwnd: *mut std::ffi::c_void,
        w_func: u32,
        p_from: *const u16,
        p_to: *const u16,
        f_flags: u16,
        f_any_operations_aborted: i32,
        h_name_mappings: *mut std::ffi::c_void,
        lpsz_progress_title: *const u16,
    }

    #[link(name = "shell32")]
    unsafe extern "system" {
        fn SHFileOperationW(lp_file_op: *mut ShFileOpStructW) -> i32;
    }

    let abs_paths: Vec<String> = paths
        .iter()
        .map(|p| {
            let pb = PathBuf::from(p);
            let abs = if pb.is_absolute() {
                pb
            } else {
                std::env::current_dir().map(|d| d.join(&pb)).unwrap_or(pb)
            };
            abs.to_string_lossy().replace('/', "\\")
        })
        .collect();

    let wide = format_double_null_utf16(&abs_paths);
    let mut op = ShFileOpStructW {
        hwnd: std::ptr::null_mut(),
        w_func: FO_DELETE,
        p_from: wide.as_ptr(),
        p_to: std::ptr::null(),
        f_flags: FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT,
        f_any_operations_aborted: 0,
        h_name_mappings: std::ptr::null_mut(),
        lpsz_progress_title: std::ptr::null(),
    };

    let code = unsafe { SHFileOperationW(&mut op) };
    if code != 0 || op.f_any_operations_aborted != 0 {
        return Err(format!("Could not move to Recycle Bin (error code {code})."));
    }
    Ok(())
}

#[cfg(not(windows))]
fn move_to_trash(paths: &[String]) -> Result<(), String> {
    use std::fs;
    let home = std::env::var("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."));
    let trash_dir = {
        #[cfg(target_os = "macos")]
        {
            home.join(".Trash")
        }
        #[cfg(not(target_os = "macos"))]
        {
            home.join(".local/share/Trash/files")
        }
    };
    fs::create_dir_all(&trash_dir)
        .map_err(|e| format!("Could not access Trash directory: {e}"))?;
    for p in paths {
        let src = Path::new(p);
        let name = src
            .file_name()
            .ok_or_else(|| format!("Invalid path: {p}"))?;
        let dst = trash_dir.join(name);
        fs::rename(src, &dst).map_err(|e| format!("Could not move “{p}” to Trash: {e}"))?;
    }
    Ok(())
}
