//! Official plugin signing and verification. Never pass a seed on the command line.
use base64::{Engine, engine::general_purpose::STANDARD};
use ed25519_dalek::{Signer, SigningKey};
use std::{env, fs, io, path::PathBuf};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = env::args_os().skip(1);
    let first = args.next().ok_or("Missing command or staging directory")?;
    if first == "--catalog" {
        let plugins = PathBuf::from(args.next().ok_or("Expected plugin sources")?);
        let repository = args.next().ok_or("Expected registry repository")?;
        source_catalog(plugins, &repository.to_string_lossy(), args.next());
        return Ok(());
    }
    if first == "--verify" {
        let archive = PathBuf::from(args.next().ok_or("Missing archive")?);
        let manifest = fs::read_to_string(args.next().ok_or("Missing source manifest")?)?;
        plugin_verifier::verify_official_archive(&archive, &manifest)?;
        return Ok(());
    }
    let public_only = first == "--public-key";
    let stdin = public_only || first == "--stdin";
    let mut seed = String::new();
    if stdin {
        io::stdin().read_line(&mut seed)?;
    } else {
        let path = PathBuf::from(
            env::var_os("VELOFILES_PLUGIN_KEY_FILE").ok_or("Missing VELOFILES_PLUGIN_KEY_FILE")?,
        )
        .canonicalize()?;
        if path.starts_with(PathBuf::from(&first).canonicalize()?) {
            return Err("Signing key inside staging directory".into());
        }
        seed = fs::read_to_string(path)?;
    }
    let bytes: [u8; 32] = STANDARD
        .decode(seed.trim())
        .map_err(|_| "Invalid signing seed encoding")?
        .try_into()
        .map_err(|_| "Expected a 32-byte Ed25519 seed")?;
    let key = SigningKey::from_bytes(&bytes);
    let public = STANDARD.encode(key.verifying_key().to_bytes());
    if public_only {
        println!("{public}");
        return Ok(());
    }
    let dir = PathBuf::from(if stdin {
        args.next().ok_or("Missing staging directory")?
    } else {
        first
    })
    .canonicalize()?;
    if !dir.join("plugin.json").is_file() || dir.join(".vf-approved").exists() {
        return Err("Expected a clean plugin staging directory".into());
    }
    plugin_verifier::validate_staging(&dir)?;
    let signature = key.sign(&plugin_verifier::signing_payload(&dir)?);
    let envelope =
        serde_json::json!({"key":public, "signature":STANDARD.encode(signature.to_bytes())});
    fs::write(dir.join("plugin.sig"), serde_json::to_vec(&envelope)?)?;
    Ok(())
}

fn source_catalog(plugins: PathBuf, repo: &str, selected: Option<std::ffi::OsString>) {
    use serde_json::{Value, json};
    use std::collections::BTreeSet;
    let mut catalog = Vec::new();
    for dir in fs::read_dir(&plugins).unwrap() {
        let dir = dir.unwrap();
        if selected
            .as_ref()
            .is_some_and(|name| dir.file_name() != *name)
        {
            continue;
        }
        let dir = dir.path();
        let file = dir.join("plugin.json");
        if !file.is_file() {
            continue;
        }
        let mut item: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        let id = format!("official.{}", dir.file_name().unwrap().to_str().unwrap());
        assert_eq!(item["id"], id, "{}", file.display());
        assert!(
            matches!(item["runtime"].as_str(), Some("sidecar" | "nsh-extension")),
            "{id}"
        );
        assert_eq!(item["official"], true, "{id}");
        if let Some(beta) = item.get("beta") {
            assert!(beta.is_boolean(), "{id}: beta must be a boolean");
        }
        semver::Version::parse(item["version"].as_str().unwrap_or(""))
            .unwrap_or_else(|err| panic!("{id}: invalid version: {err}"));
        let api = env!("VELOFILES_EXTENSION_API");
        assert!(
            item.get("minAppVersion").is_none(),
            "{id}: declare the extension API instead"
        );
        let declared = item
            .get("ui")
            .map_or(&item["extensionApi"], |ui| &ui["api"]);
        assert_eq!(declared, api, "{id}: unsupported extension API");
        if let Some(native) = item.get("extensionApi") {
            assert_eq!(native, api, "{id}: unsupported extension API");
        }
        for field in ["name", "version", "entry", "category", "sandbox"] {
            if field == "sandbox" && item["runtime"] == "nsh-extension" {
                continue;
            }
            assert!(
                item[field].as_str().is_some_and(|v| !v.is_empty()),
                "{id}: missing {field}"
            );
        }
        let fields = item.as_object_mut().unwrap();
        let contributions = fields.remove("contributes").unwrap_or(Value::Null);
        fields.remove("entry");
        let previewers = contributions["previewers"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_default();
        let mut seen = BTreeSet::new();
        let extensions: Vec<_> = previewers
            .iter()
            .flat_map(|p| p["extensions"].as_array().into_iter().flatten())
            .filter_map(Value::as_str)
            .filter(|ext| seen.insert(*ext))
            .collect();
        item["extensions"] = json!(extensions);
        item["previewersCount"] = json!(previewers.len());
        item["actionsCount"] = json!(contributions["actions"].as_array().map_or(0, Vec::len));
        let tag = format!(
            "plugin-{}-v{}",
            &id["official.".len()..],
            item["version"].as_str().unwrap()
        );
        for platform in ["windows-x64", "windows-arm64"] {
            let asset = format!("{id}-{platform}.vfplugin");
            item["packages"][platform] = json!({
                "assetName":asset,
                "url":format!("https://github.com/{repo}/releases/download/{tag}/{asset}")
            });
        }
        catalog.push(item);
    }
    assert!(!catalog.is_empty());
    catalog.sort_by_key(|p| p["id"].as_str().unwrap().to_owned());
    println!("{}", serde_json::to_string(&catalog).unwrap());
}
