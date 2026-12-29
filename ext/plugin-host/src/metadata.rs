//! Narrow broker for pure action workers. The worker never gets file handles.
//! Only the path formatter needs absolute paths. The other workers receive names.
use super::MinimalManifest;
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    fs,
    path::Path,
    time::{Duration, Instant},
};

struct Listing {
    max_depth: usize,
    include_files: bool,
    include_hidden: bool,
    ignored: HashSet<String>,
    nodes: Vec<Value>,
    limit: usize,
    truncated: bool,
    deadline: Instant,
}

fn reparse(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    metadata.is_symlink()
}

impl Listing {
    fn walk(&mut self, path: &Path, depth: usize) -> Result<(), String> {
        let mut items = Vec::new();
        let dir = match fs::read_dir(path) {
            Ok(dir) => dir,
            Err(_) if depth > 1 => return Ok(()),
            Err(e) => return Err(e.to_string()),
        };
        for entry in dir.flatten() {
            if Instant::now() > self.deadline {
                return Err("Directory listing timed out".into());
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if (!self.include_hidden && name.starts_with('.'))
                || self.ignored.contains(&name.to_lowercase())
            {
                continue;
            }
            let Ok(meta) = entry.metadata() else { continue };
            if reparse(&meta) || (!self.include_files && !meta.is_dir()) {
                continue;
            }
            items.push((!meta.is_dir(), name, entry.path()));
            if items.len() > self.limit {
                break;
            }
        }
        items.sort_by_cached_key(|(file, name, _)| (*file, natural_key(name)));
        let total = items.len();
        for (i, (file, name, child)) in items.into_iter().enumerate() {
            if self.nodes.len() >= self.limit {
                self.truncated = true;
                break;
            }
            self.nodes
                .push(json!({"name":name,"isDir":!file,"depth":depth,"last":i+1==total}));
            if !file && depth < self.max_depth {
                self.walk(&child, depth + 1)?;
            }
            if self.truncated {
                break;
            }
        }
        Ok(())
    }
}

// Compare digit runs by length and then by value without an integer size limit.
fn natural_key(name: &str) -> String {
    let mut out = String::new();
    let mut chars = name.chars().peekable();
    while let Some(c) = chars.next() {
        if c.is_ascii_digit() {
            let mut digits = c.to_string();
            while let Some(d) = chars.next_if(char::is_ascii_digit) {
                digits.push(d);
            }
            let n = digits.trim_start_matches('0');
            out.push_str(&format!("0{:04}{n}", n.len()));
        } else {
            out.extend(c.to_lowercase());
        }
    }
    out
}

pub(super) fn request(manifest: &MinimalManifest, raw: &str) -> Result<Vec<u8>, String> {
    let v: Value = serde_json::from_str(raw).map_err(|e| e.to_string())?;
    let entries = v["entries"].as_array().ok_or("Missing selection")?;
    let action = v["actionId"].as_str().ok_or("Missing action")?;
    let spec = manifest.action(&v["actionId"])?;
    let settings = &v["settings"];
    let mut selected = Vec::new();
    for entry in entries {
        let mut item = json!({"name":entry["name"],"isDir":entry["isDir"]});
        if spec["input"] == "paths" {
            item["path"] = entry["path"].clone();
        }
        selected.push(item);
    }
    // Do not forward stored wallpaper paths, UI preferences or arbitrary settings.
    let mut options = Value::Null;
    for key in spec["settingKeys"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        options[key] = settings[key].clone();
    }
    let mut data = json!({
        "actionId":action, "entries":selected, "locale":v["locale"], "settings":options
    });
    let tree = spec["input"] == "tree";
    let folder = spec["input"] == "children";
    if tree || folder {
        if !manifest.permissions.iter().any(|p| p == "fs:read") {
            return Err("Missing fs:read".into());
        }
        let entry = entries.first().ok_or("Select a folder")?;
        let path = Path::new(entry["path"].as_str().ok_or("Missing folder path")?);
        if !path.is_absolute() || entry["isDir"] != true || !path.is_dir() {
            return Err("Expected a selected folder".into());
        }
        let option = |field: &str| {
            spec["listing"][field]
                .as_str()
                .and_then(|key| settings.get(key))
                .unwrap_or(&Value::Null)
        };
        let depth = option("depth")
            .as_u64()
            .or_else(|| option("depth").as_str()?.parse().ok())
            .unwrap_or(4);
        let mut listing = Listing {
            max_depth: if tree { depth.clamp(1, 8) as usize } else { 1 },
            limit: if tree { 1200 } else { 50000 },
            include_files: !tree || option("files") != false,
            include_hidden: !tree || option("hidden") == true,
            ignored: option("ignore")
                .as_str()
                .unwrap_or("")
                .split(',')
                .map(|p| p.trim().to_lowercase())
                .collect(),
            nodes: Vec::new(),
            truncated: false,
            deadline: Instant::now() + Duration::from_secs(20),
        };
        listing.walk(path, 1)?;
        data["children"] = Value::Array(listing.nodes);
        data["truncated"] = json!(listing.truncated);
    }
    serde_json::to_vec(&data).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limits_listing_and_strips_paths() {
        let dir = super::super::make_staging_dir(&std::env::temp_dir()).unwrap();
        for name in ["file10", "file2", "ignored", ".hidden"] {
            fs::write(dir.join(name), "").unwrap();
        }
        fs::create_dir(dir.join("sub")).unwrap();
        fs::write(dir.join("sub/nested"), "").unwrap();
        let mut manifest: MinimalManifest =
            serde_json::from_value(json!({"id":"fixture.tree","name":"Tree","version":"1.0.0",
                "runtime":"sidecar","entry":"tree.exe","permissions":["fs:read"],
                "contributes":{"actions":[{"id":"copy-ascii-tree","input":"tree",
                    "listing":{"depth":"maxDepth","ignore":"ignorePatterns"}}]}}))
            .unwrap();
        let raw=json!({"entries":[{"path":dir,"name":"root","isDir":true}],"settings":{"ignorePatterns":"ignored","maxDepth":"1"},"actionId":"copy-ascii-tree"}).to_string();
        let out: Value = serde_json::from_slice(&request(&manifest, &raw).unwrap()).unwrap();
        assert!(out["entries"][0].get("path").is_none());
        assert!(out["settings"].is_null());
        let names: Vec<_> = out["children"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v["name"].as_str().unwrap())
            .collect();
        assert_eq!(names, ["sub", "file2", "file10"]);
        manifest.permissions.clear();
        assert!(request(&manifest, &raw).is_err());
        fs::remove_dir_all(dir).unwrap();
    }
}
