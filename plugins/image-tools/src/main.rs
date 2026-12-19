//! Official VeloFiles Sidecar Plugin: `official.image-tools`.
//!
//! Native Rust batch image converter (WebP / PNG / JPG / ICO), proportional resizer,
//! and EXIF metadata stripper.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufWriter, Read, Write};
use std::path::{Path, PathBuf};

use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{DynamicImage, GenericImageView, ImageFormat, Rgb, RgbImage};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ActionEntry {
    path: String,
    #[serde(default)]
    is_dir: bool,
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

fn setting_str<'a>(
    settings: &'a HashMap<String, serde_json::Value>,
    key: &str,
    default: &'a str,
) -> &'a str {
    settings
        .get(key)
        .and_then(|v| v.as_str())
        .unwrap_or(default)
}

fn unique_output_path(dir: &Path, stem: &str, ext: &str, suffix: &str) -> PathBuf {
    let base = if suffix.is_empty() {
        format!("{stem}.{ext}")
    } else {
        format!("{stem}{suffix}.{ext}")
    };
    let candidate = dir.join(&base);
    if !candidate.exists() {
        return candidate;
    }
    for n in 1..1000u32 {
        let numbered = if suffix.is_empty() {
            format!("{stem} ({n}).{ext}")
        } else {
            format!("{stem}{suffix} ({n}).{ext}")
        };
        let p = dir.join(numbered);
        if !p.exists() {
            return p;
        }
    }
    dir.join(format!("{stem}_{}.{ext}", std::process::id()))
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
    dest: &Path,
    target_ext: &str,
    jpeg_quality: u8,
) -> Result<(), String> {
    match target_ext {
        "jpg" | "jpeg" => {
            let rgb = flatten_alpha_on_white(img);
            let file = File::create(dest)
                .map_err(|e| format!("Failed to create “{}”: {e}", dest.display()))?;
            let mut writer = BufWriter::new(file);
            let mut enc = JpegEncoder::new_with_quality(&mut writer, jpeg_quality);
            enc.encode_image(&rgb)
                .map_err(|e| format!("JPEG encode failed: {e}"))?;
            writer
                .flush()
                .map_err(|e| format!("Flush failed for “{}”: {e}", dest.display()))?;
            Ok(())
        }
        "webp" => img
            .save_with_format(dest, ImageFormat::WebP)
            .map_err(|e| format!("WebP encode failed: {e}")),
        "png" => img
            .save_with_format(dest, ImageFormat::Png)
            .map_err(|e| format!("PNG encode failed: {e}")),
        "ico" => {
            let icon_img = resize_if_needed(img.clone(), 256);
            icon_img
                .save_with_format(dest, ImageFormat::Ico)
                .map_err(|e| format!("ICO encode failed: {e}"))
        }
        "bmp" => img
            .save_with_format(dest, ImageFormat::Bmp)
            .map_err(|e| format!("BMP encode failed: {e}")),
        "gif" => img
            .save_with_format(dest, ImageFormat::Gif)
            .map_err(|e| format!("GIF encode failed: {e}")),
        other => Err(format!("Unsupported target format: .{other}")),
    }
}

fn process_image(
    src: &Path,
    action_id: &str,
    jpeg_quality: u8,
    max_dim: u32,
    use_subfolder: bool,
) -> Result<(u64, u64), String> {
    let orig_size = fs::metadata(src).map(|m| m.len()).unwrap_or(0);
    let img = image::open(src)
        .map_err(|e| format!("Could not decode “{}”: {e}", src.display()))?;
    let resized = resize_if_needed(img, max_dim);

    let parent = src
        .parent()
        .ok_or_else(|| format!("Invalid parent directory for “{}”.", src.display()))?;
    let stem = src
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("image");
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

    let out_dir = if use_subfolder {
        let sub = parent.join("converted");
        fs::create_dir_all(&sub)
            .map_err(|e| format!("Could not create “{}”: {e}", sub.display()))?;
        sub
    } else {
        parent.to_path_buf()
    };

    let dest = unique_output_path(&out_dir, stem, target_ext, suffix);
    save_image(&resized, &dest, target_ext, jpeg_quality)?;
    let new_size = fs::metadata(&dest).map(|m| m.len()).unwrap_or(0);
    Ok((orig_size, new_size))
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

fn run() -> Result<ActionResponse, String> {
    let mut input = String::new();
    std::io::stdin()
        .read_to_string(&mut input)
        .map_err(|e| format!("Failed to read stdin: {e}"))?;
    let req: ActionRequest =
        serde_json::from_str(&input).map_err(|e| format!("Invalid action request: {e}"))?;
    let is_zh = req.locale.to_ascii_lowercase().starts_with("zh");

    let files: Vec<&ActionEntry> = req.entries.iter().filter(|e| !e.is_dir).collect();
    if files.is_empty() {
        return Ok(ActionResponse {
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
    let use_subfolder = setting_str(&req.settings, "outputMode", "alongside") == "subfolder";

    let mut ok_count = 0usize;
    let mut total_in = 0u64;
    let mut total_out = 0u64;
    let mut first_err: Option<String> = None;

    for f in &files {
        match process_image(
            Path::new(&f.path),
            &req.action_id,
            jpeg_quality,
            max_dim,
            use_subfolder,
        ) {
            Ok((in_sz, out_sz)) => {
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
        ok: true,
        message: Some(summary),
        is_error: Some(false),
        refresh: Some(true),
        error: None,
    })
}

fn main() {
    let resp = match run() {
        Ok(r) => r,
        Err(err) => ActionResponse {
            ok: false,
            message: None,
            is_error: None,
            refresh: None,
            error: Some(err),
        },
    };
    let line = serde_json::to_string(&resp)
        .unwrap_or_else(|_| "{\"ok\":false,\"error\":\"Serialization failed\"}".to_owned());
    let stdout = std::io::stdout();
    let mut out = stdout.lock();
    let _ = out.write_all(line.as_bytes());
    let _ = out.write_all(b"\n");
    let _ = out.flush();
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgba, RgbaImage};

    #[test]
    fn converts_png_to_webp_jpg_ico_and_strips() {
        let dir = std::env::temp_dir().join(format!("vf_imgtools_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("sample.png");

        let mut img = RgbaImage::new(32, 32);
        for (x, y, px) in img.enumerate_pixels_mut() {
            *px = Rgba([(x * 8) as u8, (y * 8) as u8, 180, if x < 16 { 128 } else { 255 }]);
        }
        DynamicImage::ImageRgba8(img).save(&src).unwrap();

        process_image(&src, "convert-webp", 85, 0, false).unwrap();
        assert!(dir.join("sample.webp").exists());

        process_image(&src, "convert-jpg", 85, 0, false).unwrap();
        assert!(dir.join("sample.jpg").exists());

        process_image(&src, "convert-ico", 85, 0, false).unwrap();
        assert!(dir.join("sample.ico").exists());

        process_image(&src, "optimize-strip", 85, 16, true).unwrap();
        let cleaned = dir.join("converted").join("sample_clean.png");
        assert!(cleaned.exists());
        let decoded = image::open(&cleaned).unwrap();
        assert_eq!(decoded.dimensions(), (16, 16));

        let _ = fs::remove_dir_all(&dir);
    }
}
