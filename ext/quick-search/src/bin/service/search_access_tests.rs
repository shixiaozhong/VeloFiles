use super::*;
use std::path::Path;
use windows::Win32::Storage::FileSystem::{SECURITY_IDENTIFICATION, SECURITY_SQOS_PRESENT};

fn request(query: &str, limit: u32) -> PipeRequest {
    PipeRequest::Search {
        query: query.into(),
        scope: "all".into(),
        current_dir: String::new(),
        limit,
    }
}
fn paths(response: PipeResponse) -> Vec<PathBuf> {
    let PipeResponse::Search { items, .. } = response else {
        panic!("missing response")
    };
    items.into_iter().map(|h| PathBuf::from(h.path)).collect()
}

#[test]
fn impersonation_and_stale_candidates() {
    let name = format!("vfpipe{}item", std::process::id());
    let dir = std::env::temp_dir().join(&name);
    fs::create_dir(&dir).unwrap();
    let _cleanup = Fixture(dir.clone());
    let path = dir.to_str().unwrap();
    let mut vol = VolumeIndex::new(path[..3].into());
    for n in 0..90 {
        vol.upsert_relative_path(&format!("missing{n}\\{name}"), true);
    }
    vol.upsert_relative_path(&path[3..], true);
    let svc = Arc::new(SharedService::new());
    let mut guard = svc.corpus.write().unwrap();
    guard.volumes.push(vol);
    guard.state = "ready".into();
    drop(guard);
    let req = request(&name, 1);
    assert_eq!(
        paths(exchange(&svc, req.clone())),
        std::slice::from_ref(&dir)
    );
    let qos = SECURITY_SQOS_PRESENT.0 | SECURITY_IDENTIFICATION.0;
    assert!(paths(exchange_as(&svc, req.clone(), qos)).is_empty());
    assert_eq!(
        paths(exchange(&svc, req.clone())),
        std::slice::from_ref(&dir)
    );
    fs::remove_dir(dir).unwrap();
    assert!(paths(exchange(&svc, req)).is_empty());
}

// Deny only read-data/list-directory on a disposable object, never inherited.
// The same client must see changes immediately without a snapshot rebuild.
fn acl(path: &Path, deny: bool) -> bool {
    let tool = PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32/icacls.exe");
    let args = if deny {
        ["/deny", "*S-1-1-0:(RD)"]
    } else {
        ["/remove:d", "*S-1-1-0"]
    };
    std::process::Command::new(tool)
        .arg(path)
        .args(args)
        .output()
        .unwrap()
        .status
        .success()
}
struct Tree {
    base: PathBuf,
    key: String,
}
impl Tree {
    fn create(dir: &Path, label: &str) -> Self {
        let key = format!("vfaccess{}{}", std::process::id(), label);
        let base = dir.join(format!("vf-isolated-{}-{label}", std::process::id()));
        fs::create_dir(&base).unwrap();
        let tree = Self { base, key };
        fs::create_dir(tree.base.join("blocked")).unwrap();
        for n in 0..80 {
            fs::write(tree.blocked(n), b"test").unwrap();
        }
        fs::write(tree.readable(), b"test").unwrap();
        tree
    }
    fn blocked(&self, n: usize) -> PathBuf {
        self.base
            .join("blocked")
            .join(format!("{}{n:02}", self.key))
    }
    fn readable(&self) -> PathBuf {
        self.base.join(format!("{}-accessible.txt", self.key))
    }
}
impl Drop for Tree {
    fn drop(&mut self) {
        let _ = acl(&self.base.join("blocked"), false);
        let _ = acl(&self.readable(), false);
        for n in 0..80 {
            let _ = fs::remove_file(self.blocked(n));
        }
        let _ = fs::remove_file(self.readable());
        let _ = fs::remove_dir(self.base.join("blocked"));
        let _ = fs::remove_dir(&self.base);
    }
}
#[test]
#[ignore = "isolated NTFS/ReFS search permissions and recovery"]
fn live_access() {
    let nt = std::env::temp_dir().join(format!("vf-access-{}", std::process::id()));
    fs::create_dir(&nt).unwrap();
    let _fixture = Fixture(nt.clone());
    let names = nt.join("cache");
    fs::create_dir(&names).unwrap();
    quick_search::svc_runtime::SEARCH_FIXTURE_DIR
        .set(names)
        .unwrap();
    let re = PathBuf::from(std::env::var_os("VELOFILES_REFS_TEST_DIR").unwrap());
    let trees = [Tree::create(&nt, "nt"), Tree::create(&re, "re")];
    let drives = trees
        .each_ref()
        .map(|t| t.base.to_str().unwrap()[..3].to_string());
    assert_ne!(drives[0], drives[1]);
    let svc = Arc::new(SharedService::new());
    svc.test_drives.set(drives.to_vec()).unwrap();
    let connect = || {
        let now = Instant::now();
        loop {
            let PipeResponse::Status {
                state,
                filtered_search,
                indexed_volumes,
                indexed_files,
                ..
            } = exchange(
                &svc,
                PipeRequest::SearchSession {
                    folder_sizes: false,
                    idle: false,
                },
            )
            else {
                panic!("session")
            };
            assert!(filtered_search);
            if state == "ready" {
                assert_eq!(indexed_volumes.len(), 2);
                println!(
                    "connected volumes=2 entries={indexed_files} in {:?}",
                    now.elapsed()
                );
                break;
            }
            assert!(now.elapsed() < Duration::from_secs(120), "state={state}");
            std::thread::sleep(Duration::from_millis(150));
        }
    };
    connect();
    for (drive, tree) in drives.iter().zip(&trees) {
        let search = |limit| paths(exchange(&svc, request(&tree.key, limit)));
        assert_eq!(search(100).len(), 81);
        assert!(acl(&tree.base.join("blocked"), true));
        let now = Instant::now();
        assert_eq!(search(1), [tree.readable()]);
        println!("{drive} hidden=80 refill=1 elapsed={:?}", now.elapsed());
        assert_eq!(search(100), [tree.readable()]);
        assert!(acl(&tree.readable(), true));
        assert!(search(100).is_empty());
        assert!(acl(&tree.readable(), false));
        assert_eq!(search(100), [tree.readable()]);
        println!("{drive} file and parent ACL changes verified");
    }
    let close = || {
        let response = exchange(
            &svc,
            PipeRequest::Session {
                search: false,
                folder_sizes: false,
                idle: true,
            },
        );
        assert!(matches!(response, PipeResponse::Status { state, .. } if state == "standby"));
    };
    close();
    connect();
    for tree in &trees {
        assert_eq!(
            paths(exchange(&svc, request(&tree.key, 100))),
            [tree.readable()]
        );
    }
    // Simulate failed volume enumeration after an established session. The next
    // eligible heartbeat must start a scan without an explicit rebuild.
    svc.corpus.write().unwrap().state = "error".into();
    svc.sessions.lock().unwrap().next_retry_ms = 0;
    let before = svc.epoch.load(Ordering::Acquire);
    connect();
    assert!(svc.epoch.load(Ordering::Acquire) > before);
    for tree in &trees {
        assert_eq!(
            paths(exchange(&svc, request(&tree.key, 100))),
            [tree.readable()]
        );
    }
    close();
    println!("standby, reconnect, failed scan recovery and filtered reload verified");
}

#[test]
#[ignore = "elevated isolated NTFS and ReFS journal recovery"]
fn live_journal_recovery() {
    let pid = std::process::id();
    let nt = std::env::temp_dir().join(format!("vf-recovery-{pid}"));
    let re = PathBuf::from(std::env::var_os("VELOFILES_REFS_TEST_DIR").unwrap())
        .join(format!("vf-recovery-{pid}"));
    fs::create_dir(&nt).unwrap();
    let _nt = Fixture(nt.clone());
    fs::create_dir(&re).unwrap();
    let _re = Fixture(re.clone());
    let roots = [&nt, &re].map(|p| p.to_str().unwrap()[..3].to_string());
    assert_ne!(roots[0], roots[1]);
    for p in [&nt, &re] {
        fs::create_dir(p.join("cache")).unwrap();
        fs::create_dir(p.join("stable")).unwrap();
        fs::write(p.join("stable/fixed"), b"seed").unwrap();
    }
    FIXTURE_DIR.set(re.join("cache")).unwrap();
    quick_search::svc_runtime::SEARCH_FIXTURE_DIR
        .set(nt.join("cache"))
        .unwrap();
    let svc = Arc::new(SharedService::new());
    svc.test_drives.set(roots.to_vec()).unwrap();
    *quick_search::svc_runtime::FAIL_INITIAL_SCAN.lock().unwrap() = Some(roots[1].clone());
    let partial_epoch = std::cell::Cell::new(None);
    let wait = |search| {
        let start = Instant::now();
        loop {
            let PipeResponse::Status {
                state,
                indexed_volumes,
                resyncing_volumes,
                indexed_files,
                service_build,
                ..
            } = exchange(
                &svc,
                PipeRequest::Session {
                    search,
                    folder_sizes: true,
                    idle: true,
                },
            )
            else {
                panic!("bad session")
            };
            assert_eq!(
                service_build,
                Some(quick_search::svc_runtime::BUNDLED_SERVICE_BUILD)
            );
            if search
                && state == "ready"
                && partial_epoch.get().is_none()
                && resyncing_volumes.as_deref() == Some(&roots[1..])
            {
                assert_eq!(indexed_volumes, &roots[..1]);
                assert!(
                    paths(exchange(&svc, request(&format!("vf-recovery-{pid}"), 10))).contains(&nt)
                );
                partial_epoch.set(Some(svc.epoch.load(Ordering::Acquire)));
            }
            if state == "ready" && resyncing_volumes.is_none() {
                assert_eq!(indexed_volumes.len(), 2);
                assert_eq!(indexed_files > 0, search);
                break;
            }
            assert!(
                start.elapsed() < Duration::from_secs(150),
                "state={state} pending={resyncing_volumes:?}"
            );
            std::thread::sleep(Duration::from_millis(150));
        }
        start.elapsed()
    };
    println!("cold start with first ReFS scan failed {:?}", wait(true));
    assert_eq!(partial_epoch.get(), Some(svc.epoch.load(Ordering::Acquire)));
    assert!(matches!(
        exchange(&svc, PipeRequest::Ping),
        PipeResponse::Status {
            recovery_revision: Some(1),
            ..
        }
    ));
    println!("healthy NTFS stayed searchable, ReFS retried in same generation");
    let find = |name: &str| paths(exchange(&svc, request(name, 10)));
    let key = format!("journalcanary{pid}");
    struct Sample(PathBuf);
    impl Drop for Sample {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.0);
        }
    }
    let samples = [&nt, &re].map(|p| Sample(p.join("stable").join(format!("{key}.txt"))));
    for ix in 0..2 {
        let root = &roots[ix];
        let other = &roots[1 - ix];
        let epoch = svc.epoch.load(Ordering::Acquire);
        {
            let mut g = svc.corpus.write().unwrap();
            let vol = g.volumes.iter_mut().find(|v| &v.root == root).unwrap();
            assert_ne!(vol.journal_id, 0);
            if ix == 0 {
                vol.journal_id ^= 1 << 60;
            } else {
                vol.next_usn = 0;
            }
            assert!(poll_usn_updates(vol).is_none());
            assert!(vol.is_resyncing());
            assert_eq!(vol.live_count, 0);
        }
        let PipeResponse::Status {
            state,
            indexed_volumes,
            resyncing_volumes,
            ..
        } = exchange(&svc, PipeRequest::Ping)
        else {
            panic!("no status")
        };
        assert_eq!(state, "ready");
        assert_eq!(indexed_volumes, std::slice::from_ref(other));
        assert_eq!(resyncing_volumes.unwrap(), std::slice::from_ref(root));
        // The other volume stays searchable while the replacement is being built.
        let visible = find(&format!("vf-recovery-{pid}"));
        assert!(visible.iter().any(|p| p == [&nt, &re][1 - ix]));
        assert!(!visible.iter().any(|p| p == [&nt, &re][ix]));
        fs::write(&samples[ix].0, b"created during recovery").unwrap();
        println!("{root} recovered in {:?}", wait(true));
        assert_eq!(svc.epoch.load(Ordering::Acquire), epoch);
        assert!(find(&key).contains(&samples[ix].0));
    }
    let mut hits = find(&key);
    hits.sort();
    let mut expected = samples.each_ref().map(|s| s.0.clone());
    expected.sort();
    assert_eq!(hits, expected);
    println!("both new files found once each");
    assert!(matches!(
        exchange(&svc, PipeRequest::Ping),
        PipeResponse::Status {
            recovery_revision: Some(3),
            ..
        }
    ));
    let check = |dir: &Path| {
        let target = dir.join(format!("{key}.txt"));
        let start = Instant::now();
        loop {
            let hits = find(&key);
            if hits.len() == 2 && hits.contains(&target) && hits.contains(&samples[0].0) {
                break;
            }
            assert!(
                start.elapsed() < Duration::from_secs(12),
                "live move did not converge"
            );
            std::thread::sleep(Duration::from_millis(120));
        }
    };
    let from = re.join("stable");
    let renamed = re.join("renamed");
    let parent = re.join("container");
    let moved = parent.join("renamed");
    fs::create_dir(&parent).unwrap();
    fs::rename(&from, &renamed).unwrap();
    check(&renamed);
    fs::create_dir(&from).unwrap();
    fs::rename(&renamed, &moved).unwrap();
    check(&moved);
    fs::remove_dir(&from).unwrap();
    fs::rename(&moved, &from).unwrap();
    check(&from);
    fs::remove_dir(&parent).unwrap();
    println!("live rename, old path reuse, cross-parent move and restoration passed");
    // A joint session should still leave unopened drives cold.
    let sizes =
        || quick_search::svc_runtime::size_index_status(&svc.corpus.read().unwrap().volumes);
    assert_eq!(sizes().pending.len(), 2);
    let mut cursor = String::new();
    let start = Instant::now();
    while !sync(&svc, &roots[0], &mut cursor) {
        assert!(start.elapsed() < Duration::from_secs(120));
        std::thread::sleep(Duration::from_millis(200));
    }
    let status = sizes();
    assert_eq!(status.ready, roots[..1]);
    assert_eq!(status.pending, roots[1..]);
    println!("requested NTFS size table ready, unopened ReFS size table still pending");
    // Metadata-only recovery must not build search tables.
    wait(false);
    {
        let mut g = svc.corpus.write().unwrap();
        for vol in &mut g.volumes {
            vol.request_resync();
            assert!(vol.is_resyncing());
        }
    }
    println!("sizes only {:?}", wait(false));
    assert!(
        svc.corpus
            .read()
            .unwrap()
            .volumes
            .iter()
            .all(|v| v.entries.is_empty() && v.journal_id != 0)
    );
    svc.enter_standby();
}
