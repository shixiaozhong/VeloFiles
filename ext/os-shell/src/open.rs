use std::path::{Path, PathBuf};
use std::process::Command;

pub fn open_external(path: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        Command::new("cmd")
            .args(["/C", "start", "", path])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Could not open “{path}”: {e}"))?;
        Ok(())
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
        Command::new("rundll32.exe")
            .args(["shell32.dll,OpenAs_RunDLL", path])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Could not open “Open with” dialog for “{path}”: {e}"))?;
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        open_external(path)
    }
}

fn resolve_target_dir(path: &str) -> Result<PathBuf, String> {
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
    let dir = resolve_target_dir(path)?;
    #[cfg(target_os = "windows")]
    {
        if Command::new("wt.exe").arg("-d").arg(&dir).spawn().is_ok() {
            return Ok(());
        }
        if Command::new("pwsh.exe")
            .arg("-NoExit")
            .current_dir(&dir)
            .spawn()
            .is_ok()
        {
            return Ok(());
        }
        if Command::new("powershell.exe")
            .arg("-NoExit")
            .current_dir(&dir)
            .spawn()
            .is_ok()
        {
            return Ok(());
        }
        Command::new("cmd.exe")
            .arg("/K")
            .current_dir(&dir)
            .spawn()
            .map_err(|e| format!("Could not open terminal in “{}”: {e}", dir.display()))?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .args(["-a", "Terminal"])
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("Could not open Terminal in “{}”: {e}", dir.display()))?;
        Ok(())
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        for term in ["x-terminal-emulator", "kitty", "wezterm", "gnome-terminal", "konsole"] {
            if Command::new(term).current_dir(&dir).spawn().is_ok() {
                return Ok(());
            }
        }
        Err(format!("No terminal emulator found for “{}”.", dir.display()))
    }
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
