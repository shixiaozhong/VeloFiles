#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct UiPackage {
    runtime: String,
    entry: String,
    api: String,
    build: u32,
}

const API: &str = env!("VELOFILES_EXTENSION_API");

// Retired protocols are inventory-only. Never install or run their code.
pub(super) fn requires_update(m: &MinimalManifest) -> bool {
    m.ui.as_ref().is_some_and(|ui| ui.api != API)
        || (m.runtime == "sidecar"
            && m.ui.is_none()
            && m.extension_api.is_none()
            && m.sandbox.as_deref() == Some("repository-status-v1")
            && m.permissions == ["fs:read", "git:status"])
}

pub(super) fn validate(m: &MinimalManifest) -> Result<(), String> {
    // Historical native-only manifests predate API declarations and use v1 protocols.
    let declared = m.extension_api.as_deref().or_else(|| {
        (m.ui.is_none() && m.runtime == "sidecar" && m.sandbox.is_some()).then_some("1.0")
    });
    if declared.is_some_and(|api| api != API) {
        return Err(format!("Unsupported plugin extension API (expected {API})"));
    }
    if m.runtime == "nsh-extension"
        && (m.ui.is_none()
            || m.entry != "ui.nshpkg"
            || m.sandbox.is_some()
            || !m.permissions.is_empty()
            || m.worker_protocol.is_some()
            || ["actions", "previewers", "virtualFolders"]
                .iter()
                .any(|k| m.contributes.get(k).is_some()))
        {
            return Err("A UI-only plugin cannot declare native contributions".into());
        }
    if let Some(ui) = &m.ui
        && (!matches!(m.runtime.as_str(), "nsh-extension" | "sidecar")
            || ui.runtime != "nsh-extension"
            || ui.entry != "ui.nshpkg"
            || (ui.api != API && ui.api != "2.0")
            || ui.build == 0
            || (m.runtime == "sidecar" && m.entry.eq_ignore_ascii_case(&ui.entry)))
        {
            return Err("Invalid NSH extension descriptor".into());
        }
    Ok(())
}

fn verify_ui(
    bytes: &[u8],
    m: &MinimalManifest,
    trust: &nsh_package::TrustStore,
) -> Result<(), String> {
    let ui = m.ui.as_ref().ok_or("Missing UI descriptor")?;
    // Verify before swapping directories. The engine separately checks runtime
    // capabilities, revocations and the persistent rollback floor on activation.
    let package = trust.verify(bytes, "").map_err(|e| e.to_string())?;
    let extension = package.extension.ok_or("Expected an NSH extension")?;
    if ui.api != API
        || package.app.id != format!("{APP_ID}.{}", m.id)
        || package.app.version != m.version
        || package.app.build != u64::from(ui.build)
        || extension.host != APP_ID
        || extension.api.to_string() != API
    {
        return Err("Extension does not match this plugin release".into());
    }
    Ok(())
}

pub(super) fn package(dir: &Path, m: &MinimalManifest) -> Result<Vec<u8>, String> {
    let file = dir.join("ui.nshpkg");
    if fs::metadata(&file).map_err(|e| e.to_string())?.len() > 16 * 1024 * 1024 {
        return Err("UI package exceeds 16 MiB".into());
    }
    let bytes = fs::read(file).map_err(|e| e.to_string())?;
    let app: serde_json::Value =
        serde_json::from_str(include_str!("../../nsh.json")).map_err(|e| e.to_string())?;
    let mut roots = nsh_package::TrustStore::new();
    for root in app["extensions"]["roots"]
        .as_array()
        .ok_or("Missing extension roots")?
    {
        roots.add_root(
            nsh_package::PublicKey::from_base64(root.as_str().ok_or("Invalid extension root")?)
                .map_err(|e| e.to_string())?,
        );
    }
    verify_ui(&bytes, m, &roots)?;
    Ok(bytes)
}
