//! Host-side `nsh-gpu` 3D mesh cache & renderer (`"velofiles/mesh-v1"`).
//!
//! 3D format parsers (`.stl`, `.obj`, `.glb`, `.gltf`) live in optional
//! preview workers so the core binary stays lean;
//! sidecar plugins stream 12-byte quantized vertices into [`store_cached_mesh`].

mod gpu;

use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use nsh_core::prelude::*;

pub use gpu::Model3dGpuRenderer;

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

/// Registers a packed 12-byte-per-vertex 3D mesh buffer in the host GPU cache and returns its handle.
pub fn store_cached_mesh(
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

/// Looks up a previously cached 3D mesh by handle ID for the native `wgpu` renderer.
pub fn get_cached_mesh(id: u64) -> Option<Arc<CachedMesh3d>> {
    let guard = mesh_cache().lock().ok()?;
    guard.iter().rev().find(|m| m.id == id).cloned()
}

/// Drops all cached in-process 3D mesh buffers (e.g. when preview plugins are disabled).
pub fn clear_cached_meshes() {
    if let Ok(mut guard) = mesh_cache().lock() {
        guard.clear();
    }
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
    /// Whether triangle count exceeded simplification threshold.
    pub decimated: bool,
    /// Number of triangles actually packed into the cached GPU mesh.
    pub rendered_triangles: u32,
    /// Bounding sphere radius of the centered, Y-up normalized mesh (for camera framing).
    pub radius: f64,
    /// In-process handle pointing to the packed vertex buffer in Rust's GPU mesh cache.
    pub mesh_id: f64,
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
        let ndc_z = mvp[14] / mvp[15];
        assert!(
            ndc_z > 0.0 && ndc_z < 1.0,
            "expected 0 < ndc_z < 1, got {ndc_z}"
        );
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
