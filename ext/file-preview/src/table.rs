use crate::types::TablePreview;

const MAX_COLUMNS: usize = 48;

pub fn read_limit(max_bytes: u32) -> usize {
    (max_bytes as usize).clamp(256, 4 * 1024 * 1024)
}

pub fn delimiter(ext: &str) -> Option<char> {
    match ext {
        "csv" => Some(','),
        "tsv" => Some('\t'),
        _ => None,
    }
}

/// Count all records in the input window but retain only the header and visible cells.
pub fn parse_delimited_table(
    content: &str,
    delimiter: char,
    max_rows: Option<u32>,
    mut truncated: bool,
) -> TablePreview {
    let max_rows = max_rows.unwrap_or(250).clamp(1, 1000) as usize;
    let mut records = Vec::new();
    let mut count = 0usize;
    let mut row = Vec::new();
    let mut column = 0;
    let mut cell = String::new();
    let mut quoted = false;
    let mut started = false;
    let mut chars = content
        .strip_prefix('\u{feff}')
        .unwrap_or(content)
        .chars()
        .peekable();

    loop {
        let ch = chars.next();
        let keep = count <= max_rows && column < MAX_COLUMNS;
        if let Some(c) = ch {
            if quoted {
                if c != '"' {
                    if keep {
                        cell.push(c);
                    }
                } else if chars.next_if_eq(&'"').is_some() {
                    if keep {
                        cell.push('"');
                    }
                } else {
                    quoted = false;
                }
                continue;
            }
            if c == '"' && !started {
                quoted = true;
                started = true;
                continue;
            }
            if c != delimiter && c != '\r' && c != '\n' {
                started = true;
                if keep {
                    cell.push(c);
                }
                continue;
            }
            if c == '\r' {
                chars.next_if_eq(&'\n');
            }
        }

        // Skip blank lines, but preserve empty quoted cells and trailing delimiters.
        if started || column > 0 || ch == Some(delimiter) {
            if keep {
                row.push(std::mem::take(&mut cell));
            } else {
                truncated = true;
            }
            started = false;
            if ch == Some(delimiter) {
                column += 1;
                continue;
            }
            column = 0;
            if count <= max_rows {
                records.push(std::mem::take(&mut row));
            }
            count += 1;
        }
        if ch.is_none() {
            break;
        }
    }

    let width = records.iter().map(Vec::len).max().unwrap_or(0);
    let mut rows = records.into_iter();
    let mut headers = rows.next().unwrap_or_default();
    headers.resize(width, String::new());
    // The table view supplies localized labels for unnamed columns.
    for header in &mut headers {
        if header.trim().is_empty() {
            header.clear();
        }
    }
    let rows = rows
        .map(|mut row| {
            row.resize(width, String::new());
            row
        })
        .collect();
    TablePreview {
        headers,
        rows,
        total_rows: count.saturating_sub(1) as u32,
        truncated,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quoted_cells_bom_and_uneven_rows() {
        let data = parse_delimited_table(
            "\u{feff}A,B\r\n\"x,y\",\"\"\"z\"\"\n2\",extra\r\n\nlast,",
            ',',
            None,
            false,
        );
        assert_eq!(data.headers, ["A", "B", ""]);
        assert_eq!(data.rows[0], ["x,y", "\"z\"\n2", "extra"]);
        assert_eq!(data.rows[1], ["last", "", ""]);
        assert_eq!(data.total_rows, 2);
        assert!(!data.truncated);
    }

    #[test]
    fn bounded_columns_rows_and_bytes() {
        let wide = (0..50)
            .map(|i| i.to_string())
            .collect::<Vec<_>>()
            .join("\t");
        let data =
            parse_delimited_table(&format!("{wide}\n{wide}\n1\t2\n3\t4"), '\t', Some(1), false);
        assert_eq!(data.headers.len(), 48);
        assert_eq!(data.rows.len(), 1);
        assert_eq!(data.rows[0].len(), 48);
        assert_eq!(data.total_rows, 3);
        assert!(data.truncated);
        let quoted = parse_delimited_table("a,b\n1,2\n3,\"multi\nline\"\n4,", ',', Some(1), false);
        assert_eq!(quoted.total_rows, 3);
        assert_eq!(quoted.rows.len(), 1);
        assert!(quoted.truncated);
        assert!(parse_delimited_table("a\n1", ',', None, true).truncated);
        assert_eq!(read_limit(u32::MAX), 4 * 1024 * 1024);
    }
}
