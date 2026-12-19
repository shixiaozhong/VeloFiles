//! Sidecar preview execution protocol for external binary plugins (e.g. `official.model3d-preview`).
//!
//! Spawns a sidecar executable with `CREATE_NO_WINDOW`, writes a JSON request to `stdin`,
//! and reads either a pure JSON preview response (`markdown`, `code`, `text`, `table`, `kv`,
//! `image`) or a 1-line JSON header + raw 12-byte-per-vertex `mesh3d` binary buffer from `stdout`,
//! registering the mesh directly into [`crate::model3d::store_cached_mesh`] with zero JS copy.

use std::io::{Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::Duration;

use serde::Deserialize;

use crate::model3d::{Model3dPreview, store_cached_mesh};
use crate::types::{FilePreviewResult, KeyValueItem, PreviewMode, TablePreview};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SidecarModel3dMeta {
    pub format: String,
    pub triangle_count: u32,
    pub vertex_count: u32,
    #[serde(default = "default_one")]
    pub object_count: u32,
    #[serde(default)]
    pub size_x: f64,
    #[serde(default)]
    pub size_y: f64,
    #[serde(default)]
    pub size_z: f64,
    #[serde(default)]
    pub height_yup: f64,
    #[serde(default = "default_one_f64")]
    pub quant_scale: f64,
    #[serde(default)]
    pub unit: String,
    #[serde(default)]
    pub generator: String,
    #[serde(default)]
    pub thumbnail_url: String,
    #[serde(default)]
    pub decimated: bool,
    pub rendered_triangles: u32,
    #[serde(default = "default_one_f64")]
    pub radius: f64,
}

fn default_one() -> u32 {
    1
}
fn default_one_f64() -> f64 {
    1.0
}

#[derive(Debug, Deserialize)]
struct SidecarKvRow {
    pub label: String,
    pub value: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SidecarHeader {
    #[serde(default = "default_true")]
    pub ok: bool,
    #[serde(default)]
    pub error: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub language: String,
    #[serde(default)]
    pub truncated: bool,
    #[serde(default)]
    pub file_url: String,
    #[serde(default)]
    pub headers: Vec<String>,
    #[serde(default)]
    pub rows: Vec<Vec<String>>,
    #[serde(default)]
    pub total_rows: u32,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub items: Vec<SidecarKvRow>,
    #[serde(default)]
    pub vertex_byte_len: usize,
    pub model: Option<SidecarModel3dMeta>,
}

fn default_true() -> bool {
    true
}

fn base_result(mode: PreviewMode, total_bytes: f64) -> FilePreviewResult {
    FilePreviewResult {
        mode,
        content: String::new(),
        truncated: false,
        total_bytes,
        line_count: 0,
        language: String::new(),
        file_url: String::new(),
        svg_width: 0,
        svg_height: 0,
        pdf_page_count: 0,
        child_count: 0,
        table: None,
        kv_title: String::new(),
        kv_items: None,
        model3d: None,
    }
}

/// Parses a raw `stdout` buffer emitted by a preview sidecar into a [`FilePreviewResult`].
pub fn parse_sidecar_stdout(raw: &[u8], total_bytes: f64) -> Result<FilePreviewResult, String> {
    if raw.is_empty() {
        return Err("Preview plugin returned empty output.".to_owned());
    }

    // Check if the first line is a mesh3d header followed by binary vertex bytes, or pure JSON.
    let first_nl = raw.iter().position(|&b| b == b'\n');
    let first_line = match first_nl {
        Some(pos) => &raw[..pos],
        None => raw,
    };
    let trimmed_first = first_line
        .strip_suffix(b"\r")
        .unwrap_or(first_line);

    let header: SidecarHeader = match serde_json::from_slice(trimmed_first) {
        Ok(h) => h,
        Err(_) => serde_json::from_slice(raw)
            .map_err(|e| format!("Invalid JSON response from preview plugin: {e}"))?,
    };

    if !header.ok {
        let msg = if header.error.trim().is_empty() {
            "Preview plugin reported an error.".to_owned()
        } else {
            header.error
        };
        return Err(msg);
    }

    match header.kind.as_str() {
        "mesh3d" => {
            let nl_pos = first_nl
                .ok_or_else(|| "mesh3d response is missing binary vertex stream.".to_owned())?;
            let bin_start = nl_pos + 1;
            let remaining = raw.len().saturating_sub(bin_start);
            if header.vertex_byte_len == 0 || header.vertex_byte_len % 36 != 0 {
                return Err(format!(
                    "Invalid mesh3d vertex buffer length ({} bytes).",
                    header.vertex_byte_len
                ));
            }
            if remaining < header.vertex_byte_len {
                return Err(format!(
                    "Truncated mesh3d vertex stream (expected {} bytes, got {}).",
                    header.vertex_byte_len, remaining
                ));
            }
            let meta = header
                .model
                .ok_or_else(|| "mesh3d response is missing model metadata.".to_owned())?;
            let vertex_bytes = raw[bin_start..bin_start + header.vertex_byte_len].to_vec();
            let vertex_count = (header.vertex_byte_len / 12) as u32;
            let mesh_id = store_cached_mesh(
                vertex_bytes,
                vertex_count,
                meta.radius.max(1e-3) as f32,
                meta.height_yup.max(0.0) as f32,
                meta.quant_scale.max(1e-4) as f32,
            );
            let mut res = base_result(PreviewMode::Model3d, total_bytes);
            res.file_url = meta.thumbnail_url.clone();
            res.model3d = Some(Model3dPreview {
                format: meta.format,
                triangle_count: meta.triangle_count,
                vertex_count: meta.vertex_count,
                object_count: meta.object_count.max(1),
                size_x: meta.size_x,
                size_y: meta.size_y,
                size_z: meta.size_z,
                height_yup: meta.height_yup,
                quant_scale: meta.quant_scale,
                unit: meta.unit,
                generator: meta.generator,
                thumbnail_url: meta.thumbnail_url,
                decimated: meta.decimated,
                rendered_triangles: meta.rendered_triangles,
                radius: meta.radius,
                mesh_id: mesh_id as f64,
            });
            Ok(res)
        }
        "markdown" => {
            let mut res = base_result(PreviewMode::Markdown, total_bytes);
            res.line_count = header.content.lines().count() as u32;
            res.content = header.content;
            res.truncated = header.truncated;
            res.language = "markdown".to_owned();
            Ok(res)
        }
        "code" => {
            let mut res = base_result(PreviewMode::Code, total_bytes);
            res.line_count = header.content.lines().count() as u32;
            res.content = header.content;
            res.truncated = header.truncated;
            res.language = header.language;
            Ok(res)
        }
        "text" => {
            let mut res = base_result(PreviewMode::Text, total_bytes);
            res.line_count = header.content.lines().count() as u32;
            res.content = header.content;
            res.truncated = header.truncated;
            Ok(res)
        }
        "image" => {
            let mut res = base_result(PreviewMode::Image, total_bytes);
            res.file_url = if header.file_url.starts_with("file://")
                || header.file_url.starts_with("data:")
            {
                header.file_url
            } else {
                crate::inspect::path_to_file_url(&header.file_url)
            };
            Ok(res)
        }
        "table" => {
            let total_rows = if header.total_rows > 0 {
                header.total_rows
            } else {
                header.rows.len() as u32
            };
            let mut res = base_result(PreviewMode::Table, total_bytes);
            res.truncated = header.truncated;
            res.table = Some(TablePreview {
                headers: header.headers,
                rows: header.rows,
                total_rows,
                truncated: header.truncated,
            });
            Ok(res)
        }
        "kv" => {
            let mut res = base_result(PreviewMode::KeyValue, total_bytes);
            res.kv_title = header.title;
            res.kv_items = Some(
                header
                    .items
                    .into_iter()
                    .map(|row| KeyValueItem {
                        label: row.label,
                        value: row.value,
                    })
                    .collect(),
            );
            Ok(res)
        }
        other => Err(format!("Unsupported plugin preview kind: “{other}”.")),
    }
}

/// Executes a preview sidecar binary with `request_json` on `stdin` and parses its response.
pub fn run_preview_sidecar(
    exe_path: &str,
    target_file_path: &str,
    request_json: &str,
    timeout_ms: u32,
) -> Result<FilePreviewResult, String> {
    let exe = Path::new(exe_path);
    if !exe.is_file() {
        return Err(format!("Plugin sidecar executable not found: “{exe_path}”."));
    }
    let total_bytes = std::fs::metadata(target_file_path)
        .map(|m| m.len() as f64)
        .unwrap_or(0.0);

    let mut cmd = Command::new(exe);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(parent) = exe.parent() {
        if parent.is_dir() {
            cmd.current_dir(parent);
        }
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start preview plugin “{}”: {e}", exe.display()))?;

    if let Some(mut stdin) = child.stdin.take() {
        let req_bytes = request_json.as_bytes().to_vec();
        let _ = stdin.write_all(&req_bytes);
        let _ = stdin.flush();
    }

    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Failed to capture sidecar stdout.".to_owned())?;
    let mut stderr = child.stderr.take();

    let (tx, rx) = std::sync::mpsc::sync_channel::<Result<Vec<u8>, String>>(1);
    std::thread::spawn(move || {
        let mut buf = Vec::with_capacity(64 * 1024);
        // Cap sidecar output at 64 MB so a runaway plugin cannot exhaust host RAM.
        let res = stdout
            .by_ref()
            .take(64 * 1024 * 1024)
            .read_to_end(&mut buf)
            .map(|_| buf)
            .map_err(|e| format!("Failed reading preview plugin output: {e}"));
        let _ = tx.send(res);
    });

    let wait_budget = Duration::from_millis((timeout_ms.clamp(500, 60_000)) as u64);
    let raw_out = match rx.recv_timeout(wait_budget) {
        Ok(res) => {
            let _ = child.wait();
            res?
        }
        Err(_) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!(
                "Preview plugin timed out after {} ms.",
                wait_budget.as_millis()
            ));
        }
    };

    if raw_out.is_empty() {
        let mut err_text = String::new();
        if let Some(mut se) = stderr.take() {
            let _ = se.by_ref().take(4096).read_to_string(&mut err_text);
        }
        let trimmed = err_text.trim();
        if !trimmed.is_empty() {
            return Err(format!("Preview plugin error: {trimmed}"));
        }
    }

    parse_sidecar_stdout(&raw_out, total_bytes)
}
