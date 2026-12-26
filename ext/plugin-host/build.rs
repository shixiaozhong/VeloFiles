//! App releases embed the published index. Development and the standalone plugin
//! packager use source manifests, including changes that have not shipped yet.
use serde_json::{Value, json};
use std::{collections::BTreeSet, env, fs, path::PathBuf};

fn main() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
    let plugins = root.join("plugins");
    let app = root.join("nsh.json");
    println!("cargo:rerun-if-changed={}", app.display());
    let app: Value = serde_json::from_slice(&fs::read(app).unwrap()).unwrap();
    let version = app["version"].as_str().unwrap();
    semver::Version::parse(version).expect("Invalid VeloFiles version");
    println!("cargo:rustc-env=VELOFILES_APP_VERSION={version}");
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("catalog.json");
    println!("cargo:rerun-if-env-changed=VELOFILES_PLUGIN_REGISTRY");
    if let Some(snapshot) = env::var_os("VELOFILES_PLUGIN_REGISTRY") {
        let snapshot = PathBuf::from(snapshot);
        println!("cargo:rerun-if-changed={}", snapshot.display());
        let registry: Value =
            serde_json::from_slice(&fs::read(snapshot).expect("Missing release plugin index"))
                .expect("Invalid release plugin index");
        assert_eq!(registry["schemaVersion"], 1, "Unsupported plugin index");
        let entries = registry["plugins"].as_array().expect("Missing plugin list");
        assert!(!entries.is_empty(), "Empty release plugin index");
        for item in entries {
            for platform in ["windows-x64", "windows-arm64"] {
                let package = &item["packages"][platform];
                let digest = package["sha256"].as_str().unwrap_or_default();
                assert!(
                    digest.len() == 64 && digest.bytes().all(|b| b.is_ascii_hexdigit()),
                    "Missing or invalid {platform} digest for {}",
                    item["id"]
                );
            }
        }
        // Keep history so the client can apply the same compatibility rules as online.
        fs::write(out, serde_json::to_vec(entries).unwrap()).unwrap();
        return;
    }

    println!("cargo:rerun-if-changed={}", plugins.display());
    let mut catalog = Vec::new();
    for dir in fs::read_dir(&plugins).unwrap() {
        let dir = dir.unwrap().path();
        let file = dir.join("plugin.json");
        if !file.is_file() {
            continue;
        }
        println!("cargo:rerun-if-changed={}", file.display());
        let mut item: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        let id = format!("official.{}", dir.file_name().unwrap().to_str().unwrap());
        assert_eq!(item["id"], id, "{}", file.display());
        assert_eq!(item["runtime"], "sidecar", "{id}");
        assert_eq!(item["official"], true, "{id}");
        if let Some(beta) = item.get("beta") {
            assert!(beta.is_boolean(), "{id}: beta must be a boolean");
        }
        for field in ["version", "minAppVersion"] {
            if let Some(value) = item.get(field) {
                semver::Version::parse(value.as_str().unwrap_or(""))
                    .unwrap_or_else(|err| panic!("{id}: invalid {field}: {err}"));
            }
        }
        for field in ["name", "version", "entry", "category", "sandbox"] {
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
                "url":format!("https://github.com/shixiaozhong/VeloFiles/releases/download/{tag}/{asset}")
            });
        }
        catalog.push(item);
    }
    assert!(!catalog.is_empty());
    catalog.sort_by_key(|p| p["id"].as_str().unwrap().to_owned());
    fs::write(out, serde_json::to_vec(&catalog).unwrap()).unwrap();
}
