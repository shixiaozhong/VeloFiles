//! Optional Windows global hotkey listener that activates the app window and triggers the Launcher.

use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::Mutex;

static HOTKEY_SEQ: AtomicU64 = AtomicU64::new(0);
static ACTIVE_THREAD_ID: AtomicU32 = AtomicU32::new(0);
static HOTKEY_LOCK: Mutex<Option<String>> = Mutex::new(None);

/// Returns the monotonically increasing trigger counter incremented whenever the global hotkey fires.
pub fn poll_hotkey_seq() -> u64 {
    HOTKEY_SEQ.load(Ordering::Acquire)
}

/// Enables or disables the system-wide global hotkey (e.g. `"alt+space"`, `"ctrl+shift+space"`).
pub fn set_global_hotkey(enabled: bool, combo: &str) -> Result<bool, String> {
    #[cfg(windows)]
    {
        let mut guard = HOTKEY_LOCK
            .lock()
            .map_err(|_| "Hotkey lock poisoned".to_owned())?;

        // Tear down existing listener thread if any.
        stop_existing_thread();

        if !enabled {
            *guard = None;
            return Ok(false);
        }

        let (mods, vk, normalized) = parse_combo(combo)?;
        let (tx, rx) = std::sync::mpsc::channel::<Result<u32, String>>();

        std::thread::Builder::new()
            .name("nsh-global-hotkey".to_owned())
            .spawn(move || run_hotkey_loop(mods, vk, tx))
            .map_err(|e| format!("Failed to spawn hotkey thread: {e}"))?;

        match rx.recv() {
            Ok(Ok(tid)) => {
                ACTIVE_THREAD_ID.store(tid, Ordering::Release);
                *guard = Some(normalized);
                Ok(true)
            }
            Ok(Err(e)) => {
                *guard = None;
                Err(e)
            }
            Err(_) => {
                *guard = None;
                Err("Hotkey listener thread terminated unexpectedly.".to_owned())
            }
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (enabled, combo);
        Ok(false)
    }
}

#[cfg(windows)]
fn stop_existing_thread() {
    use windows::Win32::Foundation::{LPARAM, WPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{PostThreadMessageW, WM_QUIT};

    let tid = ACTIVE_THREAD_ID.swap(0, Ordering::AcqRel);
    if tid != 0 {
        unsafe {
            let _ = PostThreadMessageW(tid, WM_QUIT, WPARAM(0), LPARAM(0));
        }
    }
}

#[cfg(windows)]
fn parse_combo(combo: &str) -> Result<(u32, u32, String), String> {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        MOD_ALT, MOD_CONTROL, MOD_NOREPEAT, MOD_SHIFT,
    };

    let norm = combo.trim().to_ascii_lowercase();
    match norm.as_str() {
        "alt+space" => Ok(((MOD_ALT | MOD_NOREPEAT).0, 0x20, norm)),
        "ctrl+shift+space" => Ok(((MOD_CONTROL | MOD_SHIFT | MOD_NOREPEAT).0, 0x20, norm)),
        "ctrl+alt+space" => Ok(((MOD_CONTROL | MOD_ALT | MOD_NOREPEAT).0, 0x20, norm)),
        "alt+q" => Ok(((MOD_ALT | MOD_NOREPEAT).0, b'Q' as u32, norm)),
        _ => Err(format!("Unsupported global hotkey preset: “{combo}”")),
    }
}

#[cfg(windows)]
fn run_hotkey_loop(mods: u32, vk: u32, ready_tx: std::sync::mpsc::Sender<Result<u32, String>>) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::Threading::GetCurrentThreadId;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        HOT_KEY_MODIFIERS, RegisterHotKey, UnregisterHotKey,
    };
    use windows::Win32::UI::WindowsAndMessaging::{GetMessageW, MSG, WM_HOTKEY};

    const HOTKEY_ID: i32 = 0x4E53; // "NS"

    unsafe {
        let tid = GetCurrentThreadId();
        if RegisterHotKey(HWND::default(), HOTKEY_ID, HOT_KEY_MODIFIERS(mods), vk).is_err() {
            let _ = ready_tx.send(Err(
                "Hotkey is already in use by another application (try another preset).".to_owned(),
            ));
            return;
        }
        let _ = ready_tx.send(Ok(tid));

        let mut msg = MSG::default();
        while GetMessageW(&mut msg, HWND::default(), 0, 0).as_bool() {
            if msg.message == WM_HOTKEY && msg.wParam.0 as i32 == HOTKEY_ID {
                bring_own_window_to_front();
                HOTKEY_SEQ.fetch_add(1, Ordering::Release);
            }
        }

        let _ = UnregisterHotKey(HWND::default(), HOTKEY_ID);
    }
}

#[cfg(windows)]
unsafe fn bring_own_window_to_front() {
    use windows::Win32::Foundation::{BOOL, HWND, LPARAM};
    use windows::Win32::System::Threading::{
        AttachThreadInput, GetCurrentProcessId, GetCurrentThreadId,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        BringWindowToTop, EnumWindows, GetForegroundWindow, GetWindowThreadProcessId,
        IsWindowVisible, SW_RESTORE, SetForegroundWindow, ShowWindow,
    };

    struct FindCtx {
        pid: u32,
        hwnd: HWND,
    }

    unsafe extern "system" fn enum_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        unsafe {
            let ctx = &mut *(lparam.0 as *mut FindCtx);
            let mut win_pid = 0u32;
            GetWindowThreadProcessId(hwnd, Some(&mut win_pid));
            if win_pid == ctx.pid && IsWindowVisible(hwnd).as_bool() {
                ctx.hwnd = hwnd;
                return BOOL(0);
            }
            BOOL(1)
        }
    }

    let mut ctx = FindCtx {
        pid: unsafe { GetCurrentProcessId() },
        hwnd: HWND::default(),
    };
    unsafe {
        let _ = EnumWindows(Some(enum_cb), LPARAM((&mut ctx as *mut FindCtx) as isize));
        if ctx.hwnd.0.is_null() {
            return;
        }
        let fg = GetForegroundWindow();
        let fg_tid = if !fg.0.is_null() {
            GetWindowThreadProcessId(fg, None)
        } else {
            0
        };
        let cur_tid = GetCurrentThreadId();
        let attached = fg_tid != 0
            && fg_tid != cur_tid
            && AttachThreadInput(cur_tid, fg_tid, true).as_bool();
        let _ = ShowWindow(ctx.hwnd, SW_RESTORE);
        let _ = SetForegroundWindow(ctx.hwnd);
        let _ = BringWindowToTop(ctx.hwnd);
        if attached {
            let _ = AttachThreadInput(cur_tid, fg_tid, false);
        }
    }
}
