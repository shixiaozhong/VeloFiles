//! Multi-container Camera RAW preview extractor & pure-Rust DNG/CFA demosaic fallback.
//!
//! Tier 1 (Fast embedded camera ISP preview, typically 5–25 ms):
//! - TIFF / Exif / SubIFD / MakerNote containers: `.dng`, `.cr2`, `.nef`, `.nrw`, `.arw`, `.srf`,
//!   `.sr2`, `.orf`, `.rw2`, `.raw`, `.pef`, `.srw`, `.3fr`, `.fff`, `.iiq`, `.mef`, `.mos`,
//!   `.dcr`, `.kdc`, `.erf`
//! - Canon `.cr3` (ISO Base Media File Format `ftypcrx ` -> `CMT1` EXIF + `PRVW` / `THMB` JPEGs)
//! - Fujifilm `.raf` (`FUJIFILMCCD-RAW ` header -> embedded Film-Simulation JPEG)
//! - Canon `.crw` (CIFF `HEAPCCDR` tail directory -> `JpgFromRaw`)
//! - Konica Minolta `.mrw` (`\0MRM` -> `TTW` Exif block)
//! - Sigma `.x3f` (`FOVb` -> `IMA2`/`IMAG` preview section)
//!
//! Tier 2 (Pure-Rust DNG / TIFF raster & Bayer CFA sensor demosaic):
//! - Decodes uncompressed, PackBits, or Deflate 8/10/12/14/16-bit Strips & Tiles across RGB,
//!   Monochrome, and Bayer CFA (`PhotometricInterpretation = 32803`) with `BlackLevel`,
//!   `WhiteLevel`, `AsShotNeutral` white balance, bilinear demosaicing, and IEC sRGB gamma.
//!
//! Tier 3 (Windows WIC `IWICImagingFactory` fallback on Windows):
//! - Delegates to installed OS / Microsoft Raw Image Extension codecs via inherited file handle.

use std::collections::HashSet;
use std::fs::File;
use std::io::{BufReader, Read, Seek, SeekFrom};

use flate2::read::ZlibDecoder;
use image::{DynamicImage, ImageFormat, Rgb, RgbImage};

use crate::encode::{DecodedPreview, apply_exif_orientation, linear_to_srgb_u8};
use crate::jpeg_scan::{
    JpegProbe, parse_tiff_ifd0_orientation, probe_displayable_jpeg, probe_displayable_jpeg_at,
    read_jpeg_range,
};
use crate::psd::decode_packbits;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RawDecodeMode {
    Auto,
    EmbeddedOnly,
}

impl RawDecodeMode {
    pub fn from_setting(val: Option<&str>) -> Self {
        match val.unwrap_or("auto") {
            "embedded-only" => Self::EmbeddedOnly,
            _ => Self::Auto,
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct JpegCandidate {
    offset: u64,
    len: u64,
    probe: JpegProbe,
}

#[derive(Debug, Clone, Default)]
struct RawIfdInfo {
    width: u32,
    height: u32,
    bits_per_sample: Vec<u16>,
    samples_per_pixel: u16,
    compression: u16,
    photometric: u16,
    planar_config: u16,
    rows_per_strip: u32,
    strip_offsets: Vec<u64>,
    strip_byte_counts: Vec<u64>,
    tile_width: u32,
    tile_height: u32,
    tile_offsets: Vec<u64>,
    tile_byte_counts: Vec<u64>,
    cfa_repeat_dim: [u16; 2],
    cfa_pattern: Vec<u8>,
    black_level: Vec<f32>,
    white_level: Vec<f32>,
    as_shot_neutral: Vec<f32>,
}

/// Decodes a Camera RAW file from an open `File` handle.
pub fn decode_raw_file(
    file: &mut File,
    max_edge: u32,
    prefer_thumbnail: bool,
    mode: RawDecodeMode,
) -> Result<DecodedPreview, String> {
    let file_len = file.metadata().map_err(|e| e.to_string())?.len();
    if file_len < 32 {
        return Err("RAW file is empty or truncated.".to_owned());
    }

    match decode_raw_stream(&mut *file, file_len, max_edge, prefer_thumbnail, mode) {
        Ok(preview) => Ok(preview),
        Err(primary_err) => {
            #[cfg(windows)]
            if mode == RawDecodeMode::Auto
                && let Ok(wic_img) = decode_with_windows_wic(file)
            {
                return Ok(DecodedPreview::Image(wic_img));
            }
            Err(primary_err)
        }
    }
}

/// Pure-Rust streaming RAW decoder (testable over any `Read + Seek` stream).
pub fn decode_raw_stream<R: Read + Seek>(
    mut stream: R,
    file_len: u64,
    max_edge: u32,
    prefer_thumbnail: bool,
    mode: RawDecodeMode,
) -> Result<DecodedPreview, String> {
    stream.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
    let mut reader = BufReader::with_capacity(64 * 1024, stream);

    let mut magic = [0u8; 16];
    reader
        .read_exact(&mut magic)
        .map_err(|_| "RAW file header is truncated.".to_owned())?;

    // 1. Fujifilm RAF (`FUJIFILMCCD-RAW `)
    if &magic == b"FUJIFILMCCD-RAW " {
        return decode_fujifilm_raf(&mut reader, file_len, max_edge, prefer_thumbnail);
    }

    // 2. Canon CR3 (ISO BMFF `[size:4]ftypcrx `)
    if &magic[4..8] == b"ftyp" && (&magic[8..12] == b"crx " || &magic[8..12] == b"CRX ") {
        return decode_canon_cr3(&mut reader, file_len, max_edge, prefer_thumbnail);
    }

    // 3. Canon legacy CRW (CIFF `II\x1a\0\0\0HEAPCCDR` or `MM\x1a\0\0\0HEAPCCDR`)
    if (&magic[0..2] == b"II" || &magic[0..2] == b"MM")
        && magic[2] == 0x1A
        && &magic[6..14] == b"HEAPCCDR"
    {
        let le = &magic[0..2] == b"II";
        if let Ok(img) = decode_canon_ciff(&mut reader, file_len, le, max_edge, prefer_thumbnail) {
            return Ok(img);
        }
    }

    // 4. Konica Minolta MRW (`\0MRM`)
    if &magic[0..4] == b"\0MRM"
        && let Ok(img) = decode_minolta_mrw(&mut reader, file_len, max_edge, prefer_thumbnail, mode)
    {
        return Ok(img);
    }

    // 5. Sigma X3F (`FOVb`)
    if &magic[0..4] == b"FOVb"
        && let Ok(img) = decode_sigma_x3f(&mut reader, file_len, max_edge, prefer_thumbnail)
    {
        return Ok(img);
    }

    // 6. TIFF / DNG / CR2 / NEF / ARW / ORF / RW2 / PEF / SRW family
    if is_tiff_like_header(&magic[0..4]) {
        return decode_tiff_raw_container(
            &mut reader,
            0,
            file_len,
            max_edge,
            prefer_thumbnail,
            mode,
        );
    }

    // 7. Bounded displayable JPEG carver fallback for unusual RAW wrappers
    if let Some(preview) =
        carve_embedded_jpeg(&mut reader, file_len, None, max_edge, prefer_thumbnail)
    {
        return Ok(preview);
    }

    Err("Unrecognized or unsupported Camera RAW container format.".to_owned())
}

fn is_tiff_like_header(h: &[u8]) -> bool {
    matches!(
        (h[0], h[1], h[2], h[3]),
        // Standard Little-Endian TIFF (`II*\0`)
        (b'I', b'I', 0x2A, 0x00)
        // Panasonic RW2 (`IIU\0`)
        | (b'I', b'I', 0x55, 0x00)
        // Olympus ORF (`IIRO`, `IIRS`)
        | (b'I', b'I', b'R', b'O')
        | (b'I', b'I', b'R', b'S')
        // Standard Big-Endian TIFF (`MM\0*`)
        | (b'M', b'M', 0x00, 0x2A)
    )
}

const MAX_PASSTHROUGH_JPEG_BYTES: usize = 6 * 1024 * 1024;

fn select_best_candidate(
    candidates: &[JpegCandidate],
    max_edge: u32,
    prefer_thumbnail: bool,
) -> Option<JpegCandidate> {
    if candidates.is_empty() {
        return None;
    }
    // When a target `max_edge` is set, pick the smallest embedded preview that already meets the
    // requested resolution so we don't decode a 24MP+ full-size JPEG when a 2048px preview exists.
    if prefer_thumbnail || max_edge > 0 {
        let target = if prefer_thumbnail {
            max_edge.max(128)
        } else {
            max_edge
        };
        let sufficient = candidates
            .iter()
            .copied()
            .filter(|c| c.probe.max_edge() >= target)
            .min_by_key(|c| (c.probe.pixels(), c.len));
        if sufficient.is_some() {
            return sufficient;
        }
    }
    candidates
        .iter()
        .copied()
        .max_by_key(|c| (c.probe.pixels(), c.len))
}

fn resolve_preview_orientation(probe: JpegProbe, outer_orientation: Option<u16>) -> u16 {
    if let Some(inner) = probe.orientation {
        if inner > 1 {
            return inner;
        }
        // If the embedded JPEG explicitly says `Orientation = 1` AND is already portrait-oriented
        // while the raw sensor IFD0 says 90°/270° (`5..=8`), the camera firmware pre-rotated the
        // embedded preview pixels already — avoid rotating a second time.
        if inner == 1 && probe.height > probe.width && matches!(outer_orientation, Some(5..=8)) {
            return 1;
        }
    }
    outer_orientation.unwrap_or(1)
}

fn can_passthrough_jpeg(
    cand: JpegCandidate,
    orientation: u16,
    max_edge: u32,
    byte_len: usize,
) -> bool {
    if orientation != 1 || !(32..=MAX_PASSTHROUGH_JPEG_BYTES).contains(&byte_len) {
        return false;
    }
    if max_edge == 0 {
        return true;
    }
    // Allow up to 1.25x `max_edge` without re-encoding: avoids 15-70MB RGB decode + resize + JPEG
    // re-encode and keeps camera ISP rendering lossless.
    cand.probe.max_edge() <= max_edge.saturating_add(max_edge / 4)
}

fn decode_candidate<R: Read + Seek>(
    reader: &mut R,
    file_len: u64,
    cand: JpegCandidate,
    outer_orientation: Option<u16>,
    max_edge: u32,
) -> Result<DecodedPreview, String> {
    let bytes = read_jpeg_range(reader, file_len, cand.offset, cand.len)?;
    let orientation = resolve_preview_orientation(cand.probe, outer_orientation);
    if can_passthrough_jpeg(cand, orientation, max_edge, bytes.len()) {
        return Ok(DecodedPreview::RawJpeg(bytes));
    }
    let img = image::load_from_memory_with_format(&bytes, ImageFormat::Jpeg)
        .map_err(|e| format!("Embedded RAW JPEG decode failed: {e}"))?;
    Ok(DecodedPreview::Image(apply_exif_orientation(
        img,
        orientation,
    )))
}

fn decode_candidates_with_fallback<R: Read + Seek>(
    reader: &mut R,
    file_len: u64,
    candidates: &[JpegCandidate],
    outer_orientation: Option<u16>,
    max_edge: u32,
    prefer_thumbnail: bool,
) -> Option<DecodedPreview> {
    let mut pool = candidates.to_vec();
    while !pool.is_empty() {
        let best = select_best_candidate(&pool, max_edge, prefer_thumbnail)?;
        if let Ok(preview) = decode_candidate(reader, file_len, best, outer_orientation, max_edge) {
            return Some(preview);
        }
        pool.retain(|c| c.offset != best.offset);
    }
    None
}

fn add_jpeg_candidate<R: Read + Seek>(
    reader: &mut R,
    file_len: u64,
    offset: u64,
    len: u64,
    candidates: &mut Vec<JpegCandidate>,
) {
    if candidates.iter().any(|c| c.offset == offset) {
        return;
    }
    if let Some(probe) = probe_displayable_jpeg_at(reader, file_len, offset, len) {
        candidates.push(JpegCandidate {
            offset,
            len: len.min(file_len.saturating_sub(offset)),
            probe,
        });
    }
}

// --- 1. Fujifilm RAF ---

fn decode_fujifilm_raf<R: Read + Seek>(
    reader: &mut R,
    file_len: u64,
    max_edge: u32,
    prefer_thumbnail: bool,
) -> Result<DecodedPreview, String> {
    reader
        .seek(SeekFrom::Start(0x54))
        .map_err(|e| e.to_string())?;
    let mut b = [0u8; 8];
    reader.read_exact(&mut b).map_err(|e| e.to_string())?;
    let jpeg_off = u32::from_be_bytes([b[0], b[1], b[2], b[3]]) as u64;
    let jpeg_len = u32::from_be_bytes([b[4], b[5], b[6], b[7]]) as u64;

    let mut candidates = Vec::new();
    add_jpeg_candidate(reader, file_len, jpeg_off, jpeg_len, &mut candidates);

    // Fujifilm's embedded JPEG often contains an EXIF APP1 block with an IFD1 160x120 thumbnail.
    if prefer_thumbnail && jpeg_off < file_len && jpeg_len > 64 {
        let head_len = jpeg_len.min(64 * 1024).min(file_len - jpeg_off) as usize;
        let mut head = vec![0u8; head_len];
        if reader.seek(SeekFrom::Start(jpeg_off)).is_ok()
            && reader.read_exact(&mut head).is_ok()
            && let Some((sub_off, sub_len)) = find_exif_app1_thumb_in_jpeg(&head)
        {
            add_jpeg_candidate(
                reader,
                file_len,
                jpeg_off + sub_off as u64,
                sub_len as u64,
                &mut candidates,
            );
        }
    }

    let outer_orientation = candidates.first().and_then(|c| c.probe.orientation);
    decode_candidates_with_fallback(
        reader,
        file_len,
        &candidates,
        outer_orientation,
        max_edge,
        prefer_thumbnail,
    )
    .ok_or_else(|| "Fujifilm RAF file did not contain a readable embedded JPEG preview.".to_owned())
}

fn find_exif_app1_thumb_in_jpeg(jpeg_head: &[u8]) -> Option<(usize, usize)> {
    if jpeg_head.len() < 32 || &jpeg_head[0..2] != b"\xFF\xD8" {
        return None;
    }
    let mut pos = 2usize;
    while pos + 4 <= jpeg_head.len() && jpeg_head[pos] == 0xFF {
        while pos < jpeg_head.len() && jpeg_head[pos] == 0xFF {
            pos += 1;
        }
        if pos >= jpeg_head.len() {
            break;
        }
        let marker = jpeg_head[pos];
        pos += 1;
        if marker == 0xDA || marker == 0xD9 {
            break;
        }
        if pos + 2 > jpeg_head.len() {
            break;
        }
        let seg_len = u16::from_be_bytes([jpeg_head[pos], jpeg_head[pos + 1]]) as usize;
        if seg_len < 2 || pos + seg_len > jpeg_head.len() {
            break;
        }
        if marker == 0xE1 && seg_len > 16 && &jpeg_head[pos + 2..pos + 8] == b"Exif\0\0" {
            let tiff_base = pos + 8;
            let tiff = &jpeg_head[tiff_base..pos + seg_len];
            // Look for second IFD (`IFD1`) `0x0201` + `0x0202` thumbnail
            let le = tiff.starts_with(b"II");
            let ru16 = |o: usize| -> Option<u16> {
                let s = tiff.get(o..o + 2)?;
                Some(if le {
                    u16::from_le_bytes([s[0], s[1]])
                } else {
                    u16::from_be_bytes([s[0], s[1]])
                })
            };
            let ru32 = |o: usize| -> Option<u32> {
                let s = tiff.get(o..o + 4)?;
                Some(if le {
                    u32::from_le_bytes([s[0], s[1], s[2], s[3]])
                } else {
                    u32::from_be_bytes([s[0], s[1], s[2], s[3]])
                })
            };
            let ifd0 = ru32(4)? as usize;
            let n0 = ru16(ifd0)? as usize;
            let ifd1 = ru32(ifd0 + 2 + n0 * 12)? as usize;
            if ifd1 > 0 && ifd1 + 2 <= tiff.len() {
                let n1 = ru16(ifd1)? as usize;
                let mut toff = None;
                let mut tlen = None;
                for i in 0..n1.min(128) {
                    let eo = ifd1 + 2 + i * 12;
                    let tag = ru16(eo)?;
                    if tag == 0x0201 {
                        toff = ru32(eo + 8);
                    } else if tag == 0x0202 {
                        tlen = ru32(eo + 8);
                    }
                }
                if let (Some(o), Some(l)) = (toff, tlen) {
                    return Some((tiff_base + o as usize, l as usize));
                }
            }
        }
        pos += seg_len;
    }
    None
}

// --- 2. Canon CR3 (ISO BMFF) ---

const CANON_MOOV_UUID: [u8; 16] = [
    0x85, 0xC0, 0xB6, 0x87, 0x82, 0x0F, 0x11, 0xE0, 0x81, 0x11, 0xF4, 0xCE, 0x46, 0x2B, 0x6A, 0x48,
];
const CANON_PRVW_UUID: [u8; 16] = [
    0xEA, 0xF4, 0x2B, 0x5E, 0x1C, 0x98, 0x4B, 0x88, 0xB9, 0xFB, 0xB7, 0xDC, 0x40, 0x6E, 0x4D, 0x16,
];

fn read_bmff_box_header<R: Read + Seek>(
    reader: &mut R,
    pos: u64,
    parent_end: u64,
) -> Option<([u8; 4], u64, u64)> {
    if pos + 8 > parent_end {
        return None;
    }
    reader.seek(SeekFrom::Start(pos)).ok()?;
    let mut h = [0u8; 8];
    reader.read_exact(&mut h).ok()?;
    let size32 = u32::from_be_bytes([h[0], h[1], h[2], h[3]]) as u64;
    let btype = [h[4], h[5], h[6], h[7]];
    let (payload_start, box_end) = if size32 == 1 {
        if pos + 16 > parent_end {
            return None;
        }
        let mut ext = [0u8; 8];
        reader.read_exact(&mut ext).ok()?;
        let size64 = u64::from_be_bytes(ext);
        if size64 < 16 {
            return None;
        }
        (pos + 16, pos.checked_add(size64)?.min(parent_end))
    } else if size32 == 0 {
        (pos + 8, parent_end)
    } else {
        if size32 < 8 {
            return None;
        }
        (pos + 8, pos.checked_add(size32)?.min(parent_end))
    };
    Some((btype, payload_start, box_end))
}

fn scan_cr3_boxes<R: Read + Seek>(
    reader: &mut R,
    file_len: u64,
    start: u64,
    end: u64,
    depth: usize,
    orientation: &mut Option<u16>,
    candidates: &mut Vec<JpegCandidate>,
) {
    if depth > 6 {
        return;
    }
    let mut pos = start;
    while let Some((btype, payload_start, box_end)) = read_bmff_box_header(reader, pos, end) {
        let payload_len = box_end.saturating_sub(payload_start);
        match &btype {
            b"moov" => {
                scan_cr3_boxes(
                    reader,
                    file_len,
                    payload_start,
                    box_end,
                    depth + 1,
                    orientation,
                    candidates,
                );
            }
            b"uuid" if payload_len > 24 => {
                let mut uuid = [0u8; 16];
                if reader.seek(SeekFrom::Start(payload_start)).is_ok()
                    && reader.read_exact(&mut uuid).is_ok()
                {
                    if uuid == CANON_MOOV_UUID {
                        scan_cr3_boxes(
                            reader,
                            file_len,
                            payload_start + 16,
                            box_end,
                            depth + 1,
                            orientation,
                            candidates,
                        );
                    } else if uuid == CANON_PRVW_UUID {
                        // Canon preview container starts with an 8-byte flags/reserved field before child `PRVW` box
                        // (or directly at +16 on some models); check both alignments cleanly.
                        let inner_off = if read_bmff_box_header(reader, payload_start + 24, box_end)
                            .is_some_and(|(t, _, _)| &t == b"PRVW")
                        {
                            payload_start + 24
                        } else {
                            payload_start + 16
                        };
                        scan_cr3_boxes(
                            reader,
                            file_len,
                            inner_off,
                            box_end,
                            depth + 1,
                            orientation,
                            candidates,
                        );
                    }
                }
            }
            b"CMT1" if orientation.is_none() && payload_len >= 16 => {
                let read_len = payload_len.min(64 * 1024) as usize;
                let mut tiff_buf = vec![0u8; read_len];
                if reader.seek(SeekFrom::Start(payload_start)).is_ok()
                    && reader.read_exact(&mut tiff_buf).is_ok()
                {
                    *orientation = parse_tiff_ifd0_orientation(&tiff_buf);
                }
            }
            b"PRVW" | b"THMB" if payload_len > 32 => {
                // Locate SOI `FF D8 FF` within the first 32 bytes of the PRVW / THMB box payload.
                let head_len = payload_len.min(48) as usize;
                let mut head = vec![0u8; head_len];
                if reader.seek(SeekFrom::Start(payload_start)).is_ok()
                    && reader.read_exact(&mut head).is_ok()
                    && let Some(rel) = head
                        .windows(3)
                        .position(|w| w[0] == 0xFF && w[1] == 0xD8 && w[2] == 0xFF)
                {
                    let j_off = payload_start + rel as u64;
                    let j_len = box_end.saturating_sub(j_off);
                    add_jpeg_candidate(reader, file_len, j_off, j_len, candidates);
                }
            }
            _ => {}
        }
        if box_end <= pos {
            break;
        }
        pos = box_end;
    }
}

fn decode_canon_cr3<R: Read + Seek>(
    reader: &mut R,
    file_len: u64,
    max_edge: u32,
    prefer_thumbnail: bool,
) -> Result<DecodedPreview, String> {
    let mut orientation = None;
    let mut candidates = Vec::new();
    scan_cr3_boxes(
        reader,
        file_len,
        0,
        file_len,
        0,
        &mut orientation,
        &mut candidates,
    );

    decode_candidates_with_fallback(
        reader,
        file_len,
        &candidates,
        orientation,
        max_edge,
        prefer_thumbnail,
    )
    .ok_or_else(|| "Canon CR3 file did not contain a readable PRVW/THMB JPEG stream.".to_owned())
}

// --- 3. Canon legacy CRW (CIFF) ---

fn decode_canon_ciff<R: Read + Seek>(
    reader: &mut R,
    file_len: u64,
    le: bool,
    max_edge: u32,
    prefer_thumbnail: bool,
) -> Result<DecodedPreview, String> {
    let ru16 = |b: &[u8]| -> u16 {
        if le {
            u16::from_le_bytes([b[0], b[1]])
        } else {
            u16::from_be_bytes([b[0], b[1]])
        }
    };
    let ru32 = |b: &[u8]| -> u32 {
        if le {
            u32::from_le_bytes([b[0], b[1], b[2], b[3]])
        } else {
            u32::from_be_bytes([b[0], b[1], b[2], b[3]])
        }
    };

    reader.seek(SeekFrom::Start(2)).map_err(|e| e.to_string())?;
    let mut b4 = [0u8; 4];
    reader.read_exact(&mut b4).map_err(|e| e.to_string())?;
    let header_len = ru32(&b4) as u64;
    if header_len >= file_len {
        return Err("Invalid CIFF header length.".to_owned());
    }

    let mut candidates = Vec::new();
    let mut orientation = None;

    fn walk_ciff<R: Read + Seek>(
        reader: &mut R,
        file_len: u64,
        block_start: u64,
        block_end: u64,
        depth: usize,
        ru16: &dyn Fn(&[u8]) -> u16,
        ru32: &dyn Fn(&[u8]) -> u32,
        orientation: &mut Option<u16>,
        candidates: &mut Vec<JpegCandidate>,
    ) {
        if depth > 5 || block_end < block_start + 6 || block_end > file_len {
            return;
        }
        if reader.seek(SeekFrom::Start(block_end - 4)).is_err() {
            return;
        }
        let mut b4 = [0u8; 4];
        if reader.read_exact(&mut b4).is_err() {
            return;
        }
        let dir_rel = ru32(&b4) as u64;
        let dir_pos = block_start.saturating_add(dir_rel);
        if dir_pos + 2 > block_end - 4 || reader.seek(SeekFrom::Start(dir_pos)).is_err() {
            return;
        }
        let mut b2 = [0u8; 2];
        if reader.read_exact(&mut b2).is_err() {
            return;
        }
        let count = (ru16(&b2) as usize).min(256);
        let mut entries = Vec::with_capacity(count);
        for _ in 0..count {
            let mut rec = [0u8; 10];
            if reader.read_exact(&mut rec).is_err() {
                break;
            }
            let tag = ru16(&rec[0..2]);
            let len = ru32(&rec[2..6]) as u64;
            let off = ru32(&rec[6..10]) as u64;
            entries.push((tag, len, off));
        }
        for (tag, len, off) in entries {
            let in_record = (tag & 0x4000) != 0;
            let tag_type = tag & 0x3800;
            let tag_id = tag & 0x3FFF;
            if tag_type == 0x2800 || tag_type == 0x3000 {
                if !in_record {
                    let sub_start = block_start.saturating_add(off);
                    let sub_end = sub_start.saturating_add(len);
                    walk_ciff(
                        reader,
                        file_len,
                        sub_start,
                        sub_end,
                        depth + 1,
                        ru16,
                        ru32,
                        orientation,
                        candidates,
                    );
                }
            } else if (tag_id == 0x2007 || tag_id == 0x2008) && !in_record {
                let j_off = block_start.saturating_add(off);
                add_jpeg_candidate(reader, file_len, j_off, len, candidates);
            } else if tag_id == 0x1810 && !in_record && len >= 16 {
                let info_off = block_start.saturating_add(off);
                let mut info = [0u8; 16];
                if reader.seek(SeekFrom::Start(info_off)).is_ok()
                    && reader.read_exact(&mut info).is_ok()
                {
                    let rot_deg = ru32(&info[12..16]);
                    *orientation = match rot_deg {
                        90 => Some(6),
                        180 => Some(3),
                        270 => Some(8),
                        _ => Some(1),
                    };
                }
            }
        }
    }

    walk_ciff(
        reader,
        file_len,
        header_len,
        file_len,
        0,
        &ru16,
        &ru32,
        &mut orientation,
        &mut candidates,
    );

    decode_candidates_with_fallback(
        reader,
        file_len,
        &candidates,
        orientation,
        max_edge,
        prefer_thumbnail,
    )
    .ok_or_else(|| "Canon CRW file did not contain a readable embedded JPEG.".to_owned())
}

// --- 4. Konica Minolta MRW ---

fn decode_minolta_mrw<R: Read + Seek>(
    reader: &mut R,
    file_len: u64,
    max_edge: u32,
    prefer_thumbnail: bool,
    mode: RawDecodeMode,
) -> Result<DecodedPreview, String> {
    reader.seek(SeekFrom::Start(4)).map_err(|e| e.to_string())?;
    let mut b4 = [0u8; 4];
    reader.read_exact(&mut b4).map_err(|e| e.to_string())?;
    let meta_len = u32::from_be_bytes(b4) as u64;
    let meta_end = (8 + meta_len).min(file_len);
    let mut pos = 8u64;
    while pos + 8 <= meta_end {
        reader
            .seek(SeekFrom::Start(pos))
            .map_err(|e| e.to_string())?;
        let mut bh = [0u8; 8];
        reader.read_exact(&mut bh).map_err(|e| e.to_string())?;
        let blen = u32::from_be_bytes([bh[4], bh[5], bh[6], bh[7]]) as u64;
        let payload_pos = pos + 8;
        let next_pos = payload_pos.saturating_add(blen);
        if &bh[0..4] == b"\0TTW" && next_pos <= meta_end {
            return decode_tiff_raw_container(
                reader,
                payload_pos,
                file_len,
                max_edge,
                prefer_thumbnail,
                mode,
            );
        }
        pos = next_pos;
    }
    Err("Konica Minolta MRW file did not contain a TTW Exif block.".to_owned())
}

// --- 5. Sigma X3F ---

fn decode_sigma_x3f<R: Read + Seek>(
    reader: &mut R,
    file_len: u64,
    max_edge: u32,
    prefer_thumbnail: bool,
) -> Result<DecodedPreview, String> {
    if file_len < 64 {
        return Err("Truncated X3F file.".to_owned());
    }
    reader
        .seek(SeekFrom::Start(file_len - 4))
        .map_err(|e| e.to_string())?;
    let mut b4 = [0u8; 4];
    reader.read_exact(&mut b4).map_err(|e| e.to_string())?;
    let dir_off = u32::from_le_bytes(b4) as u64;
    if dir_off + 12 > file_len {
        return Err("Invalid X3F directory offset.".to_owned());
    }
    reader
        .seek(SeekFrom::Start(dir_off))
        .map_err(|e| e.to_string())?;
    let mut dh = [0u8; 12];
    reader.read_exact(&mut dh).map_err(|e| e.to_string())?;
    if &dh[0..4] != b"SECd" {
        return Err("Missing X3F SECd directory signature.".to_owned());
    }
    let count = (u32::from_le_bytes([dh[8], dh[9], dh[10], dh[11]]) as usize).min(128);
    let mut entries = Vec::with_capacity(count);
    for _ in 0..count {
        let mut e = [0u8; 12];
        if reader.read_exact(&mut e).is_err() {
            break;
        }
        let off = u32::from_le_bytes([e[0], e[1], e[2], e[3]]) as u64;
        let len = u32::from_le_bytes([e[4], e[5], e[6], e[7]]) as u64;
        let typ = [e[8], e[9], e[10], e[11]];
        entries.push((off, len, typ));
    }

    let mut candidates = Vec::new();
    for (off, len, typ) in entries {
        if (&typ == b"IMA2" || &typ == b"IMAG") && len > 28 && off + 28 < file_len {
            let mut sh = [0u8; 28];
            if reader.seek(SeekFrom::Start(off)).is_ok() && reader.read_exact(&mut sh).is_ok() {
                let data_fmt = u32::from_le_bytes([sh[12], sh[13], sh[14], sh[15]]);
                if &sh[0..4] == b"SECi" && data_fmt == 18 {
                    add_jpeg_candidate(reader, file_len, off + 28, len - 28, &mut candidates);
                }
            }
        }
    }

    decode_candidates_with_fallback(
        reader,
        file_len,
        &candidates,
        None,
        max_edge,
        prefer_thumbnail,
    )
    .ok_or_else(|| "Sigma X3F file did not contain an embedded JPEG preview.".to_owned())
}

// --- 6. Unified TIFF / DNG / CR2 / NEF / ARW / ORF / RW2 / PEF / SRW Container ---

struct TiffCursor {
    base: u64,
    le: bool,
}

impl TiffCursor {
    fn u16(&self, b: &[u8]) -> u16 {
        if self.le {
            u16::from_le_bytes([b[0], b[1]])
        } else {
            u16::from_be_bytes([b[0], b[1]])
        }
    }

    fn u32(&self, b: &[u8]) -> u32 {
        if self.le {
            u32::from_le_bytes([b[0], b[1], b[2], b[3]])
        } else {
            u32::from_be_bytes([b[0], b[1], b[2], b[3]])
        }
    }
}

fn type_unit_size(typ: u16) -> usize {
    match typ {
        1 | 2 | 6 | 7 => 1,
        3 | 8 => 2,
        4 | 9 | 11 | 13 => 4,
        5 | 10 | 12 => 8,
        _ => 0,
    }
}

#[derive(Clone)]
struct IfdEntry {
    tag: u16,
    typ: u16,
    count: u32,
    raw_val: [u8; 4],
}

fn read_entry_bytes<R: Read + Seek>(
    reader: &mut R,
    tc: &TiffCursor,
    file_len: u64,
    e: &IfdEntry,
    max_bytes: usize,
) -> Option<Vec<u8>> {
    let unit = type_unit_size(e.typ);
    if unit == 0 {
        return None;
    }
    let total = (e.count as usize).checked_mul(unit)?;
    if total == 0 {
        return Some(Vec::new());
    }
    let capped = total.min(max_bytes);
    if total <= 4 {
        Some(e.raw_val[..capped].to_vec())
    } else {
        let rel = tc.u32(&e.raw_val) as u64;
        let abs = tc.base.checked_add(rel)?;
        if abs.checked_add(capped as u64)? > file_len {
            return None;
        }
        reader.seek(SeekFrom::Start(abs)).ok()?;
        let mut buf = vec![0u8; capped];
        reader.read_exact(&mut buf).ok()?;
        Some(buf)
    }
}

fn entry_u64_vec<R: Read + Seek>(
    reader: &mut R,
    tc: &TiffCursor,
    file_len: u64,
    e: &IfdEntry,
) -> Vec<u64> {
    let Some(bytes) = read_entry_bytes(reader, tc, file_len, e, 256 * 1024) else {
        return Vec::new();
    };
    match e.typ {
        1 | 7 => bytes.into_iter().map(|b| b as u64).collect(),
        3 => bytes
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| tc.u16(c) as u64)
            .collect(),
        4 | 13 => bytes
            .as_chunks::<4>()
            .0
            .iter()
            .map(|c| tc.u32(c) as u64)
            .collect(),
        _ => Vec::new(),
    }
}

fn entry_first_u32<R: Read + Seek>(
    reader: &mut R,
    tc: &TiffCursor,
    file_len: u64,
    e: &IfdEntry,
) -> Option<u32> {
    entry_u64_vec(reader, tc, file_len, e)
        .first()
        .map(|&v| v as u32)
}

fn entry_f32_vec<R: Read + Seek>(
    reader: &mut R,
    tc: &TiffCursor,
    file_len: u64,
    e: &IfdEntry,
) -> Vec<f32> {
    let Some(bytes) = read_entry_bytes(reader, tc, file_len, e, 4096) else {
        return Vec::new();
    };
    match e.typ {
        1 | 3 | 4 => entry_u64_vec(reader, tc, file_len, e)
            .into_iter()
            .map(|v| v as f32)
            .collect(),
        5 => bytes
            .as_chunks::<8>()
            .0
            .iter()
            .map(|c| {
                let num = tc.u32(&c[0..4]) as f64;
                let den = tc.u32(&c[4..8]) as f64;
                if den.abs() > 1e-12 {
                    (num / den) as f32
                } else {
                    0.0
                }
            })
            .collect(),
        10 => bytes
            .as_chunks::<8>()
            .0
            .iter()
            .map(|c| {
                let num = (tc.u32(&c[0..4]) as i32) as f64;
                let den = (tc.u32(&c[4..8]) as i32) as f64;
                if den.abs() > 1e-12 {
                    (num / den) as f32
                } else {
                    0.0
                }
            })
            .collect(),
        11 => bytes
            .as_chunks::<4>()
            .0
            .iter()
            .map(|c| f32::from_bits(tc.u32(c)))
            .collect(),
        _ => Vec::new(),
    }
}

fn decode_tiff_raw_container<R: Read + Seek>(
    reader: &mut R,
    tiff_base: u64,
    file_len: u64,
    max_edge: u32,
    prefer_thumbnail: bool,
    mode: RawDecodeMode,
) -> Result<DecodedPreview, String> {
    if tiff_base + 8 > file_len {
        return Err("Truncated TIFF RAW header.".to_owned());
    }
    reader
        .seek(SeekFrom::Start(tiff_base))
        .map_err(|e| e.to_string())?;
    let mut head = [0u8; 8];
    reader.read_exact(&mut head).map_err(|e| e.to_string())?;
    if !is_tiff_like_header(&head[0..4]) {
        return Err("Invalid TIFF byte-order header.".to_owned());
    }
    let tc = TiffCursor {
        base: tiff_base,
        le: &head[0..2] == b"II",
    };
    let root_ifd_rel = tc.u32(&head[4..8]) as u64;

    let mut outer_orientation: Option<u16> = None;
    let mut candidates: Vec<JpegCandidate> = Vec::new();
    let mut raw_ifds: Vec<RawIfdInfo> = Vec::new();
    let mut root_cfa_dim = [0u16; 2];
    let mut root_cfa_pat: Vec<u8> = Vec::new();
    let mut root_as_shot_neutral: Vec<f32> = Vec::new();

    let mut queue: Vec<(u64, bool)> = vec![(root_ifd_rel, true)];
    let mut visited: HashSet<u64> = HashSet::new();

    while let Some((ifd_rel, is_root_ifd0)) = queue.pop() {
        if ifd_rel == 0 || visited.len() >= 64 {
            continue;
        }
        let Some(ifd_abs) = tc.base.checked_add(ifd_rel) else {
            continue;
        };
        if ifd_abs + 2 > file_len || !visited.insert(ifd_abs) {
            continue;
        }
        if reader.seek(SeekFrom::Start(ifd_abs)).is_err() {
            continue;
        }
        let mut cnt_buf = [0u8; 2];
        if reader.read_exact(&mut cnt_buf).is_err() {
            continue;
        }
        let entry_count = tc.u16(&cnt_buf) as usize;
        if entry_count > 1024 {
            continue;
        }
        let table_bytes = entry_count * 12;
        if ifd_abs + 2 + (table_bytes as u64) > file_len {
            continue;
        }
        let mut raw_table = vec![0u8; table_bytes];
        if reader.read_exact(&mut raw_table).is_err() {
            continue;
        }

        // Queue chained NextIFD
        let mut next_buf = [0u8; 4];
        if ifd_abs + 2 + (table_bytes as u64) + 4 <= file_len
            && reader.read_exact(&mut next_buf).is_ok()
        {
            let next_rel = tc.u32(&next_buf) as u64;
            if next_rel > 0 {
                queue.push((next_rel, false));
            }
        }

        let mut entries = Vec::with_capacity(entry_count);
        for chunk in raw_table.as_chunks::<12>().0 {
            entries.push(IfdEntry {
                tag: tc.u16(&chunk[0..2]),
                typ: tc.u16(&chunk[2..4]),
                count: tc.u32(&chunk[4..8]),
                raw_val: [chunk[8], chunk[9], chunk[10], chunk[11]],
            });
        }

        let mut info = RawIfdInfo {
            samples_per_pixel: 1,
            compression: 1,
            planar_config: 1,
            rows_per_strip: u32::MAX,
            ..Default::default()
        };
        let mut jpeg_off: Option<u64> = None;
        let mut jpeg_len: Option<u64> = None;

        for e in &entries {
            match e.tag {
                0x0100 => info.width = entry_first_u32(reader, &tc, file_len, e).unwrap_or(0),
                0x0101 => info.height = entry_first_u32(reader, &tc, file_len, e).unwrap_or(0),
                0x0102 => {
                    info.bits_per_sample = entry_u64_vec(reader, &tc, file_len, e)
                        .into_iter()
                        .map(|v| v as u16)
                        .collect();
                }
                0x0103 => {
                    info.compression =
                        entry_first_u32(reader, &tc, file_len, e).unwrap_or(1) as u16;
                }
                0x0106 => {
                    info.photometric =
                        entry_first_u32(reader, &tc, file_len, e).unwrap_or(0) as u16;
                }
                0x0111 => info.strip_offsets = entry_u64_vec(reader, &tc, file_len, e),
                0x0112 => {
                    if let Some(o) = entry_first_u32(reader, &tc, file_len, e) {
                        let o16 = o as u16;
                        if (1..=8).contains(&o16) && (is_root_ifd0 || outer_orientation.is_none()) {
                            outer_orientation = Some(o16);
                        }
                    }
                }
                0x0115 => {
                    info.samples_per_pixel =
                        entry_first_u32(reader, &tc, file_len, e).unwrap_or(1) as u16;
                }
                0x0116 => {
                    info.rows_per_strip =
                        entry_first_u32(reader, &tc, file_len, e).unwrap_or(u32::MAX);
                }
                0x0117 => info.strip_byte_counts = entry_u64_vec(reader, &tc, file_len, e),
                0x011C => {
                    info.planar_config =
                        entry_first_u32(reader, &tc, file_len, e).unwrap_or(1) as u16;
                }
                // SubIFDs
                0x014A => {
                    for sub in entry_u64_vec(reader, &tc, file_len, e) {
                        if sub > 0 {
                            queue.push((sub, false));
                        }
                    }
                }
                0x0142 => info.tile_width = entry_first_u32(reader, &tc, file_len, e).unwrap_or(0),
                0x0143 => info.tile_height = entry_first_u32(reader, &tc, file_len, e).unwrap_or(0),
                0x0144 => info.tile_offsets = entry_u64_vec(reader, &tc, file_len, e),
                0x0145 => info.tile_byte_counts = entry_u64_vec(reader, &tc, file_len, e),
                // JPEGInterchangeFormat & Length
                0x0201 => {
                    jpeg_off = entry_first_u32(reader, &tc, file_len, e).map(|v| v as u64);
                }
                0x0202 => {
                    jpeg_len = entry_first_u32(reader, &tc, file_len, e).map(|v| v as u64);
                }
                // Panasonic RW2 `JpgFromRaw` (tag 0x002E)
                0x002E => {
                    let unit = type_unit_size(e.typ).max(1);
                    let total = (e.count as u64).saturating_mul(unit as u64);
                    if total > 32 {
                        let rel = tc.u32(&e.raw_val) as u64;
                        add_jpeg_candidate(
                            reader,
                            file_len,
                            tc.base.saturating_add(rel),
                            total,
                            &mut candidates,
                        );
                    }
                }
                // ExifIFD
                0x8769 => {
                    for sub in entry_u64_vec(reader, &tc, file_len, e) {
                        if sub > 0 {
                            queue.push((sub, false));
                        }
                    }
                }
                // MakerNote (Nikon / Olympus / Pentax embedded preview IFDs)
                0x927C => {
                    let unit = type_unit_size(e.typ).max(1);
                    let total = (e.count as u64).saturating_mul(unit as u64);
                    if total > 24 {
                        let rel = tc.u32(&e.raw_val) as u64;
                        let mn_abs = tc.base.saturating_add(rel);
                        inspect_makernote(reader, &tc, file_len, mn_abs, total, &mut candidates);
                    }
                }
                // CFARepeatPatternDim (TIFF-EP / DNG)
                0x828D => {
                    let v = entry_u64_vec(reader, &tc, file_len, e);
                    if v.len() >= 2 {
                        info.cfa_repeat_dim = [v[0] as u16, v[1] as u16];
                    }
                }
                // CFAPattern (TIFF-EP `0x828E` or Exif `0xA302`)
                0x828E | 0xA302 => {
                    if let Some(bytes) = read_entry_bytes(reader, &tc, file_len, e, 64) {
                        if e.tag == 0xA302 && bytes.len() >= 8 {
                            let w = tc.u16(&bytes[0..2]);
                            let h = tc.u16(&bytes[2..4]);
                            info.cfa_repeat_dim = [h, w];
                            info.cfa_pattern = bytes[4..].to_vec();
                        } else {
                            info.cfa_pattern = bytes;
                        }
                    }
                }
                // DNG BlackLevel (`0xC61A`)
                0xC61A => info.black_level = entry_f32_vec(reader, &tc, file_len, e),
                // DNG WhiteLevel (`0xC61D`)
                0xC61D => info.white_level = entry_f32_vec(reader, &tc, file_len, e),
                // DNG AsShotNeutral (`0xC628`)
                0xC628 => {
                    let v = entry_f32_vec(reader, &tc, file_len, e);
                    if !v.is_empty() {
                        root_as_shot_neutral = v.clone();
                        info.as_shot_neutral = v;
                    }
                }
                // DNG PreviewImage / MakerNote preview offset aliases sometimes stored in DNG IFDs
                0xC68D => {}
                _ => {}
            }
        }

        if info.cfa_repeat_dim != [0, 0] && !info.cfa_pattern.is_empty() && root_cfa_pat.is_empty()
        {
            root_cfa_dim = info.cfa_repeat_dim;
            root_cfa_pat = info.cfa_pattern.clone();
        }

        // Candidate A: `0x0201` + `0x0202` JPEGInterchangeFormat
        if let (Some(joff), Some(jlen)) = (jpeg_off, jpeg_len)
            && jlen > 32
        {
            add_jpeg_candidate(
                reader,
                file_len,
                tc.base.saturating_add(joff),
                jlen,
                &mut candidates,
            );
        }

        // Candidate B: `StripOffsets` + `StripByteCounts` storing an embedded JPEG preview
        // (Canon CR2 IFD0, Nikon NEF SubIFD, Sony ARW IFD0, DNG Preview IFD, etc.)
        if !info.strip_offsets.is_empty()
            && info.strip_offsets.len() == info.strip_byte_counts.len()
        {
            if info.strip_offsets.len() == 1 {
                let soff = tc.base.saturating_add(info.strip_offsets[0]);
                let slen = info.strip_byte_counts[0];
                add_jpeg_candidate(reader, file_len, soff, slen, &mut candidates);
            } else if matches!(info.compression, 6 | 7 | 99) {
                // Multi-strip contiguous JPEG stream check
                let mut contiguous = true;
                let mut cur_end = info.strip_offsets[0] + info.strip_byte_counts[0];
                for i in 1..info.strip_offsets.len() {
                    if info.strip_offsets[i] != cur_end {
                        contiguous = false;
                        break;
                    }
                    cur_end += info.strip_byte_counts[i];
                }
                if contiguous {
                    let soff = tc.base.saturating_add(info.strip_offsets[0]);
                    let slen = cur_end - info.strip_offsets[0];
                    add_jpeg_candidate(reader, file_len, soff, slen, &mut candidates);
                }
            }
        }

        if info.width > 0 && info.height > 0 {
            if info.cfa_pattern.is_empty() && !root_cfa_pat.is_empty() {
                info.cfa_repeat_dim = root_cfa_dim;
                info.cfa_pattern = root_cfa_pat.clone();
            }
            if info.as_shot_neutral.is_empty() && !root_as_shot_neutral.is_empty() {
                info.as_shot_neutral = root_as_shot_neutral.clone();
            }
            raw_ifds.push(info);
        }
    }

    // Tier 1: Decode best embedded displayable JPEG preview!
    if let Some(img) = decode_candidates_with_fallback(
        reader,
        file_len,
        &candidates,
        outer_orientation,
        max_edge,
        prefer_thumbnail,
    ) {
        return Ok(img);
    }

    // Tier 1b: Quick bounded header carver in case an unfamiliar MakerNote held a JPEG preview
    if let Some(preview) = carve_embedded_jpeg(
        reader,
        file_len,
        outer_orientation,
        max_edge,
        prefer_thumbnail,
    ) {
        return Ok(preview);
    }

    if mode == RawDecodeMode::EmbeddedOnly {
        return Err(
            "No embedded JPEG preview found in RAW file (software decoding is disabled in plugin settings)."
                .to_owned(),
        );
    }

    // Tier 2: Pure-Rust DNG / TIFF raster & Bayer CFA demosaic decoder
    for ifd in select_demosaic_ifds(&mut raw_ifds) {
        if let Ok(img) = decode_raw_ifd(reader, &tc, file_len, &ifd, max_edge) {
            return Ok(DecodedPreview::Image(apply_exif_orientation(
                img,
                outer_orientation.unwrap_or(1),
            )));
        }
    }

    Err("RAW file contains no embedded JPEG preview and uses an unsupported proprietary sensor compression.".to_owned())
}

fn inspect_makernote<R: Read + Seek>(
    reader: &mut R,
    parent_tc: &TiffCursor,
    file_len: u64,
    mn_abs: u64,
    mn_len: u64,
    candidates: &mut Vec<JpegCandidate>,
) {
    if mn_abs + 24 > file_len {
        return;
    }
    let mut head = [0u8; 24];
    if reader.seek(SeekFrom::Start(mn_abs)).is_err() || reader.read_exact(&mut head).is_err() {
        return;
    }

    // 1. Nikon Type-3 MakerNote: `"Nikon\0"` + 4 version bytes + embedded TIFF header at +10
    if head.starts_with(b"Nikon\0") && is_tiff_like_header(&head[10..14]) {
        let sub_base = mn_abs + 10;
        let sub_tc = TiffCursor {
            base: sub_base,
            le: &head[10..12] == b"II",
        };
        let ifd_rel = sub_tc.u32(&head[14..18]) as u64;
        scan_simple_preview_ifd(reader, &sub_tc, file_len, ifd_rel, 0, candidates);
        return;
    }

    // 2. Olympus / OM System MakerNote: `"OLYMPUS\0II"` (offsets relative to `mn_abs`)
    if head.starts_with(b"OLYMPUS\0II") || head.starts_with(b"OM SYSTEM\0\0\0II") {
        let (ifd_rel, sub_le) = if head.starts_with(b"OLYMPUS\0II") {
            (u16::from_le_bytes([head[10], head[11]]) as u64, true)
        } else {
            (16u64, true)
        };
        let sub_tc = TiffCursor {
            base: mn_abs,
            le: sub_le,
        };
        scan_olympus_makernote_ifd(
            reader,
            &sub_tc,
            file_len,
            mn_abs + mn_len,
            ifd_rel,
            candidates,
        );
        return;
    }

    // 3. Legacy Olympus `"OLYMP\0"` (8-byte prefix, offsets relative to outer `parent_tc.base`)
    if head.starts_with(b"OLYMP\0") {
        let rel_from_tiff = (mn_abs + 8).saturating_sub(parent_tc.base);
        scan_olympus_makernote_ifd(
            reader,
            parent_tc,
            file_len,
            mn_abs + mn_len,
            rel_from_tiff,
            candidates,
        );
    }
}

fn scan_simple_preview_ifd<R: Read + Seek>(
    reader: &mut R,
    tc: &TiffCursor,
    file_len: u64,
    ifd_rel: u64,
    depth: usize,
    candidates: &mut Vec<JpegCandidate>,
) {
    if depth > 2 || ifd_rel == 0 {
        return;
    }
    let Some(ifd_abs) = tc.base.checked_add(ifd_rel) else {
        return;
    };
    if ifd_abs + 2 > file_len || reader.seek(SeekFrom::Start(ifd_abs)).is_err() {
        return;
    }
    let mut b2 = [0u8; 2];
    if reader.read_exact(&mut b2).is_err() {
        return;
    }
    let count = (tc.u16(&b2) as usize).min(256);
    if ifd_abs + 2 + (count * 12) as u64 > file_len {
        return;
    }
    let mut tbl = vec![0u8; count * 12];
    if reader.read_exact(&mut tbl).is_err() {
        return;
    }
    let mut j_off = None;
    let mut j_len = None;
    let mut sub_ifds = Vec::new();
    for chunk in tbl.as_chunks::<12>().0 {
        let e = IfdEntry {
            tag: tc.u16(&chunk[0..2]),
            typ: tc.u16(&chunk[2..4]),
            count: tc.u32(&chunk[4..8]),
            raw_val: [chunk[8], chunk[9], chunk[10], chunk[11]],
        };
        match e.tag {
            0x0011 => {
                if let Some(sub) = entry_first_u32(reader, tc, file_len, &e) {
                    sub_ifds.push(sub as u64);
                }
            }
            0x0201 => j_off = entry_first_u32(reader, tc, file_len, &e).map(|v| v as u64),
            0x0202 => j_len = entry_first_u32(reader, tc, file_len, &e).map(|v| v as u64),
            _ => {}
        }
    }
    if let (Some(o), Some(l)) = (j_off, j_len) {
        add_jpeg_candidate(reader, file_len, tc.base.saturating_add(o), l, candidates);
    }
    for sub in sub_ifds {
        scan_simple_preview_ifd(reader, tc, file_len, sub, depth + 1, candidates);
    }
}

fn scan_olympus_makernote_ifd<R: Read + Seek>(
    reader: &mut R,
    tc: &TiffCursor,
    file_len: u64,
    _mn_end: u64,
    ifd_rel: u64,
    candidates: &mut Vec<JpegCandidate>,
) {
    let Some(ifd_abs) = tc.base.checked_add(ifd_rel) else {
        return;
    };
    if ifd_abs + 2 > file_len || reader.seek(SeekFrom::Start(ifd_abs)).is_err() {
        return;
    }
    let mut b2 = [0u8; 2];
    if reader.read_exact(&mut b2).is_err() {
        return;
    }
    let count = (tc.u16(&b2) as usize).min(256);
    if ifd_abs + 2 + (count * 12) as u64 > file_len {
        return;
    }
    let mut tbl = vec![0u8; count * 12];
    if reader.read_exact(&mut tbl).is_err() {
        return;
    }
    let mut cam_settings_rel = None;
    for chunk in tbl.as_chunks::<12>().0 {
        let e = IfdEntry {
            tag: tc.u16(&chunk[0..2]),
            typ: tc.u16(&chunk[2..4]),
            count: tc.u32(&chunk[4..8]),
            raw_val: [chunk[8], chunk[9], chunk[10], chunk[11]],
        };
        if e.tag == 0x0100 && e.count > 64 {
            let rel = tc.u32(&e.raw_val) as u64;
            add_jpeg_candidate(
                reader,
                file_len,
                tc.base.saturating_add(rel),
                e.count as u64,
                candidates,
            );
        } else if e.tag == 0x2020 {
            cam_settings_rel = Some(tc.u32(&e.raw_val) as u64);
        }
    }
    if let Some(cs_rel) = cam_settings_rel {
        let Some(cs_abs) = tc.base.checked_add(cs_rel) else {
            return;
        };
        if cs_abs + 2 <= file_len
            && reader.seek(SeekFrom::Start(cs_abs)).is_ok()
            && reader.read_exact(&mut b2).is_ok()
        {
            let n = (tc.u16(&b2) as usize).min(256);
            if cs_abs + 2 + (n * 12) as u64 <= file_len {
                let mut ctbl = vec![0u8; n * 12];
                if reader.read_exact(&mut ctbl).is_ok() {
                    let mut p_start = None;
                    let mut p_len = None;
                    for chunk in ctbl.as_chunks::<12>().0 {
                        let e = IfdEntry {
                            tag: tc.u16(&chunk[0..2]),
                            typ: tc.u16(&chunk[2..4]),
                            count: tc.u32(&chunk[4..8]),
                            raw_val: [chunk[8], chunk[9], chunk[10], chunk[11]],
                        };
                        if e.tag == 0x0101 {
                            p_start = entry_first_u32(reader, tc, file_len, &e).map(|v| v as u64);
                        } else if e.tag == 0x0102 {
                            p_len = entry_first_u32(reader, tc, file_len, &e).map(|v| v as u64);
                        }
                    }
                    if let (Some(ps), Some(pl)) = (p_start, p_len) {
                        // Some Olympus models store PreviewImageStart relative to MakerNote base,
                        // others relative to outer TIFF header (0). Try both safely!
                        add_jpeg_candidate(
                            reader,
                            file_len,
                            tc.base.saturating_add(ps),
                            pl,
                            candidates,
                        );
                        if tc.base > 0 {
                            add_jpeg_candidate(reader, file_len, ps, pl, candidates);
                        }
                    }
                }
            }
        }
    }
}

/// Bounded scan of the leading metadata region (up to 4 MiB) for displayable embedded JPEGs.
fn carve_embedded_jpeg<R: Read + Seek>(
    reader: &mut R,
    file_len: u64,
    outer_orientation: Option<u16>,
    max_edge: u32,
    prefer_thumbnail: bool,
) -> Option<DecodedPreview> {
    let scan_len = file_len.min(4 * 1024 * 1024) as usize;
    if scan_len < 64 {
        return None;
    }
    reader.seek(SeekFrom::Start(0)).ok()?;
    let mut buf = vec![0u8; scan_len];
    reader.read_exact(&mut buf).ok()?;

    let mut candidates = Vec::new();
    let mut i = 0usize;
    while i + 16 < buf.len() {
        if buf[i] == 0xFF
            && buf[i + 1] == 0xD8
            && buf[i + 2] == 0xFF
            && matches!(buf[i + 3], 0xDB | 0xE0 | 0xE1 | 0xE2 | 0xEE | 0xFE)
            && let Some(probe) = probe_displayable_jpeg(&buf[i..])
        {
            let rem = file_len - (i as u64);
            let max_j = rem.min(24 * 1024 * 1024);
            candidates.push(JpegCandidate {
                offset: i as u64,
                len: max_j,
                probe,
            });
            if candidates.len() >= 8 {
                break;
            }
        }
        i += 1;
    }

    decode_candidates_with_fallback(
        reader,
        file_len,
        &candidates,
        outer_orientation,
        max_edge,
        prefer_thumbnail,
    )
}

// --- Tier 2: Pure-Rust DNG / TIFF Linear & Bayer CFA Demosaic ---

fn select_demosaic_ifds(ifds: &mut [RawIfdInfo]) -> Vec<RawIfdInfo> {
    let mut eligible: Vec<RawIfdInfo> = ifds
        .iter()
        .filter(|i| {
            i.width > 0
                && i.height > 0
                && matches!(i.photometric, 0 | 1 | 2 | 32803 | 34892)
                && matches!(i.compression, 1 | 8 | 32773 | 32946)
                && i.planar_config == 1
        })
        .cloned()
        .collect();
    eligible.sort_by(|a, b| {
        let pa = (a.width as u64) * (a.height as u64);
        let pb = (b.width as u64) * (b.height as u64);
        pb.cmp(&pa)
    });
    eligible
}

fn decompress_chunk(raw: &[u8], compression: u16, expected_len: usize) -> Result<Vec<u8>, String> {
    // Strips and padded tiles have their own dimensions, independent of the sensor bounds.
    if expected_len > 256 * 1024 * 1024 {
        return Err("RAW chunk exceeds the preview memory budget.".into());
    }
    match compression {
        1 => raw
            .get(..expected_len)
            .map(<[u8]>::to_vec)
            .ok_or_else(|| "Truncated RAW chunk.".into()),
        8 | 32946 => {
            let mut out = vec![0; expected_len];
            ZlibDecoder::new(raw)
                .read_exact(&mut out)
                .map_err(|e| format!("RAW Deflate chunk decode failed: {e}"))?;
            Ok(out)
        }
        32773 => {
            let mut out = vec![0u8; expected_len];
            decode_packbits(raw, &mut out)?;
            Ok(out)
        }
        other => Err(format!("Unsupported RAW chunk compression ({other}).")),
    }
}

fn unpack_samples_u16(row_bytes: &[u8], count: usize, bps: u16, le: bool) -> Vec<u16> {
    let mut out = vec![0u16; count];
    match bps {
        8 => {
            for (i, dst) in out.iter_mut().enumerate() {
                if i < row_bytes.len() {
                    *dst = row_bytes[i] as u16;
                }
            }
        }
        16 => {
            for (i, dst) in out.iter_mut().enumerate() {
                let o = i * 2;
                if o + 1 < row_bytes.len() {
                    *dst = if le {
                        u16::from_le_bytes([row_bytes[o], row_bytes[o + 1]])
                    } else {
                        u16::from_be_bytes([row_bytes[o], row_bytes[o + 1]])
                    };
                }
            }
        }
        10 | 12 | 14 => {
            // Standard TIFF/DNG MSB-first packed bitstream
            let bits = bps as usize;
            let mask = (1u32 << bits) - 1;
            let mut bit_pos = 0usize;
            for dst in &mut out {
                let byte_idx = bit_pos / 8;
                let shift_in_first = bit_pos % 8;
                let b0 = *row_bytes.get(byte_idx).unwrap_or(&0) as u32;
                let b1 = *row_bytes.get(byte_idx + 1).unwrap_or(&0) as u32;
                let b2 = *row_bytes.get(byte_idx + 2).unwrap_or(&0) as u32;
                let window = (b0 << 16) | (b1 << 8) | b2;
                let right_shift = 24usize.saturating_sub(shift_in_first + bits);
                *dst = ((window >> right_shift) & mask) as u16;
                bit_pos += bits;
            }
        }
        _ => {}
    }
    out
}

fn decode_raw_ifd<R: Read + Seek>(
    reader: &mut R,
    tc: &TiffCursor,
    file_len: u64,
    ifd: &RawIfdInfo,
    max_edge: u32,
) -> Result<DynamicImage, String> {
    let w = ifd.width as usize;
    let h = ifd.height as usize;
    if w == 0 || h == 0 || (w as u64) * (h as u64) > 120_000_000 {
        return Err("RAW sensor dimensions exceed software demosaic limit.".to_owned());
    }
    let bps = ifd.bits_per_sample.first().copied().unwrap_or(16);
    if !matches!(bps, 8 | 10 | 12 | 14 | 16) {
        return Err(format!("Unsupported RAW BitsPerSample ({bps})."));
    }
    let spp = (ifd.samples_per_pixel.max(1)) as usize;
    if !matches!(spp, 1 | 3 | 4) {
        return Err(format!("Unsupported RAW SamplesPerPixel ({spp})."));
    }

    let total_samples = w
        .checked_mul(h)
        .and_then(|p| p.checked_mul(spp))
        .filter(|&n| n <= 192 * 1024 * 1024)
        .ok_or("RAW samples exceed the preview memory budget.")?;
    let mut samples = vec![0u16; total_samples];

    if !ifd.strip_offsets.is_empty() && ifd.strip_offsets.len() == ifd.strip_byte_counts.len() {
        let rps = (ifd.rows_per_strip as usize).clamp(1, h);
        if ifd.strip_offsets.len() < h.div_ceil(rps) {
            return Err("Incomplete RAW strip table.".into());
        }
        let row_samples = w * spp;
        let row_bytes = (row_samples * (bps as usize)).div_ceil(8);
        for (idx, (&soff_rel, &slen)) in ifd
            .strip_offsets
            .iter()
            .zip(&ifd.strip_byte_counts)
            .enumerate()
        {
            let y0 = idx * rps;
            if y0 >= h {
                break;
            }
            let rows_here = (h - y0).min(rps);
            let abs_off = tc.base.saturating_add(soff_rel);
            if slen == 0 || slen > 128 * 1024 * 1024 || abs_off.saturating_add(slen) > file_len {
                return Err("Invalid RAW strip range.".to_owned());
            }
            reader
                .seek(SeekFrom::Start(abs_off))
                .map_err(|e| e.to_string())?;
            let mut comp = vec![0u8; slen as usize];
            reader.read_exact(&mut comp).map_err(|e| e.to_string())?;
            let expected = rows_here * row_bytes;
            let raw = decompress_chunk(&comp, ifd.compression, expected)?;
            for (r, row) in raw.chunks_exact(row_bytes).enumerate() {
                let unpacked = unpack_samples_u16(row, row_samples, bps, tc.le);
                let dst_start = (y0 + r) * row_samples;
                samples[dst_start..dst_start + row_samples].copy_from_slice(&unpacked);
            }
        }
    } else if !ifd.tile_offsets.is_empty()
        && ifd.tile_offsets.len() == ifd.tile_byte_counts.len()
        && ifd.tile_width > 0
        && ifd.tile_height > 0
    {
        let tw = ifd.tile_width as usize;
        let th = ifd.tile_height as usize;
        let tiles_across = w.div_ceil(tw);
        let tile_row_samples = tw * spp;
        let tile_row_bytes = (tile_row_samples * (bps as usize)).div_ceil(8);
        let expected_tile_bytes = th
            .checked_mul(tile_row_bytes)
            .ok_or("RAW tile size overflow")?;
        if ifd.tile_offsets.len() < tiles_across * h.div_ceil(th) {
            return Err("Incomplete RAW tile table.".into());
        }

        for (tidx, (&toff_rel, &tlen)) in ifd
            .tile_offsets
            .iter()
            .zip(&ifd.tile_byte_counts)
            .enumerate()
        {
            let tx = (tidx % tiles_across) * tw;
            let ty = (tidx / tiles_across) * th;
            if ty >= h {
                break;
            }
            let abs_off = tc.base.saturating_add(toff_rel);
            if tlen == 0 || tlen > 64 * 1024 * 1024 || abs_off.saturating_add(tlen) > file_len {
                return Err("Invalid RAW tile range.".to_owned());
            }
            reader
                .seek(SeekFrom::Start(abs_off))
                .map_err(|e| e.to_string())?;
            let mut comp = vec![0u8; tlen as usize];
            reader.read_exact(&mut comp).map_err(|e| e.to_string())?;
            let raw = decompress_chunk(&comp, ifd.compression, expected_tile_bytes)?;
            let copy_w = (w - tx).min(tw);
            let copy_h = (h - ty).min(th);
            for (r, row) in raw.chunks_exact(tile_row_bytes).take(copy_h).enumerate() {
                let unpacked = unpack_samples_u16(row, copy_w * spp, bps, tc.le);
                let dst_off = ((ty + r) * w + tx) * spp;
                samples[dst_off..dst_off + copy_w * spp].copy_from_slice(&unpacked);
            }
        }
    } else {
        return Err("RAW IFD has neither strip nor tile data.".to_owned());
    }

    let default_white = ((1u32 << bps) - 1) as f32;
    let white = ifd
        .white_level
        .first()
        .copied()
        .filter(|&v| v > 1.0)
        .unwrap_or(default_white);
    let black0 = ifd.black_level.first().copied().unwrap_or(0.0);
    let denom = (white - black0).max(1.0);

    // Compute white-balance channel gains from `AsShotNeutral` (normalized so green gain = 1.0)
    let mut wb = [1.0f32, 1.0f32, 1.0f32];
    if ifd.as_shot_neutral.len() >= 3 {
        let nr = ifd.as_shot_neutral[0].max(1e-4);
        let ng = ifd.as_shot_neutral[1].max(1e-4);
        let nb = ifd.as_shot_neutral[2].max(1e-4);
        wb = [(ng / nr).clamp(0.25, 4.0), 1.0, (ng / nb).clamp(0.25, 4.0)];
    }

    let work_cap = (max_edge.max(256).saturating_mul(2)).clamp(512, 4096) as usize;
    let step = (w.max(h).div_ceil(work_cap)).max(1);
    let out_w = w.div_ceil(step) as u32;
    let out_h = h.div_ceil(step) as u32;
    let mut rgb_out = RgbImage::new(out_w, out_h);

    if ifd.photometric == 32803 && spp == 1 {
        // Bayer CFA demosaicing (0 = Red, 1 = Green, 2 = Blue in TIFF-EP / DNG CFAPattern)
        let (pw, ph) = if ifd.cfa_repeat_dim[0] > 0 && ifd.cfa_repeat_dim[1] > 0 {
            (
                ifd.cfa_repeat_dim[1] as usize,
                ifd.cfa_repeat_dim[0] as usize,
            )
        } else {
            (2usize, 2usize)
        };
        let pat: &[u8] = if ifd.cfa_pattern.is_empty() && (pw, ph) == (2, 2) {
            &[0, 1, 1, 2] // Default RGGB only for a missing 2x2 pattern.
        } else {
            ifd.cfa_pattern
                .get(..pw * ph)
                .ok_or("Incomplete RAW CFA pattern.")?
        };
        let color_at = |x: usize, y: usize| -> u8 {
            let c = pat[(y % ph) * pw + (x % pw)];
            if c <= 2 { c } else { 1 }
        };
        let norm_at = |x: usize, y: usize| -> f32 {
            let v = samples[y * w + x] as f32;
            ((v - black0) / denom).clamp(0.0, 1.0)
        };

        for oy in 0..out_h as usize {
            let y = (oy * step).min(h - 1);
            let ym = y.saturating_sub(1);
            let yp = (y + 1).min(h - 1);
            for ox in 0..out_w as usize {
                let x = (ox * step).min(w - 1);
                let xm = x.saturating_sub(1);
                let xp = (x + 1).min(w - 1);

                let mut sum = [0.0f32; 3];
                let mut cnt = [0u32; 3];
                for ny in [ym, y, yp] {
                    for nx in [xm, x, xp] {
                        let c = color_at(nx, ny) as usize;
                        // Give center pixel higher weight when matching its native CFA channel
                        let weight = if nx == x && ny == y { 2 } else { 1 };
                        sum[c] += norm_at(nx, ny) * (weight as f32);
                        cnt[c] += weight;
                    }
                }
                let r = if cnt[0] > 0 {
                    (sum[0] / cnt[0] as f32) * wb[0]
                } else {
                    0.0
                };
                let g = if cnt[1] > 0 {
                    (sum[1] / cnt[1] as f32) * wb[1]
                } else {
                    0.0
                };
                let b = if cnt[2] > 0 {
                    (sum[2] / cnt[2] as f32) * wb[2]
                } else {
                    0.0
                };
                rgb_out.put_pixel(
                    ox as u32,
                    oy as u32,
                    Rgb([
                        linear_to_srgb_u8(r),
                        linear_to_srgb_u8(g),
                        linear_to_srgb_u8(b),
                    ]),
                );
            }
        }
    } else {
        // Linear Raw / RGB (`Photometric == 2` or `34892`) or Monochrome (`0` / `1`)
        let invert_mono = ifd.photometric == 0;
        let is_linear = ifd.photometric == 34892 || bps > 8;
        for oy in 0..out_h as usize {
            let y = (oy * step).min(h - 1);
            for ox in 0..out_w as usize {
                let x = (ox * step).min(w - 1);
                let idx = (y * w + x) * spp;
                let to_u8 = |raw_v: u16, gain: f32| -> u8 {
                    let mut n = ((raw_v as f32 - black0) / denom).clamp(0.0, 1.0) * gain;
                    if invert_mono {
                        n = (1.0 - n).clamp(0.0, 1.0);
                    }
                    if is_linear {
                        linear_to_srgb_u8(n)
                    } else {
                        (n.clamp(0.0, 1.0) * 255.0 + 0.5) as u8
                    }
                };
                let px = if spp >= 3 {
                    Rgb([
                        to_u8(samples[idx], wb[0]),
                        to_u8(samples[idx + 1], wb[1]),
                        to_u8(samples[idx + 2], wb[2]),
                    ])
                } else {
                    let l = to_u8(samples[idx], 1.0);
                    Rgb([l, l, l])
                };
                rgb_out.put_pixel(ox as u32, oy as u32, px);
            }
        }
    }

    Ok(DynamicImage::ImageRgb8(rgb_out))
}

#[cfg(windows)]
fn decode_with_windows_wic(file: &mut File) -> Result<DynamicImage, String> {
    use image::RgbaImage;
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::Graphics::Imaging::{
        CLSID_WICImagingFactory, GUID_WICPixelFormat32bppRGBA, IWICImagingFactory,
        WICBitmapDitherTypeNone, WICBitmapPaletteTypeCustom, WICDecodeMetadataCacheOnDemand,
    };
    use windows::Win32::System::Com::{
        CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
        CoUninitialize,
    };

    file.rewind().map_err(|e| e.to_string())?;
    unsafe {
        let init_hr = CoInitializeEx(None, COINIT_MULTITHREADED);
        let should_uninit = init_hr.is_ok();

        let res = (|| -> Result<DynamicImage, String> {
            let factory: IWICImagingFactory =
                CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)
                    .map_err(|e| format!("WIC factory init failed: {e}"))?;
            let decoder = factory
                .CreateDecoderFromFileHandle(
                    file.as_raw_handle() as usize,
                    std::ptr::null(),
                    WICDecodeMetadataCacheOnDemand,
                )
                .map_err(|e| format!("WIC open failed: {e}"))?;
            let frame = decoder
                .GetFrame(0)
                .map_err(|e| format!("WIC frame read failed: {e}"))?;

            let mut width = 0u32;
            let mut height = 0u32;
            frame
                .GetSize(&mut width, &mut height)
                .map_err(|e| format!("WIC GetSize failed: {e}"))?;
            if width == 0 || height == 0 || (width as u64) * (height as u64) > 150_000_000 {
                return Err("Unsupported WIC RAW dimensions.".to_owned());
            }

            let converter = factory
                .CreateFormatConverter()
                .map_err(|e| format!("WIC converter creation failed: {e}"))?;
            converter
                .Initialize(
                    &frame,
                    &GUID_WICPixelFormat32bppRGBA,
                    WICBitmapDitherTypeNone,
                    None,
                    0.0,
                    WICBitmapPaletteTypeCustom,
                )
                .map_err(|e| format!("WIC RGBA conversion failed: {e}"))?;

            let stride = width.checked_mul(4).ok_or("WIC stride overflow")?;
            let buf_len = (stride as usize)
                .checked_mul(height as usize)
                .ok_or("WIC buffer overflow")?;
            let mut pixels = vec![0u8; buf_len];
            converter
                .CopyPixels(std::ptr::null(), stride, &mut pixels)
                .map_err(|e| format!("WIC pixel copy failed: {e}"))?;

            RgbaImage::from_raw(width, height, pixels)
                .map(DynamicImage::ImageRgba8)
                .ok_or_else(|| "Failed to build image from WIC buffer.".to_owned())
        })();

        if should_uninit {
            CoUninitialize();
        }
        res
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{Compression, write::ZlibEncoder};
    use std::io::{Cursor, Write};

    #[test]
    fn constrains_raw_chunk_output_and_rejects_truncation() {
        let mut encoder = ZlibEncoder::new(Vec::new(), Compression::fast());
        encoder.write_all(&[1, 2, 3, 4]).unwrap();
        let encoded = encoder.finish().unwrap();
        assert_eq!(decompress_chunk(&encoded, 8, 2).unwrap(), [1, 2]);
        assert!(decompress_chunk(&encoded, 8, 5).is_err());
        assert!(decompress_chunk(&[1], 1, 2).is_err());
        assert!(decompress_chunk(&[], 32773, usize::MAX).is_err());
    }

    #[test]
    fn incomplete_cfa_pattern_returns_an_error() {
        let info = RawIfdInfo {
            width: 3,
            height: 2,
            bits_per_sample: vec![8],
            samples_per_pixel: 1,
            compression: 1,
            photometric: 32803,
            rows_per_strip: 2,
            strip_offsets: vec![0],
            strip_byte_counts: vec![6],
            cfa_repeat_dim: [2, 3],
            cfa_pattern: vec![0, 1, 1, 2],
            ..Default::default()
        };
        let tc = TiffCursor { base: 0, le: true };
        let result = decode_raw_ifd(&mut Cursor::new([1; 6]), &tc, 6, &info, 128);
        assert!(result.unwrap_err().contains("CFA pattern"));
    }
}
