//! Framed, strictly sequential worker protocol. The payload is unchanged, including
//! binary mesh data. An echoed request number rejects duplicate and stale frames.
use std::io::{self, Read, Write};

pub(crate) const FLAG: &str = "--velofiles-worker-v1";
pub(crate) const MAX_REQUEST: usize = 32 * 1024 * 1024;

pub(crate) fn write_frame(mut out: impl Write, id: u64, bytes: &[u8]) -> io::Result<()> {
    let size = u32::try_from(bytes.len()).map_err(|_| io::Error::other("Frame too large"))?;
    out.write_all(&id.to_le_bytes())?;
    out.write_all(&size.to_le_bytes())?;
    out.write_all(bytes)?;
    out.flush()
}

pub(crate) fn read_frame(mut input: impl Read, id: u64, cap: usize) -> io::Result<Vec<u8>> {
    let mut seq = [0; 8];
    let mut size = [0; 4];
    input.read_exact(&mut seq)?;
    input.read_exact(&mut size)?;
    if u64::from_le_bytes(seq) != id {
        return Err(io::Error::other("Plugin response ID mismatch"));
    }
    let len = u32::from_le_bytes(size) as usize;
    if len == 0 || len > cap {
        return Err(io::Error::other(
            "Invalid plugin frame length or output limit exceeded",
        ));
    }
    let mut bytes = vec![0; len];
    input.read_exact(&mut bytes)?;
    Ok(bytes)
}

/// Never hold stdin across the handler. A preview can synchronously ask the
/// host for a related file on this same frame.
pub fn serve(handle: impl Fn(&[u8]) -> io::Result<Vec<u8>>) -> io::Result<()> {
    if std::env::args_os().nth(1).as_deref() != Some(std::ffi::OsStr::new(FLAG)) {
        return Err(io::Error::other("Expected framed worker protocol"));
    }
    for id in 1.. {
        let bytes = read_frame(io::stdin().lock(), id, MAX_REQUEST)?;
        SEQUENCE.set(id);
        let result = handle(&bytes)?;
        SEQUENCE.set(0);
        write_frame(io::stdout().lock(), id, &result)?;
    }
    Ok(())
}

pub(crate) const RELATED: &[u8] = b"\0related-file-v1\0";
thread_local! {static SEQUENCE:std::cell::Cell<u64>=const{std::cell::Cell::new(0)};}

/// A single-use handle transferred by the parent, never a path supplied by document data.
/// # Safety
/// The caller must own the unique handle delivered by the host.
pub unsafe fn received_file(handle: usize) -> io::Result<std::fs::File> {
    #[cfg(windows)]
    {
        use std::os::windows::io::FromRawHandle;
        if handle >= 4 && handle < isize::MAX as usize {
            return Ok(unsafe { std::fs::File::from_raw_handle(handle as _) });
        }
    }
    let _ = handle;
    Err(io::Error::other("Missing sandbox handle"))
}

/// During an active frame, request an optional relative model resource from
/// the supervising thread. Only the host chooses the base and permitted suffix.
pub fn related_file(path: &std::path::Path) -> io::Result<std::fs::File> {
    let id = SEQUENCE.get();
    if id == 0 {
        return Err(io::Error::other("No active frame"));
    }
    let mut request = RELATED.to_vec();
    request.extend(path.to_string_lossy().as_bytes());
    write_frame(io::stdout().lock(), id, &request)?;
    let reply = read_frame(io::stdin().lock(), id, size_of::<usize>())?;
    let handle = usize::from_le_bytes(
        reply
            .try_into()
            .map_err(|_| io::Error::other("Bad handle"))?,
    );
    unsafe { received_file(handle) }
}
