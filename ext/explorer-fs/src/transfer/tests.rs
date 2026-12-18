use super::copy::{CHUNK_SIZE, copy_recursive_chunked};
use super::new_transfer_job;
use super::planner::{estimate_copy_bytes, is_same_volume};
use super::worker::run_transfer_job;
use crate::types::{ConflictPolicy, TransferJobState, TransferKind, TransferPlanItem};
use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::Ordering;

use crate::copy_snapshot::{CopyLog, MoveManifest};
use crate::tests::make_temp_dir;

#[cfg(windows)]
#[test]
fn volume_hint_handles_extended_paths_and_distinguishes_shares() {
    assert!(is_same_volume(
        Path::new(r"\\?\C:\src"),
        Path::new(r"c:\dest")
    ));
    assert!(!is_same_volume(Path::new(r"C:\src"), Path::new(r"D:\dest")));
    assert!(is_same_volume(
        Path::new(r"\\?\UNC\Server\Share\src"),
        Path::new(r"\\server\share\dest"),
    ));
    assert!(!is_same_volume(
        Path::new(r"\\server\share\src"),
        Path::new(r"\\server\other\dest"),
    ));
}

#[test]
fn same_volume_move_skips_sizing_and_preserves_conflict_policies() {
    let root = make_temp_dir("move_no_scan");
    let dest = root.join("dest");
    fs::create_dir(&dest).unwrap();
    let mut items = Vec::new();
    for (name, policy) in [
        ("project", ConflictPolicy::KeepBoth),
        ("skip", ConflictPolicy::Skip),
        ("replace", ConflictPolicy::Overwrite),
        ("both", ConflictPolicy::KeepBoth),
    ] {
        let src = root.join(name);
        fs::create_dir_all(src.join("nested")).unwrap();
        fs::write(src.join("nested/data"), b"new").unwrap();
        if name != "project" {
            fs::create_dir(dest.join(name)).unwrap();
            fs::write(dest.join(name).join("old"), b"old").unwrap();
        }
        items.push(TransferPlanItem {
            source: src.to_string_lossy().into_owned(),
            policy,
        });
    }
    let job = new_transfer_job(0, &items);
    for item in &items {
        assert_eq!(
            estimate_copy_bytes(item, &dest, TransferKind::Move, &job).unwrap(),
            None
        );
    }
    assert_eq!(
        estimate_copy_bytes(&items[0], &dest, TransferKind::Copy, &job).unwrap(),
        Some(3)
    );
    run_transfer_job(Arc::clone(&job), items, dest.clone(), TransferKind::Move);
    let snap = job.snapshot.lock().unwrap();
    assert_eq!(snap.state, TransferJobState::Done);
    assert_eq!(snap.processed_items, 4);
    assert_eq!(
        snap.skipped_sources,
        vec![root.join("skip").to_string_lossy().into_owned()]
    );
    assert_eq!(snap.completed.len(), 3);
    assert_eq!(snap.overwritten_destinations.len(), 1);
    assert_eq!(job.total_bytes.load(Ordering::Relaxed), 0);
    assert_eq!(job.transferred_bytes.load(Ordering::Relaxed), 0);
    assert!(!root.join("project").exists());
    assert_eq!(fs::read(root.join("skip/nested/data")).unwrap(), b"new");
    for name in ["project", "replace", "both - Copy"] {
        assert_eq!(
            fs::read(dest.join(name).join("nested/data")).unwrap(),
            b"new"
        );
    }
    assert_eq!(fs::read(dest.join("both/old")).unwrap(), b"old");
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn unmeasured_copy_fallback_adds_bytes_to_a_mixed_batch() {
    let root = make_temp_dir("move_fallback");
    let src = root.join("source");
    fs::create_dir_all(src.join("nested")).unwrap();
    fs::write(src.join("nested/file"), b"test").unwrap();
    let job = new_transfer_job(0, &[]);
    job.total_bytes.store(7, Ordering::Relaxed);
    let mut buf = vec![0; CHUNK_SIZE];
    // Exercise the copy branch after a failed rename without needing a second volume.
    for (path, name) in [(src.clone(), "tree"), (src.join("nested/file"), "file")] {
        copy_recursive_chunked(
            &path,
            &root.join(name),
            &mut buf,
            &job,
            0,
            None,
            true,
            &CopyLog::None,
        )
        .unwrap();
    }
    assert_eq!(job.total_bytes.load(Ordering::Relaxed), 15);
    assert_eq!(job.transferred_bytes.load(Ordering::Relaxed), 8);
    assert_eq!(fs::read(root.join("tree/nested/file")).unwrap(), b"test");
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn move_cleanup_requires_an_intact_copy_and_unchanged_sources() {
    for change in ["missing", "replaced", "edited", "added", "unchanged"] {
        let root = make_temp_dir("guarded_move");
        let src = root.join("source");
        let dst = root.join("destination");
        fs::create_dir_all(src.join("nested")).unwrap();
        fs::write(src.join("nested/file"), b"original").unwrap();
        fs::write(src.join("sibling"), b"keep").unwrap();
        let job = new_transfer_job(0, &[]);
        let manifest = MoveManifest::new();
        let mut buf = vec![0; CHUNK_SIZE];
        copy_recursive_chunked(
            &src,
            &dst,
            &mut buf,
            &job,
            0,
            None,
            true,
            &CopyLog::Move(&manifest),
        )
        .unwrap();
        match change {
            "missing" => fs::remove_file(dst.join("nested/file")).unwrap(),
            "replaced" => {
                fs::rename(&dst, root.join("old")).unwrap();
                fs::create_dir_all(dst.join("nested")).unwrap();
                fs::write(dst.join("nested/file"), b"original").unwrap();
                fs::write(dst.join("sibling"), b"keep").unwrap();
            }
            "edited" => fs::write(src.join("nested/file"), b"new data here").unwrap(),
            "added" => fs::write(src.join("added"), b"unrelated").unwrap(),
            _ => {}
        }
        let warning = crate::ops::finish_transfer::<String>(
            &src,
            &dst,
            None,
            Ok(crate::ops::Placement::CopiedAcrossVolumes(manifest)),
        )
        .unwrap();
        if change == "unchanged" {
            assert!(warning.is_none());
            assert!(!src.exists());
            assert_eq!(fs::read(dst.join("nested/file")).unwrap(), b"original");
        } else {
            assert_eq!(warning.unwrap().stage, crate::types::CleanupStage::Source);
            assert!(src.join("nested/file").exists());
            assert_eq!(fs::read(src.join("sibling")).unwrap(), b"keep");
            if change == "added" {
                assert_eq!(fs::read(src.join("added")).unwrap(), b"unrelated");
            }
        }
        fs::remove_dir_all(root).unwrap();
    }
}

#[cfg(windows)]
#[test]
fn open_transfer_handles_allow_shared_reads_but_prevent_delete() {
    let root = make_temp_dir("transfer_sharing");
    let src = root.join("src");
    let dst = root.join("dst");
    fs::write(&src, b"data").unwrap();
    let reader = crate::ops::copy_options().read(true).open(&src).unwrap();
    let writer = crate::ops::copy_options()
        .write(true)
        .create_new(true)
        .open(&dst)
        .unwrap();
    assert!(fs::File::open(&src).is_ok());
    assert!(fs::remove_file(&src).is_err());
    assert!(fs::remove_file(&dst).is_err());
    drop((reader, writer));
    fs::remove_dir_all(root).unwrap();
}
