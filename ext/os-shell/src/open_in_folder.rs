//! Temporary Windows `IShellWindows` stand-in window for capturing file selections from
//! external `SHOpenFolderAndSelectItems` ("Show in folder" / "在文件夹中显示") calls.
//!
//! When another app invokes `SHOpenFolderAndSelectItems` while VeloFiles is the per-user
//! folder handler, Windows launches `"VeloFiles.exe" "<folder>"` (passing only the parent
//! folder) and then waits for an `IShellWindows` entry matching that folder's PIDL so it
//! can call `IShellView::SelectItem` / `IFolderView::SelectAndPositionItems`. Registering
//! a brief cloaked stand-in window on a dedicated STA thread receives those exact paths
//! without UAC, DLL injection, or leaving stale shell registrations behind.

#[cfg(windows)]
mod imp {
    use std::ffi::{OsStr, c_void};
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    use windows::Win32::Foundation::{
        BOOL, E_NOINTERFACE, E_NOTIMPL, E_OUTOFMEMORY, E_POINTER, HWND, LPARAM, LRESULT, POINT,
        RECT, SHANDLE_PTR, VARIANT_BOOL, VARIANT_FALSE, VARIANT_TRUE, WPARAM,
    };
    use windows::Win32::Graphics::Dwm::{DWMWA_CLOAK, DwmSetWindowAttribute};
    use windows::Win32::System::Com::{
        CLSCTX_LOCAL_SERVER, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoCreateInstance,
        CoInitializeEx, CoTaskMemFree, CoUninitialize, DISPATCH_FLAGS, DISPPARAMS, EXCEPINFO,
        IBindCtx, IDispatch, IDispatch_Impl, IServiceProvider, IServiceProvider_Impl, ITypeInfo,
    };
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::System::Ole::IOleWindow_Impl;
    use windows::Win32::System::Threading::GetCurrentThreadId;
    use windows::Win32::System::Variant::InitVariantFromBuffer;
    use windows::Win32::UI::Controls::LPFNSVADDPROPSHEETPAGE;
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;
    use windows::Win32::UI::Shell::{
        _SVGIO, FOLDERSETTINGS, IFolderView, IFolderView_Impl, ILCombine, ILGetSize, ILIsEqual,
        IShellBrowser, IShellItem, IShellView, IShellView_Impl, IShellWindows, IWebBrowser_Impl,
        IWebBrowserApp, IWebBrowserApp_Impl, SHCreateItemFromIDList, SHGetDesktopFolder,
        SHParseDisplayName, SIGDN_FILESYSPATH, SVSI_EDIT, SVSI_ENSUREVISIBLE, SVSI_FOCUSED,
        SVSI_SELECT, SWC_BROWSER, ShellWindows,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetMessageW, KillTimer,
        MSG, RegisterClassW, SetTimer, TranslateMessage, WINDOW_EX_STYLE, WINDOW_STYLE, WM_TIMER,
        WNDCLASSW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
    };
    use windows::core::{
        BSTR, GUID, HRESULT, IUnknown, IUnknownImpl as _, Interface, PCWSTR, Result, VARIANT,
        implement, w,
    };

    const MAX_WAIT_MS: u32 = 3000;
    const SETTLE_AFTER_SELECT: Duration = Duration::from_millis(160);
    const POLL_TICK_MS: u32 = 40;

    struct OwnedPidl(*mut ITEMIDLIST);

    impl OwnedPidl {
        fn clone_pidl(&self) -> Self {
            let dup = unsafe { ILCombine(Some(self.0.cast_const()), None) };
            Self(dup)
        }
    }

    impl Drop for OwnedPidl {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { CoTaskMemFree(Some(self.0.cast_const().cast())) };
            }
        }
    }

    #[derive(Default)]
    struct CaptureState {
        items: Mutex<Vec<String>>,
        last_received_at: Mutex<Option<Instant>>,
    }

    #[implement(IWebBrowserApp, IServiceProvider, IShellView, IFolderView)]
    struct ShellSelectionProxy {
        hwnd: HWND,
        folder_pidl: OwnedPidl,
        state: Arc<CaptureState>,
    }

    impl ShellSelectionProxy_Impl {
        fn as_dispatch(&self) -> Result<IDispatch> {
            let unk: IUnknown = self.to_interface();
            unk.cast()
        }

        fn record_child_pidl(&self, child: *const ITEMIDLIST, flags: u32) -> Result<()> {
            let select_mask =
                (SVSI_SELECT.0 | SVSI_FOCUSED.0 | SVSI_ENSUREVISIBLE.0 | SVSI_EDIT.0) as u32;
            if child.is_null() || (flags != 0 && (flags & select_mask) == 0) {
                return Ok(());
            }
            if self.folder_pidl.0.is_null() {
                return Ok(());
            }
            let combined = unsafe { ILCombine(Some(self.folder_pidl.0.cast_const()), Some(child)) };
            if combined.is_null() {
                return Err(E_OUTOFMEMORY.into());
            }
            let item_res: Result<IShellItem> = unsafe { SHCreateItemFromIDList(combined) };
            unsafe { CoTaskMemFree(Some(combined.cast_const().cast())) };
            let item = item_res?;
            let raw_name = unsafe { item.GetDisplayName(SIGDN_FILESYSPATH) }?;
            let path = unsafe { raw_name.to_string() }.ok();
            unsafe { CoTaskMemFree(Some(raw_name.0.cast_const().cast())) };
            if let Some(path) = path {
                let mut list = self.state.items.lock().unwrap_or_else(|e| e.into_inner());
                if !list
                    .iter()
                    .any(|existing| existing.eq_ignore_ascii_case(&path))
                {
                    list.push(path);
                }
                *self
                    .state
                    .last_received_at
                    .lock()
                    .unwrap_or_else(|e| e.into_inner()) = Some(Instant::now());
            }
            Ok(())
        }
    }

    impl IDispatch_Impl for ShellSelectionProxy_Impl {
        fn GetTypeInfoCount(&self) -> Result<u32> {
            Ok(0)
        }
        fn GetTypeInfo(&self, _itinfo: u32, _lcid: u32) -> Result<ITypeInfo> {
            Err(E_NOTIMPL.into())
        }
        fn GetIDsOfNames(
            &self,
            _riid: *const GUID,
            _rgsznames: *const PCWSTR,
            _cnames: u32,
            _lcid: u32,
            _rgdispid: *mut i32,
        ) -> Result<()> {
            Err(HRESULT(0x8002_0006_u32 as i32).into())
        }
        fn Invoke(
            &self,
            _dispidmember: i32,
            _riid: *const GUID,
            _lcid: u32,
            _wflags: DISPATCH_FLAGS,
            _pdispparams: *const DISPPARAMS,
            _pvarresult: *mut VARIANT,
            _pexcepinfo: *mut EXCEPINFO,
            _puargerr: *mut u32,
        ) -> Result<()> {
            Err(HRESULT(0x8002_0003_u32 as i32).into())
        }
    }

    impl IWebBrowser_Impl for ShellSelectionProxy_Impl {
        fn GoBack(&self) -> Result<()> {
            Err(E_NOTIMPL.into())
        }
        fn GoForward(&self) -> Result<()> {
            Err(E_NOTIMPL.into())
        }
        fn GoHome(&self) -> Result<()> {
            Err(E_NOTIMPL.into())
        }
        fn GoSearch(&self) -> Result<()> {
            Err(E_NOTIMPL.into())
        }
        fn Navigate(
            &self,
            _url: &BSTR,
            _flags: *const VARIANT,
            _targetframename: *const VARIANT,
            _postdata: *const VARIANT,
            _headers: *const VARIANT,
        ) -> Result<()> {
            Err(E_NOTIMPL.into())
        }
        fn Refresh(&self) -> Result<()> {
            Ok(())
        }
        fn Refresh2(&self, _level: *const VARIANT) -> Result<()> {
            Ok(())
        }
        fn Stop(&self) -> Result<()> {
            Ok(())
        }
        fn Application(&self) -> Result<IDispatch> {
            self.as_dispatch()
        }
        fn Parent(&self) -> Result<IDispatch> {
            self.as_dispatch()
        }
        fn Container(&self) -> Result<IDispatch> {
            self.as_dispatch()
        }
        fn Document(&self) -> Result<IDispatch> {
            self.as_dispatch()
        }
        fn TopLevelContainer(&self) -> Result<VARIANT_BOOL> {
            Ok(VARIANT_TRUE)
        }
        fn Type(&self) -> Result<BSTR> {
            Ok(BSTR::from("VeloFiles"))
        }
        fn Left(&self) -> Result<i32> {
            Ok(0)
        }
        fn SetLeft(&self, _left: i32) -> Result<()> {
            Err(E_NOTIMPL.into())
        }
        fn Top(&self) -> Result<i32> {
            Ok(0)
        }
        fn SetTop(&self, _top: i32) -> Result<()> {
            Err(E_NOTIMPL.into())
        }
        fn Width(&self) -> Result<i32> {
            Ok(0)
        }
        fn SetWidth(&self, _width: i32) -> Result<()> {
            Err(E_NOTIMPL.into())
        }
        fn Height(&self) -> Result<i32> {
            Ok(0)
        }
        fn SetHeight(&self, _height: i32) -> Result<()> {
            Err(E_NOTIMPL.into())
        }
        fn LocationName(&self) -> Result<BSTR> {
            Ok(BSTR::new())
        }
        fn LocationURL(&self) -> Result<BSTR> {
            Ok(BSTR::new())
        }
        fn Busy(&self) -> Result<VARIANT_BOOL> {
            Ok(VARIANT_FALSE)
        }
    }

    impl IWebBrowserApp_Impl for ShellSelectionProxy_Impl {
        fn Quit(&self) -> Result<()> {
            Ok(())
        }
        fn ClientToWindow(&self, _pcx: *mut i32, _pcy: *mut i32) -> Result<()> {
            Ok(())
        }
        fn PutProperty(&self, _property: &BSTR, _vtvalue: &VARIANT) -> Result<()> {
            Err(E_NOTIMPL.into())
        }
        fn GetProperty(&self, _property: &BSTR) -> Result<VARIANT> {
            Err(E_NOTIMPL.into())
        }
        fn Name(&self) -> Result<BSTR> {
            Ok(BSTR::from("VeloFiles"))
        }
        fn HWND(&self) -> Result<SHANDLE_PTR> {
            Ok(SHANDLE_PTR(self.hwnd.0 as isize))
        }
        fn FullName(&self) -> Result<BSTR> {
            let exe = std::env::current_exe().unwrap_or_default();
            Ok(BSTR::from(exe.to_string_lossy().as_ref()))
        }
        fn Path(&self) -> Result<BSTR> {
            self.FullName()
        }
        fn Visible(&self) -> Result<VARIANT_BOOL> {
            Ok(VARIANT_FALSE)
        }
        fn SetVisible(&self, _value: VARIANT_BOOL) -> Result<()> {
            Err(E_NOTIMPL.into())
        }
        fn StatusBar(&self) -> Result<VARIANT_BOOL> {
            Ok(VARIANT_FALSE)
        }
        fn SetStatusBar(&self, _value: VARIANT_BOOL) -> Result<()> {
            Err(E_NOTIMPL.into())
        }
        fn StatusText(&self) -> Result<BSTR> {
            Ok(BSTR::new())
        }
        fn SetStatusText(&self, _statustext: &BSTR) -> Result<()> {
            Err(E_NOTIMPL.into())
        }
        fn ToolBar(&self) -> Result<i32> {
            Ok(0)
        }
        fn SetToolBar(&self, _value: i32) -> Result<()> {
            Err(E_NOTIMPL.into())
        }
        fn MenuBar(&self) -> Result<VARIANT_BOOL> {
            Ok(VARIANT_FALSE)
        }
        fn SetMenuBar(&self, _value: VARIANT_BOOL) -> Result<()> {
            Err(E_NOTIMPL.into())
        }
        fn FullScreen(&self) -> Result<VARIANT_BOOL> {
            Ok(VARIANT_FALSE)
        }
        fn SetFullScreen(&self, _bfullscreen: VARIANT_BOOL) -> Result<()> {
            Err(E_NOTIMPL.into())
        }
    }

    impl IServiceProvider_Impl for ShellSelectionProxy_Impl {
        fn QueryService(
            &self,
            _guidservice: *const GUID,
            riid: *const GUID,
            ppvobject: *mut *mut c_void,
        ) -> Result<()> {
            if riid.is_null() || ppvobject.is_null() {
                return Err(E_POINTER.into());
            }
            unsafe { *ppvobject = std::ptr::null_mut() };
            let unk: IUnknown = self.to_interface();
            unsafe { unk.query(riid, ppvobject) }.ok()
        }
    }

    impl IOleWindow_Impl for ShellSelectionProxy_Impl {
        fn GetWindow(&self) -> Result<HWND> {
            Ok(self.hwnd)
        }
        fn ContextSensitiveHelp(&self, _fentermode: BOOL) -> Result<()> {
            Err(E_NOTIMPL.into())
        }
    }

    impl IShellView_Impl for ShellSelectionProxy_Impl {
        fn TranslateAccelerator(&self, _pmsg: *const MSG) -> HRESULT {
            E_NOTIMPL
        }
        fn EnableModeless(&self, _fenable: BOOL) -> Result<()> {
            Ok(())
        }
        fn UIActivate(&self, _ustate: u32) -> Result<()> {
            Ok(())
        }
        fn Refresh(&self) -> Result<()> {
            Ok(())
        }
        fn CreateViewWindow(
            &self,
            _psvprevious: Option<&IShellView>,
            _pfs: *const FOLDERSETTINGS,
            _psb: Option<&IShellBrowser>,
            _prcview: *const RECT,
        ) -> Result<HWND> {
            Err(E_NOTIMPL.into())
        }
        fn DestroyViewWindow(&self) -> Result<()> {
            Ok(())
        }
        fn GetCurrentInfo(&self) -> Result<FOLDERSETTINGS> {
            Ok(FOLDERSETTINGS::default())
        }
        fn AddPropertySheetPages(
            &self,
            _dwreserved: u32,
            _pfn: LPFNSVADDPROPSHEETPAGE,
            _lparam: LPARAM,
        ) -> Result<()> {
            Err(E_NOTIMPL.into())
        }
        fn SaveViewState(&self) -> Result<()> {
            Ok(())
        }
        fn SelectItem(&self, pidlitem: *const ITEMIDLIST, uflags: u32) -> Result<()> {
            self.record_child_pidl(pidlitem, uflags)
        }
        fn GetItemObject(
            &self,
            _uitem: &_SVGIO,
            riid: *const GUID,
            ppv: *mut *mut c_void,
        ) -> Result<()> {
            if riid.is_null() || ppv.is_null() {
                return Err(E_POINTER.into());
            }
            unsafe { *ppv = std::ptr::null_mut() };
            let unk: IUnknown = self.to_interface();
            unsafe { unk.query(riid, ppv) }.ok()
        }
    }

    impl IFolderView_Impl for ShellSelectionProxy_Impl {
        fn GetCurrentViewMode(&self) -> Result<u32> {
            Ok(1)
        }
        fn SetCurrentViewMode(&self, _viewmode: u32) -> Result<()> {
            Ok(())
        }
        fn GetFolder(&self, _riid: *const GUID, _ppv: *mut *mut c_void) -> Result<()> {
            Err(E_NOINTERFACE.into())
        }
        fn Item(&self, _iitemindex: i32) -> Result<*mut ITEMIDLIST> {
            Err(E_NOTIMPL.into())
        }
        fn ItemCount(&self, _uflags: &_SVGIO) -> Result<i32> {
            Ok(0)
        }
        fn Items(
            &self,
            _uflags: &_SVGIO,
            _riid: *const GUID,
            _ppv: *mut *mut c_void,
        ) -> Result<()> {
            Err(E_NOINTERFACE.into())
        }
        fn GetSelectionMarkedItem(&self) -> Result<i32> {
            Ok(-1)
        }
        fn GetFocusedItem(&self) -> Result<i32> {
            Ok(-1)
        }
        fn GetItemPosition(&self, _pidl: *const ITEMIDLIST) -> Result<POINT> {
            Err(E_NOTIMPL.into())
        }
        fn GetSpacing(&self, _ppt: *mut POINT) -> Result<()> {
            Err(E_NOTIMPL.into())
        }
        fn GetDefaultSpacing(&self) -> Result<POINT> {
            Err(E_NOTIMPL.into())
        }
        fn GetAutoArrange(&self) -> Result<()> {
            Err(E_NOTIMPL.into())
        }
        fn SelectItem(&self, _iitem: i32, _dwflags: u32) -> Result<()> {
            Err(E_NOTIMPL.into())
        }
        fn SelectAndPositionItems(
            &self,
            cidl: u32,
            apidl: *const *const ITEMIDLIST,
            _apt: *const POINT,
            dwflags: u32,
        ) -> Result<()> {
            if apidl.is_null() {
                return Err(E_POINTER.into());
            }
            let slice = unsafe { std::slice::from_raw_parts(apidl, cidl as usize) };
            for &child in slice {
                self.record_child_pidl(child, dwflags)?;
            }
            Ok(())
        }
    }

    unsafe extern "system" fn proxy_wndproc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
    }

    fn to_wide(s: &str) -> Vec<u16> {
        OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    /// Resolves both `SHParseDisplayName` and `IShellFolder::ParseDisplayName` PIDLs for `folder`.
    /// Under user profile folders (Downloads, Desktop, Documents), Chromium/Electron and Win32
    /// callers can produce distinct PIDL forms, and `IShellWindows::FindWindowSW` requires an
    /// exact PIDL match.
    fn resolve_folder_pidls(folder: &str) -> Result<Vec<OwnedPidl>> {
        let wide = to_wide(folder);
        let name = PCWSTR(wide.as_ptr());
        let mut raw_primary = std::ptr::null_mut();
        unsafe { SHParseDisplayName(name, None, &mut raw_primary, 0, None) }?;
        let mut pidls = vec![OwnedPidl(raw_primary)];

        if let Ok(desktop) = unsafe { SHGetDesktopFolder() } {
            let mut raw_desktop = std::ptr::null_mut();
            let parsed = unsafe {
                desktop.ParseDisplayName(
                    HWND::default(),
                    None::<&IBindCtx>,
                    name,
                    None,
                    &mut raw_desktop,
                    std::ptr::null_mut(),
                )
            };
            if parsed.is_ok() && !raw_desktop.is_null() {
                let candidate = OwnedPidl(raw_desktop);
                let equal = unsafe { ILIsEqual(pidls[0].0.cast_const(), candidate.0.cast_const()) };
                if !equal.as_bool() {
                    pidls.push(candidate);
                }
            }
        }
        Ok(pidls)
    }

    struct RegisteredProxy {
        shell_windows: IShellWindows,
        hwnd: HWND,
        _proxy: Option<IWebBrowserApp>,
        pending_cookie: Option<i32>,
        window_cookie: Option<i32>,
    }

    impl Drop for RegisteredProxy {
        fn drop(&mut self) {
            if let Some(cookie) = self.window_cookie {
                let _ = unsafe { self.shell_windows.Revoke(cookie) };
            }
            if let Some(pending) = self.pending_cookie
                && self.window_cookie != Some(pending)
            {
                let _ = unsafe { self.shell_windows.Revoke(pending) };
            }
            if !self.hwnd.0.is_null() {
                let _ = unsafe { DestroyWindow(self.hwnd) };
            }
        }
    }

    fn register_single_pidl(
        shell_windows: &IShellWindows,
        pidl: &OwnedPidl,
        state: &Arc<CaptureState>,
    ) -> Result<RegisteredProxy> {
        let class_name = w!("VeloFilesShellSelectionProxy");
        let hinst = unsafe { GetModuleHandleW(None) }?;
        let wc = WNDCLASSW {
            lpfnWndProc: Some(proxy_wndproc),
            hInstance: hinst.into(),
            lpszClassName: class_name,
            ..Default::default()
        };
        let _ = unsafe { RegisterClassW(&wc) };

        let hwnd = unsafe {
            CreateWindowExW(
                WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WINDOW_EX_STYLE(0),
                class_name,
                w!("VeloFiles"),
                WINDOW_STYLE(0),
                0,
                0,
                0,
                0,
                None,
                None,
                hinst,
                None,
            )
        }?;

        let mut guard = RegisteredProxy {
            shell_windows: shell_windows.clone(),
            hwnd,
            _proxy: None,
            pending_cookie: None,
            window_cookie: None,
        };

        let cloak: i32 = 1;
        let _ = unsafe {
            DwmSetWindowAttribute(
                hwnd,
                DWMWA_CLOAK,
                (&cloak as *const i32).cast(),
                std::mem::size_of::<i32>() as u32,
            )
        };

        let proxy: IWebBrowserApp = ShellSelectionProxy {
            hwnd,
            folder_pidl: pidl.clone_pidl(),
            state: Arc::clone(state),
        }
        .into();
        let dispatch: IDispatch = proxy.cast()?;
        guard._proxy = Some(proxy);

        let size = unsafe { ILGetSize(Some(pidl.0.cast_const())) };
        let loc_var = unsafe { InitVariantFromBuffer(pidl.0.cast_const().cast(), size) }?;
        let empty = VARIANT::default();
        let tid = unsafe { GetCurrentThreadId() } as i32;

        let pending = unsafe { shell_windows.RegisterPending(tid, &loc_var, &empty, SWC_BROWSER) }?;
        guard.pending_cookie = Some(pending);

        let cookie = unsafe { shell_windows.Register(&dispatch, hwnd.0 as i32, SWC_BROWSER) }?;
        guard.window_cookie = Some(cookie);

        unsafe { shell_windows.OnNavigate(cookie, &loc_var) }?;
        Ok(guard)
    }

    fn run_capture(
        folder: &str,
        max_wait_ms: u32,
        ready_signal: Option<std::sync::mpsc::Sender<bool>>,
    ) -> std::result::Result<Vec<String>, String> {
        let started = Instant::now();
        let norm = folder.trim().replace('/', "\\");
        let metadata = Path::new(&norm)
            .metadata()
            .map_err(|err| format!("folder metadata failed: {err}"))?;
        if !metadata.is_dir() {
            if let Some(tx) = ready_signal {
                let _ = tx.send(false);
            }
            return Ok(Vec::new());
        }

        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) }
            .ok()
            .map_err(|err| format!("CoInitializeEx failed ({:?})", err.code()))?;
        let mut stage = "resolve folder PIDL";
        let items = (|| -> Result<Vec<String>> {
            let pidls = resolve_folder_pidls(&norm)?;
            stage = "CoCreateInstance(ShellWindows)";
            let shell_windows: IShellWindows =
                unsafe { CoCreateInstance(&ShellWindows, None, CLSCTX_LOCAL_SERVER) }?;
            let state = Arc::new(CaptureState::default());
            let mut guards = Vec::new();
            stage = "IShellWindows registration";
            let mut last_error = None;
            for pidl in &pidls {
                match register_single_pidl(&shell_windows, pidl, &state) {
                    Ok(g) => guards.push(g),
                    // A caller may use either PIDL representation. Try both before giving up.
                    Err(err) => last_error = Some(err),
                }
            }
            if let Some(err) = last_error {
                if guards.is_empty() {
                    return Err(err);
                }
                crate::logging::write_log(
                    "warn",
                    "shell",
                    &format!("Partial IShellWindows registration ({:?})", err.code()),
                );
            }

            stage = "selection timer";
            let timer = unsafe { SetTimer(None, 0, POLL_TICK_MS, None) };
            if timer == 0 {
                return Err(windows::core::Error::from_win32());
            }
            let ready = Instant::now();
            crate::logging::write_log(
                "debug",
                "shell",
                &format!(
                    "IShellWindows ready pidls={} setup_ms={}",
                    guards.len(),
                    started.elapsed().as_millis()
                ),
            );
            if let Some(tx) = ready_signal {
                let _ = tx.send(true);
            }

            stage = "selection message loop";
            let timeout = Duration::from_millis(max_wait_ms.max(200) as u64);
            let mut msg = MSG::default();
            let outcome = loop {
                let res = unsafe { GetMessageW(&mut msg, None, 0, 0) };
                if res.0 < 0 {
                    let err = windows::core::Error::from_win32();
                    let _ = unsafe { KillTimer(None, timer) };
                    return Err(err);
                }
                if res.0 == 0 {
                    break "stopped";
                }
                if msg.message == WM_TIMER && msg.hwnd.0.is_null() && msg.wParam.0 == timer {
                    let settled = state
                        .last_received_at
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .is_some_and(|at| at.elapsed() >= SETTLE_AFTER_SELECT);
                    if settled {
                        break "received";
                    }
                    if ready.elapsed() >= timeout {
                        break "timeout";
                    }
                    continue;
                }
                let _ = unsafe { TranslateMessage(&msg) };
                unsafe { DispatchMessageW(&msg) };
            };
            let _ = unsafe { KillTimer(None, timer) };
            drop(guards);
            let out = std::mem::take(&mut *state.items.lock().unwrap_or_else(|e| e.into_inner()));
            // An ordinary folder open has no selection and normally reaches the timeout.
            crate::logging::write_log(
                "debug",
                "shell",
                &format!(
                    "selection={outcome} items={} wait_ms={}",
                    out.len(),
                    ready.elapsed().as_millis()
                ),
            );
            Ok(out)
        })();
        unsafe { CoUninitialize() };
        items.map_err(|err| format!("{stage} failed ({:?})", err.code()))
    }

    // Start the STA directly. Queuing behind blocking file operations can miss the
    // caller's selection, and joining on a worker would occupy it for up to 3s.
    pub async fn capture_shell_selection(
        folder: String,
    ) -> std::result::Result<Vec<String>, String> {
        let (tx, rx) = tokio::sync::oneshot::channel();
        std::thread::Builder::new()
            .name("velofiles-open-in-folder".into())
            .spawn(move || {
                let _ = tx.send(run_capture(&folder, MAX_WAIT_MS, None));
            })
            .map_err(|err| format!("Could not start selection thread: {err}"))?;
        rx.await
            .map_err(|_| "Selection thread exited unexpectedly".to_owned())?
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use windows::Win32::UI::Shell::{ILFindLastID, SHOpenFolderAndSelectItems};
        use windows::Win32::UI::WindowsAndMessaging::GetShellWindow;

        #[test]
        fn missing_target_is_distinct_from_a_normal_open_without_selection() {
            let missing = std::env::temp_dir().join(format!("vf-{:?}", GUID::new().unwrap()));
            let error = run_capture(&missing.to_string_lossy(), 200, None).unwrap_err();
            assert!(error.contains("metadata"));
            assert!(!error.contains(&*missing.to_string_lossy()));
            let file = std::env::current_exe().unwrap();
            assert!(
                run_capture(&file.to_string_lossy(), 200, None)
                    .unwrap()
                    .is_empty()
            );
        }

        #[test]
        fn resolves_folder_pidls_and_records_single_and_multi_item_selections() {
            let stamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let dir = std::env::temp_dir().join(format!("velofiles_oif_{stamp}"));
            std::fs::create_dir_all(&dir).unwrap();
            let file_a = dir.join("reveal_a.txt");
            let file_b = dir.join("reveal_b.txt");
            std::fs::write(&file_a, "a").unwrap();
            std::fs::write(&file_b, "b").unwrap();

            let canonical_dir = std::fs::canonicalize(&dir).unwrap_or_else(|_| dir.clone());
            let dir_str = canonical_dir
                .to_string_lossy()
                .strip_prefix(r"\\?\")
                .map(str::to_owned)
                .unwrap_or_else(|| canonical_dir.to_string_lossy().into_owned());
            let file_a_str = format!("{dir_str}\\reveal_a.txt");
            let file_b_str = format!("{dir_str}\\reveal_b.txt");

            let com_hr =
                unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) };

            let pidls =
                resolve_folder_pidls(&dir_str).expect("resolve_folder_pidls should succeed");
            assert!(!pidls.is_empty());

            // Verify COM proxy implements IWebBrowserApp, IServiceProvider, IShellView, IFolderView
            // and translates child PIDLs from both SelectItem and SelectAndPositionItems.
            let state = Arc::new(CaptureState::default());
            let proxy: IWebBrowserApp = ShellSelectionProxy {
                hwnd: HWND(std::ptr::dangling_mut::<c_void>()),
                folder_pidl: pidls[0].clone_pidl(),
                state: Arc::clone(&state),
            }
            .into();
            let sp: IServiceProvider = proxy.cast().expect("proxy must expose IServiceProvider");
            let sv: IShellView = unsafe { sp.QueryService(&GUID::zeroed()) }
                .expect("QueryService must return IShellView");
            let fv: IFolderView = proxy.cast().expect("proxy must expose IFolderView");

            let mut raw_a = std::ptr::null_mut();
            let mut raw_b = std::ptr::null_mut();
            let wa = to_wide(&file_a_str);
            let wb = to_wide(&file_b_str);
            unsafe {
                SHParseDisplayName(PCWSTR(wa.as_ptr()), None, &mut raw_a, 0, None).unwrap();
                SHParseDisplayName(PCWSTR(wb.as_ptr()), None, &mut raw_b, 0, None).unwrap();
                let child_a: *const ITEMIDLIST = ILFindLastID(raw_a);
                let child_b: *const ITEMIDLIST = ILFindLastID(raw_b);

                // Deselect-only call should be ignored
                sv.SelectItem(std::ptr::null(), 0).unwrap();
                // Single-item selection via IShellView::SelectItem
                sv.SelectItem(child_a, SVSI_SELECT.0 as u32).unwrap();
                // Multi-item selection via IFolderView::SelectAndPositionItems (deduplicates A)
                let both = [child_a, child_b];
                fv.SelectAndPositionItems(
                    both.len() as u32,
                    both.as_ptr(),
                    None,
                    (SVSI_SELECT.0 | SVSI_ENSUREVISIBLE.0) as u32,
                )
                .unwrap();

                CoTaskMemFree(Some(raw_a.cast_const().cast()));
                CoTaskMemFree(Some(raw_b.cast_const().cast()));
            }

            let recorded = state.items.lock().unwrap().clone();
            assert_eq!(
                recorded.len(),
                2,
                "expected 2 unique items, got {recorded:?}"
            );
            assert!(recorded[0].eq_ignore_ascii_case(&file_a_str));
            assert!(recorded[1].eq_ignore_ascii_case(&file_b_str));

            // When running on an interactive desktop (not under JOB_OBJECT_UILIMIT_HANDLES),
            // also verify live end-to-end interception of Windows SHOpenFolderAndSelectItems.
            if !unsafe { GetShellWindow() }.0.is_null() {
                // With no external caller the proxy expires normally and releases the
                // same PIDLs for the next request.
                let idle_dir = dir_str.clone();
                let idle = std::thread::spawn(move || run_capture(&idle_dir, 200, None));
                assert!(idle.join().unwrap().unwrap().is_empty());
                let (tx, rx) = std::sync::mpsc::channel();
                let dir_for_proxy = dir_str.clone();
                let handle =
                    std::thread::spawn(move || run_capture(&dir_for_proxy, 2500, Some(tx)));
                assert!(
                    rx.recv_timeout(Duration::from_secs(3)).unwrap_or(false),
                    "IShellWindows proxy should register cleanly"
                );
                let dir_for_caller = dir_str.clone();
                let file_for_caller = file_a_str.clone();
                let call_res = std::thread::spawn(move || unsafe {
                    let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
                    let desktop = SHGetDesktopFolder().unwrap();
                    let w_dir = to_wide(&dir_for_caller);
                    let w_file = to_wide(&file_for_caller);
                    let mut pidl_dir = std::ptr::null_mut();
                    let mut pidl_file = std::ptr::null_mut();
                    desktop
                        .ParseDisplayName(
                            HWND::default(),
                            None::<&IBindCtx>,
                            PCWSTR(w_dir.as_ptr()),
                            None,
                            &mut pidl_dir,
                            std::ptr::null_mut(),
                        )
                        .unwrap();
                    desktop
                        .ParseDisplayName(
                            HWND::default(),
                            None::<&IBindCtx>,
                            PCWSTR(w_file.as_ptr()),
                            None,
                            &mut pidl_file,
                            std::ptr::null_mut(),
                        )
                        .unwrap();
                    let child: *const ITEMIDLIST = ILFindLastID(pidl_file);
                    let children = [child];
                    let res = SHOpenFolderAndSelectItems(pidl_dir, Some(&children), 0);
                    CoTaskMemFree(Some(pidl_file.cast_const().cast()));
                    CoTaskMemFree(Some(pidl_dir.cast_const().cast()));
                    CoUninitialize();
                    res
                })
                .join()
                .unwrap();

                let captured = handle.join().unwrap().unwrap();
                assert!(
                    call_res.is_ok(),
                    "SHOpenFolderAndSelectItems failed: {call_res:?}"
                );
                assert!(
                    captured.iter().any(|p| p.eq_ignore_ascii_case(&file_a_str)),
                    "Expected captured selection to contain {file_a_str}, got {captured:?}"
                );
            }

            if com_hr.is_ok() {
                unsafe { CoUninitialize() };
            }
            let _ = std::fs::remove_dir_all(&dir);
        }
    }
}

#[cfg(not(windows))]
mod imp {
    pub async fn capture_shell_selection(_folder: String) -> Result<Vec<String>, String> {
        Ok(Vec::new())
    }
}

pub use imp::capture_shell_selection;
