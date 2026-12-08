//! Enumerates installed system font family names for the appearance font picker.

#[cfg(windows)]
pub fn list_system_fonts() -> Vec<String> {
    use std::collections::BTreeMap;
    use windows::Win32::Foundation::LPARAM;
    use windows::Win32::Graphics::Gdi::{
        DEFAULT_CHARSET, EnumFontFamiliesExW, FONT_CHARSET, GetDC, LOGFONTW, ReleaseDC,
        TEXTMETRICW,
    };

    unsafe extern "system" fn enum_callback(
        lpelfe: *const LOGFONTW,
        _lpntme: *const TEXTMETRICW,
        _font_type: u32,
        lparam: LPARAM,
    ) -> i32 {
        if lpelfe.is_null() || lparam.0 == 0 {
            return 1;
        }
        let lf = unsafe { &*lpelfe };
        // Skip italic/oblique-only faces so the UI font picker only exposes upright families.
        if lf.lfItalic != 0 {
            return 1;
        }
        let map = unsafe { &mut *(lparam.0 as *mut BTreeMap<String, String>) };
        let face = &lf.lfFaceName;
        let len = face.iter().position(|&c| c == 0).unwrap_or(face.len());
        let name = String::from_utf16_lossy(&face[..len]).trim().to_owned();
        if !name.is_empty() && !name.starts_with('@') {
            let lower = name.to_lowercase();
            if !lower.ends_with(" italic") && !lower.ends_with(" oblique") {
                map.entry(lower).or_insert(name);
            }
        }
        1
    }

    let mut families: BTreeMap<String, String> = BTreeMap::new();
    unsafe {
        let hdc = GetDC(None);
        if !hdc.is_invalid() {
            let mut lf = LOGFONTW::default();
            lf.lfCharSet = FONT_CHARSET(DEFAULT_CHARSET.0 as u8);
            let lparam = LPARAM((&mut families as *mut BTreeMap<String, String>) as isize);
            let _ = EnumFontFamiliesExW(hdc, &lf, Some(enum_callback), lparam, 0);
            let _ = ReleaseDC(None, hdc);
        }
    }

    let mut result: Vec<String> = families.into_values().collect();
    result.sort_by(|a, b| a.to_lowercase().cmp(&b.to_lowercase()));
    result
}

#[cfg(not(windows))]
pub fn list_system_fonts() -> Vec<String> {
    use std::collections::BTreeMap;
    let mut families: BTreeMap<String, String> = BTreeMap::new();

    if let Ok(output) = std::process::Command::new("fc-list")
        .args([":slant=0", "family"])
        .output()
        && output.status.success()
    {
        let stdout = String::from_utf8_lossy(&output.stdout);
        for line in stdout.lines() {
            for part in line.split(',') {
                let name = part.trim();
                if !name.is_empty() && !name.starts_with('@') {
                    let lower = name.to_lowercase();
                    if !lower.ends_with(" italic") && !lower.ends_with(" oblique") {
                        families
                            .entry(lower)
                            .or_insert_with(|| name.to_owned());
                    }
                }
            }
        }
    }

    let mut result: Vec<String> = families.into_values().collect();
    result.sort_by(|a, b| a.to_lowercase().cmp(&b.to_lowercase()));
    result
}

#[cfg(test)]
mod tests {
    use super::list_system_fonts;

    #[test]
    fn lists_upright_system_fonts_without_italic_only_faces() {
        let fonts = list_system_fonts();
        assert!(!fonts.is_empty());
        assert!(
            fonts
                .iter()
                .all(|name| !name.to_lowercase().ends_with(" italic")
                    && !name.to_lowercase().ends_with(" oblique"))
        );
        #[cfg(windows)]
        assert!(
            fonts
                .iter()
                .any(|name| name.eq_ignore_ascii_case("Segoe UI")
                    || name.eq_ignore_ascii_case("Arial"))
        );
    }
}
