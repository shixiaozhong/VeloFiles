//! Publisher identities come exclusively from the app's pinned allowlist.
use super::{MinimalManifest, compute_file_sha256_hex};
use base64::{Engine, engine::general_purpose::STANDARD};
use ed25519_dalek::{Signature, VerifyingKey};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fs, path::Path};

pub const RECEIPT: &str = ".vf-approved";
const SIGNATURE: &str = "plugin.sig";

// A migration hint never grants an identity. A broken signature or a mismatched
// approval (including a signed install stripped of its signature) is not legacy.
pub fn is_unsigned_official(dir: &Path, id: &str) -> bool {
    if !id.starts_with("official.")
        || !matches!(fs::symlink_metadata(dir.join(SIGNATURE)), Err(e) if e.kind() == std::io::ErrorKind::NotFound)
    {
        return false;
    }
    let Ok(data) = payload(dir) else { return false };
    match fs::read_to_string(dir.join(RECEIPT)) {
        Ok(receipt) => receipt == format!("{:x}", Sha256::digest(data)),
        Err(e) => e.kind() == std::io::ErrorKind::NotFound,
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    key: String,
    signature: String,
}

fn inventory(root: &Path, dir: &Path, files: &mut BTreeMap<String, String>) -> Result<(), String> {
    for item in fs::read_dir(dir).map_err(|e| e.to_string())? {
        let path = item.map_err(|e| e.to_string())?.path();
        let name = path
            .strip_prefix(root)
            .unwrap()
            .to_str()
            .ok_or("Invalid plugin filename")?
            .replace('\\', "/");
        let meta = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes() & 0x400 != 0 {
                return Err("Plugin reparse points are not permitted".into());
            }
        }
        if meta.is_dir() {
            inventory(root, &path, files)?;
        } else if !meta.is_file() {
            return Err("Unsupported plugin file".into());
        } else if name != SIGNATURE && name != RECEIPT {
            if name.contains(':')
                || name.eq_ignore_ascii_case(SIGNATURE)
                || name.eq_ignore_ascii_case(RECEIPT)
            {
                return Err("Invalid plugin metadata path".into());
            }
            let hash = compute_file_sha256_hex(&path)?;
            if files.insert(name, hash).is_some() || files.len() > super::MAX_PLUGIN_FILES {
                return Err("Invalid plugin inventory".into());
            }
        }
    }
    Ok(())
}

/// Serialization is deterministic across the packager and installer.
pub fn payload(dir: &Path) -> Result<Vec<u8>, String> {
    let mut files = BTreeMap::new();
    inventory(dir, dir, &mut files)?;
    serde_json::to_vec(&("VeloFiles.plugin.v1", files)).map_err(|e| e.to_string())
}

pub struct Identity {
    pub publisher: String,
    pub official: bool,
    pub approval: String,
}

fn authenticate(dir: &Path, id: &str, keys: &[String]) -> Result<Identity, String> {
    if !id.starts_with("official.") {
        return Err("Only official VeloFiles plugins are supported".into());
    }
    let sig = dir.join(SIGNATURE);
    if !sig.is_file() {
        return Err("An official plugin signature is required".into());
    }
    if fs::metadata(&sig).map_err(|e| e.to_string())?.len() > 4096 {
        return Err("Invalid plugin signature".into());
    }
    let envelope: Envelope = serde_json::from_slice(&fs::read(sig).map_err(|e| e.to_string())?)
        .map_err(|_| "Malformed plugin signature")?;
    let trusted = keys
        .iter()
        .find(|key| **key == envelope.key)
        .ok_or("Untrusted signing key or plugin namespace")?;
    let bytes: [u8; 32] = STANDARD
        .decode(trusted)
        .map_err(|_| "Invalid pinned key")?
        .try_into()
        .map_err(|_| "Invalid key length")?;
    let key = VerifyingKey::from_bytes(&bytes).map_err(|_| "Invalid public key")?;
    let signature = Signature::from_slice(
        &STANDARD
            .decode(envelope.signature)
            .map_err(|_| "Invalid signature")?,
    )
    .map_err(|_| "Invalid signature length")?;
    let data = payload(dir)?;
    key.verify_strict(&data, &signature)
        .map_err(|_| "Plugin signature verification failed")?;
    let mut digest = Sha256::new();
    digest.update(&data);
    digest.update(trusted.as_bytes());
    Ok(Identity {
        publisher: "VeloFiles".into(),
        official: true,
        approval: format!("{:x}", digest.finalize()),
    })
}

pub fn inspect(
    dir: &Path,
    manifest: &MinimalManifest,
    installed: bool,
) -> Result<Identity, String> {
    let keys: Vec<String> =
        serde_json::from_str(include_str!("../official-keys.json")).map_err(|e| e.to_string())?;
    let identity = authenticate(dir, &manifest.id, &keys)?;
    let receipt = dir.join(RECEIPT);
    if receipt.try_exists().map_err(|e| e.to_string())? {
        if !installed
            || fs::read_to_string(receipt).map_err(|e| e.to_string())? != identity.approval
        {
            return Err("Plugin contents changed since approval. Reinstall the plugin.".into());
        }
    }
    Ok(identity)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    #[test]
    fn official_identity_requires_a_pinned_signature() {
        let dir = crate::make_staging_dir(&std::env::temp_dir()).unwrap();
        let raw = r#"{"id":"official.test","name":"Test","version":"1","runtime":"script","entry":"main.js","official":true}"#;
        fs::write(dir.join("plugin.json"), raw).unwrap();
        fs::write(dir.join("main.js"), "ok").unwrap();
        let (manifest, _) = crate::validate_plugin_dir(&dir).unwrap();
        assert!(inspect(&dir, &manifest, false).is_err());
        assert!(inspect(&dir, &manifest, true).is_err());

        let key = SigningKey::from_bytes(&[23; 32]);
        let public = STANDARD.encode(key.verifying_key().to_bytes());
        let sig = key.sign(&payload(&dir).unwrap());
        let envelope = serde_json::json!({
            "key": public,
            "signature": STANDARD.encode(sig.to_bytes()),
        });
        fs::write(dir.join(SIGNATURE), envelope.to_string()).unwrap();
        assert!(inspect(&dir, &manifest, false).is_err());
        let pins = ["old-key".to_string(), public];
        let identity = authenticate(&dir, &manifest.id, &pins).unwrap();
        assert!(identity.official);
        assert_eq!(identity.publisher, "VeloFiles");
        assert!(authenticate(&dir, "local.test", &pins).is_err());
        fs::write(dir.join("plugin.json"), "{}").unwrap();
        assert!(authenticate(&dir, &manifest.id, &pins).is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn signature_binds_namespace_manifest_entry_and_extra_files() {
        let dir = std::env::temp_dir().join(format!("vf-trust-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("plugin.json"), "{}").unwrap();
        fs::write(dir.join("main.js"), "ok").unwrap();
        let key = SigningKey::from_bytes(&[42; 32]);
        let public = STANDARD.encode(key.verifying_key().to_bytes());
        let signature = key.sign(&payload(&dir).unwrap());
        fs::write(
            dir.join(SIGNATURE),
            serde_json::json!({"key":public, "signature":STANDARD.encode(signature.to_bytes())})
                .to_string(),
        )
        .unwrap();
        let publishers = [public];
        assert!(authenticate(&dir, "demo.test", &publishers).is_err());
        assert!(authenticate(&dir, "official.test", &[]).is_err());
        assert!(authenticate(&dir, "official.test", &publishers).is_ok());
        fs::write(dir.join("extra.dll"), "new").unwrap();
        assert!(authenticate(&dir, "official.test", &publishers).is_err());
        fs::remove_file(dir.join("extra.dll")).unwrap();
        fs::write(dir.join("main.js"), "changed").unwrap();
        assert!(authenticate(&dir, "official.test", &publishers).is_err());
        fs::remove_file(dir.join(SIGNATURE)).unwrap();
        assert!(authenticate(&dir, "official.test", &publishers).is_err());
        assert!(authenticate(&dir, "local.test", &publishers).is_err());
        fs::remove_dir_all(dir).unwrap();
    }
}
