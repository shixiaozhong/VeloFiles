const MAX_PLUGIN_ARCHIVE_BYTES: u64 = 128 * 1024 * 1024;
const MAX_PLUGIN_FILES: usize = 512;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MinimalManifest {
    pub id: String,
    pub name: String,
    pub version: String,
    extension_api: Option<String>,
    pub runtime: String,
    ui: Option<extension::UiPackage>,
    pub entry: String,
    #[serde(default)]
    permissions: Vec<String>,
    sandbox: Option<String>,
    #[serde(default)]
    capabilities: Vec<String>,
    worker_protocol: Option<String>,
    #[serde(default)]
    contributes: serde_json::Value,
}

pub(crate) fn validate_plugin_id(id: &str) -> Result<(), String> {
    let trimmed = id.trim();
    if trimmed.is_empty() || trimmed.len() > 80 {
        return Err("Plugin ID must be 1–80 characters.".to_owned());
    }
    if trimmed != id || trimmed.contains("..") || trimmed.ends_with('.') {
        return Err(format!("Invalid plugin ID “{id}”."));
    }
    let mut chars = trimmed.chars();
    let Some(first) = chars.next() else {
        return Err("Plugin ID cannot be empty.".to_owned());
    };
    if !first.is_ascii_alphanumeric() {
        return Err(format!(
            "Plugin ID “{id}” must start with an ASCII letter or digit."
        ));
    }
    if !chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_')) {
        return Err(format!(
            "Plugin ID “{id}” may only contain letters, digits, '.', '-', and '_'."
        ));
    }
    Ok(())
}

fn is_windows_reserved_name(segment: &str) -> bool {
    let stem = segment.split('.').next().unwrap_or(segment).trim_end_matches(' ');
    matches!(
        stem.to_ascii_uppercase().as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

fn validate_safe_relative_path(path: &Path) -> Result<(), String> {
    for comp in path.components() {
        let Component::Normal(seg) = comp else {
            return Err("Plugin archive contains an unsafe relative path.".to_owned());
        };
        let Some(name) = seg.to_str() else {
            return Err("Plugin archive contains an invalid UTF-8 path.".to_owned());
        };
        if name.contains(':') || is_windows_reserved_name(name) {
            return Err("Plugin archive contains a disallowed Windows path segment.".to_owned());
        }
    }
    Ok(())
}

/// Validates a relative file path inside a plugin folder, rejecting `..` or root prefixes.
pub(crate) fn validate_relative_subpath(rel: &str) -> Result<PathBuf, String> {
    let trimmed = rel.trim();
    if trimmed.is_empty() {
        return Err("Plugin entry path cannot be empty.".to_owned());
    }
    let normalized = trimmed.replace('\\', "/");
    let p = Path::new(&normalized);
    let mut clean = PathBuf::new();
    for comp in p.components() {
        match comp {
            Component::Normal(seg) => {
                let Some(name) = seg.to_str() else {
                    return Err(format!("Plugin entry path “{rel}” is not valid UTF-8."));
                };
                if name.contains(':') || is_windows_reserved_name(name) {
                    return Err(format!(
                        "Plugin entry path “{rel}” contains a disallowed segment."
                    ));
                }
                clean.push(seg);
            }
            Component::CurDir => {}
            _ => {
                return Err(format!(
                    "Plugin entry path “{rel}” must stay within the plugin folder."
                ));
            }
        }
    }
    if clean.as_os_str().is_empty() {
        return Err("Plugin entry path cannot be empty.".to_owned());
    }
    Ok(clean)
}

fn plugin_version(version: &str) -> Result<Version, String> {
    Version::parse(version).map_err(|e| format!("Invalid plugin version: {e}"))
}

fn validate_plugin_dir(dir: &Path) -> Result<(MinimalManifest, String), String> {
    let manifest_path = dir.join("plugin.json");
    if !manifest_path.is_file() {
        return Err("Plugin package does not contain a root plugin.json file.".to_owned());
    }
    let raw = fs::read_to_string(&manifest_path)
        .map_err(|e| format!("Could not read plugin.json: {e}"))?;
    let parsed: MinimalManifest =
        serde_json::from_str(&raw).map_err(|e| format!("Invalid plugin.json: {e}"))?;

    validate_plugin_id(&parsed.id)?;
    if parsed.name.trim().is_empty() {
        return Err("plugin.json `name` cannot be empty.".to_owned());
    }
    if parsed.version.trim().is_empty() {
        return Err("plugin.json `version` cannot be empty.".to_owned());
    }
    extension::validate(&parsed)?;
    if !matches!(
        parsed.runtime.as_str(),
        "script" | "sidecar" | "nsh-extension"
    ) {
        return Err("Unsupported plugin runtime".into());
    }
    if parsed.sandbox.is_some() || parsed.runtime == "nsh-extension" {
        plugin_version(&parsed.version)?;
    }
    if !extension::requires_update(&parsed) {
        policy::validate(&parsed, &raw)?;
    }
    let rel_entry = validate_relative_subpath(&parsed.entry)?;
    let entry_path = dir.join(&rel_entry);
    if !entry_path.is_file() {
        return Err(format!(
            "Plugin entry file “{}” was not found inside the plugin package.",
            parsed.entry
        ));
    }

    #[cfg(unix)]
    if parsed.runtime == "sidecar" {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = fs::metadata(&entry_path) {
            let mut perms = meta.permissions();
            perms.set_mode(perms.mode() | 0o755);
            let _ = fs::set_permissions(&entry_path, perms);
        }
    }

    Ok((parsed, raw))
}

fn compute_file_sha256_hex(path: &Path) -> Result<String, String> {
    let file =
        fs::File::open(path).map_err(|e| format!("Could not open “{}”: {e}", path.display()))?;
    compute_sha256_hex(file).map_err(|e| format!("Failed reading “{}”: {e}", path.display()))
}

fn compute_sha256_hex(mut reader: impl Read) -> std::io::Result<String> {
    let mut hasher = Sha256::new();
    std::io::copy(&mut reader, &mut hasher)?;
    Ok(format!("{:x}", hasher.finalize()))
}

fn unpack_archive(archive: impl Read + Seek, staging: &Path) -> Result<PathBuf, String> {
    let mut zip = zip::ZipArchive::new(archive)
        .map_err(|e| format!("Invalid .vfplugin / .zip archive: {e}"))?;

    if zip.len() > MAX_PLUGIN_FILES {
        return Err(format!(
            "Plugin archive contains too many entries (max {MAX_PLUGIN_FILES})."
        ));
    }

    let mut total_bytes = 0u64;
    for i in 0..zip.len() {
        let mut entry = zip
            .by_index(i)
            .map_err(|e| format!("Archive read error: {e}"))?;
        let Some(enclosed) = entry.enclosed_name().map(|p| p.to_path_buf()) else {
            return Err("Plugin archive contains an unsafe relative path.".to_owned());
        };
        validate_safe_relative_path(&enclosed)?;
        let out_path = staging.join(&enclosed);
        if entry.is_dir() {
            fs::create_dir_all(&out_path)
                .map_err(|e| format!("Could not create folder during extraction: {e}"))?;
        } else {
            if total_bytes.saturating_add(entry.size()) > MAX_PLUGIN_ARCHIVE_BYTES {
                return Err(
                    "Plugin archive exceeds maximum allowed uncompressed size (128 MB).".to_owned(),
                );
            }
            if let Some(parent) = out_path.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("Could not create parent folder: {e}"))?;
            }
            let mut out_file = fs::File::create(&out_path)
                .map_err(|e| format!("Could not write extracted file: {e}"))?;
            let remaining = MAX_PLUGIN_ARCHIVE_BYTES.saturating_sub(total_bytes);
            let copied = std::io::copy(&mut entry.by_ref().take(remaining + 1), &mut out_file)
                .map_err(|e| format!("Extraction write failed: {e}"))?;
            total_bytes = total_bytes.saturating_add(copied);
            if total_bytes > MAX_PLUGIN_ARCHIVE_BYTES {
                return Err(
                    "Plugin archive exceeds maximum allowed uncompressed size (128 MB).".to_owned(),
                );
            }
        }
    }

    // Support both flat archives (`plugin.json` at root) and single-folder archives (`my-plugin/plugin.json`).
    let content_root = if staging.join("plugin.json").is_file() {
        staging.to_path_buf()
    } else {
        let subdirs: Vec<PathBuf> = fs::read_dir(staging)
            .ok()
            .into_iter()
            .flatten()
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.is_dir())
            .collect();
        if subdirs.len() == 1 && subdirs[0].join("plugin.json").is_file() {
            subdirs[0].clone()
        } else {
            staging.to_path_buf()
        }
    };

    Ok(content_root)
}
fn validate_release(dir: &Path) -> Result<(MinimalManifest, String, trust::Identity), String> {
    let (minimal, manifest_json) = validate_plugin_dir(dir)?;
    if extension::requires_update(&minimal) {
        return Err("Plugin requires an update for this extension API".into());
    }
    let identity = trust::inspect(dir, &minimal, false)?;
    if minimal.runtime != "nsh-extension"
        && (minimal.runtime != "sidecar" || minimal.sandbox.is_none())
    {
        return Err("An updated AppContainer plugin is required".into());
    }
    if minimal.ui.is_some() {
        extension::package(dir, &minimal)?;
    }

    Ok((minimal, manifest_json, identity))
}
