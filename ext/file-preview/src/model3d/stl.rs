use std::fs;
use std::path::Path;

use crate::model3d::{ParsedModel, RawTriangle, palette_color};

/// Parses both Binary and ASCII `.stl` files.
pub fn parse_stl(path: &Path) -> Result<ParsedModel, String> {
    let data = fs::read(path).map_err(|e| format!("Cannot read STL file: {e}"))?;
    if data.len() < 15 {
        return Err("STL file is too small or empty.".to_owned());
    }

    // Check binary STL signature by exact expected byte size: 84 + 50 * tri_count
    if data.len() >= 84 {
        let tri_count = u32::from_le_bytes([data[80], data[81], data[82], data[83]]) as usize;
        let expected_size = 84usize.saturating_add(tri_count.saturating_mul(50));
        if tri_count > 0 && expected_size == data.len() {
            return parse_binary_stl(&data, tri_count);
        }
    }

    // Try ASCII STL first if it starts with "solid"
    let prefix = std::str::from_utf8(&data[..data.len().min(256)]).unwrap_or("");
    if prefix.trim_start().starts_with("solid") {
        if let Ok(model) = parse_ascii_stl(&data) {
            return Ok(model);
        }
    }

    // Fallback to binary STL even if trailing padding bytes exist
    if data.len() >= 84 {
        let tri_count = u32::from_le_bytes([data[80], data[81], data[82], data[83]]) as usize;
        let available = (data.len() - 84) / 50;
        let count = tri_count.min(available);
        if count > 0 {
            return parse_binary_stl(&data, count);
        }
    }

    Err("Unrecognized or corrupt STL file.".to_owned())
}

fn read_f32_le(slice: &[u8]) -> f32 {
    f32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]])
}

fn parse_binary_stl(data: &[u8], tri_count: usize) -> Result<ParsedModel, String> {
    let default_col = palette_color(0);
    let mut triangles = Vec::with_capacity(tri_count);

    for i in 0..tri_count {
        let base = 84 + i * 50;
        if base + 50 > data.len() {
            break;
        }
        // Skip 12-byte stored normal (recomputed cleanly during normalization)
        let a = [
            read_f32_le(&data[base + 12..base + 16]),
            read_f32_le(&data[base + 16..base + 20]),
            read_f32_le(&data[base + 20..base + 24]),
        ];
        let b = [
            read_f32_le(&data[base + 24..base + 28]),
            read_f32_le(&data[base + 28..base + 32]),
            read_f32_le(&data[base + 32..base + 36]),
        ];
        let c = [
            read_f32_le(&data[base + 36..base + 40]),
            read_f32_le(&data[base + 40..base + 44]),
            read_f32_le(&data[base + 44..base + 48]),
        ];
        triangles.push(RawTriangle {
            a,
            b,
            c,
            color: default_col,
            has_explicit_color: false,
        });
    }

    Ok(ParsedModel {
        format: "STL",
        raw_vertex_count: (triangles.len() * 3) as u32,
        triangles,
        object_count: 1,
        z_up: true,
        unit: "mm".to_owned(),
        generator: String::new(),
        thumbnail_url: String::new(),
    })
}

fn parse_ascii_stl(data: &[u8]) -> Result<ParsedModel, String> {
    let text = std::str::from_utf8(data).map_err(|_| "Not valid UTF-8 ASCII STL".to_owned())?;
    let default_col = palette_color(0);
    let mut triangles = Vec::new();
    let mut verts: [[f32; 3]; 3] = [[0.0; 3]; 3];
    let mut v_idx = 0usize;

    for line in text.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("vertex") {
            let mut parts = rest.split_whitespace();
            let (Some(xs), Some(ys), Some(zs)) = (parts.next(), parts.next(), parts.next()) else {
                continue;
            };
            if let (Ok(x), Ok(y), Ok(z)) = (xs.parse::<f32>(), ys.parse::<f32>(), zs.parse::<f32>())
            {
                verts[v_idx] = [x, y, z];
                v_idx += 1;
                if v_idx == 3 {
                    triangles.push(RawTriangle {
                        a: verts[0],
                        b: verts[1],
                        c: verts[2],
                        color: default_col,
                        has_explicit_color: false,
                    });
                    v_idx = 0;
                }
            }
        }
    }

    if triangles.is_empty() {
        return Err("ASCII STL contained no triangles.".to_owned());
    }

    Ok(ParsedModel {
        format: "STL",
        raw_vertex_count: (triangles.len() * 3) as u32,
        triangles,
        object_count: 1,
        z_up: true,
        unit: "mm".to_owned(),
        generator: String::new(),
        thumbnail_url: String::new(),
    })
}
