pub(super) fn methods(manifest: &MinimalManifest) -> Result<BTreeSet<&str>, String> {
    if manifest.runtime != "sidecar"
        || manifest.ui.is_none()
        || !manifest.permissions.is_empty()
        || manifest.worker_protocol.is_some()
        || ["actions", "previewers", "virtualFolders"]
            .iter()
            .any(|key| manifest.contributes.get(key).is_some())
    {
        return Err("Invalid RPC sandbox policy".into());
    }
    let list = manifest.contributes["rpc"]
        .as_array()
        .filter(|items| (1..=64).contains(&items.len()))
        .ok_or("Expected 1..64 RPC methods")?;
    let mut allowed = BTreeSet::new();
    for item in list {
        let method = item.as_str().ok_or("Expected RPC method name")?;
        if !(1..=80).contains(&method.len())
            || !method.as_bytes()[0].is_ascii_alphabetic()
            || !method
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
            || !allowed.insert(method)
        {
            return Err("Invalid or duplicate RPC method".into());
        }
    }
    Ok(allowed)
}
