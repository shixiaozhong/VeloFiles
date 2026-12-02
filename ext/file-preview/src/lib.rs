//! Standalone file preview nshm crate (`file-preview`).
//!
//! Exports [`FilePreview`] to TSX for inspecting files and directories:
//! - Raster images (`Image`)
//! - Markdown with automatic local relative image URL resolution (`Markdown`)
//! - Source code & plain text (`Code`, `Text`)
//! - CSV / TSV tabular preview (`Table`)
//! - Archive contents listing for `.zip`, `.7z`, `.tar`, `.tar.gz`, `.tar.bz2`, `.tar.xz`, `.tar.zst` (`Archive`)
//! - Binary & directory summaries (`Binary`, `Directory`)

mod archive;
mod inspect;
mod markdown;
mod pdf;
mod table;
mod types;

use std::path::Path;

use nsh_core::prelude::*;

pub use pdf::PdfPageResult;
pub use types::{
    ArchiveEntryInfo, FilePreviewResult, PreviewMode, TablePreview, TextPreview,
};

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
    /// Inspects `path` and returns a unified preview payload.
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

    /// Renders a specific zero-based page of a PDF file to a cached PNG and returns its URL.
    pub async fn render_pdf_page(
        path: String,
        page_index: u32,
        max_width: u32,
    ) -> Result<PdfPageResult, String> {
        pdf::render_pdf_page(Path::new(&path), page_index, max_width)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::io::Write;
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
    fn inspects_markdown_images_csv_hex_archive_and_directory() {
        let root = make_temp_dir("inspect_rich");

        // 1. Markdown with local relative image + remote URL
        let res_dir = root.join("resources");
        fs::create_dir_all(&res_dir).unwrap();
        fs::write(res_dir.join("icon.png"), [0x89, 0x50, 0x4E, 0x47]).unwrap();
        let md = root.join("README.md");
        fs::write(
            &md,
            "# Title\n![logo](resources/icon.png)\n![remote](https://example.com/a.png)\n",
        )
        .unwrap();
        let md_res = inspect::inspect(&md.to_string_lossy(), 8192).unwrap();
        assert_eq!(md_res.mode, PreviewMode::Markdown);
        assert!(md_res.content.contains("file:///"));
        assert!(md_res.content.contains("https://example.com/a.png"));

        // 2. CSV table
        let csv = root.join("data.csv");
        fs::write(&csv, "Name,Role,Score\nAlice,\"Lead, Eng\",98\nBob,Designer,95\n").unwrap();
        let csv_res = inspect::inspect(&csv.to_string_lossy(), 8192).unwrap();
        assert_eq!(csv_res.mode, PreviewMode::Table);
        let tbl = csv_res.table.unwrap();
        assert_eq!(tbl.headers, vec!["Name", "Role", "Score"]);
        assert_eq!(tbl.rows.len(), 2);
        assert_eq!(tbl.rows[0][1], "Lead, Eng");

        // 3. Binary -> Binary summary (no hex dump)
        let bin = root.join("blob.dat");
        fs::write(&bin, [0x4D, 0x5A, 0x00, 0x01, 0x41, 0x42]).unwrap();
        let bin_res = inspect::inspect(&bin.to_string_lossy(), 8192).unwrap();
        assert_eq!(bin_res.mode, PreviewMode::Binary);
        assert!(bin_res.content.is_empty());

        // 4. ZIP archive listing
        let zip_path = root.join("bundle.zip");
        {
            let file = fs::File::create(&zip_path).unwrap();
            let mut zw = zip::ZipWriter::new(file);
            let opts = zip::write::SimpleFileOptions::default();
            zw.start_file("hello.txt", opts).unwrap();
            zw.write_all(b"hi zip").unwrap();
            zw.finish().unwrap();
        }
        let zip_res = inspect::inspect(&zip_path.to_string_lossy(), 8192).unwrap();
        assert_eq!(zip_res.mode, PreviewMode::Archive);
        assert_eq!(zip_res.archive_total_entries, 1);
        assert_eq!(zip_res.archive_entries[0].name, "hello.txt");
        assert_eq!(zip_res.archive_entries[0].size, 6.0);

        // 5. Directory summary
        let dir_res = inspect::inspect(&root.to_string_lossy(), 8192).unwrap();
        assert_eq!(dir_res.mode, PreviewMode::Directory);
        assert!(dir_res.child_count >= 5);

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
