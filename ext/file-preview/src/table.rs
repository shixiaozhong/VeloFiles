use crate::types::TablePreview;

const MAX_COLUMNS: usize = 24;

/// Parses RFC-4180 style CSV/TSV text into a [`TablePreview`] capped at `max_rows`.
pub fn parse_delimited_table(content: &str, delimiter: char, max_rows: usize) -> TablePreview {
    let mut all_rows: Vec<Vec<String>> = Vec::new();
    let mut current_row: Vec<String> = Vec::new();
    let mut cell = String::new();
    let mut in_quotes = false;
    let mut chars = content.chars().peekable();
    let mut truncated = false;

    while let Some(ch) = chars.next() {
        if in_quotes {
            if ch == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    cell.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                cell.push(ch);
            }
        } else if ch == '"' && cell.is_empty() {
            in_quotes = true;
        } else if ch == delimiter {
            current_row.push(std::mem::take(&mut cell));
        } else if ch == '\r' || ch == '\n' {
            if ch == '\r' && chars.peek() == Some(&'\n') {
                chars.next();
            }
            current_row.push(std::mem::take(&mut cell));
            if !(current_row.len() == 1 && current_row[0].is_empty()) {
                all_rows.push(std::mem::take(&mut current_row));
            } else {
                current_row.clear();
            }
        } else {
            cell.push(ch);
        }
    }

    if !cell.is_empty() || !current_row.is_empty() {
        current_row.push(cell);
        all_rows.push(current_row);
    }

    if all_rows.is_empty() {
        return TablePreview {
            headers: Vec::new(),
            rows: Vec::new(),
            total_rows: 0,
            truncated: false,
        };
    }

    let mut headers = all_rows.remove(0);
    if headers.len() > MAX_COLUMNS {
        headers.truncate(MAX_COLUMNS);
        truncated = true;
    }
    let col_count = headers.len().max(1);
    let total_rows = all_rows.len() as u32;
    if all_rows.len() > max_rows {
        truncated = true;
    }

    let rows = all_rows
        .into_iter()
        .take(max_rows)
        .map(|mut r| {
            if r.len() > col_count {
                r.truncate(col_count);
            } else {
                while r.len() < col_count {
                    r.push(String::new());
                }
            }
            r
        })
        .collect();

    TablePreview {
        headers,
        rows,
        total_rows,
        truncated,
    }
}
