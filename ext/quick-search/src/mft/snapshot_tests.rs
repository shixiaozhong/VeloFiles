use super::*;
use crate::mft::Query;
use std::cell::Cell;
use std::os::windows::io::AsRawHandle;
use std::sync::Arc;
use std::time::Instant;

const POINT: Checkpoint = Checkpoint {
    serial: 12,
    journal: 34,
    next: 56,
};
const CHILD: u64 = (3 << 48) | 2;

fn sample() -> Table {
    let leaf = |bytes| Directory {
        bytes,
        files: 1,
        present: true,
        ..Default::default()
    };
    Table {
        serial: POINT.serial,
        dirs: HashMap::from([
            (
                1,
                Directory {
                    children: vec![CHILD],
                    ..leaf(3)
                },
            ),
            (CHILD, leaf(1 << 36)),
            (3, leaf(7)),
            (
                4,
                Directory {
                    incomplete: true,
                    ..leaf(8)
                },
            ),
            (5, Directory::default()),
        ]),
    }
}

fn bytes(table: &Table, id: u64) -> Option<u64> {
    table
        .sum(id, &Default::default(), &mut |_| true)
        .map(|t| t.bytes)
}

#[test]
fn validates_header_and_preserves_directory_flags_and_full_ids() {
    let data = encode(&sample(), POINT).unwrap();
    let (table, from) = decode(&data, Checkpoint { next: 57, ..POINT }).unwrap();
    assert_eq!(from, POINT.next);
    assert_eq!(bytes(&table, 1), Some((1 << 36) + 3));
    for id in [2, 4, 5] {
        assert_eq!(bytes(&table, id), None);
    }
    for point in [
        Checkpoint { serial: 9, ..POINT },
        Checkpoint {
            journal: 9,
            ..POINT
        },
        Checkpoint { next: 55, ..POINT },
    ] {
        assert!(decode(&data, point).is_none());
    }
}

#[test]
fn rejects_truncation_bad_counts_duplicates_and_extra_data() {
    let mut table = sample();
    table.dirs.retain(|&id, _| id == 3 || id == 4);
    let mut data = encode(&table, POINT).unwrap();
    for n in 0..data.len() {
        assert!(decode(&data[..n], POINT).is_none());
    }
    for offset in [0, 28, 52] {
        let mut bad = data.clone();
        bad[offset..offset + 4].fill(0xff);
        assert!(decode(&bad, POINT).is_none());
    }
    data.push(0);
    assert!(decode(&data, POINT).is_none());
    data.pop();
    data.copy_within(32..40, 56);
    assert!(decode(&data, POINT).is_none());
}

#[test]
fn protected_replacement_cancellation_and_replay() {
    let dir = std::env::temp_dir().join(format!("velofiles-snapshot-{}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    let path = dir.join("test.bin");
    let mut table = sample();
    save(&path, &table, POINT, &|| true).unwrap();
    assert!(!fs::read(&path).unwrap().starts_with(MAGIC));
    let point = Checkpoint { next: 100, ..POINT };
    assert!(restore(&path, point, |_| None).is_none());
    let restored = restore(&path, point, |from| {
        assert_eq!(from, POINT.next);
        Some([2].into())
    })
    .unwrap();
    assert_eq!(bytes(&restored, 1), None);
    assert_eq!(bytes(&restored, 3), Some(7));
    table.dirs.get_mut(&3).unwrap().bytes = 10;
    let first = Cell::new(true);
    assert!(save(&path, &table, point, &|| first.replace(false)).is_none());
    assert_eq!(bytes(&load(&path, point).unwrap().0, 3), Some(7));
    save(&path, &table, point, &|| true).unwrap();
    assert_eq!(bytes(&load(&path, point).unwrap().0, 3), Some(10));
    let mut bad = fs::read(&path).unwrap();
    *bad.last_mut().unwrap() ^= 1;
    fs::write(&path, bad).unwrap();
    assert!(load(&path, point).is_none());
    fs::remove_file(path).unwrap();
    fs::remove_dir(dir).unwrap();
}

#[test]
#[ignore = "requires an elevated NTFS temp volume with a USN journal"]
fn live_snapshot_replays_offline_changes() {
    let base = std::env::temp_dir().join(format!("velofiles-restart-{}", std::process::id()));
    let [left, right, stable] = ["left", "right", "stable"].map(|n| base.join(n));
    let deep = left.join("deep");
    let moved = right.join("moved");
    let cache = base.join("isolated.bin");
    for dir in [&base, &left, &right, &stable, &deep] {
        fs::create_dir(dir).unwrap();
    }
    fs::write(deep.join("file"), b"123").unwrap();
    fs::write(right.join("other"), b"1234").unwrap();
    fs::write(stable.join("fixed"), b"1234567").unwrap();
    let root = &base.to_str().unwrap()[..3];
    let paths = [&left, &right, &stable].map(|p| p.to_string_lossy().into_owned());
    let (serial, ids) = windows::identify(root, &paths).unwrap();
    let ids: Vec<_> = ids.into_iter().map(|(id, _)| id).collect();
    let volume = OpenOptions::new()
        .read(true)
        .open(format!(r"\\.\{}:", &root[..1]))
        .unwrap();
    let now = || {
        let j =
            crate::ntfs::journal_info(::windows::Win32::Foundation::HANDLE(volume.as_raw_handle()))
                .unwrap();
        Checkpoint {
            serial,
            journal: j.UsnJournalID,
            next: j.NextUsn,
        }
    };
    // Consume and drop the whole table after each query. Only the isolated
    // on-disk snapshot survives the simulated restart.
    let lookup = |table: Option<Table>| {
        table.map(|table| {
            let q = Query {
                root: root.into(),
                table: Arc::new(table),
                dirty: Default::default(),
            };
            q.run(&ids, serial)
                .into_iter()
                .map(|t| (t.bytes, t.files))
                .collect::<Vec<_>>()
        })
    };
    let reload = || {
        let point = now();
        let start = Instant::now();
        let table = restore(&cache, point, |from| {
            crate::ntfs::replay_layout_changes(root, point.journal, from, point.next, &|| true)
        });
        println!("Restore with USN replay {:?}", start.elapsed());
        lookup(table)
    };
    let point = now();
    let start = Instant::now();
    let table = std::thread::scope(|s| {
        s.spawn(|| load_at(root, point, Some(&cache), &|| true))
            .join()
            .unwrap()
    });
    println!(
        "Cold layout and save {:?}, snapshot bytes {:?}",
        start.elapsed(),
        fs::metadata(&cache).map(|m| m.len())
    );
    let cold = lookup(table);
    let warm = reload();
    fs::write(deep.join("file"), b"123456789").unwrap();
    let edited = reload();
    fs::rename(&deep, &moved).unwrap();
    let renamed = reload();
    for path in [
        moved.join("file"),
        right.join("other"),
        stable.join("fixed"),
    ] {
        fs::remove_file(path).unwrap();
    }
    if cache.exists() {
        fs::remove_file(cache).unwrap();
    }
    for dir in [&moved, &left, &right, &stable, &base] {
        fs::remove_dir(dir).unwrap();
    }
    println!(
        "Fixture totals (bytes, files) cold={cold:?} warm={warm:?} edited={edited:?} moved={renamed:?}"
    );
    assert_eq!(cold, Some(vec![(3, 1), (4, 1), (7, 1)]));
    assert_eq!(warm, cold);
    assert_eq!(edited, Some(vec![(4, 1), (7, 1)]));
    assert_eq!(renamed, Some(vec![(7, 1)]));
}
