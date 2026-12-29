use serde_json::Value;
use std::{env, fs, path::PathBuf};

fn main() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
    let app = root.join("nsh.json");
    println!("cargo:rerun-if-changed={}", app.display());
    let app: Value = serde_json::from_slice(&fs::read(app).unwrap()).unwrap();
    println!(
        "cargo:rustc-env=VELOFILES_APP_ID={}",
        app["id"].as_str().unwrap()
    );
    let config = root.join("plugin-registry.json");
    println!("cargo:rerun-if-changed={}", config.display());
    let api = app["extensions"]["api"]
        .as_str()
        .expect("Missing extension API");
    let schema = "../../sdk/manifest.schema.json";
    println!("cargo:rerun-if-changed={schema}");
    let schema: serde_json::Value =
        serde_json::from_slice(&std::fs::read(schema).unwrap()).unwrap();
    assert_eq!(
        schema["$defs"]["ExtensionApi"]["enum"],
        serde_json::json!([api])
    );
    println!("cargo:rustc-env=VELOFILES_EXTENSION_API={api}");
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

    // Only the local packager writes this index. Never scan plugin source in the host.
    let dev = root.join(".nsh/plugins/catalog.dev.json");
    if env::var("PROFILE").as_deref() == Ok("debug") {
        println!("cargo:rerun-if-changed={}", dev.display());
        if dev.is_file()
            && let Ok(bytes) = fs::read(&dev)
            && serde_json::from_slice::<Vec<Value>>(&bytes).is_ok()
        {
            fs::write(&out, bytes).unwrap();
            return;
        }
    }
    fs::write(out, "[]").unwrap();
}
