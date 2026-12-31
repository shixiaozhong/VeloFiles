//! Interpret the same closed schema used by the SDK. Capabilities choose transports,
//! permissions grant operations. Neither the worker nor its request defines either.
use super::{MinimalManifest, rpc};
use serde_json::Value;
use std::{collections::HashSet, sync::OnceLock};

fn schema() -> &'static Value {
    static SCHEMA: OnceLock<Value> = OnceLock::new();
    SCHEMA.get_or_init(|| serde_json::from_str(include_str!("../manifest.schema.json")).unwrap())
}

fn matches_type(value: &Value, kind: &str) -> bool {
    match kind {
        "object" => value.is_object(),
        "array" => value.is_array(),
        "string" => value.is_string(),
        "boolean" => value.is_boolean(),
        "number" => value.is_number(),
        "integer" => value.is_u64(),
        _ => false,
    }
}

fn check(value: &Value, spec: &Value, field: &str) -> Result<(), String> {
    if let Some(path) = spec["$ref"].as_str() {
        return check(
            value,
            schema()
                .pointer(&path[1..])
                .ok_or("Invalid schema reference")?,
            field,
        );
    }
    let valid = if let Some(items) = spec["enum"].as_array() {
        items.contains(value)
    } else if let Some(kinds) = spec["type"].as_array() {
        kinds
            .iter()
            .any(|k| matches_type(value, k.as_str().unwrap_or("")))
    } else {
        matches_type(value, spec["type"].as_str().unwrap_or(""))
    };
    if !valid
        || spec["minimum"]
            .as_u64()
            .is_some_and(|n| value.as_u64().unwrap_or(0) < n)
    {
        return Err(format!("Invalid plugin field: {field}"));
    }
    if let Some(map) = value.as_object() {
        for key in spec["required"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            if !map.contains_key(key) {
                return Err(format!("Missing {field}.{key}"));
            }
        }
        for (key, child) in map {
            let nested = spec["properties"]
                .get(key)
                .unwrap_or(&spec["additionalProperties"]);
            check(child, nested, &format!("{field}.{key}"))?;
        }
    } else if let Some(items) = value.as_array() {
        for item in items {
            check(item, &spec["items"], field)?;
        }
    }
    Ok(())
}

const SERVICES: [&str; 3] = [
    "directory-query-v1",
    "directory-plan-v1",
    "workspace-tool-v1",
];
const ACTIONS: [&str; 3] = ["metadata-v1", "selected-files-v1", "transform-v1"];
impl MinimalManifest {
    pub(super) fn allows(&self, cap: &str) -> bool {
        self.sandbox.as_deref() == Some(cap)
            || (self.sandbox.as_deref() == Some("capabilities-v1")
                && self.capabilities.iter().any(|s| s == cap))
    }
    pub(super) fn service(&self) -> Option<&'static str> {
        SERVICES.into_iter().find(|s| self.allows(s))
    }
    pub(super) fn transport(&self, action: &Value) -> Result<&'static str, String> {
        let mut candidates = ACTIONS.into_iter().filter(|s| {
            self.allows(s)
                && action
                    .get("transport")
                    .is_none_or(|requested| requested == s)
        });
        let first = candidates.next().ok_or("No authorized action transport")?;
        if candidates.next().is_some() {
            return Err("Specify the transport for each action".into());
        }
        Ok(first)
    }
}

pub(super) fn validate(m: &MinimalManifest, raw: &str) -> Result<(), String> {
    if !m.allows("preview-v1")
        && m.contributes["previewers"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|p| p["thumbnail"] == true || p["detailsImage"] == true)
    {
        return Err("Automatic preview images require preview-v1".into());
    }
    if m.sandbox.is_none() && m.runtime != "nsh-extension" {
        return Ok(());
    } // Inventory-only descriptors.
    let mut value: Value = serde_json::from_str(raw).map_err(|e| e.to_string())?;
    // Previously signed packages may contain this obsolete metadata. Keep the
    // signed bytes intact and ignore only that string during schema validation.
    if value.get("minAppVersion").is_some_and(Value::is_string) {
        value.as_object_mut().unwrap().remove("minAppVersion");
    }
    check(&value, schema(), "manifest")?;
    let Some(policy) = m.sandbox.as_deref() else {
        if !m.capabilities.is_empty()
            || m.contributes.get("tool").is_some()
            || m.contributes.get("rpc").is_some()
        {
            return Err("UI packages cannot grant native capabilities".into());
        }
        return Ok(());
    };
    if m.runtime != "sidecar" || (policy == "capabilities-v1") == m.capabilities.is_empty() {
        return Err("Invalid AppContainer capability list".into());
    }
    let caps: Vec<_> = if policy == "capabilities-v1" {
        m.capabilities.iter().map(String::as_str).collect()
    } else {
        vec![policy]
    };
    let mut granted = HashSet::new();
    let mut seen = HashSet::new();
    for cap in caps {
        let rule = &schema()["x-access"][cap];
        if !seen.insert(cap) || !rule.is_object() {
            return Err("Unknown or duplicate capability".into());
        }
        for k in ["required", "optional"] {
            for perm in rule[k]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
            {
                if k == "required" && !m.permissions.iter().any(|p| p == perm) {
                    return Err(format!("{cap} requires {perm}"));
                }
                granted.insert(perm);
            }
        }
    }
    if m.permissions.iter().any(|p| !granted.contains(p.as_str()))
        || m.permissions.iter().collect::<HashSet<_>>().len() != m.permissions.len()
    {
        return Err("Unexpected sandbox permissions".into());
    }
    if SERVICES.into_iter().filter(|s| m.allows(s)).count() > 1 {
        return Err("Only one stateful broker per worker".into());
    }
    if (m.allows("preview-v1") || m.allows("transform-v1"))
        && m.worker_protocol.as_deref() != Some("framed-v1")
    {
        return Err("Expected a framed AppContainer worker".into());
    }
    if m.allows("workspace-tool-v1") {
        if !m.id.starts_with("official.") {
            return Err("External tools require first-party approval".into());
        }
        plugin_io::tool::Profile::parse(&m.contributes["tool"])?;
    } else if m.contributes.get("tool").is_some() {
        return Err("Undeclared tool capability".into());
    }
    if m.allows("rpc-v1") {
        rpc::methods(m)?;
    } else if m.contributes.get("rpc").is_some() {
        return Err("RPC capability required".into());
    }
    for action in m.contributes["actions"].as_array().into_iter().flatten() {
        if action.get("transport").is_some() || ACTIONS.iter().any(|cap| m.allows(cap)) {
            m.transport(action)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn validate_sample(v: &Value) -> Result<(), String> {
        let manifest = serde_json::from_value(v.clone()).unwrap();
        validate(&manifest, &v.to_string())
    }
    #[test]
    fn extension_api_replaces_app_version_without_relaxing_manifest_validation() {
        let mut v = json!({"id":"official.sample","name":"Sample","runtime":"sidecar",
            "version":"1.0.0","entry":"worker.exe","sandbox":"metadata-v1",
            "minAppVersion":"999.0.0"});
        validate_sample(&v).unwrap();
        v["extensionApi"] = json!("1.0");
        validate_sample(&v).unwrap();
        v["extensionApi"] = json!("2.0");
        assert!(validate_sample(&v).is_err());
        v["extensionApi"] = json!("1.0");
        v["unrecognized"] = json!(true);
        assert!(validate_sample(&v).is_err());
    }

    #[test]
    fn automatic_images_require_a_preview_worker_and_boolean_flags() {
        let mut v = json!({"id":"official.sample","name":"Sample","runtime":"sidecar",
            "version":"1.0.0","entry":"worker.exe","sandbox":"preview-v1",
            "workerProtocol":"framed-v1","permissions":["fs:read"],
            "contributes":{"previewers":[{"id":"photo","extensions":["photo"],
                "thumbnail":true,"detailsImage":true}]}});
        validate_sample(&v).unwrap();
        v["contributes"]["previewers"][0]["thumbnail"] = json!("yes");
        assert!(validate_sample(&v).is_err());
        v["contributes"]["previewers"][0]["thumbnail"] = json!(false);
        v["sandbox"] = json!("metadata-v1");
        v["permissions"] = json!([]);
        v.as_object_mut().unwrap().remove("workerProtocol");
        assert!(validate_sample(&v).is_err());
        v["contributes"]["previewers"][0]["detailsImage"] = json!(false);
        validate_sample(&v).unwrap();
    }

    #[test]
    fn combined_capabilities_require_explicit_transport_and_matching_grants() {
        let mut v = json!({"id":"official.sample","name":"Sample","runtime":"sidecar","version":"1.0.0",
            "entry":"worker.exe","sandbox":"capabilities-v1","capabilities":["metadata-v1","selected-files-v1"],
            "permissions":["fs:read-selected"],"contributes":{"actions":[{"id":"sample","title":"Sample"}]}});
        assert!(validate_sample(&v).is_err());
        v["contributes"]["actions"][0]["transport"] = json!("metadata-v1");
        validate_sample(&v).unwrap();
        v["permissions"] = json!(["fs:delete", "fs:read-selected"]);
        assert!(validate_sample(&v).is_err());
        v["permissions"] = json!([]);
        assert!(validate_sample(&v).is_err());
    }
}
