//! Plugin management and sidecar action host nshm crate (`plugin-host`).
//!
//! Handles signed official plugin installation, manifest validation, directory sandboxing,
//! uninstall, and external sidecar execution.

use std::fs;
use std::io::{Cursor, Read, Seek};
#[cfg(test)]
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use nsh_core::prelude::*;
use semver::Version;
use serde::Deserialize;
use sha2::{Digest, Sha256};

mod trust;
mod files;
pub use trust::payload as signing_payload;
#[cfg(any(windows, test))]
mod metadata;
mod service;

pub const BUNDLED_CATALOG: &str = include_str!(concat!(env!("OUT_DIR"), "/catalog.json"));

const APP_ID: &str = "io.github.shixiaozhong.velofiles";
const MAX_PLUGIN_ARCHIVE_BYTES: u64 = 128 * 1024 * 1024;
const MAX_PLUGIN_FILES: usize = 512;

/// Metadata and disk location of an installed VeloFiles plugin.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct InstalledPluginRecord {
    /// Unique plugin identifier from `plugin.json` (e.g. `"official.model3d-preview"`).
    pub id: String,
    /// Absolute path to the installed plugin folder on disk.
    pub install_dir: String,
    /// Raw UTF-8 contents of `plugin.json`.
    pub manifest_json: String,
    pub publisher: String,
    pub verified_official: bool,
    pub approval: String,
}

#[derive(Default, JsObject)]
pub struct PluginInventory {
    pub installed: Vec<InstalledPluginRecord>,
    pub legacy_official_ids: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MinimalManifest {
    pub id: String,
    pub name: String,
    pub version: String,
    min_app_version: Option<String>,
    pub runtime: String,
    pub entry: String,
    #[serde(default)]
    permissions: Vec<String>,
    sandbox: Option<String>,
    worker_protocol: Option<String>,
    #[serde(default)]
    contributes: serde_json::Value,
}

fn dir_override() -> &'static Mutex<Option<PathBuf>> {
    static OVERRIDE: OnceLock<Mutex<Option<PathBuf>>> = OnceLock::new();
    OVERRIDE.get_or_init(|| Mutex::new(None))
}

fn default_plugins_root() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        if let Some(appdata) = std::env::var_os("APPDATA") {
            return PathBuf::from(appdata).join(APP_ID).join("plugins");
        }
    }
    #[cfg(target_os = "macos")]
    {
        if let Some(home) = std::env::var_os("HOME") {
            return PathBuf::from(home)
                .join("Library")
                .join("Application Support")
                .join(APP_ID)
                .join("plugins");
        }
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if let Some(xdg) = std::env::var_os("XDG_DATA_HOME") {
            return PathBuf::from(xdg).join(APP_ID).join("plugins");
        }
        if let Some(home) = std::env::var_os("HOME") {
            return PathBuf::from(home)
                .join(".local")
                .join("share")
                .join(APP_ID)
                .join("plugins");
        }
    }
    std::env::temp_dir().join(APP_ID).join("plugins")
}

pub(crate) fn resolve_plugins_root() -> PathBuf {
    if let Ok(guard) = dir_override().lock() {
        if let Some(custom) = guard.as_ref() {
            return custom.clone();
        }
    }
    default_plugins_root()
}

/// Validates that `id` is a safe plugin identifier (`[A-Za-z0-9][A-Za-z0-9._-]{0,79}`, no `..`).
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
            Component::Normal(seg) => clean.push(seg),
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

fn compatible_version(version: &str, minimum: Option<&str>) -> Result<Version, String> {
    let version = Version::parse(version).map_err(|e| format!("Invalid plugin version: {e}"))?;
    if let Some(required) = minimum {
        let minimum = Version::parse(required).map_err(|e| format!("Invalid minAppVersion: {e}"))?;
        let current = Version::parse(env!("VELOFILES_APP_VERSION")).unwrap();
        if current.cmp_precedence(&minimum).is_lt() {
            return Err(format!("Plugin requires VeloFiles {minimum} or later."));
        }
    }
    Ok(version)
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
    if !matches!(parsed.runtime.as_str(), "script" | "sidecar") {
        return Err(format!(
            "Unsupported plugin runtime “{}” (expected \"script\" or \"sidecar\").",
            parsed.runtime
        ));
    }
    if parsed.permissions.len() > 24
        || parsed.permissions.iter().any(|p| {
            !matches!(
                p.as_str(),
                "fs:read"
                    | "fs:write"
                    | "fs:delete"
                    | "fs:read-selected"
                    | "git:status"
                    | "shell:exec"
                    | "clipboard:read"
                    | "clipboard:write"
            )
        })
    {
        return Err("Unsupported plugin permission".into());
    }
    if let Some(policy) = &parsed.sandbox {
        compatible_version(&parsed.version, parsed.min_app_version.as_deref())?;
        if matches!(policy.as_str(), "transform-v1" | "preview-v1")
            && parsed.worker_protocol.as_deref() != Some("framed-v1")
        {
            return Err("Expected a framed AppContainer worker".into());
        }
        let required: &[&str] = match policy.as_str() {
            "preview-v1" | "directory-query-v1" => &["fs:read"],
            "transform-v1" | "directory-plan-v1" => &["fs:read", "fs:write"],
            "repository-status-v1" => &["fs:read", "git:status"],
            _ => &[],
        };
        if !required.is_empty() {
            if parsed.runtime != "sidecar"
                || parsed.permissions.len() != required.len()
                || required
                    .iter()
                    .any(|p| !parsed.permissions.iter().any(|s| s == p))
            {
                return Err("Unexpected sandbox permissions".into());
            }
        } else if policy == "metadata-v1" {
            if parsed.runtime != "sidecar"
                || parsed
                    .permissions
                    .iter()
                    .any(|p| !matches!(p.as_str(), "fs:read" | "fs:write" | "clipboard:write"))
            {
                return Err("Invalid metadata sandbox policy".into());
            }
        } else if policy != "selected-files-v1"
            || parsed.runtime != "sidecar"
            || !parsed.permissions.iter().any(|p| p == "fs:read-selected")
            || parsed.permissions.iter().any(|p| {
                !matches!(
                    p.as_str(),
                    "fs:read-selected" | "clipboard:read" | "clipboard:write"
                )
            })
        {
            return Err("Invalid read-only sandbox policy".into());
        }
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

fn make_staging_dir(root: &Path) -> Result<PathBuf, String> {
    fs::create_dir_all(root)
        .map_err(|e| format!("Could not create plugins directory “{}”: {e}", root.display()))?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let staging = root.join(format!("._staging_{stamp}_{}", std::process::id()));
    if staging.exists() {
        let _ = fs::remove_dir_all(&staging);
    }
    fs::create_dir_all(&staging)
        .map_err(|e| format!("Could not create staging directory: {e}"))?;
    Ok(staging)
}

fn rename_dir_with_retry(src: &Path, dst: &Path) -> std::io::Result<()> {
    const DELAYS_MS: &[u64] = &[15, 35, 75, 150, 250];
    let mut last_err = None;
    for attempt in 0..=DELAYS_MS.len() {
        match fs::rename(src, dst) {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied && attempt < DELAYS_MS.len() => {
                last_err = Some(e);
                std::thread::sleep(std::time::Duration::from_millis(DELAYS_MS[attempt]));
            }
            Err(e) => return Err(e),
        }
    }
    Err(last_err.unwrap_or_else(|| std::io::Error::new(std::io::ErrorKind::PermissionDenied, "rename failed")))
}

fn commit_staged_plugin(staging_content_dir: &Path, plugins_root: &Path, approval: Option<&str>) -> Result<InstalledPluginRecord, String> {
    let (minimal, manifest_json) = validate_plugin_dir(staging_content_dir)?;
    let identity = trust::inspect(staging_content_dir, &minimal, false)?;
    if minimal.runtime != "sidecar" || minimal.sandbox.is_none() {
        return Err("An updated AppContainer plugin is required".into());
    }
    let final_dir = plugins_root.join(&minimal.id);
    // Only a verified installed release can block replacement. Legacy migrations
    // (including same-version upgrades) still go through permission review.
    if let Ok((old, _)) = validate_plugin_dir(&final_dir)
        && old.id == minimal.id
        && old.sandbox.is_some()
        && PluginHost::compare_versions(old.version.clone(), minimal.version.clone()) == Some(1)
        && trust::inspect(&final_dir, &old, true).is_ok()
    {
        return Err(format!("A newer version of {} is already installed.", minimal.id));
    }
    let record = InstalledPluginRecord {
        id: minimal.id.clone(), install_dir: final_dir.to_string_lossy().into_owned(), manifest_json,
        publisher: identity.publisher, verified_official: identity.official, approval: identity.approval,
    };
    let Some(approved) = approval else { return Ok(record); };
    if approved != record.approval {
        return Err("Plugin changed after permission review".into());
    }
    fs::write(staging_content_dir.join(trust::RECEIPT), &record.approval).map_err(|e| e.to_string())?;
    service::stop_service(&minimal.id);
    let backup_dir = plugins_root.join(format!("._backup_{}", minimal.id));
    if backup_dir.exists() {
        let _ = fs::remove_dir_all(&backup_dir);
    }
    if final_dir.exists() {
        rename_dir_with_retry(&final_dir, &backup_dir).map_err(|e| {
            format!(
                "Could not replace existing plugin “{}” (is it currently running?): {e}",
                minimal.id
            )
        })?;
    }
    if let Err(e) = rename_dir_with_retry(staging_content_dir, &final_dir) {
        if backup_dir.exists() {
            let _ = rename_dir_with_retry(&backup_dir, &final_dir);
        }
        return Err(format!("Could not finalize plugin installation: {e}"));
    }
    if backup_dir.exists() {
        let _ = fs::remove_dir_all(&backup_dir);
    }
    Ok(record)
}

fn install_archive_impl(
    archive_path: &Path,
    expected_sha256: Option<&str>,
    approval: Option<&str>,
) -> Result<InstalledPluginRecord, String> {
    install_archive_in(&resolve_plugins_root(), archive_path, expected_sha256, approval)
}

/// Release tooling uses the same extraction and validation as an install preview.
pub fn verify_official_archive(archive: &Path, expected_manifest: &str) -> Result<(), String> {
    let scratch = make_staging_dir(&std::env::temp_dir())?;
    let preview = install_archive_in(&scratch, archive, None, None);
    let _ = fs::remove_dir(&scratch);
    let record = preview?;
    if !record.verified_official || record.manifest_json != expected_manifest {
        return Err("Expected an officially signed package matching the source plugin.json".into());
    }
    Ok(())
}

fn install_archive_in(
    plugins_root: &Path,
    archive_path: &Path,
    expected_sha256: Option<&str>,
    approval: Option<&str>,
) -> Result<InstalledPluginRecord, String> {
    if !archive_path.is_file() {
        return Err(format!(
            "Plugin package “{}” does not exist.",
            archive_path.display()
        ));
    }
    let file = fs::File::open(archive_path)
        .map_err(|e| format!("Could not open plugin archive: {e}"))?;
    install_archive_reader(plugins_root, file, expected_sha256, approval)
}

fn install_archive_reader(
    plugins_root: &Path,
    mut archive: impl Read + Seek,
    expected_sha256: Option<&str>,
    approval: Option<&str>,
) -> Result<InstalledPluginRecord, String> {
    if let Some(expected) = expected_sha256.map(str::trim).filter(|s| !s.is_empty()) {
        let actual = compute_sha256_hex(&mut archive)
            .map_err(|e| format!("Could not read plugin archive: {e}"))?;
        if !actual.eq_ignore_ascii_case(expected) {
            return Err(format!(
                "Plugin package SHA-256 mismatch (expected {expected}, got {actual})."
            ));
        }
        archive.rewind().map_err(|e| format!("Could not rewind plugin archive: {e}"))?;
    }

    let mut zip =
        zip::ZipArchive::new(archive).map_err(|e| format!("Invalid .vfplugin / .zip archive: {e}"))?;

    if zip.len() > MAX_PLUGIN_FILES {
        return Err(format!(
            "Plugin archive contains too many entries (max {MAX_PLUGIN_FILES})."
        ));
    }

    let staging = make_staging_dir(plugins_root)?;
    let extract_res = (|| -> Result<InstalledPluginRecord, String> {
        let mut total_bytes = 0u64;
        for i in 0..zip.len() {
            let mut entry = zip
                .by_index(i)
                .map_err(|e| format!("Archive read error: {e}"))?;
            let Some(enclosed) = entry.enclosed_name().map(|p| p.to_path_buf()) else {
                return Err("Plugin archive contains an unsafe relative path.".to_owned());
            };
            let out_path = staging.join(&enclosed);
            if entry.is_dir() {
                fs::create_dir_all(&out_path)
                    .map_err(|e| format!("Could not create folder during extraction: {e}"))?;
            } else {
                total_bytes = total_bytes.saturating_add(entry.size());
                if total_bytes > MAX_PLUGIN_ARCHIVE_BYTES {
                    return Err("Plugin archive exceeds maximum allowed uncompressed size (128 MB).".to_owned());
                }
                if let Some(parent) = out_path.parent() {
                    fs::create_dir_all(parent)
                        .map_err(|e| format!("Could not create parent folder: {e}"))?;
                }
                let mut out_file = fs::File::create(&out_path)
                    .map_err(|e| format!("Could not write extracted file: {e}"))?;
                std::io::copy(&mut entry, &mut out_file)
                    .map_err(|e| format!("Extraction write failed: {e}"))?;
            }
        }

        // Support both flat archives (`plugin.json` at root) and single-folder archives (`my-plugin/plugin.json`).
        let content_root = if staging.join("plugin.json").is_file() {
            staging.clone()
        } else {
            let subdirs: Vec<PathBuf> = fs::read_dir(&staging)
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
                staging.clone()
            }
        };

        commit_staged_plugin(&content_root, plugins_root, approval)
    })();

    if staging.exists() {
        let _ = fs::remove_dir_all(&staging);
    }
    extract_res
}

fn scan_plugins_impl() -> Vec<InstalledPluginRecord> {
    scan_inventory(&resolve_plugins_root()).installed
}

fn scan_inventory(root: &Path) -> PluginInventory {
    let mut inventory = PluginInventory::default();
    let Ok(entries) = fs::read_dir(root) else {
        return inventory;
    };
    for item in entries.flatten() {
        let dir_name = item.file_name();
        let name_str = dir_name.to_string_lossy();
        if name_str.starts_with('.') {
            continue;
        }
        let path = item.path();
        if !item.file_type().is_ok_and(|kind| kind.is_dir()) {
            continue;
        }
        if let Ok((minimal, manifest_json)) = validate_plugin_dir(&path) {
            if minimal.id == name_str.as_ref() {
                if trust::is_unsigned_official(&path, &minimal.id) {
                    inventory.legacy_official_ids.push(minimal.id);
                    continue;
                }
                let Ok(identity) = trust::inspect(&path, &minimal, true) else { continue; };
                // Scripts and unsandboxed packages are migration hints only. Never expose their entry or contributions.
                if minimal.runtime == "script" || minimal.sandbox.is_none() {
                    inventory.legacy_official_ids.push(minimal.id);
                    continue;
                }
                inventory.installed.push(InstalledPluginRecord {
                    id: minimal.id,
                    publisher: identity.publisher, verified_official: identity.official, approval: identity.approval,
                    install_dir: path.to_string_lossy().into_owned(),
                    manifest_json,
                });
            }
        }
    }
    inventory.installed.sort_by(|a, b| a.id.cmp(&b.id));
    inventory.legacy_official_ids.sort();
    inventory
}

fn checked_entry(plugin_id: &str, entry_rel: &str) -> Result<(PathBuf, MinimalManifest), String> {
    checked_entry_in(&resolve_plugins_root(), plugin_id, entry_rel)
}

fn checked_entry_in(
    plugins_root: &Path,
    plugin_id: &str,
    entry_rel: &str,
) -> Result<(PathBuf, MinimalManifest), String> {
    validate_plugin_id(plugin_id)?;
    let rel = validate_relative_subpath(entry_rel)?;
    let plugin_dir = plugins_root.join(plugin_id);
    if !plugin_dir.is_dir() {
        return Err(format!("Plugin “{plugin_id}” is not installed."));
    }
    let (manifest, _) = validate_plugin_dir(&plugin_dir)?;
    if manifest.id != plugin_id || manifest.entry != entry_rel {
        return Err("Plugin entry differs from its manifest".into());
    }
    if manifest.runtime != "sidecar" {
        return Err("Legacy script plugins cannot run".into());
    }
    trust::inspect(&plugin_dir, &manifest, true)?;
    if manifest.sandbox.is_none(){
        return Err("Legacy plugins cannot run outside AppContainer".into());
    }
    let full = plugin_dir.join(rel);
    if !full.is_file() {
        return Err(format!(
            "Entry “{entry_rel}” was not found in plugin “{plugin_id}”."
        ));
    }
    Ok((full, manifest))
}

#[cfg(windows)]
fn selected_action(id: &str, exe: &Path, request: &str, timeout: Duration) -> Result<Vec<u8>, String> {
    let mut value: serde_json::Value = serde_json::from_str(request).map_err(|e| e.to_string())?;
    let entries = value["entries"].as_array().ok_or("Missing file selection")?;
    if entries.len() > 1024 { return Err("Too many selected files".into()); }
    let mut files = Vec::new();
    let mut indices = Vec::new();
    for (i, entry) in entries.iter().enumerate() {
        if entry["isDir"].as_bool() == Some(true) { continue; }
        let path = Path::new(entry["path"].as_str().ok_or("Missing selected path")?);
        if !path.is_absolute() || !path.is_file() { return Err("Expected a selected file".into()); }
        let file = fs::File::open(path).map_err(|e| e.to_string())?;
        if !file.metadata().is_ok_and(|m| m.is_file()) { return Err("Expected a regular file".into()); }
        files.push(file);
        indices.push(i);
    }
    plugin_process::run_selected(id, exe, files, timeout, |handles| {
        for (i, handle) in indices.into_iter().zip(handles) {
            value["entries"][i]["path"] = serde_json::Value::String(format!("handle-{handle}"));
        }
        value["paths"] = serde_json::json!([]);
        value["currentDir"] = serde_json::Value::Null;
        value.to_string().into_bytes()
    })
}

/// Keep preview execution behind the same signed-entry check as actions and services.
pub fn run_preview_sidecar(
    plugin_id: &str,
    entry_rel: &str,
    target: &str,
    input: Vec<u8>,
    timeout_ms: u32,
) -> Result<Vec<u8>, String> {
    let (exe, manifest) = checked_entry(plugin_id, entry_rel)?;
    if manifest.sandbox.as_deref() != Some("preview-v1") {
        return Err("Expected a sandboxed preview plugin".into());
    }
    let timeout = Duration::from_millis(timeout_ms.clamp(500, 60_000) as u64);
    files::preview(plugin_id, &exe, Path::new(target), &input, timeout)
}

fn run_sidecar_action_impl(
    plugin_id: &str,
    entry_rel: &str,
    request_json: &str,
    timeout_ms: u32,
) -> Result<String, String> {
    let (exe_path, manifest) = checked_entry(plugin_id, entry_rel)?;
    let timeout = Duration::from_millis(timeout_ms.clamp(500, 120_000) as u64);
    let output = match manifest.sandbox.as_deref() {
        #[cfg(windows)]
        Some("metadata-v1") => {
            let data = metadata::request(&manifest, request_json)?;
            plugin_process::run_selected(plugin_id, &exe_path, Vec::new(), timeout, |_| data)?
        }
        #[cfg(windows)]
        Some("selected-files-v1") => selected_action(plugin_id, &exe_path, request_json, timeout)?,
        Some("transform-v1") => files::transform(&manifest, &exe_path, request_json, timeout)?,
        _ => return Err("Unsupported sandbox action".into()),
    };
    String::from_utf8(output).map_err(|e| e.to_string())
}

/// Exports the `plugin-host` native module to TSX.
#[native_module("plugin-host")]
fn native(registry: &mut Registry) {
    registry.module::<PluginHost>();
}

/// Host manager for official VeloFiles plugins.
#[module]
pub struct PluginHost;

#[module]
impl PluginHost {
    /// SemVer precedence without build metadata. Invalid versions are incomparable.
    pub fn compare_versions(left: String, right: String) -> Option<i32> {
        let a = Version::parse(&left).ok()?;
        let b = Version::parse(&right).ok()?;
        Some(a.cmp_precedence(&b) as i32)
    }

    /// Published plugin history for releases, or source manifests for development.
    pub fn bundled_catalog() -> String {
        BUNDLED_CATALOG.to_owned()
    }

    /// Returns the active directory where installed plugins are stored.
    pub fn plugins_dir() -> String {
        resolve_plugins_root().to_string_lossy().into_owned()
    }

    /// Overrides the plugins root directory (pass `null` to restore the OS default).
    /// Used by headless E2E tests so test installations never modify user AppData.
    pub fn set_plugins_dir_override(dir: Option<String>) {
        service::stop_all_services();
        if let Ok(mut guard) = dir_override().lock() {
            *guard = dir
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty())
                .map(PathBuf::from);
        }
    }

    /// Returns the normalized platform-architecture key (e.g. `"windows-x64"`, `"windows-arm64"`).
    pub fn platform_arch_key() -> String {
        let os = match std::env::consts::OS {
            "windows" => "windows",
            "macos" => "macos",
            "linux" => "linux",
            other => other,
        };
        let arch = match std::env::consts::ARCH {
            "x86_64" => "x64",
            "aarch64" => "arm64",
            other => other,
        };
        format!("{os}-{arch}")
    }

    /// Checks whether a locally built `.vfplugin` package exists under `.nsh/plugins/<asset_name>`
    /// (convenient for offline development and automated E2E tests).
    pub fn find_local_plugin_asset(asset_name: String) -> Option<String> {
        let trimmed = asset_name.trim();
        if trimmed.is_empty() || trimmed.contains('/') || trimmed.contains('\\') || trimmed.contains("..") {
            return None;
        }
        let candidate = std::env::current_dir()
            .ok()?
            .join(".nsh")
            .join("plugins")
            .join(trimmed);
        if candidate.is_file() {
            Some(candidate.to_string_lossy().into_owned())
        } else {
            None
        }
    }

    /// One snapshot. Never expose manifests or entry points for blocked plugins.
    pub async fn scan_plugin_inventory() -> PluginInventory {
        #[cfg(not(target_arch = "wasm32"))]
        {
            blocking(|| scan_inventory(&resolve_plugins_root())).await.unwrap_or_default()
        }
        #[cfg(target_arch = "wasm32")]
        {
            scan_inventory(&resolve_plugins_root())
        }
    }

    /// Scans the plugins directory off the UI thread and returns all valid installed plugins.
    pub async fn scan_plugins() -> Vec<InstalledPluginRecord> {
        #[cfg(not(target_arch = "wasm32"))]
        {
            blocking(scan_plugins_impl).await.unwrap_or_default()
        }
        #[cfg(target_arch = "wasm32")]
        {
            scan_plugins_impl()
        }
    }

    /// Without approval, inspect a staged archive without installing it. Pass the returned
    /// approval digest after review to revalidate the contents and commit installation.
    pub async fn install_plugin_archive(
        archive_path: String,
        expected_sha256: Option<String>,
        approval: Option<String>,
    ) -> Result<InstalledPluginRecord, String> {
        #[cfg(not(target_arch = "wasm32"))]
        {
            blocking(move || {
                install_archive_impl(Path::new(&archive_path), expected_sha256.as_deref(), approval.as_deref())
            })
            .await
            .map_err(|e| e.to_string())?
        }
        #[cfg(target_arch = "wasm32")]
        {
            install_archive_impl(Path::new(&archive_path), expected_sha256.as_deref(), approval.as_deref())
        }
    }

    /// Review or install a download without granting the UI write access to the plugin directory.
    pub async fn install_plugin_bytes(
        bytes: Vec<u8>,
        expected_sha256: Option<String>,
        approval: Option<String>,
    ) -> Result<InstalledPluginRecord, String> {
        let install = move || {
            install_archive_reader(
                &resolve_plugins_root(),
                Cursor::new(bytes),
                expected_sha256.as_deref(),
                approval.as_deref(),
            )
        };
        #[cfg(not(target_arch = "wasm32"))]
        {
            blocking(install).await.map_err(|e| e.to_string())?
        }
        #[cfg(target_arch = "wasm32")]
        {
            install()
        }
    }

    /// Removes an installed plugin directory by `plugin_id`.
    pub async fn uninstall_plugin(plugin_id: String) -> Result<(), String> {
        validate_plugin_id(&plugin_id)?;
        #[cfg(not(target_arch = "wasm32"))]
        {
            blocking(move || {
                service::stop_service(&plugin_id);
                let target = resolve_plugins_root().join(&plugin_id);
                if target.exists() {
                    fs::remove_dir_all(&target).map_err(|e| {
                        format!("Could not uninstall plugin “{plugin_id}”: {e}")
                    })?;
                }
                Ok(())
            })
            .await
            .map_err(|e| e.to_string())?
        }
        #[cfg(target_arch = "wasm32")]
        {
            let target = resolve_plugins_root().join(&plugin_id);
            if target.exists() {
                fs::remove_dir_all(&target)
                    .map_err(|e| format!("Could not uninstall plugin “{plugin_id}”: {e}"))?;
            }
            Ok(())
        }
    }

    /// Sends a single JSON-lines request to a persistent `"sidecar"` service plugin off the UI thread.
    pub async fn service_call_async(
        plugin_id: String,
        entry_rel: String,
        request_json: String,
    ) -> Result<String, String> {
        validate_plugin_id(&plugin_id)?;
        let slot = service::slot_for(&plugin_id);
        #[cfg(not(target_arch = "wasm32"))]
        {
            blocking(move || {
                slot.call_installed(&entry_rel, request_json)
            })
            .await
            .map_err(|e| e.to_string())?
        }
        #[cfg(target_arch = "wasm32")]
        {
            slot.call_installed(&entry_rel, request_json)
        }
    }

    /// Snapshot of plugin processes and session-level transport counters.
    pub async fn runtime_snapshot() -> Result<String, String> {
        #[cfg(not(target_arch = "wasm32"))]
        {
            blocking(|| serde_json::to_string(&plugin_process::monitor::snapshot()).map_err(|e| e.to_string()))
                .await.map_err(|e| e.to_string())?
        }
        #[cfg(target_arch = "wasm32")]
        Err("Plugin monitoring requires a desktop host".into())
    }

    /// Stops all workers and the persistent service for this plugin.
    pub fn stop_service(plugin_id: String) {
        service::stop_service(&plugin_id);
    }

    /// Stops all reusable plugin workers and services.
    pub fn stop_all_services() {
        service::stop_all_services();
    }

    /// Executes an installed `"sidecar"` plugin for a context-menu action and returns its JSON stdout.
    pub async fn run_sidecar_action(
        plugin_id: String,
        entry_rel: String,
        request_json: String,
        timeout_ms: u32,
    ) -> Result<String, String> {
        #[cfg(not(target_arch = "wasm32"))]
        {
            blocking(move || {
                run_sidecar_action_impl(&plugin_id, &entry_rel, &request_json, timeout_ms)
            })
            .await
            .map_err(|e| e.to_string())?
        }
        #[cfg(target_arch = "wasm32")]
        {
            run_sidecar_action_impl(&plugin_id, &entry_rel, &request_json, timeout_ms)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plugin_compatibility_checks_minimum_and_semver_precedence() {
        let current = env!("VELOFILES_APP_VERSION");
        assert!(compatible_version("1.2.3", Some(current)).is_ok());
        assert!(compatible_version("0.1.0", None).is_ok());
        assert!(compatible_version("1.2.3", Some("999.0.0")).is_err());
        assert!(compatible_version("1.2.3", Some("invalid")).is_err());
        assert!(compatible_version("1.2", None).is_err());
        for (left, right, expected) in [
            ("1.10.0", "1.9.0", Some(1)),
            ("1.0.0-beta.2", "1.0.0-beta.10", Some(-1)),
            ("1.0.0+build", "1.0.0", Some(0)),
            ("invalid", "1.0.0", None),
        ] {
            assert_eq!(PluginHost::compare_versions(left.into(), right.into()), expected);
        }
    }

    fn make_temp_dir(tag: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("vf_plugin_host_test_{tag}_{stamp}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn legacy_inventory_excludes_invalid_signatures_and_changed_approvals() {
        let root = make_temp_dir("legacy");
        let dir = root.join("official.batch-number");
        fs::create_dir(&dir).unwrap();
        fs::write(
            dir.join("plugin.json"),
            r#"{"id":"official.batch-number","name":"Legacy","version":"1","runtime":"script","entry":"index.js"}"#,
        ).unwrap();
        fs::write(dir.join("index.js"), "old").unwrap();
        let inventory = scan_inventory(&root);
        assert!(inventory.installed.is_empty());
        assert_eq!(inventory.legacy_official_ids, ["official.batch-number"]);
        assert!(commit_staged_plugin(&dir, &root, None).is_err());

        let digest = Sha256::digest(signing_payload(&dir).unwrap());
        fs::write(dir.join(trust::RECEIPT), format!("{digest:x}")).unwrap();
        assert_eq!(scan_inventory(&root).legacy_official_ids.len(), 1);
        fs::write(dir.join("plugin.sig"), "invalid").unwrap();
        assert!(scan_inventory(&root).legacy_official_ids.is_empty());
        fs::remove_file(dir.join("plugin.sig")).unwrap();
        fs::write(dir.join("index.js"), "changed").unwrap();
        assert!(scan_inventory(&root).legacy_official_ids.is_empty());
        assert!(scan_inventory(&root).installed.is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn validates_plugin_ids_and_blocks_traversal() {
        assert!(validate_plugin_id("official.model3d-preview").is_ok());
        assert!(validate_plugin_id("user.batch_rename_1").is_ok());
        assert!(validate_plugin_id("").is_err());
        assert!(validate_plugin_id("../evil").is_err());
        assert!(validate_plugin_id(".hidden").is_err());
        assert!(validate_plugin_id("bad/slash").is_err());

        assert!(validate_relative_subpath("index.js").is_ok());
        assert!(validate_relative_subpath("bin/tool.exe").is_ok());
        assert!(validate_relative_subpath("../outside.js").is_err());
        assert!(validate_relative_subpath("/abs/path.js").is_err());
    }

    #[test]
    fn ignores_copied_plugins_even_with_a_legacy_approval() {
        let root = make_temp_dir("unofficial");
        let dir = root.join("demo.hello");
        fs::create_dir(&dir).unwrap();
        fs::write(
            dir.join("plugin.json"),
            r#"{"id":"demo.hello","name":"Hello","version":"1","runtime":"script","entry":"index.js","official":true}"#,
        ).unwrap();
        fs::write(dir.join("index.js"), "exports.actions = {};").unwrap();
        let digest = Sha256::digest(signing_payload(&dir).unwrap());
        fs::write(dir.join(trust::RECEIPT), format!("{digest:x}")).unwrap();
        let inventory = scan_inventory(&root);
        assert!(inventory.installed.is_empty());
        assert!(inventory.legacy_official_ids.is_empty());
        assert!(checked_entry_in(&root, "demo.hello", "index.js").is_err());
        assert!(dir.join("index.js").is_file());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn rejects_unofficial_archives_even_with_matching_sha256() {
        let root = make_temp_dir("unsigned");
        let plugins_dir = root.join("plugins");
        let zip_path = root.join("demo.zip-plugin.vfplugin");
        {
            let file = fs::File::create(&zip_path).unwrap();
            let mut zw = zip::ZipWriter::new(file);
            let opts = zip::write::SimpleFileOptions::default();
            zw.start_file("nested/plugin.json", opts).unwrap();
            zw.write_all(
                br#"{"id":"demo.zipped","name":"Zipped","version":"1.2.0","runtime":"sidecar","entry":"main.exe"}"#,
            )
            .unwrap();
            zw.start_file("nested/main.exe", opts).unwrap();
            zw.write_all(b"// zipped plugin").unwrap();
            zw.finish().unwrap();
        }

        // Wrong SHA-256 must fail cleanly without installing
        assert!(install_archive_in(&plugins_dir, &zip_path, Some("0000000000000000"), None).is_err());

        let sha = compute_file_sha256_hex(&zip_path).unwrap();
        let bytes = fs::read(&zip_path).unwrap();
        let error = install_archive_reader(&plugins_dir, Cursor::new(&bytes), Some("wrong"), None).unwrap_err();
        assert!(error.contains("SHA-256 mismatch"), "{error}");
        for approval in [None, Some("legacy-approval")] {
            let error = install_archive_in(&plugins_dir, &zip_path, Some(&sha), approval).unwrap_err();
            assert!(error.contains("Only official"), "{error}");
            let error = install_archive_reader(&plugins_dir, Cursor::new(&bytes), Some(&sha), approval).unwrap_err();
            assert!(error.contains("Only official"), "{error}");
        }
        assert_eq!(fs::read_dir(&plugins_dir).unwrap().count(), 0);
        fs::remove_dir_all(root).unwrap();
    }
}
