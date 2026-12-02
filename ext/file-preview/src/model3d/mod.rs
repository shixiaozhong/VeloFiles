mod glb;
mod obj;
mod simplify;
mod stl;

use std::path::Path;

use nsh_core::prelude::*;

pub use simplify::{SIMPLIFY_THRESHOLD, TARGET_TRIANGLES, simplify_mesh};

/// Metadata + compact binary geometry returned to the WebGL2 interactive 3D previewer.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct Model3dPreview {
    /// Source format label (`"STL"`, `"OBJ"`, `"3MF"`, `"GLB"`, `"glTF"`).
    pub format: String,
    /// Total triangle count in the source file.
    pub triangle_count: u32,
    /// Total vertex count in the source file.
    pub vertex_count: u32,
    /// Number of meshes / objects / build items.
    pub object_count: u32,
    /// Original bounding-box X dimension (in file units, typically mm for STL/3MF).
    pub size_x: f64,
    /// Original bounding-box Y dimension.
    pub size_y: f64,
    /// Original bounding-box Z dimension.
    pub size_z: f64,
    /// Normalized Y-up vertical height (used by camera to center the model).
    pub height_yup: f64,
    /// Maximum half-extent used to dequantize `i16` normalized positions in the vertex shader.
    pub quant_scale: f64,
    /// Unit label (`"mm"`, `"m"`, `"units"`).
    pub unit: String,
    /// Optional generator/slicer application metadata (e.g. `"OrcaSlicer"` from 3MF).
    pub generator: String,
    /// Optional `file:///` URL of an embedded thumbnail (e.g. from `.3mf`).
    pub thumbnail_url: String,
    /// Whether triangle count exceeded `MAX_PREVIEW_TRIANGLES`.
    pub decimated: bool,
    /// Number of triangles actually packed into `mesh_base64`.
    pub rendered_triangles: u32,
    /// Bounding sphere radius of the centered, Y-up normalized mesh (for camera framing).
    pub radius: f64,
    /// Base64-encoded compact 12-byte-per-vertex binary stream:
    /// `[ix: i16, iy: i16, iz: i16, pad: i16, r: u8, g: u8, b: u8, a: u8]` (3 vertices/triangle).
    /// Positions are centered around `(0, height_yup/2, 0)` and normalized by `quant_scale`.
    pub mesh_base64: String,
}

/// Internal raw triangle accumulated by format parsers before normalization & packing.
#[derive(Debug, Clone, Copy)]
pub struct RawTriangle {
    pub a: [f32; 3],
    pub b: [f32; 3],
    pub c: [f32; 3],
    pub color: [f32; 3],
}

/// Intermediate output from each format parser.
pub struct ParsedModel {
    pub format: &'static str,
    pub triangles: Vec<RawTriangle>,
    pub raw_vertex_count: u32,
    pub object_count: u32,
    pub z_up: bool,
    pub unit: String,
    pub generator: String,
    pub thumbnail_url: String,
}

/// Pleasant distinct palette used for multi-object meshes without explicit colors.
pub const DEFAULT_PALETTE: &[[f32; 3]] = &[
    [0.29, 0.56, 0.89], // crisp studio blue
    [0.91, 0.55, 0.24], // warm amber
    [0.24, 0.72, 0.56], // mint teal
    [0.64, 0.45, 0.88], // soft violet
    [0.86, 0.36, 0.44], // coral rose
    [0.52, 0.68, 0.30], // olive green
];

pub fn palette_color(index: usize) -> [f32; 3] {
    DEFAULT_PALETTE[index % DEFAULT_PALETTE.len()]
}

/// Returns `true` when `ext` (lowercase, without leading dot) is a supported 3D geometry format.
pub fn is_supported_3d_ext(ext: &str) -> bool {
    matches!(ext, "stl" | "obj" | "glb" | "gltf")
}

/// Parses a 3D model file and returns normalized geometry + metadata for WebGL2 preview.
pub fn inspect_3d(path: &Path, ext: &str) -> Result<Model3dPreview, String> {
    let parsed = match ext {
        "stl" => stl::parse_stl(path)?,
        "obj" => obj::parse_obj(path)?,
        "glb" | "gltf" => glb::parse_gltf(path)?,
        _ => return Err(format!("Unsupported 3D format: .{ext}")),
    };
    finalize_model(parsed)
}

fn quantize_i16(v: f32, inv_scale: f32) -> i16 {
    let clamped = (v * inv_scale).clamp(-1.0, 1.0);
    (clamped * 32767.0).round() as i16
}

fn to_u8_color(c: f32) -> u8 {
    (c.clamp(0.0, 1.0) * 255.0).round() as u8
}

fn finalize_model(parsed: ParsedModel) -> Result<Model3dPreview, String> {
    if parsed.triangles.is_empty() {
        return Err("3D model contains no geometry.".to_owned());
    }

    let total_tris = parsed.triangles.len();

    // 1. Original bounding box in source coordinates for exact dimension readout
    let mut raw_min = [f32::INFINITY; 3];
    let mut raw_max = [f32::NEG_INFINITY; 3];
    for tri in &parsed.triangles {
        for p in [tri.a, tri.b, tri.c] {
            for k in 0..3 {
                if p[k].is_finite() {
                    raw_min[k] = raw_min[k].min(p[k]);
                    raw_max[k] = raw_max[k].max(p[k]);
                }
            }
        }
    }
    let size_x = ((raw_max[0] - raw_min[0]).max(0.0)) as f64;
    let size_y = ((raw_max[1] - raw_min[1]).max(0.0)) as f64;
    let size_z = ((raw_max[2] - raw_min[2]).max(0.0)) as f64;

    // 2. Convert to Y-up coordinates & compute bounds so model sits cleanly on y = 0
    let to_yup = |p: [f32; 3]| -> [f32; 3] {
        if parsed.z_up {
            [p[0], p[2], -p[1]]
        } else {
            p
        }
    };

    let mut min_y = [f32::INFINITY; 3];
    let mut max_y = [f32::NEG_INFINITY; 3];
    for tri in &parsed.triangles {
        for raw_p in [tri.a, tri.b, tri.c] {
            let p = to_yup(raw_p);
            for k in 0..3 {
                if p[k].is_finite() {
                    min_y[k] = min_y[k].min(p[k]);
                    max_y[k] = max_y[k].max(p[k]);
                }
            }
        }
    }

    let cx = (min_y[0] + max_y[0]) * 0.5;
    let cy = (min_y[1] + max_y[1]) * 0.5;
    let cz = (min_y[2] + max_y[2]) * 0.5;
    let dx = (max_y[0] - min_y[0]).max(0.0);
    let dy = (max_y[1] - min_y[1]).max(0.0);
    let dz = (max_y[2] - min_y[2]).max(0.0);
    let radius = ((dx * dx + dy * dy + dz * dz).sqrt() * 0.5).max(1e-3) as f64;
    let quant_scale = (dx.max(dy).max(dz) * 0.5).max(1e-4);
    let inv_scale = 1.0 / quant_scale;

    // 3. Apply watertight vertex-clustering simplification for ultra-high-poly meshes (> 400k tris)
    let decimated = total_tris > SIMPLIFY_THRESHOLD;
    let simplified_holder;
    let render_tris: &[RawTriangle] = if decimated {
        simplified_holder = simplify_mesh(&parsed.triangles, raw_min, raw_max, TARGET_TRIANGLES);
        &simplified_holder
    } else {
        &parsed.triangles
    };

    // Compact 12 bytes/vertex * 3 vertices = 36 bytes/triangle
    let mut bytes = Vec::with_capacity(render_tris.len() * 36);
    let mut packed = 0u32;

    for tri in render_tris {
        let a = to_yup(tri.a);
        let b = to_yup(tri.b);
        let c = to_yup(tri.c);
        if !(a[0].is_finite() && b[0].is_finite() && c[0].is_finite()) {
            continue;
        }
        let rgba = [
            to_u8_color(tri.color[0]),
            to_u8_color(tri.color[1]),
            to_u8_color(tri.color[2]),
            255u8,
        ];

        for v in [a, b, c] {
            let ix = quantize_i16(v[0] - cx, inv_scale);
            let iy = quantize_i16(v[1] - cy, inv_scale);
            let iz = quantize_i16(v[2] - cz, inv_scale);
            bytes.extend_from_slice(&ix.to_le_bytes());
            bytes.extend_from_slice(&iy.to_le_bytes());
            bytes.extend_from_slice(&iz.to_le_bytes());
            bytes.extend_from_slice(&0i16.to_le_bytes());
            bytes.extend_from_slice(&rgba);
        }
        packed += 1;
    }

    Ok(Model3dPreview {
        format: parsed.format.to_owned(),
        triangle_count: total_tris as u32,
        vertex_count: if parsed.raw_vertex_count > 0 {
            parsed.raw_vertex_count
        } else {
            (total_tris * 3) as u32
        },
        object_count: parsed.object_count.max(1),
        size_x,
        size_y,
        size_z,
        height_yup: dy as f64,
        quant_scale: quant_scale as f64,
        unit: parsed.unit,
        generator: parsed.generator,
        thumbnail_url: parsed.thumbnail_url,
        decimated,
        rendered_triangles: packed,
        radius,
        mesh_base64: encode_base64(&bytes),
    })
}

/// Zero-dependency RFC-4648 base64 encoder.
pub fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((n >> 6) & 63) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(n & 63) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}
