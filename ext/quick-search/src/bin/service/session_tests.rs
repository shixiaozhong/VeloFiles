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

#[test]
fn first_pipe_instance_refuses_squatted_pipe() {
    let name = format!(r"\\.\pipe\velofiles-squat-test-{}", std::process::id());
    let wide = to_wide(&name);
    let squatter = unsafe {
        CreateNamedPipeW(
            PCWSTR(wide.as_ptr()),
            PIPE_ACCESS_DUPLEX,
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
            2,
            4096,
            4096,
            0,
            None,
        )
    };
    assert!(!squatter.is_invalid());
    let attempt = create_pipe_instance(&wide, true);
    unsafe {
        let _ = CloseHandle(squatter);
    }
    assert!(
        attempt.is_err(),
        "service must refuse to attach to a pre-existing squatted pipe"
    );
}

#[test]
fn oversized_and_stalled_clients_are_bounded() {
    let svc = Arc::new(SharedService::new());

    // 1. Oversized request returns an error without unbounded buffering.
    let big_pipe = format!(r"\\.\pipe\velofiles-big-test-{}", std::process::id());
    let big_wide = to_wide(&big_pipe);
    let h_big = create_pipe_instance(&big_wide, true).unwrap();
    let mut client = OpenOptions::new()
        .read(true)
        .write(true)
        .open(&big_pipe)
        .unwrap();
    let raw = h_big.0 as usize;
    let svc_clone = Arc::clone(&svc);
    let worker = std::thread::spawn(move || {
        handle_client_with_limits(
            raw,
            svc_clone,
            128,
            Duration::from_secs(2),
            Duration::from_secs(2),
            Duration::from_millis(200),
        );
    });
    let payload = "x".repeat(512) + "\n";
    let _ = client.write_all(payload.as_bytes());
    let mut reply = String::new();
    let _ = BufReader::new(client).read_line(&mut reply);
    worker.join().unwrap();
    let parsed: PipeResponse = serde_json::from_str(reply.trim()).unwrap();
    assert!(matches!(
        parsed,
        PipeResponse::Error { message } if message.contains("maximum size")
    ));

    // 2. Stalled client that never sends a newline times out cleanly.
    let slow_pipe = format!(r"\\.\pipe\velofiles-slow-test-{}", std::process::id());
    let slow_wide = to_wide(&slow_pipe);
    let h_slow = create_pipe_instance(&slow_wide, true).unwrap();
    let _stalled_client = OpenOptions::new()
        .read(true)
        .write(true)
        .open(&slow_pipe)
        .unwrap();
    let raw_slow = h_slow.0 as usize;
    let svc_slow = Arc::clone(&svc);
    let start = Instant::now();
    let slow_worker = std::thread::spawn(move || {
        handle_client_with_limits(
            raw_slow,
            svc_slow,
            1024,
            Duration::from_millis(100),
            Duration::from_millis(100),
            Duration::from_millis(100),
        );
    });
    slow_worker.join().unwrap();
    assert!(
        start.elapsed() < Duration::from_secs(2),
        "stalled pipe worker must time out promptly"
    );

    // 3. Worker permit enforces MAX_IPC_WORKERS cap and releases cleanly on drop.
    let mut permits = Vec::new();
    while let Some(p) = WorkerPermit::try_acquire() {
        permits.push(p);
    }
    assert_eq!(permits.len(), MAX_IPC_WORKERS);
    assert!(WorkerPermit::try_acquire().is_none());
    permits.pop();
    assert!(WorkerPermit::try_acquire().is_some());
}
