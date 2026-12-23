//! Framed workers receive single-use handles. Original paths and destinations
//! stay in the host, including the choice to save alongside or in a subfolder.
use super::MinimalManifest;
use plugin_process::{Related, WorkerKind, run_prepared};
use serde_json::{Value, json};
use std::{
    fs::{self, File},
    io::{self, Read, Seek},
    path::{Component, Path, PathBuf},
    time::Duration,
};

fn selected(path: &Path) -> Result<File, String> {
    if !path.is_absolute() || !path.is_file() {
        return Err("Expected a selected file".into());
    }
    let file = File::open(path).map_err(|e| e.to_string())?;
    if !file.metadata().is_ok_and(|m| m.is_file()) {
        return Err("Expected a regular file".into());
    }
    Ok(file)
}

fn resource(root: &Path, name: &Path, ext: &str) -> Option<File> {
    if name.to_string_lossy().contains(':')
        || name
            .components()
            .any(|c| !matches!(c, Component::Normal(_) | Component::CurDir))
        || !name.extension()?.eq_ignore_ascii_case(ext)
    {
        return None;
    }
    let full = root.join(name).canonicalize().ok()?;
    if !full.starts_with(root) {
        return None;
    }
    selected(&full).ok()
}

pub(super) fn preview(
    id: &str,
    exe: &Path,
    path: &Path,
    input: &[u8],
    timeout: Duration,
) -> Result<Vec<u8>, String> {
    let mut req: Value = serde_json::from_slice(input).map_err(|e| e.to_string())?;
    if !req.is_object() {
        return Err("Invalid preview request".into());
    }
    let file = selected(path)?;
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let allowed = match ext.as_str() {
        "obj" => Some("mtl"),
        "gltf" | "glb" => Some("bin"),
        _ => None,
    };
    let root = allowed.and_then(|_| path.parent()?.canonicalize().ok());
    run_prepared(id, exe, WorkerKind::Preview, timeout, |target| {
        let handle = target.transfer(&file).map_err(|e| e.to_string())?;
        req["path"] = json!(format!("handle-{handle}.{ext}"));
        let target = target.clone();
        let related: Option<Related> = root.zip(allowed).map(|(root, ext)| {
            Box::new(move |name: &Path| target.transfer(&resource(&root, name, ext)?).ok())
                as Related
        });
        Ok((req.to_string().into_bytes(), related))
    })
}

struct Output {
    src: PathBuf,
    file: tempfile::NamedTempFile,
}

fn reparse(m: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        m.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        m.is_symlink()
    }
}

fn publish(output: &mut Output, ext: &str, suffix: &str, sub: bool) -> io::Result<()> {
    let parent = output
        .src
        .parent()
        .ok_or_else(|| io::Error::other("Missing parent"))?;
    let stem = output
        .src
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or_else(|| io::Error::other("Missing filename"))?;
    let mut dir = parent.to_path_buf();
    if sub {
        dir.push("converted");
        if let Err(e) = fs::create_dir(&dir)
            && e.kind() != io::ErrorKind::AlreadyExists
        {
            return Err(e);
        }
        let m = fs::symlink_metadata(&dir)?;
        if !m.is_dir() || reparse(&m) {
            return Err(io::Error::other("Unsafe output folder"));
        }
    }
    let file = output.file.as_file_mut();
    let len = file.metadata()?.len();
    if len == 0 || len > 512 * 1024 * 1024 {
        return Err(io::Error::other("Invalid transform output size"));
    }
    file.rewind()?;
    // Only publish a completed copy, never overwrite a source or an existing result.
    let mut staged = tempfile::NamedTempFile::new_in(&dir)?;
    if io::copy(&mut file.take(len), &mut staged)? != len {
        return Err(io::Error::other("Incomplete output"));
    }
    for n in 0..10000 {
        let count = if n == 0 {
            String::new()
        } else {
            format!(" ({n})")
        };
        let path = dir.join(format!("{stem}{suffix}{count}.{ext}"));
        match staged.persist_noclobber(path) {
            Ok(_) => return Ok(()),
            Err(e) if e.error.kind() == io::ErrorKind::AlreadyExists => staged = e.file,
            Err(e) => return Err(e.error),
        }
    }
    Err(io::Error::other("No available output name"))
}

pub(super) fn transform(
    manifest: &MinimalManifest,
    exe: &Path,
    raw: &str,
    timeout: Duration,
) -> Result<Vec<u8>, String> {
    let req: Value = serde_json::from_str(raw).map_err(|e| e.to_string())?;
    let action = manifest.action(&req["actionId"])?;
    let entries = req["entries"].as_array().ok_or("Missing selection")?;
    if entries.len() > 1024 {
        return Err("Too many selected files".into());
    }
    let sub = req["settings"]["outputMode"] == "subfolder";
    let mut files = Vec::new();
    let mut outputs = Vec::new();
    for entry in entries.iter().filter(|e| e["isDir"] != true) {
        let src = PathBuf::from(entry["path"].as_str().ok_or("Missing selection")?);
        let input = selected(&src)?;
        let file = tempfile::NamedTempFile::new().map_err(|e| e.to_string())?;
        let out = fs::OpenOptions::new()
            .write(true)
            .open(file.path())
            .map_err(|e| e.to_string())?;
        files.push((input, out));
        outputs.push(Output { src, file });
    }
    let bytes = run_prepared(&manifest.id, exe, WorkerKind::Action, timeout, |target| {
        let mut items = Vec::new();
        for ((input, out), dest) in files.iter().zip(&outputs) {
            let input = target.transfer(input).map_err(|e| e.to_string())?;
            let output = target.transfer(out).map_err(|e| e.to_string())?;
            items.push(json!({"name":dest.src.file_name().unwrap().to_string_lossy(),"input":input,"output":output}));
        }
        Ok((
            json!({"actionId":req["actionId"],"entries":items,"locale":req["locale"],
            "settings":req.get("settings").cloned().unwrap_or_else(||json!({}))})
            .to_string()
            .into_bytes(),
            None,
        ))
    })?;
    drop(files);
    let reply: Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    if reply["ok"] == true {
        let results: Vec<(usize, String, String)> =
            serde_json::from_value(reply["outputs"].clone()).map_err(|e| e.to_string())?;
        let mut seen = std::collections::HashSet::new();
        for (index, ext, suffix) in &results {
            if *index >= outputs.len()
                || !seen.insert(*index)
                || !matches!(ext.as_str(), "webp" | "jpg" | "ico" | "png" | "bmp" | "gif")
                || !action["outputExtensions"]
                    .as_array()
                    .is_some_and(|v| v.iter().any(|x| x == ext))
                || !matches!(suffix.as_str(), "" | "_clean")
            {
                return Err("Invalid transform result".into());
            }
        }
        for (index, ext, suffix) in results {
            publish(&mut outputs[index], &ext, &suffix, sub).map_err(|e| e.to_string())?;
        }
    }
    Ok(bytes)
}

impl MinimalManifest {
    pub(super) fn action(&self, id: &Value) -> Result<&Value, String> {
        self.contributes["actions"]
            .as_array()
            .and_then(|a| a.iter().find(|v| id.is_string() && v["id"] == *id))
            .ok_or_else(|| "Undeclared plugin action".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn model_references_stay_under_selected_parent() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("model");
        fs::create_dir(&root).unwrap();
        fs::write(root.join("good.bin"), b"data").unwrap();
        fs::write(root.join("other.txt"), b"data").unwrap();
        fs::write(dir.path().join("outside.bin"), b"data").unwrap();
        let root = root.canonicalize().unwrap();
        assert!(resource(&root, Path::new("good.bin"), "bin").is_some());
        for p in ["other.txt", "../outside.bin", "good.bin:alt.bin"] {
            assert!(resource(&root, Path::new(p), "bin").is_none());
        }
        assert!(resource(&root, &root.join("good.bin"), "bin").is_none());
    }

    #[test]
    fn publish_does_not_replace_images_or_expose_incomplete_results() {
        use std::io::Write;
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("sample.png");
        fs::write(&src, b"source").unwrap();
        let mut out = Output {
            src: src.clone(),
            file: tempfile::NamedTempFile::new().unwrap(),
        };
        assert!(publish(&mut out, "png", "", false).is_err());
        out.file.write_all(b"processed").unwrap();
        publish(&mut out, "png", "", false).unwrap();
        assert_eq!(fs::read(&src).unwrap(), b"source");
        assert_eq!(
            fs::read(dir.path().join("sample (1).png")).unwrap(),
            b"processed"
        );
        publish(&mut out, "webp", "_clean", true).unwrap();
        assert_eq!(
            fs::read(dir.path().join("converted/sample_clean.webp")).unwrap(),
            b"processed"
        );
    }
}
