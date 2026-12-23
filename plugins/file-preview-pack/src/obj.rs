use std::path::Path;

use crate::{ParsedModel, RawTriangle, palette_color};

/// Parses Wavefront `.obj` (and optional sibling `.mtl` diffuse colors) via `tobj`.
pub fn parse_obj(path: &Path) -> Result<ParsedModel, String> {
    let load_opts = tobj::LoadOptions {
        triangulate: true,
        single_index: true,
        ..Default::default()
    };
    let input = crate::open_input(path).map_err(|e| e.to_string())?;
    let (models, materials_res) = tobj::load_obj_buf(
        &mut std::io::BufReader::new(input),
        &load_opts,
        |name| {
            let file = crate::related(path, name).map_err(|_| tobj::LoadError::OpenFileFailed)?;
            tobj::load_mtl_buf(&mut std::io::BufReader::new(file))
        },
    )
    .map_err(|e| format!("Cannot parse OBJ file: {e}"))?;
    let materials = materials_res.unwrap_or_default();

    let mut triangles = Vec::new();
    let mut raw_vertices = 0u32;

    for (obj_idx, model) in models.iter().enumerate() {
        let mesh = &model.mesh;
        raw_vertices = raw_vertices.saturating_add((mesh.positions.len() / 3) as u32);

        let explicit_color = mesh
            .material_id
            .and_then(|id| materials.get(id))
            .and_then(|m| m.diffuse);
        let has_explicit_color = explicit_color.is_some();
        let color = explicit_color.unwrap_or_else(|| palette_color(obj_idx));

        for tri in mesh.indices.chunks_exact(3) {
            let i0 = tri[0] as usize * 3;
            let i1 = tri[1] as usize * 3;
            let i2 = tri[2] as usize * 3;
            if i0 + 2 >= mesh.positions.len()
                || i1 + 2 >= mesh.positions.len()
                || i2 + 2 >= mesh.positions.len()
            {
                continue;
            }
            triangles.push(RawTriangle {
                a: [
                    mesh.positions[i0],
                    mesh.positions[i0 + 1],
                    mesh.positions[i0 + 2],
                ],
                b: [
                    mesh.positions[i1],
                    mesh.positions[i1 + 1],
                    mesh.positions[i1 + 2],
                ],
                c: [
                    mesh.positions[i2],
                    mesh.positions[i2 + 1],
                    mesh.positions[i2 + 2],
                ],
                color,
                has_explicit_color,
            });
        }
    }

    Ok(ParsedModel {
        format: "OBJ",
        triangles,
        raw_vertex_count: raw_vertices,
        object_count: models.len().max(1) as u32,
        z_up: false,
        unit: "units".to_owned(),
        generator: String::new(),
        thumbnail_url: String::new(),
    })
}
