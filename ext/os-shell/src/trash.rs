use std::fs;
use std::path::{Path, PathBuf};

use nsh_core::prelude::*;

const WINDOWS_EPOCH_DIFF_100NS: u64 = 116_444_736_000_000_000;

/// Metadata for a single item currently stored in the system Recycle Bin / Trash.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct TrashItem {
    /// Internal identifier (path to the Recycle Bin metadata file or trashed entry).
    pub id: String,
    /// Original file or folder name before deletion.
    pub name: String,
    /// Full original path where the item lived before deletion.
    pub original_path: String,
    /// Original parent folder path before deletion.
    pub original_dir: String,
    /// Whether the trashed item is a folder.
    pub is_dir: bool,
    /// Item size in bytes.
    pub size: f64,
    /// Deletion timestamp in Unix epoch milliseconds (0 if unavailable).
    pub deleted_ms: f64,
}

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

pub(crate) fn filetime_to_unix_ms(filetime: u64) -> f64 {
    if filetime <= WINDOWS_EPOCH_DIFF_100NS {
        0.0
    } else {
        ((filetime - WINDOWS_EPOCH_DIFF_100NS) / 10_000) as f64
    }
}

/// Parses a Windows Recycle Bin `$I*` binary metadata file into `(original_path, size_bytes, deleted_ms)`.
pub(crate) fn parse_windows_recycle_i_file(bytes: &[u8]) -> Option<(String, u64, f64)> {
    if bytes.len() < 26 {
        return None;
    }
    let version = u64::from_le_bytes(bytes[0..8].try_into().ok()?);
    let size = u64::from_le_bytes(bytes[8..16].try_into().ok()?);
    let filetime = u64::from_le_bytes(bytes[16..24].try_into().ok()?);
    let deleted_ms = filetime_to_unix_ms(filetime);

    let utf16_slice = match version {
        1 => {
            let max_end = bytes.len().min(24 + 520);
            &bytes[24..max_end]
        }
        2 => {
            if bytes.len() < 28 {
                return None;
            }
            let char_len = u32::from_le_bytes(bytes[24..28].try_into().ok()?) as usize;
            let byte_len = char_len.saturating_mul(2);
            let max_end = bytes.len().min(28 + byte_len);
            &bytes[28..max_end]
        }
        _ => return None,
    };

    let mut units = Vec::with_capacity(utf16_slice.len() / 2);
    for chunk in utf16_slice.chunks_exact(2) {
        let code = u16::from_le_bytes([chunk[0], chunk[1]]);
        if code == 0 {
            break;
        }
        units.push(code);
    }
    if units.is_empty() {
        return None;
    }
    let original_path = String::from_utf16_lossy(&units);
    Some((original_path, size, deleted_ms))
}

fn unique_restore_target(original: &Path) -> PathBuf {
    if !original.exists() {
        return original.to_path_buf();
    }
    let parent = original.parent().unwrap_or_else(|| Path::new("."));
    let name = original
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "restored".to_owned());
    let stem = original
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(&name);
    let ext = original.extension().and_then(|e| e.to_str());

    for n in 1u64.. {
        let candidate_name = match ext {
            Some(e) if !e.is_empty() => {
                if n == 1 {
                    format!("{stem} - Restored.{e}")
                } else {
                    format!("{stem} - Restored ({n}).{e}")
                }
            }
            _ => {
                if n == 1 {
                    format!("{name} - Restored")
                } else {
                    format!("{name} - Restored ({n})")
                }
            }
        };
        let candidate = parent.join(candidate_name);
        if !candidate.exists() {
            return candidate;
        }
    }
    unreachable!("exhausted restore candidate names")
}

fn copy_recursive_fallback(src: &Path, dst: &Path) -> Result<(), String> {
    if src.is_dir() {
        fs::create_dir_all(dst).map_err(|e| format!("Could not create directory: {e}"))?;
        let entries = fs::read_dir(src).map_err(|e| e.to_string())?;
        for entry in entries {
            let child = entry.map_err(|e| e.to_string())?;
            copy_recursive_fallback(&child.path(), &dst.join(child.file_name()))?;
        }
        Ok(())
    } else {
        fs::copy(src, dst).map_err(|e| format!("Could not copy file: {e}"))?;
        Ok(())
    }
}

fn move_across_volumes(src: &Path, dst: &Path) -> Result<(), String> {
    match fs::rename(src, dst) {
        Ok(()) => return Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::CrossesDevices => {}
        Err(e) => return Err(format!("Could not move “{}”: {e}", src.display())),
    }
    copy_recursive_fallback(src, dst)?;
    if src.is_dir() {
        fs::remove_dir_all(src).map_err(|e| e.to_string())
    } else {
        fs::remove_file(src).map_err(|e| e.to_string())
    }
}

fn remove_any_path(path: &Path) -> Result<(), String> {
    let meta = match fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(_) => return Ok(()),
    };
    if meta.is_dir() {
        fs::remove_dir_all(path)
            .map_err(|e| format!("Could not permanently delete “{}”: {e}", path.display()))
    } else {
        fs::remove_file(path)
            .map_err(|e| format!("Could not permanently delete “{}”: {e}", path.display()))
    }
}

#[cfg(windows)]
fn current_user_sid() -> Option<String> {
    use std::ffi::c_void;

    const TOKEN_QUERY: u32 = 0x0008;
    const TOKEN_USER_CLASS: u32 = 1;

    #[repr(C)]
    struct TokenUserHeader {
        user_sid: *mut c_void,
        attributes: u32,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetCurrentProcess() -> *mut c_void;
        fn CloseHandle(h_object: *mut c_void) -> i32;
        fn LocalFree(h_mem: *mut c_void) -> *mut c_void;
    }

    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn OpenProcessToken(
            process_handle: *mut c_void,
            desired_access: u32,
            token_handle: *mut *mut c_void,
        ) -> i32;
        fn GetTokenInformation(
            token_handle: *mut c_void,
            token_information_class: u32,
            token_information: *mut c_void,
            token_information_length: u32,
            return_length: *mut u32,
        ) -> i32;
        fn ConvertSidToStringSidW(sid: *mut c_void, string_sid: *mut *mut u16) -> i32;
    }

    let mut token: *mut c_void = std::ptr::null_mut();
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0
        || token.is_null()
    {
        return None;
    }

    let result = (|| -> Option<String> {
        let mut needed: u32 = 0;
        unsafe {
            GetTokenInformation(
                token,
                TOKEN_USER_CLASS,
                std::ptr::null_mut(),
                0,
                &mut needed,
            );
        }
        if needed == 0 {
            return None;
        }
        let mut buf = vec![0u8; needed as usize];
        let ok = unsafe {
            GetTokenInformation(
                token,
                TOKEN_USER_CLASS,
                buf.as_mut_ptr().cast::<c_void>(),
                needed,
                &mut needed,
            )
        };
        if ok == 0 {
            return None;
        }
        let header = unsafe { &*(buf.as_ptr().cast::<TokenUserHeader>()) };
        let _ = header.attributes;
        if header.user_sid.is_null() {
            return None;
        }
        let mut sid_ptr: *mut u16 = std::ptr::null_mut();
        if unsafe { ConvertSidToStringSidW(header.user_sid, &mut sid_ptr) } == 0
            || sid_ptr.is_null()
        {
            return None;
        }
        let mut len = 0usize;
        unsafe {
            while *sid_ptr.add(len) != 0 {
                len += 1;
            }
            let slice = std::slice::from_raw_parts(sid_ptr, len);
            let s = String::from_utf16_lossy(slice);
            LocalFree(sid_ptr.cast::<c_void>());
            Some(s)
        }
    })();

    unsafe {
        CloseHandle(token);
    }
    result
}

#[cfg(windows)]
fn paired_r_path(i_path: &Path) -> Option<PathBuf> {
    let file_name = i_path.file_name()?.to_string_lossy();
    let suffix = file_name.strip_prefix("$I")?;
    Some(i_path.with_file_name(format!("$R{suffix}")))
}

#[cfg(windows)]
pub fn list_trash() -> Result<Vec<TrashItem>, String> {
    let Some(sid) = current_user_sid() else {
        return Ok(Vec::new());
    };
    let mut items = Vec::new();
    for drive in crate::drives::list_drives() {
        let bin_dir = PathBuf::from(&drive.path)
            .join("$Recycle.Bin")
            .join(&sid);
        let Ok(read_dir) = fs::read_dir(&bin_dir) else {
            continue;
        };
        for entry in read_dir.flatten() {
            let i_path = entry.path();
            let Some(fname) = i_path.file_name().map(|s| s.to_string_lossy().into_owned()) else {
                continue;
            };
            if !fname.starts_with("$I") {
                continue;
            }
            let Some(r_path) = paired_r_path(&i_path) else {
                continue;
            };
            let Ok(r_meta) = fs::symlink_metadata(&r_path) else {
                continue;
            };
            let Ok(bytes) = fs::read(&i_path) else {
                continue;
            };
            let Some((original_path, parsed_size, deleted_ms)) = parse_windows_recycle_i_file(&bytes) else {
                continue;
            };
            let orig = Path::new(&original_path);
            let name = orig
                .file_name()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_else(|| original_path.clone());
            let original_dir = orig
                .parent()
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_default();
            let is_dir = r_meta.is_dir();
            let size = if parsed_size > 0 || is_dir {
                parsed_size as f64
            } else {
                r_meta.len() as f64
            };
            items.push(TrashItem {
                id: i_path.to_string_lossy().into_owned(),
                name,
                original_path,
                original_dir,
                is_dir,
                size,
                deleted_ms,
            });
        }
    }
    items.sort_by(|a, b| {
        b.deleted_ms
            .partial_cmp(&a.deleted_ms)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(items)
}

#[cfg(windows)]
pub fn restore_trash_items(ids: Vec<String>) -> Result<u32, String> {
    let mut restored = 0u32;
    for id in ids {
        let i_path = PathBuf::from(&id);
        let Some(r_path) = paired_r_path(&i_path) else {
            continue;
        };
        if !i_path.is_file() || !r_path.exists() {
            continue;
        }
        let bytes = fs::read(&i_path)
            .map_err(|e| format!("Could not read Recycle Bin metadata “{id}”: {e}"))?;
        let Some((original_path, _, _)) = parse_windows_recycle_i_file(&bytes) else {
            return Err(format!("Invalid Recycle Bin metadata “{id}”."));
        };
        let orig = PathBuf::from(&original_path);
        if let Some(parent) = orig.parent()
            && !parent.as_os_str().is_empty()
        {
            fs::create_dir_all(parent).map_err(|e| {
                format!(
                    "Could not create restore folder “{}”: {e}",
                    parent.display()
                )
            })?;
        }
        let target = unique_restore_target(&orig);
        move_across_volumes(&r_path, &target)?;
        let _ = fs::remove_file(&i_path);
        restored += 1;
    }
    Ok(restored)
}

#[cfg(windows)]
pub fn delete_trash_items(ids: Vec<String>) -> Result<u32, String> {
    let mut deleted = 0u32;
    for id in ids {
        let i_path = PathBuf::from(&id);
        let Some(r_path) = paired_r_path(&i_path) else {
            continue;
        };
        let existed = i_path.exists() || r_path.exists();
        remove_any_path(&r_path)?;
        if i_path.exists() {
            fs::remove_file(&i_path)
                .map_err(|e| format!("Could not remove Recycle Bin metadata “{id}”: {e}"))?;
        }
        if existed {
            deleted += 1;
        }
    }
    Ok(deleted)
}

#[cfg(windows)]
pub fn empty_trash() -> Result<(), String> {
    const SHERB_NOCONFIRMATION: u32 = 0x0000_0001;
    const SHERB_NOPROGRESSUI: u32 = 0x0000_0002;
    const SHERB_NOSOUND: u32 = 0x0000_0004;
    const E_UNEXPECTED: i32 = -2_147_418_113;

    #[link(name = "shell32")]
    unsafe extern "system" {
        fn SHEmptyRecycleBinW(
            hwnd: *mut std::ffi::c_void,
            psz_root_path: *const u16,
            dw_flags: u32,
        ) -> i32;
    }

    let hr = unsafe {
        SHEmptyRecycleBinW(
            std::ptr::null_mut(),
            std::ptr::null(),
            SHERB_NOCONFIRMATION | SHERB_NOPROGRESSUI | SHERB_NOSOUND,
        )
    };
    if hr == 0 || hr == E_UNEXPECTED {
        Ok(())
    } else {
        Err(format!("Could not empty Recycle Bin (HRESULT 0x{hr:08X})."))
    }
}

#[cfg(not(windows))]
fn posix_trash_files_dir() -> PathBuf {
    let home = std::env::var("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."));
    #[cfg(target_os = "macos")]
    {
        home.join(".Trash")
    }
    #[cfg(not(target_os = "macos"))]
    {
        home.join(".local/share/Trash/files")
    }
}

#[cfg(not(windows))]
pub fn list_trash() -> Result<Vec<TrashItem>, String> {
    let dir = posix_trash_files_dir();
    let Ok(read_dir) = fs::read_dir(&dir) else {
        return Ok(Vec::new());
    };
    let mut items = Vec::new();
    for entry in read_dir.flatten() {
        let p = entry.path();
        let Ok(meta) = fs::symlink_metadata(&p) else {
            continue;
        };
        let name = entry.file_name().to_string_lossy().into_owned();
        let deleted_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as f64)
            .unwrap_or(0.0);
        items.push(TrashItem {
            id: p.to_string_lossy().into_owned(),
            name,
            original_path: p.to_string_lossy().into_owned(),
            original_dir: dir.to_string_lossy().into_owned(),
            is_dir: meta.is_dir(),
            size: if meta.is_dir() { 0.0 } else { meta.len() as f64 },
            deleted_ms,
        });
    }
    Ok(items)
}

#[cfg(not(windows))]
pub fn restore_trash_items(ids: Vec<String>) -> Result<u32, String> {
    let home = std::env::var("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."));
    let mut restored = 0u32;
    for id in ids {
        let src = PathBuf::from(&id);
        if !src.exists() {
            continue;
        }
        let name = src.file_name().ok_or_else(|| format!("Invalid path: {id}"))?;
        let target = unique_restore_target(&home.join(name));
        move_across_volumes(&src, &target)?;
        restored += 1;
    }
    Ok(restored)
}

#[cfg(not(windows))]
pub fn delete_trash_items(ids: Vec<String>) -> Result<u32, String> {
    let mut deleted = 0u32;
    for id in ids {
        let p = PathBuf::from(&id);
        if p.exists() {
            remove_any_path(&p)?;
            deleted += 1;
        }
    }
    Ok(deleted)
}

#[cfg(not(windows))]
pub fn empty_trash() -> Result<(), String> {
    let dir = posix_trash_files_dir();
    let Ok(read_dir) = fs::read_dir(&dir) else {
        return Ok(());
    };
    for entry in read_dir.flatten() {
        remove_any_path(&entry.path())?;
    }
    Ok(())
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
    let trash_dir = posix_trash_files_dir();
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
