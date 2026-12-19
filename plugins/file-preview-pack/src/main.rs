//! Official VeloFiles Sidecar Plugin: `official.file-preview-pack`.
//!
//! Expandable native preview pack supporting:
//! - Interactive 3D meshes (`.stl`, `.obj`, `.glb`, `.gltf`, `.3mf`)
//! - Spreadsheets & structured tables (`.xlsx`, `.csv`, `.tsv`, `.jsonl`, `.ndjson`)
//! - Word documents (`.docx`)

mod docx;
mod glb;
mod obj;
mod simplify;
mod stl;
mod tabular;
mod threemf;

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;

use serde::{Deserialize, Serialize};
use simplify::{SIMPLIFY_THRESHOLD, TARGET_TRIANGLES, simplify_mesh};

/// Internal raw triangle accumulated by format parsers before normalization & packing.
#[derive(Debug, Clone, Copy)]
pub struct RawTriangle {
    pub a: [f32; 3],
    pub b: [f32; 3],
    pub c: [f32; 3],
    pub color: [f32; 3],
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

pub const DEFAULT_PALETTE: &[[f32; 3]] = &[
    [0.29, 0.56, 0.89],
    [0.91, 0.55, 0.24],
    [0.24, 0.72, 0.56],
    [0.64, 0.45, 0.88],
    [0.86, 0.36, 0.44],
    [0.52, 0.68, 0.30],
];

pub fn palette_color(index: usize) -> [f32; 3] {
    DEFAULT_PALETTE[index % DEFAULT_PALETTE.len()]
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PreviewRequest {
    #[serde(default)]
    op: String,
    path: String,
    #[serde(default)]
    extension: String,
    max_tris: Option<u32>,
    #[serde(default)]
    settings: HashMap<String, serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Model3dMetadata {
    pub format: String,
    pub triangle_count: u32,
    pub vertex_count: u32,
    pub object_count: u32,
    pub size_x: f64,
    pub size_y: f64,
    pub size_z: f64,
    pub height_yup: f64,
    pub quant_scale: f64,
    pub unit: String,
    pub generator: String,
    pub thumbnail_url: String,
    pub decimated: bool,
    pub rendered_triangles: u32,
    pub radius: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SuccessHeader {
    ok: bool,
    kind: &'static str,
    vertex_byte_len: usize,
    model: Model3dMetadata,
}

#[derive(Debug, Serialize)]
struct ErrorHeader {
    ok: bool,
    error: String,
}

fn detail_max_tris_from_settings(settings: &HashMap<String, serde_json::Value>) -> Option<u32> {
    let val = settings.get("detail")?.as_str()?;
    match val {
        "fast" => Some(150_000),
        "balanced" => Some(280_000),
        "high" => Some(600_000),
        "original" => Some(0),
        _ => None,
    }
}

fn quantize_i16(v: f32, inv_scale: f32) -> i16 {
    let clamped = (v * inv_scale).clamp(-1.0, 1.0);
    (clamped * 32767.0).round() as i16
}

fn to_u8_color(c: f32) -> u8 {
    (c.clamp(0.0, 1.0) * 255.0).round() as u8
}

pub fn inspect_and_pack_3d(
    path: &Path,
    ext_override: &str,
    max_tris: Option<u32>,
) -> Result<(Model3dMetadata, Vec<u8>), String> {
    let ext = if !ext_override.trim().is_empty() {
        ext_override.trim().trim_start_matches('.').to_ascii_lowercase()
    } else {
        path.extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_default()
    };

    let parsed = match ext.as_str() {
        "stl" => stl::parse_stl(path)?,
        "obj" => obj::parse_obj(path)?,
        "glb" | "gltf" => glb::parse_gltf(path)?,
        "3mf" => threemf::parse_3mf(path)?,
        _ => return Err(format!("Unsupported 3D format: .{ext}")),
    };
    finalize_model(parsed, max_tris)
}

fn finalize_model(
    parsed: ParsedModel,
    max_tris: Option<u32>,
) -> Result<(Model3dMetadata, Vec<u8>), String> {
    if parsed.triangles.is_empty() {
        return Err("3D model contains no geometry.".to_owned());
    }

    let total_tris = parsed.triangles.len();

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

    let meta = Model3dMetadata {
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
    };
    Ok((meta, bytes))
}

fn max_table_rows_from_settings(settings: &HashMap<String, serde_json::Value>) -> usize {
    if let Some(v) = settings.get("maxTableRows") {
        if let Some(n) = v.as_u64() {
            return (n as usize).clamp(20, 2000);
        }
        if let Some(s) = v.as_str() {
            if let Ok(n) = s.trim().parse::<usize>() {
                return n.clamp(20, 2000);
            }
        }
    }
    250
}

fn normalized_extension(path: &Path, ext_override: &str) -> String {
    if !ext_override.trim().is_empty() {
        ext_override.trim().trim_start_matches('.').to_ascii_lowercase()
    } else {
        path.extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_default()
    }
}

fn run() -> Result<(), String> {
    let mut input = String::new();
    std::io::stdin()
        .read_to_string(&mut input)
        .map_err(|e| format!("Failed to read stdin request: {e}"))?;
    let req: PreviewRequest =
        serde_json::from_str(&input).map_err(|e| format!("Invalid JSON request: {e}"))?;
    if !req.op.is_empty() && req.op != "preview" {
        return Err(format!("Unsupported sidecar operation: {}", req.op));
    }

    let path = Path::new(&req.path);
    let ext = normalized_extension(path, &req.extension);
    let stdout = std::io::stdout();
    let mut out = stdout.lock();

    match ext.as_str() {
        "xlsx" => {
            let max_rows = max_table_rows_from_settings(&req.settings);
            let resp = tabular::parse_xlsx_file(path, max_rows)?;
            let line = serde_json::to_string(&resp)
                .map_err(|e| format!("Failed to encode XLSX table JSON: {e}"))?;
            out.write_all(line.as_bytes())
                .and_then(|_| out.write_all(b"\n"))
                .and_then(|_| out.flush())
                .map_err(|e| format!("Failed to write stdout: {e}"))?;
        }
        "csv" | "tsv" => {
            let delim = if ext == "tsv" { '\t' } else { ',' };
            let max_rows = max_table_rows_from_settings(&req.settings);
            let resp = tabular::parse_delimited_file(path, delim, max_rows)?;
            let line = serde_json::to_string(&resp)
                .map_err(|e| format!("Failed to encode table JSON: {e}"))?;
            out.write_all(line.as_bytes())
                .and_then(|_| out.write_all(b"\n"))
                .and_then(|_| out.flush())
                .map_err(|e| format!("Failed to write stdout: {e}"))?;
        }
        "jsonl" | "ndjson" => {
            let max_rows = max_table_rows_from_settings(&req.settings);
            let resp = tabular::parse_jsonl_file(path, max_rows)?;
            let line = serde_json::to_string(&resp)
                .map_err(|e| format!("Failed to encode JSONL table JSON: {e}"))?;
            out.write_all(line.as_bytes())
                .and_then(|_| out.write_all(b"\n"))
                .and_then(|_| out.flush())
                .map_err(|e| format!("Failed to write stdout: {e}"))?;
        }
        "docx" => {
            let resp = docx::parse_docx_file(path)?;
            let line = serde_json::to_string(&resp)
                .map_err(|e| format!("Failed to encode DOCX Markdown JSON: {e}"))?;
            out.write_all(line.as_bytes())
                .and_then(|_| out.write_all(b"\n"))
                .and_then(|_| out.flush())
                .map_err(|e| format!("Failed to write stdout: {e}"))?;
        }
        _ => {
            let max_tris = req
                .max_tris
                .or_else(|| detail_max_tris_from_settings(&req.settings));
            let (model, vertex_bytes) = inspect_and_pack_3d(path, &ext, max_tris)?;
            let header = SuccessHeader {
                ok: true,
                kind: "mesh3d",
                vertex_byte_len: vertex_bytes.len(),
                model,
            };
            let header_line = serde_json::to_string(&header)
                .map_err(|e| format!("Failed to encode JSON header: {e}"))?;
            out.write_all(header_line.as_bytes())
                .and_then(|_| out.write_all(b"\n"))
                .and_then(|_| out.write_all(&vertex_bytes))
                .and_then(|_| out.flush())
                .map_err(|e| format!("Failed to write mesh payload to stdout: {e}"))?;
        }
    }
    Ok(())
}

fn main() {
    if let Err(err) = run() {
        let payload = serde_json::to_string(&ErrorHeader {
            ok: false,
            error: err,
        })
        .unwrap_or_else(|_| "{\"ok\":false,\"error\":\"Plugin failure\"}".to_owned());
        let stdout = std::io::stdout();
        let mut out = stdout.lock();
        let _ = out.write_all(payload.as_bytes());
        let _ = out.write_all(b"\n");
        let _ = out.flush();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(tag: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("vf_model3d_plugin_test_{tag}_{stamp}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn parses_stl_and_obj_and_packs_12_byte_vertices() {
        let root = make_temp_dir("stl_obj");

        let stl = root.join("tri.stl");
        fs::write(
            &stl,
            "solid test\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 10 0 0\nvertex 0 20 5\nendloop\nendfacet\nendsolid test\n",
        )
        .unwrap();
        let (m_stl, bytes_stl) = inspect_and_pack_3d(&stl, "stl", None).unwrap();
        assert_eq!(m_stl.format, "STL");
        assert_eq!(m_stl.triangle_count, 1);
        assert!((m_stl.size_x - 10.0).abs() < 1e-3);
        assert!((m_stl.size_y - 20.0).abs() < 1e-3);
        assert!((m_stl.size_z - 5.0).abs() < 1e-3);
        assert_eq!(bytes_stl.len(), 36);
        assert_eq!(bytes_stl[11], 0);

        let mtl = root.join("colored.mtl");
        fs::write(&mtl, "newmtl red\nKd 0.9 0.1 0.1\n").unwrap();
        let colored_obj = root.join("colored.obj");
        fs::write(
            &colored_obj,
            "mtllib colored.mtl\nusemtl red\nv 0 0 0\nv 4 0 0\nv 0 4 0\nf 1 2 3\n",
        )
        .unwrap();
        let (m_obj, bytes_obj) = inspect_and_pack_3d(&colored_obj, "obj", None).unwrap();
        assert_eq!(m_obj.format, "OBJ");
        assert_eq!(m_obj.triangle_count, 1);
        assert_eq!(bytes_obj.len(), 36);
        assert_eq!(bytes_obj[11], 255);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn simplifies_dense_mesh_according_to_budget() {
        let mut tris = Vec::with_capacity(20_000);
        let n = 100;
        let col = [0.3, 0.6, 0.9];
        for y in 0..n {
            for x in 0..n {
                let p00 = [x as f32, y as f32, ((x as f32) * 0.1).sin() * 5.0];
                let p10 = [(x + 1) as f32, y as f32, (((x + 1) as f32) * 0.1).sin() * 5.0];
                let p01 = [x as f32, (y + 1) as f32, ((x as f32) * 0.1).sin() * 5.0];
                let p11 = [
                    (x + 1) as f32,
                    (y + 1) as f32,
                    (((x + 1) as f32) * 0.1).sin() * 5.0,
                ];
                tris.push(RawTriangle {
                    a: p00,
                    b: p10,
                    c: p11,
                    color: col,
                    has_explicit_color: false,
                });
                tris.push(RawTriangle {
                    a: p00,
                    b: p11,
                    c: p01,
                    color: col,
                    has_explicit_color: false,
                });
            }
        }
        let simplified = simplify_mesh(&tris, [0.0, 0.0, -5.0], [100.0, 100.0, 5.0], 2_000);
        assert!(simplified.len() < tris.len() / 2);
        assert!(simplified.len() > 500);
    }

    #[test]
    fn parses_standard_and_production_extension_3mf_archives() {
        use std::io::Write as _;
        let root = make_temp_dir("3mf");
        let path = root.join("bambu_part.3mf");
        let file = fs::File::create(&path).unwrap();
        let mut zip = zip::ZipWriter::new(file);
        let opts = zip::write::SimpleFileOptions::default();

        zip.start_file("_rels/.rels", opts).unwrap();
        zip.write_all(
            br#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>"#,
        )
        .unwrap();

        zip.start_file("3D/Objects/part_1.model", opts).unwrap();
        zip.write_all(
            br##"<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:m="http://schemas.microsoft.com/3dmanufacturing/material/2015/02">
  <resources>
    <m:colorgroup id="5">
      <m:color color="#FF3366FF"/>
    </m:colorgroup>
    <object id="1" type="model" pid="5" pindex="0">
      <mesh>
        <vertices>
          <vertex x="0" y="0" z="0"/>
          <vertex x="10" y="0" z="0"/>
          <vertex x="0" y="10" z="0"/>
          <vertex x="0" y="0" z="12"/>
        </vertices>
        <triangles>
          <triangle v1="0" v2="1" v3="2"/>
          <triangle v1="0" v2="1" v3="3"/>
          <triangle v1="1" v2="2" v3="3"/>
          <triangle v1="2" v2="0" v3="3"/>
        </triangles>
      </mesh>
    </object>
  </resources>
</model>"##,
        )
        .unwrap();

        zip.start_file("3D/3dmodel.model", opts).unwrap();
        zip.write_all(
            br#"<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06">
  <metadata name="Application">BambuStudio-02.00</metadata>
  <resources>
    <object id="2" type="model">
      <components>
        <component p:path="/3D/Objects/part_1.model" objectid="1" transform="2 0 0 0 2 0 0 0 2 10 20 0"/>
      </components>
    </object>
  </resources>
  <build>
    <item objectid="2" transform="1 0 0 0 1 0 0 0 1 0 0 5"/>
  </build>
</model>"#,
        )
        .unwrap();
        zip.finish().unwrap();

        let (meta, bytes) = inspect_and_pack_3d(&path, "3mf", None).unwrap();
        assert_eq!(meta.format, "3MF");
        assert_eq!(meta.triangle_count, 4);
        assert_eq!(meta.unit, "mm");
        assert_eq!(meta.generator, "BambuStudio-02.00");
        assert!((meta.size_x - 20.0).abs() < 1e-3);
        assert!((meta.size_y - 20.0).abs() < 1e-3);
        assert!((meta.size_z - 24.0).abs() < 1e-3);
        assert_eq!(bytes.len(), 4 * 36);
        assert_eq!(bytes[11], 255); // explicit #FF3366 color preserved

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn parses_xlsx_csv_jsonl_and_docx() {
        use std::io::Write as _;
        let root = make_temp_dir("preview_pack");

        // 1. XLSX
        let xlsx_path = root.join("sales.xlsx");
        {
            let file = fs::File::create(&xlsx_path).unwrap();
            let mut zip = zip::ZipWriter::new(file);
            let opts = zip::write::SimpleFileOptions::default();
            zip.start_file("xl/sharedStrings.xml", opts).unwrap();
            zip.write_all(
                br#"<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <si><t>Product</t></si>
  <si><t>Price</t></si>
  <si><t>Widget &amp; Co</t></si>
</sst>"#,
            )
            .unwrap();
            zip.start_file("xl/worksheets/sheet1.xml", opts).unwrap();
            zip.write_all(
                br#"<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
    <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>49.9</v></c></row>
  </sheetData>
</worksheet>"#,
            )
            .unwrap();
            zip.finish().unwrap();
        }
        let xlsx = tabular::parse_xlsx_file(&xlsx_path, 100).unwrap();
        assert_eq!(xlsx.headers, vec!["Product", "Price"]);
        assert_eq!(xlsx.rows, vec![vec!["Widget & Co", "49.9"]]);

        // 2. JSONL
        let jsonl_path = root.join("events.jsonl");
        fs::write(&jsonl_path, "{\"id\":1,\"name\":\"Alpha\"}\n{\"id\":2,\"name\":\"Beta\",\"ok\":true}\n").unwrap();
        let jsonl = tabular::parse_jsonl_file(&jsonl_path, 100).unwrap();
        assert_eq!(jsonl.headers, vec!["id", "name", "ok"]);
        assert_eq!(jsonl.rows.len(), 2);
        assert_eq!(jsonl.rows[1][2], "true");

        // 3. DOCX
        let docx_path = root.join("spec.docx");
        {
            let file = fs::File::create(&docx_path).unwrap();
            let mut zip = zip::ZipWriter::new(file);
            let opts = zip::write::SimpleFileOptions::default();
            zip.start_file("word/document.xml", opts).unwrap();
            zip.write_all(
                br#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Overview</w:t></w:r></w:p>
    <w:p><w:r><w:t>Hello VeloFiles!</w:t></w:r></w:p>
  </w:body>
</w:document>"#,
            )
            .unwrap();
            zip.finish().unwrap();
        }
        let doc = docx::parse_docx_file(&docx_path).unwrap();
        assert!(doc.content.contains("# Overview"));
        assert!(doc.content.contains("Hello VeloFiles!"));

        let _ = fs::remove_dir_all(&root);
    }
}
