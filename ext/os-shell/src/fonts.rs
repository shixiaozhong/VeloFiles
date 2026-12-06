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
        let map = unsafe { &mut *(lparam.0 as *mut BTreeMap<String, String>) };
        let face = unsafe { &(*lpelfe).lfFaceName };
        let len = face.iter().position(|&c| c == 0).unwrap_or(face.len());
        let name = String::from_utf16_lossy(&face[..len]).trim().to_owned();
        if !name.is_empty() && !name.starts_with('@') {
            map.entry(name.to_lowercase()).or_insert(name);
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
        .args([":", "family"])
        .output()
        && output.status.success()
    {
        let stdout = String::from_utf8_lossy(&output.stdout);
        for line in stdout.lines() {
            for part in line.split(',') {
                let name = part.trim();
                if !name.is_empty() && !name.starts_with('@') {
                    families
                        .entry(name.to_lowercase())
                        .or_insert_with(|| name.to_owned());
                }
            }
        }
    }

    let mut result: Vec<String> = families.into_values().collect();
    result.sort_by(|a, b| a.to_lowercase().cmp(&b.to_lowercase()));
    result
}
