use std::path::{Path, PathBuf};
use std::process::Command;

use nsh_core::prelude::*;

/// Information about an installed terminal emulator detected on the system.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct TerminalAppInfo {
    /// Stable preset identifier (e.g. `"wt"`, `"pwsh"`, `"powershell"`, `"cmd"`, `"git-bash"`).
    pub id: String,
    /// Human-readable display name shown in the terminal selector.
    pub name: String,
    /// Resolved executable path on disk.
    pub path: String,
    /// Base64 PNG `data:` URI of the terminal's native icon, if available.
    pub icon_uri: Option<String>,
}

#[cfg(target_os = "windows")]
struct WindowsTerminalPreset {
    id: &'static str,
    name: &'static str,
    exe_names: &'static [&'static str],
    extra_rel_paths: &'static [(&'static str, &'static str)],
}

#[cfg(target_os = "windows")]
const WINDOWS_TERMINAL_PRESETS: &[WindowsTerminalPreset] = &[
    WindowsTerminalPreset {
        id: "wt",
        name: "Windows Terminal",
        exe_names: &["wt.exe"],
        extra_rel_paths: &[("LOCALAPPDATA", r"Microsoft\WindowsApps\wt.exe")],
    },
    WindowsTerminalPreset {
        id: "pwsh",
        name: "PowerShell 7",
        exe_names: &["pwsh.exe"],
        extra_rel_paths: &[
            ("ProgramFiles", r"PowerShell\7\pwsh.exe"),
            ("ProgramFiles", r"PowerShell\7-preview\pwsh.exe"),
            ("LOCALAPPDATA", r"Microsoft\WindowsApps\pwsh.exe"),
        ],
    },
    WindowsTerminalPreset {
        id: "powershell",
        name: "Windows PowerShell",
        exe_names: &["powershell.exe"],
        extra_rel_paths: &[(
            "SystemRoot",
            r"System32\WindowsPowerShell\v1.0\powershell.exe",
        )],
    },
    WindowsTerminalPreset {
        id: "cmd",
        name: "Command Prompt (CMD)",
        exe_names: &["cmd.exe"],
        extra_rel_paths: &[("SystemRoot", r"System32\cmd.exe")],
    },
    WindowsTerminalPreset {
        id: "git-bash",
        name: "Git Bash",
        exe_names: &["git-bash.exe"],
        extra_rel_paths: &[
            ("ProgramFiles", r"Git\git-bash.exe"),
            ("ProgramFiles(x86)", r"Git\git-bash.exe"),
            ("LOCALAPPDATA", r"Programs\Git\git-bash.exe"),
        ],
    },
    WindowsTerminalPreset {
        id: "nex",
        name: "Nex",
        exe_names: &["Nex.exe", "nex.exe"],
        extra_rel_paths: &[
            ("LOCALAPPDATA", r"Programs\Nex\Nex.exe"),
            ("ProgramFiles", r"Nex\Nex.exe"),
        ],
    },
    WindowsTerminalPreset {
        id: "wezterm",
        name: "WezTerm",
        exe_names: &["wezterm-gui.exe", "wezterm.exe"],
        extra_rel_paths: &[
            ("ProgramFiles", r"WezTerm\wezterm-gui.exe"),
            ("LOCALAPPDATA", r"Programs\WezTerm\wezterm-gui.exe"),
        ],
    },
    WindowsTerminalPreset {
        id: "alacritty",
        name: "Alacritty",
        exe_names: &["alacritty.exe"],
        extra_rel_paths: &[
            ("ProgramFiles", r"Alacritty\alacritty.exe"),
            ("LOCALAPPDATA", r"Programs\Alacritty\alacritty.exe"),
        ],
    },
    WindowsTerminalPreset {
        id: "tabby",
        name: "Tabby",
        exe_names: &["Tabby.exe"],
        extra_rel_paths: &[
            ("LOCALAPPDATA", r"Programs\Tabby\Tabby.exe"),
            ("ProgramFiles", r"Tabby\Tabby.exe"),
        ],
    },
    WindowsTerminalPreset {
        id: "warp",
        name: "Warp",
        exe_names: &["warp.exe"],
        extra_rel_paths: &[
            ("LOCALAPPDATA", r"Programs\Warp\warp.exe"),
            ("ProgramFiles", r"Warp\warp.exe"),
        ],
    },
    WindowsTerminalPreset {
        id: "windterm",
        name: "WindTerm",
        exe_names: &["WindTerm.exe"],
        extra_rel_paths: &[
            ("ProgramFiles", r"WindTerm\WindTerm.exe"),
            ("LOCALAPPDATA", r"Programs\WindTerm\WindTerm.exe"),
        ],
    },
    WindowsTerminalPreset {
        id: "cmder",
        name: "Cmder",
        exe_names: &["Cmder.exe"],
        extra_rel_paths: &[
            ("USERPROFILE", r"scoop\apps\cmder\current\Cmder.exe"),
            ("SystemDrive", r"cmder\Cmder.exe"),
            ("SystemDrive", r"tools\cmder\Cmder.exe"),
        ],
    },
    WindowsTerminalPreset {
        id: "conemu",
        name: "ConEmu",
        exe_names: &["ConEmu64.exe", "ConEmu.exe"],
        extra_rel_paths: &[
            ("ProgramFiles", r"ConEmu\ConEmu64.exe"),
            ("ProgramFiles(x86)", r"ConEmu\ConEmu.exe"),
        ],
    },
    WindowsTerminalPreset {
        id: "hyper",
        name: "Hyper",
        exe_names: &["Hyper.exe"],
        extra_rel_paths: &[("LOCALAPPDATA", r"Programs\hyper\Hyper.exe")],
    },
    WindowsTerminalPreset {
        id: "rio",
        name: "Rio",
        exe_names: &["rio.exe"],
        extra_rel_paths: &[
            ("ProgramFiles", r"Rio\rio.exe"),
            ("LOCALAPPDATA", r"Programs\Rio\rio.exe"),
        ],
    },
    WindowsTerminalPreset {
        id: "ghostty",
        name: "Ghostty",
        exe_names: &["ghostty.exe"],
        extra_rel_paths: &[
            ("ProgramFiles", r"Ghostty\ghostty.exe"),
            ("LOCALAPPDATA", r"Programs\Ghostty\ghostty.exe"),
        ],
    },
    WindowsTerminalPreset {
        id: "fluent-terminal",
        name: "Fluent Terminal",
        exe_names: &["flute.exe"],
        extra_rel_paths: &[("LOCALAPPDATA", r"Microsoft\WindowsApps\flute.exe")],
    },
    WindowsTerminalPreset {
        id: "mobaxterm",
        name: "MobaXterm",
        exe_names: &["MobaXterm.exe", "MobaXterm_Personal.exe"],
        extra_rel_paths: &[
            ("ProgramFiles(x86)", r"Mobatek\MobaXterm\MobaXterm.exe"),
            ("ProgramFiles", r"Mobatek\MobaXterm\MobaXterm.exe"),
        ],
    },
    WindowsTerminalPreset {
        id: "electerm",
        name: "Electerm",
        exe_names: &["electerm.exe"],
        extra_rel_paths: &[
            ("LOCALAPPDATA", r"Programs\electerm\electerm.exe"),
            ("ProgramFiles", r"electerm\electerm.exe"),
        ],
    },
    WindowsTerminalPreset {
        id: "xshell",
        name: "Xshell",
        exe_names: &["Xshell.exe"],
        extra_rel_paths: &[
            ("ProgramFiles(x86)", r"NetSarang\Xshell 8\Xshell.exe"),
            ("ProgramFiles(x86)", r"NetSarang\Xshell 7\Xshell.exe"),
            ("ProgramFiles", r"NetSarang\Xshell 8\Xshell.exe"),
            ("ProgramFiles", r"NetSarang\Xshell 7\Xshell.exe"),
        ],
    },
    WindowsTerminalPreset {
        id: "nushell",
        name: "Nushell",
        exe_names: &["nu.exe"],
        extra_rel_paths: &[
            ("ProgramFiles", r"nu\bin\nu.exe"),
            ("LOCALAPPDATA", r"Programs\nu\bin\nu.exe"),
        ],
    },
];

/// Returns `true` if `path` exists as a file or a Windows App Execution Alias reparse point.
pub(crate) fn is_runnable_file(path: &Path) -> bool {
    if path.is_file() {
        return true;
    }
    #[cfg(target_os = "windows")]
    {
        if let Ok(meta) = std::fs::symlink_metadata(path) {
            return !meta.is_dir();
        }
    }
    false
}

#[cfg(target_os = "windows")]
fn env_base_dir(key: &str) -> Option<PathBuf> {
    let val = std::env::var(key).ok()?;
    let trimmed = val.trim();
    if trimmed.is_empty() {
        return None;
    }
    if key.eq_ignore_ascii_case("SystemDrive")
        && !trimmed.ends_with('\\')
        && !trimmed.ends_with('/')
    {
        return Some(PathBuf::from(format!("{trimmed}\\")));
    }
    Some(PathBuf::from(trimmed))
}

#[cfg(target_os = "windows")]
fn split_path_dirs() -> Vec<PathBuf> {
    std::env::var_os("PATH")
        .map(|raw| {
            std::env::split_paths(&raw)
                .filter(|p| !p.as_os_str().is_empty())
                .collect()
        })
        .unwrap_or_default()
}

#[cfg(target_os = "windows")]
fn find_windows_preset_exe(
    preset: &WindowsTerminalPreset,
    path_dirs: &[PathBuf],
) -> Option<PathBuf> {
    for exe in preset.exe_names {
        for dir in path_dirs {
            let candidate = dir.join(exe);
            if is_runnable_file(&candidate) {
                return Some(candidate);
            }
        }
    }
    for (env_key, rel) in preset.extra_rel_paths {
        if let Some(base) = env_base_dir(env_key) {
            let candidate = base.join(rel);
            if is_runnable_file(&candidate) {
                return Some(candidate);
            }
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn find_msix_package_roots(prefixes: &[&str]) -> Vec<PathBuf> {
    use windows::Win32::System::Registry::{
        HKEY, HKEY_CURRENT_USER, KEY_READ, REG_SZ, RRF_RT_REG_SZ, RegCloseKey, RegEnumKeyExW,
        RegGetValueW, RegOpenKeyExW,
    };
    use windows::core::PCWSTR;

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    let base_subkey = r"Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\Repository\Packages";
    let w_base = wide(base_subkey);
    let mut h_base = HKEY::default();
    if unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(w_base.as_ptr()),
            0,
            KEY_READ,
            &mut h_base,
        )
    }
    .is_err()
    {
        return Vec::new();
    }

    let mut matched: Vec<(String, PathBuf)> = Vec::new();
    let mut idx = 0u32;
    let mut name_buf = [0u16; 512];
    loop {
        let mut name_len = name_buf.len() as u32;
        let status = unsafe {
            RegEnumKeyExW(
                h_base,
                idx,
                windows::core::PWSTR(name_buf.as_mut_ptr()),
                &mut name_len,
                None,
                windows::core::PWSTR::null(),
                None,
                None,
            )
        };
        if status.is_err() {
            break;
        }
        idx += 1;
        let pkg_name = String::from_utf16_lossy(&name_buf[..name_len as usize]);
        let pkg_lower = pkg_name.to_ascii_lowercase();
        if !prefixes
            .iter()
            .any(|p| pkg_lower.starts_with(&p.to_ascii_lowercase()))
        {
            continue;
        }
        let sub = format!(r"{base_subkey}\{pkg_name}");
        let w_sub = wide(&sub);
        let w_val = wide("PackageRootFolder");
        let mut bytes: u32 = 0;
        let mut kind = REG_SZ;
        if unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                PCWSTR(w_sub.as_ptr()),
                PCWSTR(w_val.as_ptr()),
                RRF_RT_REG_SZ,
                Some(&mut kind),
                None,
                Some(&mut bytes),
            )
        }
        .is_ok()
            && bytes >= 2
        {
            let mut val_buf = vec![0u16; (bytes as usize).div_ceil(2)];
            if unsafe {
                RegGetValueW(
                    HKEY_CURRENT_USER,
                    PCWSTR(w_sub.as_ptr()),
                    PCWSTR(w_val.as_ptr()),
                    RRF_RT_REG_SZ,
                    Some(&mut kind),
                    Some(val_buf.as_mut_ptr() as *mut _),
                    Some(&mut bytes),
                )
            }
            .is_ok()
            {
                let end = val_buf
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(val_buf.len());
                let root = String::from_utf16_lossy(&val_buf[..end]).trim().to_owned();
                if !root.is_empty() {
                    let p = PathBuf::from(&root);
                    if p.is_dir() {
                        matched.push((pkg_name, p));
                    }
                }
            }
        }
    }
    unsafe {
        let _ = RegCloseKey(h_base);
    }
    matched.sort_by(|a, b| b.0.cmp(&a.0));
    matched.into_iter().map(|(_, p)| p).collect()
}

#[cfg(target_os = "windows")]
fn read_png_data_uri(path: &Path) -> Option<String> {
    let bytes = std::fs::read(path).ok()?;
    if bytes.len() <= 256 * 1024 && bytes.starts_with(&[137, 80, 78, 71]) {
        return Some(format!(
            "data:image/png;base64,{}",
            crate::icons::base64_encode(&bytes)
        ));
    }
    None
}

#[cfg(target_os = "windows")]
fn extract_msix_terminal_icon(preset_id: &str) -> Option<String> {
    let (prefixes, exe_candidates, png_candidates): (&[&str], &[&str], &[&str]) = match preset_id {
        "wt" => (
            &[
                "Microsoft.WindowsTerminal_",
                "Microsoft.WindowsTerminalPreview_",
            ],
            &["WindowsTerminal.exe"],
            &[
                r"Images\Square44x44Logo.targetsize-48.png",
                r"Images\Square44x44Logo.targetsize-32.png",
                r"Images\Square44x44Logo.targetsize-24.png",
                r"Images\Square44x44Logo.scale-100.png",
                r"Images\Square44x44Logo.png",
            ],
        ),
        "pwsh" => (
            &["Microsoft.PowerShell_"],
            &["pwsh.exe"],
            &[r"assets\Square44x44Logo.scale-100.png"],
        ),
        "fluent-terminal" => (
            &["53621FSApps.FluentTerminal_"],
            &["FluentTerminal.App.exe"],
            &[r"Assets\Square44x44Logo.scale-100.png"],
        ),
        _ => return None,
    };

    for root in find_msix_package_roots(prefixes) {
        for rel_png in png_candidates {
            let p = root.join(rel_png);
            if p.is_file()
                && let Some(uri) = read_png_data_uri(&p)
            {
                return Some(uri);
            }
        }
        for rel_exe in exe_candidates {
            let p = root.join(rel_exe);
            if p.is_file()
                && let Some(uri) =
                    crate::icons::extract_system_icon(&p.to_string_lossy(), false, "exe")
            {
                return Some(uri);
            }
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn extract_windows_terminal_icon(preset_id: &str, exe: &Path) -> Option<String> {
    let exe_str = exe.to_string_lossy();
    let lower = exe_str.to_ascii_lowercase();
    if lower.contains(r"\windowsapps\")
        && let Some(uri) = extract_msix_terminal_icon(preset_id)
    {
        return Some(uri);
    }
    crate::icons::extract_system_icon(&exe_str, false, "exe")
}

/// Scans the host OS for common installed terminal emulators.
pub fn list_terminals() -> Vec<TerminalAppInfo> {
    #[cfg(target_os = "windows")]
    {
        let path_dirs = split_path_dirs();
        let mut out = Vec::new();
        for preset in WINDOWS_TERMINAL_PRESETS {
            if let Some(exe) = find_windows_preset_exe(preset, &path_dirs) {
                let icon_uri = extract_windows_terminal_icon(preset.id, &exe);
                out.push(TerminalAppInfo {
                    id: preset.id.to_owned(),
                    name: preset.name.to_owned(),
                    path: exe.to_string_lossy().into_owned(),
                    icon_uri,
                });
            }
        }
        out
    }
    #[cfg(target_os = "macos")]
    {
        let candidates = [
            (
                "terminal",
                "Terminal",
                "/System/Applications/Utilities/Terminal.app",
            ),
            ("iterm2", "iTerm2", "/Applications/iTerm.app"),
            ("nex", "Nex", "/Applications/Nex.app"),
            ("warp", "Warp", "/Applications/Warp.app"),
            ("wezterm", "WezTerm", "/Applications/WezTerm.app"),
            ("alacritty", "Alacritty", "/Applications/Alacritty.app"),
            ("ghostty", "Ghostty", "/Applications/Ghostty.app"),
            ("kitty", "kitty", "/Applications/kitty.app"),
        ];
        candidates
            .iter()
            .filter(|(_, _, p)| Path::new(p).exists())
            .map(|(id, name, p)| TerminalAppInfo {
                id: (*id).to_owned(),
                name: (*name).to_owned(),
                path: (*p).to_owned(),
                icon_uri: None,
            })
            .collect()
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let path_dirs: Vec<PathBuf> = std::env::var_os("PATH")
            .map(|raw| std::env::split_paths(&raw).collect())
            .unwrap_or_default();
        let candidates = [
            (
                "x-terminal-emulator",
                "System Terminal",
                "x-terminal-emulator",
            ),
            ("nex", "Nex", "nex"),
            ("kitty", "kitty", "kitty"),
            ("wezterm", "WezTerm", "wezterm"),
            ("ghostty", "Ghostty", "ghostty"),
            ("alacritty", "Alacritty", "alacritty"),
            ("gnome-terminal", "GNOME Terminal", "gnome-terminal"),
            ("konsole", "Konsole", "konsole"),
            ("foot", "foot", "foot"),
        ];
        let mut out = Vec::new();
        for (id, name, bin) in candidates {
            if let Some(found) = path_dirs.iter().map(|d| d.join(bin)).find(|p| p.is_file()) {
                out.push(TerminalAppInfo {
                    id: id.to_owned(),
                    name: name.to_owned(),
                    path: found.to_string_lossy().into_owned(),
                    icon_uri: None,
                });
            }
        }
        out
    }
}

/// Infers the known terminal preset id from an executable filename (case-insensitive).
pub(crate) fn infer_known_terminal_id(exe: &Path) -> Option<&'static str> {
    let name = exe.file_name()?.to_string_lossy().to_ascii_lowercase();
    match name.as_str() {
        "wt.exe" => Some("wt"),
        "pwsh.exe" => Some("pwsh"),
        "powershell.exe" => Some("powershell"),
        "cmd.exe" => Some("cmd"),
        "git-bash.exe" => Some("git-bash"),
        "nex.exe" => Some("nex"),
        "wezterm.exe" | "wezterm-gui.exe" => Some("wezterm"),
        "alacritty.exe" => Some("alacritty"),
        "tabby.exe" => Some("tabby"),
        "hyper.exe" => Some("hyper"),
        "cmder.exe" => Some("cmder"),
        "flute.exe" => Some("fluent-terminal"),
        "conemu.exe" | "conemu64.exe" => Some("conemu"),
        "rio.exe" => Some("rio"),
        "ghostty.exe" => Some("ghostty"),
        "nu.exe" => Some("nushell"),
        _ => None,
    }
}

/// Formats `dir` for passing as a Windows CLI argument, stripping redundant trailing slashes
/// on non-root folders so quoted paths never end with `\"`.
pub(crate) fn normalize_windows_dir_arg(dir: &Path) -> String {
    let raw = dir.to_string_lossy().replace('/', "\\");
    let trimmed = raw.trim_end_matches('\\');
    if trimmed.is_empty() {
        raw
    } else if trimmed.len() == 2 && trimmed.as_bytes()[1] == b':' {
        format!("{trimmed}\\")
    } else {
        trimmed.to_owned()
    }
}

/// Computes `(args, needs_new_console)` for launching a terminal executable in `dir`.
pub(crate) fn build_windows_launch_spec(
    preset_id: Option<&str>,
    exe: &Path,
    dir: &Path,
) -> (Vec<String>, bool) {
    let kind = preset_id.or_else(|| infer_known_terminal_id(exe));
    let dir_str = normalize_windows_dir_arg(dir);
    match kind {
        Some("wt") => (vec!["-d".to_owned(), dir_str], false),
        Some("pwsh") => (
            vec![
                "-NoExit".to_owned(),
                "-WorkingDirectory".to_owned(),
                dir_str,
            ],
            true,
        ),
        Some("powershell") => (vec!["-NoExit".to_owned()], true),
        Some("cmd") => (vec!["/K".to_owned()], true),
        Some("git-bash") => (vec![format!("--cd={dir_str}")], false),
        Some("nex") => (vec![format!("--working-directory={dir_str}")], false),
        Some("wezterm") => (vec!["start".to_owned(), "--cwd".to_owned(), dir_str], false),
        Some("alacritty") => (vec!["--working-directory".to_owned(), dir_str], false),
        Some("tabby") => (vec!["open".to_owned(), dir_str], false),
        Some("hyper") => (vec![dir_str], false),
        Some("cmder") => (vec!["/START".to_owned(), dir_str], false),
        Some("fluent-terminal") => (vec!["new".to_owned(), dir_str], false),
        Some("conemu") => (vec!["-Dir".to_owned(), dir_str], false),
        Some("rio") => (vec!["--working-dir".to_owned(), dir_str], false),
        Some("ghostty") => (vec![format!("--working-directory={dir_str}")], false),
        Some("nushell") => (Vec::new(), true),
        _ => (Vec::new(), false),
    }
}

#[cfg(target_os = "windows")]
fn spawn_windows_terminal(exe: &Path, preset_id: Option<&str>, dir: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;

    let (args, needs_new_console) = build_windows_launch_spec(preset_id, exe, dir);
    let mut cmd = Command::new(exe);
    cmd.args(&args).current_dir(dir);
    if needs_new_console {
        cmd.creation_flags(CREATE_NEW_CONSOLE);
    }
    cmd.spawn()
        .map_err(|e| format!("Could not launch terminal “{}”: {e}", exe.display()))?;
    Ok(())
}

/// Launches the configured terminal rooted at `path` (or its parent directory when `path` is a file).
///
/// - `terminal_id`: `"system"` (or empty) for the OS default fallback chain, `"custom"` to launch
///   `custom_path`, or one of the detected preset ids returned by [`list_terminals`].
pub fn open_in_terminal_with(
    path: &str,
    terminal_id: &str,
    custom_path: &str,
) -> Result<(), String> {
    let dir = crate::open::resolve_target_dir(path)?;
    let id = terminal_id.trim();

    if id.is_empty() || id == "system" {
        return open_system_default_terminal(&dir);
    }

    if id == "custom" {
        let exe_str = custom_path.trim();
        if exe_str.is_empty() {
            return Err("No custom terminal executable is configured.".to_owned());
        }
        let exe_path = Path::new(exe_str);
        if !is_runnable_file(exe_path) && !exe_path.is_dir() {
            return Err(format!("Terminal executable “{exe_str}” does not exist."));
        }
        #[cfg(target_os = "windows")]
        {
            return spawn_windows_terminal(exe_path, None, &dir);
        }
        #[cfg(target_os = "macos")]
        {
            if exe_path.extension().and_then(|e| e.to_str()) == Some("app") {
                Command::new("open")
                    .args(["-a", exe_str])
                    .arg(&dir)
                    .spawn()
                    .map_err(|e| format!("Could not launch terminal “{exe_str}”: {e}"))?;
            } else {
                Command::new(exe_path)
                    .current_dir(&dir)
                    .spawn()
                    .map_err(|e| format!("Could not launch terminal “{exe_str}”: {e}"))?;
            }
            return Ok(());
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            Command::new(exe_path)
                .current_dir(&dir)
                .spawn()
                .map_err(|e| format!("Could not launch terminal “{exe_str}”: {e}"))?;
            return Ok(());
        }
    }

    let detected = list_terminals();
    let Some(info) = detected.into_iter().find(|t| t.id == id) else {
        return Err(format!(
            "Configured terminal “{id}” was not found on this system."
        ));
    };

    #[cfg(target_os = "windows")]
    {
        spawn_windows_terminal(Path::new(&info.path), Some(&info.id), &dir)
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .args(["-a", &info.path])
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("Could not launch {} in “{}”: {e}", info.name, dir.display()))?;
        Ok(())
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new(&info.path)
            .current_dir(&dir)
            .spawn()
            .map_err(|e| format!("Could not launch {} in “{}”: {e}", info.name, dir.display()))?;
        Ok(())
    }
}

fn open_system_default_terminal(dir: &Path) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;

        if Command::new("wt.exe").arg("-d").arg(dir).spawn().is_ok() {
            return Ok(());
        }
        if Command::new("pwsh.exe")
            .arg("-NoExit")
            .current_dir(dir)
            .creation_flags(CREATE_NEW_CONSOLE)
            .spawn()
            .is_ok()
        {
            return Ok(());
        }
        if Command::new("powershell.exe")
            .arg("-NoExit")
            .current_dir(dir)
            .creation_flags(CREATE_NEW_CONSOLE)
            .spawn()
            .is_ok()
        {
            return Ok(());
        }
        Command::new("cmd.exe")
            .arg("/K")
            .current_dir(dir)
            .creation_flags(CREATE_NEW_CONSOLE)
            .spawn()
            .map_err(|e| format!("Could not open terminal in “{}”: {e}", dir.display()))?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .args(["-a", "Terminal"])
            .arg(dir)
            .spawn()
            .map_err(|e| format!("Could not open Terminal in “{}”: {e}", dir.display()))?;
        Ok(())
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        for term in [
            "x-terminal-emulator",
            "kitty",
            "wezterm",
            "gnome-terminal",
            "konsole",
        ] {
            if Command::new(term).current_dir(dir).spawn().is_ok() {
                return Ok(());
            }
        }
        Err(format!(
            "No terminal emulator found for “{}”.",
            dir.display()
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn infers_known_terminals_from_custom_exe_paths() {
        assert_eq!(
            infer_known_terminal_id(Path::new(r"C:\Apps\wt.exe")),
            Some("wt")
        );
        assert_eq!(
            infer_known_terminal_id(Path::new(r"D:\Git\git-bash.exe")),
            Some("git-bash")
        );
        assert_eq!(
            infer_known_terminal_id(Path::new(r"C:\Users\me\AppData\Local\Programs\Nex\Nex.exe")),
            Some("nex")
        );
        assert_eq!(
            infer_known_terminal_id(Path::new(r"C:\Tools\WezTerm\WEZTERM-GUI.EXE")),
            Some("wezterm")
        );
        assert_eq!(
            infer_known_terminal_id(Path::new(r"C:\Tools\MyTerm.exe")),
            None
        );
    }

    #[test]
    fn builds_launch_specs_for_known_and_custom_executables() {
        let dir = Path::new(r"C:\Work\demo");

        let (args, new_console) = build_windows_launch_spec(Some("wt"), Path::new("wt.exe"), dir);
        assert_eq!(args, vec!["-d", r"C:\Work\demo"]);
        assert!(!new_console);

        let (args, new_console) =
            build_windows_launch_spec(None, Path::new(r"D:\Portable\wezterm-gui.exe"), dir);
        assert_eq!(args, vec!["start", "--cwd", r"C:\Work\demo"]);
        assert!(!new_console);

        let (args, new_console) =
            build_windows_launch_spec(None, Path::new(r"C:\Program Files\Git\git-bash.exe"), dir);
        assert_eq!(args, vec![r"--cd=C:\Work\demo"]);
        assert!(!new_console);

        let (args, new_console) = build_windows_launch_spec(
            None,
            Path::new(r"C:\Users\me\AppData\Local\Programs\Nex\Nex.exe"),
            Path::new(r"C:\Work\demo\"),
        );
        assert_eq!(args, vec![r"--working-directory=C:\Work\demo"]);
        assert!(!new_console);

        let (args, new_console) =
            build_windows_launch_spec(Some("pwsh"), Path::new("pwsh.exe"), dir);
        assert_eq!(args, vec!["-NoExit", "-WorkingDirectory", r"C:\Work\demo"]);
        assert!(new_console);

        assert_eq!(normalize_windows_dir_arg(Path::new(r"C:\")), r"C:\");
        assert_eq!(
            normalize_windows_dir_arg(Path::new(r"C:\Work\demo\")),
            r"C:\Work\demo"
        );

        let (args, new_console) =
            build_windows_launch_spec(None, Path::new(r"C:\Custom\my-terminal.exe"), dir);
        assert!(args.is_empty());
        assert!(!new_console);
    }

    #[test]
    fn rejects_empty_or_missing_custom_terminal_path() {
        let dir = std::env::temp_dir();
        let dir_str = dir.to_string_lossy();
        assert!(open_in_terminal_with(&dir_str, "custom", "   ").is_err());
        assert!(
            open_in_terminal_with(
                &dir_str,
                "custom",
                r"Z:\definitely_missing_velofiles_terminal\term.exe"
            )
            .is_err()
        );
        assert!(open_in_terminal_with(&dir_str, "definitely-unknown-terminal", "").is_err());
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn detects_builtin_windows_terminals() {
        let detected = list_terminals();
        assert!(
            detected.iter().any(|t| t.id == "cmd"),
            "cmd.exe should always be detected on Windows"
        );
        assert!(
            detected.iter().any(|t| t.id == "powershell"),
            "powershell.exe should be detected on Windows"
        );
        for item in &detected {
            assert!(
                is_runnable_file(Path::new(&item.path)),
                "detected terminal {} path {} should exist",
                item.id,
                item.path
            );
            assert!(
                item.icon_uri
                    .as_deref()
                    .is_some_and(|u| u.starts_with("data:image/png;base64,")),
                "detected terminal {} ({}) should have an extracted PNG icon",
                item.id,
                item.path
            );
        }
    }
}
