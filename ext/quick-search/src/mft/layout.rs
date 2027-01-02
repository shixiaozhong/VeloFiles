//! Bounds-checked decoder for FSCTL_QUERY_FILE_LAYOUT. Offsets are relative
//! to the entry containing them. A truncated batch invalidates the whole read.
use super::{FRN_MASK, MAX_DIRS, NTFS_ROOT_FRN, Table};

fn dword(buf: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(buf.get(at..at + 4)?.try_into().ok()?))
}

fn qword(buf: &[u8], at: usize) -> Option<u64> {
    Some(u64::from_le_bytes(buf.get(at..at + 8)?.try_into().ok()?))
}

fn split(buf: &[u8], next: usize, minimum: usize) -> Option<(&[u8], &[u8])> {
    let end = if next == 0 { buf.len() } else { next };
    if end < minimum {
        return None;
    }
    buf.split_at_checked(end)
}

// The unnamed $DATA stream's EndOfFile is the logical byte count. Allocation
// size is different for small resident, sparse, and compressed files.
fn logical_size(mut streams: &[u8]) -> Option<u64> {
    let mut size = None;
    loop {
        let next = dword(streams, 4)? as usize;
        let (stream, tail) = split(streams, next, 48)?;
        let len = dword(stream, 44)? as usize;
        let name = stream.get(48..48usize.checked_add(len)?)?;
        if dword(stream, 36)? == 0x80 && (name.is_empty() || name == b":\0:\0$\0D\0A\0T\0A\0") {
            let end = qword(stream, 24)?;
            if end > i64::MAX as u64 || size.replace(end).is_some() {
                return None;
            }
        }
        if next == 0 {
            return size;
        }
        streams = tail;
    }
}

impl Table {
    pub(super) fn page(&mut self, bytes: &[u8]) -> Option<()> {
        let count = dword(bytes, 0)? as usize;
        let offset = dword(bytes, 4)? as usize;
        if count == 0 || offset < 16 {
            return None;
        }
        let mut records = bytes.get(offset..)?;
        for i in 0..count {
            let next = dword(records, 4)? as usize;
            if (next == 0) != (i + 1 == count) {
                return None;
            }
            let (record, tail) = split(records, next, 40)?;
            self.add_record(record)?;
            if self.dirs.len() > MAX_DIRS {
                return None;
            }
            records = tail;
        }
        Some(())
    }

    fn add_record(&mut self, record: &[u8]) -> Option<()> {
        if dword(record, 0)? != 1 {
            return None;
        }
        let attributes = dword(record, 12)?;
        let id = qword(record, 16)?;
        let is_dir = attributes & 0x10 != 0;
        let reparse = attributes & 0x400 != 0;
        let mut offset = dword(record, 24)? as usize;
        let stream = dword(record, 28)? as usize;
        if id & FRN_MASK == NTFS_ROOT_FRN {
            self.dirs.entry(id).or_default().present = true;
            return Some(());
        }
        // Unlinked records have no path. A short DOS alias is not a second file.
        if offset == 0 {
            return Some(());
        }
        let mut parent = None;
        loop {
            if offset < 40 {
                return None;
            }
            let name = record.get(offset..)?;
            let next = dword(name, 0)? as usize;
            let (entry, _) = split(name, next, 24)?;
            let len = dword(entry, 16)? as usize;
            if len == 0 || !len.is_multiple_of(2) || len > entry.len() - 24 {
                return None;
            }
            if dword(entry, 4)? & 3 != 2 {
                let p = qword(entry, 8)?;
                if let Some(first) = parent {
                    // An edit via a different link cannot be traced by parent
                    // FRN alone. Leave all affected parents to normal scanning.
                    self.dirs.entry(first).or_default().incomplete = true;
                    self.dirs.entry(p).or_default().incomplete = true;
                } else {
                    parent = Some(p);
                }
            }
            if next == 0 {
                break;
            }
            offset = offset.checked_add(next)?;
        }
        #[cfg(feature = "service-tests")]
        if parent.is_none() {
            eprintln!("Missing long name in layout record");
        }
        let parent = parent?;
        if is_dir {
            let node = self.dirs.entry(id).or_default();
            if node.present {
                #[cfg(feature = "service-tests")]
                eprintln!("Repeated directory in layout");
                return None;
            }
            node.present = true;
            node.incomplete |= reparse;
            self.dirs.entry(parent).or_default().add_child(id);
        } else {
            let dir = self.dirs.entry(parent).or_default();
            let size = if reparse || stream < 40 {
                None
            } else {
                logical_size(record.get(stream..)?)
            };
            if let Some(bytes) = size {
                dir.bytes = dir.bytes.checked_add(bytes)?;
                dir.files = dir.files.checked_add(1)?;
            } else {
                dir.incomplete = true;
            }
        }
        Some(())
    }
}
