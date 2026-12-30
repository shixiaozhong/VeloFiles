//! Check only visible or prefetched rasters. NSH 0.12 revalidates its own
//! file cache on mount, including changes that preserve length and mtime.
use std::fs::{File, Metadata, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom};
use std::path::Path;

const PNG_END: &[u8; 12] = b"\0\0\0\0IEND\xaeB\x60\x82";
const MAX_BYTES: u64 = 64 << 20; // Same limit as NSH's file image loader.

#[cfg(windows)]
fn change_time(file: &File, _: &Metadata) -> io::Result<i128> {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Storage::FileSystem::{
        FILE_BASIC_INFO, FileBasicInfo, GetFileInformationByHandleEx,
    };
    let mut info = FILE_BASIC_INFO::default();
    // SAFETY: the open handle outlives this call and FileBasicInfo fills FILE_BASIC_INFO.
    unsafe {
        GetFileInformationByHandleEx(
            HANDLE(file.as_raw_handle()),
            FileBasicInfo,
            (&raw mut info).cast(),
            size_of::<FILE_BASIC_INFO>() as u32,
        )
    }
    .map_err(io::Error::other)?;
    Ok(info.ChangeTime.into())
}

#[cfg(unix)]
fn change_time(_: &File, meta: &Metadata) -> io::Result<i128> {
    use std::os::unix::fs::MetadataExt;
    Ok(i128::from(meta.ctime()) * 1_000_000_000 + i128::from(meta.ctime_nsec()))
}

#[cfg(not(any(unix, windows)))]
fn change_time(_: &File, _: &Metadata) -> io::Result<i128> {
    Ok(0)
}

fn version(file: &File, meta: &Metadata) -> String {
    let modified = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |time| time.as_nanos());
    let changed = change_time(file, meta).unwrap_or_default();
    format!("{}-{modified}-{changed}", meta.len())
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

fn open_complete(path: &Path) -> io::Result<Option<(File, Metadata)>> {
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
    Ok(Some((file, meta)))
}

pub fn stamp(path: &Path) -> io::Result<Option<String>> {
    Ok(open_complete(path)?.map(|(file, meta)| version(&file, &meta)))
}

pub fn snapshot(path: &Path, expected: &str) -> io::Result<Option<Vec<u8>>> {
    let Some((mut file, meta)) = open_complete(path)? else {
        return Ok(None);
    };
    if version(&file, &meta) != expected {
        return Ok(None);
    }
    file.rewind()?;
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    (&mut file).take(MAX_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 != meta.len() || version(&file, &file.metadata()?) != expected {
        return Ok(None);
    }
    Ok(Some(bytes))
}
