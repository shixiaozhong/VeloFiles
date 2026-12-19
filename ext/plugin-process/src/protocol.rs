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

/// New hosts explicitly request framing. Older hosts continue to use one request
/// terminated by EOF and receive the original, unframed response.
pub fn serve(handle: impl Fn(&[u8]) -> io::Result<Vec<u8>>) -> io::Result<()> {
    let mut input = io::stdin().lock();
    let mut output = io::stdout().lock();
    if std::env::args_os().nth(1).as_deref() != Some(std::ffi::OsStr::new(FLAG)) {
        let mut bytes = Vec::new();
        input.read_to_end(&mut bytes)?;
        output.write_all(&handle(&bytes)?)?;
        return output.flush();
    }
    for id in 1.. {
        let bytes = read_frame(&mut input, id, MAX_REQUEST)?;
        write_frame(&mut output, id, &handle(&bytes)?)?;
    }
    Ok(())
}
