//! Plans group names, checks locks and removes empty directories during undo.
use serde_json::{Value, json};
use std::{fs, path::Path};

fn bucket(extension: &str, by_extension: bool) -> String {
    let ext = extension.trim_start_matches('.').to_lowercase();
    if by_extension && !ext.is_empty() {
        return ext.to_uppercase();
    }
    match ext.as_str() {
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "bmp" | "ico" | "tif" | "tiff"
        | "avif" | "heic" | "psd" => "Images".into(),
        "pdf" | "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "txt" | "md" | "rtf" | "csv"
        | "odt" | "epub" => "Documents".into(),
        "zip" | "7z" | "rar" | "tar" | "gz" | "bz2" | "xz" | "zst" | "iso" => "Archives".into(),
        "mp3" | "wav" | "flac" | "aac" | "ogg" | "m4a" | "wma" | "opus" => "Audio".into(),
        "mp4" | "mkv" | "mov" | "avi" | "webm" | "wmv" | "flv" | "m4v" => "Video".into(),
        "ts" | "tsx" | "js" | "jsx" | "rs" | "py" | "go" | "java" | "c" | "cpp" | "h" | "hpp"
        | "cs" | "json" | "toml" | "yaml" | "yml" | "html" | "css" | "sh" | "ps1" | "sql" => {
            "Code".into()
        }
        "stl" | "obj" | "glb" | "gltf" | "fbx" | "step" | "stp" | "3mf" => "Models3D".into(),
        _ => "Other".into(),
    }
}

pub fn is_file_writable(path: &str) -> bool {
    let p = Path::new(path);
    let Ok(meta) = fs::metadata(p) else {
        return false;
    };
    if meta.is_dir() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        fs::OpenOptions::new()
            .read(true)
            .write(true)
            .share_mode(0)
            .open(p)
            .is_ok()
    }
    #[cfg(not(windows))]
    {
        fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(p)
            .is_ok()
    }
}

fn organizer(request: &Value) -> Option<Result<Value, String>> {
    match request["op"].as_str()? {
        // Atomic empty-directory removal only. Never recursively delete on undo.
        "removeEmptyDir" => {
            let path = Path::new(request["path"].as_str()?);
            let removed = fs::symlink_metadata(path).is_ok_and(|m| m.is_dir() && !m.is_symlink())
                && fs::remove_dir(path).is_ok();
            Some(Ok(json!({"removed": removed})))
        }
        "group" => {
            let by_extension = request["mode"] == "extension";
            let groups: Vec<_> = request["extensions"]
                .as_array()?
                .iter()
                .map(|ext| bucket(ext.as_str().unwrap_or_default(), by_extension))
                .collect();
            Some(Ok(json!({"groups":groups})))
        }
        "writable" => Some(Ok(
            json!({"writable":is_file_writable(request["path"].as_str()?)}),
        )),
        _ => None,
    }
}

fn main() -> std::io::Result<()> {
    smart_rules_core::service::serve(organizer)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_selection_modes_and_order() {
        let mut req = json!({"op":"group","extensions":[".PnG","pdf","stl","","abc"]});
        assert_eq!(
            organizer(&req).unwrap().unwrap()["groups"],
            json!(["Images", "Documents", "Models3D", "Other", "Other"])
        );
        req["mode"] = json!("extension");
        assert_eq!(
            organizer(&req).unwrap().unwrap()["groups"],
            json!(["PNG", "PDF", "STL", "Other", "ABC"])
        );
        assert!(organizer(&json!({"op":"start"})).is_none());
    }

    #[test]
    fn checks_lock_without_creating_files() {
        assert!(!is_file_writable("missing.bin"));
        assert!(is_file_writable("Cargo.toml"));
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            let _held = fs::OpenOptions::new()
                .read(true)
                .share_mode(0)
                .open("Cargo.toml")
                .unwrap();
            assert!(!is_file_writable("Cargo.toml"));
        }
    }
}
