//! Official VeloFiles Sidecar Plugin: `official.raw-psd-preview`.
//!
//! Sandboxed (`preview-v1`, `framed-v1`) preview and thumbnail decoder for:
//! - Adobe Photoshop documents (`.psd`, `.psb`)
//! - Camera RAW photos (`.cr2`, `.cr3`, `.crw`, `.nef`, `.nrw`, `.arw`, `.srf`, `.sr2`, `.dng`,
//!   `.raf`, `.orf`, `.rw2`, `.raw`, `.pef`, `.srw`, `.3fr`, `.fff`, `.iiq`, `.mef`, `.mos`,
//!   `.dcr`, `.kdc`, `.mrw`, `.x3f`, `.erf`)

mod encode;
mod jpeg_scan;
mod psd;
mod raw;

use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use encode::{DecodedPreview, TransparencyMode, encode_preview_data_uri};
use raw::RawDecodeMode;
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PreviewRequest {
    #[serde(default)]
    op: String,
    #[serde(default)]
    previewer_id: String,
    path: String,
    #[serde(default)]
    extension: String,
    max_edge: Option<u32>,
    #[serde(default)]
    settings: HashMap<String, serde_json::Value>,
    #[serde(default)]
    locale: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ImageResponse {
    ok: bool,
    kind: &'static str,
    file_url: String,
}

#[derive(Debug, Serialize)]
struct ErrorHeader {
    ok: bool,
    error: String,
}

fn setting_str<'a>(settings: &'a HashMap<String, serde_json::Value>, key: &str) -> Option<&'a str> {
    settings.get(key).and_then(|v| v.as_str())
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

fn normalized_extension(path: &Path, ext_override: &str) -> String {
    if !ext_override.trim().is_empty() {
        ext_override
            .trim()
            .trim_start_matches('.')
            .to_ascii_lowercase()
    } else {
        path.extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_default()
    }
}

fn open_input(path: &Path) -> std::io::Result<File> {
    #[cfg(test)]
    {
        File::open(path)
    }
    #[cfg(not(test))]
    {
        let handle = path
            .file_stem()
            .and_then(|s| s.to_str())
            .and_then(|s| s.strip_prefix("handle-"))
            .and_then(|h| h.parse().ok())
            .ok_or_else(|| std::io::Error::other("Missing preview handle"))?;
        // Each request consumes the transferred read-only OS handle exactly once.
        unsafe { plugin_process::received_file(handle) }
    }
}

fn is_psd_signature(file: &mut File) -> bool {
    if file.seek(SeekFrom::Start(0)).is_err() {
        return false;
    }
    let mut sig = [0u8; 4];
    file.read_exact(&mut sig).is_ok() && &sig == b"8BPS"
}

fn localize_error(err: String, is_zh: bool) -> String {
    if !is_zh {
        return err;
    }
    if err.contains("empty or truncated") || err.contains("too short") {
        format!("文件为空或尚未写入完成：{err}")
    } else if err.contains("software decoding is disabled") {
        "该 RAW 文件未内嵌 JPEG 预览图（当前插件设置已关闭软件解拜耳兜底）。".to_owned()
    } else {
        format!("无法预览该文件：{err}")
    }
}

fn run(input: &[u8]) -> Result<Vec<u8>, String> {
    let req: PreviewRequest =
        serde_json::from_slice(input).map_err(|e| format!("Invalid JSON request: {e}"))?;

    let is_thumbnail = match req.op.as_str() {
        "" | "preview" => false,
        "thumbnail" => true,
        other => return Err(format!("Unsupported sidecar operation: {other}")),
    };
    let is_zh = req.locale.to_ascii_lowercase().starts_with("zh");

    let max_edge = if is_thumbnail {
        req.max_edge.unwrap_or(256).clamp(32, 1024)
    } else {
        req.max_edge
            .unwrap_or_else(|| setting_u32(&req.settings, "maxEdge", 2048))
            .clamp(256, 4096)
    };
    let jpeg_quality: u8 = if is_thumbnail { 80 } else { 88 };

    let path = Path::new(&req.path);
    let ext = normalized_extension(path, &req.extension);

    let mut file = open_input(path).map_err(|e| localize_error(e.to_string(), is_zh))?;
    let file_len = file
        .metadata()
        .map_err(|e| localize_error(e.to_string(), is_zh))?
        .len();
    if file_len == 0 {
        return Err(localize_error(
            "File is empty (0 bytes).".to_owned(),
            is_zh,
        ));
    }

    let treat_as_psd = is_psd_signature(&mut file)
        || matches!(ext.as_str(), "psd" | "psb")
        || req.previewer_id == "photoshop";

    let (decoded, transparency) = if treat_as_psd && is_psd_signature(&mut file) {
        let mode = TransparencyMode::from_setting(
            setting_str(&req.settings, "psdTransparency"),
            is_thumbnail,
        );
        let img = psd::decode_psd(&mut file, file_len, max_edge, is_thumbnail)
            .map_err(|e| localize_error(e, is_zh))?;
        (DecodedPreview::Image(img), mode)
    } else if matches!(ext.as_str(), "psd" | "psb") {
        return Err(localize_error(
            "Invalid PSD/PSB header signature (expected 8BPS).".to_owned(),
            is_zh,
        ));
    } else {
        let raw_mode =
            RawDecodeMode::from_setting(setting_str(&req.settings, "rawDecodeMode"));
        let preview = raw::decode_raw_file(&mut file, max_edge, is_thumbnail, raw_mode)
            .map_err(|e| localize_error(e, is_zh))?;
        (preview, TransparencyMode::White)
    };

    let file_url = encode_preview_data_uri(
        decoded,
        max_edge,
        jpeg_quality,
        transparency,
        is_thumbnail,
    )
    .map_err(|e| localize_error(e, is_zh))?;

    let resp = ImageResponse {
        ok: true,
        kind: "image",
        file_url,
    };
    let mut out =
        serde_json::to_vec(&resp).map_err(|e| format!("Failed to serialize preview JSON: {e}"))?;
    out.push(b'\n');
    Ok(out)
}

fn main() -> std::io::Result<()> {
    plugin_process::serve(|input| match run(input) {
        Ok(payload) => Ok(payload),
        Err(error) => Ok(serde_json::to_vec(&ErrorHeader { ok: false, error })?),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::Compression;
    use flate2::write::ZlibEncoder;
    use image::codecs::jpeg::JpegEncoder;
    use image::{DynamicImage, GenericImageView, ImageFormat, Rgb, RgbImage};
    use std::fs;
    use std::io::Write;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(tag: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("vf_raw_psd_test_{tag}_{stamp}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn base64_decode(s: &str) -> Vec<u8> {
        let val = |b: u8| -> Option<u8> {
            match b {
                b'A'..=b'Z' => Some(b - b'A'),
                b'a'..=b'z' => Some(b - b'a' + 26),
                b'0'..=b'9' => Some(b - b'0' + 52),
                b'+' => Some(62),
                b'/' => Some(63),
                _ => None,
            }
        };
        let clean: Vec<u8> = s.bytes().filter(|&b| !b.is_ascii_whitespace()).collect();
        let mut out = Vec::with_capacity(clean.len() * 3 / 4);
        for chunk in clean.chunks(4) {
            if chunk.len() < 4 {
                break;
            }
            let a = val(chunk[0]).unwrap();
            let b = val(chunk[1]).unwrap();
            out.push((a << 2) | (b >> 4));
            if chunk[2] != b'=' {
                let c = val(chunk[2]).unwrap();
                out.push((b << 4) | (c >> 2));
                if chunk[3] != b'=' {
                    let d = val(chunk[3]).unwrap();
                    out.push((c << 6) | d);
                }
            }
        }
        out
    }

    fn decode_data_uri(uri: &str) -> (ImageFormat, DynamicImage) {
        if let Some(b64) = uri.strip_prefix("data:image/png;base64,") {
            let bytes = base64_decode(b64);
            let img = image::load_from_memory_with_format(&bytes, ImageFormat::Png).unwrap();
            (ImageFormat::Png, img)
        } else if let Some(b64) = uri.strip_prefix("data:image/jpeg;base64,") {
            let bytes = base64_decode(b64);
            let img = image::load_from_memory_with_format(&bytes, ImageFormat::Jpeg).unwrap();
            (ImageFormat::Jpeg, img)
        } else {
            panic!("Unexpected data URI prefix: {}", &uri[..uri.len().min(32)]);
        }
    }

    fn make_solid_jpeg(w: u32, h: u32, rgb: [u8; 3]) -> Vec<u8> {
        let mut img = RgbImage::new(w, h);
        for px in img.pixels_mut() {
            *px = Rgb(rgb);
        }
        let mut buf = Vec::new();
        JpegEncoder::new_with_quality(&mut buf, 92)
            .encode_image(&img)
            .unwrap();
        buf
    }

    fn packbits_literal(row: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        for chunk in row.chunks(128) {
            out.push((chunk.len() - 1) as u8);
            out.extend_from_slice(chunk);
        }
        out
    }

    #[test]
    fn previews_psd_v1_rgba_preserving_transparency_and_embedded_1036_thumbnail() {
        let dir = make_temp_dir("psd_rgba");
        let psd_path = dir.join("sprite.psd");

        // Build a 4x4 RGBA PSD (version 1) with layer_count = -1 (merged transparency)
        // and an embedded Image Resource 1036 JPEG thumbnail (pure blue) to verify:
        // - `op: "preview"` decodes the high-res merged RGBA composite (red + transparent corner -> PNG!)
        // - `op: "thumbnail"` takes the fast embedded 1036 JPEG path!
        let thumb_jpeg = make_solid_jpeg(64, 64, [20, 60, 240]);
        let mut res_block = Vec::new();
        res_block.extend_from_slice(b"8BIM");
        res_block.extend_from_slice(&1036u16.to_be_bytes());
        res_block.extend_from_slice(&[0, 0]); // empty Pascal name padded to 2 bytes
        let res_data_len = (28 + thumb_jpeg.len()) as u32;
        res_block.extend_from_slice(&res_data_len.to_be_bytes());
        // 28-byte thumbnail resource header (`format = 1` kJpegRGB)
        res_block.extend_from_slice(&1u32.to_be_bytes());
        res_block.extend_from_slice(&64u32.to_be_bytes());
        res_block.extend_from_slice(&64u32.to_be_bytes());
        res_block.extend_from_slice(&192u32.to_be_bytes());
        res_block.extend_from_slice(&(192u32 * 64).to_be_bytes());
        res_block.extend_from_slice(&(thumb_jpeg.len() as u32).to_be_bytes());
        res_block.extend_from_slice(&24u16.to_be_bytes());
        res_block.extend_from_slice(&1u16.to_be_bytes());
        res_block.extend_from_slice(&thumb_jpeg);
        if res_block.len() % 2 == 1 {
            res_block.push(0);
        }

        let mut psd_bytes = Vec::new();
        psd_bytes.extend_from_slice(b"8BPS");
        psd_bytes.extend_from_slice(&1u16.to_be_bytes()); // PSD v1
        psd_bytes.extend_from_slice(&[0u8; 6]);
        psd_bytes.extend_from_slice(&4u16.to_be_bytes()); // 4 channels (RGBA)
        psd_bytes.extend_from_slice(&4u32.to_be_bytes()); // height = 4
        psd_bytes.extend_from_slice(&4u32.to_be_bytes()); // width = 4
        psd_bytes.extend_from_slice(&8u16.to_be_bytes()); // 8-bit
        psd_bytes.extend_from_slice(&3u16.to_be_bytes()); // RGB mode
        psd_bytes.extend_from_slice(&0u32.to_be_bytes()); // Color Mode Data len = 0
        psd_bytes.extend_from_slice(&(res_block.len() as u32).to_be_bytes());
        psd_bytes.extend_from_slice(&res_block);

        // Minimal Layer & Mask section signaling `layer_count = -1` (merged alpha active)
        // Wait: `abs_count = 1` without a full layer record is fine because merged Image Data succeeds first!
        psd_bytes.extend_from_slice(&8u32.to_be_bytes()); // layer_mask_len
        psd_bytes.extend_from_slice(&4u32.to_be_bytes()); // layer_info_len
        psd_bytes.extend_from_slice(&(-1i16).to_be_bytes());
        psd_bytes.extend_from_slice(&[0, 0]);

        // RLE (compression = 1) merged RGBA image data: top-left pixel transparent (`alpha = 0`), rest opaque red
        psd_bytes.extend_from_slice(&1u16.to_be_bytes());
        let r_rows: [[u8; 4]; 4] = [[255, 220, 220, 220], [220; 4], [220; 4], [220; 4]];
        let g_rows: [[u8; 4]; 4] = [[255, 30, 30, 30], [30; 4], [30; 4], [30; 4]];
        let b_rows: [[u8; 4]; 4] = [[255, 40, 40, 40], [40; 4], [40; 4], [40; 4]];
        let a_rows: [[u8; 4]; 4] = [[0, 255, 255, 255], [255; 4], [255; 4], [255; 4]];

        let mut encoded_rows = Vec::new();
        for ch_rows in [&r_rows, &g_rows, &b_rows, &a_rows] {
            for r in ch_rows {
                encoded_rows.push(packbits_literal(r));
            }
        }
        for er in &encoded_rows {
            psd_bytes.extend_from_slice(&(er.len() as u16).to_be_bytes());
        }
        for er in &encoded_rows {
            psd_bytes.extend_from_slice(er);
        }
        fs::write(&psd_path, &psd_bytes).unwrap();

        // 1) Quick Look `op: "preview"` -> PNG preserving alpha!
        let req_preview = serde_json::json!({
            "op": "preview",
            "path": psd_path.to_string_lossy(),
            "extension": "psd"
        });
        let out_preview = run(&serde_json::to_vec(&req_preview).unwrap()).unwrap();
        let val_preview: serde_json::Value = serde_json::from_slice(&out_preview).unwrap();
        assert_eq!(val_preview["ok"], true);
        assert_eq!(val_preview["kind"], "image");
        let (fmt, img) = decode_data_uri(val_preview["fileUrl"].as_str().unwrap());
        assert_eq!(fmt, ImageFormat::Png);
        assert_eq!(img.dimensions(), (4, 4));
        let rgba = img.to_rgba8();
        assert_eq!(rgba.get_pixel(0, 0)[3], 0);
        assert_eq!(rgba.get_pixel(1, 1).0, [220, 30, 40, 255]);

        // 2) `psdTransparency: "white"` -> flattens to JPEG!
        let req_white = serde_json::json!({
            "op": "preview",
            "path": psd_path.to_string_lossy(),
            "extension": "psd",
            "settings": { "psdTransparency": "white" }
        });
        let out_white = run(&serde_json::to_vec(&req_white).unwrap()).unwrap();
        let val_white: serde_json::Value = serde_json::from_slice(&out_white).unwrap();
        let (fmt_w, _) = decode_data_uri(val_white["fileUrl"].as_str().unwrap());
        assert_eq!(fmt_w, ImageFormat::Jpeg);

        // 3) `op: "thumbnail"` -> extracts fast embedded Resource 1036 blue JPEG!
        let req_thumb = serde_json::json!({
            "op": "thumbnail",
            "path": psd_path.to_string_lossy(),
            "extension": "psd",
            "maxEdge": 64
        });
        let out_thumb = run(&serde_json::to_vec(&req_thumb).unwrap()).unwrap();
        let val_thumb: serde_json::Value = serde_json::from_slice(&out_thumb).unwrap();
        let (fmt_t, img_t) = decode_data_uri(val_thumb["fileUrl"].as_str().unwrap());
        assert_eq!(fmt_t, ImageFormat::Jpeg);
        assert_eq!(img_t.dimensions(), (64, 64));
        let p_blue = img_t.to_rgb8().get_pixel(32, 32).0;
        assert!(p_blue[2] > 200 && p_blue[0] < 50);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn previews_psb_v2_16bit_cmyk_and_zip_predicted_psd() {
        let dir = make_temp_dir("psb_v2");

        // 1) PSB v2 (64-bit layer length + 32-bit RLE scanline byte counts) in 16-bit CMYK
        let psb_path = dir.join("poster.psb");
        let mut psb = Vec::new();
        psb.extend_from_slice(b"8BPS");
        psb.extend_from_slice(&2u16.to_be_bytes()); // PSB version 2!
        psb.extend_from_slice(&[0u8; 6]);
        psb.extend_from_slice(&4u16.to_be_bytes()); // 4 channels (CMYK)
        psb.extend_from_slice(&2u32.to_be_bytes()); // height = 2
        psb.extend_from_slice(&2u32.to_be_bytes()); // width = 2
        psb.extend_from_slice(&16u16.to_be_bytes()); // 16-bit
        psb.extend_from_slice(&4u16.to_be_bytes()); // CMYK
        psb.extend_from_slice(&0u32.to_be_bytes()); // Color Mode Data
        psb.extend_from_slice(&0u32.to_be_bytes()); // Image Resources
        psb.extend_from_slice(&0u64.to_be_bytes()); // 64-bit Layer & Mask len = 0
        psb.extend_from_slice(&1u16.to_be_bytes()); // RLE compression

        // Pure Cyan in Photoshop inverted CMYK: C=0 (100% cyan ink), M=65535 (0%), Y=65535 (0%), K=65535 (0%)
        // -> RGB = (0, 255, 255)!
        let row_zero = packbits_literal(&[0, 0, 0, 0]);
        let row_max = packbits_literal(&[0xFF, 0xFF, 0xFF, 0xFF]);
        let all_rows = [
            &row_zero, &row_zero, // C
            &row_max, &row_max, // M
            &row_max, &row_max, // Y
            &row_max, &row_max, // K
        ];
        for r in all_rows {
            psb.extend_from_slice(&(r.len() as u32).to_be_bytes()); // 32-bit PSB RLE count!
        }
        for r in all_rows {
            psb.extend_from_slice(r);
        }
        fs::write(&psb_path, &psb).unwrap();

        let req = serde_json::json!({
            "op": "preview",
            "path": psb_path.to_string_lossy(),
            "extension": "psb"
        });
        let resp: serde_json::Value =
            serde_json::from_slice(&run(&serde_json::to_vec(&req).unwrap()).unwrap()).unwrap();
        let (_, img) = decode_data_uri(resp["fileUrl"].as_str().unwrap());
        let px = img.to_rgb8().get_pixel(0, 0).0;
        assert!(px[0] < 15 && px[1] > 240 && px[2] > 240, "Expected cyan, got {px:?}");

        // 2) PSD with ZIP-with-prediction (compression = 3)
        let zip_psd_path = dir.join("zipped.psd");
        let mut zpsd = Vec::new();
        zpsd.extend_from_slice(b"8BPS");
        zpsd.extend_from_slice(&1u16.to_be_bytes());
        zpsd.extend_from_slice(&[0u8; 6]);
        zpsd.extend_from_slice(&3u16.to_be_bytes());
        zpsd.extend_from_slice(&2u32.to_be_bytes());
        zpsd.extend_from_slice(&3u32.to_be_bytes());
        zpsd.extend_from_slice(&8u16.to_be_bytes());
        zpsd.extend_from_slice(&3u16.to_be_bytes());
        zpsd.extend_from_slice(&0u32.to_be_bytes());
        zpsd.extend_from_slice(&0u32.to_be_bytes());
        zpsd.extend_from_slice(&0u32.to_be_bytes());
        zpsd.extend_from_slice(&3u16.to_be_bytes()); // ZIP with prediction!

        // Horizontal delta-encoded rows: [10, +20 -> 30, +30 -> 60] for R, [200, 0, 0] for G, [50, 0, 0] for B
        let mut enc = ZlibEncoder::new(Vec::new(), Compression::default());
        for _ in 0..2 {
            enc.write_all(&[10, 20, 30]).unwrap();
        }
        for _ in 0..2 {
            enc.write_all(&[200, 0, 0]).unwrap();
        }
        for _ in 0..2 {
            enc.write_all(&[50, 0, 0]).unwrap();
        }
        zpsd.extend_from_slice(&enc.finish().unwrap());
        fs::write(&zip_psd_path, &zpsd).unwrap();

        let zimg = psd::decode_psd(
            File::open(&zip_psd_path).unwrap(),
            zpsd.len() as u64,
            512,
            false,
        )
        .unwrap()
        .to_rgb8();
        assert_eq!(zimg.get_pixel(0, 0).0, [10, 200, 50]);
        assert_eq!(zimg.get_pixel(1, 0).0, [30, 200, 50]);
        assert_eq!(zimg.get_pixel(2, 0).0, [60, 200, 50]);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn composites_visible_psd_layers_when_merged_image_data_is_omitted() {
        let dir = make_temp_dir("psd_layers_fallback");
        let path = dir.join("no_compat.psd");

        // Build a 2x2 PSD with NO Merged Image Data section (ends right after Layer & Mask),
        // containing 1 visible green layer and 1 hidden red layer above it.
        let mut layer_records = Vec::new();
        layer_records.extend_from_slice(&2i16.to_be_bytes()); // 2 layers

        // Layer 0 (bottom, visible): green 2x2
        for &v in &[0i32, 0, 2, 2] {
            layer_records.extend_from_slice(&v.to_be_bytes());
        }
        layer_records.extend_from_slice(&3u16.to_be_bytes());
        for cid in [0i16, 1, 2] {
            layer_records.extend_from_slice(&cid.to_be_bytes());
            layer_records.extend_from_slice(&6u32.to_be_bytes()); // 2-byte comp + 4 pixels
        }
        layer_records.extend_from_slice(b"8BIMnorm");
        layer_records.extend_from_slice(&[255, 0, 0x00, 0]); // visible (`flags & 0x02 == 0`)
        layer_records.extend_from_slice(&8u32.to_be_bytes()); // extra len
        layer_records.extend_from_slice(&0u32.to_be_bytes()); // mask len
        layer_records.extend_from_slice(&0u32.to_be_bytes()); // blending ranges len

        // Layer 1 (top, hidden!): red 2x2
        for &v in &[0i32, 0, 2, 2] {
            layer_records.extend_from_slice(&v.to_be_bytes());
        }
        layer_records.extend_from_slice(&3u16.to_be_bytes());
        for cid in [0i16, 1, 2] {
            layer_records.extend_from_slice(&cid.to_be_bytes());
            layer_records.extend_from_slice(&6u32.to_be_bytes());
        }
        layer_records.extend_from_slice(b"8BIMnorm");
        layer_records.extend_from_slice(&[255, 0, 0x02, 0]); // hidden (`flags & 0x02 != 0`)
        layer_records.extend_from_slice(&8u32.to_be_bytes());
        layer_records.extend_from_slice(&0u32.to_be_bytes());
        layer_records.extend_from_slice(&0u32.to_be_bytes());

        // Channel Image Data for Layer 0 (green)
        layer_records.extend_from_slice(&0u16.to_be_bytes());
        layer_records.extend_from_slice(&[10, 10, 10, 10]);
        layer_records.extend_from_slice(&0u16.to_be_bytes());
        layer_records.extend_from_slice(&[230, 230, 230, 230]);
        layer_records.extend_from_slice(&0u16.to_be_bytes());
        layer_records.extend_from_slice(&[20, 20, 20, 20]);

        // Channel Image Data for Layer 1 (hidden red)
        for vals in [[250u8; 4], [0; 4], [0; 4]] {
            layer_records.extend_from_slice(&0u16.to_be_bytes());
            layer_records.extend_from_slice(&vals);
        }
        if layer_records.len() % 2 == 1 {
            layer_records.push(0);
        }

        let mut psd = Vec::new();
        psd.extend_from_slice(b"8BPS");
        psd.extend_from_slice(&1u16.to_be_bytes());
        psd.extend_from_slice(&[0u8; 6]);
        psd.extend_from_slice(&3u16.to_be_bytes());
        psd.extend_from_slice(&2u32.to_be_bytes());
        psd.extend_from_slice(&2u32.to_be_bytes());
        psd.extend_from_slice(&8u16.to_be_bytes());
        psd.extend_from_slice(&3u16.to_be_bytes());
        psd.extend_from_slice(&0u32.to_be_bytes());
        psd.extend_from_slice(&0u32.to_be_bytes());
        psd.extend_from_slice(&((layer_records.len() + 4) as u32).to_be_bytes());
        psd.extend_from_slice(&(layer_records.len() as u32).to_be_bytes());
        psd.extend_from_slice(&layer_records);
        // Intentionally omit Merged Image Data!
        fs::write(&path, &psd).unwrap();

        let decoded = psd::decode_psd(File::open(&path).unwrap(), psd.len() as u64, 512, false)
            .unwrap()
            .to_rgba8();
        assert_eq!(decoded.get_pixel(0, 0).0, [10, 230, 20, 255]);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn extracts_raw_previews_across_cr2_rw2_raf_cr3_and_rejects_sof3_lossless_sensor_strips() {
        let dir = make_temp_dir("camera_raws");

        // Wide landscape 80x40 preview JPEG + EXIF Orientation = 6 (90° CW -> should become 40x80!)
        let preview_jpeg = make_solid_jpeg(80, 40, [230, 120, 30]);
        let thumb_jpeg = make_solid_jpeg(32, 20, [40, 200, 90]);

        // Fake larger Canon CR2 14-bit Lossless JPEG (`SOF3` = `0xFFC3`) sensor strip!
        // Naive carvers that pick the largest `FFD8..FFD9` block would choke on this; our
        // `jpeg_scan` must reject `0xFFC3` and pick `preview_jpeg`!
        let mut fake_sof3_sensor = vec![
            0xFF, 0xD8, 0xFF, 0xC3, 0x00, 0x0B, 14, // 14-bit precision lossless JPEG!
            0x0F, 0xA0, 0x17, 0x70, 0x01, 0x11, 0x00, 0xFF, 0xDA, 0x00, 0x08, 0x01, 0x01, 0x00,
            0x01, 0x00, 0x00,
        ];
        fake_sof3_sensor.resize(preview_jpeg.len() + 4096, 0x55);
        fake_sof3_sensor.extend_from_slice(&[0xFF, 0xD9]);
        assert!(jpeg_scan::probe_displayable_jpeg(&fake_sof3_sensor).is_none());

        // 1) Canon CR2 / TIFF-style RAW: IFD0 has Orientation=6 + displayable preview JPEG;
        //    IFD1 has larger SOF3 lossless-JPEG raw sensor strip.
        let cr2_path = dir.join("photo.cr2");
        let mut cr2 = Vec::new();
        cr2.extend_from_slice(b"II\x2A\x00");
        cr2.extend_from_slice(&8u32.to_le_bytes()); // IFD0 at offset 8
        // IFD0: 3 entries (0x0111 StripOffsets, 0x0112 Orientation=6, 0x0117 StripByteCounts) + NextIFD
        let ifd0_size = 2 + 3 * 12 + 4;
        let ifd1_off = (8 + ifd0_size) as u32;
        let ifd1_size = 2 + 3 * 12 + 4;
        let preview_off = ifd1_off + ifd1_size as u32;
        let sensor_off = preview_off + preview_jpeg.len() as u32;

        cr2.extend_from_slice(&3u16.to_le_bytes());
        // 0x0111 StripOffsets -> preview_off
        cr2.extend_from_slice(&0x0111u16.to_le_bytes());
        cr2.extend_from_slice(&4u16.to_le_bytes());
        cr2.extend_from_slice(&1u32.to_le_bytes());
        cr2.extend_from_slice(&preview_off.to_le_bytes());
        // 0x0112 Orientation -> 6 (90° CW)
        cr2.extend_from_slice(&0x0112u16.to_le_bytes());
        cr2.extend_from_slice(&3u16.to_le_bytes());
        cr2.extend_from_slice(&1u32.to_le_bytes());
        cr2.extend_from_slice(&6u16.to_le_bytes());
        cr2.extend_from_slice(&0u16.to_le_bytes());
        // 0x0117 StripByteCounts -> preview_jpeg.len()
        cr2.extend_from_slice(&0x0117u16.to_le_bytes());
        cr2.extend_from_slice(&4u16.to_le_bytes());
        cr2.extend_from_slice(&1u32.to_le_bytes());
        cr2.extend_from_slice(&(preview_jpeg.len() as u32).to_le_bytes());
        cr2.extend_from_slice(&ifd1_off.to_le_bytes());

        // IFD1: Compression=6, StripOffsets -> sensor_off (`SOF3` lossless sensor data!)
        cr2.extend_from_slice(&3u16.to_le_bytes());
        cr2.extend_from_slice(&0x0103u16.to_le_bytes());
        cr2.extend_from_slice(&3u16.to_le_bytes());
        cr2.extend_from_slice(&1u32.to_le_bytes());
        cr2.extend_from_slice(&6u16.to_le_bytes());
        cr2.extend_from_slice(&0u16.to_le_bytes());
        cr2.extend_from_slice(&0x0111u16.to_le_bytes());
        cr2.extend_from_slice(&4u16.to_le_bytes());
        cr2.extend_from_slice(&1u32.to_le_bytes());
        cr2.extend_from_slice(&sensor_off.to_le_bytes());
        cr2.extend_from_slice(&0x0117u16.to_le_bytes());
        cr2.extend_from_slice(&4u16.to_le_bytes());
        cr2.extend_from_slice(&1u32.to_le_bytes());
        cr2.extend_from_slice(&(fake_sof3_sensor.len() as u32).to_le_bytes());
        cr2.extend_from_slice(&0u32.to_le_bytes());

        cr2.extend_from_slice(&preview_jpeg);
        cr2.extend_from_slice(&fake_sof3_sensor);
        fs::write(&cr2_path, &cr2).unwrap();

        let cr2_req = serde_json::json!({
            "op": "preview",
            "path": cr2_path.to_string_lossy(),
            "extension": "cr2"
        });
        let cr2_resp: serde_json::Value =
            serde_json::from_slice(&run(&serde_json::to_vec(&cr2_req).unwrap()).unwrap()).unwrap();
        let (_, cr2_img) = decode_data_uri(cr2_resp["fileUrl"].as_str().unwrap());
        // Orientation 6 rotated 80x40 -> 40x80!
        assert_eq!(cr2_img.dimensions(), (40, 80));

        // 2) Panasonic RW2 (`II\x55\x00` + tag `0x002E` JpgFromRaw)
        let rw2_path = dir.join("lumix.rw2");
        let mut rw2 = Vec::new();
        rw2.extend_from_slice(b"II\x55\x00");
        rw2.extend_from_slice(&8u32.to_le_bytes());
        let rw2_joff = (8 + 2 + 12 + 4) as u32;
        rw2.extend_from_slice(&1u16.to_le_bytes());
        rw2.extend_from_slice(&0x002Eu16.to_le_bytes());
        rw2.extend_from_slice(&7u16.to_le_bytes()); // UNDEFINED
        rw2.extend_from_slice(&(preview_jpeg.len() as u32).to_le_bytes());
        rw2.extend_from_slice(&rw2_joff.to_le_bytes());
        rw2.extend_from_slice(&0u32.to_le_bytes());
        rw2.extend_from_slice(&preview_jpeg);
        fs::write(&rw2_path, &rw2).unwrap();

        let rw2_img = raw::decode_raw_file(
            &mut File::open(&rw2_path).unwrap(),
            1024,
            false,
            RawDecodeMode::Auto,
        )
        .unwrap();
        match rw2_img {
            DecodedPreview::RawJpeg(bytes) => {
                assert_eq!(bytes, preview_jpeg);
                let img = image::load_from_memory_with_format(&bytes, ImageFormat::Jpeg).unwrap();
                assert_eq!(img.dimensions(), (80, 40));
            }
            DecodedPreview::Image(_) => panic!("Expected zero-decode JPEG passthrough for RW2"),
        }

        // 3) Fujifilm RAF (`FUJIFILMCCD-RAW ` + offset at 0x54, length at 0x58)
        let raf_path = dir.join("xt5.raf");
        let mut raf = vec![0u8; 0x60];
        raf[0..16].copy_from_slice(b"FUJIFILMCCD-RAW ");
        let raf_joff = 0x60u32;
        let raf_jlen = preview_jpeg.len() as u32;
        raf[0x54..0x58].copy_from_slice(&raf_joff.to_be_bytes());
        raf[0x58..0x5C].copy_from_slice(&raf_jlen.to_be_bytes());
        raf.extend_from_slice(&preview_jpeg);
        fs::write(&raf_path, &raf).unwrap();

        let raf_img = raw::decode_raw_file(
            &mut File::open(&raf_path).unwrap(),
            1024,
            false,
            RawDecodeMode::Auto,
        )
        .unwrap();
        match raf_img {
            DecodedPreview::RawJpeg(bytes) => {
                assert_eq!(bytes, preview_jpeg);
                let img = image::load_from_memory_with_format(&bytes, ImageFormat::Jpeg).unwrap();
                assert_eq!(img.dimensions(), (80, 40));
            }
            DecodedPreview::Image(_) => panic!("Expected zero-decode JPEG passthrough for RAF"),
        }

        // 4) Canon CR3 (ISO BMFF `ftypcrx ` + `moov/uuid/CMT1` Orientation 8 + `THMB` + `uuid/PRVW`)
        let cr3_path = dir.join("eos_r5.cr3");
        let bmff_box = |btype: &[u8; 4], payload: &[u8]| -> Vec<u8> {
            let mut b = Vec::with_capacity(8 + payload.len());
            b.extend_from_slice(&((8 + payload.len()) as u32).to_be_bytes());
            b.extend_from_slice(btype);
            b.extend_from_slice(payload);
            b
        };
        // CMT1 TIFF payload with Orientation = 8 (270° CW)
        let mut cmt1_tiff = Vec::new();
        cmt1_tiff.extend_from_slice(b"II\x2A\x00");
        cmt1_tiff.extend_from_slice(&8u32.to_le_bytes());
        cmt1_tiff.extend_from_slice(&1u16.to_le_bytes());
        cmt1_tiff.extend_from_slice(&0x0112u16.to_le_bytes());
        cmt1_tiff.extend_from_slice(&3u16.to_le_bytes());
        cmt1_tiff.extend_from_slice(&1u32.to_le_bytes());
        cmt1_tiff.extend_from_slice(&8u16.to_le_bytes());
        cmt1_tiff.extend_from_slice(&0u16.to_le_bytes());
        cmt1_tiff.extend_from_slice(&0u32.to_le_bytes());

        let mut thmb_payload = vec![0u8; 16];
        thmb_payload.extend_from_slice(&thumb_jpeg);
        let mut moov_uuid_payload = Vec::from([
            0x85, 0xC0, 0xB6, 0x87, 0x82, 0x0F, 0x11, 0xE0, 0x81, 0x11, 0xF4, 0xCE, 0x46, 0x2B,
            0x6A, 0x48,
        ]);
        moov_uuid_payload.extend_from_slice(&bmff_box(b"CMT1", &cmt1_tiff));
        moov_uuid_payload.extend_from_slice(&bmff_box(b"THMB", &thmb_payload));
        let moov_box = bmff_box(b"moov", &bmff_box(b"uuid", &moov_uuid_payload));

        let mut prvw_inner = vec![0u8; 16];
        prvw_inner.extend_from_slice(&preview_jpeg);
        let mut prvw_uuid_payload = Vec::from([
            0xEA, 0xF4, 0x2B, 0x5E, 0x1C, 0x98, 0x4B, 0x88, 0xB9, 0xFB, 0xB7, 0xDC, 0x40, 0x6E,
            0x4D, 0x16,
        ]);
        prvw_uuid_payload.extend_from_slice(&[0u8; 8]);
        prvw_uuid_payload.extend_from_slice(&bmff_box(b"PRVW", &prvw_inner));
        let prvw_uuid_box = bmff_box(b"uuid", &prvw_uuid_payload);

        let mut cr3 = Vec::new();
        cr3.extend_from_slice(&bmff_box(b"ftyp", b"crx \0\0\0\x01crx isom"));
        cr3.extend_from_slice(&moov_box);
        cr3.extend_from_slice(&prvw_uuid_box);
        fs::write(&cr3_path, &cr3).unwrap();

        let cr3_full = raw::decode_raw_file(
            &mut File::open(&cr3_path).unwrap(),
            2048,
            false,
            RawDecodeMode::Auto,
        )
        .unwrap();
        // Selected 80x40 PRVW and rotated by CMT1 Orientation=8 -> 40x80!
        match cr3_full {
            DecodedPreview::Image(img) => assert_eq!(img.dimensions(), (40, 80)),
            DecodedPreview::RawJpeg(_) => panic!("Rotated CR3 must decode & apply EXIF orientation"),
        }

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn demosaics_uncompressed_16bit_bayer_cfa_dng_without_embedded_jpeg() {
        let dir = make_temp_dir("dng_cfa");
        let dng_path = dir.join("sensor.dng");

        // 8x8 RGGB 16-bit Bayer CFA DNG with pure green signal (G = 40000, R = 0, B = 0)
        let w = 8u32;
        let h = 8u32;
        let mut cfa_bytes = Vec::with_capacity((w * h * 2) as usize);
        for y in 0..h {
            for x in 0..w {
                let is_green = (x + y) % 2 == 1;
                let sample: u16 = if is_green { 48000 } else { 1000 };
                cfa_bytes.extend_from_slice(&sample.to_le_bytes());
            }
        }

        let num_tags = 10u16;
        let data_off = (8 + 2 + (num_tags as u32) * 12 + 4) as u32;
        let mut dng = Vec::new();
        dng.extend_from_slice(b"II\x2A\x00");
        dng.extend_from_slice(&8u32.to_le_bytes());
        dng.extend_from_slice(&num_tags.to_le_bytes());

        let mut push_tag = |tag: u16, typ: u16, count: u32, val: [u8; 4]| {
            dng.extend_from_slice(&tag.to_le_bytes());
            dng.extend_from_slice(&typ.to_le_bytes());
            dng.extend_from_slice(&count.to_le_bytes());
            dng.extend_from_slice(&val);
        };
        let u16v = |v: u16| -> [u8; 4] { [v as u8, (v >> 8) as u8, 0, 0] };
        push_tag(0x0100, 4, 1, w.to_le_bytes()); // Width
        push_tag(0x0101, 4, 1, h.to_le_bytes()); // Height
        push_tag(0x0102, 3, 1, u16v(16)); // BitsPerSample = 16
        push_tag(0x0103, 3, 1, u16v(1)); // Compression = 1 (Uncompressed)
        push_tag(0x0106, 3, 1, u16v(32803)); // PhotometricInterpretation = CFA!
        push_tag(0x0111, 4, 1, data_off.to_le_bytes()); // StripOffsets
        push_tag(0x0115, 3, 1, u16v(1)); // SamplesPerPixel = 1
        push_tag(0x0116, 4, 1, h.to_le_bytes()); // RowsPerStrip
        push_tag(0x0117, 4, 1, (cfa_bytes.len() as u32).to_le_bytes()); // StripByteCounts
        push_tag(0x828E, 1, 4, [0, 1, 1, 2]); // CFAPattern = RGGB inline 4 bytes!

        dng.extend_from_slice(&0u32.to_le_bytes()); // NextIFD = 0
        dng.extend_from_slice(&cfa_bytes);
        fs::write(&dng_path, &dng).unwrap();

        // With `rawDecodeMode: "embedded-only"`, decoding must decline gracefully
        let req_emb = serde_json::json!({
            "op": "preview",
            "path": dng_path.to_string_lossy(),
            "extension": "dng",
            "settings": { "rawDecodeMode": "embedded-only" }
        });
        assert!(run(&serde_json::to_vec(&req_emb).unwrap()).is_err());

        // With default `rawDecodeMode: "auto"`, pure-Rust Bayer CFA demosaicing produces green image!
        let req_auto = serde_json::json!({
            "op": "preview",
            "path": dng_path.to_string_lossy(),
            "extension": "dng"
        });
        let resp: serde_json::Value =
            serde_json::from_slice(&run(&serde_json::to_vec(&req_auto).unwrap()).unwrap()).unwrap();
        let (_, img) = decode_data_uri(resp["fileUrl"].as_str().unwrap());
        assert_eq!(img.dimensions(), (8, 8));
        let center = img.to_rgb8().get_pixel(4, 4).0;
        assert!(
            center[1] > 180 && center[0] < 80 && center[2] < 80,
            "Expected green demosaiced center, got {center:?}"
        );

        let _ = fs::remove_dir_all(&dir);
    }
}
