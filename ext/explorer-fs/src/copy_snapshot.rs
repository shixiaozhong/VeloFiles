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
            Ok(hash) => {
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
fn identity(path: &Path, _: &fs::Metadata) -> io::Result<(u64, u64)> {
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
        GetFileInformationByHandle,
    };
    let file = fs::OpenOptions::new()
        .read(true)
        .access_mode(0)
        .custom_flags((FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT).0)
        .open(path)?;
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
fn identity(_: &Path, meta: &fs::Metadata) -> io::Result<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    Ok((meta.dev(), meta.ino()))
}

#[cfg(not(any(unix, windows)))]
fn identity(_: &Path, _: &fs::Metadata) -> io::Result<(u64, u64)> {
    Err(io::Error::other("File identity unavailable"))
}

fn inspect(path: &Path) -> io::Result<fs::Metadata> {
    let meta = fs::symlink_metadata(path)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
            return Err(io::Error::other("Cannot verify a reparse point"));
        }
    }
    if !meta.is_dir() && !meta.is_file() {
        return Err(io::Error::other("Cannot verify a link or special file"));
    }
    Ok(meta)
}

fn fingerprint(path: &Path, content: Option<blake3::Hash>) -> io::Result<[u8; 32]> {
    let meta = inspect(path)?;
    let (volume, index) = identity(path, &meta)?;
    let mut hash = blake3::Hasher::new();
    hash.update(&volume.to_le_bytes());
    hash.update(&index.to_le_bytes());
    hash.update(&[meta.is_dir() as u8]);
    if meta.is_file() {
        hash.update(&meta.len().to_le_bytes());
        let modified = meta
            .modified()?
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(io::Error::other)?;
        hash.update(&modified.as_nanos().to_le_bytes());
        let digest = match content {
            Some(digest) => digest,
            None => blake3::Hasher::new()
                .update_reader(fs::File::open(path)?)?
                .finalize(),
        };
        hash.update(digest.as_bytes());
    } else if content.is_some() {
        return Err(io::Error::other("File replaced by a directory"));
    }
    hash.update(path.as_os_str().as_encoded_bytes());
    Ok(*hash.finalize().as_bytes())
}

pub(crate) fn matches(path: &Path, expected: &str) -> io::Result<bool> {
    let mut pending = vec![path.to_owned()];
    let mut entries = Vec::new();
    while let Some(next) = pending.pop() {
        let meta = inspect(&next)?;
        entries.push(fingerprint(&next, None)?);
        if meta.is_dir() {
            for child in fs::read_dir(next)? {
                pending.push(child?.path());
            }
        }
    }
    Ok(combine(entries) == expected)
}
