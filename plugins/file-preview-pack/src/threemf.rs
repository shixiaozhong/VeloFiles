//! Fast, zero-XML-crate `.3mf` (3D Manufacturing Format) parser.
//!
//! Supports standard single-file 3MF archives (`3D/3dmodel.model`), Bambu Studio / OrcaSlicer /
//! PrusaSlicer Production Extension external component files (`p:path="/3D/Objects/..."`),
//! nested `<components>` with 4x3 affine transforms (including negative-determinant mirrors),
//! `<basematerials>` & `<m:colorgroup>` material/vertex colors, and unit/generator metadata.

use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::path::Path;

use zip::ZipArchive;

use crate::{ParsedModel, RawTriangle, palette_color};

const MAX_3MF_TRIANGLES: usize = 4_000_000;
const MAX_COMPONENT_DEPTH: usize = 16;

/// 3MF 4x3 row-vector affine matrix:
/// `[m00, m01, m02, m10, m11, m12, m20, m21, m22, m30, m31, m32]`
type Affine3mf = [f32; 12];

const IDENTITY_3MF: Affine3mf = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0];

fn parse_affine(raw: &str) -> Affine3mf {
    let mut m = IDENTITY_3MF;
    let mut count = 0usize;
    for tok in raw.split_whitespace() {
        if count >= 12 {
            break;
        }
        if let Ok(v) = tok.parse::<f32>() {
            if v.is_finite() {
                m[count] = v;
            }
            count += 1;
        }
    }
    if count == 12 { m } else { IDENTITY_3MF }
}

/// Composes `inner` followed by `outer` in row-vector convention: `(v * inner) * outer`.
fn mul_affine(a: Affine3mf, b: Affine3mf) -> Affine3mf {
    let mut c = [0.0f32; 12];
    for row in 0..3 {
        let ra = row * 3;
        for col in 0..3 {
            c[ra + col] = a[ra] * b[col] + a[ra + 1] * b[3 + col] + a[ra + 2] * b[6 + col];
        }
    }
    for col in 0..3 {
        c[9 + col] = a[9] * b[col] + a[10] * b[3 + col] + a[11] * b[6 + col] + b[9 + col];
    }
    c
}

#[inline]
fn transform_point(m: &Affine3mf, p: [f32; 3]) -> [f32; 3] {
    [
        p[0] * m[0] + p[1] * m[3] + p[2] * m[6] + m[9],
        p[0] * m[1] + p[1] * m[4] + p[2] * m[7] + m[10],
        p[0] * m[2] + p[1] * m[5] + p[2] * m[8] + m[11],
    ]
}

fn affine_det3(m: &Affine3mf) -> f32 {
    m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6])
        + m[2] * (m[3] * m[7] - m[4] * m[6])
}

fn parse_hex_color(raw: &str) -> Option<[f32; 3]> {
    let s = raw.trim().strip_prefix('#').unwrap_or(raw.trim());
    if s.len() < 6 {
        return None;
    }
    let r = u8::from_str_radix(&s[0..2], 16).ok()? as f32 / 255.0;
    let g = u8::from_str_radix(&s[2..4], 16).ok()? as f32 / 255.0;
    let b = u8::from_str_radix(&s[4..6], 16).ok()? as f32 / 255.0;
    Some([r, g, b])
}

fn normalize_zip_key(path: &str) -> String {
    path.trim()
        .replace('\\', "/")
        .trim_start_matches('/')
        .to_ascii_lowercase()
}

fn resolve_rel_path(base_model_key: &str, target: &str) -> String {
    let trimmed = target.trim().replace('\\', "/");
    if let Some(abs) = trimmed.strip_prefix('/') {
        return normalize_zip_key(abs);
    }
    if let Some((dir, _)) = base_model_key.rsplit_once('/') {
        let mut parts: Vec<&str> = dir.split('/').filter(|s| !s.is_empty()).collect();
        for seg in trimmed.split('/') {
            match seg {
                "" | "." => {}
                ".." => {
                    parts.pop();
                }
                other => parts.push(other),
            }
        }
        parts.join("/").to_ascii_lowercase()
    } else {
        normalize_zip_key(&trimmed)
    }
}

#[derive(Debug, Clone, Copy)]
struct TriRef {
    v1: u32,
    v2: u32,
    v3: u32,
    pid: Option<u32>,
    p1: Option<u32>,
}

#[derive(Debug, Clone)]
struct ComponentRef {
    object_id: u32,
    ext_path: Option<String>,
    transform: Affine3mf,
}

#[derive(Debug, Default)]
struct ModelObject {
    id: u32,
    pid: Option<u32>,
    pindex: Option<u32>,
    vertices: Vec<[f32; 3]>,
    triangles: Vec<TriRef>,
    components: Vec<ComponentRef>,
}

#[derive(Debug)]
struct BuildItem {
    object_id: u32,
    ext_path: Option<String>,
    transform: Affine3mf,
}

#[derive(Debug, Default)]
struct ParsedModelFile {
    unit: String,
    generator: String,
    color_groups: HashMap<u32, Vec<[f32; 3]>>,
    objects: HashMap<u32, ModelObject>,
    object_order: Vec<u32>,
    build_items: Vec<BuildItem>,
}

/// Strips XML namespace prefix (e.g. `m:colorgroup` -> `colorgroup`).
#[inline]
fn local_name(name: &str) -> &str {
    name.rsplit_once(':')
        .map(|(_, local)| local)
        .unwrap_or(name)
}

/// Scans an XML tag body (`name attr="val" ...`) invoking `on_attr(raw_key, value)` for each attribute.
fn parse_tag_attrs<'a, F: FnMut(&'a str, &'a str)>(tag_body: &'a str, mut on_attr: F) -> &'a str {
    let bytes = tag_body.as_bytes();
    let len = bytes.len();
    let mut i = 0;
    while i < len && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    let name_start = i;
    while i < len && !bytes[i].is_ascii_whitespace() && bytes[i] != b'/' {
        i += 1;
    }
    let tag_name = &tag_body[name_start..i];

    while i < len {
        while i < len && (bytes[i].is_ascii_whitespace() || bytes[i] == b'/') {
            i += 1;
        }
        if i >= len {
            break;
        }
        let k_start = i;
        while i < len && bytes[i] != b'=' && !bytes[i].is_ascii_whitespace() && bytes[i] != b'/' {
            i += 1;
        }
        let key = &tag_body[k_start..i];
        while i < len && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= len || bytes[i] != b'=' {
            continue;
        }
        i += 1;
        while i < len && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= len {
            break;
        }
        let quote = bytes[i];
        if quote == b'"' || quote == b'\'' {
            i += 1;
            let v_start = i;
            while i < len && bytes[i] != quote {
                i += 1;
            }
            let val = &tag_body[v_start..i];
            if i < len {
                i += 1;
            }
            on_attr(key, val);
        } else {
            let v_start = i;
            while i < len && !bytes[i].is_ascii_whitespace() && bytes[i] != b'/' {
                i += 1;
            }
            on_attr(key, &tag_body[v_start..i]);
        }
    }
    tag_name
}

fn find_root_model_key_from_rels(rels_xml: &str) -> Option<String> {
    let bytes = rels_xml.as_bytes();
    let mut pos = 0;
    while let Some(lt_rel) = bytes[pos..].iter().position(|&b| b == b'<') {
        let start = pos + lt_rel + 1;
        if start >= bytes.len() {
            break;
        }
        if bytes[start] == b'!' || bytes[start] == b'?' || bytes[start] == b'/' {
            pos = start;
            continue;
        }
        let Some(gt_rel) = bytes[start..].iter().position(|&b| b == b'>') else {
            break;
        };
        let end = start + gt_rel;
        pos = end + 1;

        let body = &rels_xml[start..end];
        let mut is_3dmodel = false;
        let mut target: Option<&str> = None;
        let tag = parse_tag_attrs(body, |k, v| {
            let lk = local_name(k);
            if lk.eq_ignore_ascii_case("type") && v.to_ascii_lowercase().contains("3dmodel") {
                is_3dmodel = true;
            } else if lk.eq_ignore_ascii_case("target") {
                target = Some(v);
            }
        });
        if local_name(tag).eq_ignore_ascii_case("relationship")
            && is_3dmodel
            && let Some(t) = target
        {
            return Some(normalize_zip_key(t));
        }
    }
    None
}

fn parse_model_xml(xml: &str) -> ParsedModelFile {
    let mut model = ParsedModelFile::default();
    let bytes = xml.as_bytes();
    let len = bytes.len();
    let mut pos = 0usize;

    let mut cur_color_group: Option<u32> = None;
    let mut cur_object: Option<ModelObject> = None;
    let mut in_build = false;
    let mut capture_generator_start: Option<usize> = None;

    while pos < len {
        let Some(lt_rel) = bytes[pos..].iter().position(|&b| b == b'<') else {
            break;
        };
        let tag_lt = pos + lt_rel;
        let start = tag_lt + 1;
        if start >= len {
            break;
        }

        // Skip XML comments <!-- ... -->
        if bytes[start..].starts_with(b"!--") {
            if let Some(end_rel) = xml[start + 3..].find("-->") {
                pos = start + 3 + end_rel + 3;
                continue;
            } else {
                break;
            }
        }
        // Skip processing instructions <? ... ?> and <! ... >
        if bytes[start] == b'?' || bytes[start] == b'!' {
            if let Some(gt_rel) = bytes[start..].iter().position(|&b| b == b'>') {
                pos = start + gt_rel + 1;
                continue;
            } else {
                break;
            }
        }

        let Some(gt_rel) = bytes[start..].iter().position(|&b| b == b'>') else {
            break;
        };
        let end = start + gt_rel;
        pos = end + 1;

        let body = xml[start..end].trim();
        if body.is_empty() {
            continue;
        }

        // Closing tag </...>
        if let Some(close_name) = body.strip_prefix('/') {
            let lname = local_name(close_name.trim());
            match lname {
                "object" => {
                    if let Some(obj) = cur_object.take() {
                        if !model.objects.contains_key(&obj.id) {
                            model.object_order.push(obj.id);
                        }
                        model.objects.insert(obj.id, obj);
                    }
                }
                "basematerials" | "colorgroup" => {
                    cur_color_group = None;
                }
                "build" => {
                    in_build = false;
                }
                "metadata" => {
                    if let Some(text_start) = capture_generator_start.take()
                        && text_start <= tag_lt
                        && model.generator.is_empty()
                    {
                        let val = xml[text_start..tag_lt].trim();
                        if !val.is_empty() {
                            model.generator = val.to_owned();
                        }
                    }
                }
                _ => {}
            }
            continue;
        }

        let self_closing = body.ends_with('/');
        let tag_body = if self_closing {
            &body[..body.len() - 1]
        } else {
            body
        };

        // Fast-path for the two hottest tags in 3MF (<vertex> and <triangle>)
        if let Some(obj) = cur_object.as_mut() {
            if tag_body.starts_with("vertex")
                && tag_body
                    .as_bytes()
                    .get(6)
                    .is_none_or(|b| b.is_ascii_whitespace())
            {
                let mut x = 0.0f32;
                let mut y = 0.0f32;
                let mut z = 0.0f32;
                let mut ok = 0u8;
                parse_tag_attrs(tag_body, |k, v| match k {
                    "x" => {
                        if let Ok(n) = v.parse::<f32>() {
                            x = n;
                            ok |= 1;
                        }
                    }
                    "y" => {
                        if let Ok(n) = v.parse::<f32>() {
                            y = n;
                            ok |= 2;
                        }
                    }
                    "z" => {
                        if let Ok(n) = v.parse::<f32>() {
                            z = n;
                            ok |= 4;
                        }
                    }
                    _ => {}
                });
                if ok == 7 {
                    obj.vertices.push([x, y, z]);
                }
                continue;
            }

            if tag_body.starts_with("triangle")
                && tag_body
                    .as_bytes()
                    .get(8)
                    .is_none_or(|b| b.is_ascii_whitespace())
            {
                let mut v1 = 0u32;
                let mut v2 = 0u32;
                let mut v3 = 0u32;
                let mut pid = None;
                let mut p1 = None;
                let mut ok = 0u8;
                parse_tag_attrs(tag_body, |k, v| match k {
                    "v1" => {
                        if let Ok(n) = v.parse::<u32>() {
                            v1 = n;
                            ok |= 1;
                        }
                    }
                    "v2" => {
                        if let Ok(n) = v.parse::<u32>() {
                            v2 = n;
                            ok |= 2;
                        }
                    }
                    "v3" => {
                        if let Ok(n) = v.parse::<u32>() {
                            v3 = n;
                            ok |= 4;
                        }
                    }
                    "pid" => pid = v.parse::<u32>().ok(),
                    "p1" => p1 = v.parse::<u32>().ok(),
                    _ => {}
                });
                if ok == 7 {
                    obj.triangles.push(TriRef {
                        v1,
                        v2,
                        v3,
                        pid,
                        p1,
                    });
                }
                continue;
            }
        }

        // General tag dispatch
        let mut raw_name_end = 0;
        while raw_name_end < tag_body.len()
            && !tag_body.as_bytes()[raw_name_end].is_ascii_whitespace()
        {
            raw_name_end += 1;
        }
        let lname = local_name(&tag_body[..raw_name_end]);

        match lname {
            "model" => {
                parse_tag_attrs(tag_body, |k, v| {
                    if local_name(k) == "unit" && model.unit.is_empty() {
                        model.unit = match v.to_ascii_lowercase().as_str() {
                            "millimeter" => "mm".to_owned(),
                            "centimeter" => "cm".to_owned(),
                            "meter" => "m".to_owned(),
                            "inch" => "in".to_owned(),
                            "foot" => "ft".to_owned(),
                            "micron" => "um".to_owned(),
                            other => other.to_owned(),
                        };
                    }
                });
            }
            "metadata" if !self_closing => {
                let mut is_app = false;
                parse_tag_attrs(tag_body, |k, v| {
                    if local_name(k) == "name"
                        && (v.eq_ignore_ascii_case("application")
                            || v.eq_ignore_ascii_case("producer"))
                    {
                        is_app = true;
                    }
                });
                if is_app {
                    capture_generator_start = Some(pos);
                }
            }
            "basematerials" | "colorgroup" => {
                let mut id = None;
                parse_tag_attrs(tag_body, |k, v| {
                    if local_name(k) == "id" {
                        id = v.parse::<u32>().ok();
                    }
                });
                if let Some(gid) = id {
                    model.color_groups.entry(gid).or_default();
                    if !self_closing {
                        cur_color_group = Some(gid);
                    }
                }
            }
            "base" | "color" => {
                if let Some(gid) = cur_color_group {
                    let mut col = None;
                    parse_tag_attrs(tag_body, |k, v| {
                        let lk = local_name(k);
                        if lk == "displaycolor" || lk == "color" {
                            col = parse_hex_color(v);
                        }
                    });
                    if let Some(rgb) = col {
                        model.color_groups.entry(gid).or_default().push(rgb);
                    }
                }
            }
            "object" => {
                let mut obj = ModelObject::default();
                let mut has_id = false;
                parse_tag_attrs(tag_body, |k, v| match local_name(k) {
                    "id" => {
                        if let Ok(n) = v.parse::<u32>() {
                            obj.id = n;
                            has_id = true;
                        }
                    }
                    "pid" => obj.pid = v.parse::<u32>().ok(),
                    "pindex" => obj.pindex = v.parse::<u32>().ok(),
                    _ => {}
                });
                if has_id {
                    if self_closing {
                        if !model.objects.contains_key(&obj.id) {
                            model.object_order.push(obj.id);
                        }
                        model.objects.insert(obj.id, obj);
                    } else {
                        cur_object = Some(obj);
                    }
                }
            }
            "component" => {
                if let Some(obj) = cur_object.as_mut() {
                    let mut oid = None;
                    let mut ext_path = None;
                    let mut transform = IDENTITY_3MF;
                    parse_tag_attrs(tag_body, |k, v| match local_name(k) {
                        "objectid" => oid = v.parse::<u32>().ok(),
                        "path" => {
                            if !v.trim().is_empty() {
                                ext_path = Some(v.trim().to_owned());
                            }
                        }
                        "transform" => transform = parse_affine(v),
                        _ => {}
                    });
                    if let Some(object_id) = oid {
                        obj.components.push(ComponentRef {
                            object_id,
                            ext_path,
                            transform,
                        });
                    }
                }
            }
            "build" => {
                if !self_closing {
                    in_build = true;
                }
            }
            "item" if in_build => {
                let mut oid = None;
                let mut ext_path = None;
                let mut transform = IDENTITY_3MF;
                parse_tag_attrs(tag_body, |k, v| match local_name(k) {
                    "objectid" => oid = v.parse::<u32>().ok(),
                    "path" => {
                        if !v.trim().is_empty() {
                            ext_path = Some(v.trim().to_owned());
                        }
                    }
                    "transform" => transform = parse_affine(v),
                    _ => {}
                });
                if let Some(object_id) = oid {
                    model.build_items.push(BuildItem {
                        object_id,
                        ext_path,
                        transform,
                    });
                }
            }
            _ => {}
        }
    }

    if let Some(obj) = cur_object {
        if !model.objects.contains_key(&obj.id) {
            model.object_order.push(obj.id);
        }
        model.objects.insert(obj.id, obj);
    }

    model
}

struct ThreeMfLoader {
    archive: ZipArchive<File>,
    zip_index: HashMap<String, usize>,
    cache: HashMap<String, ParsedModelFile>,
    triangles: Vec<RawTriangle>,
    raw_vertex_count: u32,
    object_count: u32,
}

impl ThreeMfLoader {
    fn read_entry_string(&mut self, key: &str) -> Option<String> {
        let &idx = self.zip_index.get(key)?;
        let mut entry = self.archive.by_index(idx).ok()?;
        // Guard against absurdly huge XML files (>256 MB)
        if entry.size() > 256 * 1024 * 1024 {
            return None;
        }
        let mut buf = String::with_capacity((entry.size() as usize).min(4 * 1024 * 1024));
        entry.read_to_string(&mut buf).ok()?;
        Some(buf)
    }

    fn ensure_model_loaded(&mut self, key: &str) -> bool {
        if self.cache.contains_key(key) {
            return true;
        }
        let Some(xml) = self.read_entry_string(key) else {
            return false;
        };
        let parsed = parse_model_xml(&xml);
        self.cache.insert(key.to_owned(), parsed);
        true
    }

    fn emit_object(
        &mut self,
        model_key: &str,
        object_id: u32,
        world_mat: Affine3mf,
        inherited_color: Option<[f32; 3]>,
        part_index: usize,
        depth: usize,
    ) {
        if depth > MAX_COMPONENT_DEPTH || self.triangles.len() >= MAX_3MF_TRIANGLES {
            return;
        }
        if !self.ensure_model_loaded(model_key) {
            return;
        }

        // Snapshot component refs and emit mesh triangles without holding immutable borrow across recursion.
        let (components, has_mesh) = {
            let Some(model) = self.cache.get(model_key) else {
                return;
            };
            let Some(obj) = model.objects.get(&object_id) else {
                return;
            };

            let obj_explicit_color = obj
                .pid
                .and_then(|pid| model.color_groups.get(&pid))
                .and_then(|cols| cols.get(obj.pindex.unwrap_or(0) as usize).copied())
                .or(inherited_color);

            let has_mesh = !obj.triangles.is_empty() && !obj.vertices.is_empty();
            if has_mesh {
                let flip_winding = affine_det3(&world_mat) < 0.0;
                let fallback_col = palette_color(part_index);
                let mut emitted_any = false;

                for tri in &obj.triangles {
                    if self.triangles.len() >= MAX_3MF_TRIANGLES {
                        break;
                    }
                    let (Some(&va), Some(&vb), Some(&vc)) = (
                        obj.vertices.get(tri.v1 as usize),
                        obj.vertices.get(tri.v2 as usize),
                        obj.vertices.get(tri.v3 as usize),
                    ) else {
                        continue;
                    };

                    let a = transform_point(&world_mat, va);
                    let mut b = transform_point(&world_mat, vb);
                    let mut c = transform_point(&world_mat, vc);
                    if flip_winding {
                        std::mem::swap(&mut b, &mut c);
                    }

                    let tri_explicit = tri
                        .pid
                        .or(obj.pid)
                        .and_then(|pid| model.color_groups.get(&pid))
                        .and_then(|cols| {
                            let idx = tri.p1.or(obj.pindex).unwrap_or(0) as usize;
                            cols.get(idx).copied()
                        })
                        .or(obj_explicit_color);

                    let (color, has_explicit_color) = match tri_explicit {
                        Some(col) => (col, true),
                        None => (fallback_col, false),
                    };

                    self.triangles.push(RawTriangle {
                        a,
                        b,
                        c,
                        color,
                        has_explicit_color,
                    });
                    emitted_any = true;
                }

                if emitted_any {
                    self.raw_vertex_count = self
                        .raw_vertex_count
                        .saturating_add(obj.vertices.len() as u32);
                    self.object_count = self.object_count.saturating_add(1);
                }
            }

            let comps: Vec<(String, u32, Affine3mf, Option<[f32; 3]>)> = obj
                .components
                .iter()
                .map(|comp| {
                    let target_key = match &comp.ext_path {
                        Some(p) => resolve_rel_path(model_key, p),
                        None => model_key.to_owned(),
                    };
                    (
                        target_key,
                        comp.object_id,
                        mul_affine(comp.transform, world_mat),
                        obj_explicit_color,
                    )
                })
                .collect();
            (comps, has_mesh)
        };

        let _ = has_mesh;
        for (idx, (child_key, child_id, child_mat, child_color)) in
            components.into_iter().enumerate()
        {
            self.emit_object(
                &child_key,
                child_id,
                child_mat,
                child_color,
                part_index.saturating_add(idx),
                depth + 1,
            );
        }
    }
}

/// Parses a `.3mf` archive (both standard single-model and Production Extension multi-model).
pub fn parse_3mf(path: &Path) -> Result<ParsedModel, String> {
    let file = crate::open_input(path).map_err(|e| format!("Cannot open 3MF file: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("Invalid 3MF ZIP archive: {e}"))?;

    let mut zip_index = HashMap::with_capacity(archive.len());
    let mut fallback_model_keys: Vec<String> = Vec::new();
    for i in 0..archive.len() {
        if let Ok(entry) = archive.by_index_raw(i) {
            let key = normalize_zip_key(entry.name());
            if key.ends_with(".model") {
                fallback_model_keys.push(key.clone());
            }
            zip_index.insert(key, i);
        }
    }

    let mut loader = ThreeMfLoader {
        archive,
        zip_index,
        cache: HashMap::new(),
        triangles: Vec::new(),
        raw_vertex_count: 0,
        object_count: 0,
    };

    // 1. Resolve root .model path via _rels/.rels -> 3d/3dmodel.model -> first .model
    let root_key = loader
        .read_entry_string("_rels/.rels")
        .and_then(|rels| find_root_model_key_from_rels(&rels))
        .filter(|k| loader.zip_index.contains_key(k))
        .or_else(|| {
            let std_key = "3d/3dmodel.model".to_owned();
            loader.zip_index.contains_key(&std_key).then_some(std_key)
        })
        .or_else(|| {
            fallback_model_keys
                .iter()
                .find(|k| k.starts_with("3d/") && !k.contains("/objects/"))
                .cloned()
        })
        .or_else(|| fallback_model_keys.first().cloned())
        .ok_or_else(|| "3MF archive does not contain a .model file.".to_owned())?;

    if !loader.ensure_model_loaded(&root_key) {
        return Err(format!("Failed to read 3MF model entry “{root_key}”."));
    }

    let (unit, generator, build_targets, fallback_object_ids) = {
        let root = &loader.cache[&root_key];
        let targets: Vec<(String, u32, Affine3mf)> = root
            .build_items
            .iter()
            .map(|item| {
                let target_key = match &item.ext_path {
                    Some(p) => resolve_rel_path(&root_key, p),
                    None => root_key.clone(),
                };
                (target_key, item.object_id, item.transform)
            })
            .collect();
        (
            if root.unit.is_empty() {
                "mm".to_owned()
            } else {
                root.unit.clone()
            },
            root.generator.clone(),
            targets,
            root.object_order.clone(),
        )
    };

    if !build_targets.is_empty() {
        for (idx, (target_key, oid, mat)) in build_targets.into_iter().enumerate() {
            loader.emit_object(&target_key, oid, mat, None, idx, 0);
        }
    } else {
        for (idx, oid) in fallback_object_ids.into_iter().enumerate() {
            loader.emit_object(&root_key, oid, IDENTITY_3MF, None, idx, 0);
        }
    }

    // Last-resort fallback: if root build referenced nothing valid, scan any remaining `.model` files.
    if loader.triangles.is_empty() {
        for (file_idx, extra_key) in fallback_model_keys.into_iter().enumerate() {
            if extra_key == root_key {
                continue;
            }
            if !loader.ensure_model_loaded(&extra_key) {
                continue;
            }
            let oids = loader.cache[&extra_key].object_order.clone();
            for (obj_idx, oid) in oids.into_iter().enumerate() {
                loader.emit_object(
                    &extra_key,
                    oid,
                    IDENTITY_3MF,
                    None,
                    file_idx.saturating_add(obj_idx),
                    0,
                );
            }
        }
    }

    if loader.triangles.is_empty() {
        return Err("3MF archive contains no triangle geometry.".to_owned());
    }

    Ok(ParsedModel {
        format: "3MF",
        triangles: loader.triangles,
        raw_vertex_count: loader.raw_vertex_count,
        object_count: loader.object_count.max(1),
        z_up: true,
        unit,
        generator,
        thumbnail_url: String::new(),
    })
}
