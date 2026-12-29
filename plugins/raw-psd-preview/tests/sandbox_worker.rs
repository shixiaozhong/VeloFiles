#![cfg(windows)]
//! End-to-end Windows AppContainer integration test exercising the real compiled
//! `velofiles-raw-psd-preview.exe` binary through `plugin_process::run_prepared`
//! (`WorkerKind::Preview` + `framed-v1` worker reuse + transferred read-only OS file handles).

use std::fs::{self, File};
use std::path::Path;
use std::time::Duration;

use image::codecs::jpeg::JpegEncoder;
use image::{Rgb, RgbImage};
use plugin_process::{WorkerKind, run_prepared, stop};
use serde_json::{Value, json};

fn build_minimal_psd_rgba() -> Vec<u8> {
    let mut b = Vec::new();
    b.extend_from_slice(b"8BPS");
    b.extend_from_slice(&1u16.to_be_bytes());
    b.extend_from_slice(&[0u8; 6]);
    b.extend_from_slice(&4u16.to_be_bytes()); // RGBA
    b.extend_from_slice(&2u32.to_be_bytes()); // height = 2
    b.extend_from_slice(&2u32.to_be_bytes()); // width = 2
    b.extend_from_slice(&8u16.to_be_bytes()); // 8-bit
    b.extend_from_slice(&3u16.to_be_bytes()); // RGB
    b.extend_from_slice(&0u32.to_be_bytes()); // color mode data
    b.extend_from_slice(&0u32.to_be_bytes()); // image resources
    b.extend_from_slice(&0u32.to_be_bytes()); // layer & mask (flat RGBA)
    b.extend_from_slice(&0u16.to_be_bytes()); // raw compression
    // R, G, B, A (top-left transparent, others opaque orange)
    b.extend_from_slice(&[0, 240, 240, 240]); // R
    b.extend_from_slice(&[0, 120, 120, 120]); // G
    b.extend_from_slice(&[0, 20, 20, 20]); // B
    b.extend_from_slice(&[0, 255, 255, 255]); // A
    b
}

fn build_minimal_raf() -> Vec<u8> {
    let mut img = RgbImage::new(48, 32);
    for px in img.pixels_mut() {
        *px = Rgb([30, 160, 220]);
    }
    let mut jpeg = Vec::new();
    JpegEncoder::new_with_quality(&mut jpeg, 90)
        .encode_image(&img)
        .unwrap();

    let mut raf = vec![0u8; 0x60];
    raf[0..16].copy_from_slice(b"FUJIFILMCCD-RAW ");
    raf[0x54..0x58].copy_from_slice(&0x60u32.to_be_bytes());
    raf[0x58..0x5C].copy_from_slice(&(jpeg.len() as u32).to_be_bytes());
    raf.extend_from_slice(&jpeg);
    raf
}

#[test]
fn previews_psd_and_raw_across_reused_appcontainer_worker_frames() {
    let exe = Path::new(env!("CARGO_BIN_EXE_velofiles-raw-psd-preview"));
    let dir = tempfile::tempdir().unwrap();
    // Copy exe into temp dir so AppContainer ACL granting never touches Cargo's shared target dir.
    let sandbox_exe = dir.path().join("velofiles-raw-psd-preview.exe");
    fs::copy(exe, &sandbox_exe).unwrap();

    let psd_path = dir.path().join("ui_asset.psd");
    fs::write(&psd_path, build_minimal_psd_rgba()).unwrap();

    let raf_path = dir.path().join("fuji_shot.raf");
    fs::write(&raf_path, build_minimal_raf()).unwrap();

    let plugin_id = "test.official.raw-psd-preview";
    let timeout = Duration::from_secs(15);

    // Frame 1: PSD Quick Look preview -> expects `data:image/png;base64,...` preserving alpha!
    let psd_file = File::open(&psd_path).unwrap();
    let out1 = run_prepared(
        plugin_id,
        &sandbox_exe,
        WorkerKind::Preview,
        timeout,
        |target| {
            let handle = target.transfer(&psd_file).map_err(|e| e.to_string())?;
            let req = json!({
                "op": "preview",
                "previewerId": "photoshop",
                "path": format!("handle-{handle}.psd"),
                "extension": "psd"
            });
            Ok((req.to_string().into_bytes(), None))
        },
    )
    .unwrap();
    let resp1: Value = serde_json::from_slice(&out1).unwrap();
    assert_eq!(resp1["ok"], true);
    assert_eq!(resp1["kind"], "image");
    assert!(
        resp1["fileUrl"]
            .as_str()
            .unwrap_or("")
            .starts_with("data:image/png;base64,")
    );

    // Frame 2 (reusing the exact same AppContainer worker process!): Fujifilm RAF preview
    let raf_file = File::open(&raf_path).unwrap();
    let out2 = run_prepared(
        plugin_id,
        &sandbox_exe,
        WorkerKind::Preview,
        timeout,
        |target| {
            let handle = target.transfer(&raf_file).map_err(|e| e.to_string())?;
            let req = json!({
                "op": "preview",
                "previewerId": "camera-raw",
                "path": format!("handle-{handle}.raf"),
                "extension": "raf"
            });
            Ok((req.to_string().into_bytes(), None))
        },
    )
    .unwrap();
    let resp2: Value = serde_json::from_slice(&out2).unwrap();
    assert_eq!(resp2["ok"], true);
    assert_eq!(resp2["kind"], "image");
    assert!(
        resp2["fileUrl"]
            .as_str()
            .unwrap_or("")
            .starts_with("data:image/jpeg;base64,")
    );

    // Frame 3 (still reusing worker!): RAF thumbnail (`op: "thumbnail"`, `maxEdge: 128`)
    let raf_file_thumb = File::open(&raf_path).unwrap();
    let out3 = run_prepared(
        plugin_id,
        &sandbox_exe,
        WorkerKind::Preview,
        timeout,
        |target| {
            let handle = target
                .transfer(&raf_file_thumb)
                .map_err(|e| e.to_string())?;
            let req = json!({
                "op": "thumbnail",
                "previewerId": "camera-raw",
                "path": format!("handle-{handle}.raf"),
                "extension": "raf",
                "maxEdge": 128
            });
            Ok((req.to_string().into_bytes(), None))
        },
    )
    .unwrap();
    let resp3: Value = serde_json::from_slice(&out3).unwrap();
    assert_eq!(resp3["ok"], true);
    assert!(
        resp3["fileUrl"]
            .as_str()
            .unwrap_or("")
            .starts_with("data:image/jpeg;base64,")
    );

    stop(plugin_id);
}
