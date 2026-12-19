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
/// Uses right-splitting so package names containing underscores are preserved.
pub fn family_and_version(full: &str) -> Option<(String, Vec<u32>)> {
    let parts: Vec<&str> = full.rsplitn(5, '_').collect();
    if parts.len() != 5 {
        return None;
    }
    let publisher = parts[0];
    let version_str = parts[3];
    let name = parts[4];
    if name.is_empty() || publisher.is_empty() || version_str.is_empty() {
        return None;
    }
    let version = version_str
        .split('.')
        .map(|n| n.parse().unwrap_or(0))
        .collect();
    Some((format!("{name}_{publisher}"), version))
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
                return has("Drive") || has("Directory") || has("AllFilesystemObjects");
            }
            if p.is_dir() {
                return has("Directory") || has("Folder") || has("AllFilesystemObjects");
            }
            has("*")
                || has("AllFilesystemObjects")
                || p.extension()
                    .is_some_and(|e| has(&format!(".{}", e.to_string_lossy())))
        })
}

#[cfg(windows)]
mod win {
    use super::*;
    use std::collections::HashMap;
    use std::sync::Mutex;
    use std::time::{Duration, Instant};

    use windows::Win32::System::Com::{
        CLSCTX_INPROC_SERVER, CLSCTX_LOCAL_SERVER, CoCreateInstance, CoTaskMemFree, IClassFactory,
    };
    use windows::Win32::System::LibraryLoader::{
        GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS, GET_MODULE_HANDLE_EX_FLAG_PIN, GetModuleHandleExW,
        GetProcAddress, LOAD_WITH_ALTERED_SEARCH_PATH, LoadLibraryExW,
    };
    use windows::Win32::System::Registry::{
        HKEY, HKEY_CLASSES_ROOT, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, RRF_RT_REG_SZ,
        RegCloseKey, RegEnumKeyExW, RegEnumValueW, RegGetValueW, RegOpenKeyExW,
    };
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;
    use windows::Win32::UI::Shell::{
        ExtractIconExW, IExplorerCommand, ILCreateFromPathW, ILFree, IShellItemArray,
        SHCreateShellItemArrayFromIDLists, SHLoadIndirectString,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        ASFW_ANY, AllowSetForegroundWindow, DestroyIcon, HICON,
    };
    use windows::core::{GUID, HRESULT, Interface, PCWSTR, PWSTR, s};

    const PACKAGES_KEY: &str =
        r"Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\Repository\Packages";
    const BLOCKED_KEY: &str =
        r"Software\Microsoft\Windows\CurrentVersion\Shell Extensions\Blocked";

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

    pub(super) fn parse_guid_str(s: &str) -> Option<GUID> {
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
        blocked: Vec<String>,
    }

    #[derive(Clone, Copy)]
    enum ClassLoader {
        CoCreate,
        /// Permanently pinned `DllGetClassObject` function address (`GET_MODULE_HANDLE_EX_FLAG_PIN`).
        PackagedDll(usize),
        Unavailable,
    }

    static CACHE: Mutex<Option<Cache>> = Mutex::new(None);
    static DLL_PATH_CACHE: Mutex<Option<HashMap<String, Option<PathBuf>>>> = Mutex::new(None);
    static CLASS_LOADER_CACHE: Mutex<Option<HashMap<String, ClassLoader>>> = Mutex::new(None);
    static ICON_CACHE: Mutex<Option<HashMap<String, Option<String>>>> = Mutex::new(None);
    const CACHE_TTL: Duration = Duration::from_secs(300);
    const MAX_ICON_CACHE_ENTRIES: usize = 256;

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

    fn windows_apps_package_dir(package_full: &str) -> PathBuf {
        let program_files = std::env::var_os("ProgramFiles")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Program Files"));
        program_files.join("WindowsApps").join(package_full)
    }

    /// Locates `AppxManifest.xml` for both regular MSIX packages (where `PackageRootFolder`
    /// contains the manifest) and Windows 11 Sparse MSIX packages (such as TortoiseGit,
    /// VS Code, Zed, and Notepad++), where `PackageRootFolder` points to `ExternalLocation`
    /// while the manifest itself lives under `%ProgramFiles%\WindowsApps\<PackageFullName>`.
    fn find_manifest_path(package_root: &Path, package_full: &str) -> Option<PathBuf> {
        let direct = package_root.join("AppxManifest.xml");
        if direct.is_file() {
            return Some(direct);
        }
        let windows_apps = windows_apps_package_dir(package_full).join("AppxManifest.xml");
        if windows_apps.is_file() {
            return Some(windows_apps);
        }
        None
    }

    type DllGetClassObjectFn = unsafe extern "system" fn(
        *const GUID,
        *const GUID,
        *mut *mut std::ffi::c_void,
    ) -> HRESULT;

    fn resolve_packaged_com_dll_path(
        clsid_str: &str,
        package_full: &str,
        package_root: &Path,
    ) -> Option<PathBuf> {
        let cache_key = format!("{package_full}\0{clsid_str}");
        if let Some(cached) = DLL_PATH_CACHE
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .and_then(|m| m.get(&cache_key))
        {
            return cached.clone();
        }

        let braced = format!("{{{clsid_str}}}");
        let rel_key = format!(r"PackagedCom\Package\{package_full}\Class\{braced}");
        let resolved = reg_string(HKEY_CLASSES_ROOT, &rel_key, "DllPath")
            .or_else(|| {
                reg_string(
                    HKEY_CURRENT_USER,
                    &format!(r"Software\Classes\{rel_key}"),
                    "DllPath",
                )
            })
            .or_else(|| {
                reg_string(
                    HKEY_LOCAL_MACHINE,
                    &format!(r"SOFTWARE\Classes\{rel_key}"),
                    "DllPath",
                )
            })
            .and_then(|dll_rel| {
                let trimmed = dll_rel.trim().trim_matches('"');
                if trimmed.is_empty() {
                    return None;
                }
                let raw_path = PathBuf::from(trimmed);
                let dll_path = if raw_path.is_absolute() {
                    raw_path
                } else {
                    let candidate = package_root.join(&raw_path);
                    if candidate.is_file() {
                        candidate
                    } else {
                        let alt = windows_apps_package_dir(package_full).join(&raw_path);
                        if alt.is_file() { alt } else { return None }
                    }
                };
                if dll_path.is_file() {
                    Some(dll_path)
                } else {
                    None
                }
            });

        let mut guard = DLL_PATH_CACHE.lock().unwrap_or_else(|e| e.into_inner());
        let map = guard.get_or_insert_with(HashMap::new);
        if map.len() > 256 {
            map.clear();
        }
        map.insert(cache_key, resolved.clone());
        resolved
    }

    fn create_from_get_class_object(
        clsid: &GUID,
        proc_addr: usize,
    ) -> Option<IExplorerCommand> {
        if proc_addr == 0 {
            return None;
        }
        unsafe {
            let get_class_obj: DllGetClassObjectFn = std::mem::transmute(proc_addr);
            let mut factory_raw: *mut std::ffi::c_void = std::ptr::null_mut();
            let hr = get_class_obj(clsid, &IClassFactory::IID, &mut factory_raw);
            if hr.is_err() || factory_raw.is_null() {
                return None;
            }
            let factory = IClassFactory::from_raw(factory_raw);
            factory.CreateInstance::<_, IExplorerCommand>(None).ok()
        }
    }

    /// Fallback activation for in-proc `PackagedCom` `IExplorerCommand` DLLs when
    /// `CoCreateInstance` returns `E_ACCESSDENIED` / `REGDB_E_CLASSNOTREG` for an
    /// unpackaged desktop caller. Returns the instantiated command plus its pinned
    /// `DllGetClassObject` entry point address for instant reuse on subsequent right-clicks.
    fn create_via_packaged_com_dll(
        clsid: &GUID,
        clsid_str: &str,
        package_full: &str,
        package_root: &Path,
    ) -> Option<(IExplorerCommand, usize)> {
        let dll_path = resolve_packaged_com_dll_path(clsid_str, package_full, package_root)?;
        let w = wide(&dll_path.to_string_lossy());
        unsafe {
            let hmod = LoadLibraryExW(
                PCWSTR(w.as_ptr()),
                None,
                LOAD_WITH_ALTERED_SEARCH_PATH,
            )
            .ok()?;
            let mut pinned = windows::Win32::Foundation::HMODULE::default();
            let _ = GetModuleHandleExW(
                GET_MODULE_HANDLE_EX_FLAG_PIN | GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS,
                PCWSTR(hmod.0 as *const u16),
                &mut pinned,
            );
            let proc = GetProcAddress(hmod, s!("DllGetClassObject"))?;
            let proc_addr = proc as usize;
            let cmd = create_from_get_class_object(clsid, proc_addr)?;
            Some((cmd, proc_addr))
        }
    }

    pub(super) fn create_explorer_command(d: &DeclaredVerb) -> Option<IExplorerCommand> {
        let clsid = parse_guid_str(&d.clsid_str)?;
        let cached_loader = CLASS_LOADER_CACHE
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .and_then(|m| m.get(&d.clsid_str).copied());

        if let Some(loader) = cached_loader {
            match loader {
                ClassLoader::CoCreate => {
                    if let Ok(cmd) = unsafe {
                        CoCreateInstance(&clsid, None, CLSCTX_INPROC_SERVER | CLSCTX_LOCAL_SERVER)
                    } {
                        return Some(cmd);
                    }
                }
                ClassLoader::PackagedDll(proc_addr) => {
                    if let Some(cmd) = create_from_get_class_object(&clsid, proc_addr) {
                        return Some(cmd);
                    }
                }
                ClassLoader::Unavailable => return None,
            }
        }

        let made: windows::core::Result<IExplorerCommand> = unsafe {
            CoCreateInstance(&clsid, None, CLSCTX_INPROC_SERVER | CLSCTX_LOCAL_SERVER)
        };
        if let Ok(cmd) = made {
            let mut guard = CLASS_LOADER_CACHE.lock().unwrap_or_else(|e| e.into_inner());
            guard
                .get_or_insert_with(HashMap::new)
                .insert(d.clsid_str.clone(), ClassLoader::CoCreate);
            return Some(cmd);
        }
        if let Some((cmd, proc_addr)) =
            create_via_packaged_com_dll(&clsid, &d.clsid_str, &d.package_full, &d.package_root)
        {
            let mut guard = CLASS_LOADER_CACHE.lock().unwrap_or_else(|e| e.into_inner());
            guard
                .get_or_insert_with(HashMap::new)
                .insert(d.clsid_str.clone(), ClassLoader::PackagedDll(proc_addr));
            return Some(cmd);
        }
        let mut guard = CLASS_LOADER_CACHE.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .get_or_insert_with(HashMap::new)
            .insert(d.clsid_str.clone(), ClassLoader::Unavailable);
        None
    }

    fn declared_and_blocked() -> (Vec<DeclaredVerb>, Vec<String>) {
        let mut guard = CACHE.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(c) = guard.as_ref().filter(|c| c.at.elapsed() < CACHE_TTL) {
            return (c.declared.clone(), c.blocked.clone());
        }
        let subkeys = reg_subkeys(HKEY_CURRENT_USER, PACKAGES_KEY);
        let mut out: Vec<DeclaredVerb> = Vec::new();
        for full in newest_of_each(subkeys) {
            let key_path = format!(r"{PACKAGES_KEY}\{full}");
            let Some(root) = reg_string(HKEY_CURRENT_USER, &key_path, "PackageRootFolder") else {
                continue;
            };
            let root_path = PathBuf::from(&root);
            let Some(manifest_path) = find_manifest_path(&root_path, &full) else {
                continue;
            };
            let Ok(xml) = std::fs::read_to_string(&manifest_path) else {
                continue;
            };
            if !xml.contains("windows.fileExplorerContextMenus") {
                continue;
            }
            for mut d in parse_manifest(&xml) {
                if !out.iter().any(|o| o.clsid_str == d.clsid_str) {
                    d.package_full = full.clone();
                    d.package_root = root_path.clone();
                    out.push(d);
                }
            }
        }
        let blocked = blocked_clsids();
        *guard = Some(Cache {
            at: Instant::now(),
            declared: out.clone(),
            blocked: blocked.clone(),
        });
        (out, blocked)
    }

    /// Background-safe prewarm: scans installed package manifests, blocked CLSIDs, and
    /// `PackagedCom` DLL paths without instantiating any third-party COM objects.
    pub fn prewarm() {
        let (declared, _) = declared_and_blocked();
        for d in &declared {
            let _ = resolve_packaged_com_dll_path(&d.clsid_str, &d.package_full, &d.package_root);
        }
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
        let cache_key = format!("{package_full}\0{trimmed}");
        if let Some(cached) = ICON_CACHE
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .and_then(|m| m.get(&cache_key))
        {
            return cached.clone();
        }
        let uri = resolve_packaged_icon_uri_uncached(trimmed, package_full, package_root);
        let mut guard = ICON_CACHE.lock().unwrap_or_else(|e| e.into_inner());
        let map = guard.get_or_insert_with(HashMap::new);
        if map.len() >= MAX_ICON_CACHE_ENTRIES {
            map.clear();
        }
        map.insert(cache_key, uri.clone());
        uri
    }

    fn resolve_packaged_icon_uri_uncached(
        trimmed: &str,
        package_full: &str,
        package_root: &Path,
    ) -> Option<String> {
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
        if !p.is_absolute() {
            let rel = norm.trim_start_matches('\\');
            if !package_root.as_os_str().is_empty() {
                let candidate = package_root.join(rel);
                if candidate.exists() {
                    p = candidate;
                } else if !package_full.is_empty() {
                    let staged = windows_apps_package_dir(package_full).join(rel);
                    if staged.exists() {
                        p = staged;
                    } else {
                        p = candidate;
                    }
                } else {
                    p = candidate;
                }
            }
            if !p.exists() && !rel.contains('\\') && index.is_some() {
                let sys_root = std::env::var_os("SystemRoot")
                    .map(PathBuf::from)
                    .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
                let sys_dll = sys_root.join("System32").join(rel);
                if sys_dll.exists() {
                    p = sys_dll;
                }
            }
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
        if ext == "png" && (index.is_none() || index == Some(0)) {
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

    pub struct StoredPkgCmd {
        pub cmd: IExplorerCommand,
        pub clsid_str: String,
        pub package_full: String,
        pub package_root: PathBuf,
    }

    pub struct PackagedShown {
        pub idx: usize,
        pub clsid_str: String,
        pub label: String,
        pub icon_uri: Option<String>,
        pub enabled: bool,
        pub has_submenu: bool,
        pub children: Vec<PackagedShown>,
    }

    fn collect_cmd(
        cmd: &IExplorerCommand,
        clsid_str: &str,
        array: &IShellItemArray,
        package_full: &str,
        package_root: &Path,
        keep: &mut Vec<StoredPkgCmd>,
        depth: u8,
        expand_submenus: bool,
    ) -> Option<PackagedShown> {
        // Ask with `fOkToBeSlow = false` first (matching Windows 11 Explorer's fast path),
        // only falling back to `true` when the extension signals `E_PENDING` / error.
        let state = match unsafe { cmd.GetState(array, false) } {
            Ok(s) => s,
            Err(_) => unsafe { cmd.GetState(array, true) }.unwrap_or(0),
        };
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

        let declares_sub = flags & ECF_HASSUBCOMMANDS != 0;
        let mut children = Vec::new();
        if declares_sub
            && expand_submenus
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
                        true,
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
        keep.push(StoredPkgCmd {
            cmd: cmd.clone(),
            clsid_str: clsid_str.to_owned(),
            package_full: package_full.to_owned(),
            package_root: package_root.to_path_buf(),
        });
        Some(PackagedShown {
            idx,
            clsid_str: clsid_str.to_owned(),
            label,
            icon_uri,
            enabled: state & ECS_DISABLED == 0,
            has_submenu: declares_sub || !children.is_empty(),
            children,
        })
    }

    fn query_matching(
        items: &[PathBuf],
        background: bool,
        expand_submenus: bool,
    ) -> (Vec<PackagedShown>, Vec<StoredPkgCmd>) {
        let (declared, blocked) = declared_and_blocked();
        let wanted: Vec<DeclaredVerb> = declared
            .into_iter()
            .filter(|d| {
                applies(&d.types, items, background)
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
            if let Some(cmd) = create_explorer_command(&d) {
                crate::sta::pin_com_module(&cmd);
                if let Some(shown) = collect_cmd(
                    &cmd,
                    &d.clsid_str,
                    &array,
                    &d.package_full,
                    &d.package_root,
                    &mut keep,
                    0,
                    expand_submenus,
                ) {
                    out.push(shown);
                }
            }
        }
        (out, keep)
    }

    /// Queries all matching Win11 packaged `IExplorerCommand`s (including submenus) on the STA thread.
    pub fn query_for_items(
        items: &[PathBuf],
        background: bool,
    ) -> (Vec<PackagedShown>, Vec<StoredPkgCmd>) {
        query_matching(items, background, true)
    }

    /// Fast top-level query: skips `EnumSubCommands` until the user actually opens a submenu.
    pub fn query_top_level(
        items: &[PathBuf],
        background: bool,
    ) -> (Vec<PackagedShown>, Vec<StoredPkgCmd>) {
        query_matching(items, background, false)
    }

    /// Lazily enumerates subcommands of a previously stored packaged `IExplorerCommand`.
    pub fn query_subcommands(
        parent_idx: usize,
        items: &[PathBuf],
        keep: &mut Vec<StoredPkgCmd>,
    ) -> Vec<PackagedShown> {
        let Some(entry) = keep.get(parent_idx) else {
            return Vec::new();
        };
        let parent_cmd = entry.cmd.clone();
        let clsid_str = entry.clsid_str.clone();
        let package_full = entry.package_full.clone();
        let package_root = entry.package_root.clone();

        let Ok(array) = make_item_array(items) else {
            return Vec::new();
        };
        let Ok(enumerator) = (unsafe { parent_cmd.EnumSubCommands() }) else {
            return Vec::new();
        };
        let mut children = Vec::new();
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
                    &array,
                    &package_full,
                    &package_root,
                    keep,
                    1,
                    true,
                ) {
                    children.push(shown);
                }
            }
        }
        children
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

    #[test]
    fn parses_package_names_with_underscores() {
        let (fam, ver) =
            family_and_version("My_Cool_App_2.3.4.5_x64__abc123").expect("should parse");
        assert_eq!(fam, "My_Cool_App_abc123");
        assert_eq!(ver, vec![2, 3, 4, 5]);
    }

    #[cfg(windows)]
    #[test]
    fn queries_packaged_verbs_for_real_directory() {
        let dir = std::env::current_dir().unwrap();
        let res = crate::context_menu::query_shell_menu(
            vec![dir.to_string_lossy().into_owned()],
            false,
            false,
        )
        .expect("query_shell_menu on real dir should succeed");
        let parsed: serde_json::Value = serde_json::from_str(&res.items_json).unwrap();
        assert!(parsed.is_array());
        crate::context_menu::release_shell_menu(res.session_id);
        assert!(res.session_id >= 1.0);
    }
}
