//! Standalone file preview nshm crate (`file-preview`).
//!
//! Exports [`FilePreview`] to TSX for inspecting files and directories (images, Markdown,
//! source code, plain text, binary detection, and directory item counts).

mod inspect;
mod types;

use nsh_core::prelude::*;

pub use types::{FilePreviewResult, PreviewMode, TextPreview};

/// Exports the `file-preview` native module to TSX.
#[native_module("file-preview")]
fn native(registry: &mut Registry) {
    registry.module::<FilePreview>();
}

/// File preview & inspection operations.
#[module]
pub struct FilePreview;

#[module]
impl FilePreview {
    /// Inspects `path` and returns a unified preview payload (`image`, `markdown`, `code`, `text`,
    /// `binary`, or `directory`).
    pub async fn inspect(path: String, max_bytes: u32) -> Result<FilePreviewResult, String> {
        inspect::inspect(&path, max_bytes)
    }

    /// Reads up to `max_bytes` of a file for inline text preview.
    pub async fn read_text(path: String, max_bytes: u32) -> Result<TextPreview, String> {
        inspect::read_text(&path, max_bytes)
    }

    /// Returns `true` when `extension` is a raster image directly renderable by NSH `<Image>`.
    pub fn can_preview_image(extension: String) -> bool {
        inspect::is_previewable_image_ext(&extension)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(tag: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("nsh_preview_test_{tag}_{stamp}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn inspects_markdown_code_binary_and_directory() {
        let root = make_temp_dir("inspect");

        let md = root.join("README.md");
        fs::write(&md, "# Hello\n\nPreview body\n").unwrap();
        let md_res = inspect::inspect(&md.to_string_lossy(), 8192).unwrap();
        assert_eq!(md_res.mode, PreviewMode::Markdown);
        assert_eq!(md_res.language, "markdown");
        assert_eq!(md_res.line_count, 3);
        assert!(!md_res.truncated);

        let rs = root.join("main.rs");
        fs::write(&rs, "fn main() {}\n").unwrap();
        let rs_res = inspect::inspect(&rs.to_string_lossy(), 8192).unwrap();
        assert_eq!(rs_res.mode, PreviewMode::Code);
        assert_eq!(rs_res.language, "rust");

        let bin = root.join("blob.dat");
        fs::write(&bin, [0x00, 0x01, 0x02, 0xFF]).unwrap();
        let bin_res = inspect::inspect(&bin.to_string_lossy(), 8192).unwrap();
        assert_eq!(bin_res.mode, PreviewMode::Binary);
        assert!(bin_res.content.is_empty());

        let dir_res = inspect::inspect(&root.to_string_lossy(), 8192).unwrap();
        assert_eq!(dir_res.mode, PreviewMode::Directory);
        assert_eq!(dir_res.child_count, 3);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn formats_file_urls_and_image_extensions() {
        assert!(FilePreview::can_preview_image("PNG".into()));
        assert!(FilePreview::can_preview_image(".webp".into()));
        assert!(!FilePreview::can_preview_image("rs".into()));

        let url = inspect::path_to_file_url(r"C:\Users\Demo User\pic #1.png");
        assert_eq!(url, "file:///C:/Users/Demo%20User/pic%20%231.png");
    }
}
