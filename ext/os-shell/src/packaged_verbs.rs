//! Windows 11 packaged app context menu commands (`IExplorerCommand`).
//!
//! Modern apps (Notepad++, NanaZip, PowerToys, VS Code, Windows Photos, etc.) declare their
//! Windows 11 context-menu verbs in `AppxManifest.xml` under `windows.fileExplorerContextMenus`.
//! Classic `IContextMenu` does not include these verbs; we discover them from the user's installed
//! package registry (cached for 60s), instantiate `IExplorerCommand` on the STA shell thread, and
//! merge them alongside classic shell extensions.

use std::path::{Path, PathBuf};

/// One verb declared in an installed package's `AppxManifest.xml`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DeclaredVerb {
    pub clsid_str: String,
    pub types: Vec<String>,
    pub package_full: String,
    pub package_root: PathBuf,
}

fn attr<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let mut rest = tag;
    while let Some(i) = rest.find(name) {
        let before = rest[..i].chars().last();
        let after = &rest[i + name.len()..];
        if before.is_some_and(|c| c.is_whitespace())
            && let Some(v) = after.trim_start().strip_prefix('=')
        {
            let v = v.trim_start();
            let q = v.chars().next()?;
            if q == '"' || q == '\'' {
                let v = &v[1..];
                return v.find(q).map(|end| &v[..end]);
            }
        }
        rest = after;
    }
    None
}

fn tag_name(tag: &str) -> (&str, bool) {
    let closing = tag.starts_with('/');
    let t = tag.trim_start_matches('/');
    let name = t
        .split(|c: char| c.is_whitespace() || c == '/' || c == '>')
        .next()
        .unwrap_or("");
    (name.rsplit(':').next().unwrap_or(name), closing)
}

/// Parses `windows.fileExplorerContextMenus` extensions out of an `AppxManifest.xml`.
pub fn parse_manifest(xml: &str) -> Vec<DeclaredVerb> {
    let mut out: Vec<DeclaredVerb> = Vec::new();
    let mut in_menus = false;
    let mut item_type: Option<String> = None;
    let mut rest = xml;
    while let Some(start) = rest.find('<') {
        let Some(len) = rest[start..].find('>') else {
            break;
        };
        let tag = &rest[start + 1..start + len];
        rest = &rest[start + len + 1..];
        let (name, closing) = tag_name(tag);
        match (name, closing) {
            ("Extension", false)
                if attr(tag, "Category") == Some("windows.fileExplorerContextMenus") =>
            {
                in_menus = true;
            }
            ("Extension", true) => {
                in_menus = false;
                item_type = None;
            }
            ("ItemType", false) if in_menus => {
                item_type = attr(tag, "Type").map(str::to_string);
            }
            ("ItemType", true) => {
                item_type = None;
            }
            ("Verb", false) if in_menus => {
                let (Some(t), Some(raw_id)) = (item_type.clone(), attr(tag, "Clsid")) else {
                    continue;
                };
                let norm_id = raw_id
                    .trim()
                    .trim_matches(|c| c == '{' || c == '}')
                    .to_ascii_lowercase();
                if norm_id.len() != 36 {
                    continue;
                }
                match out.iter_mut().find(|d| d.clsid_str == norm_id) {
                    Some(d) if !d.types.iter().any(|x| x.eq_ignore_ascii_case(&t)) => {
                        d.types.push(t);
                    }
                    Some(_) => {}
                    None => out.push(DeclaredVerb {
                        clsid_str: norm_id,
                        types: vec![t],
                        package_full: String::new(),
                        package_root: PathBuf::new(),
                    }),
                }
            }
            _ => {}
        }
    }
    out
}

/// Splits `Name_1.2.3.4_x64__publisher` into `("Name_publisher", [1, 2, 3, 4])`.
pub fn family_and_version(full: &str) -> Option<(String, Vec<u32>)> {
    let parts: Vec<&str> = full.split('_').collect();
    if parts.len() != 5 {
        return None;
    }
    let version = parts[1].split('.').map(|n| n.parse().unwrap_or(0)).collect();
    Some((format!("{}_{}", parts[0], parts[4]), version))
}

/// Keeps only the highest-version package per family.
pub fn newest_of_each(full_names: Vec<String>) -> Vec<String> {
    let mut best: Vec<(String, Vec<u32>, String)> = Vec::new();
    for f in full_names {
        let Some((family, version)) = family_and_version(&f) else {
            continue;
        };
        match best.iter_mut().find(|(fam, ..)| *fam == family) {
            Some(b) if version > b.1 => *b = (family, version, f),
            Some(_) => {}
            None => best.push((family, version, f)),
        }
    }
    best.into_iter().map(|(.., f)| f).collect()
}

/// Returns whether a verb declared for `types` applies to `items` / `background`.
pub fn applies(types: &[String], items: &[PathBuf], background: bool) -> bool {
    let has = |t: &str| types.iter().any(|x| x.eq_ignore_ascii_case(t));
    if background {
        return has(r"Directory\Background");
    }
    !items.is_empty()
        && items.iter().all(|p| {
            if p.parent().is_none() {
                return has("Drive") || has("Directory");
            }
            if p.is_dir() {
                return has("Directory") || has("Folder");
            }
            has("*")
                || p.extension()
                    .is_some_and(|e| has(&format!(".{}", e.to_string_lossy())))
        })
}

#[cfg(windows)]
mod win {
    use super::*;
    use std::sync::Mutex;
    use std::time::{Duration, Instant};

    use windows::Win32::System::Com::{
        CLSCTX_INPROC_SERVER, CLSCTX_LOCAL_SERVER, CoCreateInstance, CoTaskMemFree,
    };
    use windows::Win32::System::Registry::{
        HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, RRF_RT_REG_SZ, RegCloseKey,
        RegEnumKeyExW, RegEnumValueW, RegGetValueW, RegOpenKeyExW,
    };
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;
    use windows::Win32::UI::Shell::{
        ExtractIconExW, IExplorerCommand, ILCreateFromPathW, ILFree, IShellItemArray,
        SHCreateShellItemArrayFromIDLists, SHLoadIndirectString,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        ASFW_ANY, AllowSetForegroundWindow, DestroyIcon, HICON,
    };
    use windows::core::{GUID, PCWSTR, PWSTR};

    const PACKAGES_KEY: &str =
        r"Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\Repository\Packages";
    const BLOCKED_KEY: &str =
        r"Software\Microsoft\Windows\CurrentVersion\Shell Extensions\Blocked";

    /// Windows Terminal's "Open in Terminal" CLSIDs (VeloFiles already has built-in Open in Terminal).
    const TERMINAL_HERE: [&str; 3] = [
        "9f156763-7844-4dc4-b2b1-901f640f5155",
        "02db545a-3e20-46de-83a5-1329b1e88b6b",
        "52065414-e077-47ec-a3ac-1cc5455e1b54",
    ];

    const ECS_DISABLED: u32 = 0x1;
    const ECS_HIDDEN: u32 = 0x2;
    const ECF_HASSUBCOMMANDS: u32 = 0x1;
    const ECF_HIDELABEL: u32 = 0x2;
    const ECF_ISSEPARATOR: u32 = 0x8;

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn from_wide(buf: &[u16]) -> String {
        let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        String::from_utf16_lossy(&buf[..end])
    }

    fn parse_guid_str(s: &str) -> Option<GUID> {
        let clean = s.trim().trim_matches(|c| c == '{' || c == '}');
        let parts: Vec<&str> = clean.split('-').collect();
        if parts.len() != 5
            || parts[0].len() != 8
            || parts[1].len() != 4
            || parts[2].len() != 4
            || parts[3].len() != 4
            || parts[4].len() != 12
        {
            return None;
        }
        let d1 = u32::from_str_radix(parts[0], 16).ok()?;
        let d2 = u16::from_str_radix(parts[1], 16).ok()?;
        let d3 = u16::from_str_radix(parts[2], 16).ok()?;
        let mut d4 = [0u8; 8];
        let tail = format!("{}{}", parts[3], parts[4]);
        for i in 0..8 {
            d4[i] = u8::from_str_radix(&tail[i * 2..i * 2 + 2], 16).ok()?;
        }
        Some(GUID::from_values(d1, d2, d3, d4))
    }

    struct Cache {
        at: Instant,
        declared: Vec<DeclaredVerb>,
    }

    static CACHE: Mutex<Option<Cache>> = Mutex::new(None);
    const CACHE_TTL: Duration = Duration::from_secs(60);

    fn reg_subkeys(hive: HKEY, path: &str) -> Vec<String> {
        let mut hkey = HKEY::default();
        let w = wide(path);
        if unsafe { RegOpenKeyExW(hive, PCWSTR(w.as_ptr()), 0, KEY_READ, &mut hkey) }.is_err() {
            return Vec::new();
        }
        let mut out = Vec::new();
        let mut idx = 0u32;
        let mut buf = [0u16; 512];
        loop {
            let mut len = buf.len() as u32;
            let res = unsafe {
                RegEnumKeyExW(
                    hkey,
                    idx,
                    PWSTR(buf.as_mut_ptr()),
                    &mut len,
                    None,
                    PWSTR::null(),
                    None,
                    None,
                )
            };
            if res.is_err() {
                break;
            }
            out.push(String::from_utf16_lossy(&buf[..len as usize]));
            idx += 1;
        }
        let _ = unsafe { RegCloseKey(hkey) };
        out
    }

    fn reg_string(hive: HKEY, subkey: &str, value_name: &str) -> Option<String> {
        let mut hkey = HKEY::default();
        let ws = wide(subkey);
        unsafe { RegOpenKeyExW(hive, PCWSTR(ws.as_ptr()), 0, KEY_READ, &mut hkey) }
            .ok()
            .ok()?;
        let wv = wide(value_name);
        let mut buf = [0u16; 1024];
        let mut cb = (buf.len() * 2) as u32;
        let ok = unsafe {
            RegGetValueW(
                hkey,
                PCWSTR::null(),
                PCWSTR(wv.as_ptr()),
                RRF_RT_REG_SZ,
                None,
                Some(buf.as_mut_ptr() as *mut _),
                Some(&mut cb),
            )
        }
        .is_ok();
        let _ = unsafe { RegCloseKey(hkey) };
        if !ok {
            return None;
        }
        let s = from_wide(&buf);
        if s.is_empty() { None } else { Some(s) }
    }

    fn reg_value_names(hive: HKEY, path: &str) -> Vec<String> {
        let mut hkey = HKEY::default();
        let w = wide(path);
        if unsafe { RegOpenKeyExW(hive, PCWSTR(w.as_ptr()), 0, KEY_READ, &mut hkey) }.is_err() {
            return Vec::new();
        }
        let mut out = Vec::new();
        let mut idx = 0u32;
        let mut buf = [0u16; 256];
        loop {
            let mut len = buf.len() as u32;
            let res = unsafe {
                RegEnumValueW(
                    hkey,
                    idx,
                    PWSTR(buf.as_mut_ptr()),
                    &mut len,
                    None,
                    None,
                    None,
                    None,
                )
            };
            if res.is_err() {
                break;
            }
            out.push(String::from_utf16_lossy(&buf[..len as usize]));
            idx += 1;
        }
        let _ = unsafe { RegCloseKey(hkey) };
        out
    }

    fn blocked_clsids() -> Vec<String> {
        let mut out = Vec::new();
        for hive in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
            for name in reg_value_names(hive, BLOCKED_KEY) {
                let norm = name
                    .trim()
                    .trim_matches(|c| c == '{' || c == '}')
                    .to_ascii_lowercase();
                if norm.len() == 36 {
                    out.push(norm);
                }
            }
        }
        out
    }

    pub fn declared_verbs() -> Vec<DeclaredVerb> {
        let mut guard = CACHE.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(c) = guard.as_ref().filter(|c| c.at.elapsed() < CACHE_TTL) {
            return c.declared.clone();
        }
        let subkeys = reg_subkeys(HKEY_CURRENT_USER, PACKAGES_KEY);
        let mut out: Vec<DeclaredVerb> = Vec::new();
        for full in newest_of_each(subkeys) {
            let key_path = format!(r"{PACKAGES_KEY}\{full}");
            let Some(root) = reg_string(HKEY_CURRENT_USER, &key_path, "PackageRootFolder") else {
                continue;
            };
            let manifest_path = Path::new(&root).join("AppxManifest.xml");
            let Ok(xml) = std::fs::read_to_string(&manifest_path) else {
                continue;
            };
            if !xml.contains("windows.fileExplorerContextMenus") {
                continue;
            }
            for mut d in parse_manifest(&xml) {
                if !out.iter().any(|o| o.clsid_str == d.clsid_str) {
                    d.package_full = full.clone();
                    d.package_root = PathBuf::from(&root);
                    out.push(d);
                }
            }
        }
        *guard = Some(Cache {
            at: Instant::now(),
            declared: out.clone(),
        });
        out
    }

    pub fn make_item_array(items: &[PathBuf]) -> windows::core::Result<IShellItemArray> {
        let mut ids: Vec<*mut ITEMIDLIST> = Vec::new();
        for p in items {
            let w = wide(&p.to_string_lossy().replace('/', "\\"));
            let id = unsafe { ILCreateFromPathW(PCWSTR(w.as_ptr())) };
            if !id.is_null() {
                ids.push(id);
            }
        }
        let consts: Vec<*const ITEMIDLIST> = ids.iter().map(|p| *p as *const _).collect();
        let res = unsafe { SHCreateShellItemArrayFromIDLists(&consts) };
        for id in ids {
            unsafe { ILFree(Some(id)) };
        }
        res
    }

    fn take_pwstr(p: PWSTR) -> Option<String> {
        if p.is_null() {
            return None;
        }
        let s = unsafe { p.to_string() }.ok();
        unsafe { CoTaskMemFree(Some(p.0 as *const _)) };
        s.filter(|s| !s.is_empty())
    }

    fn load_indirect_string(spec: &str) -> Option<String> {
        let w = wide(spec);
        let mut buf = [0u16; 1024];
        unsafe { SHLoadIndirectString(PCWSTR(w.as_ptr()), &mut buf, None) }.ok()?;
        let out = from_wide(&buf);
        if out.is_empty() { None } else { Some(out) }
    }

    fn resolve_mrt_png(path: &Path) -> Option<PathBuf> {
        let dir = path.parent()?;
        let stem = path.file_stem()?.to_str()?;
        let ext = path.extension()?.to_str()?;
        let prefix = format!("{stem}.");
        let suffix = format!(".{ext}");
        let mut candidates: Vec<PathBuf> = std::fs::read_dir(dir)
            .ok()?
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                p.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| {
                        let lower = n.to_ascii_lowercase();
                        lower.starts_with(&prefix.to_ascii_lowercase())
                            && lower.ends_with(&suffix.to_ascii_lowercase())
                    })
            })
            .collect();
        // Prefer scale-100 / scale-125 / scale-150 / targetsize-24 / targetsize-32 / unplated
        candidates.sort_by_key(|p| {
            let name = p
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            let contrast_penalty = if name.contains("contrast") { 100 } else { 0 };
            let target_bonus = if name.contains("targetsize-32") || name.contains("targetsize-24") {
                0
            } else if name.contains("scale-200") || name.contains("scale-150") {
                1
            } else if name.contains("scale-100") {
                2
            } else {
                5
            };
            contrast_penalty + target_bonus
        });
        candidates.into_iter().next()
    }

    fn resolve_packaged_icon_uri(
        raw: &str,
        package_full: &str,
        package_root: &Path,
    ) -> Option<String> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return None;
        }
        let resolved = if trimmed.starts_with("@{") {
            load_indirect_string(trimmed)?
        } else if trimmed
            .get(..12)
            .is_some_and(|p| p.eq_ignore_ascii_case("ms-resource:"))
        {
            if package_full.is_empty() {
                return None;
            }
            load_indirect_string(&format!("@{{{package_full}?{trimmed}}}"))?
        } else {
            trimmed.to_owned()
        };

        let s = resolved.trim().trim_start_matches('@').trim();
        let (path_str, index) = match s.rfind(',') {
            Some(i) => match s[i + 1..].trim().parse::<i32>() {
                Ok(idx) => (&s[..i], Some(idx)),
                Err(_) => (s, None),
            },
            None => (s, None),
        };
        let norm = path_str
            .trim()
            .trim_matches('"')
            .replace('/', "\\");
        if norm.is_empty() {
            return None;
        }
        let mut p = PathBuf::from(&norm);
        if !p.is_absolute() && !package_root.as_os_str().is_empty() {
            p = package_root.join(norm.trim_start_matches('\\'));
        }
        if !p.exists() && index.is_none() {
            p = resolve_mrt_png(&p)?;
        }
        if !p.exists() {
            return None;
        }

        let ext = p
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();

        // Direct PNG file inside the package: base64-encode straight to data URI!
        if ext == "png" && index.is_none() {
            let bytes = std::fs::read(&p).ok()?;
            if bytes.len() <= 256 * 1024 && bytes.starts_with(&[137, 80, 78, 71]) {
                return Some(format!(
                    "data:image/png;base64,{}",
                    crate::icons::base64_encode(&bytes)
                ));
            }
        }

        // Binary resource icon (`exe` / `dll` / `ico` with optional index)
        if matches!(ext.as_str(), "exe" | "dll" | "ico" | "mun") {
            let wp = wide(&p.to_string_lossy());
            let mut small = HICON::default();
            let mut large = HICON::default();
            let count = unsafe {
                ExtractIconExW(
                    PCWSTR(wp.as_ptr()),
                    index.unwrap_or(0),
                    Some(&mut large),
                    Some(&mut small),
                    1,
                )
            };
            if count > 0 {
                let chosen = if !small.is_invalid() { small } else { large };
                let uri = crate::icons::hicon_to_png_data_uri(chosen.0);
                unsafe {
                    if !small.is_invalid() {
                        let _ = DestroyIcon(small);
                    }
                    if !large.is_invalid() {
                        let _ = DestroyIcon(large);
                    }
                }
                if uri.is_some() {
                    return uri;
                }
            }
        }

        None
    }

    pub struct PackagedShown {
        pub idx: usize,
        pub clsid_str: String,
        pub label: String,
        pub icon_uri: Option<String>,
        pub enabled: bool,
        pub children: Vec<PackagedShown>,
    }

    fn collect_cmd(
        cmd: &IExplorerCommand,
        clsid_str: &str,
        array: &IShellItemArray,
        package_full: &str,
        package_root: &Path,
        keep: &mut Vec<IExplorerCommand>,
        depth: u8,
    ) -> Option<PackagedShown> {
        let state = unsafe { cmd.GetState(array, true) }.unwrap_or(0);
        if state & ECS_HIDDEN != 0 {
            return None;
        }
        let flags = unsafe { cmd.GetFlags() }.unwrap_or(0);
        if flags & (ECF_ISSEPARATOR | ECF_HIDELABEL) != 0 {
            return None;
        }
        let raw_title = take_pwstr(unsafe { cmd.GetTitle(array) }.ok()?)?;
        let label = raw_title.replace('&', "").trim().to_owned();
        if label.is_empty() {
            return None;
        }
        let icon_uri = unsafe { cmd.GetIcon(array) }
            .ok()
            .and_then(take_pwstr)
            .and_then(|spec| resolve_packaged_icon_uri(&spec, package_full, package_root));

        let mut children = Vec::new();
        if flags & ECF_HASSUBCOMMANDS != 0
            && depth < 2
            && let Ok(enumerator) = unsafe { cmd.EnumSubCommands() }
        {
            loop {
                let mut got: [Option<IExplorerCommand>; 1] = [None];
                let mut n = 0u32;
                if unsafe { enumerator.Next(&mut got, Some(&mut n)) }.is_err() || n == 0 {
                    break;
                }
                if let Some(sub_cmd) = got[0].take() {
                    let sub_key = format!("{clsid_str}:sub{}", keep.len());
                    if let Some(shown) = collect_cmd(
                        &sub_cmd,
                        &sub_key,
                        array,
                        package_full,
                        package_root,
                        keep,
                        depth + 1,
                    ) {
                        children.push(shown);
                    }
                }
            }
            if children.is_empty() {
                return None;
            }
        }

        let idx = keep.len();
        keep.push(cmd.clone());
        Some(PackagedShown {
            idx,
            clsid_str: clsid_str.to_owned(),
            label,
            icon_uri,
            enabled: state & ECS_DISABLED == 0,
            children,
        })
    }

    /// Queries all matching Win11 packaged `IExplorerCommand`s on the STA thread.
    pub fn query_for_items(
        items: &[PathBuf],
        background: bool,
    ) -> (Vec<PackagedShown>, Vec<IExplorerCommand>) {
        let blocked = blocked_clsids();
        let wanted: Vec<DeclaredVerb> = declared_verbs()
            .into_iter()
            .filter(|d| {
                applies(&d.types, items, background)
                    && !TERMINAL_HERE
                        .iter()
                        .any(|t| t.eq_ignore_ascii_case(&d.clsid_str))
                    && !blocked
                        .iter()
                        .any(|b| b.eq_ignore_ascii_case(&d.clsid_str))
            })
            .collect();

        let mut keep = Vec::new();
        let mut out = Vec::new();
        if wanted.is_empty() {
            return (out, keep);
        }
        let Ok(array) = make_item_array(items) else {
            return (out, keep);
        };
        for d in wanted {
            let Some(clsid) = parse_guid_str(&d.clsid_str) else {
                continue;
            };
            let made: windows::core::Result<IExplorerCommand> = unsafe {
                CoCreateInstance(&clsid, None, CLSCTX_INPROC_SERVER | CLSCTX_LOCAL_SERVER)
            };
            if let Ok(cmd) = made {
                crate::sta::pin_com_module(&cmd);
                if let Some(shown) = collect_cmd(
                    &cmd,
                    &d.clsid_str,
                    &array,
                    &d.package_full,
                    &d.package_root,
                    &mut keep,
                    0,
                ) {
                    out.push(shown);
                }
            }
        }
        (out, keep)
    }

    /// Invokes a stored `IExplorerCommand` on the STA thread.
    pub fn invoke_command(cmd: &IExplorerCommand, items: &[PathBuf]) -> Result<(), String> {
        let array = make_item_array(items)
            .map_err(|e| format!("Could not build ShellItemArray: {e}"))?;
        unsafe {
            let _ = AllowSetForegroundWindow(ASFW_ANY);
            cmd.Invoke(&array, None)
                .map_err(|e| format!("Packaged shell command failed: {e}"))
        }
    }
}

#[cfg(windows)]
pub use win::*;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_packaged_explorer_context_menu_manifest() {
        let xml = r#"
        <Package>
          <Applications>
            <Application Id="App">
              <Extensions>
                <desktop4:Extension Category="windows.fileExplorerContextMenus">
                  <desktop4:FileExplorerContextMenus>
                    <desktop5:ItemType Type="*">
                      <desktop5:Verb Id="EditWithNpp" Clsid="{B298D29A-A6ED-11DE-BA8C-A68E55D89593}" />
                    </desktop5:ItemType>
                    <desktop5:ItemType Type="Directory\Background">
                      <desktop5:Verb Id="OpenHere" Clsid="9f156763-7844-4dc4-b2b1-901f640f5155" />
                    </desktop5:ItemType>
                    <desktop5:ItemType Type="Directory">
                      <desktop5:Verb Id="EditWithNppDir" Clsid="{B298D29A-A6ED-11DE-BA8C-A68E55D89593}" />
                    </desktop5:ItemType>
                  </desktop4:FileExplorerContextMenus>
                </desktop4:Extension>
              </Extensions>
            </Application>
          </Applications>
        </Package>
        "#;
        let parsed = parse_manifest(xml);
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].clsid_str, "b298d29a-a6ed-11de-ba8c-a68e55d89593");
        assert_eq!(parsed[0].types, vec!["*", "Directory"]);
        assert_eq!(parsed[1].clsid_str, "9f156763-7844-4dc4-b2b1-901f640f5155");
        assert_eq!(parsed[1].types, vec![r"Directory\Background"]);
    }

    #[test]
    fn selects_newest_package_version_per_family() {
        let kept = newest_of_each(vec![
            "NanaZip_3.1.1080.0_x64__gnj4mf6z9tkrc".to_owned(),
            "NanaZip_5.0.1263.0_x64__gnj4mf6z9tkrc".to_owned(),
            "NanaZip_4.0.100.0_x64__gnj4mf6z9tkrc".to_owned(),
            "NotepadPlusPlus_8.7.0.0_x64__abc123".to_owned(),
        ]);
        assert_eq!(kept.len(), 2);
        assert!(kept.contains(&"NanaZip_5.0.1263.0_x64__gnj4mf6z9tkrc".to_owned()));
        assert!(kept.contains(&"NotepadPlusPlus_8.7.0.0_x64__abc123".to_owned()));
    }

    #[test]
    fn matches_item_types_for_files_dirs_and_background() {
        let dir_types = vec!["Directory".to_owned(), r"Directory\Background".to_owned()];
        let star_types = vec!["*".to_owned()];
        let txt_types = vec![".txt".to_owned()];

        assert!(applies(&dir_types, &[PathBuf::from("C:\\")], true));
        assert!(!applies(&star_types, &[PathBuf::from("C:\\")], true));
        assert!(applies(&star_types, &[PathBuf::from("a.txt")], false));
        assert!(applies(&txt_types, &[PathBuf::from("a.TXT")], false));
        assert!(!applies(&txt_types, &[PathBuf::from("a.png")], false));
    }
}
