//! Copy undo records only entries created by the copy, never an after-the-fact
//! directory listing that might already contain unrelated files.
use std::fs;
use std::io;
use std::path::Path;
use std::sync::Mutex;

pub(crate) struct CopySnapshot {
    // Workers may finish out of order. A failed inspection disables undo for this
    // item without turning an otherwise successful copy into an I/O failure.
    entries: Mutex<Option<Vec<[u8; 32]>>>,
}

impl CopySnapshot {
    pub(crate) fn new() -> Self {
        Self {
            entries: Mutex::new(Some(Vec::new())),
        }
    }

    pub(crate) fn record(&self, path: &Path, content: Option<blake3::Hash>) {
        let result = fingerprint(path, content);
        let mut guard = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        match result {
            Ok((hash, _)) => {
                if let Some(entries) = &mut *guard {
                    entries.push(hash);
                }
            }
            Err(_) => *guard = None,
        }
    }

    pub(crate) fn finish(self) -> Option<String> {
        let entries = self.entries.into_inner().ok()??;
        Some(combine(entries))
    }
}

fn combine(mut entries: Vec<[u8; 32]>) -> String {
    entries.sort_unstable();
    let mut hash = blake3::Hasher::new();
    for entry in entries {
        hash.update(&entry);
    }
    hash.finalize().to_hex().to_string()
}

#[cfg(windows)]
fn open_entry(path: &Path, need_content: bool) -> io::Result<fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows::Win32::Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
    };
    let mut options = fs::OpenOptions::new();
    options
        .read(true)
        .custom_flags((FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT).0);
    if !need_content {
        // The streaming copy already hashed the bytes as it wrote them.
        options.access_mode(0);
    }
    options.open(path)
}

#[cfg(not(windows))]
fn open_entry(path: &Path, _: bool) -> io::Result<fs::File> {
    // In particular, don't open a FIFO while checking the contents of a directory.
    let meta = fs::symlink_metadata(path)?;
    if !meta.is_dir() && !meta.is_file() {
        return Err(io::Error::other("Cannot verify a link or special file"));
    }
    fs::File::open(path)
}

#[cfg(windows)]
fn identity(file: &fs::File, meta: &fs::Metadata) -> io::Result<(u64, u64)> {
    use std::os::windows::fs::MetadataExt;
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_REPARSE_POINT, GetFileInformationByHandle,
    };
    if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
        return Err(io::Error::other("Cannot verify a reparse point"));
    }
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // The file owns the handle for the entire call.
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }
        .map_err(io::Error::other)?;
    let index = (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow);
    if index == 0 {
        return Err(io::Error::other("File identity unavailable"));
    }
    Ok((u64::from(info.dwVolumeSerialNumber), index))
}

#[cfg(unix)]
fn identity(_: &fs::File, meta: &fs::Metadata) -> io::Result<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    Ok((meta.dev(), meta.ino()))
}

#[cfg(not(any(unix, windows)))]
fn identity(_: &fs::File, _: &fs::Metadata) -> io::Result<(u64, u64)> {
    Err(io::Error::other("File identity unavailable"))
}

fn signed_nanos(time: std::time::SystemTime) -> i128 {
    match time.duration_since(std::time::UNIX_EPOCH) {
        Ok(delta) => delta.as_nanos() as i128,
        Err(e) => -(e.duration().as_nanos() as i128),
    }
}

fn fingerprint(path: &Path, content: Option<blake3::Hash>) -> io::Result<([u8; 32], bool)> {
    let file = open_entry(path, content.is_none())?;
    let meta = file.metadata()?;
    if !meta.is_dir() && !meta.is_file() {
        return Err(io::Error::other("Cannot verify a link or special file"));
    }
    let (volume, index) = identity(&file, &meta)?;
    let mut hash = blake3::Hasher::new();
    hash.update(&volume.to_le_bytes());
    hash.update(&index.to_le_bytes());
    hash.update(&[meta.is_dir() as u8]);
    if meta.is_file() {
        hash.update(&meta.len().to_le_bytes());
        let modified = meta.modified()?;
        hash.update(&signed_nanos(modified).to_le_bytes());
        let digest = match content {
            Some(digest) => digest,
            None => {
                let digest = blake3::Hasher::new().update_reader(&file)?.finalize();
                let after = file.metadata()?;
                if after.len() != meta.len() || after.modified()? != modified {
                    return Err(io::Error::other("File changed during verification"));
                }
                digest
            }
        };
        hash.update(digest.as_bytes());
    } else if content.is_some() {
        return Err(io::Error::other("File replaced by a directory"));
    }
    hash.update(path.as_os_str().as_encoded_bytes());
    Ok((*hash.finalize().as_bytes(), meta.is_dir()))
}

pub(crate) fn matches(path: &Path, expected: &str) -> io::Result<bool> {
    let mut pending = vec![path.to_owned()];
    let mut entries = Vec::new();
    while let Some(next) = pending.pop() {
        let (entry, is_dir) = fingerprint(&next, None)?;
        entries.push(entry);
        if is_dir {
            for child in fs::read_dir(next)? {
                pending.push(child?.path());
            }
        }
    }
    Ok(combine(entries) == expected)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, UNIX_EPOCH};

    #[test]
    fn pre_epoch_file_can_be_verified_and_distinguished_from_post_epoch() {
        let root = crate::tests::make_temp_dir("snapshot_time");
        let path = root.join("old.txt");
        let file = fs::File::create(&path).unwrap();
        let delta = Duration::from_secs(86400);
        file.set_modified(UNIX_EPOCH - delta).unwrap();
        drop(file);
        let snapshot = CopySnapshot::new();
        snapshot.record(&path, None);
        let expected = snapshot.finish().unwrap();
        assert!(matches(&path, &expected).unwrap());
        fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(UNIX_EPOCH + delta)
            .unwrap();
        assert!(!matches(&path, &expected).unwrap());
        fs::remove_dir_all(root).unwrap();
    }
}
