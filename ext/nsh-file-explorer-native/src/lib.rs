//! Native file system module for NSH File Explorer.
//!
//! Exports [`FileSystem`] to TSX under `nsh-file-explorer-native`.

use std::fs;
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::time::UNIX_EPOCH;

use nsh_core::prelude::*;

/// Exports the file system native module to TSX.
#[native_module("nsh-file-explorer-native")]
fn native(registry: &mut Registry) {
    registry.module::<FileSystem>();
}

/// High-level category of a file system entry, used for icons and type labels.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum FileKind {
    /// A directory.
    Folder,
    /// An image file (png, jpg, svg, webp, ...).
    Image,
    /// A source code or config file (rs, ts, tsx, json, toml, ...).
    Code,
    /// A document or text file (md, txt, pdf, docx, ...).
    Document,
    /// A compressed archive (zip, tar, gz, 7z, rar, ...).
    Archive,
    /// An audio file (mp3, wav, flac, ...).
    Audio,
    /// A video file (mp4, mkv, mov, ...).
    Video,
    /// An executable or binary (exe, msi, dll, sh, ...).
    Executable,
    /// Any other file.
    File,
}

/// A single entry (file or folder) inside a directory.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct FileEntry {
    /// Display file name.
    pub name: String,
    /// Full canonical or normalized path.
    pub path: String,
    /// Whether this entry is a directory.
    pub is_dir: bool,
    /// Whether this entry is hidden (dotfile or Windows hidden attribute).
    pub is_hidden: bool,
    /// File size in bytes (0 for directories).
    pub size: f64,
    /// Last modified time in Unix epoch milliseconds (0 if unavailable).
    pub modified_ms: f64,
    /// Lowercase file extension without leading dot, empty for folders or extensionless files.
    pub extension: String,
    /// Semantic category for icon and type display.
    pub kind: FileKind,
}

/// Result of listing a directory.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct DirListing {
    /// Normalized path of the listed directory.
    pub path: String,
    /// Entries inside the directory.
    pub entries: Vec<FileEntry>,
}

/// A clickable segment of a breadcrumb path.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct PathSegment {
    /// Label displayed in the breadcrumb bar.
    pub label: String,
    /// Full path navigated to when this segment is clicked.
    pub path: String,
}

/// A pinned quick-access location shown in the sidebar.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct QuickAccessItem {
    /// Stable identifier (e.g. `"home"`, `"desktop"`, `"documents"`).
    pub id: String,
    /// Display name.
    pub label: String,
    /// Absolute directory path.
    pub path: String,
}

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

/// Text preview returned for inspecting a file in the details pane.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct TextPreview {
    /// Preview text content (empty when binary).
    pub content: String,
    /// Whether the file was truncated to the requested byte limit.
    pub truncated: bool,
    /// Whether the file appears to contain binary data.
    pub is_binary: bool,
    /// Total file size in bytes.
    pub total_bytes: f64,
}

/// Native file system operations for NSH File Explorer.
#[module]
pub struct FileSystem;

#[module]
impl FileSystem {
    /// Returns the user's home directory path, falling back to the current directory.
    pub fn home_dir() -> String {
        resolve_home_dir().to_string_lossy().into_owned()
    }

    /// Returns the current working directory path.
    pub fn current_dir() -> String {
        std::env::current_dir()
            .unwrap_or_else(|_| resolve_home_dir())
            .to_string_lossy()
            .into_owned()
    }

    /// Returns standard quick-access folders that exist on this machine.
    pub fn quick_access() -> Vec<QuickAccessItem> {
        let home = resolve_home_dir();
        let mut items = Vec::new();
        items.push(QuickAccessItem {
            id: "home".to_owned(),
            label: "Home".to_owned(),
            path: home.to_string_lossy().into_owned(),
        });

        let candidates = [
            ("desktop", "Desktop", "Desktop"),
            ("downloads", "Downloads", "Downloads"),
            ("documents", "Documents", "Documents"),
            ("pictures", "Pictures", "Pictures"),
            ("music", "Music", "Music"),
            ("videos", "Videos", "Videos"),
        ];
        for (id, label, sub) in candidates {
            let p = home.join(sub);
            if p.is_dir() {
                items.push(QuickAccessItem {
                    id: id.to_owned(),
                    label: label.to_owned(),
                    path: p.to_string_lossy().into_owned(),
                });
            }
        }
        items
    }

    /// Lists mounted drives / root volumes with capacity and free space.
    pub fn drives() -> Vec<DriveInfo> {
        list_drives()
    }

    /// Lists all files and folders inside `path`.
    pub async fn list_dir(path: String, show_hidden: bool) -> Result<DirListing, String> {
        let target = PathBuf::from(&path);
        let read_dir = fs::read_dir(&target)
            .map_err(|e| format!("Could not open \"{}\": {}", path, e))?;

        let mut entries = Vec::new();
        for item in read_dir.flatten() {
            let entry_path = item.path();
            let name = item.file_name().to_string_lossy().into_owned();
            let meta = item.metadata().ok();
            let is_dir = meta.as_ref().map(|m| m.is_dir()).unwrap_or(false);
            let is_hidden = is_entry_hidden(&name, meta.as_ref());

            if !show_hidden && is_hidden {
                continue;
            }

            let size = if is_dir {
                0.0
            } else {
                meta.as_ref().map(|m| m.len() as f64).unwrap_or(0.0)
            };

            let modified_ms = meta
                .as_ref()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as f64)
                .unwrap_or(0.0);

            let extension = if is_dir {
                String::new()
            } else {
                entry_path
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.to_ascii_lowercase())
                    .unwrap_or_default()
            };

            let kind = classify_kind(is_dir, &extension);

            entries.push(FileEntry {
                name,
                path: entry_path.to_string_lossy().into_owned(),
                is_dir,
                is_hidden,
                size,
                modified_ms,
                extension,
                kind,
            });
        }

        let normalized = normalize_path(&target);
        Ok(DirListing {
            path: normalized,
            entries,
        })
    }

    /// Reads up to `max_bytes` of a file for quick text preview in the details pane.
    pub async fn read_text_preview(path: String, max_bytes: u32) -> Result<TextPreview, String> {
        use std::io::Read;

        let target = PathBuf::from(&path);
        let meta = fs::metadata(&target).map_err(|e| format!("Cannot read file: {e}"))?;
        if meta.is_dir() {
            return Err("Path is a directory".to_owned());
        }
        let total_bytes = meta.len() as f64;
        let limit = (max_bytes as usize).clamp(256, 128 * 1024);

        let mut file = fs::File::open(&target).map_err(|e| format!("Cannot open file: {e}"))?;
        let mut buf = vec![0u8; limit + 1];
        let n = file.read(&mut buf).map_err(|e| format!("Read failed: {e}"))?;
        let truncated = n > limit;
        let slice = &buf[..n.min(limit)];

        // Detect binary content by checking for NUL bytes.
        if slice.contains(&0) {
            return Ok(TextPreview {
                content: String::new(),
                truncated: false,
                is_binary: true,
                total_bytes,
            });
        }

        let content = String::from_utf8_lossy(slice).into_owned();
        Ok(TextPreview {
            content,
            truncated,
            is_binary: false,
            total_bytes,
        })
    }

    /// Returns the parent directory of `path`, or `null` when at a filesystem root.
    pub fn parent_dir(path: String) -> Option<String> {
        let p = Path::new(&path);
        p.parent()
            .filter(|parent| !parent.as_os_str().is_empty())
            .map(|parent| parent.to_string_lossy().into_owned())
    }

    /// Splits `path` into clickable breadcrumb segments.
    pub fn path_segments(path: String) -> Vec<PathSegment> {
        split_path_segments(&path)
    }

    /// Creates a new folder named `name` inside `parent`, returning its full path.
    pub fn create_dir(parent: String, name: String) -> Result<String, String> {
        let trimmed = name.trim();
        validate_entry_name(trimmed)?;
        let target = Path::new(&parent).join(trimmed);
        if target.exists() {
            return Err(format!("“{trimmed}” already exists."));
        }
        fs::create_dir(&target).map_err(|e| format!("Could not create folder: {e}"))?;
        Ok(target.to_string_lossy().into_owned())
    }

    /// Creates a new empty file named `name` inside `parent`, returning its full path.
    pub fn create_file(parent: String, name: String) -> Result<String, String> {
        let trimmed = name.trim();
        validate_entry_name(trimmed)?;
        let target = Path::new(&parent).join(trimmed);
        if target.exists() {
            return Err(format!("“{trimmed}” already exists."));
        }
        fs::File::create(&target).map_err(|e| format!("Could not create file: {e}"))?;
        Ok(target.to_string_lossy().into_owned())
    }

    /// Renames `path` to `new_name` in the same parent directory, returning the new path.
    pub fn rename_entry(path: String, new_name: String) -> Result<String, String> {
        let trimmed = new_name.trim();
        validate_entry_name(trimmed)?;
        let src = Path::new(&path);
        let parent = src
            .parent()
            .ok_or_else(|| "Cannot rename a root directory.".to_owned())?;
        let dst = parent.join(trimmed);
        if dst == src {
            return Ok(path);
        }
        if dst.exists() {
            return Err(format!("“{trimmed}” already exists."));
        }
        fs::rename(src, &dst).map_err(|e| format!("Could not rename: {e}"))?;
        Ok(dst.to_string_lossy().into_owned())
    }

    /// Moves all files and folders in `paths` to the system Recycle Bin / Trash, returning the count moved.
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

    /// Permanently deletes all files and folders in `paths`, returning the count removed.
    pub fn delete_entries(paths: Vec<String>) -> Result<u32, String> {
        let mut count = 0u32;
        for p in paths {
            let target = Path::new(&p);
            if !target.exists() {
                continue;
            }
            if target.is_dir() {
                fs::remove_dir_all(target)
                    .map_err(|e| format!("Could not delete “{p}”: {e}"))?;
            } else {
                fs::remove_file(target)
                    .map_err(|e| format!("Could not delete “{p}”: {e}"))?;
            }
            count += 1;
        }
        Ok(count)
    }

    /// Copies each path in `sources` into `dest_dir`, resolving name collisions automatically.
    pub fn copy_entries(sources: Vec<String>, dest_dir: String) -> Result<u32, String> {
        let dest = Path::new(&dest_dir);
        if !dest.is_dir() {
            return Err(format!("Destination “{dest_dir}” is not a directory."));
        }
        let mut count = 0u32;
        for src_str in sources {
            let src = Path::new(&src_str);
            if !src.exists() {
                continue;
            }
            let file_name = src
                .file_name()
                .ok_or_else(|| format!("Invalid source path: {src_str}"))?;
            let dst = unique_destination(dest, &file_name.to_string_lossy());
            copy_recursive(src, &dst)?;
            count += 1;
        }
        Ok(count)
    }

    /// Moves each path in `sources` into `dest_dir`.
    pub fn move_entries(sources: Vec<String>, dest_dir: String) -> Result<u32, String> {
        let dest = Path::new(&dest_dir);
        if !dest.is_dir() {
            return Err(format!("Destination “{dest_dir}” is not a directory."));
        }
        let mut count = 0u32;
        for src_str in sources {
            let src = Path::new(&src_str);
            if !src.exists() {
                continue;
            }
            let file_name = src
                .file_name()
                .ok_or_else(|| format!("Invalid source path: {src_str}"))?;
            let dst = unique_destination(dest, &file_name.to_string_lossy());
            if fs::rename(src, &dst).is_err() {
                // Cross-device fallback: copy then remove.
                copy_recursive(src, &dst)?;
                if src.is_dir() {
                    fs::remove_dir_all(src)
                        .map_err(|e| format!("Could not remove source “{src_str}”: {e}"))?;
                } else {
                    fs::remove_file(src)
                        .map_err(|e| format!("Could not remove source “{src_str}”: {e}"))?;
                }
            }
            count += 1;
        }
        Ok(count)
    }

    /// Opens `path` with the operating system's default application.
    pub fn open_external(path: String) -> Result<(), String> {
        #[cfg(target_os = "windows")]
        {
            Command::new("cmd")
                .args(["/C", "start", "", &path])
                .spawn()
                .map_err(|e| format!("Could not open “{path}”: {e}"))?;
            Ok(())
        }
        #[cfg(target_os = "macos")]
        {
            Command::new("open")
                .arg(&path)
                .spawn()
                .map_err(|e| format!("Could not open “{path}”: {e}"))?;
            Ok(())
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            Command::new("xdg-open")
                .arg(&path)
                .spawn()
                .map_err(|e| format!("Could not open “{path}”: {e}"))?;
            Ok(())
        }
    }
}

fn resolve_home_dir() -> PathBuf {
    #[cfg(windows)]
    {
        if let Ok(profile) = std::env::var("USERPROFILE") {
            return PathBuf::from(profile);
        }
    }
    if let Ok(home) = std::env::var("HOME") {
        return PathBuf::from(home);
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

fn normalize_path(path: &Path) -> String {
    let s = path.to_string_lossy().into_owned();
    if s.len() > 3 && (s.ends_with('\\') || s.ends_with('/')) {
        s.trim_end_matches(['\\', '/']).to_owned()
    } else {
        s
    }
}

fn validate_entry_name(name: &str) -> Result<(), String> {
    if name.is_empty() {
        return Err("Name cannot be empty.".to_owned());
    }
    if name == "." || name == ".." {
        return Err("Invalid name.".to_owned());
    }
    if name.contains(['/', '\\', '\0']) {
        return Err("Name cannot contain path separators.".to_owned());
    }
    Ok(())
}

fn is_entry_hidden(name: &str, meta: Option<&fs::Metadata>) -> bool {
    if name.starts_with('.') {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
        if let Some(m) = meta {
            if m.file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0 {
                return true;
            }
        }
    }
    let _ = meta;
    false
}

fn classify_kind(is_dir: bool, ext: &str) -> FileKind {
    if is_dir {
        return FileKind::Folder;
    }
    match ext {
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "bmp" | "ico" | "heic" | "avif" => {
            FileKind::Image
        }
        "rs" | "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" | "py" | "go" | "c" | "cc" | "cpp"
        | "h" | "hpp" | "java" | "cs" | "swift" | "kt" | "rb" | "php" | "json" | "toml"
        | "yaml" | "yml" | "xml" | "html" | "css" | "scss" | "sql" | "sh" | "ps1" | "bat"
        | "cmd" | "lock" | "ini" | "cfg" => FileKind::Code,
        "md" | "txt" | "pdf" | "doc" | "docx" | "rtf" | "odt" | "xls" | "xlsx" | "csv" | "ppt"
        | "pptx" | "log" => FileKind::Document,
        "zip" | "tar" | "gz" | "tgz" | "bz2" | "xz" | "7z" | "rar" | "zst" => FileKind::Archive,
        "mp3" | "wav" | "flac" | "aac" | "m4a" | "ogg" | "opus" => FileKind::Audio,
        "mp4" | "mkv" | "mov" | "avi" | "webm" | "wmv" | "m4v" => FileKind::Video,
        "exe" | "msi" | "dll" | "so" | "dylib" | "app" | "bin" | "deb" | "rpm" => {
            FileKind::Executable
        }
        _ => FileKind::File,
    }
}

fn split_path_segments(path: &str) -> Vec<PathSegment> {
    let p = Path::new(path);
    let mut segments = Vec::new();
    let mut current = PathBuf::new();

    for comp in p.components() {
        match comp {
            Component::Prefix(prefix) => {
                current.push(prefix.as_os_str());
            }
            Component::RootDir => {
                current.push(comp.as_os_str());
                let full = current.to_string_lossy().into_owned();
                let label = full.trim_end_matches(['\\', '/']).to_owned();
                let display = if label.is_empty() { "/".to_owned() } else { label };
                segments.push(PathSegment {
                    label: display,
                    path: full,
                });
            }
            Component::Normal(part) => {
                current.push(part);
                segments.push(PathSegment {
                    label: part.to_string_lossy().into_owned(),
                    path: current.to_string_lossy().into_owned(),
                });
            }
            Component::CurDir | Component::ParentDir => {}
        }
    }

    if segments.is_empty() && !path.is_empty() {
        segments.push(PathSegment {
            label: path.to_owned(),
            path: path.to_owned(),
        });
    }
    segments
}

fn unique_destination(dest_dir: &Path, name: &str) -> PathBuf {
    let initial = dest_dir.join(name);
    if !initial.exists() {
        return initial;
    }
    let path = Path::new(name);
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(name);
    let ext = path.extension().and_then(|e| e.to_str());

    for n in 1..1000 {
        let candidate_name = match ext {
            Some(e) if !e.is_empty() => {
                if n == 1 {
                    format!("{stem} - Copy.{e}")
                } else {
                    format!("{stem} - Copy ({n}).{e}")
                }
            }
            _ => {
                if n == 1 {
                    format!("{name} - Copy")
                } else {
                    format!("{name} - Copy ({n})")
                }
            }
        };
        let candidate = dest_dir.join(candidate_name);
        if !candidate.exists() {
            return candidate;
        }
    }
    dest_dir.join(format!("{name}_copy"))
}

fn copy_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    if src.is_dir() {
        fs::create_dir_all(dst).map_err(|e| format!("Could not create directory: {e}"))?;
        let entries = fs::read_dir(src).map_err(|e| format!("Could not read directory: {e}"))?;
        for entry in entries.flatten() {
            let child_src = entry.path();
            let child_dst = dst.join(entry.file_name());
            copy_recursive(&child_src, &child_dst)?;
        }
    } else {
        fs::copy(src, dst).map_err(|e| format!("Could not copy file: {e}"))?;
    }
    Ok(())
}

fn format_double_null_utf16(paths: &[String]) -> Vec<u16> {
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

    // SHFileOperationW requires normalized backslashes and absolute paths.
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
    let trash_dir = {
        let home = resolve_home_dir();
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
        let dst = unique_destination(&trash_dir, &name.to_string_lossy());
        if fs::rename(src, &dst).is_err() {
            copy_recursive(src, &dst)?;
            if src.is_dir() {
                fs::remove_dir_all(src)
                    .map_err(|e| format!("Could not remove “{p}”: {e}"))?;
            } else {
                fs::remove_file(src).map_err(|e| format!("Could not remove “{p}”: {e}"))?;
            }
        }
    }
    Ok(())
}

#[cfg(windows)]
fn list_drives() -> Vec<DriveInfo> {
    #[link(name = "kernel32")]
    unsafe extern "system" {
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

    let mut drives = Vec::new();
    for letter in b'A'..=b'Z' {
        let root = format!("{}:\\", letter as char);
        if !Path::new(&root).exists() {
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
fn list_drives() -> Vec<DriveInfo> {
    vec![DriveInfo {
        label: "Root".to_owned(),
        path: "/".to_owned(),
        total_bytes: 0.0,
        free_bytes: 0.0,
    }]
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(tag: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("nsh_fe_test_{tag}_{stamp}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn crud_and_copy_move_work() {
        let root = make_temp_dir("crud");
        let root_str = root.to_string_lossy().into_owned();

        let sub = FileSystem::create_dir(root_str.clone(), "docs".into()).unwrap();
        assert!(Path::new(&sub).is_dir());

        let file = FileSystem::create_file(root_str.clone(), "notes.md".into()).unwrap();
        fs::write(&file, "hello explorer").unwrap();

        let renamed = FileSystem::rename_entry(file, "readme.md".into()).unwrap();
        assert!(Path::new(&renamed).is_file());

        let copied = FileSystem::copy_entries(vec![renamed.clone()], sub.clone()).unwrap();
        assert_eq!(copied, 1);
        assert!(Path::new(&sub).join("readme.md").is_file());

        // Second copy creates a unique "- Copy" name.
        let copied_again = FileSystem::copy_entries(vec![renamed.clone()], sub.clone()).unwrap();
        assert_eq!(copied_again, 1);
        assert!(Path::new(&sub).join("readme - Copy.md").is_file());

        let moved = FileSystem::move_entries(vec![renamed], sub.clone()).unwrap();
        assert_eq!(moved, 1);

        let removed = FileSystem::delete_entries(vec![root_str]).unwrap();
        assert_eq!(removed, 1);
        assert!(!root.exists());
    }

    #[test]
    fn path_segments_splits_cleanly() {
        #[cfg(windows)]
        {
            let segs = split_path_segments(r"F:\repos\nsh-file-explorer");
            assert_eq!(segs.len(), 3);
            assert_eq!(segs[0].label, "F:");
            assert_eq!(segs[0].path, r"F:\");
            assert_eq!(segs[1].label, "repos");
            assert_eq!(segs[2].label, "nsh-file-explorer");
        }
        #[cfg(not(windows))]
        {
            let segs = split_path_segments("/usr/local/bin");
            assert_eq!(segs.len(), 4);
            assert_eq!(segs[0].label, "/");
            assert_eq!(segs[3].label, "bin");
        }
    }

    #[test]
    fn classifies_common_extensions() {
        assert_eq!(classify_kind(true, ""), FileKind::Folder);
        assert_eq!(classify_kind(false, "rs"), FileKind::Code);
        assert_eq!(classify_kind(false, "png"), FileKind::Image);
        assert_eq!(classify_kind(false, "zip"), FileKind::Archive);
        assert_eq!(classify_kind(false, "unknown"), FileKind::File);
    }

    #[test]
    fn formats_double_null_utf16_for_shell_op() {
        let buf = format_double_null_utf16(&["C:\\a".to_owned(), "C:\\b".to_owned()]);
        assert_eq!(buf[buf.len() - 1], 0);
        assert_eq!(buf[buf.len() - 2], 0);
        assert_eq!(
            FileSystem::trash_entries(vec!["Z:\\definitely_nonexistent_nsh_file".to_owned()]).unwrap(),
            0
        );
    }
}
