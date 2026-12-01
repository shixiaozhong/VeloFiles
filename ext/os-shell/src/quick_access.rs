use nsh_core::prelude::*;

/// A folder pinned in the OS file manager's Quick Access list.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct PinnedFolder {
    /// Display name reported by the OS shell.
    pub label: String,
    /// Absolute filesystem directory path.
    pub path: String,
}

/// Parses tab-separated `label\tpath` lines into deduplicated [`PinnedFolder`] entries.
pub fn parse_quick_access_output(raw: &str) -> Vec<PinnedFolder> {
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Some((label, path)) = trimmed.split_once('\t') else {
            continue;
        };
        let label = label.trim();
        let path = path.trim();
        if label.is_empty() || path.is_empty() {
            continue;
        }
        let key = path.trim_end_matches(['\\', '/']).to_ascii_lowercase();
        if seen.insert(key) {
            out.push(PinnedFolder {
                label: label.to_owned(),
                path: path.to_owned(),
            });
        }
    }
    out
}

/// Returns the last-modified Unix timestamp (ms) of Windows Explorer's Quick Access
/// Jump List file (`f01b4d95cf55d32a.automaticDestinations-ms`), or `0.0` if unavailable.
pub fn quick_access_file_mtime_ms() -> f64 {
    #[cfg(windows)]
    {
        use std::path::PathBuf;
        use std::time::UNIX_EPOCH;

        let Ok(appdata) = std::env::var("APPDATA") else {
            return 0.0;
        };
        let path = PathBuf::from(appdata)
            .join("Microsoft")
            .join("Windows")
            .join("Recent")
            .join("AutomaticDestinations")
            .join("f01b4d95cf55d32a.automaticDestinations-ms");

        std::fs::metadata(path)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as f64)
            .unwrap_or(0.0)
    }

    #[cfg(not(windows))]
    {
        0.0
    }
}

/// Reads pinned filesystem folders from Windows File Explorer's Quick Access namespace.
///
/// Returns an empty list on non-Windows platforms.
pub fn read_windows_quick_access() -> Result<Vec<PinnedFolder>, String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use std::process::Command;

        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let script = r#"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$shell = New-Object -ComObject Shell.Application
$ns = $shell.Namespace('shell:::{679f85cb-0220-4080-b29b-5540cc05aab6}')
if ($null -ne $ns) {
  foreach ($item in $ns.Items()) {
    $p = $item.Path
    if ($p -and (Test-Path -LiteralPath $p -PathType Container)) {
      Write-Output ($item.Name + "`t" + $p)
    }
  }
}
"#;
        let output = Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|e| format!("Could not query Windows Quick Access: {e}"))?;

        if !output.status.success() {
            let err = String::from_utf8_lossy(&output.stderr);
            return Err(format!("Quick Access query failed: {}", err.trim()));
        }

        let stdout = String::from_utf8_lossy(&output.stdout);
        Ok(parse_quick_access_output(&stdout))
    }

    #[cfg(not(windows))]
    {
        Ok(Vec::new())
    }
}
