//! NSH caches both the encoded input and the decoded bitmap by filesystem path.
//! A query string on a file URL is discarded before either cache is consulted.
use std::collections::{HashMap, hash_map::DefaultHasher};
use std::fs::{File, Metadata, OpenOptions};
use std::hash::{Hash, Hasher};
use std::io::{self, Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;

const PNG_END: &[u8; 12] = b"\0\0\0\0IEND\xaeB\x60\x82";
const MAX_BYTES: u64 = 64 << 20; // Same limit as NSH's file image loader.

fn fingerprint(value: impl Hash) -> u64 {
    let mut h = DefaultHasher::new();
    value.hash(&mut h);
    h.finish()
}

fn version(meta: &Metadata) -> (u64, Option<SystemTime>, Option<SystemTime>) {
    (meta.len(), meta.modified().ok(), meta.created().ok())
}

// Only the first version of each path can safely use NSH's file cache. Never
// forget an old key and accidentally admit a stale bitmap after eviction.
// Bound the ledger; beyond the limit new paths use snapshots instead.
fn use_file_url(path: &Path, meta: &Metadata) -> bool {
    static FIRST: OnceLock<Mutex<HashMap<u64, u64>>> = OnceLock::new();
    let mut first = FIRST.get_or_init(Default::default).lock().unwrap();
    let key = fingerprint(path);
    let stamp = fingerprint(version(meta));
    if let Some(old) = first.get(&key) {
        return *old == stamp;
    }
    if first.len() >= 65536 {
        return false;
    }
    first.insert(key, stamp);
    true
}

// WIC can successfully decode a truncated PNG with black rows, even when
// the writer preallocated the final length. Check the actual end marker.
fn png_complete(file: &mut File, len: u64) -> io::Result<bool> {
    if len < 45 {
        return Ok(false);
    }
    let mut end = [0; 12];
    file.seek(SeekFrom::End(-12))?;
    file.read_exact(&mut end)?;
    Ok(&end == PNG_END)
}

pub fn prepare(path: &Path, prefetch: bool) -> io::Result<Option<Vec<u8>>> {
    let ext = path.extension().and_then(|v| v.to_str()).unwrap_or("");
    if !super::inspect::is_previewable_image_ext(ext) {
        return Err(io::Error::other("Unsupported image extension"));
    }
    let mut opts = OpenOptions::new();
    opts.read(true);
    // Avoid taking a snapshot while another Windows handle is writing.
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        opts.share_mode(1 | 4); // FILE_SHARE_READ | FILE_SHARE_DELETE
    }
    let mut file = match opts.open(path) {
        #[cfg(windows)]
        Err(e) if e.raw_os_error() == Some(32) => return Ok(None), // sharing violation
        result => result?,
    };
    let meta = file.metadata()?;
    if !meta.is_file() || meta.len() > MAX_BYTES {
        return Err(io::Error::other("Not a supported image file"));
    }
    if meta.len() == 0 || (ext.eq_ignore_ascii_case("png") && !png_complete(&mut file, meta.len())?)
    {
        return Ok(None);
    }
    if use_file_url(path, &meta) {
        return Ok(Some(Vec::new()));
    }
    if prefetch {
        return Ok(None); // A changed image must never warm the old path.
    }
    file.rewind()?;
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    (&mut file).take(MAX_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 != meta.len() || version(&file.metadata()?) != version(&meta) {
        return Ok(None);
    }
    Ok(Some(bytes))
}
