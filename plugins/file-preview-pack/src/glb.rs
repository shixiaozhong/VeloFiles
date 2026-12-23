use std::path::Path;

use crate::{ParsedModel, RawTriangle, palette_color};

type Mat4 = [[f32; 4]; 4];

const IDENTITY4: Mat4 = [
    [1.0, 0.0, 0.0, 0.0],
    [0.0, 1.0, 0.0, 0.0],
    [0.0, 0.0, 1.0, 0.0],
    [0.0, 0.0, 0.0, 1.0],
];

fn mul_mat4(a: &Mat4, b: &Mat4) -> Mat4 {
    let mut out = [[0.0f32; 4]; 4];
    for col in 0..4 {
        for row in 0..4 {
            out[col][row] = a[0][row] * b[col][0]
                + a[1][row] * b[col][1]
                + a[2][row] * b[col][2]
                + a[3][row] * b[col][3];
        }
    }
    out
}

fn transform_point(m: &Mat4, p: [f32; 3]) -> [f32; 3] {
    [
        m[0][0] * p[0] + m[1][0] * p[1] + m[2][0] * p[2] + m[3][0],
        m[0][1] * p[0] + m[1][1] * p[1] + m[2][1] * p[2] + m[3][1],
        m[0][2] * p[0] + m[1][2] * p[1] + m[2][2] * p[2] + m[3][2],
    ]
}

/// Parses `.glb` and `.gltf` scenes (including node hierarchy transforms & base colors).
pub fn parse_gltf(path: &Path) -> Result<ParsedModel, String> {
    use std::io::Read;
    let gltf::Gltf {
        document: doc,
        mut blob,
    } = gltf::Gltf::from_reader(std::io::BufReader::new(
        crate::open_input(path).map_err(|e| e.to_string())?,
    ))
    .map_err(|e| format!("Cannot parse glTF/GLB file: {e}"))?;
    // Only geometry is consumed. Never load texture URIs, URLs or absolute paths.
    let mut buffers = Vec::new();
    for buffer in doc.buffers() {
        let data = match buffer.source() {
            gltf::buffer::Source::Uri(uri) if !uri.starts_with("data:") => {
                let mut bytes = Vec::new();
                let name = urlencoding::decode(uri).map_err(|e| e.to_string())?;
                crate::related(path, Path::new(name.as_ref()))
                    .and_then(|file| file.take(buffer.length() as u64).read_to_end(&mut bytes))
                    .map_err(|e| e.to_string())?;
                gltf::buffer::Data(bytes)
            }
            source => gltf::buffer::Data::from_source_and_blob(source, None, &mut blob)
                .map_err(|e| e.to_string())?,
        };
        if data.len() < buffer.length() {
            return Err("Truncated glTF buffer".into());
        }
        buffers.push(data);
    }

    let is_glb = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("glb"))
        .unwrap_or(true);

    let mut triangles = Vec::new();
    let mut raw_vertices = 0u32;
    let mut mesh_instances = 0u32;

    if let Some(scene) = doc.default_scene().or_else(|| doc.scenes().next()) {
        for node in scene.nodes() {
            visit_node(
                &node,
                &IDENTITY4,
                &buffers,
                &mut triangles,
                &mut raw_vertices,
                &mut mesh_instances,
            );
        }
    } else {
        for node in doc.nodes() {
            visit_node(
                &node,
                &IDENTITY4,
                &buffers,
                &mut triangles,
                &mut raw_vertices,
                &mut mesh_instances,
            );
        }
    }

    let generator = doc
        .as_json()
        .asset
        .generator
        .clone()
        .unwrap_or_default();

    Ok(ParsedModel {
        format: if is_glb { "GLB" } else { "glTF" },
        triangles,
        raw_vertex_count: raw_vertices,
        object_count: mesh_instances.max(1),
        z_up: false,
        unit: "m".to_owned(),
        generator,
        thumbnail_url: String::new(),
    })
}

fn visit_node(
    node: &gltf::Node,
    parent_mat: &Mat4,
    buffers: &[gltf::buffer::Data],
    out_tris: &mut Vec<RawTriangle>,
    raw_vertices: &mut u32,
    mesh_instances: &mut u32,
) {
    let local = node.transform().matrix();
    let world = mul_mat4(parent_mat, &local);

    if let Some(mesh) = node.mesh() {
        *mesh_instances = mesh_instances.saturating_add(1);
        for (prim_idx, prim) in mesh.primitives().enumerate() {
            if prim.mode() != gltf::mesh::Mode::Triangles {
                continue;
            }
            let reader = prim.reader(|buffer| Some(&buffers[buffer.index()]));
            let Some(pos_iter) = reader.read_positions() else {
                continue;
            };
            let positions: Vec<[f32; 3]> = pos_iter.collect();
            *raw_vertices = raw_vertices.saturating_add(positions.len() as u32);

            let pbr = prim.material().pbr_metallic_roughness().base_color_factor();
            let is_default_uncolored = (pbr[0] - 1.0).abs() < 1e-3
                && (pbr[1] - 1.0).abs() < 1e-3
                && (pbr[2] - 1.0).abs() < 1e-3
                && prim.material().index().is_none();
            let has_explicit_color = !is_default_uncolored;
            let color = if is_default_uncolored {
                palette_color((*mesh_instances as usize).saturating_add(prim_idx))
            } else {
                [pbr[0], pbr[1], pbr[2]]
            };

            if let Some(indices_reader) = reader.read_indices() {
                let indices: Vec<u32> = indices_reader.into_u32().collect();
                for tri in indices.chunks_exact(3) {
                    let (Some(&a), Some(&b), Some(&c)) = (
                        positions.get(tri[0] as usize),
                        positions.get(tri[1] as usize),
                        positions.get(tri[2] as usize),
                    ) else {
                        continue;
                    };
                    out_tris.push(RawTriangle {
                        a: transform_point(&world, a),
                        b: transform_point(&world, b),
                        c: transform_point(&world, c),
                        color,
                        has_explicit_color,
                    });
                }
            } else {
                for tri in positions.chunks_exact(3) {
                    out_tris.push(RawTriangle {
                        a: transform_point(&world, tri[0]),
                        b: transform_point(&world, tri[1]),
                        c: transform_point(&world, tri[2]),
                        color,
                        has_explicit_color,
                    });
                }
            }
        }
    }

    for child in node.children() {
        visit_node(
            &child,
            &world,
            buffers,
            out_tris,
            raw_vertices,
            mesh_instances,
        );
    }
}
