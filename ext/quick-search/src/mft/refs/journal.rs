//! The ReFS cursor tracks size changes. Search keeps its own path watcher.
//! The offline reader never modifies the live cursor.
use super::*;
use crate::mft::MAX_DIRTY;
use ::windows::Win32::System::{IO::DeviceIoControl, Ioctl::*};

#[derive(Default)]
struct Changes {
    dirty: HashSet<Id>,
    names: Option<search::Delta>,
    files: HashSet<Id>,
    // Resolve once per parent and cap work inside the live index lock.
    parents: HashMap<(Id, Option<String>), i64>,
    reset: bool,
}

fn field<const N: usize>(record: &[u8], at: usize) -> Option<[u8; N]> {
    record.get(at..at + N)?.try_into().ok()
}

impl Changes {
    fn page(&mut self, mut data: &[u8], live: bool) -> Option<()> {
        while !data.is_empty() {
            let len = u32::from_le_bytes(field(data, 0)?) as usize;
            #[cfg(feature = "service-tests")]
            if len < 80
                || !len.is_multiple_of(8)
                || u16::from_le_bytes(field(data, 4)?) != 3
                || len > data.len()
            {
                eprintln!(
                    "Unexpected record len={len} version={} remaining={}",
                    u16::from_le_bytes(field(data, 4)?),
                    data.len()
                );
            }
            if len < 80 || !len.is_multiple_of(8) || u16::from_le_bytes(field(data, 4)?) != 3 {
                return None;
            }
            let (r, rest) = data.split_at_checked(len)?;
            data = rest;
            let id: Id = field(r, 8)?;
            let parent: Id = field(r, 24)?;
            let usn = i64::from_le_bytes(field(r, 40)?);
            let reason = u32::from_le_bytes(field(r, 56)?);
            let attrs = u32::from_le_bytes(field(r, 68)?);
            let name_len = u16::from_le_bytes(field(r, 72)?) as usize;
            let start = u16::from_le_bytes(field(r, 74)?) as usize;
            if start < 76
                || !start.is_multiple_of(2)
                || !name_len.is_multiple_of(2)
                || start + name_len > len
            {
                #[cfg(feature = "service-tests")]
                eprintln!(
                    "Invalid name bounds offset={start} count={name_len} record={len} reason={reason:x}"
                );
                return None;
            }
            if reason & !USN_REASON_CLOSE == 0 {
                continue;
            }
            if let Some(delta) = &mut self.names {
                if reason
                    & (USN_REASON_FILE_CREATE
                        | USN_REASON_FILE_DELETE
                        | USN_REASON_RENAME_OLD_NAME
                        | USN_REASON_RENAME_NEW_NAME
                        | USN_REASON_REPARSE_POINT_CHANGE
                        | USN_REASON_HARD_LINK_CHANGE)
                    == 0
                {
                    continue;
                }
                if id == [0; 16] || parent == [0; 16] || reason & USN_REASON_HARD_LINK_CHANGE != 0 {
                    return None;
                }
                delta.parents.insert(parent);
                if attrs & FILE_ATTRIBUTE_DIRECTORY.0 != 0 {
                    if reason & USN_REASON_FILE_DELETE != 0 {
                        delta.removed.insert(id);
                    } else if reason
                        & (USN_REASON_FILE_CREATE
                            | USN_REASON_RENAME_NEW_NAME
                            | USN_REASON_REPARSE_POINT_CHANGE)
                        != 0
                    {
                        delta.removed.remove(&id);
                        delta.created.insert(id);
                    }
                }
                if delta.parents.len() + delta.created.len() + delta.removed.len() > MAX_DIRTY {
                    return None;
                }
                continue;
            }
            if reason & USN_REASON_HARD_LINK_CHANGE != 0 || parent == [0; 16] || id == [0; 16] {
                #[cfg(feature = "service-tests")]
                eprintln!(
                    "Ambiguous ReFS change reason={reason:x}, empty parent={} empty id={}",
                    parent == [0; 16],
                    id == [0; 16]
                );
                return None;
            }
            self.dirty.insert(parent);
            let directory = attrs & FILE_ATTRIBUTE_DIRECTORY.0 != 0;
            if directory {
                self.dirty.insert(id);
            } else if live && !self.reset {
                self.files.insert(id);
                if self.files.len() > MAX_DIRTY {
                    self.reset = true;
                }
            }
            if self.dirty.len() > MAX_DIRTY {
                return None;
            }
            // ReFS can omit the name on a final delete. A file edit only
            // needs its parent ID. For an unnamed directory, expire client
            // path keys while still refreshing the exact directory IDs.
            if directory && name_len == 0 {
                self.reset = true;
            }
            if live && !self.reset {
                let name = if directory {
                    let wide: Vec<_> = r[start..start + name_len]
                        .as_chunks::<2>()
                        .0
                        .iter()
                        .copied()
                        .map(u16::from_le_bytes)
                        .collect();
                    Some(String::from_utf16(&wide).ok()?)
                } else {
                    None
                };
                self.parents.insert((parent, name), usn);
                self.reset = self.parents.len() > 256;
            }
        }
        Some(())
    }
}

fn read(
    file: &File,
    journal: u64,
    mut from: i64,
    until: i64,
    live: bool,
    names: bool,
    active: &dyn Fn() -> bool,
) -> Option<(Changes, i64)> {
    let current = crate::ntfs::journal_info(handle(file))?;
    if journal == 0
        || current.UsnJournalID != journal
        || from <= 0
        || from > until
        || from < current.FirstUsn.max(current.LowestValidUsn)
        || until > current.NextUsn
    {
        #[cfg(feature = "service-tests")]
        eprintln!(
            "USN range mismatch: same journal={} distance to first={} requested range={} tail={}",
            current.UsnJournalID == journal,
            from - current.FirstUsn,
            until - from,
            current.NextUsn - until
        );
        return None;
    }
    let mut changes = Changes {
        names: names.then(Default::default),
        ..Default::default()
    };
    if from == until {
        return Some((changes, from));
    }
    let mut buf = vec![0u64; 8192];
    for _ in 0..1024 {
        if !active() {
            return None;
        }
        let input = READ_USN_JOURNAL_DATA_V1 {
            StartUsn: from,
            MinMajorVersion: 3,
            MaxMajorVersion: 3,
            UsnJournalID: journal,
            ReasonMask: USN_REASON_FILE_CREATE
                | USN_REASON_FILE_DELETE
                | USN_REASON_RENAME_OLD_NAME
                | USN_REASON_RENAME_NEW_NAME
                | USN_REASON_DATA_EXTEND
                | USN_REASON_DATA_TRUNCATION
                | USN_REASON_DATA_OVERWRITE
                | USN_REASON_REPARSE_POINT_CHANGE
                | USN_REASON_SECURITY_CHANGE
                | USN_REASON_HARD_LINK_CHANGE
                | USN_REASON_CLOSE,
            ..Default::default()
        };
        let mut n = 0;
        unsafe {
            DeviceIoControl(
                handle(file),
                FSCTL_READ_USN_JOURNAL,
                Some(std::ptr::from_ref(&input).cast()),
                size_of::<READ_USN_JOURNAL_DATA_V1>() as u32,
                Some(buf.as_mut_ptr().cast()),
                (buf.len() * 8) as u32,
                Some(&mut n),
                None,
            )
        }
        .inspect_err(|_e| {
            #[cfg(feature = "service-tests")]
            eprintln!("Read journal failed {:?}", _e.code());
        })
        .ok()?;
        if n < 8 || n as usize > buf.len() * 8 || (buf[0] as i64) <= from {
            #[cfg(feature = "service-tests")]
            eprintln!(
                "Read journal stalled bytes={n} delta={} remaining={}",
                buf[0] as i64 - from,
                until - from
            );
            return None;
        }
        let data = unsafe { std::slice::from_raw_parts(buf.as_ptr().cast::<u8>(), n as usize) };
        changes.page(&data[8..], live)?;
        from = buf[0] as i64;
        if from >= until {
            return Some((changes, from));
        }
    }
    None
}

pub(super) fn names(
    root: &str,
    journal: u64,
    from: i64,
    until: i64,
    active: &dyn Fn() -> bool,
) -> Option<(search::Delta, i64)> {
    let (changes, next) = read(&volume(root)?, journal, from, until, false, true, active)?;
    Some((changes.names?, next))
}

pub(super) fn replay(
    root: &str,
    point: Point,
    from: i64,
    active: &dyn Fn() -> bool,
) -> Option<HashSet<Id>> {
    Some(
        read(&volume(root)?, point.1, from, point.2, false, false, active)?
            .0
            .dirty,
    )
}

pub(super) fn path(hint: &File, serial: u64, id: Id, root: &str) -> Option<String> {
    let file = open_dir(hint, serial, id)?;
    let mut buf = vec![0u16; 1024];
    let n = unsafe { GetFinalPathNameByHandleW(handle(&file), &mut buf, FILE_NAME_NORMALIZED) }
        as usize;
    if n == 0 || n >= buf.len() {
        return None;
    }
    let full = String::from_utf16(&buf[..n]).ok()?;
    let path = full.strip_prefix(r"\\?\")?;
    path.get(..root.len())?
        .eq_ignore_ascii_case(root)
        .then(|| path.to_string())
}

pub(crate) fn poll(vol: &mut VolumeIndex) -> Option<usize> {
    let serial = vol.refs_serial?;
    let file = volume(&vol.root)?;
    let j = crate::ntfs::journal_info(handle(&file))?;
    let hint = root_handle(&vol.root)?;
    if directory(&hint)?.0 != serial {
        crate::diagnostics::record(&vol.root, format_args!("usn=volume_changed fs=refs"));
        return None;
    }
    if !crate::ntfs::covers(&j, vol.journal_id, vol.next_usn) {
        crate::diagnostics::record(&vol.root, format_args!("usn=gap fs=refs"));
        return None;
    }
    if !vol.size_changes.active() {
        vol.next_usn = j.NextUsn;
        return Some(0);
    }
    let Some((changes, next)) = read(
        &file,
        vol.journal_id,
        vol.next_usn,
        j.NextUsn,
        true,
        false,
        &|| true,
    ) else {
        #[cfg(feature = "service-tests")]
        eprintln!("Invalid live ReFS batch");
        // Ambiguous hard links and large dirty sets invalidate the size
        // table alone. Names are watched independently on ReFS. Recheck
        // coverage before moving the size cursor past this batch.
        let current = crate::ntfs::journal_info(handle(&file))?;
        if !crate::ntfs::covers(&current, vol.journal_id, vol.next_usn) {
            return None;
        }
        vol.size_changes.reset();
        vol.next_usn = current.NextUsn;
        return Some(0);
    };
    // A write through a different name need not notify the displayed
    // parent. Invalidate all path keys for a previously served link ID.
    let mut reset = changes.reset
        || vol
            .size_changes
            .linked
            .lock()
            .map_or(true, |ids| !ids.is_disjoint(&changes.files));
    if !reset {
        let mut paths = HashMap::new();
        for ((parent, name), usn) in changes.parents {
            let p = paths
                .entry(parent)
                .or_insert_with(|| path(&hint, serial, parent, &vol.root));
            let Some(p) = p else {
                reset = true;
                break;
            };
            vol.record_size_path(p.clone(), name.as_deref(), usn);
        }
    }
    if reset {
        vol.size_changes.expire_keys(next);
    }
    let count = changes.dirty.len();
    for id in changes.dirty {
        vol.size_changes.refs.invalidate(id, None);
    }
    vol.next_usn = next;
    vol.size_changes
        .refs
        .maintain(&vol.root, vol.journal_id, next);
    Some(count)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn record(reason: u32) -> Vec<u8> {
        let mut r = vec![0; 80];
        r[0] = 80;
        r[4] = 3;
        r[16] = 2;
        r[32] = 1;
        r[40] = 100;
        r[56..60].copy_from_slice(&reason.to_le_bytes());
        r[68] = 16;
        r[72] = 2;
        r[74] = 76;
        r[76] = b'x';
        r
    }
    #[test]
    fn unnamed_delete_retains_ids_and_expires_only_ambiguous_paths() {
        let mut r = record(USN_REASON_FILE_DELETE | USN_REASON_CLOSE);
        r[72] = 0;
        let mut changes = Changes::default();
        changes.page(&r, true).unwrap();
        assert!(changes.reset);
        assert_eq!(changes.dirty.len(), 2);
        r[68] = 0;
        let mut changes = Changes::default();
        changes.page(&r, true).unwrap();
        assert!(!changes.reset);
        assert_eq!(changes.dirty.len(), 1);
        r[32] = 0;
        assert!(changes.page(&r, true).is_none());
    }
    #[test]
    fn search_delta_tracks_both_parents_and_unnamed_removals() {
        let mut changes = Changes {
            names: Some(Default::default()),
            ..Default::default()
        };
        let old = record(USN_REASON_RENAME_OLD_NAME);
        let mut new = record(USN_REASON_RENAME_NEW_NAME);
        new[32] = 3;
        changes.page(&[old, new].concat(), false).unwrap();
        assert_eq!(changes.names.as_ref().unwrap().parents.len(), 2);
        assert_eq!(changes.names.as_ref().unwrap().created.len(), 1);
        let mut gone = record(USN_REASON_FILE_DELETE);
        gone[72] = 0;
        changes.page(&gone, false).unwrap();
        assert_eq!(changes.names.as_ref().unwrap().removed.len(), 1);
        assert!(changes.dirty.is_empty());
        assert!(
            changes
                .page(&record(USN_REASON_HARD_LINK_CHANGE), false)
                .is_none()
        );
    }

    #[test]
    fn v3_keeps_both_parents_and_rejects_gaps_or_ambiguous_links() {
        let old = record(USN_REASON_RENAME_OLD_NAME);
        let mut new = record(USN_REASON_RENAME_NEW_NAME);
        new[32] = 3;
        let mut c = Changes::default();
        c.page(&[old.clone(), new].concat(), true).unwrap();
        assert_eq!(c.dirty.len(), 3);
        assert_eq!(c.parents.len(), 2);
        for n in 1..80 {
            assert!(Changes::default().page(&old[..n], true).is_none());
        }
        for (offset, value) in [(0, 0), (4, 2), (72, 3), (74, 12), (74, 80)] {
            let mut r = old.clone();
            r[offset] = value;
            assert!(Changes::default().page(&r, true).is_none());
        }
        assert!(
            Changes::default()
                .page(&record(USN_REASON_HARD_LINK_CHANGE), false)
                .is_none()
        );
        let mut c = Changes::default();
        c.page(&record(USN_REASON_CLOSE), false).unwrap();
        assert!(c.dirty.is_empty());
    }
}
