use std::path::Path;

use crate::inspect::path_to_file_url;

/// Rewrites relative image references in Markdown (`![alt](rel/path)` and `<img ... src="rel/path">`)
/// to `file:///` URLs when the referenced file exists relative to `md_path`'s parent directory.
pub fn resolve_relative_images(markdown: &str, md_path: &Path) -> String {
    let Some(base_dir) = md_path.parent() else {
        return markdown.to_owned();
    };
    let step1 = rewrite_md_images(markdown, base_dir);
    rewrite_html_img_src(&step1, base_dir)
}

fn is_relative_asset(url: &str) -> bool {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    !(lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("file://")
        || lower.starts_with("data:")
        || lower.starts_with("mailto:")
        || trimmed.starts_with('#')
        || trimmed.starts_with('/'))
}

fn resolve_url(raw: &str, base_dir: &Path) -> Option<String> {
    let trimmed = raw.trim().trim_matches(|c| c == '<' || c == '>');
    if !is_relative_asset(trimmed) {
        return None;
    }
    // Strip optional query/fragment like `img.png?raw=true`
    let path_only = trimmed.split(['?', '#']).next().unwrap_or(trimmed);
    let candidate = base_dir.join(path_only);
    if candidate.is_file() {
        let canonical = candidate.canonicalize().unwrap_or(candidate);
        let cleaned = canonical
            .to_string_lossy()
            .strip_prefix(r"\\?\")
            .map(str::to_owned)
            .unwrap_or_else(|| canonical.to_string_lossy().into_owned());
        Some(path_to_file_url(&cleaned))
    } else {
        None
    }
}

fn rewrite_md_images(input: &str, base_dir: &Path) -> String {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;

    while i < bytes.len() {
        if bytes[i] == b'!' && i + 1 < bytes.len() && bytes[i + 1] == b'[' {
            if let Some(close_bracket) = input[i + 2..].find(']') {
                let after_bracket = i + 2 + close_bracket + 1;
                if after_bracket < bytes.len() && bytes[after_bracket] == b'(' {
                    if let Some(close_paren) = input[after_bracket + 1..].find(')') {
                        let inner = &input[after_bracket + 1..after_bracket + 1 + close_paren];
                        // Split optional title: `path "title"`
                        let (url_part, rest_part) = match inner.trim_start().find(char::is_whitespace) {
                            Some(ws) => {
                                let trimmed = inner.trim_start();
                                (&trimmed[..ws], &trimmed[ws..])
                            }
                            None => (inner.trim(), ""),
                        };
                        if let Some(resolved) = resolve_url(url_part, base_dir) {
                            out.push_str(&input[i..after_bracket + 1]);
                            out.push_str(&resolved);
                            out.push_str(rest_part);
                            out.push(')');
                            i = after_bracket + 1 + close_paren + 1;
                            continue;
                        }
                    }
                }
            }
        }
        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }

    out
}

fn rewrite_html_img_src(input: &str, base_dir: &Path) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;

    while let Some(pos) = rest.find("<img") {
        out.push_str(&rest[..pos]);
        let tag_start = &rest[pos..];
        let Some(tag_end) = tag_start.find('>') else {
            out.push_str(tag_start);
            return out;
        };
        let tag = &tag_start[..=tag_end];
        out.push_str(&rewrite_src_attr(tag, base_dir));
        rest = &tag_start[tag_end + 1..];
    }
    out.push_str(rest);
    out
}

fn rewrite_src_attr(tag: &str, base_dir: &Path) -> String {
    for quote in ['"', '\''] {
        let needle = format!("src={quote}");
        if let Some(idx) = tag.find(&needle) {
            let val_start = idx + needle.len();
            if let Some(rel_end) = tag[val_start..].find(quote) {
                let raw_url = &tag[val_start..val_start + rel_end];
                if let Some(resolved) = resolve_url(raw_url, base_dir) {
                    let mut rebuilt = String::with_capacity(tag.len() + resolved.len());
                    rebuilt.push_str(&tag[..val_start]);
                    rebuilt.push_str(&resolved);
                    rebuilt.push_str(&tag[val_start + rel_end..]);
                    return rebuilt;
                }
            }
        }
    }
    tag.to_owned()
}
