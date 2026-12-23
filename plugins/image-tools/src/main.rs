//! Official VeloFiles Sidecar Plugin: `official.image-tools`.
//!
//! Native Rust batch image converter (WebP / PNG / JPG / ICO), proportional resizer,
//! and EXIF metadata stripper.

use std::collections::HashMap;
use std::fs::File;
use std::io::{BufReader, BufWriter, Read, Seek, Write};
use std::path::Path;

use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{DynamicImage, GenericImageView, ImageFormat, ImageReader, Rgb, RgbImage, RgbaImage};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ActionEntry {
    name: String,
    input: usize,
    output: usize,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ActionRequest {
    #[serde(default)]
    action_id: String,
    #[serde(default)]
    entries: Vec<ActionEntry>,
    #[serde(default)]
    settings: HashMap<String, serde_json::Value>,
    #[serde(default)]
    locale: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ActionResponse {
    outputs: Vec<(usize, String, String)>,
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    is_error: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    refresh: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

fn setting_u32(settings: &HashMap<String, serde_json::Value>, key: &str, default: u32) -> u32 {
    if let Some(v) = settings.get(key) {
        if let Some(n) = v.as_u64() {
            return n as u32;
        }
        if let Some(s) = v.as_str() {
            if let Ok(n) = s.trim().parse::<u32>() {
                return n;
            }
        }
    }
    default
}

fn flatten_alpha_on_white(img: &DynamicImage) -> RgbImage {
    let rgba = img.to_rgba8();
    let (w, h) = rgba.dimensions();
    let mut rgb = RgbImage::new(w, h);
    for (x, y, px) in rgba.enumerate_pixels() {
        let a = px[3] as u16;
        let inv = 255 - a;
        let r = ((px[0] as u16 * a + 255 * inv) / 255) as u8;
        let g = ((px[1] as u16 * a + 255 * inv) / 255) as u8;
        let b = ((px[2] as u16 * a + 255 * inv) / 255) as u8;
        rgb.put_pixel(x, y, Rgb([r, g, b]));
    }
    rgb
}

fn resize_if_needed(img: DynamicImage, max_dim: u32) -> DynamicImage {
    if max_dim == 0 {
        return img;
    }
    let (w, h) = img.dimensions();
    if w <= max_dim && h <= max_dim {
        return img;
    }
    img.resize(max_dim, max_dim, FilterType::Lanczos3)
}

fn save_image(
    img: &DynamicImage,
    file: &mut File,
    target_ext: &str,
    jpeg_quality: u8,
) -> Result<(), String> {
    let mut writer = BufWriter::new(file);
    match target_ext {
        "jpg" => JpegEncoder::new_with_quality(&mut writer, jpeg_quality)
            .encode_image(&flatten_alpha_on_white(img)),
        "ico" => resize_if_needed(img.clone(), 256).write_to(&mut writer, ImageFormat::Ico),
        _ => img.write_to(
            &mut writer,
            ImageFormat::from_extension(target_ext).ok_or("Unknown image format")?,
        ),
    }
    .map_err(|e| format!("Image encode failed: {e}"))?;
    writer.flush().map_err(|e| e.to_string())
}

fn sniff_header_hint(file: &mut File) -> Option<&'static str> {
    file.rewind().ok()?;
    let mut header = [0u8; 32];
    let n = file.read(&mut header).ok()?;
    if n == 0 {
        return Some("empty");
    }
    let slice = &header[..n];
    if slice.len() >= 12 && &slice[4..8] == b"ftyp" {
        let brand = &slice[8..12];
        if brand == b"avif" || brand == b"avis" {
            return Some("AVIF");
        }
        if brand == b"heic"
            || brand == b"heix"
            || brand == b"hevc"
            || brand == b"mif1"
            || brand == b"msf1"
        {
            return Some("HEIF/HEIC");
        }
    }
    let trimmed = slice
        .iter()
        .position(|&b| !b.is_ascii_whitespace())
        .map(|i| &slice[i..])
        .unwrap_or(&[]);
    if trimmed.starts_with(b"<!DOCTYPE")
        || trimmed.starts_with(b"<!doctype")
        || trimmed.starts_with(b"<html")
        || trimmed.starts_with(b"<HTML")
    {
        return Some("HTML");
    }
    if slice.iter().all(|&b| b == 0) {
        return Some("zeroed");
    }
    None
}

#[cfg(windows)]
fn decode_with_windows_wic(file: &mut File) -> Result<DynamicImage, String> {
    use std::os::windows::io::AsRawHandle;
    file.rewind().map_err(|e| e.to_string())?;
    use windows::Win32::Graphics::Imaging::{
        CLSID_WICImagingFactory, GUID_WICPixelFormat32bppRGBA, IWICImagingFactory,
        WICBitmapDitherTypeNone, WICBitmapPaletteTypeCustom, WICDecodeMetadataCacheOnDemand,
    };
    use windows::Win32::System::Com::{
        CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
        CoUninitialize,
    };

    unsafe {
        let init_hr = CoInitializeEx(None, COINIT_MULTITHREADED);
        let should_uninit = init_hr.is_ok();

        let result = (|| -> Result<DynamicImage, String> {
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
            if width == 0 || height == 0 {
                return Err("WIC decoded empty image dimensions.".to_owned());
            }
            if (width as u64).saturating_mul(height as u64) > 200_000_000 {
                return Err(format!("Image dimensions too large ({width}x{height})."));
            }

            let converter = factory
                .CreateFormatConverter()
                .map_err(|e| format!("WIC format converter creation failed: {e}"))?;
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

            let stride = width
                .checked_mul(4)
                .ok_or_else(|| "Image stride overflow.".to_owned())?;
            let buf_len = (stride as usize)
                .checked_mul(height as usize)
                .ok_or_else(|| "Image buffer overflow.".to_owned())?;
            let mut pixels = vec![0u8; buf_len];
            converter
                .CopyPixels(std::ptr::null(), stride, &mut pixels)
                .map_err(|e| format!("WIC pixel copy failed: {e}"))?;

            RgbaImage::from_raw(width, height, pixels)
                .map(DynamicImage::ImageRgba8)
                .ok_or_else(|| "Failed to construct RGBA image from WIC buffer.".to_owned())
        })();

        if should_uninit {
            CoUninitialize();
        }
        result
    }
}

fn decode_image(src: &Path, file: &mut File, is_zh: bool) -> Result<DynamicImage, String> {
    let rust_err = match ImageReader::new(BufReader::new(&mut *file)).with_guessed_format() {
        Ok(reader) => match reader.decode() {
            Ok(img) => return Ok(img),
            Err(e) => e.to_string(),
        },
        Err(e) => e.to_string(),
    };

    #[cfg(windows)]
    {
        if let Ok(img) = decode_with_windows_wic(file) {
            return Ok(img);
        }
    }

    let hint = sniff_header_hint(file);
    let display = src.display();
    match hint {
        Some("AVIF") => Err(if is_zh {
            format!(
                "无法解码“{display}”：该文件实际为 AVIF 格式，且系统尚未安装 AV1 视频扩展解码器。"
            )
        } else {
            format!(
                "Could not decode “{display}”: file is actually AVIF and no AV1 decoder is available."
            )
        }),
        Some("HEIF/HEIC") => Err(if is_zh {
            format!(
                "无法解码“{display}”：该文件实际为 HEIC/HEIF 格式，且系统尚未安装 HEIF 图像扩展解码器。"
            )
        } else {
            format!(
                "Could not decode “{display}”: file is actually HEIC/HEIF and no HEIF decoder is available."
            )
        }),
        Some("HTML") => Err(if is_zh {
            format!("无法解码“{display}”：该文件内容实际为 HTML 网页而非图片。")
        } else {
            format!(
                "Could not decode “{display}”: file contains HTML markup rather than image data."
            )
        }),
        Some("empty") | Some("zeroed") => Err(if is_zh {
            format!("无法解码“{display}”：文件为空或数据已损坏。")
        } else {
            format!("Could not decode “{display}”: file is empty or corrupted.")
        }),
        _ => Err(if is_zh {
            format!("无法解码“{display}”：{rust_err}")
        } else {
            format!("Could not decode “{display}”: {rust_err}")
        }),
    }
}

fn process_image(
    src: &Path,
    action_id: &str,
    jpeg_quality: u8,
    max_dim: u32,
    input: &mut File,
    output: &mut File,
    is_zh: bool,
) -> Result<(u64, u64, String, String), String> {
    let orig_size = input.metadata().map(|m| m.len()).unwrap_or(0);
    let img = decode_image(src, input, is_zh)?;
    let resized = resize_if_needed(img, max_dim);
    let orig_ext = src
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_else(|| "png".to_owned());

    let (target_ext, suffix): (&str, &str) = match action_id {
        "convert-webp" => ("webp", ""),
        "convert-png" => ("png", ""),
        "convert-jpg" => ("jpg", ""),
        "convert-ico" => ("ico", ""),
        "optimize-strip" => {
            let norm = match orig_ext.as_str() {
                "jpeg" | "jfif" | "jpg" => "jpg",
                "webp" => "webp",
                "bmp" => "bmp",
                "gif" => "gif",
                _ => "png",
            };
            (norm, "_clean")
        }
        other => return Err(format!("Unknown image-tools action: {other}")),
    };

    save_image(&resized, output, target_ext, jpeg_quality)?;
    let new_size = output.metadata().map_err(|e| e.to_string())?.len();
    Ok((
        orig_size,
        new_size,
        target_ext.to_owned(),
        suffix.to_owned(),
    ))
}

fn format_bytes(bytes: u64) -> String {
    if bytes < 1024 {
        format!("{bytes} B")
    } else if bytes < 1024 * 1024 {
        format!("{:.1} KB", bytes as f64 / 1024.0)
    } else {
        format!("{:.2} MB", bytes as f64 / (1024.0 * 1024.0))
    }
}

fn run(input: &[u8]) -> Result<ActionResponse, String> {
    let req: ActionRequest =
        serde_json::from_slice(input).map_err(|e| format!("Invalid action request: {e}"))?;
    let is_zh = req.locale.to_ascii_lowercase().starts_with("zh");

    let files = req.entries;
    let mut outputs = Vec::new();
    if files.is_empty() {
        return Ok(ActionResponse {
            outputs,
            ok: true,
            message: Some(if is_zh {
                "请先选择至少一张图片。".to_owned()
            } else {
                "Select at least one image first.".to_owned()
            }),
            is_error: Some(true),
            refresh: Some(false),
            error: None,
        });
    }

    let jpeg_quality = setting_u32(&req.settings, "jpegQuality", 85).clamp(40, 100) as u8;
    let max_dim = setting_u32(&req.settings, "maxDimension", 0);

    let mut ok_count = 0usize;
    let mut total_in = 0u64;
    let mut total_out = 0u64;
    let mut first_err: Option<String> = None;

    for (index, f) in files.iter().enumerate() {
        // Each descriptor is minted once by the host for this selection.
        let mut input =
            unsafe { plugin_process::received_file(f.input) }.map_err(|e| e.to_string())?;
        let mut output =
            unsafe { plugin_process::received_file(f.output) }.map_err(|e| e.to_string())?;
        match process_image(
            Path::new(&f.name),
            &req.action_id,
            jpeg_quality,
            max_dim,
            &mut input,
            &mut output,
            is_zh,
        ) {
            Ok((in_sz, out_sz, ext, suffix)) => {
                outputs.push((index, ext, suffix));
                ok_count += 1;
                total_in = total_in.saturating_add(in_sz);
                total_out = total_out.saturating_add(out_sz);
            }
            Err(err) => {
                if first_err.is_none() {
                    first_err = Some(err);
                }
            }
        }
    }

    if ok_count == 0 {
        return Err(first_err.unwrap_or_else(|| "No images were converted.".to_owned()));
    }

    let summary = if is_zh {
        format!(
            "已处理 {ok_count} 张图片（{} → {}）。",
            format_bytes(total_in),
            format_bytes(total_out)
        )
    } else {
        format!(
            "Processed {ok_count} image(s) ({} → {}).",
            format_bytes(total_in),
            format_bytes(total_out)
        )
    };

    Ok(ActionResponse {
        outputs,
        ok: true,
        message: Some(summary),
        is_error: Some(false),
        refresh: Some(true),
        error: None,
    })
}

fn main() -> std::io::Result<()> {
    plugin_process::serve(|input| {
        let resp = run(input).unwrap_or_else(|err| ActionResponse {
            outputs: vec![],
            ok: false,
            message: None,
            is_error: None,
            refresh: None,
            error: Some(err),
        });
        let mut line = serde_json::to_vec(&resp)?;
        line.push(b'\n');
        Ok(line)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgba, RgbaImage};
    use std::fs;
    fn convert(
        src: &Path,
        action: &str,
        quality: u8,
        dim: u32,
        sub: bool,
        _zh: bool,
    ) -> Result<(), String> {
        let mut input = File::open(src).unwrap();
        let dir = if sub {
            src.parent().unwrap().join("converted")
        } else {
            src.parent().unwrap().to_owned()
        };
        fs::create_dir_all(&dir).unwrap();
        let temp = dir.join("result.tmp");
        let mut output = File::create(&temp).unwrap();
        let (_, _, ext, suffix) =
            process_image(src, action, quality, dim, &mut input, &mut output, false)?;
        drop(output);
        fs::rename(
            temp,
            dir.join(format!(
                "{}{suffix}.{ext}",
                src.file_stem().unwrap().to_string_lossy()
            )),
        )
        .unwrap();
        Ok(())
    }

    #[test]
    fn converts_png_to_webp_jpg_ico_and_strips() {
        let dir = std::env::temp_dir().join(format!("vf_imgtools_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("sample.png");

        let mut img = RgbaImage::new(32, 32);
        for (x, y, px) in img.enumerate_pixels_mut() {
            *px = Rgba([
                (x * 8) as u8,
                (y * 8) as u8,
                180,
                if x < 16 { 128 } else { 255 },
            ]);
        }
        DynamicImage::ImageRgba8(img).save(&src).unwrap();

        convert(&src, "convert-webp", 85, 0, false, false).unwrap();
        assert!(dir.join("sample.webp").exists());

        convert(&src, "convert-jpg", 85, 0, false, false).unwrap();
        assert!(dir.join("sample.jpg").exists());

        convert(&src, "convert-ico", 85, 0, false, false).unwrap();
        assert!(dir.join("sample.ico").exists());

        convert(&src, "optimize-strip", 85, 16, true, false).unwrap();
        let cleaned = dir.join("converted").join("sample_clean.png");
        assert!(cleaned.exists());
        let decoded = image::open(&cleaned).unwrap();
        assert_eq!(decoded.dimensions(), (16, 16));

        // Verify mismatched extension (PNG bytes saved with .jpg extension) decodes via magic bytes.
        let fake_jpg = dir.join("mismatched.jpg");
        fs::copy(&src, &fake_jpg).unwrap();
        convert(&fake_jpg, "convert-webp", 85, 0, false, false).unwrap();
        assert!(dir.join("mismatched.webp").exists());

        // Verify WIC fallback decodes a standard image directly on Windows.
        #[cfg(windows)]
        {
            let wic_img = decode_with_windows_wic(&mut File::open(&fake_jpg).unwrap()).unwrap();
            assert_eq!(wic_img.dimensions(), (32, 32));
        }

        let _ = fs::remove_dir_all(&dir);
    }
}
