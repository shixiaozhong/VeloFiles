use super::*;
use quick_search::svc_runtime::load_volumes;

#[test]
#[ignore = "isolated elevated NTFS and ReFS search snapshot acceptance"]
fn live_search_snapshots() {
    let pid = std::process::id();
    let base = std::env::temp_dir().join(format!("vf-search-cache-{pid}"));
    fs::create_dir(&base).unwrap();
    let _cache = Fixture(base.clone());
    let cache = base.join("cache");
    fs::create_dir(&cache).unwrap();
    FIXTURE_DIR.set(cache.clone()).unwrap();
    let refs = PathBuf::from(std::env::var_os("VELOFILES_REFS_TEST_DIR").unwrap());
    let mut drives = Vec::new();
    let mut tokens = Vec::new();
    for (dir, ntfs) in [(refs, false), (std::env::temp_dir(), true)] {
        let token = format!("vfsearch{pid}{}", if ntfs { "nt" } else { "re" });
        let path = dir.join(&token);
        fs::create_dir(&path).unwrap();
        let _fixture = Fixture(path.clone());
        let [left, right, stable] = ["left", "right", "stable"].map(|p| path.join(p));
        for p in [&left, &right, &stable] {
            fs::create_dir(p).unwrap();
        }
        let deep = left.join("deep");
        let moved = right.join("deep");
        fs::create_dir(&deep).unwrap();
        fs::write(deep.join("file"), b"123").unwrap();
        fs::write(stable.join("fixed"), b"old").unwrap();
        let root = path.to_str().unwrap()[..3].to_owned();
        let drive = list_fixed_drives(std::slice::from_ref(&root))
            .into_iter()
            .find(|d| d.root.eq_ignore_ascii_case(&root))
            .unwrap();
        assert_eq!(drive.is_ntfs, ntfs);
        let prefix = if ntfs { "ntfs-" } else { "refs-" };
        for phase in ["cold", "offline", "warm", "corrupt", "forced"] {
            if ntfs && matches!(phase, "corrupt" | "forced") {
                continue;
            }
            let snapshot = || {
                fs::read_dir(&cache)
                    .unwrap()
                    .flatten()
                    .find(|e| e.file_name().to_string_lossy().starts_with(prefix))
                    .unwrap()
                    .path()
            };
            if phase == "offline" {
                fs::rename(&deep, &moved).unwrap();
                fs::remove_file(stable.join("fixed")).unwrap();
                fs::remove_dir(&stable).unwrap();
                fs::write(moved.join("renamed"), b"new").unwrap();
            }
            if phase == "corrupt" {
                fs::write(snapshot(), b"truncated").unwrap();
            }
            let begin = Instant::now();
            let vol = load_volumes(
                std::slice::from_ref(&drive),
                phase == "offline",
                phase == "forced",
                &|| true,
            )
            .pop()
            .unwrap()
            .unwrap();
            let elapsed = begin.elapsed();
            let (used, baseline, names) = vol.search_payload();
            println!(
                "{root} phase={phase} restore={} elapsed_ms={} entries={} core_bytes={used} baseline_bytes={baseline} arena_bytes={names} files={}",
                vol.restored_search,
                elapsed.as_millis(),
                vol.live_count,
                fs::read_dir(&cache).unwrap().count()
            );
            assert_eq!(vol.restored_search, matches!(phase, "offline" | "warm"));
            let len = fs::metadata(snapshot()).unwrap().len();
            assert!(len > 1024);
            let mut paths = vol
                .entries
                .iter()
                .filter(|r| {
                    !r.is_deleted() && matches!(vol.record_name(r), "file" | "renamed" | "fixed")
                })
                .filter_map(|r| vol.resolve_paths(r))
                .map(|p| PathBuf::from(p.0))
                .filter(|p| p.starts_with(&path))
                .collect::<Vec<_>>();
            paths.sort();
            let expected = if phase == "cold" {
                vec![deep.join("file"), stable.join("fixed")]
            } else {
                vec![moved.join("file"), moved.join("renamed")]
            };
            assert_eq!(paths, expected);
            let svc = Arc::new(SharedService::new());
            {
                let mut guard = svc.corpus.write().unwrap();
                guard.volumes.push(vol);
                guard.state = "ready".into();
            }
            let query_start = Instant::now();
            let PipeResponse::Search {
                items, elapsed_ms, ..
            } = exchange(
                &svc,
                PipeRequest::Search {
                    query: token.clone(),
                    scope: "all".into(),
                    current_dir: String::new(),
                    limit: 80,
                },
            )
            else {
                panic!("missing search response")
            };
            assert!(items.iter().any(|h| std::path::Path::new(&h.path) == path));
            println!(
                "{root} snapshot_bytes={len} search_ms={elapsed_ms} isolated_pipe_ms={} names_verified=true",
                query_start.elapsed().as_millis()
            );
        }
        tokens.push(token);
        drives.push(drive);
    }
    // Both fixture trees have just been removed offline. No stale name
    // should survive publication even if the volume workers finish apart.
    let begin = Instant::now();
    let restored = load_volumes(&drives, false, false, &|| true);
    let elapsed = begin.elapsed();
    assert_eq!(restored.len(), 2);
    for (result, token) in restored.into_iter().zip(tokens) {
        let v = result.unwrap();
        assert!(v.restored_search, "{} missed parallel reload", v.root);
        assert!(
            !v.entries
                .iter()
                .any(|r| !r.is_deleted() && v.record_name(r) == token)
        );
    }
    println!(
        "parallel_restore_ms={} both_deleted_trees_verified=true",
        elapsed.as_millis()
    );
}
