//! Streaming Adobe Photoshop `.PSD` (v1) & `.PSB` (v2) preview and thumbnail decoder.
//!
//! Designed for strict 1 GiB AppContainer memory limits:
//! - Extracts Image Resource `1036` / `1033` embedded JPEG thumbnails in < 2 ms for thumbnails
//!   or fallback previews.
//! - Streams and downsamples Merged Image Data scanline-by-scanline (Raw, RLE PackBits, ZIP, and
//!   ZIP with prediction) across Bitmap, Grayscale, Duotone, Indexed, RGB, CMYK, and CIE Lab modes
//!   in 1/8/16/32-bit depths without allocating full-canvas buffers on multi-gigabyte PSBs.
//! - Falls back to compositing visible layers when Merged Image Data is omitted.

use std::io::{BufReader, Read, Seek, SeekFrom};

use flate2::read::ZlibDecoder;
use image::{DynamicImage, GenericImageView, ImageFormat, Rgba, RgbaImage};

use crate::encode::linear_to_srgb_u8;

const MAX_PSD_DIMENSION: u32 = 300_000;
const MAX_RESOURCE_THUMB_BYTES: u32 = 32 * 1024 * 1024;
const MAX_LAYER_COUNT: usize = 4096;
// Allow two bytes per sample byte even for one-byte literal runs, plus padding.
const MAX_PACKED_ROW_BYTES: usize = MAX_PSD_DIMENSION as usize * 4 * 2 + 1024;

#[derive(Debug, Clone, Copy)]
struct PsdHeader {
    version: u16,
    channels: u16,
    height: u32,
    width: u32,
    depth: u16,
    color_mode: u16,
}

#[derive(Debug, Clone, Copy)]
struct EmbeddedThumbRef {
    res_id: u16,
    offset: u64,
    len: u32,
}

#[derive(Debug, Clone, Copy)]
struct LayerSectionRef {
    records_offset: u64,
    section_end: u64,
    layer_count: usize,
}

fn read_u8<R: Read>(r: &mut R) -> Result<u8, String> {
    let mut b = [0u8; 1];
    r.read_exact(&mut b).map_err(|e| e.to_string())?;
    Ok(b[0])
}

fn read_u16_be<R: Read>(r: &mut R) -> Result<u16, String> {
    let mut b = [0u8; 2];
    r.read_exact(&mut b).map_err(|e| e.to_string())?;
    Ok(u16::from_be_bytes(b))
}

fn read_i16_be<R: Read>(r: &mut R) -> Result<i16, String> {
    let mut b = [0u8; 2];
    r.read_exact(&mut b).map_err(|e| e.to_string())?;
    Ok(i16::from_be_bytes(b))
}

fn read_u32_be<R: Read>(r: &mut R) -> Result<u32, String> {
    let mut b = [0u8; 4];
    r.read_exact(&mut b).map_err(|e| e.to_string())?;
    Ok(u32::from_be_bytes(b))
}

fn read_i32_be<R: Read>(r: &mut R) -> Result<i32, String> {
    let mut b = [0u8; 4];
    r.read_exact(&mut b).map_err(|e| e.to_string())?;
    Ok(i32::from_be_bytes(b))
}

fn read_u64_be<R: Read>(r: &mut R) -> Result<u64, String> {
    let mut b = [0u8; 8];
    r.read_exact(&mut b).map_err(|e| e.to_string())?;
    Ok(u64::from_be_bytes(b))
}

/// Decodes a `.psd` or `.psb` stream into a [`DynamicImage`] bounded for `max_edge`.
pub fn decode_psd<R: Read + Seek>(
    mut file: R,
    file_len: u64,
    max_edge: u32,
    prefer_thumbnail: bool,
) -> Result<DynamicImage, String> {
    file.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
    let mut reader = BufReader::with_capacity(64 * 1024, file);

    let mut sig = [0u8; 4];
    reader
        .read_exact(&mut sig)
        .map_err(|_| "File is too short to be a PSD/PSB document.".to_owned())?;
    if &sig != b"8BPS" {
        return Err("Invalid PSD/PSB header signature (expected 8BPS).".to_owned());
    }

    let version = read_u16_be(&mut reader)?;
    if version != 1 && version != 2 {
        return Err(format!(
            "Unsupported PSD version {version} (expected 1 or 2)."
        ));
    }

    let mut reserved = [0u8; 6];
    reader
        .read_exact(&mut reserved)
        .map_err(|e| e.to_string())?;

    let channels = read_u16_be(&mut reader)?;
    let height = read_u32_be(&mut reader)?;
    let width = read_u32_be(&mut reader)?;
    let depth = read_u16_be(&mut reader)?;
    let color_mode = read_u16_be(&mut reader)?;

    if channels == 0 || channels > 64 {
        return Err(format!("Unsupported PSD channel count ({channels})."));
    }
    if width == 0 || height == 0 || width > MAX_PSD_DIMENSION || height > MAX_PSD_DIMENSION {
        return Err(format!("Invalid PSD dimensions ({width}x{height})."));
    }
    if !matches!(depth, 1 | 8 | 16 | 32) {
        return Err(format!("Unsupported PSD bit depth ({depth})."));
    }

    let header = PsdHeader {
        version,
        channels,
        height,
        width,
        depth,
        color_mode,
    };

    // 2. Color Mode Data Section
    let color_data_len = read_u32_be(&mut reader)? as u64;
    let color_data_start = reader.stream_position().map_err(|e| e.to_string())?;
    let color_data_end = color_data_start
        .checked_add(color_data_len)
        .filter(|&end| end <= file_len)
        .ok_or_else(|| "Corrupted PSD color mode data length.".to_owned())?;

    let mut indexed_palette = None;
    if color_mode == 2 && color_data_len >= 768 {
        let mut pal = vec![0u8; 768];
        reader.read_exact(&mut pal).map_err(|e| e.to_string())?;
        indexed_palette = Some(pal);
    }
    reader
        .seek(SeekFrom::Start(color_data_end))
        .map_err(|e| e.to_string())?;

    // 3. Image Resources Section
    let resources_len = read_u32_be(&mut reader)? as u64;
    let resources_start = reader.stream_position().map_err(|e| e.to_string())?;
    let resources_end = resources_start
        .checked_add(resources_len)
        .filter(|&end| end <= file_len)
        .ok_or_else(|| "Corrupted PSD image resources length.".to_owned())?;

    let thumb_ref = scan_image_resources(&mut reader, resources_end);
    reader
        .seek(SeekFrom::Start(resources_end))
        .map_err(|e| e.to_string())?;

    // Fast path for `op == "thumbnail"`: if an embedded JPEG thumbnail exists and is large enough
    // (or the canvas itself is smaller/comparable), decode it immediately without touching layers
    // or multi-hundred-MB composite scanlines.
    if prefer_thumbnail && let Some(tref) = thumb_ref {
        if let Ok(thumb_img) = decode_embedded_thumbnail(&mut reader, tref) {
            let (tw, th) = thumb_img.dimensions();
            if tw.max(th) >= max_edge.min(160) || width.max(height) > 2048 {
                return Ok(thumb_img);
            }
        }
        reader
            .seek(SeekFrom::Start(resources_end))
            .map_err(|e| e.to_string())?;
    }

    // 4. Layer and Mask Information Section
    let layer_mask_len = if version == 2 {
        read_u64_be(&mut reader)?
    } else {
        read_u32_be(&mut reader)? as u64
    };
    let layer_section_start = reader.stream_position().map_err(|e| e.to_string())?;
    let layer_section_end = layer_section_start
        .checked_add(layer_mask_len)
        .filter(|&end| end <= file_len)
        .ok_or_else(|| "Corrupted PSD layer and mask section length.".to_owned())?;

    let mut has_merged_alpha = false;
    let mut has_any_layers = false;
    let mut layer_ref = None;

    if layer_mask_len >= if version == 2 { 10 } else { 6 } {
        let mut layer_info_len = if version == 2 {
            read_u64_be(&mut reader)?
        } else {
            read_u32_be(&mut reader)? as u64
        };
        // Per Adobe spec, layer_info_len is rounded up to a multiple of 2.
        if layer_info_len % 2 != 0 {
            layer_info_len = layer_info_len.saturating_add(1);
        }
        let info_start = reader.stream_position().map_err(|e| e.to_string())?;
        let info_end = info_start
            .saturating_add(layer_info_len)
            .min(layer_section_end);
        if layer_info_len >= 2 && info_start + 2 <= info_end {
            let raw_count = read_i16_be(&mut reader)?;
            if raw_count < 0 {
                has_merged_alpha = true;
            }
            let abs_count = raw_count.unsigned_abs() as usize;
            if abs_count > 0 {
                has_any_layers = true;
                if abs_count <= MAX_LAYER_COUNT
                    && let Ok(rec_off) = reader.stream_position()
                {
                    layer_ref = Some(LayerSectionRef {
                        records_offset: rec_off,
                        section_end: info_end,
                        layer_count: abs_count,
                    });
                }
            }
        }
    }

    // 5. Merged Image Data Section
    let merged_err = if layer_section_end + 2 <= file_len {
        reader
            .seek(SeekFrom::Start(layer_section_end))
            .map_err(|e| e.to_string())?;
        match decode_merged_image_data(
            &mut reader,
            file_len,
            header,
            indexed_palette.as_deref(),
            has_merged_alpha,
            has_any_layers,
            max_edge,
        ) {
            Ok(img) => return Ok(img),
            Err(e) => Some(e),
        }
    } else {
        None
    };

    // 6. Fallback A: Composite visible 8-bit/16-bit RGB layers when Merged Image Data is absent
    if let Some(lref) = layer_ref
        && header.color_mode == 3
        && matches!(header.depth, 8 | 16)
        && let Ok(img) = composite_visible_layers(&mut reader, header, lref, max_edge)
    {
        return Ok(img);
    }

    // 7. Fallback B: Embedded Image Resource 1036 / 1033 JPEG thumbnail
    if let Some(tref) = thumb_ref
        && let Ok(img) = decode_embedded_thumbnail(&mut reader, tref)
    {
        return Ok(img);
    }

    Err(merged_err.unwrap_or_else(|| {
        "PSD/PSB file contains neither merged compatibility image data nor a readable preview."
            .to_owned()
    }))
}

fn scan_image_resources<R: Read + Seek>(
    reader: &mut R,
    resources_end: u64,
) -> Option<EmbeddedThumbRef> {
    let mut best: Option<EmbeddedThumbRef> = None;
    while let Ok(pos) = reader.stream_position() {
        if pos + 12 > resources_end {
            break;
        }
        let mut sig = [0u8; 4];
        if reader.read_exact(&mut sig).is_err() {
            break;
        }
        if !matches!(&sig, b"8BIM" | b"MeSa" | b"AgHg" | b"PHUT" | b"DCSR") {
            break;
        }
        let Ok(res_id) = read_u16_be(reader) else {
            break;
        };
        let Ok(name_len) = read_u8(reader) else {
            break;
        };
        // Pascal string (1 length byte + name_len bytes) padded to an even byte count.
        let name_skip = i64::from(name_len) + i64::from(name_len.is_multiple_of(2));
        if reader.seek(SeekFrom::Current(name_skip)).is_err() {
            break;
        }
        let Ok(data_len) = read_u32_be(reader) else {
            break;
        };
        let Ok(data_offset) = reader.stream_position() else {
            break;
        };
        let padded_len = (data_len as u64) + ((data_len as u64) & 1);
        let Some(next_block) = data_offset.checked_add(padded_len) else {
            break;
        };
        if next_block > resources_end {
            break;
        }

        if (res_id == 1036 || res_id == 1033)
            && data_len > 28
            && data_len <= MAX_RESOURCE_THUMB_BYTES
        {
            // Prefer 1036 (RGB JPEG) over legacy 1033 (BGR JPEG).
            if best.is_none() || res_id == 1036 {
                best = Some(EmbeddedThumbRef {
                    res_id,
                    offset: data_offset,
                    len: data_len,
                });
            }
        }

        if reader.seek(SeekFrom::Start(next_block)).is_err() {
            break;
        }
    }
    best
}

fn decode_embedded_thumbnail<R: Read + Seek>(
    reader: &mut R,
    tref: EmbeddedThumbRef,
) -> Result<DynamicImage, String> {
    reader
        .seek(SeekFrom::Start(tref.offset))
        .map_err(|e| e.to_string())?;
    let mut header = [0u8; 28];
    reader.read_exact(&mut header).map_err(|e| e.to_string())?;
    let format = u32::from_be_bytes([header[0], header[1], header[2], header[3]]);
    let width = u32::from_be_bytes([header[4], header[5], header[6], header[7]]);
    let height = u32::from_be_bytes([header[8], header[9], header[10], header[11]]);

    let payload_len = (tref.len - 28) as usize;
    let mut payload = vec![0u8; payload_len];
    reader.read_exact(&mut payload).map_err(|e| e.to_string())?;

    let mut img = if format == 1 {
        image::load_from_memory_with_format(&payload, ImageFormat::Jpeg)
            .or_else(|_| image::load_from_memory(&payload))
            .map_err(|e| format!("Embedded PSD JPEG thumbnail decode failed: {e}"))?
    } else if format == 0 && width > 0 && height > 0 {
        let row_bytes = (width as usize * 3).next_multiple_of(4);
        if payload.len() < row_bytes.saturating_mul(height as usize) {
            return Err("Truncated raw PSD thumbnail resource.".to_owned());
        }
        let mut rgba = RgbaImage::new(width, height);
        for y in 0..height {
            let row = &payload[y as usize * row_bytes..];
            for x in 0..width {
                let o = x as usize * 3;
                rgba.put_pixel(x, y, Rgba([row[o], row[o + 1], row[o + 2], 255]));
            }
        }
        DynamicImage::ImageRgba8(rgba)
    } else {
        return Err(format!(
            "Unsupported PSD thumbnail resource format ({format})."
        ));
    };

    // Resource 1033 stores channels in BGR order instead of RGB.
    if tref.res_id == 1033 {
        let mut rgba = img.into_rgba8();
        for px in rgba.pixels_mut() {
            px.0.swap(0, 2);
        }
        img = DynamicImage::ImageRgba8(rgba);
    }

    Ok(img)
}

fn base_channel_count(color_mode: u16, total_channels: u16) -> Result<usize, String> {
    match color_mode {
        0 | 1 | 2 | 8 => Ok(1),
        3 | 9 => {
            if total_channels < 3 {
                return Err(format!(
                    "PSD color mode {color_mode} requires at least 3 channels, got {total_channels}."
                ));
            }
            Ok(3)
        }
        4 => {
            if total_channels < 4 {
                return Err(format!(
                    "PSD CMYK mode requires at least 4 channels, got {total_channels}."
                ));
            }
            Ok(4)
        }
        7 => Ok((total_channels as usize).clamp(1, 4)),
        other => Err(format!("Unsupported PSD color mode ({other}).")),
    }
}

fn decode_merged_image_data<R: Read + Seek>(
    reader: &mut R,
    file_len: u64,
    header: PsdHeader,
    palette: Option<&[u8]>,
    has_merged_alpha: bool,
    has_any_layers: bool,
    max_edge: u32,
) -> Result<DynamicImage, String> {
    let compression = read_u16_be(reader)?;
    let data_pos = reader.stream_position().map_err(|e| e.to_string())?;
    if data_pos >= file_len {
        return Err("PSD merged image data section is empty.".to_owned());
    }

    let base_ch = base_channel_count(header.color_mode, header.channels)?;
    // Read alpha channel only when Photoshop explicitly flagged merged transparency
    // (`layer_count < 0`) or when the file is a flat document (`layer_count == 0`) with an alpha
    // channel. Multi-layer documents with `layer_count > 0` use extra channels for saved
    // selection masks / spot channels rather than composite opacity.
    let read_alpha = (header.channels as usize) > base_ch && (has_merged_alpha || !has_any_layers);
    let needed_channels = base_ch + usize::from(read_alpha);

    let work_cap = (max_edge.max(256).saturating_mul(2)).clamp(512, 4096);
    let step = (header.width.max(header.height).div_ceil(work_cap)).max(1) as usize;
    let out_w = (header.width as usize).div_ceil(step) as u32;
    let out_h = (header.height as usize).div_ceil(step) as u32;
    let plane_len = (out_w as usize)
        .checked_mul(out_h as usize)
        .ok_or_else(|| "Output plane size overflow.".to_owned())?;

    let raw_row_bytes = match header.depth {
        1 => (header.width as usize).div_ceil(8),
        8 => header.width as usize,
        16 => (header.width as usize)
            .checked_mul(2)
            .ok_or("Row byte overflow")?,
        32 => (header.width as usize)
            .checked_mul(4)
            .ok_or("Row byte overflow")?,
        _ => return Err("Unsupported bit depth".to_owned()),
    };

    let mut planes = vec![vec![0u8; plane_len]; needed_channels];
    // Transfer curves apply to linear color samples, never to opacity.
    let linear_color = |ch: usize| ch < base_ch && matches!(header.color_mode, 1 | 3);

    match compression {
        0 => {
            // Raw uncompressed planar channels
            let ch_stride = (header.height as u64)
                .checked_mul(raw_row_bytes as u64)
                .ok_or("Channel stride overflow")?;
            let required_end = data_pos
                .checked_add(ch_stride.saturating_mul(needed_channels as u64))
                .ok_or("Offset overflow")?;
            if required_end > file_len {
                return Err("Truncated uncompressed PSD image data.".to_owned());
            }
            let mut row_buf = vec![0u8; raw_row_bytes];
            for (ch, plane) in planes.iter_mut().enumerate() {
                let ch_start = data_pos + (ch as u64) * ch_stride;
                if step == 1 {
                    reader
                        .seek(SeekFrom::Start(ch_start))
                        .map_err(|e| e.to_string())?;
                    for oy in 0..out_h as usize {
                        reader.read_exact(&mut row_buf).map_err(|e| e.to_string())?;
                        sample_row_to_u8(
                            &row_buf,
                            header.width as usize,
                            header.depth,
                            linear_color(ch),
                            1,
                            &mut plane[oy * out_w as usize..(oy + 1) * out_w as usize],
                        );
                    }
                } else {
                    for oy in 0..out_h as usize {
                        let sy = oy * step;
                        let row_off = ch_start + (sy as u64) * (raw_row_bytes as u64);
                        reader
                            .seek(SeekFrom::Start(row_off))
                            .map_err(|e| e.to_string())?;
                        reader.read_exact(&mut row_buf).map_err(|e| e.to_string())?;
                        sample_row_to_u8(
                            &row_buf,
                            header.width as usize,
                            header.depth,
                            linear_color(ch),
                            step,
                            &mut plane[oy * out_w as usize..(oy + 1) * out_w as usize],
                        );
                    }
                }
            }
        }
        1 => {
            // RLE (PackBits) compressed scanlines
            let total_rows = (header.channels as usize)
                .checked_mul(header.height as usize)
                .ok_or("Row count overflow")?;
            let count_entry_bytes = if header.version == 2 { 4usize } else { 2usize };
            let table_bytes = total_rows
                .checked_mul(count_entry_bytes)
                .ok_or("RLE table overflow")?;
            let rle_data_start = data_pos
                .checked_add(table_bytes as u64)
                .filter(|&p| p <= file_len)
                .ok_or_else(|| "Truncated PSD RLE scanline table.".to_owned())?;

            let needed_rows = needed_channels * (header.height as usize);
            let mut row_lengths = Vec::with_capacity(needed_rows);
            let mut remaining = file_len - rle_data_start;
            for _ in 0..needed_rows {
                let len = if header.version == 2 {
                    read_u32_be(reader)?
                } else {
                    read_u16_be(reader)? as u32
                };
                if len as usize > MAX_PACKED_ROW_BYTES || u64::from(len) > remaining {
                    return Err("Invalid PSD RLE scanline length.".into());
                }
                remaining -= u64::from(len);
                row_lengths.push(len);
            }

            reader
                .seek(SeekFrom::Start(rle_data_start))
                .map_err(|e| e.to_string())?;

            let mut comp_buf = Vec::with_capacity(raw_row_bytes + 128);
            let mut row_buf = vec![0u8; raw_row_bytes];
            let mut pending_skip: u64 = 0;

            for (ch, plane) in planes.iter_mut().enumerate() {
                let base_row = ch * (header.height as usize);
                for sy in 0..header.height as usize {
                    let comp_len = row_lengths[base_row + sy] as usize;
                    if sy % step != 0 {
                        pending_skip += comp_len as u64;
                        continue;
                    }
                    if pending_skip > 0 {
                        reader
                            .seek(SeekFrom::Current(pending_skip as i64))
                            .map_err(|e| e.to_string())?;
                        pending_skip = 0;
                    }
                    comp_buf.resize(comp_len, 0);
                    reader
                        .read_exact(&mut comp_buf)
                        .map_err(|e| format!("Truncated PSD RLE scanline: {e}"))?;
                    decode_packbits(&comp_buf, &mut row_buf)?;
                    let oy = sy / step;
                    sample_row_to_u8(
                        &row_buf,
                        header.width as usize,
                        header.depth,
                        linear_color(ch),
                        step,
                        &mut plane[oy * out_w as usize..(oy + 1) * out_w as usize],
                    );
                }
            }
        }
        2 | 3 => {
            // ZIP without prediction (2) or ZIP with horizontal differencing prediction (3)
            let mut z = ZlibDecoder::new(reader);
            let mut row_buf = vec![0u8; raw_row_bytes];
            for (ch, plane) in planes.iter_mut().enumerate() {
                for sy in 0..header.height as usize {
                    z.read_exact(&mut row_buf)
                        .map_err(|e| format!("PSD ZIP stream decode failed: {e}"))?;
                    if sy % step != 0 {
                        continue;
                    }
                    if compression == 3 {
                        undo_zip_prediction(&mut row_buf, header.width as usize, header.depth);
                    }
                    let oy = sy / step;
                    sample_row_to_u8(
                        &row_buf,
                        header.width as usize,
                        header.depth,
                        linear_color(ch),
                        step,
                        &mut plane[oy * out_w as usize..(oy + 1) * out_w as usize],
                    );
                }
            }
        }
        other => {
            return Err(format!(
                "Unsupported PSD image compression method ({other})."
            ));
        }
    }

    let rgba = planes_to_rgba(
        &planes,
        out_w,
        out_h,
        header.color_mode,
        palette,
        read_alpha,
        has_merged_alpha,
    )?;
    Ok(DynamicImage::ImageRgba8(rgba))
}

/// Decode one complete scanline or TIFF chunk. Ignore padding after the last run.
pub(crate) fn decode_packbits(src: &[u8], dst: &mut [u8]) -> Result<(), String> {
    let mut si = 0usize;
    let mut di = 0usize;
    while si < src.len() && di < dst.len() {
        let header = src[si] as i8;
        si += 1;
        if header >= 0 {
            let count = (header as usize) + 1;
            if count > src.len() - si || count > dst.len() - di {
                return Err("Invalid PackBits literal run.".into());
            }
            dst[di..di + count].copy_from_slice(&src[si..si + count]);
            si += count;
            di += count;
        } else if header != -128 {
            if si >= src.len() {
                break;
            }
            let val = src[si];
            si += 1;
            let count = (1 - (header as isize)) as usize;
            if count > dst.len() - di {
                return Err("Invalid PackBits repeat run.".into());
            }
            dst[di..di + count].fill(val);
            di += count;
        }
    }
    if di != dst.len() {
        return Err("Incomplete PackBits data.".into());
    }
    Ok(())
}

fn undo_zip_prediction(row: &mut [u8], width: usize, depth: u16) {
    match depth {
        8 => {
            for i in 1..row.len() {
                row[i] = row[i].wrapping_add(row[i - 1]);
            }
        }
        16 => {
            let mut prev = 0u16;
            for chunk in row.as_chunks_mut::<2>().0 {
                let cur = u16::from_be_bytes([chunk[0], chunk[1]]).wrapping_add(prev);
                let b = cur.to_be_bytes();
                chunk[0] = b[0];
                chunk[1] = b[1];
                prev = cur;
            }
        }
        32 => {
            // Photoshop 32-bit float ZIP prediction applies byte-level horizontal delta across
            // planar-split byte lanes [MSB..][B1..][B2..][LSB..], then interleaves back to BE f32.
            for i in 1..row.len() {
                row[i] = row[i].wrapping_add(row[i - 1]);
            }
            if row.len() == width * 4 {
                let copy = row.to_vec();
                for x in 0..width {
                    row[x * 4] = copy[x];
                    row[x * 4 + 1] = copy[width + x];
                    row[x * 4 + 2] = copy[width * 2 + x];
                    row[x * 4 + 3] = copy[width * 3 + x];
                }
            }
        }
        _ => {}
    }
}

fn sample_row_to_u8(
    row: &[u8],
    width: usize,
    depth: u16,
    is_linear_hdr: bool,
    step: usize,
    out: &mut [u8],
) {
    match depth {
        1 => {
            for (ox, dst) in out.iter_mut().enumerate() {
                let sx = (ox * step).min(width - 1);
                let bit = (row[sx / 8] >> (7 - (sx & 7))) & 1;
                // In Photoshop Bitmap mode (0), 0 = white (255) and 1 = black (0).
                *dst = if bit == 0 { 255 } else { 0 };
            }
        }
        8 => {
            if step == 1 {
                out.copy_from_slice(&row[..out.len()]);
            } else {
                for (ox, dst) in out.iter_mut().enumerate() {
                    let sx = (ox * step).min(width - 1);
                    *dst = row[sx];
                }
            }
        }
        16 => {
            for (ox, dst) in out.iter_mut().enumerate() {
                let sx = (ox * step).min(width - 1);
                let w = u16::from_be_bytes([row[sx * 2], row[sx * 2 + 1]]);
                // Note: Photoshop 16-bit uses range 0..=32768 (0x8000 = 1.0) in many internal buffers,
                // WAIT: in PSD file disk format, 16-bit channels are stored as full 0..=65535 unsigned
                // big-endian integers (`(w + 128) / 257`).
                *dst = ((w as u32 * 255 + 32767) / 65535) as u8;
            }
        }
        32 => {
            for (ox, dst) in out.iter_mut().enumerate() {
                let sx = (ox * step).min(width - 1);
                let o = sx * 4;
                let f = f32::from_be_bytes([row[o], row[o + 1], row[o + 2], row[o + 3]]);
                let val = if f.is_nan() { 0.0 } else { f };
                *dst = if is_linear_hdr {
                    linear_to_srgb_u8(val)
                } else {
                    (val.clamp(0.0, 1.0) * 255.0 + 0.5) as u8
                };
            }
        }
        _ => {}
    }
}

fn planes_to_rgba(
    planes: &[Vec<u8>],
    width: u32,
    height: u32,
    color_mode: u16,
    palette: Option<&[u8]>,
    has_alpha_plane: bool,
    unmatte_white: bool,
) -> Result<RgbaImage, String> {
    let len = (width as usize) * (height as usize);
    let mut raw = vec![0u8; len * 4];

    match color_mode {
        // Bitmap, Grayscale, Duotone
        0 | 1 | 8 => {
            let g_plane = &planes[0];
            let a_plane = if has_alpha_plane {
                Some(&planes[1])
            } else {
                None
            };
            for i in 0..len {
                let mut g = g_plane[i];
                let a = a_plane.map_or(255, |p| p[i]);
                if unmatte_white && a > 0 && a < 255 {
                    g = unmatte_white_channel(g, a);
                }
                raw[i * 4] = g;
                raw[i * 4 + 1] = g;
                raw[i * 4 + 2] = g;
                raw[i * 4 + 3] = a;
            }
        }
        // Indexed color (256-entry RGB palette: 256 R, 256 G, 256 B)
        2 => {
            let idx_plane = &planes[0];
            let a_plane = if has_alpha_plane {
                Some(&planes[1])
            } else {
                None
            };
            for i in 0..len {
                let idx = idx_plane[i] as usize;
                let (r, g, b) = if let Some(pal) = palette {
                    (pal[idx], pal[256 + idx], pal[512 + idx])
                } else {
                    (idx as u8, idx as u8, idx as u8)
                };
                raw[i * 4] = r;
                raw[i * 4 + 1] = g;
                raw[i * 4 + 2] = b;
                raw[i * 4 + 3] = a_plane.map_or(255, |p| p[i]);
            }
        }
        // RGB
        3 => {
            let r_plane = &planes[0];
            let g_plane = &planes[1];
            let b_plane = &planes[2];
            let a_plane = if has_alpha_plane {
                Some(&planes[3])
            } else {
                None
            };
            for i in 0..len {
                let mut r = r_plane[i];
                let mut g = g_plane[i];
                let mut b = b_plane[i];
                let a = a_plane.map_or(255, |p| p[i]);
                if unmatte_white && a > 0 && a < 255 {
                    r = unmatte_white_channel(r, a);
                    g = unmatte_white_channel(g, a);
                    b = unmatte_white_channel(b, a);
                }
                raw[i * 4] = r;
                raw[i * 4 + 1] = g;
                raw[i * 4 + 2] = b;
                raw[i * 4 + 3] = a;
            }
        }
        // CMYK (Photoshop stores inverted CMYK: 0 = 100% ink, 255 = 0% ink)
        4 => {
            let c_plane = &planes[0];
            let m_plane = &planes[1];
            let y_plane = &planes[2];
            let k_plane = &planes[3];
            let a_plane = if has_alpha_plane {
                Some(&planes[4])
            } else {
                None
            };
            for i in 0..len {
                let c_inv = c_plane[i] as u32;
                let m_inv = m_plane[i] as u32;
                let y_inv = y_plane[i] as u32;
                let k_inv = k_plane[i] as u32;
                let r = ((c_inv * k_inv + 127) / 255) as u8;
                let g = ((m_inv * k_inv + 127) / 255) as u8;
                let b = ((y_inv * k_inv + 127) / 255) as u8;
                let a = a_plane.map_or(255, |p| p[i]);
                raw[i * 4] = r;
                raw[i * 4 + 1] = g;
                raw[i * 4 + 2] = b;
                raw[i * 4 + 3] = a;
            }
        }
        // Multichannel
        7 => {
            for i in 0..len {
                let (r, g, b) = match planes.len() {
                    1 => (planes[0][i], planes[0][i], planes[0][i]),
                    2 => (planes[0][i], planes[1][i], 255),
                    3 => (planes[0][i], planes[1][i], planes[2][i]),
                    _ => {
                        let k = planes[3][i] as u32;
                        (
                            ((planes[0][i] as u32 * k + 127) / 255) as u8,
                            ((planes[1][i] as u32 * k + 127) / 255) as u8,
                            ((planes[2][i] as u32 * k + 127) / 255) as u8,
                        )
                    }
                };
                raw[i * 4] = r;
                raw[i * 4 + 1] = g;
                raw[i * 4 + 2] = b;
                raw[i * 4 + 3] = 255;
            }
        }
        // CIE L*a*b* (D50 PCS -> D65 sRGB Bradford chromatic adaptation)
        9 => {
            let l_plane = &planes[0];
            let a_plane_lab = &planes[1];
            let b_plane_lab = &planes[2];
            let alpha_plane = if has_alpha_plane {
                Some(&planes[3])
            } else {
                None
            };
            for i in 0..len {
                let l = (l_plane[i] as f32) * (100.0 / 255.0);
                let a = (a_plane_lab[i] as f32) - 128.0;
                let b = (b_plane_lab[i] as f32) - 128.0;
                let (r, g, bl) = lab_d50_to_srgb(l, a, b);
                raw[i * 4] = r;
                raw[i * 4 + 1] = g;
                raw[i * 4 + 2] = bl;
                raw[i * 4 + 3] = alpha_plane.map_or(255, |p| p[i]);
            }
        }
        other => return Err(format!("Unsupported PSD color mode ({other}).")),
    }

    RgbaImage::from_raw(width, height, raw)
        .ok_or_else(|| "Failed to construct RGBA image buffer.".to_owned())
}

#[inline]
fn unmatte_white_channel(c_stored: u8, alpha: u8) -> u8 {
    let matte = 255 - (alpha as i32);
    let num = ((c_stored as i32) - matte).max(0) * 255;
    ((num + (alpha as i32 / 2)) / (alpha as i32)).clamp(0, 255) as u8
}

fn lab_d50_to_srgb(l: f32, a: f32, b: f32) -> (u8, u8, u8) {
    let fy = (l + 16.0) / 116.0;
    let fx = a / 500.0 + fy;
    let fz = fy - b / 200.0;
    let inv_f = |t: f32| -> f32 {
        let t3 = t * t * t;
        if t3 > 0.008_856 {
            t3
        } else {
            (t - 16.0 / 116.0) / 7.787
        }
    };
    // D50 reference white
    let x = 0.96422 * inv_f(fx);
    let y = 1.00000 * inv_f(fy);
    let z = 0.82521 * inv_f(fz);

    // XYZ (D50) -> Linear sRGB (D65) Bradford-adapted matrix
    let rl = 3.133_856 * x - 1.616_866_7 * y - 0.490_614_6 * z;
    let gl = -0.978_768_4 * x + 1.916_141_5 * y + 0.033_454 * z;
    let bl = 0.071_945_3 * x - 0.228_991_4 * y + 1.405_242_7 * z;
    (
        linear_to_srgb_u8(rl),
        linear_to_srgb_u8(gl),
        linear_to_srgb_u8(bl),
    )
}

// --- Fallback visible-layer compositor for PSDs saved without Merged Image Data ---

struct LayerMeta {
    top: i32,
    left: i32,
    bottom: i32,
    right: i32,
    channels: Vec<(i16, u64)>,
    opacity: u8,
    visible: bool,
    section_divider: Option<u32>,
}

fn composite_visible_layers<R: Read + Seek>(
    reader: &mut R,
    header: PsdHeader,
    lref: LayerSectionRef,
    max_edge: u32,
) -> Result<DynamicImage, String> {
    reader
        .seek(SeekFrom::Start(lref.records_offset))
        .map_err(|e| e.to_string())?;

    let mut layers = Vec::with_capacity(lref.layer_count);
    for _ in 0..lref.layer_count {
        let top = read_i32_be(reader)?;
        let left = read_i32_be(reader)?;
        let bottom = read_i32_be(reader)?;
        let right = read_i32_be(reader)?;
        let num_ch = read_u16_be(reader)? as usize;
        if num_ch > 64 {
            return Err("Invalid layer channel count.".to_owned());
        }
        let mut channels = Vec::with_capacity(num_ch);
        for _ in 0..num_ch {
            let cid = read_i16_be(reader)?;
            let clen = if header.version == 2 {
                read_u64_be(reader)?
            } else {
                read_u32_be(reader)? as u64
            };
            channels.push((cid, clen));
        }
        let mut bsig = [0u8; 4];
        reader.read_exact(&mut bsig).map_err(|e| e.to_string())?;
        if &bsig != b"8BIM" {
            return Err("Invalid layer blend signature.".to_owned());
        }
        let mut blend_key = [0u8; 4];
        reader
            .read_exact(&mut blend_key)
            .map_err(|e| e.to_string())?;
        let opacity = read_u8(reader)?;
        let _clipping = read_u8(reader)?;
        let flags = read_u8(reader)?;
        let _filler = read_u8(reader)?;
        let extra_len = read_u32_be(reader)? as u64;
        let extra_start = reader.stream_position().map_err(|e| e.to_string())?;
        let extra_end = extra_start
            .checked_add(extra_len)
            .filter(|&e| e <= lref.section_end)
            .ok_or_else(|| "Corrupted PSD layer extra data.".to_owned())?;

        // Check for Additional Layer Information `lsct` / `lsdk` (group folder section divider)
        let mut section_divider = None;
        if let Ok(mask_len) = read_u32_be(reader) {
            let after_mask = (extra_start + 4).saturating_add(mask_len as u64);
            if after_mask + 4 <= extra_end
                && reader.seek(SeekFrom::Start(after_mask)).is_ok()
                && let Ok(ranges_len) = read_u32_be(reader)
            {
                let after_ranges = (after_mask + 4).saturating_add(ranges_len as u64);
                if after_ranges < extra_end
                    && reader.seek(SeekFrom::Start(after_ranges)).is_ok()
                    && let Ok(nlen) = read_u8(reader)
                {
                    let padded_name = ((1 + nlen as u64 + 3) & !3).saturating_sub(1);
                    if reader.seek(SeekFrom::Current(padded_name as i64)).is_ok() {
                        while let Ok(pos) = reader.stream_position() {
                            if pos + 12 > extra_end {
                                break;
                            }
                            let mut asig = [0u8; 4];
                            let mut akey = [0u8; 4];
                            if reader.read_exact(&mut asig).is_err()
                                || reader.read_exact(&mut akey).is_err()
                            {
                                break;
                            }
                            if !matches!(&asig, b"8BIM" | b"8B64") {
                                break;
                            }
                            let use_u64 = header.version == 2
                                && matches!(
                                    &akey,
                                    b"LMsk"
                                        | b"Lr16"
                                        | b"Lr32"
                                        | b"Layr"
                                        | b"Mt16"
                                        | b"Mt32"
                                        | b"Mtrn"
                                        | b"Alph"
                                        | b"FMsk"
                                        | b"lnk2"
                                        | b"FEid"
                                        | b"FXid"
                                        | b"PxSD"
                                );
                            let alen = if use_u64 {
                                read_u64_be(reader).unwrap_or(0)
                            } else {
                                read_u32_be(reader).unwrap_or(0) as u64
                            };
                            let dstart = reader.stream_position().unwrap_or(extra_end);
                            if (&akey == b"lsct" || &akey == b"lsdk")
                                && alen >= 4
                                && let Ok(div_type) = read_u32_be(reader)
                            {
                                section_divider = Some(div_type);
                            }
                            let next_pos = dstart.saturating_add(alen.saturating_add(1) & !1);
                            if next_pos > extra_end
                                || reader.seek(SeekFrom::Start(next_pos)).is_err()
                            {
                                break;
                            }
                        }
                    }
                }
            }
        }

        reader
            .seek(SeekFrom::Start(extra_end))
            .map_err(|e| e.to_string())?;

        layers.push(LayerMeta {
            top,
            left,
            bottom,
            right,
            channels,
            opacity,
            // In PSD layer flags, bit 1 (`0x02`) is "invisible" (1 = hidden, 0 = visible).
            visible: (flags & 0x02) == 0,
            section_divider,
        });
    }

    // Compute effective visibility accounting for group folders (stored bottom-to-top, so group
    // header with divider 1 or 2 sits *above* its children, and bounding divider 3 sits *below*).
    let mut effective_visible = vec![true; layers.len()];
    let mut group_vis_stack: Vec<bool> = Vec::new();
    for i in (0..layers.len()).rev() {
        let parent_vis = group_vis_stack.last().copied().unwrap_or(true);
        match layers[i].section_divider {
            Some(1 | 2) => {
                let gvis = parent_vis && layers[i].visible;
                group_vis_stack.push(gvis);
                effective_visible[i] = false;
            }
            Some(3) => {
                let _ = group_vis_stack.pop();
                effective_visible[i] = false;
            }
            _ => {
                effective_visible[i] = parent_vis && layers[i].visible && layers[i].opacity > 0;
            }
        }
    }

    let work_cap = (max_edge.max(256).saturating_mul(2)).clamp(512, 4096);
    let step = (header.width.max(header.height).div_ceil(work_cap)).max(1) as usize;
    let out_w = (header.width as usize).div_ceil(step) as u32;
    let out_h = (header.height as usize).div_ceil(step) as u32;
    let mut canvas = RgbaImage::new(out_w, out_h);

    for (idx, layer) in layers.iter().enumerate() {
        let lw = layer.right.saturating_sub(layer.left).max(0) as usize;
        let lh = layer.bottom.saturating_sub(layer.top).max(0) as usize;
        let layer_end = layer
            .channels
            .iter()
            .try_fold(
                reader.stream_position().map_err(|e| e.to_string())?,
                |pos, (_, len)| pos.checked_add(*len),
            )
            .filter(|&pos| pos <= lref.section_end)
            .ok_or("Invalid PSD layer channel range.")?;

        if !effective_visible[idx]
            || lw == 0
            || lh == 0
            || lw > MAX_PSD_DIMENSION as usize
            || lh > MAX_PSD_DIMENSION as usize
        {
            reader
                .seek(SeekFrom::Start(layer_end))
                .map_err(|e| e.to_string())?;
            continue;
        }

        let mut ch_r: Option<Vec<u8>> = None;
        let mut ch_g: Option<Vec<u8>> = None;
        let mut ch_b: Option<Vec<u8>> = None;
        let mut ch_a: Option<Vec<u8>> = None;

        for &(cid, clen) in &layer.channels {
            let ch_start = reader.stream_position().map_err(|e| e.to_string())?;
            let ch_end = ch_start.saturating_add(clen);
            if matches!(cid, -1..=2) && clen >= 2 {
                let data =
                    read_layer_channel_u8(reader, clen, lw, lh, header.depth, header.version)?;
                match cid {
                    0 => ch_r = Some(data),
                    1 => ch_g = Some(data),
                    2 => ch_b = Some(data),
                    -1 => ch_a = Some(data),
                    _ => {}
                }
            }
            reader
                .seek(SeekFrom::Start(ch_end))
                .map_err(|e| e.to_string())?;
        }

        let (Some(r_buf), Some(g_buf), Some(b_buf)) = (ch_r, ch_g, ch_b) else {
            continue;
        };

        let y0 = layer.top.max(0) as usize;
        let y1 = (layer.bottom.max(0) as usize).min(header.height as usize);
        let x0 = layer.left.max(0) as usize;
        let x1 = (layer.right.max(0) as usize).min(header.width as usize);
        if x0 >= x1 || y0 >= y1 {
            continue;
        }

        let oy_start = y0.div_ceil(step);
        let oy_end = (y1 - 1) / step;
        let ox_start = x0.div_ceil(step);
        let ox_end = (x1 - 1) / step;

        for oy in oy_start..=oy_end.min(out_h as usize - 1) {
            let doc_y = oy * step;
            let ly = (doc_y as i32 - layer.top) as usize;
            if ly >= lh {
                continue;
            }
            for ox in ox_start..=ox_end.min(out_w as usize - 1) {
                let doc_x = ox * step;
                let lx = (doc_x as i32 - layer.left) as usize;
                if lx >= lw {
                    continue;
                }
                let li = ly * lw + lx;
                let raw_a = ch_a.as_ref().map_or(255u8, |a| a[li]);
                let src_a = ((raw_a as u32 * layer.opacity as u32 + 127) / 255) as u8;
                if src_a == 0 {
                    continue;
                }
                let sr = r_buf[li];
                let sg = g_buf[li];
                let sb = b_buf[li];
                let dst = canvas.get_pixel_mut(ox as u32, oy as u32);
                if src_a == 255 || dst[3] == 0 {
                    *dst = Rgba([sr, sg, sb, src_a]);
                } else {
                    // Porter-Duff source-over compositing in straight alpha
                    let sa = src_a as u32;
                    let da = dst[3] as u32;
                    let inv_sa = 255 - sa;
                    let out_a = sa + ((da * inv_sa + 127) / 255);
                    if out_a > 0 {
                        let da_scaled = (da * inv_sa + 127) / 255;
                        let r = (sr as u32 * sa + dst[0] as u32 * da_scaled + out_a / 2)
                            .checked_div(out_a)
                            .unwrap_or(0)
                            .min(255) as u8;
                        let g = (sg as u32 * sa + dst[1] as u32 * da_scaled + out_a / 2)
                            .checked_div(out_a)
                            .unwrap_or(0)
                            .min(255) as u8;
                        let b = (sb as u32 * sa + dst[2] as u32 * da_scaled + out_a / 2)
                            .checked_div(out_a)
                            .unwrap_or(0)
                            .min(255) as u8;
                        *dst = Rgba([r, g, b, out_a.min(255) as u8]);
                    }
                }
            }
        }
    }

    Ok(DynamicImage::ImageRgba8(canvas))
}

fn read_layer_channel_u8<R: Read + Seek>(
    reader: &mut R,
    clen: u64,
    width: usize,
    height: usize,
    depth: u16,
    version: u16,
) -> Result<Vec<u8>, String> {
    let comp = read_u16_be(reader)?;
    let rem = clen.saturating_sub(2) as usize;
    let bps = (depth as usize) / 8;
    let raw_row_bytes = width.checked_mul(bps).ok_or("Layer row overflow")?;
    let total_pixels = width.checked_mul(height).ok_or("Layer size overflow")?;
    if total_pixels > 64 * 1024 * 1024 {
        return Err("Layer dimensions exceed fallback memory budget.".to_owned());
    }
    let mut out = vec![0u8; total_pixels];
    let mut row_buf = vec![0u8; raw_row_bytes];

    match comp {
        0 => {
            if rem < raw_row_bytes * height {
                return Err("Truncated layer channel.".into());
            }
            for y in 0..height {
                reader.read_exact(&mut row_buf).map_err(|e| e.to_string())?;
                sample_row_to_u8(
                    &row_buf,
                    width,
                    depth,
                    false,
                    1,
                    &mut out[y * width..(y + 1) * width],
                );
            }
        }
        1 => {
            let entry_bytes = if version == 2 { 4usize } else { 2usize };
            if rem < height * entry_bytes {
                return Err("Truncated layer RLE table.".to_owned());
            }
            let mut counts = Vec::with_capacity(height);
            let mut remaining = rem - height * entry_bytes;
            for _ in 0..height {
                let c = if version == 2 {
                    read_u32_be(reader)? as usize
                } else {
                    read_u16_be(reader)? as usize
                };
                if c > MAX_PACKED_ROW_BYTES || c > remaining {
                    return Err("Invalid layer RLE scanline length.".into());
                }
                remaining -= c;
                counts.push(c);
            }
            let mut cbuf = Vec::new();
            for (y, &cl) in counts.iter().enumerate() {
                cbuf.resize(cl, 0);
                reader.read_exact(&mut cbuf).map_err(|e| e.to_string())?;
                decode_packbits(&cbuf, &mut row_buf)?;
                sample_row_to_u8(
                    &row_buf,
                    width,
                    depth,
                    false,
                    1,
                    &mut out[y * width..(y + 1) * width],
                );
            }
        }
        2 | 3 => {
            let mut limited = reader.take(rem as u64);
            let mut z = ZlibDecoder::new(&mut limited);
            for y in 0..height {
                z.read_exact(&mut row_buf).map_err(|e| e.to_string())?;
                if comp == 3 {
                    undo_zip_prediction(&mut row_buf, width, depth);
                }
                sample_row_to_u8(
                    &row_buf,
                    width,
                    depth,
                    false,
                    1,
                    &mut out[y * width..(y + 1) * width],
                );
            }
        }
        other => return Err(format!("Unsupported layer channel compression ({other}).")),
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn float_opacity_is_not_gamma_corrected() {
        let header = PsdHeader {
            version: 1,
            channels: 4,
            height: 1,
            width: 1,
            depth: 32,
            color_mode: 3,
        };
        let mut bytes = 0u16.to_be_bytes().to_vec();
        bytes.extend_from_slice(&0.5f32.to_be_bytes().repeat(4));
        let len = bytes.len() as u64;
        let image = decode_merged_image_data(
            &mut Cursor::new(bytes),
            len,
            header,
            None,
            false,
            false,
            128,
        )
        .unwrap();
        assert_eq!(image.to_rgba8().get_pixel(0, 0).0, [188, 188, 188, 128]);
    }

    #[test]
    fn rejects_incomplete_packbits_and_invalid_psb_row_lengths() {
        let mut row = [0; 3];
        assert!(decode_packbits(&[2, 1], &mut row).is_err());
        assert!(decode_packbits(&[255, 1], &mut row).is_err());
        decode_packbits(&[254, 7], &mut row).unwrap();
        assert_eq!(row, [7; 3]);
        let mut bytes = 1u16.to_be_bytes().to_vec();
        bytes.extend_from_slice(&8u32.to_be_bytes());
        let err = read_layer_channel_u8(&mut Cursor::new(bytes), 6, 1, 1, 8, 2).unwrap_err();
        assert!(err.contains("scanline length"));
    }
}
