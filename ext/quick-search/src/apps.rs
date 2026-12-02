//! Installed application and system-utility scanner for the Launcher.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use crate::pinyin_util::{pinyin_full, pinyin_initials};

/// Compact indexed application entry ready for fast fuzzy + pinyin search.
#[derive(Debug, Clone)]
pub struct AppRecord {
    pub name: Box<str>,
    pub name_lower: Box<str>,
    pub keywords_lower: Box<str>,
    pub pinyin_init: Option<Box<str>>,
    pub pinyin_all: Option<Box<str>>,
    pub path: Box<str>,
    pub subtitle: Box<str>,
    pub extension: Box<str>,
    pub priority: i32,
}

/// Scans Start Menu programs, Desktop shortcuts, and curated Windows system tools.
pub fn scan_applications() -> Vec<AppRecord> {
    let mut apps = Vec::with_capacity(256);
    let mut seen_names: HashSet<String> = HashSet::new();

    // 1. Start Menu shortcuts (highest signal, official app titles)
    for (root, subtitle, priority) in start_menu_roots() {
        if root.exists() {
            collect_shortcuts(&root, subtitle, priority, 0, &mut seen_names, &mut apps);
        }
    }

    // 2. Curated Windows system utilities (always available & searchable by EN + CN aliases)
    for (name, target, keywords, subtitle) in builtin_system_tools() {
        let key = name.to_ascii_lowercase();
        if seen_names.insert(key) {
            apps.push(make_app_record(
                name,
                target,
                subtitle,
                keywords,
                if target.ends_with(".exe") { "exe" } else { "" },
                18,
            ));
        }
    }

    apps
}

/// Launches an application, `.lnk` shortcut, `.url`, or shell URI (`ms-settings:`) without flashing a console.
pub fn launch_app(target: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use std::process::Command;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        Command::new("cmd")
            .args(["/C", "start", "", target])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Failed to launch “{target}”: {e}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        Err(format!("App launching is not configured on this OS for “{target}”"))
    }
}

fn make_app_record(
    name: &str,
    path: &str,
    subtitle: &str,
    keywords: &str,
    extension: &str,
    priority: i32,
) -> AppRecord {
    let combined_for_pinyin = if keywords.is_empty() {
        name.to_owned()
    } else {
        format!("{name} {keywords}")
    };
    AppRecord {
        name: name.into(),
        name_lower: name.to_lowercase().into_boxed_str(),
        keywords_lower: keywords.to_lowercase().into_boxed_str(),
        pinyin_init: pinyin_initials(&combined_for_pinyin),
        pinyin_all: pinyin_full(&combined_for_pinyin),
        path: path.into(),
        subtitle: subtitle.into(),
        extension: extension.into(),
        priority,
    }
}

fn start_menu_roots() -> Vec<(PathBuf, &'static str, i32)> {
    let mut roots = Vec::new();
    if let Ok(program_data) = std::env::var("ProgramData") {
        roots.push((
            PathBuf::from(program_data).join(r"Microsoft\Windows\Start Menu\Programs"),
            "Start Menu",
            30,
        ));
    }
    if let Ok(app_data) = std::env::var("APPDATA") {
        roots.push((
            PathBuf::from(app_data).join(r"Microsoft\Windows\Start Menu\Programs"),
            "Start Menu",
            32,
        ));
    }
    if let Ok(profile) = std::env::var("USERPROFILE") {
        roots.push((PathBuf::from(profile).join("Desktop"), "Desktop App", 22));
    }
    if let Ok(public) = std::env::var("PUBLIC") {
        roots.push((PathBuf::from(public).join("Desktop"), "Desktop App", 20));
    }
    roots
}

fn is_noise_shortcut(name_lower: &str) -> bool {
    name_lower.starts_with("uninstall")
        || name_lower.contains("uninstall ")
        || name_lower.starts_with("卸载")
        || name_lower.contains("readme")
        || name_lower.contains("license")
        || name_lower.contains("release notes")
        || name_lower.contains("help")
        || name_lower.contains("documentation")
        || name_lower.contains("website")
        || name_lower.contains("manual")
}

fn is_obscure_windows_applet(parent_hint: &str, depth: u32) -> bool {
    let p = parent_hint.to_ascii_lowercase();
    depth >= 2
        || p.contains("accessibility")
        || p.contains("administrative tools")
        || p.contains("maintenance")
        || p.contains("windows ease of access")
        || p.contains("system tools")
        || p.contains("windows accessories")
        || p.ends_with(" tools")
        || p == "vc"
}

fn collect_shortcuts(
    dir: &Path,
    subtitle: &str,
    priority: i32,
    depth: u32,
    seen: &mut HashSet<String>,
    out: &mut Vec<AppRecord>,
) {
    if depth > 4 {
        return;
    }
    let Ok(rd) = fs::read_dir(dir) else {
        return;
    };
    for entry in rd.flatten() {
        let path = entry.path();
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_dir() {
            collect_shortcuts(&path, subtitle, priority, depth + 1, seen, out);
            continue;
        }
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_default();
        if !matches!(ext.as_str(), "lnk" | "url" | "appref-ms" | "exe") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let trimmed = stem.trim();
        if trimmed.is_empty() {
            continue;
        }
        let lower = trimmed.to_lowercase();
        let parent_hint = path
            .parent()
            .and_then(|p| p.file_name())
            .and_then(|n| n.to_str())
            .filter(|n| !n.eq_ignore_ascii_case("Programs") && !n.eq_ignore_ascii_case("Desktop"))
            .unwrap_or("");
        let adj_priority = if is_noise_shortcut(&lower) {
            priority - 50
        } else if is_obscure_windows_applet(parent_hint, depth) {
            priority - 22
        } else {
            priority + 15
        };
        if !seen.insert(lower) {
            continue;
        }
        let full_path = path.to_string_lossy().into_owned();
        let display_sub = if parent_hint.is_empty() {
            subtitle.to_owned()
        } else {
            format!("{subtitle} · {parent_hint}")
        };
        out.push(make_app_record(
            trimmed,
            &full_path,
            &display_sub,
            parent_hint,
            &ext,
            adj_priority,
        ));
    }
}

fn builtin_system_tools() -> &'static [(&'static str, &'static str, &'static str, &'static str)] {
    &[
        ("Windows Terminal", "wt.exe", "wt terminal shell console 终端", "System Tool"),
        ("Command Prompt", "cmd.exe", "cmd dos console 命令行", "System Tool"),
        ("PowerShell", "powershell.exe", "ps pwsh shell 终端", "System Tool"),
        ("Notepad", "notepad.exe", "txt editor 记事本", "System Tool"),
        ("Calculator", "calc.exe", "calc math 计算器", "System Tool"),
        ("Task Manager", "taskmgr.exe", "taskmgr process cpu 任务管理器", "System Tool"),
        ("Control Panel", "control.exe", "control settings 控制面板", "System Tool"),
        ("Windows Settings", "ms-settings:", "settings system 系统设置", "System Tool"),
        ("Registry Editor", "regedit.exe", "regedit registry 注册表", "System Tool"),
        ("Paint", "mspaint.exe", "mspaint draw 画图", "System Tool"),
        ("Snipping Tool", "snippingtool.exe", "screenshot snip 截图", "System Tool"),
        ("Device Manager", "devmgmt.msc", "devmgmt hardware 设备管理器", "System Tool"),
        ("Services", "services.msc", "services daemon 服务", "System Tool"),
        ("Resource Monitor", "resmon.exe", "resmon perf 资源监视器", "System Tool"),
        ("Disk Management", "diskmgmt.msc", "diskmgmt partition 磁盘管理", "System Tool"),
        ("File Explorer (Windows)", "explorer.exe", "explorer 资源管理器", "System Tool"),
    ]
}
