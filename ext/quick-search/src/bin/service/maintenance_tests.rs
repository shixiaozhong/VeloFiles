// Opt-in service integration. The deployed endpoint and cache are never used.
use super::*;
use quick_search::svc_runtime::scan_fixed_volume;
use quick_search::svc_runtime::{FIXTURE_DIR, fixture_ids, layout_stats};
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::os::windows::fs::MetadataExt;
use std::path::PathBuf;
use windows::Win32::Storage::FileSystem::{FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_FLAG_OVERLAPPED};

fn exchange(svc: &Arc<SharedService>, req: PipeRequest) -> PipeResponse {
    exchange_as(svc, req, 0)
}

fn exchange_as(svc: &Arc<SharedService>, req: PipeRequest, qos: u32) -> PipeResponse {
    use std::os::windows::fs::OpenOptionsExt;
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let name = format!(
        r"\\.\pipe\velofiles-maintenance-{}-{}",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    );
    let wide = to_wide(&name);
    let handle = unsafe {
        CreateNamedPipeW(
            PCWSTR(wide.as_ptr()),
            PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | FILE_FLAG_FIRST_PIPE_INSTANCE,
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
            1,
            65536,
            16384,
            0,
            None,
        )
    };
    assert!(!handle.is_invalid());
    let mut client = OpenOptions::new()
        .custom_flags(qos)
        .read(true)
        .write(true)
        .open(&name)
        .unwrap();
    let raw = handle.0 as usize;
    let service = svc.clone();
    let thread = std::thread::spawn(move || handle_client(raw, service));
    writeln!(client, "{}", serde_json::to_string(&req).unwrap()).unwrap();
    let mut line = String::new();
    BufReader::new(client).read_line(&mut line).unwrap();
    thread.join().unwrap();
    serde_json::from_str(&line).unwrap()
}

struct Fixture(PathBuf);
impl Drop for Fixture {
    fn drop(&mut self) {
        for side in ["left", "right"] {
            let parent = self.0.join(side);
            let child = parent.join("deep");
            let _ = fs::remove_file(child.join("file"));
            let _ = fs::remove_file(child.join("renamed"));
            let _ = fs::remove_dir(child);
            let _ = fs::remove_dir(parent);
        }
        let _ = fs::remove_file(self.0.join("stable").join("fixed"));
        let _ = fs::remove_dir(self.0.join("stable"));
        for i in 0..1024 {
            let _ = fs::remove_file(self.0.join("bulk").join(i.to_string()));
        }
        let _ = fs::remove_dir(self.0.join("bulk"));
        let cache = self.0.join("cache");
        if let Ok(entries) = fs::read_dir(&cache) {
            for entry in entries.flatten() {
                if entry
                    .path()
                    .extension()
                    .is_some_and(|e| e == "bin" || e == "tmp")
                {
                    let _ = fs::remove_file(entry.path());
                }
            }
        }
        let _ = fs::remove_dir(cache);
        let _ = fs::remove_dir(&self.0);
    }
}

fn sync(svc: &Arc<SharedService>, root: &str, cursor: &mut String) -> bool {
    let PipeResponse::FolderSizeChanges { changes } = exchange(
        svc,
        PipeRequest::FolderSizeChanges {
            root: root.into(),
            cursor: cursor.clone(),
        },
    ) else {
        panic!("invalid changes response")
    };
    assert!(!changes.cursor.is_empty());
    *cursor = changes.cursor;
    changes.mft_ready
}

#[test]
#[ignore = "elevated service fixture, reads local NTFS indexes"]
fn live_maintenance() {
    let path = std::env::temp_dir().join(format!("velofiles-maintenance-{}", std::process::id()));
    fs::create_dir(&path).unwrap();
    let _fixture = Fixture(path.clone());
    let root = &path.to_str().unwrap()[..3];
    let [left, right, stable, bulk, cache] =
        ["left", "right", "stable", "bulk", "cache"].map(|name| path.join(name));
    for p in [&left, &right, &stable, &bulk, &cache] {
        fs::create_dir(p).unwrap();
    }
    FIXTURE_DIR.set(cache.clone()).unwrap();
    let deep = left.join("deep");
    let moved = right.join("deep");
    fs::create_dir(&deep).unwrap();
    fs::write(deep.join("file"), b"123").unwrap();
    fs::write(stable.join("fixed"), b"1234567").unwrap();
    let names = [&left, &right, &stable, &bulk].map(|p| p.to_string_lossy().into_owned());
    let (serial, pairs) = fixture_ids(root, &names).unwrap();
    let ids: Vec<_> = pairs.iter().map(|v| v.0).collect();
    assert_eq!(ids.len(), 4);
    let svc = Arc::new(SharedService::new());
    let mut drives = list_fixed_drives(&[])
        .into_iter()
        .filter(|d| d.is_ntfs)
        .collect::<Vec<_>>();
    drives.sort_by_key(|d| !d.root.eq_ignore_ascii_case(root));
    drives.truncate(2);
    let begin = Instant::now();
    {
        let mut corpus = svc.corpus.write().unwrap();
        for drive in &drives {
            let vol = scan_fixed_volume(drive).unwrap();
            assert_ne!(vol.journal_id, 0);
            println!("Search index entries {}", vol.live_count);
            corpus.volumes.push(vol);
        }
        corpus.state = "ready".into();
    }
    println!("Search indexes ready {:?}", begin.elapsed());
    let request = PipeRequest::FolderSizeTotals {
        extended: false,
        root: root.into(),
        serial,
        ids,
    };
    let lookup = || {
        let PipeResponse::FolderSizeTotals { batch } = exchange(&svc, request.clone()) else {
            panic!("invalid totals")
        };
        batch
            .totals
            .into_iter()
            .map(|t| (t.bytes, t.files))
            .collect::<Vec<_>>()
    };
    let mut cursors = vec![String::new(); drives.len()];
    let started = Instant::now();
    loop {
        let mut ready = true;
        for (i, drive) in drives.iter().enumerate() {
            ready &= sync(&svc, &drive.root, &mut cursors[i]);
        }
        if ready {
            break;
        }
        assert!(
            started.elapsed() < Duration::from_secs(160),
            "cold build timed out"
        );
        std::thread::sleep(Duration::from_millis(500));
    }
    println!("Cold layouts {:?}", started.elapsed());
    for vol in &svc.corpus.read().unwrap().volumes {
        println!(
            "Directory count and estimated payload bytes {:?}",
            layout_stats(vol)
        );
    }
    let file = cache.join(format!("{serial:08x}.bin"));
    let previous = fs::metadata(&file).unwrap().last_write_time();
    let cold_cursor =
        quick_search::svc_runtime::fixture_cursor(&svc.corpus.read().unwrap().volumes[0], &file)
            .unwrap();
    let mut check = |label: &str, expected: &[(u64, u32)]| {
        let begin = Instant::now();
        loop {
            let ready = sync(&svc, root, &mut cursors[0]);
            let actual = lookup();
            if actual == expected {
                break;
            }
            assert!(
                actual.iter().all(|a| expected.contains(a)),
                "stale result for {label}: {actual:?}"
            );
            assert!(
                begin.elapsed() < Duration::from_secs(30),
                "{label} timed out ready={ready} values={actual:?}"
            );
            std::thread::sleep(Duration::from_millis(50));
        }
        println!("{label} {:?}", begin.elapsed());
    };
    check("initial", &[(3, 1), (0, 0), (7, 1), (0, 0)]);
    fs::write(deep.join("file"), b"123456789").unwrap();
    check("deep edit", &[(9, 1), (0, 0), (7, 1), (0, 0)]);
    let mut second_cursor = String::new();
    let churn = Instant::now();
    for i in 1..=64 {
        fs::write(deep.join("file"), vec![7u8; i]).unwrap();
        if i % 4 == 0 {
            sync(&svc, root, &mut second_cursor);
        }
    }
    fs::rename(deep.join("file"), deep.join("renamed")).unwrap();
    fs::rename(deep.join("renamed"), deep.join("file")).unwrap();
    check(
        "repeated writes and rename",
        &[(64, 1), (0, 0), (7, 1), (0, 0)],
    );
    println!(
        "64 writes and 16 concurrent journal drains {:?}",
        churn.elapsed()
    );
    fs::write(deep.join("file"), b"123456789").unwrap();
    fs::rename(&deep, &moved).unwrap();
    check("move", &[(0, 0), (9, 1), (7, 1), (0, 0)]);
    for i in 0..1024 {
        fs::write(bulk.join(i.to_string()), b"abcd").unwrap();
    }
    check("create 1024", &[(0, 0), (9, 1), (7, 1), (4096, 1024)]);
    for i in 0..1024 {
        fs::remove_file(bulk.join(i.to_string())).unwrap();
    }
    fs::remove_file(moved.join("file")).unwrap();
    fs::remove_dir(&moved).unwrap();
    let empty = [(0, 0), (0, 0), (7, 1), (0, 0)];
    check("delete 1024 and subtree", &empty);
    let start = Instant::now();
    std::thread::scope(|s| {
        for _ in 0..2 {
            s.spawn(|| {
                for _ in 0..50 {
                    assert_eq!(lookup(), empty);
                }
            });
        }
    });
    println!(
        "100 lookups from two concurrent clients {:?}",
        start.elapsed()
    );
    let wait = Instant::now();
    while fs::metadata(&file).unwrap().last_write_time() == previous {
        check("checkpoint poll", &empty);
        assert!(
            wait.elapsed() < Duration::from_secs(45),
            "checkpoint did not advance"
        );
        std::thread::sleep(Duration::from_secs(2));
    }
    println!("Checkpoint replaced after {:?}", wait.elapsed());
    let persisted =
        quick_search::svc_runtime::fixture_cursor(&svc.corpus.read().unwrap().volumes[0], &file)
            .unwrap();
    assert!(persisted > cold_cursor, "checkpoint cursor did not advance");
    // Drop only the layout state, retain the search corpus as a control.
    for v in &mut svc.corpus.write().unwrap().volumes {
        quick_search::svc_runtime::release_fixture_layout(v);
    }
    fs::write(stable.join("fixed"), b"12345").unwrap();
    check(
        "restore after offline edit",
        &[(0, 0), (0, 0), (5, 1), (0, 0)],
    );
    assert_eq!(
        quick_search::svc_runtime::RESTORED.load(Ordering::Relaxed),
        1
    );
    let mut samples = Vec::new();
    for _ in 0..100 {
        let now = Instant::now();
        assert_eq!(lookup(), [(0, 0), (0, 0), (5, 1), (0, 0)]);
        samples.push(now.elapsed());
    }
    samples.sort_unstable();
    println!(
        "100 post-restart hits, median {:?}, p95 {:?}",
        samples[49], samples[94]
    );
}

#[test]
#[ignore = "elevated ReFS test with an isolated writable fixture directory"]
fn live_refs_maintenance() {
    use quick_search::svc_runtime::{RESTORED, refs_identify, refs_stats, scan_with_sizes};
    let root = std::env::var("VELOFILES_REFS_TEST_ROOT").unwrap();
    let path = PathBuf::from(std::env::var("VELOFILES_REFS_TEST_DIR").unwrap())
        .join(format!("velofiles-maintenance-{}", std::process::id()));
    assert!(path.starts_with(&root));
    fs::create_dir(&path).unwrap();
    let _fixture = Fixture(path.clone());
    let [left, right, stable, bulk, cache] =
        ["left", "right", "stable", "bulk", "cache"].map(|n| path.join(n));
    for p in [&left, &right, &stable, &bulk, &cache] {
        fs::create_dir(p).unwrap();
    }
    FIXTURE_DIR.set(cache.clone()).unwrap();
    let deep = left.join("deep");
    let moved = right.join("deep");
    fs::create_dir(&deep).unwrap();
    fs::write(deep.join("file"), b"123").unwrap();
    fs::write(stable.join("fixed"), b"1234567").unwrap();
    let names = [&left, &right, &stable, &bulk].map(|p| p.to_string_lossy().into_owned());
    let (serial, pairs) = refs_identify(&root, &names).unwrap();
    let ids: Vec<_> = pairs.into_iter().map(|v| v.0).collect();
    assert_eq!(ids.len(), 4);
    assert_eq!(
        ids.iter().collect::<std::collections::HashSet<_>>().len(),
        4
    );
    let drive = list_fixed_drives(std::slice::from_ref(&root))
        .into_iter()
        .next()
        .unwrap();
    assert!(!drive.is_ntfs);
    let svc = Arc::new(SharedService::new());
    let begin = Instant::now();
    {
        let vol = scan_with_sizes(&drive, true).unwrap();
        println!(
            "ReFS cold search and sizes {:?}, entries {}, directory stats {:?}",
            begin.elapsed(),
            vol.live_count,
            refs_stats(&vol)
        );
        assert_ne!(vol.journal_id, 0);
        assert!(refs_stats(&vol).is_some(), "missing combined scan");
        let mut corpus = svc.corpus.write().unwrap();
        corpus.volumes.push(vol);
        corpus.state = "ready".into();
    }
    let file = cache.join(format!("refs-{serial:016x}.bin"));
    let req = PipeRequest::RefsFolderSizeTotals {
        extended: false,
        root: root.clone(),
        serial,
        ids: ids.clone(),
    };
    let lookup = || {
        let PipeResponse::RefsFolderSizeTotals { batch } = exchange(&svc, req.clone()) else {
            panic!("unexpected response")
        };
        batch
            .totals
            .into_iter()
            .map(|t| (t.id, (t.bytes, t.files)))
            .collect::<Vec<_>>()
    };
    let mut cursor = String::new();
    let mut check = |label: &str, expected: [(u64, u32); 4]| {
        let start = Instant::now();
        loop {
            let ready = sync(&svc, &root, &mut cursor);
            let actual = lookup();
            for (id, value) in &actual {
                assert_eq!(
                    *value,
                    expected[ids.iter().position(|v| v == id).unwrap()],
                    "stale result in {label}"
                );
            }
            if actual.len() == 4 && file.is_file() {
                break;
            }
            assert!(
                start.elapsed() < Duration::from_secs(50),
                "{label}: ready={ready} hits={} saved={}",
                actual.len(),
                file.is_file()
            );
            std::thread::sleep(Duration::from_millis(30));
        }
        if !label.is_empty() {
            println!("{label} {:?}", start.elapsed());
        }
    };
    check(
        "First verified lookup and save",
        [(3, 1), (0, 0), (7, 1), (0, 0)],
    );
    let cold =
        quick_search::svc_runtime::fixture_cursor(&svc.corpus.read().unwrap().volumes[0], &file)
            .unwrap();
    println!("Snapshot bytes {}", fs::metadata(&file).unwrap().len());
    let stamp = fs::metadata(&file).unwrap().last_write_time();
    fs::write(deep.join("file"), b"123456789").unwrap();
    check("Edit", [(9, 1), (0, 0), (7, 1), (0, 0)]);
    fs::rename(&deep, &moved).unwrap();
    check("Move", [(0, 0), (9, 1), (7, 1), (0, 0)]);
    for i in 0..1024 {
        fs::write(bulk.join(i.to_string()), b"abcd").unwrap();
    }
    check("Create 1024", [(0, 0), (9, 1), (7, 1), (4096, 1024)]);
    for i in 0..1024 {
        fs::remove_file(bulk.join(i.to_string())).unwrap();
    }
    fs::remove_file(moved.join("file")).unwrap();
    fs::remove_dir(&moved).unwrap();
    check("Delete 1024 and subtree", [(0, 0), (0, 0), (7, 1), (0, 0)]);
    let wait = Instant::now();
    while fs::metadata(&file).unwrap().last_write_time() == stamp {
        check("", [(0, 0), (0, 0), (7, 1), (0, 0)]);
        assert!(wait.elapsed() < Duration::from_secs(50), "no checkpoint");
        std::thread::sleep(Duration::from_millis(500));
    }
    let latest =
        quick_search::svc_runtime::fixture_cursor(&svc.corpus.read().unwrap().volumes[0], &file)
            .unwrap();
    assert!(latest > cold);
    println!("Persisted new checkpoint");
    quick_search::svc_runtime::release_fixture_layout(&mut svc.corpus.write().unwrap().volumes[0]);
    fs::write(stable.join("fixed"), b"12345").unwrap();
    check(
        "Restore after offline edit",
        [(0, 0), (0, 0), (5, 1), (0, 0)],
    );
    assert_eq!(RESTORED.load(Ordering::Relaxed), 1);
    let mut hits = Vec::new();
    for _ in 0..100 {
        let now = Instant::now();
        let values = lookup();
        assert_eq!(values.len(), 4);
        assert_eq!(values[2].1, (5, 1));
        hits.push(now.elapsed());
    }
    hits.sort_unstable();
    println!("100 hits median {:?} p95 {:?}", hits[49], hits[94]);
    let PipeResponse::RefsFolderSizeTotals { batch } = exchange(
        &svc,
        PipeRequest::RefsFolderSizeTotals {
            extended: false,
            root,
            serial: serial ^ 1,
            ids,
        },
    ) else {
        panic!()
    };
    assert!(batch.totals.is_empty());
}

mod workloads {
    use super::*;
    include!("workload_tests.rs");
}

#[path = "search_snapshot_tests.rs"]
mod search_snapshots;

#[path = "session_tests.rs"]
mod sessions;

#[path = "search_access_tests.rs"]
mod access;
