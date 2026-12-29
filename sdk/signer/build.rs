fn main() {
    let path = "../../nsh.json";
    println!("cargo:rerun-if-changed={path}");
    let app: serde_json::Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    println!(
        "cargo:rustc-env=VELOFILES_APP_ID={}",
        app["id"].as_str().unwrap()
    );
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
}
