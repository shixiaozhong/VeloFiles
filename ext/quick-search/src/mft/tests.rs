use super::*;

impl Table {
    pub(super) fn sum(
        &self,
        id: u64,
        dirty: &HashSet<u64>,
        allowed: &mut impl FnMut(u64) -> bool,
    ) -> Option<Total> {
        let mut table = self.clone();
        table.index()?;
        let (total, checks) = table.plan(id, MAX_CHECKS, dirty, &HashSet::new())?;
        checks.into_iter().all(allowed).then_some(total)
    }
}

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
    table.index().unwrap();
    slot.set(Some(Arc::new(RwLock::new(table)))).unwrap();
    let sum = |id, state: &State| {
        state
            .table()
            .unwrap()
            .read()
            .unwrap()
            .sum(id, &state.dirty, &mut |_| true)
    };
    assert!(sum(10, &state).is_none());
    assert!(sum(11, &state).is_none());
    assert!(sum(12, &state).is_some());
    state.invalidate(12, Some(13));
    assert!(sum(13, &state).is_none());
    assert!(sum(12, &state).is_none());
}

// Windows can return an 8.3 alias for TEMP (notably on CI). identify()
// deliberately accepts only normalized, drive-qualified paths.
#[cfg(windows)]
fn fixture_path(name: &str) -> std::path::PathBuf {
    let temp = std::env::temp_dir().canonicalize().unwrap();
    let path = temp.to_str().unwrap();
    std::path::Path::new(path.strip_prefix(r"\\?\").unwrap_or(path))
        .join(format!("velofiles-{name}-{}", std::process::id()))
}

#[cfg(windows)]
#[test]
fn directory_access_checks_real_caller_handles_and_preserves_full_ids() {
    let base = fixture_path("mft");
    std::fs::create_dir(&base).unwrap();
    let path = base.to_string_lossy().into_owned();
    let root = &path[..3];
    let (serial, ids) = windows::identify(root, std::slice::from_ref(&path)).unwrap();
    assert_eq!(ids.len(), 1);
    let id = ids[0].0;
    let q = || {
        Query::fixture(
            root,
            Table {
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
            },
        )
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
    let base = fixture_path("layout-bench");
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
                .is_some_and(|d| d.present && !d.incomplete && d.children().len() == 64)
        );
    }
    let query = Query::fixture(root, table);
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
    let root = fixture_path("pipe");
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
    table.index().unwrap();
    slot.set(Some(Arc::new(RwLock::new(table)))).unwrap();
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
    let result = windows::serve(&server, snapshot(), &[id], serial, false).totals;
    let denied = windows::serve(
        &File::open("Cargo.toml").unwrap(),
        snapshot(),
        &[id],
        serial,
        false,
    )
    .totals;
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

fn direct_node(bytes: u64, files: u32, children: &[u64]) -> Directory {
    Directory {
        bytes,
        files,
        present: true,
        ..Directory::with_children(children.to_vec())
    }
}

fn cached(t: &Table, id: u64) -> Option<(u64, u32)> {
    t.plan(id, MAX_CHECKS, &HashSet::new(), &HashSet::new())
        .map(|(total, _)| (total.bytes, total.files))
}

#[test]
fn changes_propagate_exact_deltas_and_rewire_both_sides_of_a_move() {
    let mut t = Table {
        serial: 1,
        dirs: HashMap::from([
            (1, direct_node(7, 1, &[2, 3])),
            (2, direct_node(8, 1, &[4])),
            (3, direct_node(9, 1, &[])),
            (4, direct_node(10, 2, &[])),
        ]),
    };
    t.index().unwrap();
    assert_eq!(cached(&t, 1), Some((34, 5)));
    for i in 0..10000 {
        let new = direct_node(i, i as u32, &[]);
        assert!(t.replace(HashMap::from([(4, new)])).unwrap());
        assert_eq!(cached(&t, 1), Some((24 + i, 3 + i as u32)));
        assert_eq!(cached(&t, 3), Some((9, 1)));
    }
    assert!(
        !t.replace(HashMap::from([(4, direct_node(9999, 9999, &[]))]))
            .unwrap()
    );
    t.replace(HashMap::from([
        (2, direct_node(8, 1, &[])),
        (3, direct_node(9, 1, &[4])),
    ]))
    .unwrap();
    assert_eq!(cached(&t, 2), Some((8, 1)));
    assert_eq!(cached(&t, 3), Some((10008, 10000)));
    t.replace(HashMap::from([(4, direct_node(0, 0, &[]))]))
        .unwrap();
    assert_eq!(cached(&t, 3), Some((9, 1)));
    assert_eq!(cached(&t, 1), Some((24, 3)));
    t.replace(HashMap::from([
        (3, direct_node(9, 1, &[])),
        (4, Directory::default()),
    ]))
    .unwrap();
    assert!(!t.dirs.contains_key(&4));
    assert_eq!(t.dirs.len(), 3);
    let recycled = 4 | (1 << 48);
    t.replace(HashMap::from([
        (3, direct_node(9, 1, &[recycled])),
        (recycled, direct_node(22, 1, &[])),
    ]))
    .unwrap();
    assert_eq!(cached(&t, 1), Some((46, 4)));
    assert_eq!(cached(&t, 4), None);
    assert!(t.plan(1, 3, &HashSet::new(), &HashSet::new()).is_none());
    assert!(
        t.plan(1, 4, &HashSet::new(), &HashSet::from([recycled]))
            .is_none()
    );
    assert_eq!(cached(&t, 2), Some((8, 1)));
}

#[cfg(windows)]
#[test]
fn refresh_keeps_normal_children_beside_hard_links_and_junctions() {
    use std::fs;
    use std::os::windows::process::CommandExt;
    use std::path::PathBuf;
    use std::process::Command;

    let root_dir = std::env::temp_dir().join(format!("vf-mft-direct-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root_dir);
    fs::create_dir(&root_dir).unwrap();
    struct Cleanup(PathBuf);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    let _cleanup = Cleanup(root_dir.clone());

    let sub = root_dir.join("normal_sub");
    let target = root_dir.join("target");
    let junction = root_dir.join("junc");
    fs::create_dir(&sub).unwrap();
    fs::create_dir(&target).unwrap();
    fs::write(sub.join("file.txt"), b"0123456789ab").unwrap();
    fs::write(root_dir.join("link_a.txt"), b"hello").unwrap();
    fs::hard_link(root_dir.join("link_a.txt"), root_dir.join("link_b.txt")).unwrap();
    let status = Command::new("cmd.exe")
        .args([
            "/C",
            "mklink",
            "/J",
            &junction.to_string_lossy(),
            &target.to_string_lossy(),
        ])
        .creation_flags(0x0800_0000)
        .status()
        .unwrap();
    assert!(status.success());

    let parent_str = root_dir.to_string_lossy().into_owned();
    let sub_str = sub.to_string_lossy().into_owned();
    let drive = parent_str[..3].to_owned();
    let Some((serial, pairs)) = windows::identify(&drive, &[parent_str, sub_str]) else {
        // Temp dir may reside on a non-NTFS volume.
        return;
    };
    if pairs.len() != 2 {
        return;
    }
    let parent_id = pairs[0].0;
    let sub_id = pairs[1].0;

    let updates = windows::refresh(&drive, serial, &HashSet::from([parent_id, sub_id]), &|| {
        true
    })
    .unwrap();
    let parent_node = updates.get(&parent_id).unwrap();
    assert!(parent_node.present);
    assert!(parent_node.incomplete);
    assert!(
        parent_node.children().contains(&sub_id),
        "normal subdirectory must remain attached beside hard links and junctions"
    );
    let sub_node = updates.get(&sub_id).unwrap();
    assert!(sub_node.present);
    assert!(!sub_node.incomplete);
    assert_eq!((sub_node.bytes, sub_node.files), (12, 1));

    let mut table = Table {
        serial,
        dirs: HashMap::from([
            (parent_id, direct_node(0, 0, &[sub_id])),
            (sub_id, direct_node(1, 1, &[])),
        ]),
    };
    table.index().unwrap();
    table.replace(updates).unwrap();
    assert_eq!(cached(&table, parent_id), None);
    assert_eq!(cached(&table, sub_id), Some((12, 1)));
    assert_eq!(table.dirs.get(&sub_id).unwrap().parent, parent_id);
}

#[test]
fn missing_directory_blocks_ancestors_and_can_recover() {
    let mut table = Table {
        serial: 1,
        dirs: HashMap::from([(1, direct_node(3, 1, &[2])), (2, direct_node(5, 2, &[]))]),
    };
    table.index().unwrap();
    table
        .replace(HashMap::from([(2, Directory::default())]))
        .unwrap();
    assert_eq!(cached(&table, 1), None);
    table
        .replace(HashMap::from([(2, direct_node(22, 2, &[]))]))
        .unwrap();
    assert_eq!(cached(&table, 1), Some((25, 3)));
    assert!(
        table
            .replace(HashMap::from([(3, direct_node(1, 1, &[2]))]))
            .is_none()
    );
}

#[test]
fn repeated_events_during_refresh_survive_previous_completion() {
    let mut v = VolumeIndex::new("C:\\".into());
    v.journal_id = 1;
    let mut table = Table {
        serial: 1,
        dirs: HashMap::from([(1, direct_node(5, 1, &[]))]),
    };
    table.index().unwrap();
    let slot = Build::default();
    slot.set(Some(Arc::new(RwLock::new(table)))).unwrap();
    let batch = Arc::new(Batch {
        ids: Arc::new(HashSet::from([1])),
        ..Default::default()
    });
    let state = &mut v.size_changes.layout;
    state.build = Some(slot);
    state.batch = Some(batch.clone());
    state.invalidate(1, None);
    batch.done.set(Ok(false)).unwrap();
    let q = query(std::slice::from_ref(&v), "C:\\").unwrap();
    assert!(q.pending.is_empty());
    assert!(
        q.table
            .read()
            .unwrap()
            .plan(1, 1, &q.dirty, &q.pending)
            .is_none()
    );
}

#[cfg(windows)]
#[test]
fn direct_refresh_uses_ids_and_does_not_recurse_or_accept_multiple_links() {
    use std::fs;
    let base = fixture_path("direct");
    fs::create_dir(&base).unwrap();
    let child = base.join("child");
    fs::create_dir(&child).unwrap();
    let file = base.join("data");
    fs::write(&file, b"123").unwrap();
    fs::write(child.join("nested"), b"1234567").unwrap();
    let paths = [&base, &child].map(|p| p.to_string_lossy().into_owned());
    let root = &paths[0][..3];
    let (serial, ids) = identify(root, &paths).unwrap();
    let parent = ids[0].0;
    let id = ids[1].0;
    let read = || {
        windows::refresh(root, serial, &HashSet::from([parent]), &|| true)
            .unwrap()
            .remove(&parent)
            .unwrap()
    };
    let direct = read();
    fs::write(&file, b"12345").unwrap();
    let updated = read();
    fs::hard_link(&file, child.join("link")).unwrap();
    let unsupported = read();
    for f in [child.join("link"), child.join("nested"), file] {
        fs::remove_file(f).unwrap();
    }
    fs::remove_dir(child).unwrap();
    fs::remove_dir(base).unwrap();
    assert_eq!(
        (direct.bytes, direct.files, direct.children().to_vec()),
        (3, 1, vec![id])
    );
    assert_eq!(updated.bytes, 5);
    assert!(unsupported.present && unsupported.incomplete);
    assert_eq!(unsupported.children(), &[id]);
}

#[cfg(windows)]
#[test]
fn large_checks_defer_without_starving_siblings_or_reusing_authority() {
    let ids: Vec<_> = (2..=5001).collect();
    let mut t = Table {
        serial: 1,
        ..Default::default()
    };
    t.dirs.insert(1, direct_node(3, 1, &ids));
    for &id in &ids {
        t.dirs.insert(id, direct_node(2, 1, &[]));
    }
    let mut q = Query::fixture("F:\\", t);
    let quick = q.authorized(&[1, 2], false, &|_| true);
    assert_eq!(quick.deferred, [1]);
    assert_eq!(quick.checks, 1);
    assert_eq!(quick.totals[0].id, 2);
    let full = q.authorized(&quick.deferred, true, &|_| true);
    assert_eq!(full.checks, 5001);
    assert_eq!(full.totals[0].bytes, 10003);
    let denied = q.authorized(&[1], true, &|id| id != 5001);
    assert_eq!(denied.denied, 1);
    assert!(denied.totals.is_empty() && denied.deferred.is_empty());
    let race = q.authorized(&[1], true, &|id| {
        if id == 5001 {
            q.table
                .write()
                .unwrap()
                .replace(HashMap::from([(2, direct_node(11, 1, &[]))]))
                .unwrap();
        }
        true
    });
    assert!(race.totals.is_empty());
    q.dirty = Arc::new(HashSet::from([5001]));
    let dirty = q.authorized(&[1], true, &|_| panic!("dirty subtree"));
    assert_eq!(dirty.unavailable, 1);
    assert!(dirty.totals.is_empty());
}

#[test]
fn accepts_legacy_folder_size_messages() {
    use crate::service_ipc::{PipeRequest, PipeResponse};
    let req: PipeRequest =
        serde_json::from_str(r#"{"cmd":"folder_size_totals","root":"C:\\","ids":[5],"serial":3}"#)
            .unwrap();
    assert!(matches!(
        req,
        PipeRequest::FolderSizeTotals {
            extended: false,
            ..
        }
    ));
    let response: PipeResponse = serde_json::from_str(
        r#"{"kind":"folder_size_totals","totals":[{"id":5,"files":1,"bytes":2}]}"#,
    )
    .unwrap();
    let PipeResponse::FolderSizeTotals { batch } = response else {
        panic!()
    };
    assert_eq!(batch.totals[0].bytes, 2);
    assert!(batch.deferred.is_empty());
}

#[cfg(windows)]
#[test]
fn parallel_workers_never_run_without_pipe_impersonation() {
    let invalid = std::fs::File::open("Cargo.toml").unwrap();
    let denied = windows::checked_chunks(&[1; 512], 128, Some(&invalid), |_| {
        panic!("ran without pipe identity")
    });
    assert!(denied.is_none());
}

#[cfg(windows)]
#[test]
fn partial_plans_only_replace_incomplete_direct_entries() {
    let mut missing = direct_node(999, 4, &[3]);
    missing.incomplete = true;
    let t = Table {
        serial: 1,
        dirs: HashMap::from([
            (1, direct_node(1, 1, &[2])),
            (2, missing),
            (3, direct_node(5, 1, &[])),
        ]),
    };
    let q = Query::fixture("F:\\", t);
    let read = |gaps: &[(u64, Vec<u64>)], _: Instant| {
        assert_eq!(gaps, &[(2, vec![3])]);
        Some((8, 2))
    };
    let fast = q.checked_with(&[1], false, &|_| true, Some(&read), None);
    assert_eq!(fast.deferred, [1]);
    let full = q.checked_with(&[1], true, &|_| true, Some(&read), None);
    assert_eq!(
        (full.totals[0].bytes, full.totals[0].files, full.rechecked),
        (14, 4, 1)
    );
    assert!(
        q.checked_with(&[1], true, &|id| id != 3, Some(&read), None)
            .totals
            .is_empty()
    );
    assert!(
        q.checked_with(&[1], true, &|_| true, Some(&|_, _| None), None)
            .totals
            .is_empty()
    );
}

#[test]
fn size_status_tracks_the_live_table_without_starting_work() {
    let mut vol = VolumeIndex::new("C:".into());
    let report = |v: &VolumeIndex| size_index_status(std::slice::from_ref(v));
    assert_eq!(report(&vol).scan, [r"C:\"]);
    vol.journal_id = 1;
    assert_eq!(report(&vol).pending, [r"C:\"]);
    assert!(vol.size_changes.layout.started.is_none());
    let build = Build::default();
    vol.size_changes.layout.build = Some(build.clone());
    vol.size_changes.layout.started = Some(Instant::now());
    assert_eq!(report(&vol).building, [r"C:\"]);
    build.set(Some(Default::default())).unwrap();
    assert_eq!(report(&vol).ready, [r"C:\"]);
    let batch = Arc::new(Batch::default());
    batch.done.set(Err(())).unwrap();
    vol.size_changes.layout.batch = Some(batch);
    assert_eq!(report(&vol).scan, [r"C:\"]);
    vol.size_changes.layout.discard();
    assert_eq!(report(&vol).scan, [r"C:\"]);
    vol.release_sizes();
    assert_eq!(report(&vol).pending, [r"C:\"]);
}

#[cfg(windows)]
#[test]
fn size_status_uses_the_refs_table_and_reports_mixed_drives() {
    let mut refs = VolumeIndex::new("F:".into());
    refs.journal_id = 9;
    refs.refs_serial = Some(8);
    let slot = Build::default();
    slot.set(Some(Default::default())).unwrap();
    refs.size_changes.refs.build = Some(slot);
    let status = size_index_status(&[VolumeIndex::new("D:".into()), refs]);
    assert_eq!(status.ready, [r"F:\"]);
    assert_eq!(status.scan, [r"D:\"]);
}
