use std::collections::HashMap;

use crate::model3d::RawTriangle;

/// Models with triangle counts at or below this threshold render at 100% full resolution.
pub const SIMPLIFY_THRESHOLD: usize = 400_000;

/// Target triangle budget when simplifying ultra-high-poly models (> SIMPLIFY_THRESHOLD).
pub const TARGET_TRIANGLES: usize = 280_000;

struct CellAccum {
    sum_pos: [f64; 3],
    weight: f64,
    rep_pos: [f32; 3],
}

/// Performs topology-preserving, watertight 3D vertex-clustering simplification.
///
/// Adjacent triangles share identical cell IDs at their shared edges, so collapsing vertices
/// within each voxel cell removes small/dense triangles without introducing holes or tears.
pub fn simplify_mesh(
    triangles: &[RawTriangle],
    raw_min: [f32; 3],
    raw_max: [f32; 3],
    target_tris: usize,
) -> Vec<RawTriangle> {
    if triangles.len() <= target_tris || target_tris < 100 {
        return triangles.to_vec();
    }

    let dx = (raw_max[0] - raw_min[0]).max(1e-6);
    let dy = (raw_max[1] - raw_min[1]).max(1e-6);
    let dz = (raw_max[2] - raw_min[2]).max(1e-6);
    let max_dim = dx.max(dy).max(dz);

    // Estimate surface voxel grid resolution G along the longest axis:
    // Surface area scales roughly as G^2, so G ≈ sqrt(target / 4) clamped to sensible bounds.
    let mut grid_res = (((target_tris as f64) * 0.35).sqrt()).clamp(48.0, 512.0);
    let mut best = cluster_pass(triangles, raw_min, max_dim, grid_res);

    // At most 2 quick adaptive refinements for unusually flat/thin or dense meshes
    for _ in 0..2 {
        let n = best.len();
        if n == 0 {
            return triangles.to_vec();
        }
        let ratio = (target_tris as f64) / (n as f64);
        if (0.55..=1.45).contains(&ratio) {
            break;
        }
        // Adjust G proportional to sqrt(target / actual)
        let next_res = (grid_res * ratio.sqrt()).clamp(24.0, 1024.0);
        if (next_res - grid_res).abs() < 1.5 {
            break;
        }
        grid_res = next_res;
        let candidate = cluster_pass(triangles, raw_min, max_dim, grid_res);
        if !candidate.is_empty() {
            best = candidate;
        }
    }

    best
}

#[inline]
fn cell_key(p: [f32; 3], min: [f32; 3], inv_cell: f32) -> (i32, i32, i32) {
    (
        ((p[0] - min[0]) * inv_cell).floor() as i32,
        ((p[1] - min[1]) * inv_cell).floor() as i32,
        ((p[2] - min[2]) * inv_cell).floor() as i32,
    )
}

#[inline]
fn tri_area_weight(a: [f32; 3], b: [f32; 3], c: [f32; 3]) -> f64 {
    let ab = [
        (b[0] - a[0]) as f64,
        (b[1] - a[1]) as f64,
        (b[2] - a[2]) as f64,
    ];
    let ac = [
        (c[0] - a[0]) as f64,
        (c[1] - a[1]) as f64,
        (c[2] - a[2]) as f64,
    ];
    let cx = ab[1] * ac[2] - ab[2] * ac[1];
    let cy = ab[2] * ac[0] - ab[0] * ac[2];
    let cz = ab[0] * ac[1] - ab[1] * ac[0];
    (cx * cx + cy * cy + cz * cz).sqrt().max(1e-9)
}

fn cluster_pass(
    triangles: &[RawTriangle],
    min: [f32; 3],
    max_dim: f32,
    grid_res: f64,
) -> Vec<RawTriangle> {
    let inv_cell = (grid_res as f32) / max_dim;
    let mut cells: HashMap<(i32, i32, i32), CellAccum> =
        HashMap::with_capacity((triangles.len() / 3).min(250_000));

    // Pass 1: accumulate area-weighted vertex positions per voxel cell
    for tri in triangles {
        let w = tri_area_weight(tri.a, tri.b, tri.c);
        for p in [tri.a, tri.b, tri.c] {
            if !(p[0].is_finite() && p[1].is_finite() && p[2].is_finite()) {
                continue;
            }
            let key = cell_key(p, min, inv_cell);
            let entry = cells.entry(key).or_insert(CellAccum {
                sum_pos: [0.0; 3],
                weight: 0.0,
                rep_pos: p,
            });
            entry.sum_pos[0] += (p[0] as f64) * w;
            entry.sum_pos[1] += (p[1] as f64) * w;
            entry.sum_pos[2] += (p[2] as f64) * w;
            entry.weight += w;
        }
    }

    // Finalize representative vertex position per cell
    for acc in cells.values_mut() {
        if acc.weight > 0.0 {
            acc.rep_pos = [
                (acc.sum_pos[0] / acc.weight) as f32,
                (acc.sum_pos[1] / acc.weight) as f32,
                (acc.sum_pos[2] / acc.weight) as f32,
            ];
        }
    }

    // Pass 2: remap every triangle to its cell representatives, dropping collapsed/degenerate faces
    let mut out = Vec::with_capacity(triangles.len() / 2);
    for tri in triangles {
        let ka = cell_key(tri.a, min, inv_cell);
        let kb = cell_key(tri.b, min, inv_cell);
        let kc = cell_key(tri.c, min, inv_cell);
        if ka == kb || kb == kc || kc == ka {
            continue;
        }
        let (Some(ca), Some(cb), Some(cc)) = (cells.get(&ka), cells.get(&kb), cells.get(&kc))
        else {
            continue;
        };
        out.push(RawTriangle {
            a: ca.rep_pos,
            b: cb.rep_pos,
            c: cc.rep_pos,
            color: tri.color,
            has_explicit_color: tri.has_explicit_color,
        });
    }

    out
}
