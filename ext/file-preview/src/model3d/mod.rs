mod glb;
mod gpu;
mod obj;
mod simplify;
mod stl;

use std::collections::VecDeque;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use nsh_core::prelude::*;

pub use gpu::Model3dGpuRenderer;
pub use simplify::{SIMPLIFY_THRESHOLD, TARGET_TRIANGLES, simplify_mesh};

const MESH_CACHE_CAPACITY: usize = 8;

/// Zero-copy packed geometry kept in-process for [`Model3dGpuRenderer`].
pub struct CachedMesh3d {
    pub id: u64,
    /// Compact 12-byte-per-vertex binary stream:
    /// `[ix: i16, iy: i16, iz: i16, pad: i16, r: u8, g: u8, b: u8, a: u8]` (3 vertices/triangle).
    pub vertex_bytes: Vec<u8>,
    pub vertex_count: u32,
    pub radius: f32,
    pub height_yup: f32,
    pub quant_scale: f32,
}

static NEXT_MESH_ID: AtomicU64 = AtomicU64::new(1);
static MESH_CACHE: OnceLock<Mutex<VecDeque<Arc<CachedMesh3d>>>> = OnceLock::new();

fn mesh_cache() -> &'static Mutex<VecDeque<Arc<CachedMesh3d>>> {
    MESH_CACHE.get_or_init(|| Mutex::new(VecDeque::with_capacity(MESH_CACHE_CAPACITY)))
}

fn store_cached_mesh(
    vertex_bytes: Vec<u8>,
    vertex_count: u32,
    radius: f32,
    height_yup: f32,
    quant_scale: f32,
) -> u64 {
    let id = NEXT_MESH_ID.fetch_add(1, Ordering::Relaxed);
    let entry = Arc::new(CachedMesh3d {
        id,
        vertex_bytes,
        vertex_count,
        radius,
        height_yup,
        quant_scale,
    });
    if let Ok(mut guard) = mesh_cache().lock() {
        guard.push_back(entry);
        while guard.len() > MESH_CACHE_CAPACITY {
            guard.pop_front();
        }
    }
    id
}

/// Looks up a previously parsed 3D mesh by handle ID for the native `wgpu` renderer.
pub fn get_cached_mesh(id: u64) -> Option<Arc<CachedMesh3d>> {
    let guard = mesh_cache().lock().ok()?;
    guard.iter().rev().find(|m| m.id == id).cloned()
}

/// Metadata + in-process mesh handle returned to the native `nsh-gpu` 3D previewer.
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
    /// Whether triangle count exceeded `SIMPLIFY_THRESHOLD`.
    pub decimated: bool,
    /// Number of triangles actually packed into the cached GPU mesh.
    pub rendered_triangles: u32,
    /// Bounding sphere radius of the centered, Y-up normalized mesh (for camera framing).
    pub radius: f64,
    /// In-process handle pointing to the packed vertex buffer in Rust's GPU mesh cache.
    pub mesh_id: f64,
}

/// Internal raw triangle accumulated by format parsers before normalization & packing.
#[derive(Debug, Clone, Copy)]
pub struct RawTriangle {
    pub a: [f32; 3],
    pub b: [f32; 3],
    pub c: [f32; 3],
    pub color: [f32; 3],
    /// `true` when `color` comes from an explicit material (e.g. `.mtl` diffuse or glTF PBR
    /// baseColorFactor); `false` for uncolored geometry that should inherit the viewport's
    /// user-selected default model color.
    pub has_explicit_color: bool,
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

/// Parses a 3D model file and returns normalized geometry + metadata for native 3D preview.
///
/// `max_tris` controls high-poly mesh simplification:
/// - `None` uses the default balanced threshold (`SIMPLIFY_THRESHOLD` -> `TARGET_TRIANGLES`).
/// - `Some(0)` disables simplification and preserves the original full-resolution mesh.
/// - `Some(target)` simplifies models exceeding ~1.33x `target` down to `target` triangles.
pub fn inspect_3d(path: &Path, ext: &str, max_tris: Option<u32>) -> Result<Model3dPreview, String> {
    let parsed = match ext {
        "stl" => stl::parse_stl(path)?,
        "obj" => obj::parse_obj(path)?,
        "glb" | "gltf" => glb::parse_gltf(path)?,
        _ => return Err(format!("Unsupported 3D format: .{ext}")),
    };
    finalize_model(parsed, max_tris)
}

fn quantize_i16(v: f32, inv_scale: f32) -> i16 {
    let clamped = (v * inv_scale).clamp(-1.0, 1.0);
    (clamped * 32767.0).round() as i16
}

fn to_u8_color(c: f32) -> u8 {
    (c.clamp(0.0, 1.0) * 255.0).round() as u8
}

fn finalize_model(parsed: ParsedModel, max_tris: Option<u32>) -> Result<Model3dPreview, String> {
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

    // 3. Apply watertight vertex-clustering simplification according to detail budget
    let (decimated, target_tris) = match max_tris {
        Some(0) => (false, 0usize),
        Some(t) => {
            let target = (t as usize).max(100);
            let threshold = if target == TARGET_TRIANGLES {
                SIMPLIFY_THRESHOLD
            } else {
                target.saturating_add(target / 3)
            };
            (total_tris > threshold, target)
        }
        None => (total_tris > SIMPLIFY_THRESHOLD, TARGET_TRIANGLES),
    };
    let simplified_holder;
    let render_tris: &[RawTriangle] = if decimated {
        simplified_holder = simplify_mesh(&parsed.triangles, raw_min, raw_max, target_tris);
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
            if tri.has_explicit_color { 255u8 } else { 0u8 },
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

    let mesh_id = store_cached_mesh(
        bytes,
        packed.saturating_mul(3),
        radius as f32,
        dy,
        quant_scale,
    );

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
        mesh_id: mesh_id as f64,
    })
}

#[cfg(test)]
mod gpu_tests {
    use super::gpu::{
        build_grid_vertices, default_color_rgb, look_at_rh, mul_mat4, orthographic_rh_zo,
        perspective_rh_zo,
    };
    use super::{Model3dGpuRenderer, get_cached_mesh, store_cached_mesh};
    use nsh_core::JsonValue;
    use nsh_gpu::GpuRenderer;

    #[test]
    fn perspective_maps_near_to_zero_and_far_to_one() {
        let near = 0.5_f32;
        let far = 100.0_f32;
        let p = perspective_rh_zo(45.0_f32.to_radians(), 16.0 / 9.0, near, far);
        let project_z = |z: f32| -> f32 {
            let zc = p[10] * z + p[14];
            let wc = p[11] * z + p[15];
            zc / wc
        };
        assert!((project_z(-near) - 0.0).abs() < 1e-5);
        assert!((project_z(-far) - 1.0).abs() < 1e-5);
    }

    #[test]
    fn orthographic_maps_near_to_zero_and_far_to_one() {
        let near = -200.0_f32;
        let far = 800.0_f32;
        let p = orthographic_rh_zo(-50.0, 50.0, -50.0, 50.0, near, far);
        let project_z = |z: f32| -> f32 {
            let zc = p[10] * z + p[14];
            let wc = p[11] * z + p[15];
            zc / wc
        };
        assert!((project_z(-near) - 0.0).abs() < 1e-5);
        assert!((project_z(-far) - 1.0).abs() < 1e-5);
        let mid = project_z(-100.0);
        assert!(mid > 0.0 && mid < 1.0, "expected 0 < mid < 1, got {mid}");
    }

    #[test]
    fn default_color_presets_map_distinct_rgb() {
        let blue = default_color_rgb("blue");
        let clay = default_color_rgb("clay");
        let amber = default_color_rgb("amber");
        let teal = default_color_rgb("teal");
        let silver = default_color_rgb("silver");
        assert_eq!(default_color_rgb("unknown"), blue);
        assert_ne!(blue, clay);
        assert_ne!(clay, amber);
        assert_ne!(amber, teal);
        assert_ne!(teal, silver);
    }

    #[test]
    fn look_at_places_origin_in_front_of_camera() {
        let v = look_at_rh([0.0, 0.0, 10.0], [0.0, 0.0, 0.0], [0.0, 1.0, 0.0]);
        let p = perspective_rh_zo(42.0_f32.to_radians(), 1.0, 0.1, 100.0);
        let mvp = mul_mat4(p, v);
        // Origin (0,0,0,1) transforms to col 3: (mvp[12], mvp[13], mvp[14], mvp[15])
        let ndc_z = mvp[14] / mvp[15];
        assert!(ndc_z > 0.0 && ndc_z < 1.0, "expected 0 < ndc_z < 1, got {ndc_z}");
    }

    #[test]
    fn grid_vertices_are_finite_and_non_empty() {
        let verts = build_grid_vertices(50.0, true);
        assert!(!verts.is_empty());
        assert_eq!(verts.len() % 12, 0);
        assert!(verts.iter().all(|v| v.is_finite()));
    }

    #[test]
    fn cache_stores_and_retrieves_mesh_and_renderer_accepts_props() {
        let id = store_cached_mesh(vec![0u8; 36], 3, 10.0, 5.0, 5.0);
        let cached = get_cached_mesh(id).expect("cached mesh");
        assert_eq!(cached.vertex_count, 3);
        assert_eq!(cached.vertex_bytes.len(), 36);

        let mut r = Model3dGpuRenderer::new();
        r.set_prop("meshId", Some(&JsonValue::from(id)));
        r.set_prop("yaw", Some(&JsonValue::from(1.25)));
        r.set_prop("pitch", Some(&JsonValue::from(0.5)));
        r.set_prop("dist", Some(&JsonValue::from(80.0)));
        r.set_prop("wireframe", Some(&JsonValue::from(true)));
        r.set_prop("grid", Some(&JsonValue::from(false)));
        r.set_prop("dark", Some(&JsonValue::from(true)));
        r.set_prop("ortho", Some(&JsonValue::from(true)));
        r.set_prop("color", Some(&JsonValue::from("clay")));
    }
}
