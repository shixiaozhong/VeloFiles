//! Maintenance is restricted to our snapshot formats. Clients never
//! supply a path, and neither directory nor file reparse points are followed.
use crate::mft::snapshot::cache_dir;
use std::{fs, os::windows::fs::MetadataExt, path::Path, sync::Mutex};
use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

pub(crate) static PUBLISH: Mutex<u64> = Mutex::new(0);

fn snapshot_name(component: &str, name: &str) -> bool {
    let Some(stem) = name.strip_suffix(".bin") else {
        return false;
    };
    let hex = |s: &str, n| s.len() == n && s.bytes().all(|c| c.is_ascii_hexdigit());
    stem.strip_prefix("refs-").is_some_and(|s| hex(s, 16))
        || if component == "SearchIndex" {
            stem.strip_prefix("ntfs-").is_some_and(|s| hex(s, 16))
        } else {
            hex(stem, 8)
        }
}

fn entries(dir: &Path, component: &str, clear: bool) -> std::io::Result<u64> {
    let mut total = 0;
    for e in fs::read_dir(dir)? {
        let e = e?;
        if !snapshot_name(component, &e.file_name().to_string_lossy()) {
            continue;
        }
        let meta = e.metadata()?;
        if !meta.is_file() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
            continue;
        }
        if clear {
            fs::remove_file(e.path())?;
        } else {
            total += meta.len();
        }
    }
    Ok(total)
}

pub fn manage_cache(clear: bool) -> Result<u64, String> {
    maintain(clear, &["FolderSizes", "SearchIndex"])
}
pub fn reset_size_cache() -> Result<u64, String> {
    maintain(true, &["FolderSizes"])
}
fn maintain(clear: bool, components: &[&str]) -> Result<u64, String> {
    let mut generation = PUBLISH.lock().unwrap_or_else(|e| e.into_inner());
    if clear {
        *generation = generation.wrapping_add(1);
    }
    let mut total = 0;
    for &component in components {
        let dir = cache_dir(component).ok_or("Index cache is inaccessible")?;
        total += entries(&dir, component, clear).map_err(|_| "Cannot access index snapshots")?;
    }
    Ok(total)
}
#[test]
fn maintenance_preserves_unrelated_files_and_active_writes() {
    let root = std::env::temp_dir().join(format!("vf-cache-test-{}", std::process::id()));
    fs::create_dir(&root).unwrap();
    let keep = [
        "data.bin",
        "ntfs-1234.bin",
        "12345678.bin",
        "ntfs-0123456789abcdef.12.tmp",
    ];
    let remove = ["ntfs-0123456789abcdef.bin", "refs-0123456789abcdef.bin"];
    for f in keep.iter().chain(remove.iter()) {
        fs::write(root.join(f), b"abc").unwrap();
    }
    assert_eq!(entries(&root, "SearchIndex", false).unwrap(), 6);
    assert_eq!(entries(&root, "SearchIndex", true).unwrap(), 0);
    assert_eq!(entries(&root, "FolderSizes", false).unwrap(), 3);
    for f in keep {
        fs::remove_file(root.join(f)).unwrap();
    }
    fs::remove_dir(root).unwrap();
}
