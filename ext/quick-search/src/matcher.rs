//! Query parser and ultra-fast multi-token fuzzy, acronym, substring, and Chinese pinyin matcher.

use crate::calc;

/// Explicit scope filter parsed from query prefixes (`a:`, `f:`, `d:`, `in:`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QueryScope {
    All,
    Apps,
    Files,
    Folders,
    CurrentFolder,
}

/// Parsed search query ready for hot-loop scoring.
#[derive(Debug, Clone)]
pub struct ParsedQuery {
    pub scope: QueryScope,
    pub tokens: Vec<String>,
    pub ext_filters: Vec<String>,
    pub path_mode: bool,
    pub calc_result: Option<String>,
}

/// Parses raw user input and UI scope selector into a structured [`ParsedQuery`].
pub fn parse_query(raw: &str, ui_scope: &str) -> ParsedQuery {
    let calc_result = calc::try_eval_query(raw);

    let mut scope = match ui_scope {
        "apps" => QueryScope::Apps,
        "files" => QueryScope::Files,
        "folder" => QueryScope::CurrentFolder,
        _ => QueryScope::All,
    };

    let mut trimmed = raw.trim();
    if let Some(rest) = strip_prefix_ci(trimmed, "a:")
        .or_else(|| strip_prefix_ci(trimmed, "app:"))
    {
        scope = QueryScope::Apps;
        trimmed = rest.trim();
    } else if let Some(rest) = strip_prefix_ci(trimmed, "f:")
        .or_else(|| strip_prefix_ci(trimmed, "file:"))
    {
        scope = QueryScope::Files;
        trimmed = rest.trim();
    } else if let Some(rest) = strip_prefix_ci(trimmed, "d:")
        .or_else(|| strip_prefix_ci(trimmed, "dir:"))
    {
        scope = QueryScope::Folders;
        trimmed = rest.trim();
    } else if let Some(rest) = strip_prefix_ci(trimmed, "in:") {
        scope = QueryScope::CurrentFolder;
        trimmed = rest.trim();
    }

    let mut tokens = Vec::new();
    let mut ext_filters = Vec::new();
    let mut path_mode = false;

    for part in trimmed.split_whitespace() {
        let lower = part.to_lowercase();
        if let Some(exts) = lower.strip_prefix("ext:") {
            for ext in exts.split(',') {
                let clean = ext.trim().trim_start_matches('.');
                if !clean.is_empty() {
                    ext_filters.push(clean.to_owned());
                }
            }
            continue;
        }
        if let Some(ext) = lower.strip_prefix("*.") {
            let clean = ext.trim().trim_start_matches('.');
            if !clean.is_empty() {
                ext_filters.push(clean.to_owned());
                continue;
            }
        }
        if lower.contains('\\') || lower.contains('/') {
            path_mode = true;
        }
        tokens.push(lower);
    }

    ParsedQuery {
        scope,
        tokens,
        ext_filters,
        path_mode,
        calc_result,
    }
}

fn strip_prefix_ci<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    if s.len() >= prefix.len() && s[..prefix.len()].eq_ignore_ascii_case(prefix) {
        Some(&s[prefix.len()..])
    } else {
        None
    }
}

/// Returns `true` when `ext_lower` passes the active extension filters (if any).
#[inline]
pub fn matches_ext_filter(ext_lower: &str, filters: &[String]) -> bool {
    if filters.is_empty() {
        return true;
    }
    filters.iter().any(|f| f == ext_lower)
}

/// Extracts lowercase extension slice from an already-lowercased filename without allocating.
#[inline]
pub fn ext_from_lower_name(name_lower: &str, is_dir: bool) -> &str {
    if is_dir {
        return "";
    }
    match name_lower.rfind('.') {
        Some(dot) if dot > 0 && dot + 1 < name_lower.len() => &name_lower[dot + 1..],
        _ => "",
    }
}

/// Scores a single candidate name (plus optional keywords and precomputed pinyin) against all query tokens.
///
/// Returns `None` if any token fails to match.
#[inline]
pub fn score_candidate(
    name: &str,
    name_lower: &str,
    keywords_lower: &str,
    pinyin_init: Option<&str>,
    pinyin_all: Option<&str>,
    tokens: &[String],
) -> Option<i32> {
    if tokens.is_empty() {
        return Some(0);
    }

    let mut total = 0i32;
    for tok in tokens {
        let s = score_single_token(
            name,
            name_lower,
            keywords_lower,
            pinyin_init,
            pinyin_all,
            tok,
        )?;
        total += s;
    }

    // Prefer more concise filenames when scores tie.
    let len_penalty = (name.len().min(120) as i32) / 3;
    Some(total - len_penalty)
}

#[inline]
fn score_single_token(
    name: &str,
    name_lower: &str,
    keywords_lower: &str,
    pinyin_init: Option<&str>,
    pinyin_all: Option<&str>,
    tok: &str,
) -> Option<i32> {
    // 1. Exact filename or exact stem match
    if name_lower == tok {
        return Some(1000);
    }
    if let Some(dot) = name_lower.rfind('.') {
        if dot > 0 && &name_lower[..dot] == tok {
            return Some(960);
        }
    }

    // 2. Prefix match on filename
    if name_lower.starts_with(tok) {
        return Some(820);
    }

    // 3. Contiguous substring match on filename (bonus if at word boundary)
    if let Some(pos) = name_lower.find(tok) {
        let boundary_bonus = if is_word_boundary(name_lower, pos) {
            110
        } else {
            0
        };
        let pos_penalty = (pos.min(40) as i32) * 3;
        return Some(620 + boundary_bonus - pos_penalty);
    }

    // 4. Chinese Pinyin initials match (e.g. "zhmx" -> "展会模型.stl")
    if let Some(py) = pinyin_init {
        if py == tok {
            return Some(760);
        }
        if py.starts_with(tok) {
            return Some(700);
        }
        if let Some(pos) = py.find(tok) {
            return Some(560 - (pos.min(20) as i32) * 4);
        }
    }

    // 5. Full Chinese Pinyin match (e.g. "zhan" -> "展会")
    if let Some(py_all) = pinyin_all {
        if py_all.starts_with(tok) {
            return Some(650);
        }
        if let Some(pos) = py_all.find(tok) {
            return Some(510 - (pos.min(30) as i32) * 2);
        }
    }

    // 6. Keyword / subtitle match (used for Apps & system tools)
    if !keywords_lower.is_empty() && keywords_lower.contains(tok) {
        return Some(540);
    }

    // 7. Acronym / CamelCase / word-initial match (e.g. "qlm" -> "QuickLookModal.tsx").
    // Skip scattered subsequence when the user typed an explicit filename with extension (contains `.`)
    // so queries like "Plater.cpp" do not match unrelated names like "StripDuplicateBenchmark.cpp".
    if tok.is_ascii() && !tok.contains('.') && tok.len() >= 2 && tok.len() <= 16 {
        if let Some(score) = match_acronym_or_subseq(name, name_lower, tok) {
            return Some(score);
        }
    }

    None
}

#[inline]
fn is_word_boundary(s: &str, byte_idx: usize) -> bool {
    if byte_idx == 0 {
        return true;
    }
    matches!(
        s.as_bytes()[byte_idx - 1],
        b' ' | b'_' | b'-' | b'.' | b'\\' | b'/' | b'(' | b'['
    )
}

/// Fast ASCII CamelCase / word-initial acronym matcher (e.g. `"qlm"` -> `"QuickLookModal.tsx"`,
/// `"vsc"` -> `"Visual Studio Code"`).
///
/// Only matches word/CamelCase boundary initials (or tight consecutive runs starting at a boundary)
/// so ordinary words like `"preset"` do not falsely match unrelated phrases like
/// `"Strawberry Perl Release Notes"`.
fn match_acronym_or_subseq(name: &str, name_lower: &str, tok: &str) -> Option<i32> {
    let t_bytes = tok.as_bytes();
    let n_bytes = name_lower.as_bytes();
    let orig_bytes = name.as_bytes();
    if t_bytes.len() > n_bytes.len() {
        return None;
    }

    let mut ti = 0usize;
    let mut score = 280i32;
    let mut prev_match: Option<usize> = None;
    let mut boundary_hits = 0usize;
    let mut adjacent_hits = 0usize;

    for (ni, &nb) in n_bytes.iter().enumerate() {
        if nb != t_bytes[ti] {
            continue;
        }
        let is_boundary = ni == 0
            || matches!(
                n_bytes[ni - 1],
                b' ' | b'_' | b'-' | b'.' | b'(' | b'['
            )
            || (ni < orig_bytes.len()
                && orig_bytes[ni].is_ascii_uppercase()
                && !orig_bytes[ni - 1].is_ascii_uppercase());

        let is_adjacent = prev_match.is_some_and(|p| ni == p + 1);

        // Require every matched character to be either a word/CamelCase boundary or immediately
        // adjacent to the previous matched character — eliminates scattered noise across words.
        if !is_boundary && !is_adjacent {
            continue;
        }

        if is_boundary {
            score += 55;
            boundary_hits += 1;
        }
        if is_adjacent {
            score += 32;
            adjacent_hits += 1;
        } else if let Some(prev) = prev_match {
            let gap = ni - prev;
            score -= (gap.min(12) as i32) * 2;
        } else if ni == 0 {
            score += 40;
        }

        prev_match = Some(ni);
        ti += 1;
        if ti == t_bytes.len() {
            // Leading full word-initial acronym (e.g. "vs" -> "Visual Studio", "bs" -> "Bambu Studio")
            // outranks a late trailing substring like "Developer PowerShell for VS".
            if boundary_hits == t_bytes.len() {
                let starts_at_zero = n_bytes.first() == t_bytes.first();
                let bonus = if starts_at_zero { 300 } else { 180 };
                return Some((score + bonus).max(120));
            }
            if boundary_hits >= 2 && (boundary_hits + adjacent_hits) >= t_bytes.len() {
                let starts_at_zero = n_bytes.first() == t_bytes.first();
                let bonus = if starts_at_zero { 120 } else { 0 };
                return Some((score + bonus).max(100));
            }
            return None;
        }
    }

    None
}
