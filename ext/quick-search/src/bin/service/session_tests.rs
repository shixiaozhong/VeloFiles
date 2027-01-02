use super::*;
use quick_search::svc_runtime::refs_identify;

#[test]
#[ignore = "elevated isolated NTFS and ReFS session modes"]
fn live_modes() {
    let pid = std::process::id();
    let nt = std::env::temp_dir().join(format!("vf-session-{pid}"));
    let re = PathBuf::from(std::env::var_os("VELOFILES_REFS_TEST_DIR").unwrap())
        .join(format!("vf-session-{pid}"));
    fs::create_dir(&nt).unwrap();
    let _a = Fixture(nt.clone());
    fs::create_dir(&re).unwrap();
    let _b = Fixture(re.clone());
    let cache = nt.join("cache");
    fs::create_dir(&cache).unwrap();
    FIXTURE_DIR.set(cache.clone()).unwrap();
    let names = re.join("cache");
    fs::create_dir(&names).unwrap();
    quick_search::svc_runtime::SEARCH_FIXTURE_DIR
        .set(names.clone())
        .unwrap();
    let roots = [&nt, &re].map(|p| p.to_str().unwrap()[..3].to_string());
    assert_ne!(roots[0], roots[1]);
    let dirs = [&nt, &re].map(|p| p.join("stable"));
    for dir in &dirs {
        fs::create_dir(dir).unwrap();
        fs::write(dir.join("fixed"), b"1234567").unwrap();
    }
    let svc = Arc::new(SharedService::new());
    svc.test_drives.set(roots.to_vec()).unwrap();
    let mode = |search, folder_sizes| {
        let start = Instant::now();
        loop {
            let PipeResponse::Status {
                state,
                indexed_files,
                indexed_volumes,
                ..
            } = exchange(
                &svc,
                PipeRequest::Session {
                    search,
                    folder_sizes,
                    idle: false,
                },
            )
            else {
                panic!("bad session reply")
            };
            if state == "ready" || (!search && !folder_sizes && state == "standby") {
                assert_eq!(indexed_files > 0, search);
                assert_eq!(
                    indexed_volumes.len(),
                    if search || folder_sizes { 2 } else { 0 }
                );
                println!(
                    "search={search} sizes={folder_sizes} state={state} files={indexed_files} startup={:?}",
                    start.elapsed()
                );
                return;
            }
            assert!(start.elapsed() < Duration::from_secs(160), "state {state}");
            std::thread::sleep(Duration::from_millis(100));
        }
    };
    let (serial, ids) = fixture_ids(&roots[0], &[dirs[0].to_string_lossy().into_owned()]).unwrap();
    let a = PipeRequest::FolderSizeTotals {
        root: roots[0].clone(),
        serial,
        ids: vec![ids[0].0],
        extended: false,
    };
    let (serial, ids) =
        refs_identify(&roots[1], &[dirs[1].to_string_lossy().into_owned()]).unwrap();
    let b = PipeRequest::RefsFolderSizeTotals {
        root: roots[1].clone(),
        serial,
        ids: vec![ids[0].0],
        extended: false,
    };
    let mut cursors = [String::new(), String::new()];
    let mut check = |bytes| {
        let start = Instant::now();
        loop {
            let mut ok = true;
            for (ix, req) in [&a, &b].into_iter().enumerate() {
                let ready = sync(&svc, &roots[ix], &mut cursors[ix]);
                let answer = match exchange(&svc, req.clone()) {
                    PipeResponse::FolderSizeTotals { batch } => {
                        batch.totals.first().map(|t| (t.bytes, t.files))
                    }
                    PipeResponse::RefsFolderSizeTotals { batch } => {
                        batch.totals.first().map(|t| (t.bytes, t.files))
                    }
                    _ => panic!("invalid batch"),
                };
                if let Some(v) = answer {
                    assert_eq!(v, (bytes, 1));
                }
                ok &= ready && answer.is_some();
            }
            if ok {
                println!("both totals={bytes} in {:?}", start.elapsed());
                return;
            }
            assert!(start.elapsed() < Duration::from_secs(165));
            std::thread::sleep(Duration::from_millis(350));
        }
    };
    mode(false, true);
    check(7);
    for dir in &dirs {
        fs::write(dir.join("fixed"), b"12345678901").unwrap();
    }
    check(11);
    assert!(
        svc.corpus
            .read()
            .unwrap()
            .volumes
            .iter()
            .all(|v| v.entries.is_empty() && v.dirs.is_empty() && v.name_arena.is_empty())
    );
    assert_eq!(fs::read_dir(&names).unwrap().count(), 0);
    mode(false, false);
    mode(false, true);
    check(11);
    assert!(matches!(
        exchange(&svc, PipeRequest::ResetSizes),
        PipeResponse::Ack { .. }
    ));
    assert_eq!(fs::read_dir(&cache).unwrap().count(), 0);
    check(11);
    mode(true, true);
    assert_eq!(fs::read_dir(&names).unwrap().count(), 2);
    check(11);
    mode(true, false);
    assert!(
        svc.corpus.read().unwrap().volumes.iter().all(
            |v| layout_stats(v).is_none() && quick_search::svc_runtime::refs_stats(v).is_none()
        )
    );
    mode(false, true);
    mode(false, false);
    let PipeResponse::Cache { bytes } = exchange(&svc, PipeRequest::Inspect) else {
        panic!("cache")
    };
    let actual = [&cache, &names]
        .into_iter()
        .flat_map(|dir| fs::read_dir(dir).unwrap().flatten())
        .map(|e| e.metadata().unwrap().len())
        .sum::<u64>();
    assert!(bytes > 0);
    assert_eq!(bytes, actual);
    assert!(matches!(
        exchange(&svc, PipeRequest::ClearCache),
        PipeResponse::Cache { bytes: 0 }
    ));
    assert_eq!(fs::read_dir(&cache).unwrap().count(), 0);
    assert_eq!(fs::read_dir(&names).unwrap().count(), 0);
    assert!(svc.is_standby.load(Ordering::Acquire));
    println!("cache clearance and standby verified");
}

#[test]
fn passive_size_status_round_trips_over_the_test_pipe() {
    let svc = Arc::new(SharedService::new());
    svc.corpus
        .write()
        .unwrap()
        .volumes
        .push(VolumeIndex::new("F:".into()));
    assert!(matches!(
        exchange(&svc, PipeRequest::Ping),
        PipeResponse::Status {
            folder_size_index: None,
            ..
        }
    ));
    svc.want_sizes.store(true, Ordering::Release);
    let PipeResponse::Status {
        folder_size_index: Some(status),
        ..
    } = exchange(&svc, PipeRequest::Ping)
    else {
        panic!("missing size status")
    };
    assert_eq!(status.scan, [r"F:\"]);
    assert!(svc.is_standby.load(Ordering::Acquire));
}
