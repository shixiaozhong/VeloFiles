use std::fs;
use std::path::PathBuf;

fn extract_json_string_field(raw: &str, key: &str) -> Option<String> {
    let needle = format!("\"{key}\"");
    let idx = raw.find(&needle)?;
    let after_key = &raw[idx + needle.len()..];
    let colon = after_key.find(':')?;
    let after_colon = after_key[colon + 1..].trim_start();
    let rest = after_colon.strip_prefix('"')?;
    let end = rest.find('"')?;
    let val = rest[..end].trim();
    (!val.is_empty()).then(|| val.to_owned())
}

fn main() {
    let manifest_dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap_or_default());
    let app_manifest = manifest_dir.join("..").join("..").join("nsh.json");
    println!("cargo:rerun-if-changed={}", app_manifest.display());

    let version = fs::read_to_string(&app_manifest)
        .ok()
        .and_then(|raw| extract_json_string_field(&raw, "version"))
        .unwrap_or_else(|| env!("CARGO_PKG_VERSION").to_owned());

    println!("cargo:rustc-env=VELOFILES_APP_VERSION={version}");
}
