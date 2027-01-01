use super::*;

fn put(buf: &mut [u8], offset: usize, bytes: &[u8]) {
    buf[offset..offset + bytes.len()].copy_from_slice(bytes);
}

fn record(id: u64, parent: u64, size: Option<u64>) -> Vec<u8> {
    let mut entry = vec![0; if size.is_some() { 136 } else { 72 }];
    entry[0] = 1;
    put(&mut entry, 16, &id.to_le_bytes());
    entry[24] = 40;
    entry[44] = 1;
    put(&mut entry, 48, &parent.to_le_bytes());
    entry[56] = 2;
    entry[64] = b'x';
    if let Some(size) = size {
        entry[28] = 72;
        entry[72] = 1;
        entry[80] = 4; // resident
        put(&mut entry, 88, &4096u64.to_le_bytes());
        put(&mut entry, 96, &size.to_le_bytes());
        entry[108] = 0x80;
        entry[116] = 14;
        put(&mut entry, 120, b":\0:\0$\0D\0A\0T\0A\0");
    } else {
        entry[12] = 0x10;
    }
    entry
}

fn page(mut records: Vec<Vec<u8>>) -> Vec<u8> {
    let mut data = vec![0; 16];
    let count = records.len();
    put(&mut data, 0, &(count as u32).to_le_bytes());
    data[4] = 16;
    for (i, record) in records.iter_mut().enumerate() {
        if i + 1 < count {
            let n = record.len() as u32;
            put(record, 4, &n.to_le_bytes());
        }
        data.extend_from_slice(record);
    }
    data
}

#[test]
fn logical_streams_and_link_names_are_not_allocation_sizes() {
    let mut file = record(15, 11, Some(42));
    let mut ads = file[72..].to_vec();
    ads[4] = 64;
    ads[24] = 99;
    ads[50] = b'x';
    file.splice(72..72, ads);
    let mut short = file[40..72].to_vec();
    short[0] = 32;
    short[4] = 2;
    file.splice(40..40, short);
    file[28] = 104;
    let mut table = Table::default();
    table
        .page(&page(vec![
            file,
            record(12, 11, Some(0)),
            record(11, 10, None),
        ]))
        .unwrap();
    table
        .page(&page(vec![
            record(10, 5, None),
            record(16, 10, Some(1 << 34)),
        ]))
        .unwrap();
    let sum = table.sum(10, &HashSet::new(), &mut |_| true).unwrap();
    assert_eq!((sum.bytes, sum.files), ((1 << 34) + 42, 3));
    assert!(table.sum(10, &HashSet::new(), &mut |id| id != 11).is_none());
    assert!(
        table
            .sum(10 | (1 << 48), &HashSet::new(), &mut |_| true)
            .is_none()
    );
}

#[test]
fn links_reparse_points_and_uncertain_streams_cannot_return_partial_totals() {
    let mut link = record(20, 10, Some(1));
    link[40] = 32;
    let mut other = link[40..72].to_vec();
    other[0] = 0;
    other[4] = 0;
    other[8] = 11;
    link.splice(72..72, other);
    link[28] = 104;
    let mut alias = record(12, 5, None);
    alias[13] = 4;
    let mut unknown = record(21, 13, Some(77));
    unknown[28] = 0;
    let mut table = Table::default();
    table
        .page(&page(vec![
            record(10, 5, None),
            record(11, 5, None),
            link,
            alias,
            record(13, 5, None),
            unknown,
            record(14, 5, None),
        ]))
        .unwrap();
    for id in 10..=13 {
        assert!(table.sum(id, &HashSet::new(), &mut |_| true).is_none());
    }
    assert_eq!(
        table.sum(14, &HashSet::new(), &mut |_| true).unwrap().bytes,
        0
    );
}

#[test]
fn corrupt_pages_and_directory_cycles_fail_closed() {
    let data = page(vec![record(10, 11, None), record(11, 10, None)]);
    let mut table = Table::default();
    table.page(&data).unwrap();
    assert!(table.sum(10, &HashSet::new(), &mut |_| true).is_none());
    for len in [0, 4, 15, 16, 40, 86, 100] {
        assert!(Table::default().page(&data[..len]).is_none());
    }
    for at in [4, 20, 40, 56, 72] {
        let mut broken = data.clone();
        put(&mut broken, at, &u32::MAX.to_le_bytes());
        assert!(Table::default().page(&broken).is_none());
    }
}

#[test]
fn writes_during_build_and_moves_distrust_only_affected_branches() {
    let slot = Build::default();
    let mut state = State {
        build: Some(slot.clone()),
        ..Default::default()
    };
    state.invalidate(11, None);
    let mut table = Table::default();
    table
        .page(&page(vec![
            record(10, 5, None),
            record(11, 10, None),
            record(12, 10, None),
            record(13, 12, None),
        ]))
        .unwrap();
    slot.set(Some(Arc::new(table))).unwrap();
    let sum = |id, state: &State| state.table().unwrap().sum(id, &state.dirty, &mut |_| true);
    assert!(sum(10, &state).is_none());
    assert!(sum(11, &state).is_none());
    assert!(sum(12, &state).is_some());
    state.invalidate(12, Some(13));
    assert!(sum(13, &state).is_none());
    assert!(sum(12, &state).is_none());
}

#[cfg(windows)]
#[test]
fn directory_access_checks_real_caller_handles_and_preserves_full_ids() {
    let base = std::env::temp_dir().join(format!("velofiles-mft-{}", std::process::id()));
    std::fs::create_dir(&base).unwrap();
    let path = base.to_string_lossy().into_owned();
    let root = &path[..3];
    let (serial, ids) = windows::identify(root, std::slice::from_ref(&path)).unwrap();
    assert_eq!(ids.len(), 1);
    let id = ids[0].0;
    let q = || Query {
        root: root.to_owned(),
        table: Arc::new(Table {
            serial,
            dirs: HashMap::from([(
                id,
                Directory {
                    present: true,
                    bytes: 77,
                    files: 1,
                    ..Default::default()
                },
            )]),
        }),
        dirty: Default::default(),
    };
    assert!(q().run(&[id], serial ^ 1).is_empty());
    assert_eq!(
        q().run(&[id], serial),
        vec![Total {
            id,
            bytes: 77,
            files: 1
        }]
    );
    std::fs::remove_dir(&base).unwrap();
    assert!(q().run(&[id], serial).is_empty());
}

#[cfg(windows)]
#[test]
#[ignore = "requires an elevated process and a local NTFS temp directory"]
fn live_ntfs_layout_matches_fixture() {
    benchmark(true);
}

#[cfg(windows)]
#[test]
#[ignore = "local fixture benchmark with 16384 files and synthetic layout pages"]
fn benchmark_first_directory_lookup() {
    benchmark(false);
}

#[cfg(windows)]
fn benchmark(live: bool) {
    let base = std::env::temp_dir().join(format!("velofiles-layout-bench-{}", std::process::id()));
    std::fs::create_dir(&base).unwrap();
    let path = base.to_str().unwrap().to_owned();
    let root = &path[..3];
    let (serial, ids) = windows::identify(root, std::slice::from_ref(&path)).unwrap();
    let parent = ids[0].0;
    let mut table = Table {
        serial,
        ..Default::default()
    };
    table.page(&page(vec![record(parent, 5, None)])).unwrap();
    for dir in 0..64 {
        let child = base.join(dir.to_string());
        std::fs::create_dir(&child).unwrap();
        let id = windows::identify(root, &[child.to_string_lossy().into_owned()])
            .unwrap()
            .1[0]
            .0;
        let mut batch = vec![record(id, parent, None)];
        for i in 0..256 {
            let len = match i {
                0 => 0,
                1 => 8193,
                _ => 4,
            };
            std::fs::write(child.join(i.to_string()), vec![42; len]).unwrap();
            batch.push(record(1024 + dir * 256 + i, id, Some(len as u64)));
        }
        table.page(&page(batch)).unwrap();
    }
    if live {
        let start = Instant::now();
        // The background priority and the volume-wide allocation belong to
        // the builder. Neither should affect a foreground lookup.
        let result = std::thread::scope(|scope| {
            scope
                .spawn(|| windows::read_layout(root, || true))
                .join()
                .unwrap()
        });
        println!(
            "NTFS layout {:?}, complete={}",
            start.elapsed(),
            result.is_some()
        );
        table = result.unwrap_or_default();
        println!(
            "Sample parent present={}, complete={}",
            table.dirs.contains_key(&parent),
            table
                .dirs
                .get(&parent)
                .is_some_and(|d| d.present && !d.incomplete && d.children.len() == 64)
        );
    }
    let query = Query {
        root: root.into(),
        table: Arc::new(table),
        dirty: Default::default(),
    };
    let lookup_once = || {
        let (_, ids) = windows::identify(root, std::slice::from_ref(&path)).unwrap();
        query.run(&[ids[0].0], serial)
    };
    let now = Instant::now();
    let totals = lookup_once();
    let lookup = now.elapsed();
    let now = Instant::now();
    let mut control = Total {
        id: parent,
        bytes: 0,
        files: 0,
    };
    for subdir in std::fs::read_dir(&base).unwrap() {
        for f in std::fs::read_dir(subdir.unwrap().path()).unwrap() {
            control.bytes += f.unwrap().metadata().unwrap().len();
            control.files += 1;
        }
    }
    println!(
        "first lookup with ACL checks {lookup:?}, serial read_dir control {:?}, {} files",
        now.elapsed(),
        control.files
    );
    let mut repeats = Vec::new();
    for _ in 0..9 {
        let now = Instant::now();
        assert_eq!(lookup_once(), totals);
        repeats.push(now.elapsed());
    }
    repeats.sort_unstable();
    println!(
        "median of nine uncached permission checks and lookups {:?}",
        repeats[4]
    );
    let drop_start = Instant::now();
    drop(query);
    println!("release snapshot {:?}", drop_start.elapsed());
    for d in 0..64 {
        let subdir = base.join(d.to_string());
        for i in 0..256 {
            std::fs::remove_file(subdir.join(i.to_string())).unwrap();
        }
        std::fs::remove_dir(subdir).unwrap();
    }
    std::fs::remove_dir(base).unwrap();
    assert_eq!(control.files, 16384);
    assert_eq!(control.bytes, 64 * (8193 + 254 * 4));
    assert_eq!(totals, vec![control]);
}

#[cfg(windows)]
#[test]
fn service_checks_the_pipe_client_and_rejects_non_pipe_handles() {
    use ::windows::Win32::Storage::FileSystem::{
        FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_DUPLEX,
    };
    use ::windows::Win32::System::Pipes::{
        CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_WAIT,
    };
    use ::windows::core::PCWSTR;
    use std::fs::{File, OpenOptions};
    use std::io::{Read, Write};
    use std::os::windows::io::FromRawHandle;
    let root = std::env::temp_dir().join(format!("velofiles-pipe-{}", std::process::id()));
    std::fs::create_dir(&root).unwrap();
    let path = root.to_string_lossy().into_owned();
    let drive = &path[..3];
    let (serial, ids) = windows::identify(drive, std::slice::from_ref(&path)).unwrap();
    let id = ids[0].0;
    let mut v = VolumeIndex::new(drive.to_owned());
    v.journal_id = 42;
    let mut table = Table {
        serial,
        ..Default::default()
    };
    table
        .page(&page(vec![record(id, 5, None), record(500, id, Some(88))]))
        .unwrap();
    let slot = Build::default();
    slot.set(Some(Arc::new(table))).unwrap();
    v.size_changes.layout.build = Some(slot);
    let snapshot = || query(std::slice::from_ref(&v), drive).unwrap();
    let name = format!(r"\\.\pipe\velofiles-test-layout-{}", std::process::id());
    let wide: Vec<u16> = name.encode_utf16().chain([0]).collect();
    let pipe = unsafe {
        CreateNamedPipeW(
            PCWSTR(wide.as_ptr()),
            PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE,
            PIPE_READMODE_BYTE | PIPE_REJECT_REMOTE_CLIENTS | PIPE_TYPE_BYTE | PIPE_WAIT,
            1,
            4096,
            4096,
            0,
            None,
        )
    };
    assert!(!pipe.is_invalid());
    let mut server = unsafe { File::from_raw_handle(pipe.0) };
    let mut client = OpenOptions::new()
        .read(true)
        .write(true)
        .open(&name)
        .unwrap();
    client.write_all(b"check").unwrap();
    let mut check = [0; 5];
    server.read_exact(&mut check).unwrap();
    let result = windows::serve(&server, snapshot(), &[id], serial);
    let denied = windows::serve(
        &File::open("Cargo.toml").unwrap(),
        snapshot(),
        &[id],
        serial,
    );
    std::fs::remove_dir(root).unwrap();
    assert!(denied.is_empty());
    assert_eq!(
        result,
        vec![Total {
            id,
            bytes: 88,
            files: 1
        }]
    );
}
