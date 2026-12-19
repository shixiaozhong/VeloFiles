//! Word `.docx` document parser producing clean Markdown preview from `word/document.xml`.

use std::fs::File;
use std::io::Read;
use std::path::Path;

use serde::Serialize;
use zip::ZipArchive;

use crate::tabular::unescape_xml;

const MAX_DOCX_XML_BYTES: usize = 8 * 1024 * 1024;
const MAX_MARKDOWN_CHARS: usize = 64 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkdownPreviewResponse {
    pub ok: bool,
    pub kind: &'static str,
    pub content: String,
    pub truncated: bool,
}

fn extract_paragraph_text(p_xml: &str) -> String {
    let mut out = String::new();
    let mut rest = p_xml;
    while !rest.is_empty() {
        let next_t = rest.find("<w:t");
        let next_tab = rest.find("<w:tab");
        let next_br = rest.find("<w:br");
        let earliest = [
            next_t.map(|i| (i, 0u8)),
            next_tab.map(|i| (i, 1u8)),
            next_br.map(|i| (i, 2u8)),
        ]
        .into_iter()
        .flatten()
        .min_by_key(|(i, _)| *i);

        let Some((pos, kind)) = earliest else {
            break;
        };
        rest = &rest[pos..];
        match kind {
            0 => {
                let after = &rest[4..];
                let ch = after.as_bytes().first().copied().unwrap_or(0);
                if ch != b'>' && ch != b' ' && ch != b'/' {
                    rest = after;
                    continue;
                }
                let Some(gt) = after.find('>') else { break };
                if gt > 0 && after.as_bytes()[gt - 1] == b'/' {
                    rest = &after[gt + 1..];
                    continue;
                }
                let content_start = &after[gt + 1..];
                let Some(close) = content_start.find("</w:t>") else {
                    break;
                };
                out.push_str(&unescape_xml(&content_start[..close]));
                rest = &content_start[close + 6..];
            }
            1 => {
                out.push('\t');
                if let Some(gt) = rest.find('>') {
                    rest = &rest[gt + 1..];
                } else {
                    break;
                }
            }
            _ => {
                out.push('\n');
                if let Some(gt) = rest.find('>') {
                    rest = &rest[gt + 1..];
                } else {
                    break;
                }
            }
        }
    }
    out
}

fn detect_heading_level(p_xml: &str) -> Option<usize> {
    let pos = p_xml.find("<w:pStyle")?;
    let after = &p_xml[pos..];
    let gt = after.find('>')?;
    let tag = &after[..gt];
    let needle = "w:val=\"";
    let v_pos = tag.find(needle)?;
    let val_rest = &tag[v_pos + needle.len()..];
    let v_end = val_rest.find('"')?;
    let val = &val_rest[..v_end];
    if val.eq_ignore_ascii_case("Title") {
        return Some(1);
    }
    if val.eq_ignore_ascii_case("Subtitle") {
        return Some(2);
    }
    let lower = val.to_ascii_lowercase();
    if let Some(num) = lower.strip_prefix("heading") {
        if let Ok(lvl) = num.trim().parse::<usize>() {
            return Some(lvl.clamp(1, 6));
        }
    }
    None
}

fn parse_table_to_markdown(tbl_xml: &str) -> String {
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut rest = tbl_xml;
    while let Some(tr_pos) = rest.find("<w:tr") {
        let after = &rest[tr_pos + 5..];
        let ch = after.as_bytes().first().copied().unwrap_or(0);
        if ch != b'>' && ch != b' ' {
            rest = after;
            continue;
        }
        let Some(gt) = after.find('>') else { break };
        let body = &after[gt + 1..];
        let Some(tr_end) = body.find("</w:tr>") else {
            break;
        };
        let tr_body = &body[..tr_end];
        rest = &body[tr_end + 7..];

        let mut cells: Vec<String> = Vec::new();
        let mut c_rest = tr_body;
        while let Some(tc_pos) = c_rest.find("<w:tc") {
            let tc_after = &c_rest[tc_pos + 5..];
            let tc_ch = tc_after.as_bytes().first().copied().unwrap_or(0);
            if tc_ch != b'>' && tc_ch != b' ' {
                c_rest = tc_after;
                continue;
            }
            let Some(tc_gt) = tc_after.find('>') else {
                break;
            };
            let tc_body_start = &tc_after[tc_gt + 1..];
            let Some(tc_end) = tc_body_start.find("</w:tc>") else {
                break;
            };
            let cell_text = extract_paragraph_text(&tc_body_start[..tc_end])
                .replace('|', "\\|")
                .replace('\n', " ")
                .trim()
                .to_owned();
            cells.push(cell_text);
            c_rest = &tc_body_start[tc_end + 7..];
        }
        if !cells.is_empty() {
            rows.push(cells);
        }
    }

    if rows.is_empty() {
        return String::new();
    }
    let cols = rows.iter().map(|r| r.len()).max().unwrap_or(1).max(1);
    let mut md = String::new();
    for (idx, mut row) in rows.into_iter().enumerate() {
        row.resize(cols, String::new());
        md.push('|');
        for cell in &row {
            md.push(' ');
            md.push_str(cell);
            md.push_str(" |");
        }
        md.push('\n');
        if idx == 0 {
            md.push('|');
            for _ in 0..cols {
                md.push_str(" --- |");
            }
            md.push('\n');
        }
    }
    md
}

pub fn parse_docx_file(path: &Path) -> Result<MarkdownPreviewResponse, String> {
    let file =
        File::open(path).map_err(|e| format!("Failed to open “{}”: {e}", path.display()))?;
    let mut archive =
        ZipArchive::new(file).map_err(|e| format!("Invalid DOCX archive: {e}"))?;
    let entry = archive
        .by_name("word/document.xml")
        .map_err(|_| "DOCX archive is missing word/document.xml.".to_owned())?;
    let mut buf = Vec::new();
    entry
        .take(MAX_DOCX_XML_BYTES as u64)
        .read_to_end(&mut buf)
        .map_err(|e| format!("Failed to read word/document.xml: {e}"))?;
    let xml = String::from_utf8_lossy(&buf);

    let body = if let Some(b_pos) = xml.find("<w:body") {
        let after = &xml[b_pos..];
        if let Some(gt) = after.find('>') {
            let start = &after[gt + 1..];
            start
                .find("</w:body>")
                .map(|e| &start[..e])
                .unwrap_or(start)
        } else {
            &xml
        }
    } else {
        &xml
    };

    let mut md = String::new();
    let mut truncated = false;
    let mut rest = body;

    while !rest.is_empty() {
        if md.len() >= MAX_MARKDOWN_CHARS {
            truncated = true;
            break;
        }
        let next_p = rest.find("<w:p");
        let next_tbl = rest.find("<w:tbl");
        let earliest = match (next_p, next_tbl) {
            (Some(p), Some(t)) => {
                if p < t {
                    Some((p, false))
                } else {
                    Some((t, true))
                }
            }
            (Some(p), None) => Some((p, false)),
            (None, Some(t)) => Some((t, true)),
            (None, None) => None,
        };

        let Some((pos, is_table)) = earliest else {
            break;
        };
        rest = &rest[pos..];

        if is_table {
            let after = &rest[6..];
            let ch = after.as_bytes().first().copied().unwrap_or(0);
            if ch != b'>' && ch != b' ' {
                rest = after;
                continue;
            }
            let Some(gt) = after.find('>') else { break };
            let tbl_start = &after[gt + 1..];
            let Some(tbl_end) = tbl_start.find("</w:tbl>") else {
                break;
            };
            let tbl_md = parse_table_to_markdown(&tbl_start[..tbl_end]);
            if !tbl_md.is_empty() {
                if !md.is_empty() {
                    md.push('\n');
                }
                md.push_str(&tbl_md);
            }
            rest = &tbl_start[tbl_end + 8..];
        } else {
            let after = &rest[4..];
            let ch = after.as_bytes().first().copied().unwrap_or(0);
            if ch != b'>' && ch != b' ' && ch != b'/' {
                rest = after;
                continue;
            }
            let Some(gt) = after.find('>') else { break };
            if gt > 0 && after.as_bytes()[gt - 1] == b'/' {
                rest = &after[gt + 1..];
                continue;
            }
            let p_start = &after[gt + 1..];
            let Some(p_end) = p_start.find("</w:p>") else {
                break;
            };
            let p_body = &p_start[..p_end];
            rest = &p_start[p_end + 6..];

            let text = extract_paragraph_text(p_body);
            let trimmed = text.trim();
            if trimmed.is_empty() {
                continue;
            }
            if !md.is_empty() {
                md.push_str("\n\n");
            }
            if let Some(level) = detect_heading_level(p_body) {
                for _ in 0..level {
                    md.push('#');
                }
                md.push(' ');
                md.push_str(trimmed);
            } else if p_body.contains("<w:numPr>") {
                md.push_str("- ");
                md.push_str(trimmed);
            } else {
                md.push_str(trimmed);
            }
        }
    }

    if md.trim().is_empty() {
        md = "(Empty Word document)".to_owned();
    }

    Ok(MarkdownPreviewResponse {
        ok: true,
        kind: "markdown",
        content: md,
        truncated,
    })
}
