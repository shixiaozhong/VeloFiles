//! Pairing checks for the signed outer archive and NSH's independently verified package.
use super::{
    APP_ID, MinimalManifest, rename_dir_with_retry, service, trust, validate_plugin_dir,
    validate_plugin_id,
};
use serde::Deserialize;
use std::{fs, path::Path};

include!("../../../sdk/verification/ui.rs");

fn reviewed(dir: &Path, id: &str, approval: &str) -> Result<MinimalManifest, String> {
    let (m, _) = validate_plugin_dir(dir)?;
    if m.id != id || m.ui.is_none() || trust::inspect(dir, &m, true)?.approval != approval {
        return Err("Plugin changed during UI activation".into());
    }
    Ok(m)
}

pub(super) fn read(root: &Path, id: &str, approval: &str) -> Result<Vec<u8>, String> {
    validate_plugin_id(id)?;
    let dir = root.join(id);
    let m = reviewed(&dir, id, approval)?;
    package(&dir, &m)
}

pub(super) fn discard_backup(root: &Path, id: &str) -> Result<(), String> {
    let backup = root.join(format!("._backup_{id}"));
    if backup.exists() {
        fs::remove_dir_all(backup).map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub(super) fn finish(
    root: &Path,
    id: &str,
    approval: &str,
    success: Option<bool>,
) -> Result<(), String> {
    validate_plugin_id(id)?;
    let dir = root.join(id);
    reviewed(&dir, id, approval)?;
    settle(root, id, success)
}

fn settle(root: &Path, id: &str, success: Option<bool>) -> Result<(), String> {
    let dir = root.join(id);
    if success == Some(true) {
        return discard_backup(root, id);
    }
    let backup = root.join(format!("._backup_{id}"));
    // None is startup recovery. Never delete a previously confirmed install.
    if success.is_none() && !backup.exists() {
        return Ok(());
    }
    service::stop_service(id);
    let scratch = tempfile::tempdir_in(root).map_err(|e| e.to_string())?;
    let rejected = scratch.path().join("rejected");
    rename_dir_with_retry(&dir, &rejected).map_err(|e| e.to_string())?;
    if backup.exists()
        && let Err(err) = rename_dir_with_retry(&backup, &dir)
    {
        rename_dir_with_retry(&rejected, &dir).map_err(|e| e.to_string())?;
        return Err(err.to_string());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn activation_and_recovery_preserve_only_the_correct_release() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path();
        let id = "official.demo";
        let current = root.join(id);
        let backup = root.join("._backup_official.demo");
        for outcome in [Some(false), None, Some(true)] {
            fs::create_dir(&current).unwrap();
            fs::create_dir(&backup).unwrap();
            fs::write(current.join("version"), "new").unwrap();
            fs::write(backup.join("version"), "old").unwrap();
            settle(root, id, outcome).unwrap();
            let version = if outcome == Some(true) { "new" } else { "old" };
            assert_eq!(
                fs::read_to_string(current.join("version")).unwrap(),
                version
            );
            assert!(!backup.exists());
            settle(root, id, None).unwrap();
            assert!(current.exists());
            settle(root, id, Some(false)).unwrap();
            assert!(!current.exists());
        }
    }

    #[test]
    fn native_extensions_use_api_instead_of_application_versions() {
        let mut v = json!({"id":"official.sample","name":"Sample","version":"1.0.0",
            "entry":"worker.exe","runtime":"sidecar","sandbox":"metadata-v1",
            "minAppVersion":"999.0.0"});
        let check = |v: &serde_json::Value| validate(&serde_json::from_value(v.clone()).unwrap());
        check(&v).unwrap();
        v["extensionApi"] = json!("1.0");
        check(&v).unwrap();
        v["extensionApi"] = json!("2.0");
        assert!(check(&v).is_err());
        v["extensionApi"] = json!("");
        assert!(check(&v).is_err());
    }

    #[test]
    fn require_matching_ui_and_no_native_access_for_ui_only() {
        let mut manifest = json!({"id":"official.demo","name":"Demo","version":"1.0.0",
            "runtime":"nsh-extension","entry":"ui.nshpkg",
            "ui":{"runtime":"nsh-extension","entry":"ui.nshpkg","api":"1.0","build":3}});
        let m = serde_json::from_value(manifest.clone()).unwrap();
        validate(&m).unwrap();
        use nsh_package::{
            ApiVersion, App, Contents, Extension, SecretKey, TrustStore, build, certify,
        };
        let root = SecretKey::generate().unwrap();
        let leaf = SecretKey::generate().unwrap();
        let app = App {
            id: format!("{APP_ID}.official.demo"),
            name: "Demo".into(),
            version: "1.0.0".into(),
            build: 3,
        };
        let cert = certify(
            &root,
            &leaf.public(),
            std::slice::from_ref(&app.id),
            0,
            4_102_444_800,
        );
        let incompatible = Contents::new(app.clone(), "export default function activate() {}")
            .extension(Extension::new(APP_ID, ApiVersion::new(2, 0)));
        let incompatible_bytes = build(&incompatible, &leaf, &cert).unwrap();
        let contents = Contents::new(app, "export default function activate() {}")
            .extension(Extension::new(APP_ID, ApiVersion::new(1, 0)));
        let bytes = build(&contents, &leaf, &cert).unwrap();
        let mut trust = TrustStore::new();
        assert!(verify_ui(&bytes, &m, &trust).is_err());
        trust.add_root(root.public());
        verify_ui(&bytes, &m, &trust).unwrap();
        assert!(verify_ui(&incompatible_bytes, &m, &trust).is_err());
        let mut previous = manifest.clone();
        previous["ui"]["api"] = json!("2.0");
        let previous: MinimalManifest = serde_json::from_value(previous).unwrap();
        assert!(requires_update(&previous));
        assert!(verify_ui(&bytes, &previous, &trust).is_err());
        assert!(verify_ui(&bytes[..16], &m, &trust).is_err());
        manifest["ui"]["build"] = json!(4);
        assert!(
            verify_ui(
                &bytes,
                &serde_json::from_value(manifest.clone()).unwrap(),
                &trust
            )
            .is_err()
        );
        manifest["permissions"] = json!(["fs:read"]);
        assert!(validate(&serde_json::from_value(manifest).unwrap()).is_err());
    }
}
