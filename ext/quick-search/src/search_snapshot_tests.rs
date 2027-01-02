use super::*;
use std::fs;
const POINT: Point = Point {
    ntfs: true,
    serial: 0xdeadbeef11223344,
    journal: 7,
    first: 10,
    next: 500,
};
struct Scratch(PathBuf);
impl Scratch {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!(
            "vf-search-{:x}",
            unsafe { CoCreateGuid() }.unwrap().to_u128()
        ));
        fs::create_dir(&dir).unwrap();
        Self(dir.join("test.bin"))
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
        fs::remove_dir(self.0.parent().unwrap()).unwrap();
    }
}
fn sample() -> VolumeIndex {
    let mut v = VolumeIndex::new("C:\\".into());
    v.journal_id = 7;
    v.push_bulk(10, 5, "目录", true);
    v.push_bulk(11, 10, "old", false);
    v.push_bulk(12, 10, "gone", false);
    v.finalize_scan();
    v.remove(12);
    v.upsert(11, 10, "新文件".into(), false);
    v.upsert(0xfeab12341234, 5, "delta".into(), true);
    v
}
#[test]
fn protected_roundtrip_rebuilds_paths_pinyin_and_live_overlay() {
    let path = &Scratch::new().0;
    let v = sample();
    save(path, &v, POINT, 42, &|| true).unwrap();
    assert!(
        !fs::read(path)
            .unwrap()
            .windows(6)
            .any(|w| w == "目录".as_bytes())
    );
    let mut loaded = load(path, "Z:\\", POINT, &|| true).unwrap();
    assert_eq!((loaded.live_count, loaded.next_usn), (3, 42));
    assert!(loaded.entries.iter().any(|r| r.has_pinyin()));
    assert!(loaded.records().any(|(id, _)| id == 0xfeab12341234));
    loaded.upsert(10, 5, "moved".into(), true);
    loaded.remove(0xfeab12341234);
    assert_eq!(loaded.live_count, 2);
    assert!(
        loaded
            .records()
            .any(|(id, r)| id == 11 && loaded.resolve_paths(r).unwrap().0 == r"Z:\moved\新文件")
    );
}
#[test]
fn rejects_wrong_volume_journal_gaps_tampering_and_cancelled_writes() {
    let path = &Scratch::new().0;
    let v = sample();
    save(path, &v, POINT, 42, &|| true).unwrap();
    let mut bytes = fs::read(path).unwrap();
    for p in [
        Point {
            ntfs: false,
            ..POINT
        },
        Point {
            serial: 0x11223344,
            ..POINT
        },
        Point {
            journal: 10,
            ..POINT
        },
        Point { first: 43, ..POINT },
        Point { next: 41, ..POINT },
    ] {
        assert!(load(path, "C:\\", p, &|| true).is_none());
    }
    assert!(load(path, "C:\\", POINT, &|| false).is_none());
    let calls = std::cell::Cell::new(0);
    assert!(
        save(path, &v, POINT, 88, &|| {
            calls.set(calls.get() + 1);
            calls.get() < 3
        })
        .is_none()
    );
    assert_eq!(fs::read(path).unwrap(), bytes);
    let mid = bytes.len() / 2;
    bytes[mid] ^= 16;
    fs::write(path, &bytes).unwrap();
    assert!(load(path, "C:\\", POINT, &|| true).is_none());
    fs::write(path, u32::MAX.to_le_bytes()).unwrap();
    assert!(load(path, "C:\\", POINT, &|| true).is_none());
}
#[test]
fn multi_block_requires_complete_single_generation() {
    let path = &Scratch::new().0;
    let mut v = VolumeIndex::new("F:\\".into());
    v.journal_id = 7;
    for id in 100..2800 {
        v.push_bulk(id, 5, &format!("{id:0800}"), false);
    }
    v.finalize_scan();
    let point = Point {
        ntfs: false,
        ..POINT
    };
    save(path, &v, point, 42, &|| true).unwrap();
    let bytes = fs::read(path).unwrap();
    let split = u32::from_le_bytes(bytes[..4].try_into().unwrap()) as usize + 4;
    assert!(split < bytes.len());
    assert_eq!(
        load(path, "F:\\", point, &|| true).unwrap().refs_serial,
        Some(point.serial)
    );
    save(path, &v, point, 42, &|| true).unwrap();
    let second = fs::read(path).unwrap();
    fs::write(path, [&bytes[..split], &second[split..]].concat()).unwrap();
    assert!(load(path, "F:\\", point, &|| true).is_none());
    fs::write(path, &bytes[..split]).unwrap();
    assert!(load(path, "F:\\", point, &|| true).is_none());
}
#[test]
fn validates_names_and_duplicate_file_numbers() {
    let mut v = VolumeIndex::new("C:\\".into());
    for name in [b".".as_slice(), b"..", b"x/y", b"q\\x", b"\xff", b"\0", b""] {
        let mut data = vec![0; 12];
        data.extend((name.len() as u16).to_le_bytes());
        data.extend(name);
        assert!(decode_records(&mut v, &data, 5).is_none());
    }
    v.push_bulk(20, 5, "a", false);
    v.push_bulk(20, 5, "b", false);
    v.finalize_scan();
    assert!(!v.unique_ids());
}
#[test]
fn large_bulk_reuses_names_and_preserves_overlays() {
    let mut v = VolumeIndex::new("C:\\".into());
    for id in 10..10010 {
        v.push_bulk(id, 5, "manifest.json", false);
    }
    v.finalize_scan();
    assert!(v.name_arena.len() < 5000 * 13);
    assert!(v.frn_sorted.is_empty());
    v.remove(5001);
    v.upsert(5000, 5, "renamed".into(), false);
    v.upsert(9, 5, "added".into(), false);
    assert!(v.records().map(|(id, _)| id).is_sorted());
    assert_eq!(v.records().count(), 10000);
    assert!(
        v.records()
            .any(|(id, r)| id == 5000 && v.record_name(r) == "renamed")
    );
    assert!(v.records().all(|(id, _)| id != 5001));
}

#[test]
fn initial_failures_retain_retryable_drives_only_for_active_generations() {
    let drives = [FixedDrive {
        root: String::new(),
        is_ntfs: true,
    }];
    let mut search = load_volumes(&drives, false, true, &|| true)
        .pop()
        .unwrap()
        .unwrap();
    assert!(search.is_resyncing() && !search.sizes_only);
    search.progress_resync();
    assert!(search.is_resyncing());
    let sizes = size_volumes(&drives).pop().unwrap();
    assert!(sizes.is_resyncing() && sizes.sizes_only);
    assert!(
        load_volumes(&drives, false, true, &|| false)
            .pop()
            .unwrap()
            .is_err()
    );
}

#[test]
fn unavailable_path_root_is_not_a_successful_empty_scan() {
    let root = std::env::temp_dir().join(format!("vf-no-root-{}", std::process::id()));
    assert!(!root.exists());
    let drive = FixedDrive {
        root: root.to_string_lossy().into_owned(),
        is_ntfs: false,
    };
    assert!(ntfs::scan_fixed_volume(&drive).is_err());
    assert!(size_volumes(&[drive]).is_empty());
}
