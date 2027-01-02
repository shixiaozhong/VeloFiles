//! Native Windows OLE outbound file drag-and-drop (`SHDoDragDrop` / `DoDragDrop`).
//!
//! Allows dragging files and folders from VeloFiles into external applications
//! (Chrome/Edge upload boxes, WeChat/QQ, Desktop, Windows Explorer, Photoshop, VS Code, etc.):
//! - Uses `SHCreateDataObject` when all dragged items share a single parent folder so Windows
//!   provides full Shell formats (`CF_HDROP`, `CFSTR_SHELLIDLIST`, Shell drag thumbnails, and
//!   native Aero drag tooltips).
//! - Falls back to a custom `CF_HDROP` `IDataObject` when items span multiple parent directories
//!   (e.g. dragged from File Shelf, Tags view, or Global Search) or on special UNC/WSL paths.

use std::path::Path;

use nsh_core::prelude::*;

/// Result returned from [`crate::OsShell::start_external_file_drag`] once the OS drag loop ends.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct ExternalDragResult {
    /// Performed drop effect: `"copy"`, `"move"`, `"link"`, or `"none"`.
    pub effect: String,
    /// True when the drag was cancelled (Escape pressed, mouse not down, or dropped on invalid target).
    pub cancelled: bool,
    /// Ctrl in OLE's button-up event. Unknown when the release wasn't observed.
    pub control_at_drop: Option<bool>,
}

impl ExternalDragResult {
    pub(crate) fn cancelled() -> Self {
        Self {
            effect: "none".to_owned(),
            cancelled: true,
            control_at_drop: None,
        }
    }
}

/// Pointer position relative to the receiving window's client area during an OLE drag.
#[derive(Debug, Clone, JsObject)]
pub struct ExternalDragPointer {
    /// Horizontal fraction of the client width, independent of monitor scaling.
    pub x: f64,
    /// Vertical fraction of the client height.
    pub y: f64,
    /// Whether the user is requesting a copy.
    pub control: bool,
}

/// Normalizes a filesystem path into a clean Windows path string suitable for Shell APIs & `CF_HDROP`.
pub fn normalize_drag_path(raw: &str) -> String {
    let trimmed = raw.trim();
    let stripped = trimmed
        .strip_prefix(r"\\?\UNC\")
        .map(|rest| format!(r"\\{rest}"))
        .or_else(|| trimmed.strip_prefix(r"\\?\").map(str::to_owned))
        .unwrap_or_else(|| trimmed.to_owned());
    stripped.replace('/', "\\")
}

/// Returns the shared parent directory when all `paths` live in the exact same folder.
pub fn common_parent_dir(paths: &[String]) -> Option<String> {
    if paths.is_empty() {
        return None;
    }
    let mut shared: Option<String> = None;
    for raw in paths {
        let parent = Path::new(raw).parent()?;
        let parent_str = parent.to_string_lossy().into_owned();
        if parent_str.is_empty() {
            return None;
        }
        match &shared {
            None => shared = Some(parent_str),
            Some(prev) => {
                if !prev.eq_ignore_ascii_case(&parent_str) {
                    return None;
                }
            }
        }
    }
    shared
}

/// Serializes a Windows `DROPFILES` struct header + double-null-terminated UTF-16LE file list.
pub fn build_dropfiles_bytes(paths: &[String]) -> Vec<u8> {
    // DROPFILES layout (20 bytes on both x86 and x64):
    //   u32 pFiles (offset = 20)
    //   i32 pt.x   (0)
    //   i32 pt.y   (0)
    //   i32 fNC    (0)
    //   i32 fWide  (1 = UTF-16)
    const HEADER_LEN: u32 = 20;
    let mut buf = Vec::with_capacity(HEADER_LEN as usize + paths.len() * 64 + 2);
    buf.extend_from_slice(&HEADER_LEN.to_le_bytes());
    buf.extend_from_slice(&0i32.to_le_bytes());
    buf.extend_from_slice(&0i32.to_le_bytes());
    buf.extend_from_slice(&0i32.to_le_bytes());
    buf.extend_from_slice(&1i32.to_le_bytes());

    for path in paths {
        for unit in path.encode_utf16() {
            buf.extend_from_slice(&unit.to_le_bytes());
        }
        buf.extend_from_slice(&0u16.to_le_bytes());
    }
    // Final double-null terminator
    buf.extend_from_slice(&0u16.to_le_bytes());
    buf
}

/// Decides whether the window currently under the pointer is outside the active foreground
/// VeloFiles window (including overlapping always-on-top apps or a second VeloFiles window
/// inside the same bounding rectangle).
pub(crate) fn is_hit_outside_drag_window(
    fg_root: isize,
    hit_root: isize,
    hit_owner: isize,
    hit_same_process: bool,
) -> bool {
    if fg_root == 0 {
        return false;
    }
    if hit_root == 0 {
        return true;
    }
    if hit_root == fg_root {
        return false;
    }
    // Tooltips and popups owned by the active VeloFiles window should not trigger handoff.
    if hit_same_process && hit_owner == fg_root {
        return false;
    }
    true
}

#[cfg(windows)]
mod win {
    use std::cell::Cell;
    use std::collections::HashMap;
    use std::ffi::OsStr;
    use std::mem::ManuallyDrop;
    use std::os::windows::ffi::OsStrExt;
    use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
    use std::sync::{Arc, Mutex, OnceLock};

    use windows::Win32::Foundation::{
        BOOL, DRAGDROP_S_CANCEL, DRAGDROP_S_DROP, DRAGDROP_S_USEDEFAULTCURSORS, DV_E_DVASPECT,
        DV_E_FORMATETC, DV_E_LINDEX, DV_E_TYMED, E_NOTIMPL, E_OUTOFMEMORY, GlobalFree, HWND,
        LPARAM, LRESULT, OLE_E_ADVISENOTSUPPORTED, POINT, S_OK, WPARAM,
    };
    use windows::Win32::Graphics::Gdi::{
        GetDC, GetDeviceCaps, LOGPIXELSX, ReleaseDC, ScreenToClient,
    };
    use windows::Win32::System::Com::{
        CoTaskMemFree, DATADIR_GET, DVASPECT_CONTENT, FORMATETC, IAdviseSink, IDataObject,
        IDataObject_Impl, IEnumFORMATETC, IEnumSTATDATA, STGMEDIUM, STGMEDIUM_0, TYMED_HGLOBAL,
    };
    use windows::Win32::System::Memory::{
        GMEM_MOVEABLE, GMEM_ZEROINIT, GlobalAlloc, GlobalLock, GlobalUnlock,
    };
    use windows::Win32::System::Ole::{
        CF_HDROP, DROPEFFECT, DROPEFFECT_COPY, DROPEFFECT_LINK, DROPEFFECT_MOVE, DROPEFFECT_NONE,
        DoDragDrop, IDropSource, IDropSource_Impl, IDropSourceNotify, IDropSourceNotify_Impl,
        OleInitialize, OleUninitialize,
    };
    use windows::Win32::System::SystemServices::{MK_CONTROL, MK_LBUTTON, MODIFIERKEYS_FLAGS};
    use windows::Win32::System::Threading::{
        AttachThreadInput, GetCurrentProcessId, GetCurrentThreadId,
    };
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, VK_CONTROL, VK_ESCAPE, VK_LBUTTON,
    };
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;
    use windows::Win32::UI::Shell::{
        ILCreateFromPathW, ILFindLastID, SHCreateDataObject, SHCreateStdEnumFmtEtc, SHDoDragDrop,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CallWindowProcW, EnumChildWindows, EnumThreadWindows, EnumWindows, GA_ROOT, GW_OWNER,
        GWLP_WNDPROC, GetAncestor, GetCursorPos, GetForegroundWindow, GetWindow, GetWindowTextW,
        GetWindowThreadProcessId, HTCLIENT, HWND_TOP, IDC_ARROW, IsWindow, IsWindowVisible,
        LoadCursorW, MA_NOACTIVATE, PostMessageW, PostThreadMessageW, SMTO_ABORTIFHUNG,
        SMTO_NORMAL, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SendMessageTimeoutW,
        SetCursor, SetForegroundWindow, SetWindowLongPtrW, SetWindowPos, WINDOWPOS, WM_CANCELMODE,
        WM_CAPTURECHANGED, WM_KEYDOWN, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEACTIVATE,
        WM_NCDESTROY, WM_NULL, WM_WINDOWPOSCHANGING, WNDPROC, WindowFromPoint,
    };
    use windows_core::{Error, HRESULT, PCWSTR, Result, implement};

    use super::{
        ExternalDragResult, build_dropfiles_bytes, common_parent_dir, is_hit_outside_drag_window,
        normalize_drag_path,
    };

    /// Tracks `(orig_wndproc, top_level_root_hwnd)` for Explorer windows (and child HWNDs)
    /// subclassed for inactive drag-through.
    static SUBCLASSED_HWNDS: OnceLock<Mutex<HashMap<isize, (isize, isize)>>> = OnceLock::new();
    /// Top-level HWND whose activation was deferred via `MA_NOACTIVATE` on `WM_LBUTTONDOWN` so a
    /// floating window stays on top while the user drags a file into it (just like Explorer).
    static DEFERRED_ACTIVATE_HWND: AtomicIsize = AtomicIsize::new(0);
    /// Set to `true` when native OLE drag starts from the deferred-activation window, so
    /// releasing the mouse after dragging does not pop VeloFiles over the target app.
    static EXTERNAL_DRAG_SUPPRESS_ACTIVATE: AtomicBool = AtomicBool::new(false);
    /// OLE selects the drop window on the drag STA. The UI samples it during that drag.
    static OLE_TARGET_HWND: AtomicIsize = AtomicIsize::new(0);
    // The UI owns folder eligibility. The OLE thread applies Ctrl from QueryContinueDrag.
    static MOVE_WITHOUT_CTRL: AtomicBool = AtomicBool::new(false);

    pub fn set_external_drag_move_target(enabled: bool) {
        MOVE_WITHOUT_CTRL.store(enabled, Ordering::Release);
    }

    fn clear_drag_target() {
        set_external_drag_move_target(false);
        OLE_TARGET_HWND.store(0, Ordering::Release);
    }

    fn subclassed_hwnds() -> &'static Mutex<HashMap<isize, (isize, isize)>> {
        SUBCLASSED_HWNDS.get_or_init(|| Mutex::new(HashMap::new()))
    }

    fn titlebar_height_px(hwnd: HWND) -> i32 {
        unsafe {
            let hdc = GetDC(hwnd);
            let dpi = if !hdc.is_invalid() {
                let d = GetDeviceCaps(hdc, LOGPIXELSX);
                let _ = ReleaseDC(hwnd, hdc);
                if d > 0 { d } else { 96 }
            } else {
                96
            };
            // Matches VeloFiles' custom title bar (`height: 40` + small safety margin).
            (44 * dpi + 48) / 96
        }
    }

    unsafe extern "system" fn explorer_drag_wndproc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        let key = hwnd.0 as isize;
        let (orig_ptr, root_key) = subclassed_hwnds()
            .lock()
            .ok()
            .and_then(|map| map.get(&key).copied())
            .unwrap_or((0, key));
        let root = HWND(root_key as *mut _);
        let call_orig = |h: HWND, m: u32, w: WPARAM, l: LPARAM| -> LRESULT {
            if orig_ptr != 0 {
                let proc: WNDPROC = unsafe { std::mem::transmute(orig_ptr) };
                unsafe { CallWindowProcW(proc, h, m, w, l) }
            } else {
                LRESULT(0)
            }
        };

        match msg {
            WM_MOUSEACTIVATE => {
                let hit_test = (lparam.0 & 0xFFFF) as u32;
                let mouse_msg = ((lparam.0 >> 16) & 0xFFFF) as u32;
                if hit_test == HTCLIENT && mouse_msg == WM_LBUTTONDOWN {
                    let mut pt = POINT::default();
                    if unsafe { GetCursorPos(&mut pt) }.is_ok()
                        && unsafe { ScreenToClient(root, &mut pt) }.as_bool()
                        && pt.y >= titlebar_height_px(root)
                    {
                        DEFERRED_ACTIVATE_HWND.store(root_key, Ordering::Release);
                        EXTERNAL_DRAG_SUPPRESS_ACTIVATE.store(false, Ordering::Release);
                        return LRESULT(MA_NOACTIVATE as isize);
                    }
                }
                call_orig(hwnd, msg, wparam, lparam)
            }
            WM_WINDOWPOSCHANGING => {
                if key == root_key
                    && DEFERRED_ACTIVATE_HWND.load(Ordering::Acquire) == root_key
                    && lparam.0 != 0
                {
                    let lbutton_down =
                        unsafe { (GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16 & 0x8000) != 0 };
                    if lbutton_down || EXTERNAL_DRAG_SUPPRESS_ACTIVATE.load(Ordering::Acquire) {
                        let wp = unsafe { &mut *(lparam.0 as *mut WINDOWPOS) };
                        wp.flags |= SWP_NOZORDER | SWP_NOACTIVATE;
                    }
                }
                call_orig(hwnd, msg, wparam, lparam)
            }
            WM_LBUTTONUP => {
                // Consume the pending press before NSH releases capture and dispatches
                // the click (which may itself open a new window).
                if DEFERRED_ACTIVATE_HWND
                    .compare_exchange(root_key, 0, Ordering::AcqRel, Ordering::Acquire)
                    .is_ok()
                    && !EXTERNAL_DRAG_SUPPRESS_ACTIVATE.swap(false, Ordering::AcqRel)
                {
                    // NSH calls SetFocus on button-down. WM_ACTIVATE can therefore
                    // arrive while SWP_NOZORDER still keeps us behind the drop target.
                    // SetForegroundWindow alone won't raise an already active window.
                    unsafe {
                        let _ = SetWindowPos(
                            root,
                            HWND_TOP,
                            0,
                            0,
                            0,
                            0,
                            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                        );
                        let _ = SetForegroundWindow(root);
                    }
                }
                call_orig(hwnd, msg, wparam, lparam)
            }
            WM_CANCELMODE | WM_CAPTURECHANGED => {
                // A cancelled press may see no button-up. OLE intentionally takes
                // capture from NSH and owns its own cleanup until the drag ends.
                if key == root_key
                    && DEFERRED_ACTIVATE_HWND.load(Ordering::Acquire) == root_key
                    && !EXTERNAL_DRAG_SUPPRESS_ACTIVATE.load(Ordering::Acquire)
                    && (msg != WM_CAPTURECHANGED
                        || lparam.0 == 0
                        || root_hwnd(HWND(lparam.0 as *mut _)) != root)
                {
                    let _ = DEFERRED_ACTIVATE_HWND.compare_exchange(
                        root_key,
                        0,
                        Ordering::AcqRel,
                        Ordering::Acquire,
                    );
                }
                call_orig(hwnd, msg, wparam, lparam)
            }
            WM_NCDESTROY => {
                if key == root_key {
                    let _ = DEFERRED_ACTIVATE_HWND.compare_exchange(
                        root_key,
                        0,
                        Ordering::AcqRel,
                        Ordering::Acquire,
                    );
                }
                if let Ok(mut map) = subclassed_hwnds().lock() {
                    map.remove(&key);
                }
                call_orig(hwnd, msg, wparam, lparam)
            }
            _ => call_orig(hwnd, msg, wparam, lparam),
        }
    }

    fn hook_hwnd(hwnd: HWND, root_key: isize) -> bool {
        let key = hwnd.0 as isize;
        let Ok(mut map) = subclassed_hwnds().lock() else {
            return false;
        };
        if map.contains_key(&key) {
            return false;
        }
        let prev = unsafe {
            SetWindowLongPtrW(
                hwnd,
                GWLP_WNDPROC,
                explorer_drag_wndproc as *const () as isize,
            )
        };
        if prev != 0 {
            map.insert(key, (prev, root_key));
            return true;
        }
        false
    }

    /// Installs the `WM_MOUSEACTIVATE` / `WM_WINDOWPOSCHANGING` deferred-activation hook on all
    /// visible top-level VeloFiles explorer windows and their child HWNDs (idempotent).
    pub fn enable_inactive_drag_through() {
        unsafe extern "system" fn enum_child(child: HWND, lparam: LPARAM) -> BOOL {
            let root_key = lparam.0;
            let _ = hook_hwnd(child, root_key);
            BOOL(1)
        }

        unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
            let pid = lparam.0 as u32;
            let mut win_pid: u32 = 0;
            unsafe { GetWindowThreadProcessId(hwnd, Some(&mut win_pid)) };
            if win_pid != pid || !unsafe { IsWindowVisible(hwnd) }.as_bool() {
                return BOOL(1);
            }
            // Only hook Explorer main windows ("VeloFiles"), never floating popups like Quick Launcher.
            let mut buf = [0u16; 128];
            let len = unsafe { GetWindowTextW(hwnd, &mut buf) } as usize;
            if len == 0 {
                return BOOL(1);
            }
            let title = String::from_utf16_lossy(&buf[..len]);
            if title != "VeloFiles" && !title.starts_with("VeloFiles ") {
                return BOOL(1);
            }
            let root_key = hwnd.0 as isize;
            if hook_hwnd(hwnd, root_key) {
                crate::logging::write_log(
                    "INFO",
                    "drag_out",
                    &format!(
                        "Installed inactive drag-through hook on HWND {root_key:#x} ({title})"
                    ),
                );
            }
            let _ = unsafe { EnumChildWindows(hwnd, Some(enum_child), LPARAM(root_key)) };
            BOOL(1)
        }

        let pid = unsafe { GetCurrentProcessId() };
        let _ = unsafe { EnumWindows(Some(enum_proc), LPARAM(pid as isize)) };
    }

    fn resolve_drag_source_hwnd() -> Option<(HWND, u32)> {
        unsafe {
            let current_pid = GetCurrentProcessId();
            // 1. Prefer the window whose activation was just deferred via MA_NOACTIVATE, so an
            // inactive maximized VeloFiles window can drag directly into a floating window above it.
            let deferred_raw = DEFERRED_ACTIVATE_HWND.load(Ordering::Acquire);
            if deferred_raw != 0 {
                let hwnd = HWND(deferred_raw as *mut _);
                if IsWindow(hwnd).as_bool() {
                    let mut pid: u32 = 0;
                    let tid = GetWindowThreadProcessId(hwnd, Some(&mut pid));
                    if pid == current_pid && tid != 0 {
                        EXTERNAL_DRAG_SUPPRESS_ACTIVATE.store(true, Ordering::Release);
                        return Some((hwnd, tid));
                    }
                }
            }
            // 2. Otherwise require VeloFiles to be the foreground process so we never start
            // SHDoDragDrop from an unrelated background thread without mouse capture.
            let fg_hwnd = GetForegroundWindow();
            if fg_hwnd != HWND::default() {
                let mut fg_pid: u32 = 0;
                let fg_tid = GetWindowThreadProcessId(fg_hwnd, Some(&mut fg_pid));
                if fg_pid == current_pid && fg_tid != 0 {
                    return Some((fg_hwnd, fg_tid));
                }
            }
            None
        }
    }

    fn root_hwnd(hwnd: HWND) -> HWND {
        let root = unsafe { GetAncestor(hwnd, GA_ROOT) };
        if root != HWND::default() { root } else { hwnd }
    }

    pub fn can_continue_external_drag() -> bool {
        unsafe {
            let lbutton_down = (GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16 & 0x8000) != 0;
            let escape_down = (GetAsyncKeyState(VK_ESCAPE.0 as i32) as u16 & 0x8000) != 0;
            lbutton_down && !escape_down
        }
    }

    pub fn is_cursor_over_other_window() -> bool {
        unsafe {
            // Only query during a physical drag so headless/synthetic pointer tests stay deterministic.
            if !can_continue_external_drag() {
                return false;
            }
            let fg_hwnd = GetForegroundWindow();
            if fg_hwnd == HWND::default() {
                return false;
            }
            let current_pid = GetCurrentProcessId();
            let mut fg_pid: u32 = 0;
            let _ = GetWindowThreadProcessId(fg_hwnd, Some(&mut fg_pid));
            if fg_pid != current_pid {
                return false;
            }
            let fg_root = root_hwnd(fg_hwnd);
            let mut pt = POINT::default();
            if GetCursorPos(&mut pt).is_err() {
                return false;
            }
            let hit_hwnd = WindowFromPoint(pt);
            let hit_root = if hit_hwnd == HWND::default() {
                HWND::default()
            } else {
                root_hwnd(hit_hwnd)
            };
            let mut hit_pid: u32 = 0;
            if hit_root != HWND::default() {
                let _ = GetWindowThreadProcessId(hit_root, Some(&mut hit_pid));
            }
            let hit_owner = if hit_root != HWND::default() {
                GetWindow(hit_root, GW_OWNER).unwrap_or_default()
            } else {
                HWND::default()
            };
            is_hit_outside_drag_window(
                fg_root.0 as isize,
                hit_root.0 as isize,
                hit_owner.0 as isize,
                hit_pid == current_pid,
            )
        }
    }

    pub fn is_control_key_down() -> bool {
        unsafe { (GetAsyncKeyState(VK_CONTROL.0 as i32) as u16 & 0x8000) != 0 }
    }

    fn drag_preview_window(pt: POINT) -> Option<HWND> {
        let target = OLE_TARGET_HWND.load(Ordering::Acquire);
        if target != 0 {
            return Some(root_hwnd(HWND(target as *mut _)));
        }
        // Some shell wrappers don't forward IDropSourceNotify. Never normalize
        // against a tooltip or the shell's tiny drag image under the cursor.
        let hit = root_hwnd(unsafe { WindowFromPoint(pt) });
        let owner = unsafe { GetWindow(hit, GW_OWNER) }.unwrap_or_default();
        let windows = subclassed_hwnds().lock().ok()?;
        [hit, owner]
            .into_iter()
            .find(|hwnd| windows.contains_key(&(hwnd.0 as isize)))
    }

    fn own_drag_window() -> Option<(HWND, POINT)> {
        let mut pt = POINT::default();
        unsafe { GetCursorPos(&mut pt) }.ok()?;
        let root = drag_preview_window(pt)?;
        let mut pid = 0;
        unsafe {
            GetWindowThreadProcessId(root, Some(&mut pid));
            (pid == GetCurrentProcessId()).then_some((root, pt))
        }
    }

    pub fn external_drag_pointer() -> Option<super::ExternalDragPointer> {
        if !can_continue_external_drag() {
            return None;
        }
        let (root, pt) = own_drag_window()?;
        client_drag_pointer(root, pt)
    }

    fn client_drag_pointer(root: HWND, mut pt: POINT) -> Option<super::ExternalDragPointer> {
        use windows::Win32::Foundation::RECT;
        use windows::Win32::UI::WindowsAndMessaging::GetClientRect;

        // Fallback until the first NSH drag-over event arrives.
        unsafe {
            if !ScreenToClient(root, &mut pt).as_bool() {
                return None;
            }
            let mut rect = RECT::default();
            GetClientRect(root, &mut rect).ok()?;
            if !(0..rect.right).contains(&pt.x) || !(0..rect.bottom).contains(&pt.y) {
                return None;
            }
            Some(super::ExternalDragPointer {
                x: pt.x as f64 / rect.right as f64,
                y: pt.y as f64 / rect.bottom as f64,
                control: is_control_key_down(),
            })
        }
    }

    fn wake_ole_drag_thread(sta_tid: u32, force_cancel: bool) {
        unsafe extern "system" fn post_wake(hwnd: HWND, lparam: LPARAM) -> BOOL {
            let force_cancel = lparam.0 != 0;
            unsafe {
                if force_cancel {
                    let _ = PostMessageW(hwnd, WM_KEYDOWN, WPARAM(VK_ESCAPE.0 as usize), LPARAM(0));
                    let _ = PostMessageW(hwnd, WM_CANCELMODE, WPARAM(0), LPARAM(0));
                } else {
                    let _ = PostMessageW(hwnd, WM_LBUTTONUP, WPARAM(0), LPARAM(0));
                }
            }
            BOOL(1)
        }

        unsafe {
            let _ = EnumThreadWindows(
                sta_tid,
                Some(post_wake),
                LPARAM(if force_cancel { 1 } else { 0 }),
            );
            let _ = PostThreadMessageW(sta_tid, WM_NULL, WPARAM(0), LPARAM(0));
        }
    }

    fn to_wide_null(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(Some(0)).collect()
    }

    #[implement(IDropSource, IDropSourceNotify)]
    struct ExplorerDropSource {
        control_at_drop: Arc<OnceLock<bool>>,
        control: Cell<bool>,
    }

    impl IDropSourceNotify_Impl for ExplorerDropSource_Impl {
        fn DragEnterTarget(&self, hwndtarget: HWND) -> Result<()> {
            OLE_TARGET_HWND.store(hwndtarget.0 as isize, Ordering::Release);
            Ok(())
        }

        fn DragLeaveTarget(&self) -> Result<()> {
            clear_drag_target();
            Ok(())
        }
    }

    impl IDropSource_Impl for ExplorerDropSource_Impl {
        fn QueryContinueDrag(
            &self,
            fescapepressed: BOOL,
            grfkeystate: MODIFIERKEYS_FLAGS,
        ) -> HRESULT {
            let async_escape =
                unsafe { (GetAsyncKeyState(VK_ESCAPE.0 as i32) as u16 & 0x8000) != 0 };
            if fescapepressed.as_bool() || async_escape {
                return DRAGDROP_S_CANCEL;
            }
            // A physical key poll can already be ahead of the queued mouse event.
            // Take both button and Ctrl from the same OLE event.
            let control = (grfkeystate.0 & MK_CONTROL.0) != 0;
            self.control.set(control);
            if (grfkeystate.0 & MK_LBUTTON.0) == 0 {
                let _ = self.control_at_drop.set(control);
                return DRAGDROP_S_DROP;
            }
            S_OK
        }

        fn GiveFeedback(&self, effect: DROPEFFECT) -> HRESULT {
            // NSH reports Copy even for our same-volume moves. Remove the copy
            // plus sign and let the existing "Move to …" badge describe the action.
            // Only change the cursor, never the effect returned by DoDragDrop.
            if effect == DROPEFFECT_COPY
                && !self.control.get()
                && MOVE_WITHOUT_CTRL.load(Ordering::Acquire)
                && own_drag_window().is_some()
                && let Ok(arrow) = unsafe { LoadCursorW(None, IDC_ARROW) }
            {
                unsafe { SetCursor(arrow) };
                return S_OK;
            }
            DRAGDROP_S_USEDEFAULTCURSORS
        }
    }

    #[implement(IDataObject)]
    pub(super) struct HdropDataObject {
        dropfiles_bytes: Vec<u8>,
    }

    impl HdropDataObject {
        pub(super) fn new(paths: &[String]) -> Self {
            Self {
                dropfiles_bytes: build_dropfiles_bytes(paths),
            }
        }

        fn validate_format(pformatetc: *const FORMATETC) -> Result<()> {
            if pformatetc.is_null() {
                return Err(Error::from(DV_E_FORMATETC));
            }
            let fmt = unsafe { &*pformatetc };
            if fmt.cfFormat != CF_HDROP.0 {
                return Err(Error::from(DV_E_FORMATETC));
            }
            if fmt.dwAspect != DVASPECT_CONTENT.0 {
                return Err(Error::from(DV_E_DVASPECT));
            }
            if fmt.lindex != -1 {
                return Err(Error::from(DV_E_LINDEX));
            }
            if (fmt.tymed & TYMED_HGLOBAL.0 as u32) == 0 {
                return Err(Error::from(DV_E_TYMED));
            }
            Ok(())
        }
    }

    impl IDataObject_Impl for HdropDataObject_Impl {
        fn GetData(&self, pformatetcin: *const FORMATETC) -> Result<STGMEDIUM> {
            HdropDataObject::validate_format(pformatetcin)?;
            unsafe {
                let len = self.dropfiles_bytes.len();
                let hglobal = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, len)
                    .map_err(|_| Error::from(E_OUTOFMEMORY))?;
                let ptr = GlobalLock(hglobal);
                if ptr.is_null() {
                    let _ = GlobalFree(hglobal);
                    return Err(Error::from(E_OUTOFMEMORY));
                }
                std::ptr::copy_nonoverlapping(self.dropfiles_bytes.as_ptr(), ptr as *mut u8, len);
                let _ = GlobalUnlock(hglobal);
                Ok(STGMEDIUM {
                    tymed: TYMED_HGLOBAL.0 as u32,
                    u: STGMEDIUM_0 { hGlobal: hglobal },
                    pUnkForRelease: ManuallyDrop::new(None),
                })
            }
        }

        fn GetDataHere(
            &self,
            _pformatetc: *const FORMATETC,
            _pmedium: *mut STGMEDIUM,
        ) -> Result<()> {
            Err(Error::from(E_NOTIMPL))
        }

        fn QueryGetData(&self, pformatetc: *const FORMATETC) -> HRESULT {
            match HdropDataObject::validate_format(pformatetc) {
                Ok(()) => S_OK,
                Err(e) => e.code(),
            }
        }

        fn GetCanonicalFormatEtc(
            &self,
            _pformatectin: *const FORMATETC,
            pformatetcout: *mut FORMATETC,
        ) -> HRESULT {
            if !pformatetcout.is_null() {
                unsafe {
                    (*pformatetcout).ptd = std::ptr::null_mut();
                }
            }
            E_NOTIMPL
        }

        fn SetData(
            &self,
            _pformatetc: *const FORMATETC,
            _pmedium: *const STGMEDIUM,
            _frelease: BOOL,
        ) -> Result<()> {
            Err(Error::from(E_NOTIMPL))
        }

        fn EnumFormatEtc(&self, dwdirection: u32) -> Result<IEnumFORMATETC> {
            if dwdirection != DATADIR_GET.0 as u32 {
                return Err(Error::from(E_NOTIMPL));
            }
            let fmt = FORMATETC {
                cfFormat: CF_HDROP.0,
                ptd: std::ptr::null_mut(),
                dwAspect: DVASPECT_CONTENT.0,
                lindex: -1,
                tymed: TYMED_HGLOBAL.0 as u32,
            };
            unsafe { SHCreateStdEnumFmtEtc(&[fmt]) }
        }

        fn DAdvise(
            &self,
            _pformatetc: *const FORMATETC,
            _advf: u32,
            _padvsink: Option<&IAdviseSink>,
        ) -> Result<u32> {
            Err(Error::from(OLE_E_ADVISENOTSUPPORTED))
        }

        fn DUnadvise(&self, _dwconnection: u32) -> Result<()> {
            Err(Error::from(OLE_E_ADVISENOTSUPPORTED))
        }

        fn EnumDAdvise(&self) -> Result<IEnumSTATDATA> {
            Err(Error::from(OLE_E_ADVISENOTSUPPORTED))
        }
    }

    /// Creates a native Shell `IDataObject` via `SHCreateDataObject` when all paths share a
    /// parent folder, falling back to [`HdropDataObject`] for multi-folder selections or UNC paths.
    pub(super) fn create_file_data_object(paths: &[String]) -> Result<IDataObject> {
        if let Some(parent_dir) = common_parent_dir(paths)
            && let Some(shell_obj) = try_create_shell_data_object(&parent_dir, paths)
        {
            return Ok(shell_obj);
        }
        Ok(HdropDataObject::new(paths).into())
    }

    fn try_create_shell_data_object(parent_dir: &str, paths: &[String]) -> Option<IDataObject> {
        unsafe {
            let parent_w = to_wide_null(parent_dir);
            let parent_pidl = ILCreateFromPathW(PCWSTR(parent_w.as_ptr()));
            if parent_pidl.is_null() {
                return None;
            }

            let mut full_pidls: Vec<*mut ITEMIDLIST> = Vec::with_capacity(paths.len());
            let mut child_pidls: Vec<*const ITEMIDLIST> = Vec::with_capacity(paths.len());

            for p in paths {
                let w = to_wide_null(p);
                let pidl = ILCreateFromPathW(PCWSTR(w.as_ptr()));
                if pidl.is_null() {
                    for owned in full_pidls {
                        CoTaskMemFree(Some(owned as *const _));
                    }
                    CoTaskMemFree(Some(parent_pidl as *const _));
                    return None;
                }
                let child = ILFindLastID(pidl);
                full_pidls.push(pidl);
                child_pidls.push(child as *const ITEMIDLIST);
            }

            let res: Result<IDataObject> =
                SHCreateDataObject(Some(parent_pidl), Some(&child_pidls), None);

            for owned in full_pidls {
                CoTaskMemFree(Some(owned as *const _));
            }
            CoTaskMemFree(Some(parent_pidl as *const _));

            res.ok()
        }
    }

    fn effect_label(effect: DROPEFFECT) -> &'static str {
        if (effect.0 & DROPEFFECT_MOVE.0) != 0 {
            "move"
        } else if (effect.0 & DROPEFFECT_COPY.0) != 0 {
            "copy"
        } else if (effect.0 & DROPEFFECT_LINK.0) != 0 {
            "link"
        } else {
            "none"
        }
    }

    pub fn start_external_file_drag(raw_paths: Vec<String>) -> ExternalDragResult {
        let paths: Vec<String> = raw_paths
            .into_iter()
            .map(|p| normalize_drag_path(&p))
            .filter(|p| !p.is_empty() && std::path::Path::new(p).exists())
            .collect();
        if paths.is_empty() {
            return ExternalDragResult::cancelled();
        }

        // Only launch an OS modal drag loop while the physical left mouse button is actually held.
        // This guarantees headless/synthetic tests and already-released drags return immediately.
        let lbutton_down = unsafe { (GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16 & 0x8000) != 0 };
        if !lbutton_down {
            return ExternalDragResult::cancelled();
        }

        // Run on a dedicated one-shot OLE STA thread so the NSH UI thread stays free to process
        // WM_CANCELMODE and any cross-thread COM calls while Windows runs the modal drag loop.
        let handle = std::thread::Builder::new()
            .name("velofiles-ole-drag".into())
            .spawn(move || run_drag_on_sta(&paths));

        match handle {
            Ok(h) => h.join().unwrap_or_else(|_| ExternalDragResult::cancelled()),
            Err(_) => ExternalDragResult::cancelled(),
        }
    }

    fn run_drag_on_sta(paths: &[String]) -> ExternalDragResult {
        unsafe {
            if OleInitialize(None).is_err() {
                return ExternalDragResult::cancelled();
            }

            let result = (|| -> ExternalDragResult {
                let Ok(data_obj) = create_file_data_object(paths) else {
                    return ExternalDragResult::cancelled();
                };
                let control_at_drop = Arc::new(OnceLock::new());
                let drop_source: IDropSource = ExplorerDropSource {
                    control_at_drop: Arc::clone(&control_at_drop),
                    control: Cell::new(false),
                }
                .into();

                // Resolve either the foreground VeloFiles window OR an inactive VeloFiles window
                // whose activation was deferred via `MA_NOACTIVATE` (drag-through into a floating
                // app). In both cases VeloFiles' own UI thread owns the live mouse-down gesture.
                let sta_tid = GetCurrentThreadId();
                let Some((source_hwnd, source_tid)) = resolve_drag_source_hwnd() else {
                    return ExternalDragResult::cancelled();
                };
                let mut attached_tid: u32 = 0;
                if source_tid != 0 && source_tid != sta_tid {
                    let _ = SendMessageTimeoutW(
                        source_hwnd,
                        WM_CANCELMODE,
                        WPARAM(0),
                        LPARAM(0),
                        SMTO_ABORTIFHUNG | SMTO_NORMAL,
                        250,
                        None,
                    );
                    if AttachThreadInput(sta_tid, source_tid, true).as_bool() {
                        attached_tid = source_tid;
                    }
                }

                // Re-check physical button after releasing capture in case user released mid-handoff.
                let still_down = (GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16 & 0x8000) != 0;
                let outcome = if !still_down {
                    ExternalDragResult::cancelled()
                } else {
                    // Guard against lost mouse capture (e.g. Alt+Tab task switcher or button
                    // release mid-handoff) so SHDoDragDrop can never stall in GetMessageW.
                    let drag_done = Arc::new(AtomicBool::new(false));
                    let watchdog_done = Arc::clone(&drag_done);
                    let observed_release = Arc::clone(&control_at_drop);
                    let watchdog = std::thread::Builder::new()
                        .name("velofiles-ole-watchdog".into())
                        .spawn(move || {
                            let mut released_ticks = 0u32;
                            let mut synthetic_release = false;
                            while !watchdog_done.load(Ordering::Acquire) {
                                std::thread::sleep(std::time::Duration::from_millis(30));
                                if watchdog_done.load(Ordering::Acquire) {
                                    break;
                                }
                                let lbutton_down =
                                    (GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16 & 0x8000) != 0;
                                let escape_down =
                                    (GetAsyncKeyState(VK_ESCAPE.0 as i32) as u16 & 0x8000) != 0;
                                if !lbutton_down || escape_down {
                                    released_ticks = released_ticks.saturating_add(1);
                                    if released_ticks == 3 {
                                        // Our recovery WM_LBUTTONUP carries no real modifiers.
                                        synthetic_release |=
                                            !escape_down && observed_release.get().is_none();
                                        wake_ole_drag_thread(sta_tid, escape_down);
                                    } else if released_ticks >= 8
                                        && released_ticks.is_multiple_of(4)
                                    {
                                        wake_ole_drag_thread(sta_tid, true);
                                    }
                                } else {
                                    released_ticks = 0;
                                }
                            }
                            synthetic_release
                        })
                        .ok();

                    let allowed =
                        DROPEFFECT(DROPEFFECT_COPY.0 | DROPEFFECT_MOVE.0 | DROPEFFECT_LINK.0);
                    clear_drag_target();
                    let (dropped, performed) =
                        match SHDoDragDrop(None, &data_obj, Some(&drop_source), allowed) {
                            Ok(effect) => {
                                let did_drop =
                                    control_at_drop.get().is_some() || effect != DROPEFFECT_NONE;
                                (did_drop, effect)
                            }
                            Err(_) => {
                                clear_drag_target();
                                let mut fallback_effect = DROPEFFECT_NONE;
                                let hr2 = DoDragDrop(
                                    &data_obj,
                                    &drop_source,
                                    allowed,
                                    &mut fallback_effect,
                                );
                                (hr2 == DRAGDROP_S_DROP, fallback_effect)
                            }
                        };

                    clear_drag_target();
                    drag_done.store(true, Ordering::Release);
                    let synthetic_release =
                        watchdog.is_some_and(|handle| handle.join().unwrap_or(true));

                    ExternalDragResult {
                        effect: if dropped {
                            effect_label(performed).to_owned()
                        } else {
                            "none".to_owned()
                        },
                        cancelled: !dropped,
                        control_at_drop: control_at_drop
                            .get()
                            .copied()
                            .filter(|_| dropped && !synthetic_release),
                    }
                };

                if attached_tid != 0 {
                    let _ = AttachThreadInput(sta_tid, attached_tid, false);
                }
                DEFERRED_ACTIVATE_HWND.store(0, Ordering::Release);
                EXTERNAL_DRAG_SUPPRESS_ACTIVATE.store(false, Ordering::Release);
                outcome
            })();

            OleUninitialize();
            result
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use windows::Win32::System::Ole::ReleaseStgMedium;
        use windows::Win32::UI::Shell::{DragQueryFileW, HDROP};
        use windows::Win32::UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, GetCursor, GetDesktopWindow, IDC_WAIT, WS_POPUP,
        };
        use windows_core::{Interface, w};

        #[test]
        fn ole_drop_uses_ctrl_from_button_up_not_previous_hover_or_live_keyboard() {
            for (hover, release, expected) in [
                (MK_LBUTTON, MK_CONTROL, true),
                (MK_LBUTTON | MK_CONTROL, MODIFIERKEYS_FLAGS(0), false),
            ] {
                let control_at_drop = Arc::new(OnceLock::new());
                let source: IDropSource = ExplorerDropSource {
                    control_at_drop: Arc::clone(&control_at_drop),
                    control: Cell::new(false),
                }
                .into();
                unsafe {
                    assert_eq!(source.QueryContinueDrag(false, hover), S_OK);
                    assert_eq!(control_at_drop.get(), None);
                    assert_eq!(source.QueryContinueDrag(false, release), DRAGDROP_S_DROP);
                }
                assert_eq!(control_at_drop.get(), Some(&expected));
            }
        }

        fn with_ole_target(check: impl FnOnce(&IDropSource, &IDropSourceNotify, HWND)) {
            // IDropSourceNotify publishes one active target to the UI thread.
            static DRAG: Mutex<()> = Mutex::new(());
            let _guard = DRAG.lock().unwrap();
            let source: IDropSource = ExplorerDropSource {
                control_at_drop: Arc::new(OnceLock::new()),
                control: Cell::new(false),
            }
            .into();
            let notify: IDropSourceNotify = source.cast().unwrap();
            unsafe {
                let window = CreateWindowExW(
                    Default::default(),
                    w!("STATIC"),
                    w!(""),
                    WS_POPUP,
                    -200,
                    100,
                    800,
                    500,
                    None,
                    None,
                    None,
                    None,
                )
                .unwrap();
                notify.DragEnterTarget(window).unwrap();
                check(&source, &notify, window);
                notify.DragLeaveTarget().unwrap();
                assert_eq!(OLE_TARGET_HWND.load(Ordering::Acquire), 0);
                DestroyWindow(window).unwrap();
            }
        }

        #[test]
        fn drag_preview_uses_ole_target_client_even_when_hit_testing_misses() {
            use windows::Win32::Graphics::Gdi::ClientToScreen;

            with_ole_target(|_, _, window| unsafe {
                // Hidden window, outside the origin, with a point near the tab strip.
                let mut pt = POINT { x: 400, y: 15 };
                assert!(ClientToScreen(window, &mut pt).as_bool());
                let root = drag_preview_window(pt).unwrap();
                let pointer = client_drag_pointer(root, pt).unwrap();
                assert_eq!((pointer.x, pointer.y), (0.5, 0.03));
                pt.y -= 16;
                assert!(client_drag_pointer(root, pt).is_none());
            });
        }

        #[test]
        fn move_cursor_follows_ctrl_only_on_accepted_own_folder_targets() {
            with_ole_target(|source, notify, window| unsafe {
                let default = DRAGDROP_S_USEDEFAULTCURSORS;
                assert_eq!(source.QueryContinueDrag(false, MK_LBUTTON), S_OK);
                assert_eq!(source.GiveFeedback(DROPEFFECT_COPY), default);
                set_external_drag_move_target(true);
                for effect in [DROPEFFECT_NONE, DROPEFFECT_MOVE, DROPEFFECT_LINK] {
                    assert_eq!(source.GiveFeedback(effect), default);
                }
                let original = SetCursor(LoadCursorW(None, IDC_WAIT).unwrap());
                let feedback = source.GiveFeedback(DROPEFFECT_COPY);
                let cursor = GetCursor();
                SetCursor(original);
                assert_eq!(feedback, S_OK);
                assert_eq!(cursor, LoadCursorW(None, IDC_ARROW).unwrap());

                assert_eq!(
                    source.QueryContinueDrag(false, MK_LBUTTON | MK_CONTROL),
                    S_OK
                );
                assert_eq!(source.GiveFeedback(DROPEFFECT_COPY), default);
                assert_eq!(source.QueryContinueDrag(false, MK_LBUTTON), S_OK);
                assert_eq!(source.GiveFeedback(DROPEFFECT_COPY), S_OK);
                SetCursor(original);

                notify.DragLeaveTarget().unwrap();
                notify.DragEnterTarget(window).unwrap();
                assert_eq!(source.GiveFeedback(DROPEFFECT_COPY), default);
                notify.DragLeaveTarget().unwrap();
                notify.DragEnterTarget(GetDesktopWindow()).unwrap();
                // Even a late UI update must not override another process's cursor.
                set_external_drag_move_target(true);
                assert_eq!(source.GiveFeedback(DROPEFFECT_COPY), default);
            });
        }

        #[test]
        fn deferred_click_raises_window_but_drag_release_preserves_z_order() {
            use windows::Win32::UI::WindowsAndMessaging::{
                CreateWindowExW, DestroyWindow, GetTopWindow, SendMessageW, WA_ACTIVE, WM_ACTIVATE,
                WS_CHILD, WS_POPUP,
            };
            use windows_core::w;

            // Two siblings under a hidden parent keep this test off the user's desktop.
            unsafe {
                let create = |parent: HWND| {
                    CreateWindowExW(
                        Default::default(),
                        w!("STATIC"),
                        w!(""),
                        if parent.is_invalid() {
                            WS_POPUP
                        } else {
                            WS_CHILD
                        },
                        0,
                        0,
                        100,
                        100,
                        parent,
                        None,
                        None,
                        None,
                    )
                    .unwrap()
                };
                let parent = create(HWND::default());
                let overlay = create(parent);
                let source = create(parent);
                let key = source.0 as isize;
                assert!(hook_hwnd(source, key));
                assert_eq!(GetTopWindow(parent).unwrap(), overlay);

                DEFERRED_ACTIVATE_HWND.store(key, Ordering::Release);
                EXTERNAL_DRAG_SUPPRESS_ACTIVATE.store(true, Ordering::Release);
                SendMessageW(source, WM_CANCELMODE, WPARAM(0), LPARAM(0));
                assert_eq!(DEFERRED_ACTIVATE_HWND.load(Ordering::Acquire), key);
                SendMessageW(source, WM_LBUTTONUP, WPARAM(0), LPARAM(0));
                assert_eq!(GetTopWindow(parent).unwrap(), overlay);

                // Lost capture without an OLE drag must not raise the window later.
                DEFERRED_ACTIVATE_HWND.store(key, Ordering::Release);
                SendMessageW(source, WM_CAPTURECHANGED, WPARAM(0), LPARAM(0));
                SendMessageW(source, WM_LBUTTONUP, WPARAM(0), LPARAM(0));
                assert_eq!(GetTopWindow(parent).unwrap(), overlay);

                // NSH sets focus on press. Activation can arrive before the queued button-up.
                DEFERRED_ACTIVATE_HWND.store(key, Ordering::Release);
                EXTERNAL_DRAG_SUPPRESS_ACTIVATE.store(false, Ordering::Release);
                SendMessageW(source, WM_ACTIVATE, WPARAM(WA_ACTIVE as usize), LPARAM(0));
                SendMessageW(source, WM_LBUTTONUP, WPARAM(0), LPARAM(0));
                let top = GetTopWindow(parent).unwrap();
                DestroyWindow(parent).unwrap();
                assert_eq!(top, source);
            }
        }

        fn extract_hdrop_paths(data_obj: &IDataObject) -> Vec<String> {
            let fmt = FORMATETC {
                cfFormat: CF_HDROP.0,
                ptd: std::ptr::null_mut(),
                dwAspect: DVASPECT_CONTENT.0,
                lindex: -1,
                tymed: TYMED_HGLOBAL.0 as u32,
            };
            unsafe {
                assert_eq!(data_obj.QueryGetData(&fmt), S_OK);
                let mut med = data_obj.GetData(&fmt).expect("GetData(CF_HDROP) failed");
                let hdrop = HDROP(med.u.hGlobal.0);
                let count = DragQueryFileW(hdrop, u32::MAX, None);
                let mut out = Vec::with_capacity(count as usize);
                for idx in 0..count {
                    let len = DragQueryFileW(hdrop, idx, None) as usize;
                    let mut buf = vec![0u16; len + 1];
                    let copied = DragQueryFileW(hdrop, idx, Some(&mut buf)) as usize;
                    out.push(String::from_utf16_lossy(&buf[..copied]));
                }
                ReleaseStgMedium(&mut med);
                out
            }
        }

        #[test]
        fn hdrop_data_object_round_trips_unicode_paths() {
            let paths = vec![
                r"C:\Temp\hello.txt".to_owned(),
                r"D:\文档\测试 图片.png".to_owned(),
            ];
            let obj: IDataObject = HdropDataObject::new(&paths).into();
            let extracted = extract_hdrop_paths(&obj);
            assert_eq!(extracted, paths);
        }

        #[test]
        fn shell_data_object_creates_valid_hdrop_for_real_files() {
            let stamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let dir = std::env::temp_dir().join(format!("velofiles_drag_out_{stamp}"));
            std::fs::create_dir_all(&dir).unwrap();
            let f1 = dir.join("alpha.txt");
            let f2 = dir.join("中文文件.md");
            std::fs::write(&f1, "a").unwrap();
            std::fs::write(&f2, "b").unwrap();

            let paths = vec![
                normalize_drag_path(&f1.to_string_lossy()),
                normalize_drag_path(&f2.to_string_lossy()),
            ];

            unsafe {
                let _ = OleInitialize(None);
                let obj = create_file_data_object(&paths).expect("create_file_data_object failed");
                let extracted = extract_hdrop_paths(&obj);
                assert_eq!(extracted.len(), 2);
                assert!(extracted[0].ends_with("alpha.txt"));
                assert!(extracted[1].ends_with("中文文件.md"));
                OleUninitialize();
            }

            let _ = std::fs::remove_dir_all(&dir);
        }
    }
}

#[cfg(windows)]
pub fn start_external_file_drag(paths: Vec<String>) -> ExternalDragResult {
    win::start_external_file_drag(paths)
}

#[cfg(not(windows))]
pub fn start_external_file_drag(_paths: Vec<String>) -> ExternalDragResult {
    ExternalDragResult::cancelled()
}

#[cfg(windows)]
pub fn is_cursor_over_other_window() -> bool {
    win::is_cursor_over_other_window()
}

#[cfg(not(windows))]
pub fn is_cursor_over_other_window() -> bool {
    false
}

#[cfg(windows)]
pub fn can_continue_external_drag() -> bool {
    win::can_continue_external_drag()
}

#[cfg(not(windows))]
pub fn can_continue_external_drag() -> bool {
    false
}

#[cfg(windows)]
pub fn is_control_key_down() -> bool {
    win::is_control_key_down()
}

#[cfg(windows)]
pub use win::{external_drag_pointer, set_external_drag_move_target};

#[cfg(not(windows))]
pub fn is_control_key_down() -> bool {
    false
}

#[cfg(windows)]
pub fn enable_inactive_drag_through() {
    win::enable_inactive_drag_through();
}

#[cfg(not(windows))]
pub fn enable_inactive_drag_through() {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_cursor_outside_active_drag_window() {
        // Same top-level window: keep internal drag.
        assert!(!is_hit_outside_drag_window(100, 100, 0, true));
        // Owned popup/tooltip of the active window: keep internal drag.
        assert!(!is_hit_outside_drag_window(100, 200, 100, true));
        // Another independent window of our own process (e.g. second VeloFiles window): hand off.
        assert!(is_hit_outside_drag_window(100, 200, 0, true));
        // Overlapping external app window inside our bounds: hand off.
        assert!(is_hit_outside_drag_window(100, 300, 0, false));
        // Even if an external window somehow shares an owner handle value, different process hands off.
        assert!(is_hit_outside_drag_window(100, 300, 100, false));
        // No window under pointer (empty space): hand off.
        assert!(is_hit_outside_drag_window(100, 0, 0, false));
        // No foreground window: never hand off.
        assert!(!is_hit_outside_drag_window(0, 300, 0, false));
    }

    #[test]
    fn common_parent_detects_single_vs_multiple_folders() {
        assert_eq!(
            common_parent_dir(&[
                r"C:\Users\demo\a.txt".to_owned(),
                r"c:\users\demo\b.png".to_owned(),
            ]),
            Some(r"C:\Users\demo".to_owned())
        );
        assert_eq!(
            common_parent_dir(&[
                r"C:\Users\demo\a.txt".to_owned(),
                r"D:\Other\b.png".to_owned(),
            ]),
            None
        );
        assert_eq!(common_parent_dir(&[]), None);
    }

    #[test]
    fn dropfiles_bytes_has_valid_header_and_double_null_utf16() {
        let bytes = build_dropfiles_bytes(&[r"C:\a.txt".to_owned()]);
        assert_eq!(u32::from_le_bytes(bytes[0..4].try_into().unwrap()), 20);
        assert_eq!(i32::from_le_bytes(bytes[16..20].try_into().unwrap()), 1);
        let payload_u16: Vec<u16> = bytes[20..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        let expected: Vec<u16> = r"C:\a.txt".encode_utf16().chain([0, 0]).collect();
        assert_eq!(payload_u16, expected);
    }
}
