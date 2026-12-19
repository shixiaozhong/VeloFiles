//! Native Windows Shell context menu engine (`IContextMenu` + Win11 `IExplorerCommand`).
//!
//! Runs exclusively on the dedicated STA thread (`crate::sta`) so third-party shell extensions
//! never block the UI thread:
//! - Headless `QueryContextMenu` + `GetMenuItemInfoW` scraping for VeloFiles' custom `More options ▸`
//!   submenu and pinned top-level shell extensions.
//! - Native `TrackPopupMenuEx` fallback for `Shift + Right-Click` (100% compatibility with owner-drawn
//!   classic shell extensions).

use nsh_core::prelude::*;
use serde::Serialize;

/// Returned from [`OsShell::query_shell_menu`] to TSX.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ShellMenuResult {
    /// Opaque session identifier used to invoke or release the live COM menu session.
    pub session_id: f64,
    /// JSON-serialized `Vec<ShellMenuItem>` tree (recursive submenus, labels, icons, verbs).
    pub items_json: String,
}

/// Serializable menu node passed to TSX via `ShellMenuResult::items_json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellMenuItem {
    /// Stable identifier for pinning across sessions (`verb:...`, `pkg:...`, or `label:...`).
    pub key: String,
    /// Command id (`1..=0x7FFF` for classic `IContextMenu`, `>= 0x10000` for packaged `IExplorerCommand`, `0` for separator/submenu).
    pub id: u32,
    pub label: String,
    pub shortcut: Option<String>,
    pub verb: String,
    pub icon_uri: Option<String>,
    pub enabled: bool,
    pub separator: bool,
    pub source: &'static str,
    pub has_submenu: bool,
    pub children: Vec<ShellMenuItem>,
}

/// Parses a Win32 menu label such as `"&Open\tCtrl+O"` or `"7-Zip(&Z)"` into `(label, shortcut)`.
/// `"&&"` is preserved as a literal `'&'`.
pub fn parse_win32_label(raw: &str) -> (String, Option<String>) {
    let (text, hint) = match raw.split_once('\t') {
        Some((t, h)) => {
            let trimmed = h.trim();
            (
                t,
                if trimmed.is_empty() {
                    None
                } else {
                    Some(trimmed.to_owned())
                },
            )
        }
        None => (raw, None),
    };
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '&' {
            if chars.peek() == Some(&'&') {
                chars.next();
                out.push('&');
            }
            continue;
        }
        out.push(c);
    }
    (out.trim().to_owned(), hint)
}

/// Standard Explorer verbs already provided natively by VeloFiles' primary context menu.
const HIDDEN_VERBS: &[&str] = &[
    "open",
    "explore",
    "opennewwindow",
    "opennewprocess",
    "openas",
    "cut",
    "copy",
    "paste",
    "pastelink",
    "delete",
    "rename",
    "properties",
    "link",
    "copyaspath",
    "pintohome",
    "unpinfromhome",
    "runas",
    "setdesktopwallpaper",
    "find",
    "windows.openinnewtab",
    "windows.openinnewprocess",
    "windows.openinnewwindow",
    "windows.cut",
    "windows.copy",
    "windows.paste",
    "windows.delete",
    "windows.rename",
    "windows.properties",
    "windows.copyaspath",
    "windows.pintohome",
    "windows.unpinfromhome",
    "windows.navpane",
];

pub fn is_hidden_verb(verb: &str) -> bool {
    if verb.is_empty() {
        return false;
    }
    let lower = verb.to_ascii_lowercase();
    HIDDEN_VERBS.iter().any(|&v| v == lower)
}

pub fn make_stable_key(source: &str, verb: &str, label: &str) -> String {
    if !verb.is_empty() {
        format!("{source}:{}", verb.to_ascii_lowercase())
    } else {
        format!("label:{}", label.trim().to_lowercase())
    }
}

/// Removes leading, trailing, and consecutive separators recursively.
pub fn normalize_separators(items: &mut Vec<ShellMenuItem>) {
    for item in items.iter_mut() {
        if !item.children.is_empty() {
            normalize_separators(&mut item.children);
        }
    }
    let mut cleaned: Vec<ShellMenuItem> = Vec::with_capacity(items.len());
    for item in items.drain(..) {
        if item.separator {
            if cleaned.is_empty() || cleaned.last().is_some_and(|prev| prev.separator) {
                continue;
            }
            cleaned.push(item);
        } else {
            cleaned.push(item);
        }
    }
    while cleaned.last().is_some_and(|i| i.separator) {
        cleaned.pop();
    }
    *items = cleaned;
}

#[cfg(windows)]
mod win {
    use super::*;
    use std::cell::RefCell;
    use std::collections::HashSet;
    use std::mem::ManuallyDrop;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::Duration;

    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM};
    use windows::Win32::Graphics::Gdi::{
        BI_RGB, BITMAP, BITMAPINFO, BITMAPINFOHEADER, DIB_RGB_COLORS, GetDC, GetDIBits,
        GetObjectW, HBITMAP, HGDIOBJ, ReleaseDC,
    };
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;
    use windows::Win32::UI::Shell::{
        CMF_CANRENAME, CMF_EXPLORE, CMF_EXTENDEDVERBS, CMF_NORMAL, CMIC_MASK_PTINVOKE,
        CMINVOKECOMMANDINFO, CMINVOKECOMMANDINFOEX, DEFCONTEXTMENU, GCS_VERBW, IContextMenu,
        IContextMenu2, IContextMenu3, IExplorerCommand, ILFindLastID, IQueryAssociations,
        IShellFolder, SHBindToObject, SHBindToParent, SHCreateDefaultContextMenu,
        SHGetDesktopFolder, SHParseDisplayName,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CreatePopupMenu, DestroyMenu, GetCursorPos, GetMenuItemCount, GetMenuItemInfoW, HMENU,
        MENUITEMINFOW, MFS_CHECKED, MFS_DISABLED, MFT_OWNERDRAW, MFT_SEPARATOR, MIIM_BITMAP,
        MIIM_CHECKMARKS, MIIM_FTYPE, MIIM_ID, MIIM_STATE, MIIM_STRING, MIIM_SUBMENU, PostMessageW,
        SW_SHOWNORMAL, SetForegroundWindow, TPM_RETURNCMD, TPM_RIGHTBUTTON, TrackPopupMenuEx,
        WM_DRAWITEM, WM_INITMENUPOPUP, WM_MEASUREITEM, WM_MENUCHAR, WM_NULL,
    };
    use windows::core::{Interface, PCSTR, PCWSTR, PSTR, PWSTR, w};

    use crate::packaged_verbs::{self, PackagedShown, StoredPkgCmd};
    use crate::sta::{self, MENU_HOOK};

    const CMIC_MASK_UNICODE: u32 = 0x4000;
    const PKG_CMD_BASE: u32 = 0x10000;
    const MAX_SESSIONS: usize = 8;

    static NEXT_SESSION: AtomicU64 = AtomicU64::new(1);

    struct Session {
        id: u64,
        cm: Option<IContextMenu>,
        dir: Option<PathBuf>,
        hmenu: Option<HMENU>,
        pkg_cmds: Vec<StoredPkgCmd>,
        pkg_items: Vec<PathBuf>,
    }

    impl Drop for Session {
        fn drop(&mut self) {
            if let Some(h) = self.hmenu.take() {
                unsafe {
                    let _ = DestroyMenu(h);
                }
            }
        }
    }

    thread_local! {
        static SESSIONS: RefCell<Vec<Session>> = const { RefCell::new(Vec::new()) };
    }

    fn keep_session(s: Session) {
        SESSIONS.with(|v| {
            let mut v = v.borrow_mut();
            v.push(s);
            while v.len() > MAX_SESSIONS {
                v.remove(0);
            }
        });
    }

    fn take_session(id: u64) -> Option<Session> {
        SESSIONS.with(|v| {
            let mut v = v.borrow_mut();
            let pos = v.iter().position(|s| s.id == id)?;
            Some(v.remove(pos))
        })
    }

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn from_wide(buf: &[u16]) -> String {
        let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        String::from_utf16_lossy(&buf[..end])
    }

    struct Pidl(*mut ITEMIDLIST);
    impl Drop for Pidl {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { CoTaskMemFree(Some(self.0 as *const _)) };
            }
        }
    }

    fn parse_pidl(path: &Path) -> Result<Pidl, String> {
        let w = wide(&path.to_string_lossy().replace('/', "\\"));
        let mut pidl: *mut ITEMIDLIST = std::ptr::null_mut();
        unsafe { SHParseDisplayName(PCWSTR(w.as_ptr()), None, &mut pidl, 0, None) }
            .map_err(|e| format!("SHParseDisplayName failed for {}: {e}", path.display()))?;
        Ok(Pidl(pidl))
    }

    fn bind_folder(path: &Path) -> Result<IShellFolder, String> {
        let pidl = parse_pidl(path)?;
        unsafe { SHBindToObject::<_, _, IShellFolder>(None, pidl.0, None) }
            .map_err(|e| format!("SHBindToObject failed for {}: {e}", path.display()))
    }

    fn menu_for_one(owner: HWND, item: &Path) -> Result<IContextMenu, String> {
        let abs = parse_pidl(item)?;
        let mut last: *mut ITEMIDLIST = std::ptr::null_mut();
        let sf: IShellFolder = unsafe { SHBindToParent(abs.0, Some(&mut last)) }
            .map_err(|e| format!("SHBindToParent failed: {e}"))?;
        let children = [last as *const ITEMIDLIST];
        unsafe { sf.GetUIObjectOf(owner, &children, None) }
            .map_err(|e| format!("GetUIObjectOf failed: {e}"))
    }

    fn menu_across_folders(owner: HWND, items: &[PathBuf]) -> Result<IContextMenu, String> {
        let abs: Vec<Pidl> = items
            .iter()
            .map(|p| parse_pidl(p))
            .collect::<Result<_, _>>()?;
        let assoc: IQueryAssociations = unsafe {
            let mut last: *mut ITEMIDLIST = std::ptr::null_mut();
            let sf: IShellFolder = SHBindToParent(abs[0].0, Some(&mut last))
                .map_err(|e| format!("SHBindToParent failed: {e}"))?;
            sf.GetUIObjectOf(owner, &[last as *const ITEMIDLIST], None)
                .map_err(|e| format!("GetUIObjectOf(IQueryAssociations) failed: {e}"))?
        };
        let desktop =
            unsafe { SHGetDesktopFolder() }.map_err(|e| format!("SHGetDesktopFolder: {e}"))?;
        let mut full: Vec<*mut ITEMIDLIST> = abs.iter().map(|p| p.0).collect();
        let mut dcm = DEFCONTEXTMENU {
            hwnd: owner,
            pcmcb: ManuallyDrop::new(None),
            pidlFolder: std::ptr::null_mut(),
            psf: ManuallyDrop::new(Some(desktop)),
            cidl: full.len() as u32,
            apidl: full.as_mut_ptr(),
            punkAssociationInfo: ManuallyDrop::new(Some(
                assoc.cast().map_err(|e| format!("cast IUnknown: {e}"))?,
            )),
            cKeys: 0,
            aKeys: std::ptr::null(),
        };
        let cm = unsafe { SHCreateDefaultContextMenu::<IContextMenu>(&dcm) };
        unsafe {
            ManuallyDrop::drop(&mut dcm.psf);
            ManuallyDrop::drop(&mut dcm.punkAssociationInfo);
        }
        cm.map_err(|e| format!("SHCreateDefaultContextMenu failed: {e}"))
    }

    fn menu_for_items(owner: HWND, items: &[PathBuf]) -> Result<IContextMenu, String> {
        if items.is_empty() {
            return Err("No items provided for context menu.".to_owned());
        }
        if items.len() == 1 {
            return menu_for_one(owner, &items[0]);
        }
        if let Some(parent) = items[0].parent()
            && items.iter().all(|p| p.parent() == Some(parent))
        {
            if let Ok(sf) = bind_folder(parent) {
                let abs: Result<Vec<Pidl>, String> = items.iter().map(|p| parse_pidl(p)).collect();
                if let Ok(abs) = abs {
                    let children: Vec<*const ITEMIDLIST> = abs
                        .iter()
                        .map(|p| unsafe { ILFindLastID(p.0) as *const _ })
                        .collect();
                    if let Ok(cm) =
                        unsafe { sf.GetUIObjectOf::<_, IContextMenu>(owner, &children, None) }
                    {
                        return Ok(cm);
                    }
                }
            }
        }
        menu_across_folders(owner, items)
    }

    fn menu_for_background(owner: HWND, dir: &Path) -> Result<IContextMenu, String> {
        let sf = bind_folder(dir)?;
        unsafe { sf.CreateViewObject(owner) }
            .map_err(|e| format!("CreateViewObject failed for {}: {e}", dir.display()))
    }

    fn verb_of(cm: &IContextMenu, offset: usize) -> String {
        let mut buf = [0u16; 256];
        unsafe {
            cm.GetCommandString(
                offset,
                GCS_VERBW,
                None,
                PSTR(buf.as_mut_ptr() as *mut u8),
                buf.len() as u32,
            )
            .ok()
            .map(|_| from_wide(&buf))
            .unwrap_or_default()
        }
    }

    unsafe fn init_submenu(
        cm3: Option<&IContextMenu3>,
        cm2: Option<&IContextMenu2>,
        sub: HMENU,
        pos: u32,
    ) {
        let (wp, lp) = (WPARAM(sub.0 as usize), LPARAM(pos as isize));
        unsafe {
            if let Some(c3) = cm3 {
                let mut res = LRESULT(0);
                let _ = c3.HandleMenuMsg2(WM_INITMENUPOPUP, wp, lp, Some(&mut res));
            } else if let Some(c2) = cm2 {
                let _ = c2.HandleMenuMsg(WM_INITMENUPOPUP, wp, lp);
            }
        }
    }

    unsafe fn bitmap_to_png_uri(hbm: HBITMAP) -> Option<String> {
        let raw = hbm.0 as isize;
        // Skip null and special Windows HBMMENU_* sentinel values (-1..=11)
        if (-1..=11).contains(&raw) {
            return None;
        }
        let mut bm = BITMAP::default();
        let got = unsafe {
            GetObjectW(
                HGDIOBJ(hbm.0),
                std::mem::size_of::<BITMAP>() as i32,
                Some(&mut bm as *mut _ as *mut _),
            )
        };
        if got == 0 {
            return None;
        }
        let (w, h) = (bm.bmWidth, bm.bmHeight.abs());
        if bm.bmBitsPixel == 0 || w <= 0 || h <= 0 || w > 128 || h > 128 {
            return None;
        }
        let mut bi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                biHeight: -h,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut buf = vec![0u8; (w * h * 4) as usize];
        let hdc = unsafe { GetDC(HWND::default()) };
        let lines = unsafe {
            GetDIBits(
                hdc,
                hbm,
                0,
                h as u32,
                Some(buf.as_mut_ptr() as *mut _),
                &mut bi,
                DIB_RGB_COLORS,
            )
        };
        unsafe {
            ReleaseDC(HWND::default(), hdc);
        }
        if lines == 0 {
            return None;
        }

        if bm.bmBitsPixel == 1 {
            // 1-bit monochrome bitmap (e.g. 7-Zip MenuLogo.bmp): white -> transparent, black -> dark slate
            for px in buf.chunks_exact_mut(4) {
                if px[0] > 127 {
                    px.copy_from_slice(&[0, 0, 0, 0]);
                } else {
                    px.copy_from_slice(&[110, 118, 130, 255]);
                }
            }
        } else {
            let opaque_fix = bm.bmBitsPixel < 32 || buf.chunks_exact(4).all(|px| px[3] == 0);
            for px in buf.chunks_exact_mut(4) {
                px.swap(0, 2); // BGRA -> RGBA
                if opaque_fix {
                    px[3] = 255;
                }
            }
        }

        Some(crate::icons::encode_rgba_to_png_data_uri(
            w as u32,
            h as u32,
            &buf,
        ))
    }

    unsafe fn item_icon_uri(mii: &MENUITEMINFOW) -> Option<String> {
        let mark = if mii.fState.contains(MFS_CHECKED) {
            mii.hbmpChecked
        } else {
            mii.hbmpUnchecked
        };
        unsafe { bitmap_to_png_uri(mii.hbmpItem).or_else(|| bitmap_to_png_uri(mark)) }
    }

    unsafe fn read_hmenu(
        cm: &IContextMenu,
        cm3: Option<&IContextMenu3>,
        cm2: Option<&IContextMenu2>,
        hmenu: HMENU,
        depth: u32,
    ) -> Vec<ShellMenuItem> {
        let mut out = Vec::new();
        let n = unsafe { GetMenuItemCount(hmenu) };
        for i in 0..n.max(0) {
            let mut buf = [0u16; 512];
            let mut mii = MENUITEMINFOW {
                cbSize: std::mem::size_of::<MENUITEMINFOW>() as u32,
                fMask: MIIM_FTYPE
                    | MIIM_STATE
                    | MIIM_ID
                    | MIIM_SUBMENU
                    | MIIM_STRING
                    | MIIM_BITMAP
                    | MIIM_CHECKMARKS,
                dwTypeData: PWSTR(buf.as_mut_ptr()),
                cch: (buf.len() - 1) as u32,
                ..Default::default()
            };
            if unsafe { GetMenuItemInfoW(hmenu, i as u32, true, &mut mii) }.is_err() {
                continue;
            }
            if mii.fType.contains(MFT_SEPARATOR) {
                out.push(ShellMenuItem {
                    key: String::new(),
                    id: 0,
                    label: String::new(),
                    shortcut: None,
                    verb: String::new(),
                    icon_uri: None,
                    enabled: false,
                    separator: true,
                    source: "classic",
                    has_submenu: false,
                    children: Vec::new(),
                });
                continue;
            }
            let raw = String::from_utf16_lossy(&buf[..(mii.cch as usize).min(buf.len())]);
            let (label, shortcut) = parse_win32_label(&raw);
            if label.is_empty() || (mii.fType.contains(MFT_OWNERDRAW) && label.is_empty()) {
                continue;
            }

            let pre_verb = if (1..=0x7FFF).contains(&mii.wID) {
                verb_of(cm, (mii.wID - 1) as usize)
            } else {
                String::new()
            };
            if depth == 0 && is_hidden_verb(&pre_verb) {
                continue;
            }

            let mut children = Vec::new();
            if !mii.hSubMenu.is_invalid() {
                if depth >= 2 {
                    continue;
                }
                unsafe { init_submenu(cm3, cm2, mii.hSubMenu, i as u32) };
                children = unsafe { read_hmenu(cm, cm3, cm2, mii.hSubMenu, depth + 1) };
                normalize_separators(&mut children);
                if children.is_empty() {
                    continue;
                }
            }

            let id = if mii.hSubMenu.is_invalid() && (1..=0x7FFF).contains(&mii.wID) {
                mii.wID
            } else {
                0
            };
            if id == 0 && children.is_empty() {
                continue;
            }
            let verb = pre_verb;

            let key = make_stable_key("verb", &verb, &label);
            let has_submenu = !children.is_empty();
            out.push(ShellMenuItem {
                key,
                id,
                label,
                shortcut,
                verb,
                icon_uri: unsafe { item_icon_uri(&mii) },
                enabled: !mii.fState.contains(MFS_DISABLED),
                separator: false,
                source: "classic",
                has_submenu,
                children,
            });
        }
        out
    }

    fn convert_packaged(p: PackagedShown) -> ShellMenuItem {
        let has_children = !p.children.is_empty();
        let has_submenu = p.has_submenu || has_children;
        ShellMenuItem {
            key: format!("pkg:{}", p.clsid_str),
            // Keep `PKG_CMD_BASE + idx` on lazy submenu parents (`has_submenu && !has_children`)
            // so TSX can call `query_packaged_submenu(sessionId, item.id)` on demand.
            id: if has_children {
                0
            } else {
                PKG_CMD_BASE + p.idx as u32
            },
            label: p.label,
            shortcut: None,
            verb: format!("pkg:{}", p.clsid_str),
            icon_uri: p.icon_uri,
            enabled: p.enabled,
            separator: false,
            source: "packaged",
            has_submenu,
            children: p.children.into_iter().map(convert_packaged).collect(),
        }
    }

    fn working_dir(paths: &[PathBuf], background: bool) -> Option<PathBuf> {
        if background {
            paths.first().cloned()
        } else {
            paths
                .first()
                .and_then(|p| p.parent().map(Path::to_path_buf).or_else(|| Some(p.clone())))
        }
    }

    fn invoke_classic_offset(
        owner: HWND,
        cm: &IContextMenu,
        dir: Option<&Path>,
        offset: u32,
        pt: POINT,
    ) -> Result<String, String> {
        let verb = verb_of(cm, offset as usize);
        if verb.eq_ignore_ascii_case("rename") {
            return Ok("rename".to_owned());
        }
        let dir_a = dir
            .filter(|d| d.to_string_lossy().is_ascii())
            .and_then(|d| std::ffi::CString::new(d.to_string_lossy().as_bytes()).ok());
        let dir_w = dir.map(|d| wide(&d.to_string_lossy()));
        let info = CMINVOKECOMMANDINFOEX {
            cbSize: std::mem::size_of::<CMINVOKECOMMANDINFOEX>() as u32,
            fMask: CMIC_MASK_UNICODE | CMIC_MASK_PTINVOKE,
            hwnd: owner,
            lpVerb: PCSTR(offset as usize as *const u8),
            lpVerbW: PCWSTR(offset as usize as *const u16),
            lpDirectory: dir_a
                .as_ref()
                .map_or(PCSTR::null(), |d| PCSTR(d.as_ptr() as *const u8)),
            lpDirectoryW: dir_w
                .as_ref()
                .map_or(PCWSTR::null(), |d| PCWSTR(d.as_ptr())),
            nShow: SW_SHOWNORMAL.0,
            ptInvoke: pt,
            ..Default::default()
        };
        unsafe { cm.InvokeCommand(&info as *const _ as *const CMINVOKECOMMANDINFO) }
            .map_err(|e| format!("Shell command failed: {e}"))?;
        Ok(format!("invoked:{verb}"))
    }

    /// Enables Win32 system dark-mode popup menus when Windows is in Dark theme.
    fn apply_win32_menu_theme() {
        unsafe {
            let Ok(ux) = LoadLibraryW(w!("uxtheme.dll")) else {
                return;
            };
            // Ordinal 135: SetPreferredAppMode(AllowDark = 1)
            if let Some(p135) = GetProcAddress(ux, PCSTR(135usize as *const u8)) {
                let set_mode: extern "system" fn(i32) -> i32 = std::mem::transmute(p135);
                let _ = set_mode(1);
            }
            // Ordinal 136: FlushMenuThemes()
            if let Some(p136) = GetProcAddress(ux, PCSTR(136usize as *const u8)) {
                let flush: extern "system" fn() = std::mem::transmute(p136);
                flush();
            }
        }
    }

    /// Warms up the STA shell thread (`OleInitialize` + owner HWND) and pre-scans installed
    /// Windows 11 packaged app manifests & `PackagedCom` DLL paths off the UI thread.
    pub fn prewarm_shell_menu() {
        sta::post(|_owner| {});
        let _ = std::thread::Builder::new()
            .name("velofiles-shell-prewarm".into())
            .spawn(|| {
                packaged_verbs::prewarm();
            });
    }

    fn normalize_paths(paths: Vec<String>) -> Vec<PathBuf> {
        paths
            .into_iter()
            .filter(|s| !s.trim().is_empty())
            .map(|s| PathBuf::from(s.replace('/', "\\")))
            .collect()
    }

    /// Fast primary-menu query: queries ONLY top-level Windows 11 packaged `IExplorerCommand`
    /// items (skipping classic `IContextMenu` and deferring `EnumSubCommands` until hover).
    pub fn query_packaged_shell_menu(
        paths: Vec<String>,
        background: bool,
    ) -> Result<ShellMenuResult, String> {
        let path_bufs = normalize_paths(paths);
        if path_bufs.is_empty() {
            return Ok(ShellMenuResult {
                session_id: 0.0,
                items_json: "[]".to_owned(),
            });
        }

        sta::call(Duration::from_secs(6), move |_owner| {
            let (pkg_shown, pkg_cmds) = packaged_verbs::query_top_level(&path_bufs, background);
            let items: Vec<ShellMenuItem> = pkg_shown.into_iter().map(convert_packaged).collect();

            let session_id = if pkg_cmds.is_empty() {
                0
            } else {
                let id = NEXT_SESSION.fetch_add(1, Ordering::Relaxed);
                keep_session(Session {
                    id,
                    cm: None,
                    dir: working_dir(&path_bufs, background),
                    hmenu: None,
                    pkg_cmds,
                    pkg_items: path_bufs,
                });
                id
            };

            let items_json = serde_json::to_string(&items).unwrap_or_else(|_| "[]".to_owned());
            Ok(ShellMenuResult {
                session_id: session_id as f64,
                items_json,
            })
        })
        .ok_or_else(|| "Timed out querying packaged Windows shell menu.".to_owned())?
    }

    /// Lazily enumerates subcommands of a packaged `IExplorerCommand` submenu inside an active session.
    pub fn query_packaged_submenu(session_id: f64, item_id: u32) -> Result<String, String> {
        let sid = session_id as u64;
        if sid == 0 || item_id < PKG_CMD_BASE {
            return Ok("[]".to_owned());
        }
        let parent_idx = (item_id - PKG_CMD_BASE) as usize;
        sta::call(Duration::from_secs(6), move |_owner| {
            let children_shown = SESSIONS.with(|v| {
                let mut v = v.borrow_mut();
                let Some(session) = v.iter_mut().find(|s| s.id == sid) else {
                    return Vec::new();
                };
                let items_snapshot = session.pkg_items.clone();
                packaged_verbs::query_subcommands(
                    parent_idx,
                    &items_snapshot,
                    &mut session.pkg_cmds,
                )
            });
            let converted: Vec<ShellMenuItem> =
                children_shown.into_iter().map(convert_packaged).collect();
            Ok(serde_json::to_string(&converted).unwrap_or_else(|_| "[]".to_owned()))
        })
        .ok_or_else(|| "Timed out querying packaged shell submenu.".to_owned())?
    }

    /// Queries ONLY classic Win32 `IContextMenu` shell extensions (for `More options ▸` and
    /// user-pinned classic verbs), leaving the primary menu completely unblocked.
    pub fn query_classic_shell_menu(
        paths: Vec<String>,
        background: bool,
        extended: bool,
    ) -> Result<ShellMenuResult, String> {
        let path_bufs = normalize_paths(paths);
        if path_bufs.is_empty() {
            return Ok(ShellMenuResult {
                session_id: 0.0,
                items_json: "[]".to_owned(),
            });
        }

        sta::call(Duration::from_secs(8), move |owner| {
            let mut items: Vec<ShellMenuItem> = Vec::new();
            let mut classic_cm: Option<IContextMenu> = None;
            let mut classic_hmenu: Option<HMENU> = None;
            let cm_res = if background {
                menu_for_background(owner, &path_bufs[0])
            } else {
                menu_for_items(owner, &path_bufs)
            };

            if let Ok(cm) = cm_res {
                sta::pin_com_module(&cm);
                if let Ok(hmenu) = unsafe { CreatePopupMenu() } {
                    let mut flags = CMF_NORMAL | CMF_EXPLORE;
                    if !background {
                        flags |= CMF_CANRENAME;
                    }
                    if extended {
                        flags |= CMF_EXTENDEDVERBS;
                    }
                    let qok =
                        unsafe { cm.QueryContextMenu(hmenu, 0, 1, 0x7FFF, flags) }.is_ok();
                    if qok {
                        let cm3: Option<IContextMenu3> = cm.cast().ok();
                        let cm2: Option<IContextMenu2> = cm.cast().ok();
                        items = unsafe { read_hmenu(&cm, cm3.as_ref(), cm2.as_ref(), hmenu, 0) };
                        classic_cm = Some(cm);
                        classic_hmenu = Some(hmenu);
                    } else {
                        unsafe {
                            let _ = DestroyMenu(hmenu);
                        }
                    }
                }
            }

            normalize_separators(&mut items);

            let session_id = if classic_cm.is_none() {
                0
            } else {
                let id = NEXT_SESSION.fetch_add(1, Ordering::Relaxed);
                keep_session(Session {
                    id,
                    cm: classic_cm,
                    dir: working_dir(&path_bufs, background),
                    hmenu: classic_hmenu,
                    pkg_cmds: Vec::new(),
                    pkg_items: path_bufs,
                });
                id
            };

            let items_json = serde_json::to_string(&items).unwrap_or_else(|_| "[]".to_owned());
            Ok(ShellMenuResult {
                session_id: session_id as f64,
                items_json,
            })
        })
        .ok_or_else(|| "Timed out querying classic Windows shell menu.".to_owned())?
    }

    pub fn query_shell_menu(
        paths: Vec<String>,
        background: bool,
        extended: bool,
    ) -> Result<ShellMenuResult, String> {
        let path_bufs = normalize_paths(paths);
        if path_bufs.is_empty() {
            return Ok(ShellMenuResult {
                session_id: 0.0,
                items_json: "[]".to_owned(),
            });
        }

        sta::call(Duration::from_secs(8), move |owner| {
            let mut merged: Vec<ShellMenuItem> = Vec::new();
            let mut seen_labels: HashSet<String> = HashSet::new();

            // 1. Win11 packaged IExplorerCommand verbs (NanaZip, Notepad++, PowerToys, etc.)
            let (pkg_shown, pkg_cmds) = packaged_verbs::query_for_items(&path_bufs, background);
            for p in pkg_shown {
                let item = convert_packaged(p);
                seen_labels.insert(item.label.to_lowercase());
                merged.push(item);
            }
            if !merged.is_empty() {
                merged.push(ShellMenuItem {
                    key: String::new(),
                    id: 0,
                    label: String::new(),
                    shortcut: None,
                    verb: String::new(),
                    icon_uri: None,
                    enabled: false,
                    separator: true,
                    source: "packaged",
                    has_submenu: false,
                    children: Vec::new(),
                });
            }

            // 2. Classic IContextMenu extensions (7-Zip, TortoiseGit, Git, Beyond Compare, etc.)
            let mut classic_cm: Option<IContextMenu> = None;
            let mut classic_hmenu: Option<HMENU> = None;
            let cm_res = if background {
                menu_for_background(owner, &path_bufs[0])
            } else {
                menu_for_items(owner, &path_bufs)
            };

            if let Ok(cm) = cm_res {
                sta::pin_com_module(&cm);
                if let Ok(hmenu) = unsafe { CreatePopupMenu() } {
                    let mut flags = CMF_NORMAL | CMF_EXPLORE;
                    if !background {
                        flags |= CMF_CANRENAME;
                    }
                    if extended {
                        flags |= CMF_EXTENDEDVERBS;
                    }
                    let qok =
                        unsafe { cm.QueryContextMenu(hmenu, 0, 1, 0x7FFF, flags) }.is_ok();
                    if qok {
                        let cm3: Option<IContextMenu3> = cm.cast().ok();
                        let cm2: Option<IContextMenu2> = cm.cast().ok();
                        let classic_items =
                            unsafe { read_hmenu(&cm, cm3.as_ref(), cm2.as_ref(), hmenu, 0) };
                        for item in classic_items {
                            if !item.separator
                                && !seen_labels.insert(item.label.to_lowercase())
                            {
                                continue;
                            }
                            merged.push(item);
                        }
                        classic_cm = Some(cm);
                        classic_hmenu = Some(hmenu);
                    } else {
                        unsafe {
                            let _ = DestroyMenu(hmenu);
                        }
                    }
                }
            }

            normalize_separators(&mut merged);

            let session_id = NEXT_SESSION.fetch_add(1, Ordering::Relaxed);
            keep_session(Session {
                id: session_id,
                cm: classic_cm,
                dir: working_dir(&path_bufs, background),
                hmenu: classic_hmenu,
                pkg_cmds,
                pkg_items: path_bufs,
            });

            let items_json =
                serde_json::to_string(&merged).unwrap_or_else(|_| "[]".to_owned());
            Ok(ShellMenuResult {
                session_id: session_id as f64,
                items_json,
            })
        })
        .ok_or_else(|| "Timed out querying Windows shell context menu.".to_owned())?
    }

    pub fn invoke_shell_menu_item(
        session_id: f64,
        item_id: u32,
        x: i32,
        y: i32,
    ) -> Result<String, String> {
        let sid = session_id as u64;
        sta::call(Duration::from_secs(10), move |owner| {
            let Some(session) = take_session(sid) else {
                return Err("Context menu session expired.".to_owned());
            };
            if item_id >= PKG_CMD_BASE {
                let idx = (item_id - PKG_CMD_BASE) as usize;
                let Some(entry) = session.pkg_cmds.get(idx) else {
                    return Err("Packaged shell command index out of bounds.".to_owned());
                };
                packaged_verbs::invoke_command(&entry.cmd, &session.pkg_items)?;
                return Ok("invoked:packaged".to_owned());
            }
            if item_id == 0 {
                return Ok("dismissed".to_owned());
            }
            let Some(cm) = &session.cm else {
                return Err("Classic context menu session unavailable.".to_owned());
            };
            let pt = if x == 0 && y == 0 {
                let mut cur = POINT::default();
                let _ = unsafe { GetCursorPos(&mut cur) };
                cur
            } else {
                POINT { x, y }
            };
            invoke_classic_offset(owner, cm, session.dir.as_deref(), item_id - 1, pt)
        })
        .ok_or_else(|| "Timed out invoking shell command.".to_owned())?
    }

    pub fn release_shell_menu(session_id: f64) {
        let sid = session_id as u64;
        if sid == 0 {
            return;
        }
        sta::post_if_started(move |_owner| {
            drop(take_session(sid));
        });
    }

    /// Releases all retained COM context menu sessions asynchronously on the STA thread (safe on quit).
    pub fn release_all_shell_menus() {
        sta::post_if_started(|_owner| {
            SESSIONS.with(|v| v.borrow_mut().clear());
        });
    }

    pub fn show_native_context_menu(
        paths: Vec<String>,
        background: bool,
        extended: bool,
    ) -> Result<String, String> {
        let path_bufs: Vec<PathBuf> = paths
            .into_iter()
            .filter(|s| !s.trim().is_empty())
            .map(|s| PathBuf::from(s.replace('/', "\\")))
            .collect();
        if path_bufs.is_empty() {
            return Ok("dismissed".to_owned());
        }

        // Native popup waits for user interaction, so use a generous timeout.
        sta::call(Duration::from_secs(600), move |owner| {
            let cm = if background {
                menu_for_background(owner, &path_bufs[0])?
            } else {
                menu_for_items(owner, &path_bufs)?
            };
            sta::pin_com_module(&cm);

            let dir = working_dir(&path_bufs, background);
            let mut cur = POINT::default();
            let _ = unsafe { GetCursorPos(&mut cur) };

            unsafe {
                let hmenu =
                    CreatePopupMenu().map_err(|e| format!("CreatePopupMenu failed: {e}"))?;
                let mut flags = CMF_NORMAL | CMF_EXPLORE;
                if !background {
                    flags |= CMF_CANRENAME;
                }
                if extended {
                    flags |= CMF_EXTENDEDVERBS;
                }
                if let Err(e) = cm.QueryContextMenu(hmenu, 0, 1, 0x7FFF, flags) {
                    let _ = DestroyMenu(hmenu);
                    return Err(format!("QueryContextMenu failed: {e}"));
                }

                let cm2: Option<IContextMenu2> = cm.cast().ok();
                let cm3: Option<IContextMenu3> = cm.cast().ok();
                MENU_HOOK.with(|h| {
                    *h.borrow_mut() = Some(Box::new(move |msg, wp, lp| match msg {
                        WM_INITMENUPOPUP | WM_DRAWITEM | WM_MEASUREITEM | WM_MENUCHAR => {
                            if let Some(c3) = &cm3 {
                                let mut res = LRESULT(0);
                                if c3.HandleMenuMsg2(msg, wp, lp, Some(&mut res)).is_ok() {
                                    return Some(res);
                                }
                            } else if let Some(c2) = &cm2 {
                                if c2.HandleMenuMsg(msg, wp, lp).is_ok() {
                                    return Some(LRESULT(0));
                                }
                            }
                            None
                        }
                        _ => None,
                    }));
                });

                apply_win32_menu_theme();
                let _ = SetForegroundWindow(owner);
                let cmd = TrackPopupMenuEx(
                    hmenu,
                    (TPM_RETURNCMD | TPM_RIGHTBUTTON).0,
                    cur.x,
                    cur.y,
                    owner,
                    None,
                );
                let _ = PostMessageW(owner, WM_NULL, WPARAM(0), LPARAM(0));
                MENU_HOOK.with(|h| *h.borrow_mut() = None);

                let id = cmd.0 as u32;
                let res = if id == 0 {
                    Ok("dismissed".to_owned())
                } else {
                    invoke_classic_offset(owner, &cm, dir.as_deref(), id - 1, cur)
                };
                let _ = DestroyMenu(hmenu);
                res
            }
        })
        .ok_or_else(|| "Native context menu timed out.".to_owned())?
    }
}

#[cfg(windows)]
pub use win::*;

#[cfg(not(windows))]
pub fn prewarm_shell_menu() {}

#[cfg(not(windows))]
pub fn query_packaged_shell_menu(
    _paths: Vec<String>,
    _background: bool,
) -> Result<ShellMenuResult, String> {
    Ok(ShellMenuResult {
        session_id: 0.0,
        items_json: "[]".to_owned(),
    })
}

#[cfg(not(windows))]
pub fn query_packaged_submenu(_session_id: f64, _item_id: u32) -> Result<String, String> {
    Ok("[]".to_owned())
}

#[cfg(not(windows))]
pub fn query_classic_shell_menu(
    _paths: Vec<String>,
    _background: bool,
    _extended: bool,
) -> Result<ShellMenuResult, String> {
    Ok(ShellMenuResult {
        session_id: 0.0,
        items_json: "[]".to_owned(),
    })
}

#[cfg(not(windows))]
pub fn query_shell_menu(
    _paths: Vec<String>,
    _background: bool,
    _extended: bool,
) -> Result<ShellMenuResult, String> {
    Ok(ShellMenuResult {
        session_id: 0.0,
        items_json: "[]".to_owned(),
    })
}

#[cfg(not(windows))]
pub fn invoke_shell_menu_item(
    _session_id: f64,
    _item_id: u32,
    _x: i32,
    _y: i32,
) -> Result<String, String> {
    Ok("dismissed".to_owned())
}

#[cfg(not(windows))]
pub fn release_shell_menu(_session_id: f64) {}

#[cfg(not(windows))]
pub fn release_all_shell_menus() {}

#[cfg(not(windows))]
pub fn show_native_context_menu(
    _paths: Vec<String>,
    _background: bool,
    _extended: bool,
) -> Result<String, String> {
    Ok("dismissed".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_win32_mnemonics_and_shortcut_hints() {
        assert_eq!(parse_win32_label("&Open"), ("Open".to_owned(), None));
        assert_eq!(
            parse_win32_label("Save && &Close\tCtrl+S"),
            ("Save & Close".to_owned(), Some("Ctrl+S".to_owned()))
        );
        assert_eq!(
            parse_win32_label("7-Zip(&Z)"),
            ("7-Zip(Z)".to_owned(), None)
        );
    }

    #[test]
    fn filters_duplicate_builtin_verbs_and_normalizes_separators() {
        assert!(is_hidden_verb("Copy"));
        assert!(is_hidden_verb("Windows.Delete"));
        assert!(!is_hidden_verb("7-Zip"));

        let sep = || ShellMenuItem {
            key: String::new(),
            id: 0,
            label: String::new(),
            shortcut: None,
            verb: String::new(),
            icon_uri: None,
            enabled: false,
            separator: true,
            source: "classic",
            has_submenu: false,
            children: Vec::new(),
        };
        let row = |id, label: &str| ShellMenuItem {
            key: make_stable_key("verb", "", label),
            id,
            label: label.to_owned(),
            shortcut: None,
            verb: String::new(),
            icon_uri: None,
            enabled: true,
            separator: false,
            source: "classic",
            has_submenu: false,
            children: Vec::new(),
        };

        let mut list = vec![sep(), row(1, "A"), sep(), sep(), row(2, "B"), sep()];
        normalize_separators(&mut list);
        assert_eq!(list.len(), 3);
        assert_eq!(list[0].label, "A");
        assert!(list[1].separator);
        assert_eq!(list[2].label, "B");
    }

    #[cfg(windows)]
    #[test]
    fn queries_real_windows_shell_menu_on_sta_thread() {
        let temp_dir = std::env::temp_dir().to_string_lossy().into_owned();
        let res = query_shell_menu(vec![temp_dir], true, false)
            .expect("query_shell_menu on background temp dir should succeed");
        assert!(res.session_id >= 1.0);
        let parsed: serde_json::Value = serde_json::from_str(&res.items_json).unwrap();
        assert!(parsed.is_array());
        release_shell_menu(res.session_id);
    }
}
