//! Stateless JSON requests to a verified, compute-only AppContainer worker.
//! No file handles, network capabilities or implicit selection are forwarded.
use super::MinimalManifest;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

include!("../../../sdk/verification/methods.rs");

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    method: String,
    params: serde_json::Value,
}

fn encode(manifest: &MinimalManifest, raw: &str) -> Result<Vec<u8>, String> {
    if raw.len() > 1024 * 1024 {
        return Err("RPC input exceeds 1 MiB".into());
    }
    let request: Request = serde_json::from_str(raw).map_err(|e| e.to_string())?;
    if !manifest.allows("rpc-v1") || !methods(manifest)?.contains(request.method.as_str()) {
        return Err("Undeclared RPC method".into());
    }
    serde_json::to_vec(&request).map_err(|e| e.to_string())
}

#[cfg(windows)]
pub(super) fn invoke(id: &str, entry: &str, raw: &str, ms: u32) -> Result<String, String> {
    let (exe, manifest) = super::checked_entry(id, entry)?;
    let data = encode(&manifest, raw)?;
    let timeout = std::time::Duration::from_millis(ms.clamp(100, 30_000) as u64);
    let result = plugin_process::run_selected(id, &exe, Vec::new(), timeout, |_| data)?;
    if result.len() > 1024 * 1024 {
        return Err("RPC output exceeds 1 MiB".into());
    }
    let json: serde_json::Value = serde_json::from_slice(&result).map_err(|e| e.to_string())?;
    Ok(json.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sample() -> MinimalManifest {
        serde_json::from_value(json!({
            "id":"official.sample","name":"Sample","version":"1.0.0",
            "runtime":"sidecar","entry":"sample.exe","sandbox":"rpc-v1",
            "ui":{"runtime":"nsh-extension","entry":"ui.nshpkg","api":"1.0","build":1},
            "contributes":{"rpc":["demo.count"]}
        }))
        .unwrap()
    }

    #[test]
    fn only_declared_methods_and_json_params() {
        let mut m = sample();
        let req = r#"{"method":"demo.count","params":[1,2]}"#;
        assert!(encode(&m, req).is_ok());
        assert!(encode(&m, r#"{"method":"other","params":[]}"#).is_err());
        assert!(encode(&m, r#"{"method":"demo.count","params":[],"path":"x"}"#).is_err());
        assert!(encode(&m, &" ".repeat(1_048_577)).is_err());
        m.sandbox = Some("metadata-v1".into());
        assert!(encode(&m, req).is_err());
    }

    #[test]
    fn no_ambient_grants_or_duplicate_methods() {
        let mut m = sample();
        m.permissions.push("fs:read".into());
        assert!(methods(&m).is_err());
        m.permissions.clear();
        m.contributes["rpc"] = json!(["repeat", "repeat"]);
        assert!(methods(&m).is_err());
    }
}
