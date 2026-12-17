//! Windows foreground-window activation helper for global-hotkey popup windows.
//!
//! When a background process opens a floating popup window in response to a global hotkey
//! (e.g. `Alt+Space`), Windows' foreground lock can display the window topmost without granting
//! OS foreground focus — which breaks both keyboard input and `WM_ACTIVATE(WA_INACTIVE)` blur
//! dismissal. This helper attaches to the current foreground thread to grant true OS activation.

/// Finds a visible top-level window belonging to the current process whose title matches `title`
/// and activates it as the OS foreground window. Returns `true` if the window is now foreground.
pub fn activate_window_by_title(title: &str) -> bool {
    let trimmed = title.trim();
    if trimmed.is_empty() {
        return false;
    }

    #[cfg(windows)]
    {
        use std::mem::size_of;
        use windows::Win32::Foundation::{BOOL, HWND, LPARAM};
        use windows::Win32::System::Threading::{
            AttachThreadInput, GetCurrentProcessId, GetCurrentThreadId,
        };
        use windows::Win32::UI::Input::KeyboardAndMouse::{
            INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP,
            SendInput, SetActiveWindow, SetFocus, VK_MENU,
        };
        use windows::Win32::UI::WindowsAndMessaging::{
            AllowSetForegroundWindow, BringWindowToTop, EnumWindows, GetForegroundWindow,
            GetWindowTextW, GetWindowThreadProcessId, IsWindowVisible, SW_SHOW,
            SetForegroundWindow, ShowWindow,
        };

        struct FindCtx {
            pid: u32,
            target_utf16: Vec<u16>,
            found: HWND,
        }

        unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
            let ctx = unsafe { &mut *(lparam.0 as *mut FindCtx) };
            let mut win_pid = 0u32;
            unsafe { GetWindowThreadProcessId(hwnd, Some(&mut win_pid)) };
            if win_pid != ctx.pid || !unsafe { IsWindowVisible(hwnd) }.as_bool() {
                return BOOL(1);
            }
            let mut buf = [0u16; 256];
            let len = unsafe { GetWindowTextW(hwnd, &mut buf) };
            if len > 0 && buf[..len as usize] == ctx.target_utf16[..] {
                ctx.found = hwnd;
                return BOOL(0);
            }
            BOOL(1)
        }

        let mut ctx = FindCtx {
            pid: unsafe { GetCurrentProcessId() },
            target_utf16: trimmed.encode_utf16().collect(),
            found: HWND(std::ptr::null_mut()),
        };
        let _ = unsafe { EnumWindows(Some(enum_proc), LPARAM(&mut ctx as *mut FindCtx as isize)) };
        let hwnd = ctx.found;
        if hwnd.0.is_null() {
            return false;
        }
        if unsafe { GetForegroundWindow() } == hwnd {
            return true;
        }

        let try_focus = |target: HWND| {
            let fg = unsafe { GetForegroundWindow() };
            let cur_tid = unsafe { GetCurrentThreadId() };
            let fg_tid = if !fg.0.is_null() {
                unsafe { GetWindowThreadProcessId(fg, None) }
            } else {
                0
            };
            let target_tid = unsafe { GetWindowThreadProcessId(target, None) };

            let attached_fg = fg_tid != 0
                && fg_tid != cur_tid
                && unsafe { AttachThreadInput(cur_tid, fg_tid, true) }.as_bool();
            let attached_target = target_tid != 0
                && target_tid != cur_tid
                && target_tid != fg_tid
                && unsafe { AttachThreadInput(cur_tid, target_tid, true) }.as_bool();

            unsafe {
                let _ = AllowSetForegroundWindow(ctx.pid);
                let _ = BringWindowToTop(target);
                let _ = ShowWindow(target, SW_SHOW);
                let _ = SetForegroundWindow(target);
                let _ = SetActiveWindow(target);
                let _ = SetFocus(target);
            }

            if attached_target {
                unsafe {
                    let _ = AttachThreadInput(cur_tid, target_tid, false);
                }
            }
            if attached_fg {
                unsafe {
                    let _ = AttachThreadInput(cur_tid, fg_tid, false);
                }
            }
        };

        // 1. Standard AttachThreadInput foreground activation (zero synthetic input for normal apps).
        try_focus(hwnd);
        if unsafe { GetForegroundWindow() } == hwnd {
            return true;
        }

        // 2. Fallback when Windows foreground lock or UIPI (elevated foreground app) blocked
        // AttachThreadInput: bracket SetForegroundWindow with an extended Alt keydown/keyup so the
        // foreground switches cleanly before keyup without activating any menu bar.
        let make_alt = |flags| INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: VK_MENU,
                    wScan: 0,
                    dwFlags: flags,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        };
        let down = [make_alt(KEYEVENTF_EXTENDEDKEY)];
        let up = [make_alt(KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP)];
        unsafe {
            let _ = SendInput(&down, size_of::<INPUT>() as i32);
            try_focus(hwnd);
            let _ = SendInput(&up, size_of::<INPUT>() as i32);
        }

        unsafe { GetForegroundWindow() == hwnd }
    }

    #[cfg(not(windows))]
    {
        let _ = trimmed;
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn activate_window_by_title_handles_empty_and_missing_titles() {
        assert!(!activate_window_by_title(""));
        assert!(!activate_window_by_title("   "));
        assert!(!activate_window_by_title(
            "__velofiles_definitely_nonexistent_window_title_12345__"
        ));
    }
}
