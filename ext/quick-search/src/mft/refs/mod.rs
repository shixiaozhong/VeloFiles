//! ReFS sizes use full file IDs. The search name index keeps its existing
//! path-derived keys, so no ReFS ID is truncated into a 48-bit search FRN.
use super::{
    Backend, Directory, HashMap, HashSet, MAX_DIRS, MAX_REQUEST, Query, Shared, Table, VolumeIndex,
    snapshot, windows,
};
use ::windows::Win32::Foundation::ERROR_NO_MORE_FILES;
use ::windows::Win32::Storage::FileSystem::*;
use ::windows::core::PCWSTR;
use std::fs::{File, OpenOptions};
use std::os::windows::io::FromRawHandle;
use std::time::{Duration, Instant};
use windows::{handle, root_handle};

mod journal;
mod search;
mod storage;
pub(crate) use search::{catch_up_names, clear_children};
#[cfg(test)]
mod tests;
pub(crate) use journal::poll;

pub type Id = [u8; 16];
type Node = Directory<Id>;
type Layout = Table<Id, u64>;
type Point = (u64, u64, i64);

pub(crate) fn info(file: &File) -> Option<(u64, Id)> {
    let mut id = FILE_ID_INFO::default();
    unsafe {
        GetFileInformationByHandleEx(
            handle(file),
            FileIdInfo,
            std::ptr::from_mut(&mut id).cast(),
            size_of::<FILE_ID_INFO>() as u32,
        )
    }
    .ok()?;
    (id.FileId.Identifier != [0; 16]).then_some((id.VolumeSerialNumber, id.FileId.Identifier))
}

fn attributes(file: &File) -> Option<BY_HANDLE_FILE_INFORMATION> {
    let mut meta = BY_HANDLE_FILE_INFORMATION::default();
    unsafe { GetFileInformationByHandle(handle(file), &mut meta) }.ok()?;
    Some(meta)
}

fn directory(file: &File) -> Option<(u64, Id)> {
    let attr = attributes(file)?.dwFileAttributes;
    if attr & (FILE_ATTRIBUTE_DIRECTORY.0 | FILE_ATTRIBUTE_REPARSE_POINT.0)
        != FILE_ATTRIBUTE_DIRECTORY.0
    {
        return None;
    }
    info(file)
}

pub(crate) fn is_refs(root: &str) -> bool {
    if root.len() != 3 || !root.as_bytes()[0].is_ascii_alphabetic() || !root.ends_with(":\\") {
        return false;
    }
    let wide: Vec<_> = root.encode_utf16().chain([0]).collect();
    let mut fs = [0u16; 32];
    unsafe { GetVolumeInformationW(PCWSTR(wide.as_ptr()), None, None, None, None, Some(&mut fs)) }
        .is_ok()
        && String::from_utf16_lossy(&fs[..fs.iter().position(|&c| c == 0).unwrap_or(fs.len())])
            .eq_ignore_ascii_case("ReFS")
}

pub fn identify(root: &str, paths: &[String]) -> Option<(u64, Vec<(Id, usize)>)> {
    let (serial, _) = directory(&root_handle(root)?)?;
    let selected = windows::select_paths(root, paths, serial, directory);
    Some((serial, selected))
}

fn by_id(hint: &File, id: Id, access: u32) -> Option<File> {
    let desc = FILE_ID_DESCRIPTOR {
        dwSize: size_of::<FILE_ID_DESCRIPTOR>() as u32,
        Type: ExtendedFileIdType,
        Anonymous: FILE_ID_DESCRIPTOR_0 {
            ExtendedFileId: FILE_ID_128 { Identifier: id },
        },
    };
    let h = unsafe {
        OpenFileById(
            handle(hint),
            &desc,
            access,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            None,
            FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS,
        )
    }
    .ok()?;
    Some(unsafe { File::from_raw_handle(h.0) })
}

fn open_dir(hint: &File, serial: u64, id: Id) -> Option<File> {
    let dir = by_id(hint, id, FILE_LIST_DIRECTORY.0 | FILE_READ_ATTRIBUTES.0)?;
    (directory(&dir) == Some((serial, id))).then_some(dir)
}

pub fn query(volumes: &[VolumeIndex], root: &str) -> Option<Query<Id, u64>> {
    let vol = volumes.iter().find(|v| {
        v.refs_serial.is_some() && v.journal_id != 0 && v.root.eq_ignore_ascii_case(root)
    })?;
    super::make_query(vol, &vol.size_changes.refs)
}

pub fn serve(
    client: &File,
    query: Query<Id, u64>,
    ids: &[Id],
    serial: u64,
    extended: bool,
) -> super::Checked<Id> {
    windows::as_client(client, || {
        query.run_refs(ids, serial, extended, Some(client))
    })
}

impl Query<Id, u64> {
    pub(crate) fn run_refs(
        &self,
        ids: &[Id],
        serial: u64,
        extended: bool,
        client: Option<&File>,
    ) -> super::Checked<Id> {
        if ids.is_empty()
            || ids.len() > MAX_REQUEST
            || self.table.try_read().map_or(true, |t| t.serial != serial)
        {
            return Default::default();
        }
        let Some(hint) = root_handle(&self.root) else {
            return Default::default();
        };
        if directory(&hint).map(|id| id.0) != Some(serial) {
            return Default::default();
        }
        let direct = |part: &[(Id, Vec<Id>)], deadline: Instant| {
            let mut reader = Reader::new(&self.root, serial)?;
            reader.links = Some(HashSet::new());
            let (mut bytes, mut files) = (0u64, 0u32);
            for (id, children) in part {
                let current = reader.direct(*id, &|| Instant::now() < deadline, |_, _, _, _| {})?;
                if current.incomplete
                    || current.children() != children
                    || Instant::now() >= deadline
                {
                    return None;
                }
                bytes = bytes.checked_add(current.bytes)?;
                files = files.checked_add(current.files)?;
            }
            let mut links = self.linked.lock().ok()?;
            let seen = reader.links?;
            if links.len() + seen.difference(&links).count() > super::MAX_DIRTY {
                return None;
            }
            links.extend(seen);
            Some((bytes, files))
        };
        self.checked_with(
            ids,
            extended,
            &|id| open_dir(&hint, serial, id).is_some(),
            Some(&direct),
            client,
        )
    }
}

// The search pass receives entries before the size-specific checks. Hidden
// search exclusions (.git, depth) must never silently reduce a directory total.
struct Reader {
    hint: File,
    serial: u64,
    buffer: Vec<u64>,
    links: Option<HashSet<Id>>,
}
impl Reader {
    fn new(root: &str, serial: u64) -> Option<Self> {
        let hint = root_handle(root)?;
        if directory(&hint)?.0 != serial {
            return None;
        }
        Some(Self {
            hint,
            serial,
            buffer: vec![0; 8192],
            links: None,
        })
    }
    fn direct(
        &mut self,
        id: Id,
        active: &dyn Fn() -> bool,
        mut entry: impl FnMut(Id, &[u16], bool, bool),
    ) -> Option<Node> {
        use std::mem::offset_of;
        let dir = open_dir(&self.hint, self.serial, id)?;
        let mut node = Node {
            present: true,
            ..Default::default()
        };
        let len = self.buffer.len() * 8;
        let mut count = 0usize;
        loop {
            if !active() {
                return None;
            }
            let status = unsafe {
                GetFileInformationByHandleEx(
                    handle(&dir),
                    FileIdExtdDirectoryInfo,
                    self.buffer.as_mut_ptr().cast(),
                    len as u32,
                )
            };
            if let Err(e) = status {
                if e.code() != ERROR_NO_MORE_FILES.to_hresult() {
                    return None;
                }
                node.compact();
                return Some(node);
            }
            let mut pos: usize = 0;
            loop {
                if !pos.is_multiple_of(8) || pos + size_of::<FILE_ID_EXTD_DIR_INFO>() > len {
                    return None;
                }
                let rec = unsafe {
                    &*self
                        .buffer
                        .as_ptr()
                        .add(pos / 8)
                        .cast::<FILE_ID_EXTD_DIR_INFO>()
                };
                let next = rec.NextEntryOffset as usize;
                let n = rec.FileNameLength as usize;
                let offset = pos + offset_of!(FILE_ID_EXTD_DIR_INFO, FileName);
                if n == 0
                    || !n.is_multiple_of(2)
                    || offset + n > len
                    || (next != 0 && (pos + next < offset + n || pos + next > len))
                {
                    return None;
                }
                let name = unsafe {
                    std::slice::from_raw_parts(
                        self.buffer.as_ptr().cast::<u16>().add(offset / 2),
                        n / 2,
                    )
                };
                if name != [46] && name != [46, 46] {
                    count += 1;
                    if count.is_multiple_of(64) && !active() {
                        return None;
                    }
                    let child = rec.FileId.Identifier;
                    let is_dir = rec.FileAttributes & FILE_ATTRIBUTE_DIRECTORY.0 != 0;
                    let reparse = rec.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0;
                    entry(child, name, is_dir, reparse);
                    // Match explorer-fs: omit symlinks and junctions,
                    // never follow their targets. Unknown tags still miss.
                    if reparse && matches!(rec.ReparsePointTag, 0xA000_0003 | 0xA000_000C) {
                        // skip
                    } else if count > 65_536 || reparse || child == [0; 16] || child == id {
                        node.incomplete = true;
                    } else if is_dir {
                        node.add_child(child);
                    } else if !node.incomplete {
                        // ReFS supports hard links. Check their count using a
                        // metadata-only handle. A failed check is never a zero.
                        let meta = by_id(&self.hint, child, FILE_READ_ATTRIBUTES.0)
                            .and_then(|file| attributes(&file));
                        if let Some(meta) = meta
                            && (meta.nNumberOfLinks == 1
                                || (meta.nNumberOfLinks > 1 && self.links.is_some()))
                            && meta.dwFileAttributes
                                & (FILE_ATTRIBUTE_DIRECTORY.0 | FILE_ATTRIBUTE_REPARSE_POINT.0)
                                == 0
                        {
                            if meta.nNumberOfLinks > 1 {
                                self.links.as_mut()?.insert(child);
                            }
                            let size = (u64::from(meta.nFileSizeHigh) << 32)
                                | u64::from(meta.nFileSizeLow);
                            node.bytes = node.bytes.checked_add(size)?;
                            node.files += 1;
                        } else {
                            node.incomplete = true;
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
}

// Enumerate a bounded frontier in parallel. Only the merge thread touches the
// compact search arena. Avoid a second full set of file names or file sizes.
fn walk(
    root: &str,
    serial: u64,
    active: &(dyn Fn() -> bool + Sync),
    mut search: Option<&mut VolumeIndex>,
) -> Option<Layout> {
    use crate::volume::{NTFS_ROOT_FRN, stable_path_frn};
    use rayon::prelude::*;
    let workers = std::thread::available_parallelism().map_or(2, |n| n.get().clamp(2, 8));
    let pool = rayon::ThreadPoolBuilder::new()
        .num_threads(workers)
        .thread_name(|i| format!("refs-enum-{i}"))
        .build()
        .ok()?;
    let mut readers = (0..workers)
        .map(|_| Reader::new(root, serial))
        .collect::<Option<Vec<_>>>()?;
    let root_id = directory(&readers[0].hint)?.1;
    let mut current = vec![(root_id, Some(NTFS_ROOT_FRN))];
    let mut table = Layout {
        serial,
        ..Default::default()
    };
    let mut queued = HashSet::from([root_id]);
    let mut depth = 0;
    while !current.is_empty() {
        let mut next = Vec::new();
        for batch in current.chunks(workers * 16) {
            if !active() {
                return None;
            }
            let names = search.is_some() && depth <= 26;
            let width = batch.len().div_ceil(workers);
            let parts = pool.install(|| {
                readers
                    .par_iter_mut()
                    .zip(batch.par_chunks(width))
                    .map(|(reader, group)| {
                        let mut entries = Vec::new();
                        let mut nodes = Vec::new();
                        let mut children = Vec::new();
                        for &(id, parent) in group {
                            let node = reader.direct(id, active, |child, name, is_dir, reparse| {
                                if reparse {
                                    return;
                                }
                                let key = if let Some(p) = parent.filter(|_| names) {
                                    let name = String::from_utf16_lossy(name);
                                    if crate::ntfs::skip_search_name(&name) {
                                        None
                                    } else {
                                        let frn = stable_path_frn(p, &name);
                                        entries.push((frn, p, name, is_dir));
                                        Some(frn)
                                    }
                                } else {
                                    None
                                };
                                if is_dir {
                                    children.push((child, key));
                                }
                            });
                            nodes.push((id, node));
                        }
                        (entries, nodes, children)
                    })
                    .collect::<Vec<_>>()
            });
            for (entries, nodes, children) in parts {
                if let Some(vol) = search.as_deref_mut() {
                    for (frn, parent, name, is_dir) in entries {
                        vol.push_bulk(frn, parent, &name, is_dir);
                    }
                }
                for (id, node) in nodes {
                    if node.is_none() && id == root_id {
                        return None;
                    }
                    table.dirs.insert(id, node.unwrap_or_default());
                }
                for (child, key) in children {
                    if child == [0; 16] || !queued.insert(child) || queued.len() > MAX_DIRS {
                        return None;
                    }
                    next.push((child, key));
                }
            }
        }
        current = next;
        depth += 1;
    }
    if !active() {
        return None;
    }
    drop(queued);
    table.index()?;
    Some(table)
}
fn volume(root: &str) -> Option<File> {
    if !is_refs(root) {
        return None;
    }
    OpenOptions::new()
        .read(true)
        .open(format!(r"\\.\{}:", &root[..1]))
        .ok()
}

#[cfg(feature = "service-tests")]
pub(super) fn stored_cursor(path: &std::path::Path, point: Point) -> Option<i64> {
    Some(storage::decode(&snapshot::read_snapshot(path)?, point)?.1)
}
fn point(root: &str) -> Option<Point> {
    let v = volume(root)?;
    let j = crate::ntfs::journal_info(handle(&v))?;
    if j.UsnJournalID == 0 || j.NextUsn <= 0 {
        return None;
    }
    Some((directory(&root_handle(root)?)?.0, j.UsnJournalID, j.NextUsn))
}

pub(crate) fn scan(
    root: &str,
    sizes: bool,
    active: &(dyn Fn() -> bool + Sync),
) -> Option<VolumeIndex> {
    let (serial, journal, next) = point(root)?;
    let mut vol = VolumeIndex::new(root.to_owned());
    let mut seed = None;
    if sizes && !storage::exists(serial) {
        let started = Instant::now();
        if let Some(layout) = walk(
            root,
            serial,
            &|| active() && started.elapsed() < Duration::from_secs(120),
            Some(&mut vol),
        ) {
            vol.finalize_scan();
            seed = Some(layout);
        }
    }
    if seed.is_none() {
        vol = crate::ntfs::scan_non_ntfs_volume(root, active)?;
    }
    vol.refs_serial = Some(serial);
    vol.journal_id = journal;
    vol.next_usn = next;
    if let Some(table) = seed {
        let state = &mut vol.size_changes.refs;
        let slot = super::Build::default();
        let _ = slot.set(Some(std::sync::Arc::new(std::sync::RwLock::new(table))));
        state.build = Some(slot);
        state.unsaved = true;
        state.maintain(root, journal, next);
        vol.size_changes.since(journal, next, "");
    }
    Some(vol)
}

impl Backend<u64> for Id {
    fn load(
        root: &str,
        journal: u64,
        next: i64,
        active: &(dyn Fn() -> bool + Sync),
    ) -> Option<Layout> {
        let serial = directory(&root_handle(root)?)?.0;
        let point = (serial, journal, next);
        if let Some(table) = storage::restore(root, point, active) {
            return Some(table);
        }
        let started = Instant::now();
        let table = walk(
            root,
            serial,
            &|| active() && started.elapsed() < Duration::from_secs(120),
            None,
        )?;
        let _ = storage::save(&table, point, active);
        Some(table)
    }

    fn refresh(
        root: &str,
        serial: u64,
        ids: &HashSet<Id>,
        active: &dyn Fn() -> bool,
    ) -> Option<HashMap<Id, Node>> {
        let mut reader = Reader::new(root, serial)?;
        let start = Instant::now();
        let running = || active() && start.elapsed() < Duration::from_secs(60);
        let mut links = 0;
        let mut changes = HashMap::with_capacity(ids.len());
        for &id in ids {
            if !running() {
                return None;
            }
            let d = reader
                .direct(id, &running, |_, _, _, _| {})
                .unwrap_or_default();
            links += d.children().len();
            if links > MAX_DIRS {
                return None;
            }
            changes.insert(id, d);
        }
        running().then_some(changes)
    }
    fn save(
        table: &Shared<Id, u64>,
        journal: u64,
        next: i64,
        active: &dyn Fn() -> bool,
    ) -> Option<()> {
        storage::checkpoint(table, journal, next, active)
    }
}
