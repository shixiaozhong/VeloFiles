use pinyin::ToPinyin;

/// Returns `true` when `s` contains any CJK Unified Ideograph character.
#[inline]
pub fn has_cjk(s: &str) -> bool {
    s.chars().any(|c| {
        matches!(
            c as u32,
            0x4E00..=0x9FFF | 0x3400..=0x4DBF | 0xF900..=0xFAFF
        )
    })
}

/// Computes compact lowercase Chinese pinyin initials for `s` (e.g. `"展会模型.stl"` -> `"zhmx"`).
///
/// Non-CJK ASCII alphanumeric characters are preserved inline so mixed names like
/// `"2026展会Model"` produce `"2026zhmodel"`. Returns `None` when `s` has no CJK characters.
pub fn pinyin_initials(s: &str) -> Option<Box<str>> {
    if s.is_ascii() || !has_cjk(s) {
        return None;
    }
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        if let Some(py) = ch.to_pinyin() {
            if let Some(first) = py.plain().chars().next() {
                out.push(first);
            }
        } else if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
        }
    }
    if out.is_empty() {
        None
    } else {
        Some(out.into_boxed_str())
    }
}

/// Computes full lowercase Chinese pinyin string (no tones/spaces) for `s`.
/// Only called lazily for candidate refinement or small app lists.
pub fn pinyin_full(s: &str) -> Option<Box<str>> {
    if s.is_ascii() || !has_cjk(s) {
        return None;
    }
    let mut out = String::with_capacity(s.len() * 2);
    for ch in s.chars() {
        if let Some(py) = ch.to_pinyin() {
            out.push_str(py.plain());
        } else if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
        }
    }
    if out.is_empty() {
        None
    } else {
        Some(out.into_boxed_str())
    }
}
