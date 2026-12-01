//! Cross-platform file system nshm crate (`explorer-fs`).
//!
//! Exports [`FileSystem`] to TSX for directory listing, text preview, path utilities,
//! and file/folder CRUD, copy, move, and permanent delete operations.

mod ops;
mod types;

use nsh_core::prelude::*;

pub use types::{
    DirListing, FileEntry, FileKind, PathSegment, QuickAccessItem, TextPreview,
};

/// Exports the `explorer-fs` native module to TSX.
#[native_module("explorer-fs")]
fn native(registry: &mut Registry) {
    registry.module::<FileSystem>();
}

/// Cross-platform file system operations.
#[module]
pub struct FileSystem;

#[module]
impl FileSystem {
    /// Returns the user's home directory path, falling back to the current directory.
    pub fn home_dir() -> String {
        ops::resolve_home_dir().to_string_lossy().into_owned()
    }

    /// Returns the current working directory path.
    pub fn current_dir() -> String {
        std::env::current_dir()
            .unwrap_or_else(|_| ops::resolve_home_dir())
            .to_string_lossy()
            .into_owned()
    }

    /// Returns standard quick-access folders that exist on this machine.
    pub fn quick_access() -> Vec<QuickAccessItem> {
        ops::quick_access()
    }

    /// Lists all files and folders inside `path`.
    pub async fn list_dir(path: String, show_hidden: bool) -> Result<DirListing, String> {
        ops::list_dir(&path, show_hidden)
    }

    /// Reads up to `max_bytes` of a file for quick text preview.
    pub async fn read_text_preview(path: String, max_bytes: u32) -> Result<TextPreview, String> {
        ops::read_text_preview(&path, max_bytes)
    }

    /// Returns the parent directory of `path`, or `null` when at a filesystem root.
    pub fn parent_dir(path: String) -> Option<String> {
        ops::parent_dir(&path)
    }

    /// Splits `path` into clickable breadcrumb segments.
    pub fn path_segments(path: String) -> Vec<PathSegment> {
        ops::split_path_segments(&path)
    }

    /// Creates a new folder named `name` inside `parent`, returning its full path.
    pub fn create_dir(parent: String, name: String) -> Result<String, String> {
        ops::create_dir(&parent, &name)
    }

    /// Creates a new empty file named `name` inside `parent`, returning its full path.
    pub fn create_file(parent: String, name: String) -> Result<String, String> {
        ops::create_file(&parent, &name)
    }

    /// Renames `path` to `new_name` in the same parent directory, returning the new path.
    pub fn rename_entry(path: String, new_name: String) -> Result<String, String> {
        ops::rename_entry(&path, &new_name)
    }

    /// Permanently deletes all files and folders in `paths`, returning the count removed.
    pub fn delete_entries(paths: Vec<String>) -> Result<u32, String> {
        ops::delete_entries(&paths)
    }

    /// Copies each path in `sources` into `dest_dir`, resolving name collisions automatically.
    pub fn copy_entries(sources: Vec<String>, dest_dir: String) -> Result<u32, String> {
        ops::copy_entries(&sources, &dest_dir)
    }

    /// Moves each path in `sources` into `dest_dir`.
    pub fn move_entries(sources: Vec<String>, dest_dir: String) -> Result<u32, String> {
        ops::move_entries(&sources, &dest_dir)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(tag: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("nsh_fs_test_{tag}_{stamp}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn crud_and_copy_move_work() {
        let root = make_temp_dir("crud");
        let root_str = root.to_string_lossy().into_owned();

        let sub = FileSystem::create_dir(root_str.clone(), "docs".into()).unwrap();
        assert!(Path::new(&sub).is_dir());

        let file = FileSystem::create_file(root_str.clone(), "notes.md".into()).unwrap();
        fs::write(&file, "hello explorer").unwrap();

        let renamed = FileSystem::rename_entry(file, "readme.md".into()).unwrap();
        assert!(Path::new(&renamed).is_file());

        let copied = FileSystem::copy_entries(vec![renamed.clone()], sub.clone()).unwrap();
        assert_eq!(copied, 1);
        assert!(Path::new(&sub).join("readme.md").is_file());

        let copied_again = FileSystem::copy_entries(vec![renamed.clone()], sub.clone()).unwrap();
        assert_eq!(copied_again, 1);
        assert!(Path::new(&sub).join("readme - Copy.md").is_file());

        let moved = FileSystem::move_entries(vec![renamed], sub.clone()).unwrap();
        assert_eq!(moved, 1);

        let removed = FileSystem::delete_entries(vec![root_str]).unwrap();
        assert_eq!(removed, 1);
        assert!(!root.exists());
    }

    #[test]
    fn path_segments_splits_cleanly() {
        #[cfg(windows)]
        {
            let segs = ops::split_path_segments(r"F:\repos\nsh-file-explorer");
            assert_eq!(segs.len(), 3);
            assert_eq!(segs[0].label, "F:");
            assert_eq!(segs[0].path, r"F:\");
            assert_eq!(segs[1].label, "repos");
            assert_eq!(segs[2].label, "nsh-file-explorer");
        }
        #[cfg(not(windows))]
        {
            let segs = ops::split_path_segments("/usr/local/bin");
            assert_eq!(segs.len(), 4);
            assert_eq!(segs[0].label, "/");
            assert_eq!(segs[3].label, "bin");
        }
    }

    #[test]
    fn classifies_common_extensions() {
        assert_eq!(ops::classify_kind(true, ""), FileKind::Folder);
        assert_eq!(ops::classify_kind(false, "rs"), FileKind::Code);
        assert_eq!(ops::classify_kind(false, "png"), FileKind::Image);
        assert_eq!(ops::classify_kind(false, "zip"), FileKind::Archive);
        assert_eq!(ops::classify_kind(false, "unknown"), FileKind::File);
    }
}
