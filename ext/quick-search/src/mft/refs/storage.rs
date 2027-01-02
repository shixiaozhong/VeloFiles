//! Separate magic, serial width and file name keep NTFS snapshots compatible.
use super::*;
use std::path::PathBuf;
const MAGIC: &[u8; 8] = b"VFRSIZ\0\x01";
const LIMIT: usize = 36 + super::super::MAX_DIRS * 48;
const PRESENT: u32 = 1 << 31;
const INCOMPLETE: u32 = 1 << 30;

fn location(serial: u64) -> Option<PathBuf> {
    Some(snapshot::directory()?.join(format!("refs-{serial:016x}.bin")))
}
pub(super) fn exists(serial: u64) -> bool {
    location(serial).is_some_and(|p| p.is_file())
}
pub(super) fn encode(table: &Layout, point: Point) -> Option<Vec<u8>> {
    if table.serial != point.0
        || point.1 == 0
        || point.2 <= 0
        || table.dirs.len() > MAX_DIRS
        || table.dirs.is_empty()
    {
        return None;
    }
    let mut data = Vec::with_capacity(36 + 48 * table.dirs.len());
    data.extend_from_slice(MAGIC);
    data.extend_from_slice(&point.0.to_le_bytes());
    data.extend_from_slice(&point.1.to_le_bytes());
    data.extend_from_slice(&point.2.to_le_bytes());
    data.extend_from_slice(&(table.dirs.len() as u32).to_le_bytes());
    for (id, node) in &table.dirs {
        let mut flags = node.children().len() as u32;
        if node.present {
            flags |= PRESENT;
        }
        if node.incomplete {
            flags |= INCOMPLETE;
        }
        data.extend_from_slice(id);
        data.extend_from_slice(&node.bytes.to_le_bytes());
        data.extend_from_slice(&node.files.to_le_bytes());
        data.extend_from_slice(&flags.to_le_bytes());
        for child in node.children() {
            data.extend_from_slice(child);
        }
    }
    (data.len() <= LIMIT).then_some(data)
}
pub(super) fn decode(mut data: &[u8], point: Point) -> Option<(Layout, i64)> {
    use snapshot::take;
    if data.len() > LIMIT
        || &take::<8>(&mut data)? != MAGIC
        || u64::from_le_bytes(take(&mut data)?) != point.0
        || u64::from_le_bytes(take(&mut data)?) != point.1
        || point.1 == 0
    {
        return None;
    }
    let from = i64::from_le_bytes(take(&mut data)?);
    let count = u32::from_le_bytes(take(&mut data)?) as usize;
    if from <= 0 || from > point.2 || count == 0 || count > MAX_DIRS || count > data.len() / 32 {
        return None;
    }
    let mut dirs = HashMap::with_capacity(count);
    let mut links = count;
    for _ in 0..count {
        let id: Id = take(&mut data)?;
        let bytes = u64::from_le_bytes(take(&mut data)?);
        let files = u32::from_le_bytes(take(&mut data)?);
        let flags = u32::from_le_bytes(take(&mut data)?);
        let n = (flags & !(PRESENT | INCOMPLETE)) as usize;
        links = links.checked_sub(n)?;
        if n > data.len() / 16 {
            return None;
        }
        let mut children = Vec::with_capacity(n);
        for _ in 0..n {
            children.push(take(&mut data)?);
        }
        let node = Node {
            bytes,
            files,
            present: flags & PRESENT != 0,
            incomplete: flags & INCOMPLETE != 0,
            ..Node::with_children(children)
        };
        if dirs.insert(id, node).is_some() {
            return None;
        }
    }
    if !data.is_empty() {
        return None;
    }
    let mut table = Layout {
        serial: point.0,
        dirs,
    };
    table.index()?;
    Some((table, from))
}
pub(super) fn save(table: &Layout, point: Point, active: &dyn Fn() -> bool) -> Option<()> {
    snapshot::write_snapshot(&location(point.0)?, encode(table, point)?, active)
}
pub(super) fn checkpoint(
    table: &Shared<Id, u64>,
    journal: u64,
    next: i64,
    active: &dyn Fn() -> bool,
) -> Option<()> {
    let (serial, data) = {
        let t = table.read().ok()?;
        (t.serial, encode(&t, (t.serial, journal, next))?)
    };
    snapshot::write_snapshot(&location(serial)?, data, active)
}
pub(super) fn restore(root: &str, point: Point, active: &dyn Fn() -> bool) -> Option<Layout> {
    let mut log = crate::diagnostics::Snapshot::new(root, "refs_sizes");
    let path = location(point.0)?;
    log.reading(&path);
    let (mut table, from) = decode(&snapshot::read_snapshot(&path)?, point)?;
    log.outcome = "replay_failed";
    let dirty = journal::replay(root, point, from, active)?;
    if !dirty.is_empty() && table.replace(Id::refresh(root, point.0, &dirty, active)?)? && active()
    {
        let _ = save(&table, point, active);
    }
    #[cfg(feature = "service-tests")]
    super::super::fixtures::RESTORED.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    log.outcome = "restored";
    Some(table)
}
