//! Compile the same catalog for the app and the release packager. Never read built
//! binaries here: sizes and digests belong to the verified release artifacts.
use serde_json::{Value, json};
use std::{collections::BTreeSet, env, fs, path::PathBuf};

fn main() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
    let plugins = root.join("plugins");
    let app = root.join("nsh.json");
    println!("cargo:rerun-if-changed={}", app.display());
    println!("cargo:rerun-if-changed={}", plugins.display());
    let app: Value = serde_json::from_slice(&fs::read(app).unwrap()).unwrap();
    let version = app["version"].as_str().unwrap();
    semver::Version::parse(version).expect("Invalid VeloFiles version");
    println!("cargo:rustc-env=VELOFILES_APP_VERSION={version}");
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
        for platform in ["windows-x64", "windows-arm64"] {
            let asset = format!("{id}-{platform}.vfplugin");
            item["packages"][platform] = json!({
                "assetName":asset,
                "url":format!("https://github.com/shixiaozhong/VeloFiles/releases/download/v{version}/{asset}")
            });
        }
        catalog.push(item);
    }
    assert!(!catalog.is_empty());
    catalog.sort_by_key(|p| p["id"].as_str().unwrap().to_owned());
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    fs::write(
        out.join("catalog.json"),
        serde_json::to_vec(&catalog).unwrap(),
    )
    .unwrap();
}
