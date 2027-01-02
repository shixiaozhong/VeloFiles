// Opt in only: compare private service replies with read-only, independent
// walks of real development trees. Never print user filenames.
use quick_search::svc_runtime::{Checked, refs_identify, refs_stats, scan_with_sizes};
use std::path::Path;
use windows::Win32::System::Threading::{GetCurrentProcess, GetProcessIoCounters, IO_COUNTERS};

fn read_bytes() -> u64 {
    let mut io = IO_COUNTERS::default();
    unsafe { GetProcessIoCounters(GetCurrentProcess(), &mut io) }.unwrap();
    io.ReadTransferCount
}

fn walk_total(path: &Path) -> Option<(u64, u32, u32)> {
    let mut pending = vec![path.to_owned()];
    let (mut bytes, mut files, mut dirs) = (0u64, 0, 0);
    while let Some(parent) = pending.pop() {
        dirs += 1;
        for e in fs::read_dir(parent).ok()? {
            let entry = e.ok()?;
            let meta = entry.metadata().ok()?;
            // The service never counts through junctions or symlinks.
            // Unknown reparse tags are ineligible for a service hit.
            if meta.file_attributes() & 0x400 != 0 {
                continue;
            }
            if meta.is_dir() {
                pending.push(entry.path());
            } else {
                bytes = bytes.checked_add(meta.len())?;
                files += 1;
            }
        }
    }
    Some((bytes, files, dirs))
}

fn two_pass<I: Copy + Eq + std::fmt::Debug>(
    ids: &[(I, usize)],
    mut request: impl FnMut(Vec<I>, bool) -> Checked<I>,
) -> Vec<(usize, u64, u32)> {
    let mut totals = Vec::new();
    let mut retry = Vec::new();
    let start = Instant::now();
    for extended in [false, true] {
        let mut calls = 0;
        let mut rechecked = 0;
        let mut checks = 0;
        let mut micros = 0;
        let mut unavailable = 0;
        let mut denied = 0;
        let mut deferred = 0;
        let page = if extended {
            std::mem::take(&mut retry)
        } else {
            ids.iter().map(|i| i.0).collect::<Vec<_>>()
        };
        for group in page.chunks(if extended { 1 } else { 256 }) {
            let batch = request(group.to_vec(), extended);
            calls += 1;
            rechecked += batch.rechecked;
            checks += batch.checks;
            micros += batch.check_us;
            denied += batch.denied;
            unavailable += batch.unavailable;
            deferred += batch.deferred.len();
            retry.extend(batch.deferred);
            for t in batch.totals {
                let idx = ids.iter().find(|i| i.0 == t.id).unwrap().1;
                assert!(!totals.iter().any(|&(i, _, _)| i == idx));
                totals.push((idx, t.bytes, t.files));
            }
        }
        if calls != 0 {
            println!(
                "extended={extended} calls={calls} cumulative_hits={} deferred={deferred} incomplete_or_dirty={unavailable} denied={denied} checks={checks} direct_rereads={rechecked} check_us={micros} elapsed={:?}",
                totals.len(),
                start.elapsed()
            );
        }
    }
    totals
}

fn measure(svc: &Arc<SharedService>, label: &str, path: &Path, ntfs: bool) {
    let root = path.to_str().unwrap()[..3].to_owned();
    let mut paths = Vec::new();
    paths.extend(
        fs::read_dir(path)
            .unwrap()
            .flatten()
            .filter(|e| e.file_type().is_ok_and(|t| t.is_dir() && !t.is_symlink()))
            .map(|e| e.path())
            .take(256),
    );
    // The UI requests siblings, never their common parent in the same
    // batch. Measure the parent separately to avoid reusing child checks.
    let names = paths
        .iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect::<Vec<_>>();
    let mut cursor = String::new();
    for (kind, paths, names) in [
        ("children", paths, names),
        (
            "parent",
            vec![path.to_owned()],
            vec![path.to_string_lossy().into_owned()],
        ),
    ] {
        for pass in 0..2 {
            assert!(sync(svc, &root, &mut cursor));
            println!(
                "sample={label} kind={kind} pass={pass} requested={}",
                names.len()
            );
            let io = read_bytes();
            let start = Instant::now();
            let totals = if ntfs {
                let (serial, ids) = fixture_ids(&root, &names).unwrap();
                two_pass(&ids, |ids, extended| {
                    let PipeResponse::FolderSizeTotals { batch } = exchange(
                        svc,
                        PipeRequest::FolderSizeTotals {
                            ids,
                            serial,
                            extended,
                            root: root.clone(),
                        },
                    ) else {
                        panic!()
                    };
                    batch
                })
            } else {
                let (serial, ids) = refs_identify(&root, &names).unwrap();
                two_pass(&ids, |ids, extended| {
                    let PipeResponse::RefsFolderSizeTotals { batch } = exchange(
                        svc,
                        PipeRequest::RefsFolderSizeTotals {
                            ids,
                            serial,
                            extended,
                            root: root.clone(),
                        },
                    ) else {
                        panic!()
                    };
                    batch
                })
            };
            println!(
                "hits={}/{} fallback={} first_hit={} lookup={:?} read_transfer_bytes={}",
                totals.len(),
                names.len(),
                names.len() - totals.len(),
                totals.iter().any(|t| t.0 == 0),
                start.elapsed(),
                read_bytes() - io
            );
            if pass == 0 {
                let start = Instant::now();
                let mut verified = 0;
                if kind == "children" {
                    assert!(!totals.is_empty(), "no hits for {label}");
                }
                for (idx, bytes, files) in totals {
                    let (actual, count, dirs) =
                        walk_total(&paths[idx]).expect("unexpected incomplete directory");
                    assert_eq!(
                        (bytes, files),
                        (actual, count),
                        "sample {label}, position {idx}"
                    );
                    verified += 1;
                    if kind == "parent" {
                        println!("root directories={dirs} files={files}");
                    }
                }
                println!("verified={verified} independent_walk={:?}", start.elapsed());
            }
        }
    }
}
#[test]
#[ignore = "isolated elevated service, real ReFS development and NTFS dependency trees"]
fn live_development_trees() {
    let path = std::env::temp_dir().join(format!("velofiles-devtrees-{}", std::process::id()));
    fs::create_dir(&path).unwrap();
    let _fixture = Fixture(path.clone());
    fs::create_dir(path.join("cache")).unwrap();
    FIXTURE_DIR.set(path.join("cache")).unwrap();
    let repos = PathBuf::from(std::env::var_os("VELOFILES_TEST_REPOS").unwrap());
    let npm = PathBuf::from(std::env::var_os("VELOFILES_TEST_NPM").unwrap());
    let extra = std::env::var_os("VELOFILES_TEST_EXTRA_SUBDIR")
        .map(|sub| repos.join(sub))
        .filter(|dir| dir.is_dir());
    for (base, ntfs) in [(&repos, false), (&npm, true)] {
        let root = &base.to_str().unwrap()[..3];
        let drive = list_fixed_drives(&[root.to_owned()])
            .into_iter()
            .find(|d| d.root.eq_ignore_ascii_case(root))
            .unwrap();
        assert_eq!(drive.is_ntfs, ntfs);
        let start = Instant::now();
        let bytes = read_bytes();
        let svc = Arc::new(SharedService::new());
        let vol = scan_with_sizes(&drive, true).unwrap();
        {
            let mut corpus = svc.corpus.write().unwrap();
            corpus.volumes.push(vol);
            corpus.state = "ready".into();
        }
        let mut cursor = String::new();
        while !sync(&svc, root, &mut cursor) {
            assert!(start.elapsed() < Duration::from_secs(180));
            std::thread::sleep(Duration::from_millis(250));
        }
        {
            let guard = svc.corpus.read().unwrap();
            let vol = &guard.volumes[0];
            let (dirs, payload) = if ntfs {
                layout_stats(vol)
            } else {
                refs_stats(vol)
            }
            .unwrap();
            println!(
                "ntfs={ntfs} entries={} directory_count={dirs} layout_payload={payload} build={:?} read_transfer_bytes={}",
                vol.live_count,
                start.elapsed(),
                read_bytes() - bytes
            );
        }
        if ntfs {
            measure(&svc, "npm", base, true);
        } else {
            measure(&svc, "repos", base, false);
            if let Some(extra) = &extra {
                measure(&svc, "extra", extra, false);
            }
        }
    }
}
