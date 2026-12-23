//! Tabular data preview parsers for `.xlsx`, `.csv`, `.tsv`, and `.jsonl` / `.ndjson`.

use std::fs::File;
use std::io::Read;
use std::path::Path;

use serde::Serialize;
use zip::ZipArchive;

const MAX_COLS: usize = 48;
const MAX_TEXT_READ_BYTES: usize = 4 * 1024 * 1024;
const MAX_XML_BYTES: usize = 12 * 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TablePreviewResponse {
    pub ok: bool,
    pub kind: &'static str,
    pub headers: Vec<String>,
    pub rows: Vec<Vec<String>>,
    pub total_rows: u32,
    pub truncated: bool,
}

pub fn unescape_xml(raw: &str) -> String {
    if !raw.contains('&') {
        return raw.to_owned();
    }
    let mut out = String::with_capacity(raw.len());
    let bytes = raw.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'&' {
            if let Some(semi) = raw[i..].find(';') {
                let entity = &raw[i + 1..i + semi];
                let decoded = match entity {
                    "amp" => Some('&'),
                    "lt" => Some('<'),
                    "gt" => Some('>'),
                    "quot" => Some('"'),
                    "apos" => Some('\''),
                    _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                        u32::from_str_radix(&entity[2..], 16).ok().and_then(char::from_u32)
                    }
                    _ if entity.starts_with('#') => {
                        entity[1..].parse::<u32>().ok().and_then(char::from_u32)
                    }
                    _ => None,
                };
                if let Some(ch) = decoded {
                    out.push(ch);
                    i += semi + 1;
                    continue;
                }
            }
        }
        let ch = raw[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

pub fn parse_delimited_file(
    path: &Path,
    delimiter: char,
    max_rows: usize,
) -> Result<TablePreviewResponse, String> {
    let mut file =
        crate::open_input(path).map_err(|e| format!("Failed to open “{}”: {e}", path.display()))?;
    let meta_len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let mut buf = Vec::with_capacity((meta_len as usize).min(MAX_TEXT_READ_BYTES));
    file.by_ref()
        .take((MAX_TEXT_READ_BYTES + 1) as u64)
        .read_to_end(&mut buf)
        .map_err(|e| format!("Failed to read “{}”: {e}", path.display()))?;
    let file_truncated = buf.len() > MAX_TEXT_READ_BYTES;
    if file_truncated {
        buf.truncate(MAX_TEXT_READ_BYTES);
    }
    let text = String::from_utf8_lossy(&buf);
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
    Ok(parse_delimited_str(text, delimiter, max_rows, file_truncated))
}

fn parse_delimited_str(
    text: &str,
    delimiter: char,
    max_rows: usize,
    file_truncated: bool,
) -> TablePreviewResponse {
    let mut all_rows: Vec<Vec<String>> = Vec::new();
    let mut current_row: Vec<String> = Vec::new();
    let mut field = String::new();
    let mut in_quotes = false;
    let mut total_rows: u32 = 0;
    let mut truncated = file_truncated;

    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if in_quotes {
            if ch == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    field.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                field.push(ch);
            }
        } else if ch == '"' && field.is_empty() {
            in_quotes = true;
        } else if ch == delimiter {
            if current_row.len() < MAX_COLS {
                current_row.push(std::mem::take(&mut field));
            } else {
                field.clear();
            }
        } else if ch == '\r' || ch == '\n' {
            if ch == '\r' && chars.peek() == Some(&'\n') {
                chars.next();
            }
            if !field.is_empty() || !current_row.is_empty() {
                if current_row.len() < MAX_COLS {
                    current_row.push(std::mem::take(&mut field));
                } else {
                    field.clear();
                }
                if all_rows.len() <= max_rows {
                    all_rows.push(std::mem::take(&mut current_row));
                } else {
                    current_row.clear();
                    truncated = true;
                }
                total_rows = total_rows.saturating_add(1);
            }
        } else {
            field.push(ch);
        }
    }

    if !field.is_empty() || !current_row.is_empty() {
        if current_row.len() < MAX_COLS {
            current_row.push(field);
        }
        if all_rows.len() <= max_rows {
            all_rows.push(current_row);
        } else {
            truncated = true;
        }
        total_rows = total_rows.saturating_add(1);
    }

    build_table_response(all_rows, total_rows, truncated)
}

pub fn parse_jsonl_file(path: &Path, max_rows: usize) -> Result<TablePreviewResponse, String> {
    let mut file =
        crate::open_input(path).map_err(|e| format!("Failed to open “{}”: {e}", path.display()))?;
    let mut buf = Vec::new();
    file.by_ref()
        .take((MAX_TEXT_READ_BYTES + 1) as u64)
        .read_to_end(&mut buf)
        .map_err(|e| format!("Failed to read “{}”: {e}", path.display()))?;
    let file_truncated = buf.len() > MAX_TEXT_READ_BYTES;
    if file_truncated {
        buf.truncate(MAX_TEXT_READ_BYTES);
    }
    let text = String::from_utf8_lossy(&buf);
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);

    let mut columns: Vec<String> = Vec::new();
    let mut parsed_objs: Vec<serde_json::Value> = Vec::new();
    let mut total_rows: u32 = 0;
    let mut truncated = file_truncated;

    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        total_rows = total_rows.saturating_add(1);
        if parsed_objs.len() >= max_rows {
            truncated = true;
            continue;
        }
        match serde_json::from_str::<serde_json::Value>(trimmed) {
            Ok(val) => {
                if let Some(map) = val.as_object() {
                    for k in map.keys() {
                        if columns.len() < MAX_COLS && !columns.contains(k) {
                            columns.push(k.clone());
                        }
                    }
                } else if columns.is_empty() {
                    columns.push("value".to_owned());
                }
                parsed_objs.push(val);
            }
            Err(_) => {
                if columns.is_empty() {
                    columns.push("raw".to_owned());
                }
                parsed_objs.push(serde_json::Value::String(trimmed.to_owned()));
            }
        }
    }

    if columns.is_empty() {
        columns.push("value".to_owned());
    }

    let mut rows: Vec<Vec<String>> = Vec::with_capacity(parsed_objs.len());
    for val in parsed_objs {
        if let Some(map) = val.as_object() {
            let mut row = Vec::with_capacity(columns.len());
            for col in &columns {
                let cell = match map.get(col) {
                    None | Some(serde_json::Value::Null) => String::new(),
                    Some(serde_json::Value::String(s)) => s.clone(),
                    Some(other) => other.to_string(),
                };
                row.push(cell);
            }
            rows.push(row);
        } else {
            let mut row = vec![String::new(); columns.len()];
            row[0] = match val {
                serde_json::Value::String(s) => s,
                serde_json::Value::Null => String::new(),
                other => other.to_string(),
            };
            rows.push(row);
        }
    }

    Ok(TablePreviewResponse {
        ok: true,
        kind: "table",
        headers: columns,
        rows,
        total_rows,
        truncated,
    })
}

fn read_zip_entry_capped(archive: &mut ZipArchive<File>, name: &str) -> Option<String> {
    let entry = archive.by_name(name).ok()?;
    let mut buf = Vec::new();
    entry
        .take(MAX_XML_BYTES as u64)
        .read_to_end(&mut buf)
        .ok()?;
    Some(String::from_utf8_lossy(&buf).into_owned())
}

fn parse_shared_strings(xml: &str) -> Vec<String> {
    let mut strings = Vec::new();
    let mut rest = xml;
    while let Some(si_start) = rest.find("<si") {
        let after_si = &rest[si_start..];
        let Some(open_end) = after_si.find('>') else {
            break;
        };
        let body_start = &after_si[open_end + 1..];
        let Some(si_end) = body_start.find("</si>") else {
            break;
        };
        let si_body = &body_start[..si_end];
        let mut combined = String::new();
        let mut t_rest = si_body;
        while let Some(t_pos) = t_rest.find("<t") {
            let after_t = &t_rest[t_pos + 2..];
            let next_ch = after_t.as_bytes().first().copied().unwrap_or(0);
            if next_ch != b'>' && next_ch != b' ' && next_ch != b'/' {
                t_rest = after_t;
                continue;
            }
            let Some(gt) = after_t.find('>') else {
                break;
            };
            if gt > 0 && after_t.as_bytes()[gt - 1] == b'/' {
                t_rest = &after_t[gt + 1..];
                continue;
            }
            let content_start = &after_t[gt + 1..];
            let Some(close_t) = content_start.find("</t>") else {
                break;
            };
            combined.push_str(&unescape_xml(&content_start[..close_t]));
            t_rest = &content_start[close_t + 4..];
        }
        strings.push(combined);
        rest = &body_start[si_end + 5..];
    }
    strings
}

fn extract_attr<'a>(tag: &'a str, attr: &str) -> Option<&'a str> {
    let needle = format!("{attr}=\"");
    let pos = tag.find(&needle)?;
    let val = &tag[pos + needle.len()..];
    let end = val.find('"')?;
    Some(&val[..end])
}

fn col_index_from_ref(cell_ref: &str) -> Option<usize> {
    let mut col: usize = 0;
    let mut seen = false;
    for b in cell_ref.bytes() {
        if b.is_ascii_alphabetic() {
            seen = true;
            col = col * 26 + ((b.to_ascii_uppercase() - b'A') as usize + 1);
        } else {
            break;
        }
    }
    if seen && col > 0 { Some(col - 1) } else { None }
}

fn extract_inner_tag<'a>(xml: &'a str, tag: &str) -> Option<&'a str> {
    let open_prefix = format!("<{tag}");
    let start = xml.find(&open_prefix)?;
    let after = &xml[start + open_prefix.len()..];
    let next = after.as_bytes().first().copied().unwrap_or(0);
    if next != b'>' && next != b' ' {
        return None;
    }
    let gt = after.find('>')?;
    let body = &after[gt + 1..];
    let close = format!("</{tag}>");
    let end = body.find(&close)?;
    Some(&body[..end])
}

fn resolve_first_sheet_path(archive: &mut ZipArchive<File>) -> Option<String> {
    if archive.by_name("xl/worksheets/sheet1.xml").is_ok() {
        return Some("xl/worksheets/sheet1.xml".to_owned());
    }
    for i in 0..archive.len() {
        if let Ok(entry) = archive.by_index(i) {
            let name = entry.name().to_owned();
            if name.starts_with("xl/worksheets/") && name.ends_with(".xml") {
                return Some(name);
            }
        }
    }
    None
}

pub fn parse_xlsx_file(path: &Path, max_rows: usize) -> Result<TablePreviewResponse, String> {
    let file =
        crate::open_input(path).map_err(|e| format!("Failed to open “{}”: {e}", path.display()))?;
    let mut archive =
        ZipArchive::new(file).map_err(|e| format!("Invalid XLSX archive: {e}"))?;

    let shared = read_zip_entry_capped(&mut archive, "xl/sharedStrings.xml")
        .map(|xml| parse_shared_strings(&xml))
        .unwrap_or_default();

    let sheet_path = resolve_first_sheet_path(&mut archive)
        .ok_or_else(|| "Workbook contains no readable worksheet.".to_owned())?;
    let sheet_xml = read_zip_entry_capped(&mut archive, &sheet_path)
        .ok_or_else(|| "Could not read worksheet XML.".to_owned())?;

    let mut parsed_rows: Vec<Vec<String>> = Vec::new();
    let mut total_rows: u32 = 0;
    let mut truncated = false;

    let mut rest = sheet_xml.as_str();
    while let Some(row_pos) = rest.find("<row") {
        let after_row = &rest[row_pos + 4..];
        let next = after_row.as_bytes().first().copied().unwrap_or(0);
        if next != b'>' && next != b' ' && next != b'/' {
            rest = after_row;
            continue;
        }
        let Some(gt) = after_row.find('>') else {
            break;
        };
        if gt > 0 && after_row.as_bytes()[gt - 1] == b'/' {
            rest = &after_row[gt + 1..];
            continue;
        }
        let body_start = &after_row[gt + 1..];
        let Some(row_end) = body_start.find("</row>") else {
            break;
        };
        let row_body = &body_start[..row_end];
        rest = &body_start[row_end + 6..];

        total_rows = total_rows.saturating_add(1);
        if parsed_rows.len() > max_rows {
            truncated = true;
            continue;
        }

        let mut cells: Vec<String> = Vec::new();
        let mut cell_rest = row_body;
        while let Some(c_pos) = cell_rest.find("<c") {
            let after_c = &cell_rest[c_pos + 2..];
            let next_c = after_c.as_bytes().first().copied().unwrap_or(0);
            if next_c != b'>' && next_c != b' ' && next_c != b'/' {
                cell_rest = after_c;
                continue;
            }
            let Some(c_gt) = after_c.find('>') else {
                break;
            };
            let tag_header = &after_c[..c_gt];
            if c_gt > 0 && after_c.as_bytes()[c_gt - 1] == b'/' {
                cell_rest = &after_c[c_gt + 1..];
                continue;
            }
            let c_body_start = &after_c[c_gt + 1..];
            let Some(c_end) = c_body_start.find("</c>") else {
                break;
            };
            let c_body = &c_body_start[..c_end];
            cell_rest = &c_body_start[c_end + 4..];

            let col_idx = extract_attr(tag_header, "r")
                .and_then(col_index_from_ref)
                .unwrap_or(cells.len());
            if col_idx >= MAX_COLS {
                continue;
            }
            let cell_type = extract_attr(tag_header, "t").unwrap_or("");
            let value = match cell_type {
                "s" => extract_inner_tag(c_body, "v")
                    .and_then(|v| v.trim().parse::<usize>().ok())
                    .and_then(|idx| shared.get(idx))
                    .cloned()
                    .unwrap_or_default(),
                "inlineStr" => {
                    let mut combined = String::new();
                    let mut t_rest = c_body;
                    while let Some(t_inner) = extract_inner_tag(t_rest, "t") {
                        combined.push_str(&unescape_xml(t_inner));
                        if let Some(close_pos) = t_rest.find("</t>") {
                            t_rest = &t_rest[close_pos + 4..];
                        } else {
                            break;
                        }
                    }
                    combined
                }
                "b" => match extract_inner_tag(c_body, "v").map(|s| s.trim()) {
                    Some("1") => "TRUE".to_owned(),
                    Some("0") => "FALSE".to_owned(),
                    _ => String::new(),
                },
                "str" | "e" => extract_inner_tag(c_body, "v")
                    .map(unescape_xml)
                    .unwrap_or_default(),
                _ => extract_inner_tag(c_body, "v")
                    .map(|v| v.trim().to_owned())
                    .unwrap_or_default(),
            };

            if cells.len() <= col_idx {
                cells.resize(col_idx + 1, String::new());
            }
            cells[col_idx] = value;
        }

        while cells.last().is_some_and(|s| s.is_empty()) {
            cells.pop();
        }
        if !cells.is_empty() {
            parsed_rows.push(cells);
        } else {
            total_rows = total_rows.saturating_sub(1);
        }
    }

    Ok(build_table_response(parsed_rows, total_rows, truncated))
}

fn build_table_response(
    mut all_rows: Vec<Vec<String>>,
    total_rows: u32,
    truncated: bool,
) -> TablePreviewResponse {
    if all_rows.is_empty() {
        return TablePreviewResponse {
            ok: true,
            kind: "table",
            headers: vec!["Column 1".to_owned()],
            rows: Vec::new(),
            total_rows: 0,
            truncated,
        };
    }

    let col_count = all_rows
        .iter()
        .map(|r| r.len())
        .max()
        .unwrap_or(1)
        .clamp(1, MAX_COLS);

    let mut headers = all_rows.remove(0);
    headers.resize(col_count, String::new());
    for (i, h) in headers.iter_mut().enumerate() {
        if h.trim().is_empty() {
            *h = format!("Col {}", i + 1);
        }
    }

    for row in &mut all_rows {
        row.resize(col_count, String::new());
    }

    let data_total = total_rows.saturating_sub(1).max(all_rows.len() as u32);
    TablePreviewResponse {
        ok: true,
        kind: "table",
        headers,
        rows: all_rows,
        total_rows: data_total,
        truncated,
    }
}
