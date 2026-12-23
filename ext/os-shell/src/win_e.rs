//! Some Windows 11 builds launch Explorer directly for Win+E, bypassing
//! opennewwindow. Keep the registration for cold starts and handle only this
//! shortcut while the registered application is running.

use nsh_core::prelude::{CallCx, Callback, Stop};
use std::cell::Cell;
use std::sync::mpsc;
use std::thread;
use tokio::sync::mpsc as events;
use windows::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, SendInput,
    VIRTUAL_KEY, VK_CONTROL, VK_E, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, GetMessageW, HC_ACTION, KBDLLHOOKSTRUCT, MSG, PM_NOREMOVE, PeekMessageW,
    PostThreadMessageW, SetWindowsHookExW, UnhookWindowsHookEx, WH_KEYBOARD_LL, WM_APP, WM_KEYDOWN,
    WM_KEYUP, WM_QUIT, WM_SYSKEYDOWN, WM_SYSKEYUP,
};

#[derive(Clone, Copy, Default, PartialEq, Debug)]
enum EKey {
    #[default]
    Released,
    Pass,
    Captured,
}

impl EKey {
    // Decide once per physical press, even if a modifier changes during auto-repeat.
    fn consume(&mut self, down: bool, activate: impl FnOnce() -> bool) -> bool {
        if !down {
            return std::mem::take(self) == Self::Captured;
        }
        if *self == Self::Released {
            *self = if activate() {
                Self::Captured
            } else {
                Self::Pass
            };
        }
        *self == Self::Captured
    }
}

thread_local! {
    static E_KEY: Cell<EKey> = const { Cell::new(EKey::Released) };
}

fn win_only(held: impl Fn(VIRTUAL_KEY) -> bool) -> bool {
    (held(VK_LWIN) || held(VK_RWIN)) && !held(VK_CONTROL) && !held(VK_MENU) && !held(VK_SHIFT)
}

fn key_input(key: VIRTUAL_KEY, up: bool) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: key,
                dwFlags: if up {
                    KEYEVENTF_KEYUP
                } else {
                    Default::default()
                },
                ..Default::default()
            },
        },
    }
}

// Windows otherwise sees a lone Windows key and opens Start on release.
// The unassigned virtual key produces no character or command.
fn mask_start_menu() {
    let mask = VIRTUAL_KEY(0xE8);
    let pair = [key_input(mask, false), key_input(mask, true)];
    unsafe { SendInput(&pair, size_of::<INPUT>() as i32) };
}

// Windows invokes this on the installing thread. Only enqueue a unit message;
// no registry access, JS calls or window management on the keyboard path.
unsafe extern "system" fn shortcut(code: i32, w: WPARAM, l: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32
        && unsafe { (*(l.0 as *const KBDLLHOOKSTRUCT)).vkCode } == VK_E.0 as u32
    {
        let down = matches!(w.0 as u32, WM_KEYDOWN | WM_SYSKEYDOWN);
        if down || matches!(w.0 as u32, WM_KEYUP | WM_SYSKEYUP) {
            let mut key = E_KEY.get();
            let consumed = key.consume(down, || {
                if !win_only(|vk| unsafe { GetAsyncKeyState(vk.0 as i32) < 0 }) {
                    return false;
                }
                if unsafe { PostThreadMessageW(GetCurrentThreadId(), WM_APP, WPARAM(0), LPARAM(0)) }
                    .is_err()
                {
                    return false;
                }
                mask_start_menu();
                true
            });
            E_KEY.set(key);
            if consumed {
                return LRESULT(1);
            }
        }
    }
    unsafe { CallNextHookEx(None, code, w, l) }
}

fn run(ready: mpsc::Sender<Result<u32, String>>, events: events::Sender<()>) {
    let mut msg = MSG::default();
    // Create the queue before publishing the thread id, including for immediate shutdown.
    unsafe {
        let _ = PeekMessageW(&mut msg, None, 0, 0, PM_NOREMOVE);
    }
    let hook = unsafe {
        GetModuleHandleW(None)
            .and_then(|module| SetWindowsHookExW(WH_KEYBOARD_LL, Some(shortcut), module, 0))
    };
    let hook = match hook {
        Ok(hook) => hook,
        Err(err) => {
            let _ = ready.send(Err(format!("Win+E: {err}")));
            return;
        }
    };
    if ready.send(Ok(unsafe { GetCurrentThreadId() })).is_ok() {
        while unsafe { GetMessageW(&mut msg, None, 0, 0) }.0 > 0 {
            if msg.message == WM_APP {
                // Coalesce bursts if the UI is busy; never block the hook's thread.
                if let Err(events::error::TrySendError::Closed(_)) = events.try_send(()) {
                    break;
                }
            }
        }
    }
    unsafe {
        let _ = UnhookWindowsHookEx(hook);
    }
}

fn start() -> Result<(events::Receiver<()>, Stop), String> {
    let (ready, started) = mpsc::channel();
    let (send, recv) = events::channel(4);
    let worker = thread::Builder::new()
        .name("VeloFiles Win+E".into())
        .spawn(move || run(ready, send))
        .map_err(|err| err.to_string())?;
    let id = started
        .recv_timeout(std::time::Duration::from_secs(3))
        .map_err(|err| err.to_string())??;
    let stop = Stop::new(move || {
        if !worker.is_finished()
            && unsafe { PostThreadMessageW(id, WM_QUIT, WPARAM(0), LPARAM(0)) }.is_ok()
        {
            let _ = worker.join();
        }
    });
    Ok((recv, stop))
}

pub fn listen(listener: Callback<()>, cx: CallCx<'_>) -> Result<Stop, String> {
    let (mut recv, stop) = start()?;
    cx.start(async move {
        while recv.recv().await.is_some() {
            if recv.is_closed() {
                break;
            }
            listener.post(());
        }
    });
    Ok(stop)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_plain_win_e_with_either_windows_key() {
        assert!(!win_only(|_| false));
        for win in [VK_LWIN, VK_RWIN] {
            assert!(win_only(|key| key == win));
            for extra in [VK_SHIFT, VK_CONTROL, VK_MENU] {
                assert!(!win_only(|key| key == win || key == extra));
            }
        }
    }

    #[test]
    fn repeat_and_release_follow_the_first_press() {
        let mut key = EKey::Released;
        for captured in [true, false, true] {
            assert_eq!(key.consume(true, || captured), captured);
            assert_eq!(key.consume(true, || panic!("repeat")), captured);
            assert_eq!(key.consume(false, || panic!("release")), captured);
            assert!(!key.consume(false, || panic!("unpaired release")));
        }
    }

    // Opt-in only: the normal suite must never send keys to the user's desktop.
    #[test]
    #[ignore = "requires an idle interactive Windows desktop; sends one Win+E chord"]
    fn desktop_win_e_smoke() {
        use std::time::{Duration, Instant};

        let (recv, stop) = start().unwrap();
        for key in [VK_LWIN, VK_RWIN, VK_SHIFT, VK_MENU, VK_CONTROL, VK_E] {
            assert!(
                unsafe { GetAsyncKeyState(key.0 as i32) } >= 0,
                "keyboard busy"
            );
        }
        let chord = [
            key_input(VK_LWIN, false),
            key_input(VK_E, false),
            key_input(VK_E, false),
            key_input(VK_E, true),
            key_input(VK_LWIN, true),
        ];
        let sent = unsafe { SendInput(&chord, size_of::<INPUT>() as i32) };
        assert_eq!(sent as usize, chord.len());
        let deadline = Instant::now() + Duration::from_secs(2);
        while recv.is_empty() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(10));
        }
        drop(stop);
        assert!(recv.is_closed());
        assert_eq!(recv.len(), 1);
    }
}
