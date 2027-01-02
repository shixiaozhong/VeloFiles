//! A snapshot is a base for USN replay, never an authoritative answer on its own.
//! Capture the cursor before each enumeration or refresh batch. Any write
//! racing that batch remains replayable across an interrupted checkpoint.
use super::{Directory, MAX_DIRS, Table, windows};
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use ::windows::Win32::Foundation::{HLOCAL, LocalFree};
use ::windows::Win32::Security::Cryptography::{
    CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
};
use ::windows::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT,
};
use ::windows::Win32::System::Com::CoTaskMemFree;
use ::windows::Win32::UI::Shell::{FOLDERID_LocalAppData, KF_FLAG_DEFAULT, SHGetKnownFolderPath};
use ::windows::core::PCWSTR;

#[cfg(test)]
#[path = "snapshot_tests.rs"]
mod tests;

const MAGIC: &[u8; 8] = b"VFSIZE\0\x01";
const MAX_BYTES: usize = 32 + MAX_DIRS * 32;
const MAX_FILE: usize = 48 + MAX_DIRS * 48 + 64 * 1024;
const PRESENT: u32 = 1 << 31;
const INCOMPLETE: u32 = 1 << 30;

#[derive(Clone, Copy)]
struct Checkpoint {
    serial: u32,
    journal: u64,
    next: i64,
}

fn encode(table: &Table, point: Checkpoint) -> Option<Vec<u8>> {
    if table.serial != point.serial
        || table.dirs.is_empty()
        || table.dirs.len() > MAX_DIRS
        || point.journal == 0
        || point.next <= 0
    {
        return None;
    }
    let mut out = Vec::with_capacity(32 + table.dirs.len() * 32);
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&point.serial.to_le_bytes());
    out.extend_from_slice(&point.journal.to_le_bytes());
    out.extend_from_slice(&point.next.to_le_bytes());
    out.extend_from_slice(&(table.dirs.len() as u32).to_le_bytes());
    for (&id, node) in &table.dirs {
        let mut flags = node.children().len() as u32;
        if node.present {
            flags |= PRESENT;
        }
        if node.incomplete {
            flags |= INCOMPLETE;
        }
        out.extend_from_slice(&id.to_le_bytes());
        out.extend_from_slice(&node.bytes.to_le_bytes());
        out.extend_from_slice(&node.files.to_le_bytes());
        out.extend_from_slice(&flags.to_le_bytes());
        for child in node.children() {
            out.extend_from_slice(&child.to_le_bytes());
        }
    }
    (out.len() <= MAX_BYTES).then_some(out)
}

pub(super) fn take<const N: usize>(bytes: &mut &[u8]) -> Option<[u8; N]> {
    let (head, tail) = bytes.split_at_checked(N)?;
    *bytes = tail;
    head.try_into().ok()
}

fn decode(mut bytes: &[u8], point: Checkpoint) -> Option<(Table, i64)> {
    if bytes.len() > MAX_BYTES
        || &take::<8>(&mut bytes)? != MAGIC
        || u32::from_le_bytes(take(&mut bytes)?) != point.serial
        || u64::from_le_bytes(take(&mut bytes)?) != point.journal
    {
        return None;
    }
    let from = i64::from_le_bytes(take(&mut bytes)?);
    let count = u32::from_le_bytes(take(&mut bytes)?) as usize;
    if from <= 0
        || from > point.next
        || point.journal == 0
        || count == 0
        || count > MAX_DIRS
        || count > bytes.len() / 24
    {
        return None;
    }
    let mut dirs = HashMap::with_capacity(count);
    let mut remaining_links = count;
    for _ in 0..count {
        let id = u64::from_le_bytes(take(&mut bytes)?);
        let size = u64::from_le_bytes(take(&mut bytes)?);
        let files = u32::from_le_bytes(take(&mut bytes)?);
        let flags = u32::from_le_bytes(take(&mut bytes)?);
        let n = (flags & !(PRESENT | INCOMPLETE)) as usize;
        remaining_links = remaining_links.checked_sub(n)?;
        if n > bytes.len() / 8 {
            return None;
        }
        let mut children = Vec::with_capacity(n);
        for _ in 0..n {
            children.push(u64::from_le_bytes(take(&mut bytes)?));
        }
        if dirs
            .insert(
                id,
                Directory {
                    bytes: size,
                    files,
                    present: flags & PRESENT != 0,
                    incomplete: flags & INCOMPLETE != 0,
                    ..Directory::with_children(children)
                },
            )
            .is_some()
        {
            return None;
        }
    }
    if !bytes.is_empty() {
        return None;
    }
    Some((
        Table {
            dirs,
            serial: point.serial,
        },
        from,
    ))
}

// The service (LocalSystem) and an elevated UI use separate profiles and
// DPAPI identities. No client-provided path or volume label enters the name.
fn location(serial: u32) -> Option<PathBuf> {
    directory().map(|dir| dir.join(format!("{serial:08x}.bin")))
}
pub(super) fn directory() -> Option<PathBuf> {
    cache_dir("FolderSizes")
}
pub(crate) fn cache_dir(component: &str) -> Option<PathBuf> {
    #[cfg(feature = "service-tests")]
    if let Some(dir) = super::fixtures::FIXTURE_DIR.get() {
        if component == "SearchIndex"
            && let Some(other) = super::fixtures::SEARCH_FIXTURE_DIR.get()
        {
            return Some(other.clone());
        }
        return Some(dir.clone());
    }
    let raw =
        unsafe { SHGetKnownFolderPath(&FOLDERID_LocalAppData, KF_FLAG_DEFAULT, None) }.ok()?;
    let path = unsafe { raw.to_string() }.ok();
    unsafe { CoTaskMemFree(Some(raw.0.cast())) };
    let mut dir = PathBuf::from(path?);
    for component in ["VeloFiles", component] {
        dir.push(component);
        if let Err(e) = fs::create_dir(&dir)
            && e.kind() != std::io::ErrorKind::AlreadyExists
        {
            return None;
        }
        let meta = fs::symlink_metadata(&dir).ok()?;
        if !meta.is_dir() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
            return None;
        }
    }
    Some(dir)
}

pub(crate) fn protect(mut data: Vec<u8>, encrypt: bool) -> Option<Vec<u8>> {
    let input = CRYPT_INTEGER_BLOB {
        cbData: data.len().try_into().ok()?,
        pbData: data.as_mut_ptr(),
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    unsafe {
        if encrypt {
            CryptProtectData(
                &input,
                PCWSTR::null(),
                None,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                None,
                None,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        }
    }
    .ok()?;
    if output.pbData.is_null() {
        return None;
    }
    let len = output.cbData as usize;
    let bytes = (len > 0 && len <= MAX_FILE)
        .then(|| unsafe { std::slice::from_raw_parts(output.pbData, len).to_vec() });
    unsafe {
        let _ = LocalFree(HLOCAL(output.pbData.cast()));
    }
    bytes
}

fn load(path: &Path, point: Checkpoint) -> Option<(Table, i64)> {
    decode(&read_snapshot(path)?, point)
}
pub(super) fn read_snapshot(path: &Path) -> Option<Vec<u8>> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
        .open(path)
        .ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file()
        || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0
        || meta.len() > MAX_FILE as u64
        || meta.len() == 0
    {
        return None;
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    file.take(MAX_FILE as u64 + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() != meta.len() as usize {
        return None;
    }
    protect(bytes, false)
}

fn save(path: &Path, table: &Table, point: Checkpoint, active: &dyn Fn() -> bool) -> Option<()> {
    write_snapshot(path, encode(table, point)?, active)
}

// Only serialize a table after the entire batch has been installed. Release
// the read lock before DPAPI and disk I/O. Failed writes leave the old cursor.
pub(super) fn checkpoint(
    table: &super::Shared,
    journal: u64,
    next: i64,
    active: &dyn Fn() -> bool,
) -> Option<()> {
    let (serial, data) = {
        let reader = table.read().ok()?;
        let serial = reader.serial;
        (
            serial,
            encode(
                &reader,
                Checkpoint {
                    serial,
                    journal,
                    next,
                },
            )?,
        )
    };
    let path = location(serial)?;
    write_snapshot(&path, data, active)
}

pub(super) fn write_snapshot(path: &Path, data: Vec<u8>, active: &dyn Fn() -> bool) -> Option<()> {
    let bytes = protect(data, true)?;
    atomic_write(path, active, |file| file.write_all(&bytes).ok())
}

pub(crate) fn atomic_write(
    path: &Path,
    active: &dyn Fn() -> bool,
    write: impl FnOnce(&mut File) -> Option<()>,
) -> Option<()> {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let publish = &crate::index_cache::PUBLISH;
    let generation = *publish.lock().unwrap_or_else(|e| e.into_inner());
    if !active() {
        return None;
    }
    let tmp = path.with_extension(format!(
        "{}.{}.tmp",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    let mut file = File::create_new(&tmp).ok()?;
    let written = write(&mut file).is_some() && file.sync_all().is_ok();
    drop(file);
    let guard = publish.lock().unwrap_or_else(|e| e.into_inner());
    if *guard == generation && written && active() && fs::rename(&tmp, path).is_ok() {
        return Some(());
    }
    let _ = fs::remove_file(tmp);
    None
}

#[cfg(feature = "service-tests")]
pub(super) fn stored_cursor(path: &Path, serial: u32, journal: u64, next: i64) -> Option<i64> {
    Some(
        load(
            path,
            Checkpoint {
                serial,
                journal,
                next,
            },
        )?
        .1,
    )
}

fn restore(path: &Path, point: Checkpoint, root: &str, active: &dyn Fn() -> bool) -> Option<Table> {
    let mut log = crate::diagnostics::Snapshot::new(root, "ntfs_sizes");
    log.reading(path);
    let (mut table, from) = load(path, point)?;
    log.outcome = "replay_failed";
    let dirty = crate::ntfs::replay_layout_changes(root, point.journal, from, point.next, active)?;
    table.index()?;
    if !dirty.is_empty()
        && table.replace(windows::refresh(root, point.serial, &dirty, active)?)?
        && active()
    {
        // Commit the replayed state too, even if the volume stays idle.
        let _ = save(path, &table, point, active);
    }
    log.outcome = "restored";
    Some(table)
}

pub(super) fn load_or_build(
    root: &str,
    journal: u64,
    next: i64,
    active: impl Fn() -> bool,
) -> Option<Table> {
    let point = Checkpoint {
        serial: windows::volume_serial(root)?,
        journal,
        next,
    };
    let path = location(point.serial);
    load_at(root, point, path.as_deref(), &active)
}

fn load_at(
    root: &str,
    point: Checkpoint,
    path: Option<&Path>,
    active: &dyn Fn() -> bool,
) -> Option<Table> {
    if !active() {
        return None;
    }
    if let Some(path) = path
        && let Some(table) = restore(path, point, root, active)
    {
        #[cfg(feature = "service-tests")]
        super::fixtures::RESTORED.fetch_add(1, Ordering::Relaxed);
        return Some(table);
    }
    if !active() {
        return None;
    }
    let mut table = windows::read_layout(root, active)?;
    #[cfg(feature = "service-tests")]
    eprintln!(
        "Layout read completed with {} directories",
        table.dirs.len()
    );
    table.index()?;
    if table.serial != point.serial {
        return None;
    }
    if let Some(path) = path
        && active()
    {
        // Cache failures must not disable the working in-memory index.
        let _ = save(path, &table, point, active);
    }
    Some(table)
}
