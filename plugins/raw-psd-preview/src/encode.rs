//! Image orientation, downscaling, alpha compositing, and `data:image/...;base64` encoding.

use std::io::Cursor;

use image::codecs::jpeg::JpegEncoder;
use image::codecs::png::{CompressionType, FilterType as PngFilterType, PngEncoder};
use image::imageops::FilterType;
use image::{ColorType, DynamicImage, GenericImageView, ImageEncoder, Rgb, RgbImage};

/// How transparent pixels in PSD/PSB images are composited for Quick Look / thumbnail output.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransparencyMode {
    /// Preserve alpha channel as PNG when transparent pixels exist; emit JPEG when fully opaque.
    Preserve,
    /// Composite transparent areas onto a subtle neutral checkerboard and emit compact JPEG.
    Checkerboard,
    /// Composite transparent areas onto solid white and emit compact JPEG.
    White,
}

impl TransparencyMode {
    pub fn from_setting(val: Option<&str>, is_thumbnail: bool) -> Self {
        if is_thumbnail {
            // Thumbnails stay compact while still keeping transparency when requested.
            return match val.unwrap_or("preserve") {
                "white" => Self::White,
                "checkerboard" => Self::Checkerboard,
                _ => Self::Preserve,
            };
        }
        match val.unwrap_or("preserve") {
            "white" => Self::White,
            "checkerboard" => Self::Checkerboard,
            _ => Self::Preserve,
        }
    }
}

/// Applies standard EXIF `Orientation` (`1..=8`) transforms to `img`.
pub fn apply_exif_orientation(img: DynamicImage, orientation: u16) -> DynamicImage {
    match orientation {
        2 => img.fliph(),
        3 => img.rotate180(),
        4 => img.flipv(),
        5 => img.fliph().rotate270(),
        6 => img.rotate90(),
        7 => img.fliph().rotate90(),
        8 => img.rotate270(),
        _ => img,
    }
}

/// Output of a PSD or RAW decoder: either decoded pixels or an already-displayable JPEG stream
/// that can be passed straight through without decode/resize/re-encode overhead.
pub enum DecodedPreview {
    Image(DynamicImage),
    RawJpeg(Vec<u8>),
}

/// Proportionally downscales `img` if its longer edge exceeds `max_edge` (`0` = no limit).
pub fn resize_to_max_edge(img: DynamicImage, max_edge: u32, _fast: bool) -> DynamicImage {
    if max_edge == 0 {
        return img;
    }
    let (w, h) = img.dimensions();
    if w <= max_edge && h <= max_edge {
        return img;
    }
    // Triangle (bilinear) downsampling is 3-4x faster than CatmullRom with virtually identical
    // visual fidelity for Quick Look previews and thumbnails.
    img.resize(max_edge, max_edge, FilterType::Triangle)
}

fn has_non_opaque_alpha(img: &DynamicImage) -> bool {
    match img {
        DynamicImage::ImageRgba8(rgba) => rgba
            .as_raw()
            .as_chunks::<4>()
            .0
            .iter()
            .any(|px| px[3] < 255),
        DynamicImage::ImageLumaA8(la) => {
            la.as_raw().as_chunks::<2>().0.iter().any(|px| px[1] < 255)
        }
        DynamicImage::ImageRgba16(rgba) => rgba
            .as_raw()
            .as_chunks::<4>()
            .0
            .iter()
            .any(|px| px[3] < u16::MAX),
        DynamicImage::ImageLumaA16(la) => la
            .as_raw()
            .as_chunks::<2>()
            .0
            .iter()
            .any(|px| px[1] < u16::MAX),
        DynamicImage::ImageRgba32F(rgba) => rgba
            .as_raw()
            .as_chunks::<4>()
            .0
            .iter()
            .any(|px| px[3] < 0.999),
        _ => false,
    }
}

fn composite_on_white(img: &DynamicImage) -> RgbImage {
    let rgba = img.to_rgba8();
    let (w, h) = rgba.dimensions();
    let mut out = RgbImage::new(w, h);
    for (x, y, px) in rgba.enumerate_pixels() {
        let a = px[3] as u32;
        let inv = 255 - a;
        let r = ((px[0] as u32 * a + 255 * inv + 127) / 255) as u8;
        let g = ((px[1] as u32 * a + 255 * inv + 127) / 255) as u8;
        let b = ((px[2] as u32 * a + 255 * inv + 127) / 255) as u8;
        out.put_pixel(x, y, Rgb([r, g, b]));
    }
    out
}

fn composite_on_checkerboard(img: &DynamicImage) -> RgbImage {
    let rgba = img.to_rgba8();
    let (w, h) = rgba.dimensions();
    let cell = (w.max(h) / 48).clamp(8, 24);
    let mut out = RgbImage::new(w, h);
    for (x, y, px) in rgba.enumerate_pixels() {
        let even = ((x / cell) + (y / cell)).is_multiple_of(2);
        let bg: u32 = if even { 244 } else { 212 };
        let a = px[3] as u32;
        let inv = 255 - a;
        let r = ((px[0] as u32 * a + bg * inv + 127) / 255) as u8;
        let g = ((px[1] as u32 * a + bg * inv + 127) / 255) as u8;
        let b = ((px[2] as u32 * a + bg * inv + 127) / 255) as u8;
        out.put_pixel(x, y, Rgb([r, g, b]));
    }
    out
}

/// Wraps an already-displayable JPEG byte buffer into a `data:image/jpeg;base64,...` Data URI
/// without decoding or re-encoding pixels.
pub fn encode_raw_jpeg_data_uri(bytes: &[u8]) -> String {
    let mut uri = String::with_capacity(23 + (bytes.len() * 4).div_ceil(3));
    uri.push_str("data:image/jpeg;base64,");
    base64_append(bytes, &mut uri);
    uri
}

/// Encodes a [`DecodedPreview`] into a Data URI, taking the zero-decode fast path for pass-through JPEGs.
pub fn encode_preview_data_uri(
    preview: DecodedPreview,
    max_edge: u32,
    jpeg_quality: u8,
    transparency: TransparencyMode,
    fast_resize: bool,
) -> Result<String, String> {
    match preview {
        DecodedPreview::RawJpeg(bytes) => Ok(encode_raw_jpeg_data_uri(&bytes)),
        DecodedPreview::Image(img) => {
            encode_image_data_uri(img, max_edge, jpeg_quality, transparency, fast_resize)
        }
    }
}

/// Encodes `img` into a `data:image/jpeg;base64,...` or `data:image/png;base64,...` Data URI.
pub fn encode_image_data_uri(
    img: DynamicImage,
    max_edge: u32,
    jpeg_quality: u8,
    transparency: TransparencyMode,
    fast_resize: bool,
) -> Result<String, String> {
    let (w, h) = img.dimensions();
    if w == 0 || h == 0 {
        return Err("Decoded image has zero dimensions.".to_owned());
    }

    let resized = resize_to_max_edge(img, max_edge, fast_resize);
    let keep_alpha = transparency == TransparencyMode::Preserve && has_non_opaque_alpha(&resized);

    if keep_alpha {
        let rgba = resized.into_rgba8();
        let (rw, rh) = rgba.dimensions();
        let mut buf = Vec::with_capacity((rw as usize * rh as usize).min(4 * 1024 * 1024));
        // `Sub` filter avoids running all 5 adaptive heuristics per scanline, cutting PNG encode
        // CPU time by ~60-75% for interactive PSD Quick Look previews.
        let encoder =
            PngEncoder::new_with_quality(&mut buf, CompressionType::Fast, PngFilterType::Sub);
        encoder
            .write_image(rgba.as_raw(), rw, rh, ColorType::Rgba8.into())
            .map_err(|e| format!("PNG encode failed: {e}"))?;
        // Keep the base64 data URI and its JSON envelope inside the 64 MiB preview frame.
        if buf.len() > 47 * 1024 * 1024 {
            if rw.max(rh) <= 3072 {
                return Err("PNG exceeds the preview response limit.".into());
            }
            drop(buf);
            return encode_image_data_uri(
                DynamicImage::ImageRgba8(rgba),
                3072,
                jpeg_quality,
                transparency,
                fast_resize,
            );
        }
        let mut uri = String::with_capacity(22 + (buf.len() * 4).div_ceil(3));
        uri.push_str("data:image/png;base64,");
        base64_append(&buf, &mut uri);
        Ok(uri)
    } else {
        let rgb = if !resized.color().has_alpha() {
            resized.into_rgb8()
        } else {
            match transparency {
                TransparencyMode::Checkerboard => composite_on_checkerboard(&resized),
                TransparencyMode::White | TransparencyMode::Preserve => {
                    composite_on_white(&resized)
                }
            }
        };
        let mut cursor = Cursor::new(Vec::with_capacity(128 * 1024));
        JpegEncoder::new_with_quality(&mut cursor, jpeg_quality.clamp(40, 98))
            .encode_image(&rgb)
            .map_err(|e| format!("JPEG encode failed: {e}"))?;
        let buf = cursor.into_inner();
        Ok(encode_raw_jpeg_data_uri(&buf))
    }
}

/// Converts a linear light value in `[0.0, 1.0]` to an 8-bit sRGB component using IEC 61966-2-1.
#[inline]
pub fn linear_to_srgb_u8(v: f32) -> u8 {
    let c = v.clamp(0.0, 1.0);
    let s = if c <= 0.003_130_8 {
        c * 12.92
    } else {
        1.055 * c.powf(1.0 / 2.4) - 0.055
    };
    (s.clamp(0.0, 1.0) * 255.0 + 0.5) as u8
}

/// Appends RFC 4648 standard Base64 of `input` into `out`.
pub fn base64_append(input: &[u8], out: &mut String) {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let (chunks, rem) = input.as_chunks::<3>();
    for c in chunks {
        let n = ((c[0] as u32) << 16) | ((c[1] as u32) << 8) | (c[2] as u32);
        out.push(TABLE[((n >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3F) as usize] as char);
        out.push(TABLE[((n >> 6) & 0x3F) as usize] as char);
        out.push(TABLE[(n & 0x3F) as usize] as char);
    }
    match rem.len() {
        1 => {
            let n = (rem[0] as u32) << 16;
            out.push(TABLE[((n >> 18) & 0x3F) as usize] as char);
            out.push(TABLE[((n >> 12) & 0x3F) as usize] as char);
            out.push('=');
            out.push('=');
        }
        2 => {
            let n = ((rem[0] as u32) << 16) | ((rem[1] as u32) << 8);
            out.push(TABLE[((n >> 18) & 0x3F) as usize] as char);
            out.push(TABLE[((n >> 12) & 0x3F) as usize] as char);
            out.push(TABLE[((n >> 6) & 0x3F) as usize] as char);
            out.push('=');
        }
        _ => {}
    }
}
