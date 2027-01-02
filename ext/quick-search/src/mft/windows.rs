use super::{MAX_REQUEST, Query, Table};
use std::fs::{File, OpenOptions};
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle};
use windows::Win32::Foundation::{ERROR_HANDLE_EOF, HANDLE};
use windows::Win32::Security::RevertToSelf;
use windows::Win32::Storage::FileSystem::*;
use windows::Win32::System::IO::DeviceIoControl;
use windows::Win32::System::Ioctl::{
    FSCTL_QUERY_FILE_LAYOUT, QUERY_FILE_LAYOUT_INCLUDE_NAMES, QUERY_FILE_LAYOUT_INCLUDE_STREAMS,
    QUERY_FILE_LAYOUT_INCLUDE_STREAMS_WITH_NO_CLUSTERS_ALLOCATED, QUERY_FILE_LAYOUT_INPUT,
    QUERY_FILE_LAYOUT_RESTART,
};
use windows::Win32::System::Pipes::ImpersonateNamedPipeClient;
use windows::Win32::System::Threading::{
    GetCurrentThread, SetThreadPriority, THREAD_MODE_BACKGROUND_BEGIN,
};

pub(crate) fn handle(file: &File) -> HANDLE {
    HANDLE(file.as_raw_handle())
}

fn directory(file: &File) -> Option<(u32, u64)> {
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    unsafe { GetFileInformationByHandle(handle(file), &mut info) }.ok()?;
    if info.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY.0 | FILE_ATTRIBUTE_REPARSE_POINT.0)
        != FILE_ATTRIBUTE_DIRECTORY.0
    {
        return None;
    }
    Some((
        info.dwVolumeSerialNumber,
        (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow),
    ))
}

pub(crate) fn root_handle(root: &str) -> Option<File> {
    if root.len() != 3 || !root.as_bytes()[0].is_ascii_alphabetic() || !root.ends_with(":\\") {
        return None;
    }
    OpenOptions::new()
        .access_mode(0)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS.0)
        .open(root)
        .ok()
}

pub(super) fn volume_serial(root: &str) -> Option<u32> {
    Some(directory(&root_handle(root)?)?.0)
}

pub(super) fn read_layout(root: &str, active: impl Fn() -> bool) -> Option<Table> {
    // Dedicated thread, no search lock. The system supplies decoded records,
    // including resident streams, without reading raw sectors or file contents.
    background();
    let serial = volume_serial(root)?;
    let volume = OpenOptions::new()
        .read(true)
        .open(format!(r"\\.\{}:", &root[..1]))
        .ok()?;
    let mut input = QUERY_FILE_LAYOUT_INPUT {
        Flags: QUERY_FILE_LAYOUT_RESTART
            | QUERY_FILE_LAYOUT_INCLUDE_NAMES
            | QUERY_FILE_LAYOUT_INCLUDE_STREAMS
            | QUERY_FILE_LAYOUT_INCLUDE_STREAMS_WITH_NO_CLUSTERS_ALLOCATED,
        ..Default::default()
    };
    let mut table = Table {
        serial,
        ..Default::default()
    };
    let mut buffer = vec![0u64; 128 * 1024];
    let started = std::time::Instant::now();
    while active() && started.elapsed() < std::time::Duration::from_secs(120) {
        let mut used = 0;
        let status = unsafe {
            DeviceIoControl(
                handle(&volume),
                FSCTL_QUERY_FILE_LAYOUT,
                Some(std::ptr::from_ref(&input).cast()),
                size_of::<QUERY_FILE_LAYOUT_INPUT>() as u32,
                Some(buffer.as_mut_ptr().cast()),
                (buffer.len() * 8) as u32,
                Some(&mut used),
                None,
            )
        };
        if let Err(e) = status {
            #[cfg(any(test, feature = "service-tests"))]
            if e.code() != ERROR_HANDLE_EOF.to_hresult() {
                eprintln!("Layout read failed with {:?}", e.code());
            }
            return (e.code() == ERROR_HANDLE_EOF.to_hresult() && !table.dirs.is_empty())
                .then_some(table);
        }
        if used as usize > buffer.len() * 8 {
            return None;
        }
        let bytes =
            unsafe { std::slice::from_raw_parts(buffer.as_ptr().cast::<u8>(), used as usize) };
        #[cfg(feature = "service-tests")]
        if table.page(bytes).is_none() {
            eprintln!("Invalid layout page after {} directories", table.dirs.len());
            return None;
        }
        #[cfg(not(feature = "service-tests"))]
        table.page(bytes)?;
        input.Flags &= !QUERY_FILE_LAYOUT_RESTART;
    }
    None
}

// Resolve paths as the caller. The pipe never accepts filesystem paths to open.
pub(crate) fn identify(root: &str, paths: &[String]) -> Option<(u32, Vec<(u64, usize)>)> {
    let serial = volume_serial(root)?;
    Some((serial, select_paths(root, paths, serial, directory)))
}
pub(super) fn select_paths<S: Eq, I>(
    root: &str,
    paths: &[String],
    serial: S,
    directory: impl Fn(&File) -> Option<(S, I)>,
) -> Vec<(I, usize)> {
    let mut ids = vec![];
    for (i, path) in paths.iter().take(MAX_REQUEST).enumerate() {
        if !path
            .get(..root.len())
            .is_some_and(|p| p.eq_ignore_ascii_case(root))
        {
            continue;
        }
        let Ok(file) = OpenOptions::new()
            .access_mode(FILE_LIST_DIRECTORY.0 | FILE_READ_ATTRIBUTES.0)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS.0 | FILE_FLAG_OPEN_REPARSE_POINT.0)
            .open(path)
        else {
            continue;
        };
        if let Some((drive, id)) = directory(&file)
            && serial == drive
            && let Ok(real) = std::fs::canonicalize(path)
            && real
                .to_str()
                .and_then(|s| s.strip_prefix(r"\\?\"))
                .is_some_and(|s| s.eq_ignore_ascii_case(path))
        {
            ids.push((id, i));
        }
    }
    ids
}

pub(super) fn background() {
    let _ = unsafe { SetThreadPriority(GetCurrentThread(), THREAD_MODE_BACKGROUND_BEGIN) };
}

fn by_id(hint: &File, id: u64, access: u32) -> Option<File> {
    let descriptor = FILE_ID_DESCRIPTOR {
        dwSize: size_of::<FILE_ID_DESCRIPTOR>() as u32,
        Type: FileIdType,
        Anonymous: FILE_ID_DESCRIPTOR_0 { FileId: id as i64 },
    };
    let raw = unsafe {
        OpenFileById(
            handle(hint),
            &descriptor,
            access,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            None,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
        )
    }
    .ok()?;
    Some(unsafe { File::from_raw_handle(raw.0) })
}

fn list_by_id(hint: &File, serial: u32, id: u64) -> Option<File> {
    let file = by_id(hint, id, FILE_LIST_DIRECTORY.0 | FILE_READ_ATTRIBUTES.0)?;
    (directory(&file) == Some((serial, id))).then_some(file)
}

/// Size-only sessions do not retain a directory-name index. Resolve a
/// changed parent once per journal drain using its full sequence number.
pub(crate) fn changed_parent(hint: &File, root: &str, id: u64) -> Option<String> {
    let file = by_id(hint, id, FILE_READ_ATTRIBUTES.0)?;
    if directory(&file)?.1 != id {
        return None;
    }
    let mut buf = [0u16; 1024];
    let n = unsafe { GetFinalPathNameByHandleW(handle(&file), &mut buf, FILE_NAME_NORMALIZED) }
        as usize;
    if n == 0 || n >= buf.len() {
        return None;
    }
    let path = String::from_utf16(&buf[..n]).ok()?;
    let path = path.strip_prefix(r"\\?\")?;
    path.get(..root.len())?
        .eq_ignore_ascii_case(root)
        .then(|| path.to_owned())
}

pub(super) fn access(root: &str, serial: u32) -> Option<impl Fn(u64) -> bool + Sync> {
    let hint = root_handle(root)?;
    if directory(&hint)?.0 != serial {
        return None;
    }
    Some(move |id| list_by_id(&hint, serial, id).is_some())
}

// Only enumerate the direct entries. Opening the file for attributes catches
// hard links and stale directory-entry lengths without reading file data.
fn direct(
    hint: &File,
    serial: u32,
    id: u64,
    buf: &mut [u64],
    active: &dyn Fn() -> bool,
) -> Option<super::Directory> {
    use std::mem::offset_of;
    use windows::Win32::Foundation::ERROR_NO_MORE_FILES;
    let dir = list_by_id(hint, serial, id)?;
    let mut result = super::Directory {
        present: true,
        ..Default::default()
    };
    let mut count = 0;
    loop {
        if !active() {
            return None;
        }
        let len = std::mem::size_of_val(buf);
        let status = unsafe {
            GetFileInformationByHandleEx(
                handle(&dir),
                FileIdBothDirectoryInfo,
                buf.as_mut_ptr().cast(),
                len as u32,
            )
        };
        if let Err(err) = status {
            if err.code() != ERROR_NO_MORE_FILES.to_hresult() {
                return None;
            }
            result.compact();
            return Some(result);
        }
        let mut pos = 0;
        loop {
            if pos + size_of::<FILE_ID_BOTH_DIR_INFO>() > len || !pos.is_multiple_of(8) {
                return None;
            }
            let info = unsafe { &*buf.as_ptr().add(pos / 8).cast::<FILE_ID_BOTH_DIR_INFO>() };
            let next = info.NextEntryOffset as usize;
            let n = info.FileNameLength as usize;
            let end = pos + offset_of!(FILE_ID_BOTH_DIR_INFO, FileName) + n;
            if n == 0
                || !n.is_multiple_of(2)
                || end > len
                || (next != 0 && (pos + next < end || pos + next > len))
            {
                return None;
            }
            let dot = info.FileName[0] == 46
                && (n == 2
                    || (n == 4 && unsafe { *buf.as_ptr().cast::<u16>().add((end - 2) / 2) } == 46));
            if !dot {
                count += 1;
                if count > 65536 {
                    return None;
                }
                let child = info.FileId as u64;
                if child == 0 || child == id {
                    return None;
                }
                let is_reparse = info.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0;
                if info.FileAttributes & FILE_ATTRIBUTE_DIRECTORY.0 != 0 {
                    // Preserve normal directory links even when a sibling entry is a
                    // reparse point; mark this directory incomplete like initial MFT load.
                    if is_reparse {
                        result.incomplete = true;
                    }
                    result.add_child(child);
                } else if is_reparse {
                    result.incomplete = true;
                } else {
                    let exact = by_id(hint, child, FILE_READ_ATTRIBUTES.0).and_then(|file| {
                        let mut meta = BY_HANDLE_FILE_INFORMATION::default();
                        unsafe { GetFileInformationByHandle(handle(&file), &mut meta) }.ok()?;
                        let actual =
                            (u64::from(meta.nFileIndexHigh) << 32) | u64::from(meta.nFileIndexLow);
                        if actual != child
                            || meta.dwVolumeSerialNumber != serial
                            || meta.nNumberOfLinks != 1
                            || meta.dwFileAttributes
                                & (FILE_ATTRIBUTE_DIRECTORY.0 | FILE_ATTRIBUTE_REPARSE_POINT.0)
                                != 0
                        {
                            return None;
                        }
                        Some((u64::from(meta.nFileSizeHigh) << 32) | u64::from(meta.nFileSizeLow))
                    });
                    match exact.and_then(|bytes| {
                        Some((
                            result.bytes.checked_add(bytes)?,
                            result.files.checked_add(1)?,
                        ))
                    }) {
                        Some((bytes, files)) => {
                            result.bytes = bytes;
                            result.files = files;
                        }
                        None => result.incomplete = true,
                    }
                }
            }
            if next == 0 {
                break;
            }
            pos += next;
        }
    }
}

pub(super) fn refresh(
    root: &str,
    serial: u32,
    ids: &std::collections::HashSet<u64>,
    active: &dyn Fn() -> bool,
) -> Option<std::collections::HashMap<u64, super::Directory>> {
    let hint = root_handle(root)?;
    if directory(&hint)?.0 != serial {
        return None;
    }
    let mut buf = vec![0u64; 8192];
    let mut updates = std::collections::HashMap::with_capacity(ids.len());
    let mut links = 0;
    let start = std::time::Instant::now();
    let running = || active() && start.elapsed() < std::time::Duration::from_secs(60);
    for &id in ids {
        if !running() {
            return None;
        }
        // An unreadable or deleted directory never becomes a zero-byte hit.
        let node = direct(&hint, serial, id, &mut buf, &running).unwrap_or_default();
        links += node.children().len();
        if links > super::MAX_DIRS {
            return None;
        }
        updates.insert(id, node);
    }
    running().then_some(updates)
}

/// Never authorize a subtree based on access to its top directory alone.
/// If any descendant cannot be listed by this client, omit the entire result.
pub fn serve(
    client: &File,
    query: Query,
    ids: &[u64],
    serial: u32,
    extended: bool,
) -> super::Checked<u64> {
    as_client(client, || query.check(ids, serial, extended, Some(client)))
}

// Use a dedicated pool so an impersonated worker can never execute
// unrelated search/indexing work. A pipe identity is thread-local, so every
// worker must impersonate the client itself and fail closed on error.
pub(super) fn checked_chunks<T: Sync>(
    items: &[T],
    chunk: usize,
    client: Option<&File>,
    run: impl Fn(&[T]) -> Option<(u64, u32)> + Sync,
) -> Option<(u64, u32)> {
    use rayon::prelude::*;
    use std::sync::OnceLock;
    static POOL: OnceLock<Option<rayon::ThreadPool>> = OnceLock::new();
    if items.len() <= chunk {
        return run(items);
    }
    let pool = POOL
        .get_or_init(|| {
            rayon::ThreadPoolBuilder::new()
                .num_threads(
                    std::thread::available_parallelism().map_or(2, |n| n.get().clamp(2, 8)),
                )
                .thread_name(|n| format!("size-check-{n}"))
                .build()
                .ok()
        })
        .as_ref()?;
    pool.install(|| {
        items
            .par_chunks(chunk)
            .map(|part| match client {
                Some(pipe) => as_client(pipe, || run(part)),
                None => run(part),
            })
            .try_reduce(
                || (0u64, 0u32),
                |(a, b), (c, d)| Some((a.checked_add(c)?, b.checked_add(d)?)),
            )
    })
}

pub fn as_client<T: Default>(client: &File, run: impl FnOnce() -> T) -> T {
    struct Revert;
    impl Drop for Revert {
        fn drop(&mut self) {
            if unsafe { RevertToSelf() }.is_err() {
                std::process::abort();
            }
        }
    }
    if unsafe { ImpersonateNamedPipeClient(handle(client)) }.is_err() {
        return Default::default();
    }
    let _guard = Revert;
    run()
}
