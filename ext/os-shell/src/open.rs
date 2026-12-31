use std::path::{Path, PathBuf};
use std::process::Command;

/// Returns `true` when `s` starts with a multi-character URI scheme such as `https:`, `mailto:`,
/// `ms-settings:`, `shell:`, or `file:` (excluding single-letter Windows drive prefixes like `C:\`).
#[allow(dead_code)]
pub(crate) fn has_uri_scheme(s: &str) -> bool {
    let Some((scheme, _)) = s.split_once(':') else {
        return false;
    };
    scheme.len() >= 2
        && scheme.as_bytes()[0].is_ascii_alphabetic()
        && scheme
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.'))
}

/// Validates and normalizes a target path or URI for Windows shell execution, resolving the
/// working directory (`lpDirectory`) to the target's parent folder (or the target itself if it is
/// a directory) so portable executables see their sibling config/data files just like Explorer.
#[allow(dead_code)]
pub(crate) fn prepare_shell_launch(raw: &str) -> Result<(String, Option<PathBuf>), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Cannot open an empty path.".to_owned());
    }
    if has_uri_scheme(trimmed) {
        return Ok((trimmed.to_owned(), None));
    }
    let norm = trimmed.replace('/', "\\");
    let p = Path::new(&norm);
    if !norm.starts_with("::")
        && (p.is_absolute() || norm.contains('\\') || norm.starts_with('.'))
        && !p.exists()
    {
        return Err(format!("“{raw}” does not exist."));
    }
    let working_dir = if p.is_dir() {
        Some(p.to_path_buf())
    } else {
        p.parent()
            .filter(|parent| !parent.as_os_str().is_empty() && parent.is_dir())
            .map(Path::to_path_buf)
    };
    Ok((norm, working_dir))
}

pub fn open_external(path: &str) -> Result<(), String> {
    shell_execute(path, None)
}

/// Ordinary file opens use the file's parent. Address commands supply a working directory
/// and a separate parameter string for ShellExecuteExW.
pub(crate) fn shell_execute(
    path: &str,
    #[cfg_attr(not(windows), allow(unused_variables))] command: Option<(PathBuf, String)>,
) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::Foundation::{ERROR_CANCELLED, HWND};
        use windows::Win32::System::Com::{
            COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoInitializeEx, CoUninitialize,
        };
        use windows::Win32::UI::Shell::{SEE_MASK_NOASYNC, SHELLEXECUTEINFOW, ShellExecuteExW};
        use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, SW_SHOWNORMAL};
        use windows::core::{HRESULT, PCWSTR};

        let (target, working_dir, params) = match command {
            Some((dir, args)) => (
                path.to_owned(),
                Some(dir),
                (!args.is_empty()).then(|| wide(&args)),
            ),
            None => {
                let (target, dir) = prepare_shell_launch(path)?;
                (target, dir, None)
            }
        };
        let owner_raw = unsafe { GetForegroundWindow() }.0 as isize;
        let display = path.to_owned();
        let (tx, rx) = std::sync::mpsc::sync_channel::<Result<(), String>>(1);

        std::thread::Builder::new()
            .name("os-shell-open".to_owned())
            .spawn(move || {
                struct ComGuard(bool);
                impl Drop for ComGuard {
                    fn drop(&mut self) {
                        if self.0 {
                            unsafe { CoUninitialize() };
                        }
                    }
                }

                let hr = unsafe {
                    CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE)
                };
                let _com = ComGuard(hr.is_ok());

                let file_w = wide(&target);
                let dir_w = working_dir.as_ref().map(|d| wide(&d.to_string_lossy()));
                let mut sei = SHELLEXECUTEINFOW {
                    cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
                    fMask: SEE_MASK_NOASYNC,
                    hwnd: HWND(owner_raw as *mut _),
                    lpVerb: PCWSTR::null(),
                    lpFile: PCWSTR(file_w.as_ptr()),
                    lpParameters: params
                        .as_ref()
                        .map_or(PCWSTR::null(), |p| PCWSTR(p.as_ptr())),
                    lpDirectory: dir_w
                        .as_ref()
                        .map_or(PCWSTR::null(), |d| PCWSTR(d.as_ptr())),
                    nShow: SW_SHOWNORMAL.0,
                    ..Default::default()
                };

                let out = match unsafe { ShellExecuteExW(&mut sei) } {
                    Ok(()) => Ok(()),
                    Err(e) if e.code() == HRESULT::from_win32(ERROR_CANCELLED.0) => Ok(()),
                    Err(e) => {
                        let msg = format!("Could not open “{display}”: {e}");
                        crate::logging::write_log("warn", "open_external", &msg);
                        Err(msg)
                    }
                };
                let _ = tx.send(out);
            })
            .map_err(|e| format!("Could not open “{path}”: {e}"))?;

        match rx.recv_timeout(std::time::Duration::from_millis(500)) {
            Ok(res) => res,
            Err(_) => Ok(()),
        }
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(path)
            .spawn()
            .map_err(|e| format!("Could not open “{path}”: {e}"))?;
        Ok(())
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(path)
            .spawn()
            .map_err(|e| format!("Could not open “{path}”: {e}"))?;
        Ok(())
    }
}

/// Opens the OS native "Open with…" application chooser dialog for `path`.
pub fn open_with_dialog(path: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let norm = path.trim().replace('/', "\\");
        let mut cmd = Command::new("rundll32.exe");
        cmd.args(["shell32.dll,OpenAs_RunDLL", &norm])
            .creation_flags(CREATE_NO_WINDOW);
        if let Ok(dir) = resolve_target_dir(&norm) {
            cmd.current_dir(dir);
        }
        cmd.spawn()
            .map_err(|e| format!("Could not open “Open with” dialog for “{path}”: {e}"))?;
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        open_external(path)
    }
}

pub(crate) fn resolve_target_dir(path: &str) -> Result<PathBuf, String> {
    let p = Path::new(path);
    if p.is_dir() {
        return Ok(p.to_path_buf());
    }
    if let Some(parent) = p.parent()
        && parent.is_dir()
    {
        return Ok(parent.to_path_buf());
    }
    Err(format!("Folder “{path}” does not exist."))
}

/// Launches the system terminal (Windows Terminal -> PowerShell -> cmd) rooted at `path`
/// (or its parent directory when `path` is a file).
pub fn open_in_terminal(path: &str) -> Result<(), String> {
    crate::terminal::open_in_terminal_with(path, "system", "")
}

#[cfg(target_os = "windows")]
fn find_vscode_exe() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        candidates.push(PathBuf::from(local).join(r"Programs\Microsoft VS Code\Code.exe"));
    }
    if let Ok(pf) = std::env::var("ProgramFiles") {
        candidates.push(PathBuf::from(pf).join(r"Microsoft VS Code\Code.exe"));
    }
    if let Ok(pf86) = std::env::var("ProgramFiles(x86)") {
        candidates.push(PathBuf::from(pf86).join(r"Microsoft VS Code\Code.exe"));
    }
    candidates.into_iter().find(|p| p.is_file())
}

/// Opens a file or folder in Visual Studio Code.
pub fn open_in_vscode(path: &str) -> Result<(), String> {
    if !Path::new(path).exists() {
        return Err(format!("“{path}” does not exist."));
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        if let Some(exe) = find_vscode_exe() {
            Command::new(exe)
                .arg(path)
                .spawn()
                .map_err(|e| format!("Could not launch VS Code: {e}"))?;
            return Ok(());
        }
        Command::new("cmd")
            .args(["/C", "code", path])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Could not launch VS Code (is `code` installed?): {e}"))?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        if Command::new("code").arg(path).spawn().is_ok() {
            return Ok(());
        }
        Command::new("open")
            .args(["-a", "Visual Studio Code", path])
            .spawn()
            .map_err(|e| format!("Could not launch VS Code: {e}"))?;
        Ok(())
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("code")
            .arg(path)
            .spawn()
            .map_err(|e| format!("Could not launch VS Code: {e}"))?;
        Ok(())
    }
}

#[cfg(windows)]
pub(crate) fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Resolves a Windows `.lnk` shortcut or filesystem symlink/junction to its real target path.
pub fn resolve_shortcut_target(path: &str) -> Option<String> {
    let p = Path::new(path);
    // 1. Filesystem symlink / junction
    if let Ok(target) = std::fs::read_link(p) {
        let resolved = if target.is_absolute() {
            target
        } else if let Some(parent) = p.parent() {
            parent.join(target)
        } else {
            target
        };
        let s = resolved.to_string_lossy().into_owned();
        let cleaned = s.strip_prefix(r"\\?\").unwrap_or(&s).to_owned();
        if !cleaned.is_empty() {
            return Some(cleaned);
        }
    }

    // 2. Windows `.lnk` Shell Link
    #[cfg(windows)]
    {
        if !p.extension().is_some_and(|e| e.eq_ignore_ascii_case("lnk")) {
            return None;
        }
        let path_owned = path.replace('/', "\\");
        crate::sta::call(std::time::Duration::from_secs(3), move |_owner| {
            use windows::Win32::System::Com::{
                CLSCTX_INPROC_SERVER, CoCreateInstance, IPersistFile, STGM_READ,
            };
            use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};
            use windows::core::{Interface, PCWSTR};

            unsafe {
                let link: IShellLinkW =
                    CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
                let persist: IPersistFile = link.cast().ok()?;
                let w = wide(&path_owned);
                persist.Load(PCWSTR(w.as_ptr()), STGM_READ).ok()?;
                let mut buf = [0u16; 1024];
                link.GetPath(&mut buf, std::ptr::null_mut(), 0).ok()?;
                let end = buf.iter().position(|&c| c == 0).unwrap_or(0);
                let out = String::from_utf16_lossy(&buf[..end]).trim().to_owned();
                if out.is_empty() { None } else { Some(out) }
            }
        })
        .flatten()
    }

    #[cfg(not(windows))]
    {
        None
    }
}

/// Launches an executable or script with elevated privileges (`runas` verb on Windows).
pub fn run_as_administrator(path: &str) -> Result<(), String> {
    if !Path::new(path).exists() {
        return Err(format!("“{path}” does not exist."));
    }
    #[cfg(windows)]
    {
        use windows::Win32::UI::Shell::{SHELLEXECUTEINFOW, ShellExecuteExW};
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
        use windows::core::PCWSTR;

        let norm = path.replace('/', "\\");
        let verb = wide("runas");
        let file = wide(&norm);
        let dir = Path::new(&norm)
            .parent()
            .map(|p| wide(&p.to_string_lossy()));

        let mut sei = SHELLEXECUTEINFOW {
            cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
            lpVerb: PCWSTR(verb.as_ptr()),
            lpFile: PCWSTR(file.as_ptr()),
            lpDirectory: dir.as_ref().map_or(PCWSTR::null(), |d| PCWSTR(d.as_ptr())),
            nShow: SW_SHOWNORMAL.0,
            ..Default::default()
        };
        unsafe { ShellExecuteExW(&mut sei) }
            .map_err(|e| format!("Could not run “{path}” as administrator: {e}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        Err("Run as administrator is only supported on Windows.".to_owned())
    }
}

/// Sets the desktop wallpaper to the image at `path`.
pub fn set_desktop_wallpaper(path: &str) -> Result<(), String> {
    if !Path::new(path).is_file() {
        return Err(format!("Image “{path}” does not exist."));
    }
    #[cfg(windows)]
    {
        use windows::Win32::UI::WindowsAndMessaging::{
            SPI_SETDESKWALLPAPER, SPIF_SENDCHANGE, SPIF_UPDATEINIFILE, SystemParametersInfoW,
        };

        let norm = path.replace('/', "\\");
        let mut w = wide(&norm);
        unsafe {
            SystemParametersInfoW(
                SPI_SETDESKWALLPAPER,
                0,
                Some(w.as_mut_ptr() as *mut _),
                SPIF_UPDATEINIFILE | SPIF_SENDCHANGE,
            )
        }
        .map_err(|e| format!("Could not set desktop background: {e}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        Err("Setting desktop background is only supported on Windows.".to_owned())
    }
}

/// Formats a Windows Shell virtual namespace target (e.g. `::{26EE0668-...}` for Control Panel)
/// into the canonical `explorer.exe` command-line argument so Windows opens it natively without
/// re-entering `HKCU\Software\Classes\Folder\shell\open\command`.
pub fn format_explorer_shell_arg(target: &str) -> String {
    let trimmed = target.trim().trim_matches('"').trim();
    if trimmed.starts_with("::{") {
        format!("shell:{trimmed}")
    } else {
        trimmed.to_owned()
    }
}

/// Launches Windows File Explorer (`explorer.exe`) directly for a virtual shell namespace target
/// (such as Control Panel `::{26EE0668-A00A-44D7-9371-BEB064C98683}`, `shell:...`, or CLSID shell
/// junctions), bypassing `Folder\shell\open\command` so VeloFiles never hijacks system applets.
pub fn open_in_system_explorer(target: &str) -> Result<(), String> {
    let arg = format_explorer_shell_arg(target);
    if arg.is_empty() {
        return Err("Empty shell target.".to_owned());
    }
    #[cfg(windows)]
    {
        let explorer = std::env::var_os("WINDIR")
            .map(|dir| PathBuf::from(dir).join("explorer.exe"))
            .filter(|p| p.is_file())
            .unwrap_or_else(|| PathBuf::from("explorer.exe"));
        Command::new(&explorer)
            .arg(&arg)
            .spawn()
            .map_err(|e| format!("Could not open “{arg}” in Windows Explorer: {e}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        open_external(&arg)
    }
}

/// Opens the system file manager (Windows File Explorer) with `path` revealed/selected.
pub fn reveal_in_file_explorer(path: &str) -> Result<(), String> {
    if !Path::new(path).exists() {
        return Err(format!("“{path}” does not exist."));
    }
    #[cfg(windows)]
    {
        let norm = path.replace('/', "\\");
        // When VeloFiles is registered as the per-user default folder handler, calling
        // SHOpenFolderAndSelectItems would loop back into VeloFiles instead of Windows Explorer.
        if crate::default_handler::status().default_folder_handler {
            Command::new("explorer.exe")
                .arg(format!("/select,{norm}"))
                .spawn()
                .map_err(|e| format!("Could not reveal “{path}” in File Explorer: {e}"))?;
            return Ok(());
        }
        let sta_ok = crate::sta::call(std::time::Duration::from_secs(3), move |_owner| {
            use windows::Win32::UI::Shell::{
                ILCreateFromPathW, ILFree, SHOpenFolderAndSelectItems,
            };
            use windows::core::PCWSTR;

            let w = wide(&norm);
            unsafe {
                let pidl = ILCreateFromPathW(PCWSTR(w.as_ptr()));
                if pidl.is_null() {
                    return Err("ILCreateFromPathW returned null".to_owned());
                }
                let res = SHOpenFolderAndSelectItems(pidl, None, 0);
                ILFree(Some(pidl));
                res.map_err(|e| format!("SHOpenFolderAndSelectItems failed: {e}"))
            }
        });
        match sta_ok {
            Some(Ok(())) => Ok(()),
            _ => {
                Command::new("explorer.exe")
                    .arg(format!("/select,{}", path.replace('/', "\\")))
                    .spawn()
                    .map_err(|e| format!("Could not reveal “{path}” in File Explorer: {e}"))?;
                Ok(())
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .args(["-R", path])
            .spawn()
            .map_err(|e| format!("Could not reveal “{path}” in Finder: {e}"))?;
        Ok(())
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let dir = resolve_target_dir(path)?;
        open_external(&dir.to_string_lossy())
    }
}

/// Opens the OS native file/folder Properties sheet (Windows Explorer Properties dialog).
pub fn show_system_properties(path: &str) -> Result<(), String> {
    if !Path::new(path).exists() {
        return Err(format!("“{path}” does not exist."));
    }
    #[cfg(windows)]
    {
        let norm = path.replace('/', "\\");
        crate::sta::post(move |owner| {
            use windows::Win32::UI::Shell::{
                SEE_MASK_INVOKEIDLIST, SHELLEXECUTEINFOW, ShellExecuteExW,
            };
            use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
            use windows::core::PCWSTR;

            let verb = wide("properties");
            let file = wide(&norm);
            let mut sei = SHELLEXECUTEINFOW {
                cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
                fMask: SEE_MASK_INVOKEIDLIST,
                hwnd: owner,
                lpVerb: PCWSTR(verb.as_ptr()),
                lpFile: PCWSTR(file.as_ptr()),
                nShow: SW_SHOWNORMAL.0,
                ..Default::default()
            };
            let _ = unsafe { ShellExecuteExW(&mut sei) };
        });
        Ok(())
    }
    #[cfg(not(windows))]
    {
        reveal_in_file_explorer(path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prepare_shell_launch_preserves_uris_without_working_dir() {
        for uri in [
            "https://github.com/shixiaozhong/VeloFiles",
            "ms-settings:",
            "mailto:test@example.com",
        ] {
            let (target, dir) = prepare_shell_launch(uri).unwrap();
            assert_eq!(target, uri);
            assert_eq!(dir, None);
        }
    }

    #[test]
    fn prepare_shell_launch_rejects_empty_and_missing_explicit_paths() {
        assert!(prepare_shell_launch("   ").is_err());
        assert!(prepare_shell_launch(r"Z:\definitely_missing_velofiles_dir\app.exe").is_err());
    }

    #[test]
    fn prepare_shell_launch_resolves_parent_dir_and_normalizes_slashes() {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("velofiles_prepare_launch_{stamp}"));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("app.exe");
        std::fs::write(&file, b"stub").unwrap();

        let forward = file.to_string_lossy().replace('\\', "/");
        let (target, working_dir) = prepare_shell_launch(&forward).unwrap();
        assert!(!target.contains('/'));
        assert_eq!(working_dir.as_deref(), Some(dir.as_path()));

        let (_, dir_working) = prepare_shell_launch(&dir.to_string_lossy()).unwrap();
        assert_eq!(dir_working.as_deref(), Some(dir.as_path()));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn open_external_launches_script_in_its_parent_working_directory() {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("velofiles_open_cwd_{stamp}"));
        let sub = root.join("子目录 & (1)");
        std::fs::create_dir_all(&sub).unwrap();

        std::fs::write(sub.join("sibling.conf"), "config-ok").unwrap();
        let script = sub.join("数据更新_probe.cmd");
        std::fs::write(
            &script,
            "@echo off\r\nchcp 65001 >nul\r\ncd > cwd.txt\r\nif exist sibling.conf copy /Y sibling.conf loaded.txt >nul\r\n",
        )
        .unwrap();

        assert_ne!(
            std::env::current_dir().ok().as_deref(),
            Some(sub.as_path()),
            "test process CWD must differ from script parent directory"
        );

        open_external(&script.to_string_lossy()).unwrap();

        let cwd_file = sub.join("cwd.txt");
        let loaded_file = sub.join("loaded.txt");
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while std::time::Instant::now() < deadline {
            if loaded_file.metadata().is_ok_and(|m| m.len() > 0)
                && cwd_file.metadata().is_ok_and(|m| m.len() > 0)
            {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(25));
        }

        let loaded = std::fs::read_to_string(&loaded_file)
            .expect("script should find sibling.conf via working directory");
        assert_eq!(loaded.trim(), "config-ok");

        let reported_cwd = std::fs::read_to_string(&cwd_file)
            .expect("script should write its working directory to cwd.txt");
        assert_eq!(
            std::fs::canonicalize(reported_cwd.trim()).unwrap(),
            std::fs::canonicalize(&sub).unwrap()
        );

        let _ = std::fs::remove_dir_all(&root);
    }
}
