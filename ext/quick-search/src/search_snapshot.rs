//! A bounded, encrypted base for a private search-journal replay. No live
//! corpus lock is held during I/O. A missing base never disables search.
use crate::mft::{
    refs,
    snapshot::{atomic_write, cache_dir, protect},
    windows::{handle, root_handle},
};
use crate::{
    ntfs::{self, FixedDrive},
    volume::VolumeIndex,
};
use ::windows::Win32::{
    Storage::FileSystem::{FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT},
    System::Com::CoCreateGuid,
};
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::{
    fs::{File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
};

#[cfg(test)]
#[path = "search_snapshot_tests.rs"]
mod tests;

const MAGIC: &[u8; 8] = b"VFNAME\0\x01";
const BLOCK: usize = 2 * 1024 * 1024;
const MAX_BYTES: u64 = 512 * 1024 * 1024;
const MAX_RECORDS: u32 = 12_000_000;
const DIR: u16 = 1 << 15;

#[derive(Clone, Copy, Debug, PartialEq)]
struct Point {
    ntfs: bool,
    serial: u64,
    journal: u64,
    first: i64,
    next: i64,
}

impl Point {
    fn current(drive: &FixedDrive) -> Option<Self> {
        let root = &drive.root;
        if !drive.is_ntfs && !refs::is_refs(root) {
            return None;
        }
        let (serial, _) = refs::info(&root_handle(root)?)?;
        let volume = OpenOptions::new()
            .read(true)
            .open(format!(r"\\.\{}:", root.get(..1)?))
            .ok()?;
        let j = ntfs::journal_info(handle(&volume))?;
        (j.UsnJournalID != 0 && j.NextUsn > 0).then_some(Self {
            ntfs: drive.is_ntfs,
            serial,
            journal: j.UsnJournalID,
            first: j.FirstUsn.max(j.LowestValidUsn),
            next: j.NextUsn,
        })
    }
    fn path(self) -> Option<PathBuf> {
        let fs = if self.ntfs { "ntfs" } else { "refs" };
        Some(cache_dir("SearchIndex")?.join(format!("{fs}-{:016x}.bin", self.serial)))
    }
    fn covers(self, journal: u64, from: i64) -> bool {
        journal != 0
            && self.journal == journal
            && from > 0
            && from >= self.first
            && from <= self.next
    }
}

// Each DPAPI block binds its position, generation and checkpoint. This
// bounds scratch memory even when the index contains millions of names.
fn write_block(file: &mut File, data: Vec<u8>, written: &mut u64) -> Option<()> {
    let cipher = protect(data, true)?;
    *written += 4 + cipher.len() as u64;
    if *written > MAX_BYTES || cipher.len() > BLOCK + 65536 {
        return None;
    }
    file.write_all(&(cipher.len() as u32).to_le_bytes()).ok()?;
    file.write_all(&cipher).ok()
}
fn save(
    path: &Path,
    v: &VolumeIndex,
    p: Point,
    from: i64,
    active: &dyn Fn() -> bool,
) -> Option<()> {
    if v.live_count == 0 || v.live_count > MAX_RECORDS || !p.covers(v.journal_id, from) {
        return None;
    }
    let generation = unsafe { CoCreateGuid() }.ok()?.to_u128().to_le_bytes();
    atomic_write(path, active, |file| {
        let mut header = Vec::new();
        header.extend_from_slice(MAGIC);
        header.extend_from_slice(&generation);
        header.push(p.ntfs as u8);
        header.extend_from_slice(&p.serial.to_le_bytes());
        header.extend_from_slice(&p.journal.to_le_bytes());
        header.extend_from_slice(&from.to_le_bytes());
        header.extend_from_slice(&v.live_count.to_le_bytes());
        let start_block = |count: u32| {
            let mut data = Vec::with_capacity(BLOCK);
            data.extend_from_slice(&header);
            data.extend_from_slice(&count.to_le_bytes());
            data
        };
        let mut data = start_block(0);
        let mut written = 0;
        let mut count = 0;
        for (id, rec) in v.records() {
            let name = v.record_name(rec).as_bytes();
            if data.len() + 14 + name.len() > BLOCK {
                if !active() {
                    return None;
                }
                write_block(file, data, &mut written)?;
                data = start_block(count);
            }
            data.extend_from_slice(&id.to_le_bytes()[..6]);
            data.extend_from_slice(&rec.parent_frn().to_le_bytes()[..6]);
            let len = rec.name_len() | if rec.is_dir() { DIR } else { 0 };
            data.extend_from_slice(&len.to_le_bytes());
            data.extend_from_slice(name);
            count += 1;
        }
        if count != v.live_count || !active() {
            return None;
        }
        write_block(file, data, &mut written)
    })
}

fn take<const N: usize>(data: &mut &[u8]) -> Option<[u8; N]> {
    let (bytes, tail) = data.split_first_chunk::<N>()?;
    *data = tail;
    Some(*bytes)
}

fn decode_records(v: &mut VolumeIndex, mut data: &[u8], limit: u32) -> Option<()> {
    while !data.is_empty() {
        if v.live_count >= limit {
            return None;
        }
        let mut id = [0; 8];
        id[..6].copy_from_slice(&take::<6>(&mut data)?);
        let mut parent = [0; 8];
        parent[..6].copy_from_slice(&take::<6>(&mut data)?);
        let flags = u16::from_le_bytes(take(&mut data)?);
        let len = (flags & !DIR) as usize;
        if !(1..=4095).contains(&len) {
            return None;
        }
        let (raw, rest) = data.split_at_checked(len)?;
        data = rest;
        let name = std::str::from_utf8(raw).ok()?;
        if name == "." || name == ".." || raw.iter().any(|c| matches!(c, b'\\' | b'/' | 0)) {
            return None;
        }
        v.push_bulk(
            u64::from_le_bytes(id),
            u64::from_le_bytes(parent),
            name,
            flags & DIR != 0,
        );
    }
    Some(())
}

fn load(path: &Path, root: &str, p: Point, active: &dyn Fn() -> bool) -> Option<VolumeIndex> {
    let mut file = OpenOptions::new()
        .read(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
        .open(path)
        .ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file()
        || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0
        || !(1..=MAX_BYTES).contains(&meta.len())
    {
        return None;
    }
    let mut left = meta.len();
    let mut volume = VolumeIndex::new(root.into());
    let mut expected = None;
    let mut count = 0;
    while left > 0 {
        if !active() {
            return None;
        }
        let mut n = [0; 4];
        file.read_exact(&mut n).ok()?;
        let n = u32::from_le_bytes(n) as usize;
        left = left.checked_sub(4 + n as u64)?;
        if !(1..=BLOCK + 65536).contains(&n) {
            return None;
        }
        let mut cipher = vec![0; n];
        file.read_exact(&mut cipher).ok()?;
        let plain = protect(cipher, false)?;
        if plain.len() > BLOCK {
            return None;
        }
        let mut data = plain.as_slice();
        if &take::<8>(&mut data)? != MAGIC {
            return None;
        }
        let generation = take::<16>(&mut data)?;
        if take::<1>(&mut data)?[0] != p.ntfs as u8
            || u64::from_le_bytes(take(&mut data)?) != p.serial
        {
            return None;
        }
        let journal = u64::from_le_bytes(take(&mut data)?);
        let from = i64::from_le_bytes(take(&mut data)?);
        count = u32::from_le_bytes(take(&mut data)?);
        let pos = u32::from_le_bytes(take(&mut data)?);
        if !p.covers(journal, from) {
            crate::diagnostics::record(root, format_args!("usn=gap source=search_snapshot"));
            return None;
        }
        if pos != volume.live_count
            || count == 0
            || count > MAX_RECORDS
            || count as u64 > meta.len() / 15
            || data.is_empty()
        {
            return None;
        }
        let key = (generation, from, count);
        if let Some(first) = expected {
            if key != first {
                return None;
            }
        } else {
            expected = Some(key);
            volume.journal_id = journal;
            volume.next_usn = from;
            volume.refs_serial = (!p.ntfs).then_some(p.serial);
            volume.entries.try_reserve_exact(count as usize).ok()?;
            volume.dense.try_reserve_exact(count as usize).ok()?;
            volume
                .name_arena
                .try_reserve_exact((meta.len() as usize).saturating_sub(14 * count as usize))
                .ok()?;
        }
        decode_records(&mut volume, data, count)?;
    }
    if count != volume.live_count || !active() {
        return None;
    }
    volume.finalize_scan();
    if !volume.unique_ids() {
        return None;
    }
    Some(volume)
}

fn catch_up(v: &mut VolumeIndex, p: Point, active: &dyn Fn() -> bool) -> Option<usize> {
    if !p.covers(v.journal_id, v.next_usn) || !active() {
        return None;
    }
    if p.ntfs {
        ntfs::catch_up_names(v, p.next, active)
    } else {
        refs::catch_up_names(v, p.next, active)
    }
}

/// A replacement must have a replayable checkpoint. Never promote a
/// fallback walk without a journal after losing incremental coverage.
pub(crate) fn rebuild(
    drive: &FixedDrive,
    sizes_only: bool,
    active: &(dyn Fn() -> bool + Sync),
) -> Option<(VolumeIndex, u64)> {
    let start = Point::current(drive)?;
    if sizes_only {
        return Some((size_volume(drive, start), start.serial));
    }
    let mut v = ntfs::scan_active(drive, false, active).ok()?;
    #[cfg(feature = "service-tests")]
    eprintln!("{} scan complete, replaying names", drive.root);
    let now = Point::current(drive).filter(|p| p.serial == start.serial)?;
    catch_up(&mut v, now, active)?;
    if let Some(end) = Point::current(drive).filter(|p| p.serial == start.serial)
        && let Some(path) = end.path().filter(|_| v.unique_ids())
    {
        let _ = save(&path, &v, end, v.next_usn, active);
    }
    Some((v, start.serial))
}

// Include changes between the worker's last replay and publication (in
// particular, ReFS notifications suppressed while the slot was empty).
pub(crate) fn finish_recovery(
    drive: &FixedDrive,
    v: &mut VolumeIndex,
    serial: u64,
    active: &dyn Fn() -> bool,
) -> Option<()> {
    if !active() {
        return None;
    }
    let now = Point::current(drive).filter(|p| p.serial == serial)?;
    if v.sizes_only {
        if !now.covers(v.journal_id, v.next_usn) {
            return None;
        }
        v.next_usn = now.next;
    } else {
        catch_up(v, now, active)?;
    }
    Some(())
}

struct Pending {
    volume: VolumeIndex,
    checkpoint: Option<Point>,
}

#[cfg(feature = "service-tests")]
pub static FAIL_INITIAL_SCAN: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

fn prepare(
    drive: &FixedDrive,
    sizes: bool,
    force: bool,
    active: &(dyn Fn() -> bool + Sync),
) -> Result<Pending, String> {
    #[cfg(feature = "service-tests")]
    if FAIL_INITIAL_SCAN
        .lock()
        .unwrap()
        .take_if(|root| *root == drive.root)
        .is_some()
    {
        return Err("Simulated transient scan failure".into());
    }
    let checkpoint = Point::current(drive);
    let path = checkpoint.and_then(Point::path);
    let mut log = crate::diagnostics::Snapshot::new(&drive.root, "search");
    if force {
        log.outcome = "forced";
    } else if let Some(path) = &path {
        log.reading(path);
    } else if checkpoint.is_some() {
        log.outcome = "cache_unavailable";
    }
    if !force
        && let (Some(point), Some(path)) = (checkpoint, path.as_deref())
        && let Some(mut v) = load(path, &drive.root, point, active)
    {
        log.outcome = "replay_failed";
        let from = v.next_usn;
        if let Some(now) = Point::current(drive).filter(|p| p.serial == point.serial)
            && let Some(applied) = catch_up(&mut v, now, active)
        {
            log.outcome = "restored";
            // Avoid rewriting the full index for short tails, including the
            // journal events caused by the snapshot's own atomic rename.
            if (applied >= 4096 || v.next_usn - from >= 8 * 1024 * 1024)
                && let Some(end) = Point::current(drive).filter(|p| p.serial == point.serial)
            {
                let _ = save(path, &v, end, v.next_usn, active);
            }
            #[cfg(feature = "service-tests")]
            {
                v.restored_search = true;
            }
            return Ok(Pending {
                volume: v,
                checkpoint,
            });
        }
    }
    if !active() {
        log.outcome = "cancelled";
        return Err("Index generation cancelled".into());
    }
    drop(log);
    let v = ntfs::scan_active(drive, sizes, active)?;
    let checkpoint = checkpoint
        .filter(|p| p.covers(v.journal_id, p.next) && v.next_usn >= p.next && v.unique_ids());
    if let (Some(point), Some(path)) = (checkpoint, path)
        && let Some(now) = Point::current(drive).filter(|p| p.serial == point.serial)
    {
        // Replay from before enumeration, including writes racing the scan.
        let _ = save(&path, &v, now, v.next_usn, active);
    }
    Ok(Pending {
        volume: v,
        checkpoint,
    })
}

// Workers can finish seconds apart. Drain the journal again after all joins,
// immediately before publication, without holding the shared corpus lock.
pub(crate) fn load_volumes(
    drives: &[FixedDrive],
    sizes: bool,
    force: bool,
    active: &(dyn Fn() -> bool + Sync),
) -> Vec<Result<VolumeIndex, String>> {
    let prepared: Vec<_> = std::thread::scope(|scope| {
        let threads: Vec<_> = drives
            .iter()
            .map(|drive| {
                scope.spawn(move || {
                    let start = std::time::Instant::now();
                    let result = prepare(drive, sizes, force, active);
                    let outcome = if !active() {
                        "cancelled"
                    } else if result.is_ok() {
                        "prepared"
                    } else {
                        "failed"
                    };
                    crate::diagnostics::record(
                        &drive.root,
                        format_args!(
                            "search={outcome} elapsed_ms={} files={}",
                            start.elapsed().as_millis(),
                            result.as_ref().map_or(0, |p| p.volume.live_count)
                        ),
                    );
                    result
                })
            })
            .collect();
        threads
            .into_iter()
            .map(|t| {
                t.join()
                    .unwrap_or_else(|_| Err("Volume scan worker panicked".into()))
            })
            .collect()
    });
    drives
        .iter()
        .zip(prepared)
        .map(|(drive, pending)| {
            if !active() {
                return Err("Index generation cancelled".into());
            }
            let Pending {
                mut volume,
                checkpoint,
            } = match pending {
                Ok(volume) => volume,
                Err(error) => return retry_initial(drive, false).ok_or(error),
            };
            if let Some(point) = checkpoint {
                let cursor = volume.next_usn;
                let ok = Point::current(drive)
                    .filter(|p| p.serial == point.serial)
                    .and_then(|p| catch_up(&mut volume, p, active))
                    .is_some();
                if !ok {
                    // A second gap during the final replay must not publish
                    // partial results or hold up the other drives.
                    if !active() {
                        return Err("Index generation cancelled".into());
                    }
                    volume.request_resync();
                    return Ok(volume);
                }
                if volume.refs_serial.is_some() && volume.size_changes.active() {
                    // A combined cold walk has an independent size cursor.
                    volume.next_usn = cursor;
                }
            }
            Ok(volume)
        })
        .collect()
}

/// Metadata only. Opening a journal does not enumerate the MFT, walk a
/// ReFS tree, load a name snapshot or construct pinyin and search tables.
pub(crate) fn refresh_cursor(v: &mut VolumeIndex) -> Option<()> {
    let drive = FixedDrive {
        root: v.root.clone(),
        is_ntfs: v.refs_serial.is_none(),
    };
    let point = Point::current(&drive)?;
    v.next_usn = point.next;
    v.journal_id = point.journal;
    v.refs_serial = (!point.ntfs).then_some(point.serial);
    Some(())
}

fn retry_initial(drive: &FixedDrive, sizes_only: bool) -> Option<VolumeIndex> {
    // A failed first scan has no journal cursor yet. Keep the drive in the
    // generation so normal recovery can retry it without rescanning its peers.
    (drive.is_ntfs || refs::is_refs(&drive.root))
        .then(|| VolumeIndex::pending_drive(drive.clone(), sizes_only, true))
}

fn size_volume(drive: &FixedDrive, p: Point) -> VolumeIndex {
    let mut v = VolumeIndex::new(drive.root.clone());
    v.sizes_only = true;
    v.journal_id = p.journal;
    v.next_usn = p.next;
    v.refs_serial = (!p.ntfs).then_some(p.serial);
    v
}

pub fn size_volumes(drives: &[FixedDrive]) -> Vec<VolumeIndex> {
    drives
        .iter()
        .filter_map(|drive| {
            Point::current(drive)
                .map(|p| size_volume(drive, p))
                .or_else(|| retry_initial(drive, true))
        })
        .collect()
}
