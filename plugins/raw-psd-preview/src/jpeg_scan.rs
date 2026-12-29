//! Lightweight JPEG header & EXIF `Orientation` scanner.
//!
//! Camera RAW containers (especially Canon `.CR2` and `.DNG`) store 12–16 bit raw Bayer sensor
//! data inside ITU-T81 Lossless JPEG streams (`SOF3`, marker `0xFFC3`). Standard JPEG decoders
//! cannot render those sensor strips directly. [`probe_displayable_jpeg`] inspects JPEG segment
//! headers without decoding pixels, accepting only displayable 8-bit DCT streams (`SOF0`, `SOF1`,
//! `SOF2`, `SOF9`, `SOF10`) while extracting intrinsic `(width, height)` and embedded EXIF
//! `Orientation`.

use std::io::{Read, Seek, SeekFrom};

/// Metadata discovered from a displayable JPEG stream's header markers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct JpegProbe {
    pub width: u32,
    pub height: u32,
    pub orientation: Option<u16>,
}

impl JpegProbe {
    pub fn max_edge(self) -> u32 {
        self.width.max(self.height)
    }

    pub fn pixels(self) -> u64 {
        (self.width as u64) * (self.height as u64)
    }
}

/// Inspects a JPEG header buffer (may be a prefix of the full JPEG stream) and returns
/// [`JpegProbe`] if and only if it is an 8-bit displayable DCT JPEG.
pub fn probe_displayable_jpeg(bytes: &[u8]) -> Option<JpegProbe> {
    if bytes.len() < 16 || bytes[0] != 0xFF || bytes[1] != 0xD8 || bytes[2] != 0xFF {
        return None;
    }

    let mut pos = 2usize;
    let mut dims: Option<(u32, u32)> = None;
    let mut orientation: Option<u16> = None;

    while pos + 1 < bytes.len() {
        if bytes[pos] != 0xFF {
            // Unexpected non-marker byte before SOS.
            break;
        }
        while pos < bytes.len() && bytes[pos] == 0xFF {
            pos += 1;
        }
        if pos >= bytes.len() {
            break;
        }
        let marker = bytes[pos];
        pos += 1;

        if marker == 0x00 {
            continue;
        }
        // Standalone markers without a 2-byte length field
        if marker == 0xD8 || (0xD0..=0xD7).contains(&marker) || marker == 0x01 {
            continue;
        }
        // EOI or SOS ends the frame-header region
        if marker == 0xD9 || marker == 0xDA {
            break;
        }

        if pos + 2 > bytes.len() {
            break;
        }
        let seg_len = u16::from_be_bytes([bytes[pos], bytes[pos + 1]]) as usize;
        if seg_len < 2 {
            return None;
        }
        let payload_start = pos + 2;
        let payload_len = seg_len - 2;
        let available_end = payload_start.saturating_add(payload_len).min(bytes.len());
        let payload = if payload_start <= available_end {
            &bytes[payload_start..available_end]
        } else {
            &[]
        };

        match marker {
            // APP1 Exif header
            0xE1 => {
                if orientation.is_none() && payload.len() >= 14 && payload.starts_with(b"Exif\0\0")
                {
                    orientation = parse_tiff_ifd0_orientation(&payload[6..]);
                }
            }
            // Displayable 8-bit DCT Start-Of-Frame markers
            0xC0 | 0xC1 | 0xC2 | 0xC9 | 0xCA => {
                if payload.len() < 6 {
                    return None;
                }
                let precision = payload[0];
                let height = u16::from_be_bytes([payload[1], payload[2]]) as u32;
                let width = u16::from_be_bytes([payload[3], payload[4]]) as u32;
                let components = payload[5];
                if precision != 8 || width == 0 || height == 0 || !matches!(components, 1 | 3 | 4)
                {
                    return None;
                }
                dims = Some((width, height));
                // Once we have both dimensions and orientation (or reached SOF after APP1), we can
                // continue up to SOS in case APP1 appears after SOF, though APP1 is normally first.
            }
            // Lossless / differential / non-displayable SOF markers (e.g. SOF3 0xC3 in Canon CR2 & DNG)
            0xC3 | 0xC5 | 0xC6 | 0xC7 | 0xCB | 0xCD | 0xCE | 0xCF => {
                return None;
            }
            _ => {}
        }

        let next = pos.saturating_add(seg_len);
        if next > bytes.len() {
            // Prefix buffer truncated after we may have already seen SOF
            break;
        }
        pos = next;
    }

    let (width, height) = dims?;
    Some(JpegProbe {
        width,
        height,
        orientation,
    })
}

/// Probes a candidate JPEG slice at `(offset, len)` inside `reader` by reading at most 64 KiB of
/// its header markers.
pub fn probe_displayable_jpeg_at<R: Read + Seek>(
    reader: &mut R,
    file_len: u64,
    offset: u64,
    len: u64,
) -> Option<JpegProbe> {
    if len < 32 || offset >= file_len {
        return None;
    }
    let clamped_len = len.min(file_len - offset);
    if clamped_len < 32 {
        return None;
    }
    let probe_len = clamped_len.min(64 * 1024) as usize;
    reader.seek(SeekFrom::Start(offset)).ok()?;
    let mut buf = vec![0u8; probe_len];
    reader.read_exact(&mut buf).ok()?;
    probe_displayable_jpeg(&buf)
}

/// Reads a candidate embedded JPEG byte range `(offset, len)` with a hard 48 MiB safety cap.
pub fn read_jpeg_range<R: Read + Seek>(
    reader: &mut R,
    file_len: u64,
    offset: u64,
    len: u64,
) -> Result<Vec<u8>, String> {
    const MAX_EMBEDDED_JPEG_BYTES: u64 = 48 * 1024 * 1024;
    if offset >= file_len || len < 32 {
        return Err("Invalid embedded JPEG range.".to_owned());
    }
    let actual_len = len.min(file_len - offset);
    if actual_len > MAX_EMBEDDED_JPEG_BYTES {
        return Err("Embedded JPEG exceeds safety size limit.".to_owned());
    }
    reader
        .seek(SeekFrom::Start(offset))
        .map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; actual_len as usize];
    reader.read_exact(&mut buf).map_err(|e| e.to_string())?;
    Ok(buf)
}

/// Parses EXIF `Orientation` (`1..=8`, tag `0x0112`) from an in-memory TIFF header block
/// (e.g. JPEG `APP1` payload after `"Exif\0\0"` or Canon CR3 `CMT1` box).
pub fn parse_tiff_ifd0_orientation(tiff: &[u8]) -> Option<u16> {
    if tiff.len() < 14 {
        return None;
    }
    let le = match (&tiff[0..2], tiff[2], tiff[3]) {
        (b"II", 0x2A, 0x00) | (b"II", 0x55, 0x00) | (b"II", 0x52, 0x4F) | (b"II", 0x52, 0x53) => {
            true
        }
        (b"MM", 0x00, 0x2A) => false,
        _ => return None,
    };
    let read_u16 = |off: usize| -> Option<u16> {
        let s = tiff.get(off..off + 2)?;
        Some(if le {
            u16::from_le_bytes([s[0], s[1]])
        } else {
            u16::from_be_bytes([s[0], s[1]])
        })
    };
    let read_u32 = |off: usize| -> Option<u32> {
        let s = tiff.get(off..off + 4)?;
        Some(if le {
            u32::from_le_bytes([s[0], s[1], s[2], s[3]])
        } else {
            u32::from_be_bytes([s[0], s[1], s[2], s[3]])
        })
    };

    let ifd0_off = read_u32(4)? as usize;
    let count = read_u16(ifd0_off)? as usize;
    if count > 512 {
        return None;
    }
    let entries_start = ifd0_off.checked_add(2)?;
    for i in 0..count {
        let entry_off = entries_start.checked_add(i * 12)?;
        if entry_off + 12 > tiff.len() {
            break;
        }
        let tag = read_u16(entry_off)?;
        if tag == 0x0112 {
            let typ = read_u16(entry_off + 2)?;
            let val = match typ {
                3 => read_u16(entry_off + 8)?,
                4 => read_u32(entry_off + 8)? as u16,
                _ => continue,
            };
            if (1..=8).contains(&val) {
                return Some(val);
            }
        }
    }
    None
}
