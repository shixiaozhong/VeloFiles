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

#[cfg(windows)]
mod win {
    use std::ffi::OsStr;
    use std::mem::ManuallyDrop;
    use std::os::windows::ffi::OsStrExt;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};

    use windows::Win32::Foundation::{
        BOOL, DRAGDROP_S_CANCEL, DRAGDROP_S_DROP, DRAGDROP_S_USEDEFAULTCURSORS, DV_E_DVASPECT,
        DV_E_FORMATETC, DV_E_LINDEX, DV_E_TYMED, E_NOTIMPL, E_OUTOFMEMORY, GlobalFree, HWND,
        LPARAM, OLE_E_ADVISENOTSUPPORTED, S_OK, WPARAM,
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
        DoDragDrop, IDropSource, IDropSource_Impl, OleInitialize, OleUninitialize,
    };
    use windows::Win32::System::SystemServices::{MK_LBUTTON, MODIFIERKEYS_FLAGS};
    use windows::Win32::System::Threading::{
        AttachThreadInput, GetCurrentProcessId, GetCurrentThreadId,
    };
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;
    use windows::Win32::UI::Shell::{
        ILCreateFromPathW, ILFindLastID, SHCreateDataObject, SHCreateStdEnumFmtEtc, SHDoDragDrop,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowThreadProcessId, SMTO_ABORTIFHUNG, SMTO_NORMAL,
        SendMessageTimeoutW, WM_CANCELMODE,
    };
    use windows_core::{Error, HRESULT, PCWSTR, Result, implement};

    use super::{ExternalDragResult, build_dropfiles_bytes, common_parent_dir, normalize_drag_path};

    fn to_wide_null(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(Some(0)).collect()
    }

    #[implement(IDropSource)]
    struct ExplorerDropSource {
        user_dropped: Arc<AtomicBool>,
    }

    impl IDropSource_Impl for ExplorerDropSource_Impl {
        fn QueryContinueDrag(
            &self,
            fescapepressed: BOOL,
            grfkeystate: MODIFIERKEYS_FLAGS,
        ) -> HRESULT {
            if fescapepressed.as_bool() {
                self.user_dropped.store(false, Ordering::Relaxed);
                return DRAGDROP_S_CANCEL;
            }
            if (grfkeystate.0 & MK_LBUTTON.0) == 0 {
                self.user_dropped.store(true, Ordering::Relaxed);
                return DRAGDROP_S_DROP;
            }
            S_OK
        }

        fn GiveFeedback(&self, _dweffect: DROPEFFECT) -> HRESULT {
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
                std::ptr::copy_nonoverlapping(
                    self.dropfiles_bytes.as_ptr(),
                    ptr as *mut u8,
                    len,
                );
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
            return ExternalDragResult {
                effect: "none".to_owned(),
                cancelled: true,
            };
        }

        // Only launch an OS modal drag loop while the physical left mouse button is actually held.
        // This guarantees headless/synthetic tests and already-released drags return immediately.
        let lbutton_down = unsafe { (GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16 & 0x8000) != 0 };
        if !lbutton_down {
            return ExternalDragResult {
                effect: "none".to_owned(),
                cancelled: true,
            };
        }

        // Run on a dedicated one-shot OLE STA thread so the NSH UI thread stays free to process
        // WM_CANCELMODE and any cross-thread COM calls while Windows runs the modal drag loop.
        let handle = std::thread::Builder::new()
            .name("velofiles-ole-drag".into())
            .spawn(move || run_drag_on_sta(&paths));

        match handle {
            Ok(h) => h.join().unwrap_or(ExternalDragResult {
                effect: "none".to_owned(),
                cancelled: true,
            }),
            Err(_) => ExternalDragResult {
                effect: "none".to_owned(),
                cancelled: true,
            },
        }
    }

    fn run_drag_on_sta(paths: &[String]) -> ExternalDragResult {
        unsafe {
            if OleInitialize(None).is_err() {
                return ExternalDragResult {
                    effect: "none".to_owned(),
                    cancelled: true,
                };
            }

            let result = (|| -> ExternalDragResult {
                let Ok(data_obj) = create_file_data_object(paths) else {
                    return ExternalDragResult {
                        effect: "none".to_owned(),
                        cancelled: true,
                    };
                };
                let user_dropped = Arc::new(AtomicBool::new(false));
                let drop_source: IDropSource = ExplorerDropSource {
                    user_dropped: Arc::clone(&user_dropped),
                }
                .into();

                // Ask our foreground window to cleanly release GPUI's pointer capture before OLE
                // takes mouse capture, then attach input queues so DoDragDrop sees VK_LBUTTON down.
                let sta_tid = GetCurrentThreadId();
                let fg_hwnd = GetForegroundWindow();
                let mut attached_tid: u32 = 0;
                if fg_hwnd != HWND::default() {
                    let mut fg_pid: u32 = 0;
                    let fg_tid = GetWindowThreadProcessId(fg_hwnd, Some(&mut fg_pid));
                    if fg_pid == GetCurrentProcessId() && fg_tid != 0 && fg_tid != sta_tid {
                        let _ = SendMessageTimeoutW(
                            fg_hwnd,
                            WM_CANCELMODE,
                            WPARAM(0),
                            LPARAM(0),
                            SMTO_ABORTIFHUNG | SMTO_NORMAL,
                            250,
                            None,
                        );
                        if AttachThreadInput(sta_tid, fg_tid, true).as_bool() {
                            attached_tid = fg_tid;
                        }
                    }
                }

                // Re-check physical button after releasing capture in case user released mid-handoff.
                let still_down = (GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16 & 0x8000) != 0;
                let outcome = if !still_down {
                    ExternalDragResult {
                        effect: "none".to_owned(),
                        cancelled: true,
                    }
                } else {
                    let allowed = DROPEFFECT(
                        DROPEFFECT_COPY.0 | DROPEFFECT_MOVE.0 | DROPEFFECT_LINK.0,
                    );
                    let (dropped, performed) = match SHDoDragDrop(
                        None,
                        &data_obj,
                        Some(&drop_source),
                        allowed,
                    ) {
                        Ok(effect) => {
                            let did_drop =
                                user_dropped.load(Ordering::Relaxed) || effect != DROPEFFECT_NONE;
                            (did_drop, effect)
                        }
                        Err(_) => {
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

                    ExternalDragResult {
                        effect: if dropped {
                            effect_label(performed).to_owned()
                        } else {
                            "none".to_owned()
                        },
                        cancelled: !dropped,
                    }
                };

                if attached_tid != 0 {
                    let _ = AttachThreadInput(sta_tid, attached_tid, false);
                }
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
    ExternalDragResult {
        effect: "none".to_owned(),
        cancelled: true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        let expected: Vec<u16> = r"C:\a.txt".encode_utf16().chain([0, 0]).collect();
        assert_eq!(payload_u16, expected);
    }
}
