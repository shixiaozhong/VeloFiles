//! Windows volume discovery, NTFS Master File Table (`FSCTL_ENUM_USN_DATA`) enumerator,
//! real-time USN Journal (`FSCTL_READ_USN_JOURNAL`) watcher, and parallel ReFS / exFAT
//! fixed-drive indexer with `ReadDirectoryChangesW` real-time monitoring.

use crate::volume::VolumeIndex;

/// Metadata for a local fixed drive volume (NTFS, ReFS Dev Drive, exFAT, FAT32).
#[derive(Debug, Clone)]
pub struct FixedDrive {
    pub root: String,
    pub is_ntfs: bool,
}

/// Lists all local fixed drives (NTFS, ReFS Dev Drives, exFAT, etc.).
pub fn list_fixed_drives(filter_drives: &[String]) -> Vec<FixedDrive> {
    #[cfg(windows)]
    {
        use windows::Win32::Storage::FileSystem::{
            GetDriveTypeW, GetLogicalDriveStringsW, GetVolumeInformationW,
        };
        use windows::core::PCWSTR;

        const DRIVE_FIXED: u32 = 3;

        let mut buf = vec![0u16; 512];
        let len = unsafe { GetLogicalDriveStringsW(Some(&mut buf)) } as usize;
        if len == 0 {
            return Vec::new();
        }

        let filter_norm: Vec<String> = filter_drives
            .iter()
            .filter_map(|d| d.trim().chars().next())
            .map(|c| c.to_ascii_uppercase().to_string())
            .collect();

        let mut out = Vec::new();
        let mut start = 0usize;
        while start < len {
            let Some(end) = buf[start..len].iter().position(|&c| c == 0) else {
                break;
            };
            if end == 0 {
                break;
            }
            let slice = &buf[start..start + end];
            let root = String::from_utf16_lossy(slice);
            start += end + 1;

            let wide_root: Vec<u16> = slice.iter().copied().chain(std::iter::once(0)).collect();
            let drive_type = unsafe { GetDriveTypeW(PCWSTR(wide_root.as_ptr())) };
            if drive_type != DRIVE_FIXED {
                continue;
            }

            if !filter_norm.is_empty() {
                let letter = root
                    .chars()
                    .next()
                    .map(|c| c.to_ascii_uppercase().to_string())
                    .unwrap_or_default();
                if !filter_norm.contains(&letter) {
                    continue;
                }
            }

            let mut fs_name = [0u16; 32];
            let ok = unsafe {
                GetVolumeInformationW(
                    PCWSTR(wide_root.as_ptr()),
                    None,
                    None,
                    None,
                    None,
                    Some(&mut fs_name),
                )
            }
            .is_ok();
            if !ok {
                continue;
            }
            let fs_end = fs_name
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(fs_name.len());
            let fs_str = String::from_utf16_lossy(&fs_name[..fs_end]);
            let is_ntfs = fs_str.eq_ignore_ascii_case("NTFS");
            out.push(FixedDrive { root, is_ntfs });
        }
        out
    }
    #[cfg(not(windows))]
    {
        let _ = filter_drives;
        Vec::new()
    }
}

/// Scans any local fixed drive: uses direct NTFS MFT enumeration for NTFS drives,
/// and fast multi-threaded directory traversal for ReFS Dev Drives / exFAT / FAT32.
pub fn scan_fixed_volume(drive: &FixedDrive) -> Result<VolumeIndex, String> {
    scan_with_sizes(drive, false)
}
pub fn scan_with_sizes(drive: &FixedDrive, sizes: bool) -> Result<VolumeIndex, String> {
    scan_active(drive, sizes, &|| true)
}

pub(crate) fn scan_active(
    drive: &FixedDrive,
    sizes: bool,
    active: &(dyn Fn() -> bool + Sync),
) -> Result<VolumeIndex, String> {
    if !active() {
        return Err("Index generation cancelled".into());
    }
    #[cfg(windows)]
    if !drive.is_ntfs
        && crate::mft::refs::is_refs(&drive.root)
        && let Some(vol) = crate::mft::refs::scan(&drive.root, sizes, active)
    {
        return Ok(vol);
    }
    #[cfg(not(windows))]
    let _ = sizes;
    if drive.is_ntfs {
        scan_ntfs_volume(&drive.root, active)
    } else {
        scan_non_ntfs_volume(&drive.root, active).ok_or_else(|| "Index generation cancelled".into())
    }
}

pub(crate) fn skip_search_name(name: &str) -> bool {
    name.eq_ignore_ascii_case("$Recycle.Bin")
        || name.eq_ignore_ascii_case("System Volume Information")
        || name.eq_ignore_ascii_case(".git")
}

/// Fast multi-threaded traversal for ReFS Dev Drives, exFAT, and FAT32 volumes.
pub(crate) fn scan_non_ntfs_volume(
    drive_root: &str,
    active: &(dyn Fn() -> bool + Sync),
) -> Option<VolumeIndex> {
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::sync::Mutex;

    use crate::volume::{NTFS_ROOT_FRN, stable_path_frn};

    let mut vol = VolumeIndex::new(drive_root.to_owned());
    let root_path = PathBuf::from(&vol.root);

    use skip_search_name as should_skip;

    // Seed top-level + second-level folders into a shared work queue so repos inside e.g. F:\repos\*
    // fan out across all CPU cores evenly.
    let mut seeds: Vec<(PathBuf, u64)> = Vec::new();
    if let Ok(rd) = fs::read_dir(&root_path) {
        for entry in rd.flatten() {
            if !active() {
                return None;
            }
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_symlink() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.is_empty() || should_skip(&name) {
                continue;
            }
            let is_dir = ft.is_dir();
            let frn = stable_path_frn(NTFS_ROOT_FRN, &name);
            vol.push_bulk(frn, NTFS_ROOT_FRN, &name, is_dir);
            if is_dir {
                let p = entry.path();
                if let Ok(sub_rd) = fs::read_dir(&p) {
                    for sub in sub_rd.flatten() {
                        if !active() {
                            return None;
                        }
                        let Ok(sft) = sub.file_type() else {
                            continue;
                        };
                        if sft.is_symlink() {
                            continue;
                        }
                        let sname = sub.file_name().to_string_lossy().into_owned();
                        if sname.is_empty() || should_skip(&sname) {
                            continue;
                        }
                        let s_is_dir = sft.is_dir();
                        let sfrn = stable_path_frn(frn, &sname);
                        vol.push_bulk(sfrn, frn, &sname, s_is_dir);
                        if s_is_dir {
                            seeds.push((sub.path(), sfrn));
                        }
                    }
                }
            }
        }
    }

    if seeds.is_empty() {
        vol.finalize_scan();
        return Some(vol);
    }

    let queue = Mutex::new(seeds);
    let workers = std::thread::available_parallelism()
        .map(|n| n.get().clamp(2, 8))
        .unwrap_or(4);

    let batches: Vec<Vec<(u64, u64, String, bool)>> = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..workers)
            .map(|_| {
                let q = &queue;
                scope.spawn(move || {
                    let mut local: Vec<(u64, u64, String, bool)> = Vec::with_capacity(8192);
                    loop {
                        let task = {
                            let mut guard = q.lock().unwrap_or_else(|e| e.into_inner());
                            guard.pop()
                        };
                        let Some((start_dir, start_frn)) = task else {
                            break;
                        };
                        if !active() {
                            break;
                        }
                        walk_subtree(&start_dir, start_frn, &mut local, active);
                    }
                    local
                })
            })
            .collect();
        handles.into_iter().filter_map(|h| h.join().ok()).collect()
    });

    fn walk_subtree(
        dir: &Path,
        dir_frn: u64,
        out: &mut Vec<(u64, u64, String, bool)>,
        active: &dyn Fn() -> bool,
    ) {
        let mut stack: Vec<(PathBuf, u64, u32)> = vec![(dir.to_path_buf(), dir_frn, 0)];
        while let Some((cur, parent_frn, depth)) = stack.pop() {
            if !active() {
                return;
            }
            if depth > 24 {
                continue;
            }
            let Ok(rd) = fs::read_dir(&cur) else {
                continue;
            };
            for entry in rd.flatten() {
                let Ok(ft) = entry.file_type() else {
                    continue;
                };
                if ft.is_symlink() {
                    continue;
                }
                let name = entry.file_name().to_string_lossy().into_owned();
                if name.is_empty() || should_skip(&name) {
                    continue;
                }
                let is_dir = ft.is_dir();
                let frn = stable_path_frn(parent_frn, &name);
                out.push((frn, parent_frn, name, is_dir));
                if is_dir && depth < 24 {
                    stack.push((entry.path(), frn, depth + 1));
                }
            }
        }
    }

    if !active() {
        return None;
    }
    let extra: usize = batches.iter().map(|b| b.len()).sum();
    vol.entries.reserve(extra);
    vol.frn_sorted.reserve(extra);
    vol.name_arena.reserve(extra.saturating_mul(20));
    for batch in batches {
        for (frn, parent_frn, name, is_dir) in batch {
            if !active() {
                return None;
            }
            vol.push_bulk(frn, parent_frn, &name, is_dir);
        }
    }
    vol.finalize_scan();

    Some(vol)
}

/// Watches a non-NTFS volume (such as a ReFS Dev Drive) using `ReadDirectoryChangesW`
/// and invokes `on_change(rel_path, is_delete, is_dir)` on live file system mutations.
pub fn watch_non_ntfs_volume<F>(drive_root: &str, should_stop: impl Fn() -> bool, mut on_change: F)
where
    F: FnMut(String, bool, bool),
{
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use std::path::Path;
        use windows::Win32::Foundation::CloseHandle;
        use windows::Win32::Storage::FileSystem::{
            CreateFileW, FILE_ACTION_ADDED, FILE_ACTION_REMOVED, FILE_ACTION_RENAMED_NEW_NAME,
            FILE_ACTION_RENAMED_OLD_NAME, FILE_FLAG_BACKUP_SEMANTICS, FILE_LIST_DIRECTORY,
            FILE_NOTIFY_CHANGE_DIR_NAME, FILE_NOTIFY_CHANGE_FILE_NAME, FILE_NOTIFY_INFORMATION,
            FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
            ReadDirectoryChangesW,
        };
        use windows::core::PCWSTR;

        let wide: Vec<u16> = std::ffi::OsStr::new(drive_root)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let Ok(handle) = (unsafe {
            CreateFileW(
                PCWSTR(wide.as_ptr()),
                FILE_LIST_DIRECTORY.0,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                None,
                OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS
                    | windows::Win32::Storage::FileSystem::FILE_FLAG_OVERLAPPED,
                None,
            )
        }) else {
            return;
        };

        use windows::Win32::Foundation::{WAIT_OBJECT_0, WAIT_TIMEOUT};
        use windows::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};
        use windows::Win32::System::Threading::{CreateEventW, WaitForSingleObject};
        let Ok(event) = (unsafe { CreateEventW(None, true, false, PCWSTR::null()) }) else {
            unsafe {
                let _ = CloseHandle(handle);
            }
            return;
        };
        let mut buf = vec![0u64; 4096]; // 32 KB aligned buffer
        let buf_bytes = (buf.len() * std::mem::size_of::<u64>()) as u32;

        while !should_stop() {
            let mut returned = 0u32;
            let mut ov = OVERLAPPED {
                hEvent: event,
                ..Default::default()
            };
            let ok = unsafe {
                ReadDirectoryChangesW(
                    handle,
                    buf.as_mut_ptr().cast(),
                    buf_bytes,
                    true,
                    FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_DIR_NAME,
                    None,
                    Some(&mut ov),
                    None,
                )
            };
            if ok.is_err() {
                break;
            }
            // A quiet drive may have no changes for hours. Retire the
            // pending operation before releasing its buffer or handle.
            loop {
                let status = unsafe { WaitForSingleObject(event, 500) };
                if status == WAIT_OBJECT_0 {
                    break;
                }
                if status != WAIT_TIMEOUT || should_stop() {
                    let _ = unsafe { CancelIoEx(handle, Some(&ov)) };
                    break;
                }
            }
            let done = unsafe { GetOverlappedResult(handle, &ov, &mut returned, true) };
            if done.is_err() || returned == 0 || should_stop() {
                break;
            }

            let base = buf.as_ptr() as *const u8;
            let mut offset = 0usize;
            while offset < returned as usize {
                let info = unsafe { &*(base.add(offset) as *const FILE_NOTIFY_INFORMATION) };
                let name_len = (info.FileNameLength as usize) / 2;
                let name_ptr = std::ptr::addr_of!(info.FileName) as *const u16;
                let rel = String::from_utf16_lossy(unsafe {
                    std::slice::from_raw_parts(name_ptr, name_len)
                });
                if !rel.is_empty() && !rel.contains("\\.git\\") {
                    match info.Action {
                        FILE_ACTION_REMOVED | FILE_ACTION_RENAMED_OLD_NAME => {
                            on_change(rel, true, false);
                        }
                        FILE_ACTION_ADDED | FILE_ACTION_RENAMED_NEW_NAME => {
                            let full = Path::new(drive_root).join(&rel);
                            let is_dir = full.is_dir();
                            on_change(rel, false, is_dir);
                        }
                        _ => {}
                    }
                }
                if info.NextEntryOffset == 0 {
                    break;
                }
                offset += info.NextEntryOffset as usize;
            }
        }

        unsafe {
            let _ = CloseHandle(event);
            let _ = CloseHandle(handle);
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (drive_root, should_stop, &mut on_change);
    }
}

#[cfg(windows)]
pub(crate) fn journal_info(
    handle: windows::Win32::Foundation::HANDLE,
) -> Option<windows::Win32::System::Ioctl::USN_JOURNAL_DATA_V0> {
    use windows::Win32::System::IO::DeviceIoControl;
    use windows::Win32::System::Ioctl::{FSCTL_QUERY_USN_JOURNAL, USN_JOURNAL_DATA_V0};
    let mut info = USN_JOURNAL_DATA_V0::default();
    let mut returned = 0;
    let len = size_of::<USN_JOURNAL_DATA_V0>() as u32;
    unsafe {
        DeviceIoControl(
            handle,
            FSCTL_QUERY_USN_JOURNAL,
            None,
            0,
            Some(std::ptr::from_mut(&mut info).cast()),
            len,
            Some(&mut returned),
            None,
        )
    }
    .ok()?;
    (returned >= len).then_some(info)
}

/// Enumerates an entire NTFS volume directly from its MFT using `FSCTL_ENUM_USN_DATA`.
///
/// Requires Administrator elevation on Windows.
fn scan_ntfs_volume(drive_root: &str, active: &dyn Fn() -> bool) -> Result<VolumeIndex, String> {
    #[cfg(windows)]
    {
        use std::mem::size_of;
        use std::os::windows::ffi::OsStrExt;
        use windows::Win32::Foundation::ERROR_HANDLE_EOF;
        use windows::Win32::Foundation::{CloseHandle, GENERIC_READ};
        use windows::Win32::Storage::FileSystem::{
            CreateFileW, FILE_ATTRIBUTE_DIRECTORY, FILE_FLAGS_AND_ATTRIBUTES, FILE_SHARE_DELETE,
            FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
        };
        use windows::Win32::System::IO::DeviceIoControl;
        use windows::Win32::System::Ioctl::{FSCTL_ENUM_USN_DATA, MFT_ENUM_DATA_V0, USN_RECORD_V2};
        use windows::core::PCWSTR;

        use crate::volume::{FRN_MASK, NTFS_ROOT_FRN};

        let letter = drive_root
            .trim()
            .chars()
            .next()
            .ok_or_else(|| format!("Invalid drive root: {drive_root}"))?
            .to_ascii_uppercase();
        let dev_path = format!(r"\\.\{letter}:");
        let dev_wide: Vec<u16> = std::ffi::OsStr::new(&dev_path)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();

        let handle = unsafe {
            CreateFileW(
                PCWSTR(dev_wide.as_ptr()),
                GENERIC_READ.0,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                None,
                OPEN_EXISTING,
                FILE_FLAGS_AND_ATTRIBUTES(0),
                None,
            )
        }
        .map_err(|e| format!("Could not open NTFS volume {dev_path} (Admin required): {e}"))?;

        let journal = journal_info(handle);
        let has_journal = journal.is_some();
        let journal = journal.unwrap_or_default();

        let mut vol = VolumeIndex::new(format!("{letter}:\\"));
        vol.dirs.reserve(32_768);
        vol.entries.reserve(262_144);
        vol.dense.reserve(262_144);
        vol.name_arena.reserve(6 * 1024 * 1024);

        if has_journal {
            vol.journal_id = journal.UsnJournalID;
            vol.next_usn = journal.NextUsn;
        }

        let mut med = MFT_ENUM_DATA_V0 {
            StartFileReferenceNumber: 0,
            LowUsn: 0,
            // Include records modified after the checkpoint as well.
            HighUsn: i64::MAX,
        };

        let mut complete = false;
        // 64 KB buffer backed by u64 slice to guarantee 8-byte alignment for USN_RECORD_V2.
        let mut buf_u64 = vec![0u64; 8192];
        let buf_byte_len = (buf_u64.len() * size_of::<u64>()) as u32;

        while active() {
            let mut returned = 0u32;
            let ok = unsafe {
                DeviceIoControl(
                    handle,
                    FSCTL_ENUM_USN_DATA,
                    Some((&med as *const MFT_ENUM_DATA_V0).cast()),
                    size_of::<MFT_ENUM_DATA_V0>() as u32,
                    Some(buf_u64.as_mut_ptr().cast()),
                    buf_byte_len,
                    Some(&mut returned),
                    None,
                )
            };
            if let Err(error) = ok {
                complete = error.code() == ERROR_HANDLE_EOF.to_hresult();
                break;
            }
            if returned <= 8
                || returned > buf_byte_len
                || buf_u64[0] <= med.StartFileReferenceNumber
            {
                break;
            }

            // First 8 bytes hold the next StartFileReferenceNumber cursor.
            med.StartFileReferenceNumber = buf_u64[0];

            let base_ptr = buf_u64.as_ptr() as *const u8;
            let total = returned as usize;
            let mut offset = 8usize;

            while offset + size_of::<USN_RECORD_V2>() <= total {
                let rec = unsafe { &*(base_ptr.add(offset) as *const USN_RECORD_V2) };
                let rec_len = rec.RecordLength as usize;
                if rec.MajorVersion != 2
                    || rec_len < size_of::<USN_RECORD_V2>()
                    || !rec_len.is_multiple_of(8)
                    || offset + rec_len > total
                {
                    break;
                }

                let name_off = offset + rec.FileNameOffset as usize;
                let name_bytes = rec.FileNameLength as usize;
                if !name_off.is_multiple_of(2)
                    || !name_bytes.is_multiple_of(2)
                    || name_off + name_bytes > offset + rec_len
                {
                    break;
                }
                if name_bytes > 0 {
                    let utf16_len = name_bytes / 2;
                    let name_slice = unsafe {
                        std::slice::from_raw_parts(base_ptr.add(name_off) as *const u16, utf16_len)
                    };
                    let name = String::from_utf16_lossy(name_slice);
                    let frn = rec.FileReferenceNumber & FRN_MASK;
                    let parent_frn = rec.ParentFileReferenceNumber & FRN_MASK;
                    let is_dir = (rec.FileAttributes & FILE_ATTRIBUTE_DIRECTORY.0) != 0;

                    if !name.is_empty()
                        && name != "."
                        && name != ".."
                        && !(parent_frn == NTFS_ROOT_FRN && name.starts_with('$'))
                    {
                        vol.push_bulk(frn, parent_frn, &name, is_dir);
                    }
                }

                offset += rec_len;
            }
            if offset != total {
                break;
            }
        }

        unsafe {
            let _ = CloseHandle(handle);
        }

        if !complete {
            return Err(format!("Incomplete MFT enumeration for {drive_root}"));
        }
        vol.finalize_scan();
        Ok(vol)
    }
    #[cfg(not(windows))]
    {
        let _ = drive_root;
        Err("NTFS MFT enumeration is only supported on Windows.".to_owned())
    }
}

#[cfg(windows)]
pub(crate) fn covers(
    current: &windows::Win32::System::Ioctl::USN_JOURNAL_DATA_V0,
    journal: u64,
    from: i64,
) -> bool {
    journal != 0
        && journal == current.UsnJournalID
        && from > 0
        && from >= current.FirstUsn.max(current.LowestValidUsn)
        && from <= current.NextUsn
}

/// Drain NTFS search and size changes, or ReFS size changes, from `vol.next_usn`.
///
/// Returns the number of applied mutations, or None for a failed or partial read.
pub fn poll_usn_updates(vol: &mut VolumeIndex) -> Option<usize> {
    #[cfg(windows)]
    if vol.is_resyncing() {
        vol.progress_resync();
        return (!vol.is_resyncing()).then_some(0);
    }
    if vol.sizes_only && !vol.size_changes.active() {
        return Some(0);
    }
    #[cfg(windows)]
    if vol.refs_serial.is_some() {
        let result = crate::mft::refs::poll(vol);
        if result.is_none() {
            vol.request_resync();
        }
        return result;
    }
    let result = read_updates(vol, None);
    if result.is_none() {
        #[cfg(windows)]
        vol.request_resync();
    }
    #[cfg(windows)]
    if result.is_some() {
        vol.size_changes
            .layout
            .maintain(&vol.root, vol.journal_id, vol.next_usn);
    }
    result
}

// Replay uses a private cursor, never the live search index. The original
// reader enforces the same time-independent batch bound and record format.
#[cfg(windows)]
pub(crate) fn replay_layout_changes(
    root: &str,
    journal: u64,
    from: i64,
    until: i64,
    active: &dyn Fn() -> bool,
) -> Option<std::collections::HashSet<u64>> {
    if from <= 0 || from > until || journal == 0 {
        return None;
    }
    let mut cursor = VolumeIndex::new(root.to_owned());
    cursor.journal_id = journal;
    cursor.next_usn = from;
    let mut replay = LayoutReplay {
        names: false,
        until,
        active,
        dirty: Default::default(),
    };
    read_updates(&mut cursor, Some(&mut replay))?;
    (cursor.next_usn >= until).then_some(replay.dirty)
}

struct LayoutReplay<'a> {
    names: bool,
    until: i64,
    active: &'a dyn Fn() -> bool,
    dirty: std::collections::HashSet<u64>,
}

#[cfg(windows)]
pub(crate) fn catch_up_names(
    vol: &mut VolumeIndex,
    until: i64,
    active: &dyn Fn() -> bool,
) -> Option<usize> {
    if vol.next_usn == until {
        return Some(0);
    }
    let mut request = LayoutReplay {
        until,
        active,
        dirty: Default::default(),
        names: true,
    };
    let applied = read_updates(vol, Some(&mut request))?;
    (vol.next_usn >= until).then_some(applied)
}

fn read_updates(vol: &mut VolumeIndex, mut replay: Option<&mut LayoutReplay<'_>>) -> Option<usize> {
    #[cfg(windows)]
    {
        use std::mem::size_of;
        use std::os::windows::ffi::OsStrExt;
        use windows::Win32::Foundation::{CloseHandle, GENERIC_READ};
        use windows::Win32::Storage::FileSystem::{
            CreateFileW, FILE_ATTRIBUTE_DIRECTORY, FILE_FLAGS_AND_ATTRIBUTES, FILE_SHARE_DELETE,
            FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
        };
        use windows::Win32::System::IO::DeviceIoControl;
        use windows::Win32::System::Ioctl::{
            FSCTL_READ_USN_JOURNAL, READ_USN_JOURNAL_DATA_V0, USN_REASON_CLOSE,
            USN_REASON_DATA_EXTEND, USN_REASON_DATA_OVERWRITE, USN_REASON_DATA_TRUNCATION,
            USN_REASON_FILE_CREATE, USN_REASON_FILE_DELETE, USN_REASON_HARD_LINK_CHANGE,
            USN_REASON_RENAME_NEW_NAME, USN_REASON_RENAME_OLD_NAME,
            USN_REASON_REPARSE_POINT_CHANGE, USN_REASON_SECURITY_CHANGE, USN_RECORD_V2,
        };
        use windows::core::PCWSTR;

        use crate::volume::{FRN_MASK, NTFS_ROOT_FRN};

        if vol.journal_id == 0 {
            return None;
        }
        let letter = vol.root.chars().next()?;
        let dev_path = format!(r"\\.\{}:", letter.to_ascii_uppercase());
        let dev_wide: Vec<u16> = std::ffi::OsStr::new(&dev_path)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();

        let Ok(handle) = (unsafe {
            CreateFileW(
                PCWSTR(dev_wide.as_ptr()),
                GENERIC_READ.0,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                None,
                OPEN_EXISTING,
                FILE_FLAGS_AND_ATTRIBUTES(0),
                None,
            )
        }) else {
            return None;
        };

        if !journal_info(handle).is_some_and(|current| {
            covers(&current, vol.journal_id, vol.next_usn)
                && replay.as_ref().is_none_or(|r| r.until <= current.NextUsn)
        }) {
            unsafe {
                let _ = CloseHandle(handle);
            }
            return None;
        }
        let mut buf_u64 = vec![0u64; 4096];
        let buf_byte_len = (buf_u64.len() * size_of::<u64>()) as u32;
        let mut applied = 0usize;
        let mut caught_up = false;
        let size_mask = USN_REASON_DATA_EXTEND
            | USN_REASON_DATA_TRUNCATION
            | USN_REASON_DATA_OVERWRITE
            | USN_REASON_HARD_LINK_CHANGE
            | USN_REASON_REPARSE_POINT_CHANGE
            | USN_REASON_SECURITY_CHANGE;
        let names = replay.as_ref().is_some_and(|r| r.names);
        let track_sizes = !names && (replay.is_some() || vol.size_changes.active());
        let hint = (vol.sizes_only && track_sizes)
            .then(|| crate::mft::windows::root_handle(&vol.root))
            .flatten();
        let mut parents = std::collections::HashMap::new();

        // Drain up to 64 MiB of USN records per catch-up so large software installs or archive
        // extractions after idle never get truncated mid-journal; exits early as soon as caught up.
        for _ in 0..2048 {
            if replay.as_ref().is_some_and(|r| !(r.active)()) {
                break;
            }
            let read_data = READ_USN_JOURNAL_DATA_V0 {
                StartUsn: vol.next_usn,
                ReasonMask: USN_REASON_FILE_CREATE
                    | USN_REASON_FILE_DELETE
                    | USN_REASON_RENAME_NEW_NAME
                    | USN_REASON_RENAME_OLD_NAME
                    | USN_REASON_CLOSE
                    | if track_sizes {
                        size_mask
                    } else if names {
                        USN_REASON_HARD_LINK_CHANGE
                    } else {
                        0
                    },
                ReturnOnlyOnClose: 0,
                Timeout: 0,
                BytesToWaitFor: 0,
                UsnJournalID: vol.journal_id,
            };

            let mut returned = 0u32;
            let ok = unsafe {
                DeviceIoControl(
                    handle,
                    FSCTL_READ_USN_JOURNAL,
                    Some((&read_data as *const READ_USN_JOURNAL_DATA_V0).cast()),
                    size_of::<READ_USN_JOURNAL_DATA_V0>() as u32,
                    Some(buf_u64.as_mut_ptr().cast()),
                    buf_byte_len,
                    Some(&mut returned),
                    None,
                )
            };
            if ok.is_err() || returned < 8 {
                break;
            }

            let next_usn = buf_u64[0] as i64;
            if next_usn < vol.next_usn || (next_usn == vol.next_usn && returned > 8) {
                break;
            }
            vol.next_usn = next_usn;
            if returned == 8 {
                caught_up = true;
                break;
            }

            let base_ptr = buf_u64.as_ptr() as *const u8;
            let total = returned as usize;
            let mut offset = 8usize;

            while offset + size_of::<USN_RECORD_V2>() <= total {
                let rec = unsafe { &*(base_ptr.add(offset) as *const USN_RECORD_V2) };
                let rec_len = rec.RecordLength as usize;
                if rec.MajorVersion != 2
                    || rec_len < size_of::<USN_RECORD_V2>()
                    || !rec_len.is_multiple_of(8)
                    || offset + rec_len > total
                {
                    break;
                }

                let frn = rec.FileReferenceNumber & FRN_MASK;
                let parent_frn = rec.ParentFileReferenceNumber & FRN_MASK;
                let reason = rec.Reason;
                if names && reason & USN_REASON_HARD_LINK_CHANGE != 0 {
                    break;
                }
                if let Some(r) = replay.as_deref_mut().filter(|r| !r.names) {
                    if reason & USN_REASON_HARD_LINK_CHANGE != 0 {
                        // Other parents of a changed link cannot be inferred.
                        break;
                    }
                    if reason & !USN_REASON_CLOSE != 0 {
                        r.dirty.insert(rec.ParentFileReferenceNumber);
                        if rec.FileAttributes & FILE_ATTRIBUTE_DIRECTORY.0 != 0 {
                            r.dirty.insert(rec.FileReferenceNumber);
                        }
                        if r.dirty.len() > crate::mft::MAX_DIRTY {
                            break;
                        }
                    }
                    offset += rec_len;
                    continue;
                }
                if track_sizes && reason & !USN_REASON_CLOSE != 0 {
                    let is_dir = rec.FileAttributes & FILE_ATTRIBUTE_DIRECTORY.0 != 0;
                    vol.size_changes.layout.invalidate(
                        rec.ParentFileReferenceNumber,
                        is_dir.then_some(rec.FileReferenceNumber),
                    );
                    let start = offset + rec.FileNameOffset as usize;
                    let bytes = rec.FileNameLength as usize;
                    if reason & USN_REASON_HARD_LINK_CHANGE != 0
                        || start + bytes > offset + rec_len
                        || bytes == 0
                        || !start.is_multiple_of(2)
                        || !bytes.is_multiple_of(2)
                    {
                        #[cfg(feature = "service-tests")]
                        eprintln!("Ambiguous or hard-link journal update");
                        vol.size_changes.reset();
                    } else {
                        let dir = is_dir.then(|| {
                            let name = unsafe {
                                std::slice::from_raw_parts(
                                    base_ptr.add(start) as *const u16,
                                    bytes / 2,
                                )
                            };
                            String::from_utf16_lossy(name)
                        });
                        if vol.sizes_only {
                            let id = rec.ParentFileReferenceNumber;
                            let path = if parents.len() < 1024 {
                                parents
                                    .entry(id)
                                    .or_insert_with(|| {
                                        crate::mft::windows::changed_parent(
                                            hint.as_ref()?,
                                            &vol.root,
                                            id,
                                        )
                                    })
                                    .clone()
                            } else {
                                None
                            };
                            match path {
                                Some(path) => vol.record_size_path(path, dir.as_deref(), rec.Usn),
                                None => vol.size_changes.expire_keys(rec.Usn.saturating_add(1)),
                            }
                        } else {
                            vol.record_size_change(parent_frn, dir.as_deref(), rec.Usn);
                        }
                    }
                }

                if vol.sizes_only {
                    offset += rec_len;
                    continue;
                }
                if (reason & USN_REASON_FILE_DELETE) != 0 {
                    vol.remove(frn);
                    applied += 1;
                } else if (reason & (USN_REASON_FILE_CREATE | USN_REASON_RENAME_NEW_NAME)) != 0 {
                    let name_off = offset + rec.FileNameOffset as usize;
                    let name_bytes = rec.FileNameLength as usize;
                    if name_bytes == 0
                        || !name_bytes.is_multiple_of(2)
                        || !name_off.is_multiple_of(2)
                        || name_off + name_bytes > offset + rec_len
                    {
                        break;
                    }
                    if name_bytes > 0 {
                        let utf16_len = name_bytes / 2;
                        let name_slice = unsafe {
                            std::slice::from_raw_parts(
                                base_ptr.add(name_off) as *const u16,
                                utf16_len,
                            )
                        };
                        let name = String::from_utf16_lossy(name_slice);
                        let is_dir = (rec.FileAttributes & FILE_ATTRIBUTE_DIRECTORY.0) != 0;
                        if !name.is_empty()
                            && !(parent_frn == NTFS_ROOT_FRN && name.starts_with('$'))
                        {
                            vol.upsert(frn, parent_frn, name, is_dir);
                            applied += 1;
                        } else if !name.is_empty() {
                            // A rename into the excluded root namespace
                            // must also retire the previous visible name.
                            vol.remove(frn);
                            applied += 1;
                        }
                    }
                }

                offset += rec_len;
            }

            if offset != total {
                break;
            }
            if replay.as_ref().is_some_and(|r| next_usn >= r.until) {
                caught_up = true;
                break;
            }
        }

        unsafe {
            let _ = CloseHandle(handle);
        }

        caught_up.then_some(applied)
    }
    #[cfg(not(windows))]
    {
        let _ = vol;
        None
    }
}

/// Both service and in-process indexes use the same publication boundary.
pub fn load_volumes(
    drives: &[FixedDrive],
    sizes: bool,
    force: bool,
    active: &(dyn Fn() -> bool + Sync),
) -> Vec<Result<VolumeIndex, String>> {
    #[cfg(windows)]
    {
        crate::search_snapshot::load_volumes(drives, sizes, force, active)
    }
    #[cfg(not(windows))]
    {
        let _ = (force, active);
        drives.iter().map(|d| scan_with_sizes(d, sizes)).collect()
    }
}
