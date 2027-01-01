use super::{MAX_REQUEST, Query, Table, Total};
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

fn handle(file: &File) -> HANDLE {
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

fn root_handle(root: &str) -> Option<File> {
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
    let _ = unsafe { SetThreadPriority(GetCurrentThread(), THREAD_MODE_BACKGROUND_BEGIN) };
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
            #[cfg(test)]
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
        table.page(bytes)?;
        input.Flags &= !QUERY_FILE_LAYOUT_RESTART;
    }
    None
}

// Resolve paths as the caller. The pipe never accepts filesystem paths to open.
pub(crate) fn identify(root: &str, paths: &[String]) -> Option<(u32, Vec<(u64, usize)>)> {
    let serial = volume_serial(root)?;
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
    Some((serial, ids))
}

pub(super) fn access(root: &str, serial: u32) -> Option<impl FnMut(u64) -> bool> {
    let hint = root_handle(root)?;
    if directory(&hint)?.0 != serial {
        return None;
    }
    Some(move |id| {
        let descriptor = FILE_ID_DESCRIPTOR {
            dwSize: size_of::<FILE_ID_DESCRIPTOR>() as u32,
            Type: FileIdType,
            Anonymous: FILE_ID_DESCRIPTOR_0 { FileId: id as i64 },
        };
        let Ok(raw) = (unsafe {
            OpenFileById(
                handle(&hint),
                &descriptor,
                FILE_LIST_DIRECTORY.0 | FILE_READ_ATTRIBUTES.0,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                None,
                FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
            )
        }) else {
            return false;
        };
        let file = unsafe { File::from_raw_handle(raw.0) };
        directory(&file) == Some((serial, id))
    })
}

/// Never authorize a subtree based on access to its top directory alone.
/// If any descendant cannot be listed by this client, omit the entire result.
pub fn serve(client: &File, query: Query, ids: &[u64], serial: u32) -> Vec<Total> {
    struct Revert;
    impl Drop for Revert {
        fn drop(&mut self) {
            if unsafe { RevertToSelf() }.is_err() {
                std::process::abort();
            }
        }
    }
    if unsafe { ImpersonateNamedPipeClient(handle(client)) }.is_err() {
        return vec![];
    }
    let _guard = Revert;
    query.run(ids, serial)
}
