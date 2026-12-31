//! Standalone file preview nshm crate (`file-preview`).
//!
//! Exports [`FilePreview`] to TSX for inspecting files and directories:
//! - Raster images (`Image`)
//! - Markdown with automatic local relative image URL resolution (`Markdown`)
//! - Source code & plain text (`Code`, `Text`)
//! - CSV / TSV tabular preview (`Table`)
//! - Binary & directory summaries (`Binary`, `Directory`)

mod archive;
mod inspect;
mod markdown;
mod model3d;
mod pdf;
mod raster;
mod sidecar;
mod svg;
mod table;
mod types;

use std::path::Path;

use nsh_core::prelude::*;
use nsh_gpu::GpuRegistry;

pub use model3d::Model3dPreview;
pub use pdf::PdfPageResult;
pub use svg::SvgRenderResult;
pub use types::{
    FilePreviewResult, KeyValueItem, PreviewMode, TablePreview, TextPreview, ThreeMfSummary,
};

/// Exports the `file-preview` native module to TSX.
#[native_module("file-preview")]
fn native(registry: &mut Registry) {
    registry.module::<FilePreview>();
    registry.gpu_renderer("velofiles/mesh-v1", model3d::Model3dGpuRenderer::new);
}

/// File preview & inspection operations.
#[module]
pub struct FilePreview;

#[module]
impl FilePreview {
    /// Inspects `path` and returns a unified preview payload.
    ///
    /// The third argument is retained for older callers. CSV/TSV default to 250 rows.
    pub async fn inspect(
        path: String,
        max_bytes: u32,
        model3d_max_tris: Option<u32>,
        table_max_rows: Option<u32>,
    ) -> Result<FilePreviewResult, String> {
        let _ = model3d_max_tris;
        #[cfg(not(target_arch = "wasm32"))]
        {
            blocking(move || inspect::inspect(&path, max_bytes, table_max_rows))
                .await
                .map_err(|e| e.to_string())?
        }
        #[cfg(target_arch = "wasm32")]
        {
            inspect::inspect(&path, max_bytes, table_max_rows)
        }
    }

    /// Reads up to `max_bytes` of a file for inline text preview.
    pub async fn read_text(path: String, max_bytes: u32) -> Result<TextPreview, String> {
        #[cfg(not(target_arch = "wasm32"))]
        {
            blocking(move || inspect::read_text(&path, max_bytes))
                .await
                .map_err(|e| e.to_string())?
        }
        #[cfg(target_arch = "wasm32")]
        {
            inspect::read_text(&path, max_bytes)
        }
    }

    /// Returns `true` when `extension` is a raster image directly renderable by NSH `<Image>`.
    pub fn can_preview_image(extension: String) -> bool {
        inspect::is_previewable_image_ext(&extension)
    }

    /// Returns a version for a complete local raster, or null while it is being written.
    pub async fn raster_stamp(path: String) -> Result<Option<String>, String> {
        let prepare = move || raster::stamp(Path::new(&path)).map_err(|e| e.to_string());
        #[cfg(not(target_arch = "wasm32"))]
        {
            blocking(prepare).await.map_err(|e| e.to_string())?
        }
        #[cfg(target_arch = "wasm32")]
        {
            prepare()
        }
    }

    /// Read a checked snapshot only if NSH failed to display the native file URL.
    pub async fn raster_snapshot(path: String, stamp: String) -> Result<Option<Vec<u8>>, String> {
        let read = move || raster::snapshot(Path::new(&path), &stamp).map_err(|e| e.to_string());
        #[cfg(not(target_arch = "wasm32"))]
        {
            blocking(read).await.map_err(|e| e.to_string())?
        }
        #[cfg(target_arch = "wasm32")]
        {
            read()
        }
    }

    /// Renders a local `.svg` file to a cached PNG image and returns its `file:///` URL and intrinsic dimensions.
    pub async fn render_svg(path: String, max_edge: u32) -> Result<SvgRenderResult, String> {
        #[cfg(not(target_arch = "wasm32"))]
        {
            blocking(move || svg::render_svg_file(Path::new(&path), max_edge))
                .await
                .map_err(|e| e.to_string())?
        }
        #[cfg(target_arch = "wasm32")]
        {
            svg::render_svg_file(Path::new(&path), max_edge)
        }
    }

    /// Renders a specific zero-based page of a PDF file to a cached PNG and returns its URL.
    pub async fn render_pdf_page(
        path: String,
        page_index: u32,
        max_width: u32,
    ) -> Result<PdfPageResult, String> {
        #[cfg(not(target_arch = "wasm32"))]
        {
            blocking(move || pdf::render_pdf_page(Path::new(&path), page_index, max_width))
                .await
                .map_err(|e| e.to_string())?
        }
        #[cfg(target_arch = "wasm32")]
        {
            pdf::render_pdf_page(Path::new(&path), page_index, max_width)
        }
    }

    /// Inspects a single file inside an archive (`.3mf`, `.zip`, `.7z`, `.tar.*`, `.rar`) for inline viewing.
    pub async fn inspect_archive_entry(
        archive_path: String,
        entry_name: String,
        max_bytes: u32,
        password: Option<String>,
        table_max_rows: Option<u32>,
    ) -> Result<FilePreviewResult, String> {
        #[cfg(not(target_arch = "wasm32"))]
        {
            blocking(move || {
                archive::inspect_archive_entry(
                    Path::new(&archive_path),
                    &entry_name,
                    max_bytes,
                    password.as_deref(),
                    table_max_rows,
                )
            })
            .await
            .map_err(|e| e.to_string())?
        }
        #[cfg(target_arch = "wasm32")]
        {
            archive::inspect_archive_entry(
                Path::new(&archive_path),
                &entry_name,
                max_bytes,
                password.as_deref(),
                table_max_rows,
            )
        }
    }

    /// Decode one archive member with the same verified read-only worker as a local file.
    pub async fn run_archive_preview_sidecar(
        plugin_id: String,
        entry_rel: String,
        archive_path: String,
        entry_name: String,
        request_json: String,
        password: Option<String>,
    ) -> Result<FilePreviewResult, String> {
        let inspect = move || {
            archive::with_plugin_entry(
                Path::new(&archive_path),
                &entry_name,
                password.as_deref(),
                |path| {
                    sidecar::run_preview_sidecar(&plugin_id, &entry_rel, path, &request_json, 20000)
                },
            )
        };
        #[cfg(not(target_arch = "wasm32"))]
        {
            blocking(inspect).await.map_err(|e| e.to_string())?
        }
        #[cfg(target_arch = "wasm32")]
        {
            inspect()
        }
    }

    /// Extracts an embedded thumbnail URL (`file:///...`) from supported container files (e.g. `.3mf`).
    pub async fn thumbnail_url(path: String) -> Option<String> {
        #[cfg(not(target_arch = "wasm32"))]
        {
            blocking(move || archive::extract_3mf_thumbnail(Path::new(&path)))
                .await
                .ok()
                .flatten()
        }
        #[cfg(target_arch = "wasm32")]
        {
            archive::extract_3mf_thumbnail(Path::new(&path))
        }
    }

    /// Extracts a single archive entry to a temporary file (preserving its filename & extension)
    /// so it can be launched with an external application.
    pub async fn extract_entry_to_temp(
        archive_path: String,
        entry_name: String,
        password: Option<String>,
    ) -> Result<String, String> {
        #[cfg(not(target_arch = "wasm32"))]
        {
            blocking(move || {
                archive::extract_entry_to_temp(
                    Path::new(&archive_path),
                    &entry_name,
                    password.as_deref(),
                )
            })
            .await
            .map_err(|e| e.to_string())?
        }
        #[cfg(target_arch = "wasm32")]
        {
            archive::extract_entry_to_temp(
                Path::new(&archive_path),
                &entry_name,
                password.as_deref(),
            )
        }
    }

    /// Inspects a `.3mf` container for embedded thumbnail, slicer/model metadata, and structure stats.
    pub async fn inspect_3mf_summary(path: String) -> Result<ThreeMfSummary, String> {
        #[cfg(not(target_arch = "wasm32"))]
        {
            blocking(move || archive::inspect_3mf_summary(Path::new(&path)))
                .await
                .map_err(|e| e.to_string())?
        }
        #[cfg(target_arch = "wasm32")]
        {
            archive::inspect_3mf_summary(Path::new(&path))
        }
    }

    /// Clears cached in-process 3D mesh buffers to reclaim memory when preview plugins are disabled.
    pub fn clear_mesh_cache() {
        model3d::clear_cached_meshes();
    }

    /// Executes an installed preview sidecar executable off the
    /// UI thread and returns its unified [`FilePreviewResult`] (including zero-copy GPU `mesh3d`).
    pub async fn run_preview_sidecar(
        plugin_id: String,
        entry_rel: String,
        target_file_path: String,
        request_json: String,
        timeout_ms: u32,
    ) -> Result<FilePreviewResult, String> {
        #[cfg(not(target_arch = "wasm32"))]
        {
            blocking(move || {
                sidecar::run_preview_sidecar(
                    &plugin_id,
                    &entry_rel,
                    &target_file_path,
                    &request_json,
                    timeout_ms,
                )
            })
            .await
            .map_err(|e| e.to_string())?
        }
        #[cfg(target_arch = "wasm32")]
        {
            sidecar::run_preview_sidecar(
                &plugin_id,
                &entry_rel,
                &target_file_path,
                &request_json,
                timeout_ms,
            )
        }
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
    fn raster_rejects_partial_and_preallocated_png_until_complete() {
        let root = make_temp_dir("partial_png");
        let path = root.join("test.PNG");
        let image = include_bytes!("../../../assets/icon.png");
        for len in [0, 12, image.len() / 2, image.len() - 1] {
            fs::write(&path, &image[..len]).unwrap();
            assert_eq!(raster::stamp(&path).unwrap(), None);
            fs::OpenOptions::new()
                .write(true)
                .open(&path)
                .unwrap()
                .set_len(image.len() as u64)
                .unwrap();
            assert_eq!(raster::stamp(&path).unwrap(), None);
        }
        fs::write(&path, image).unwrap();
        assert!(raster::stamp(&path).unwrap().is_some());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    #[cfg(windows)]
    fn raster_waits_for_the_png_writer_to_close() {
        let root = make_temp_dir("writing_png");
        let path = root.join("test.png");
        let mut writer = fs::File::create(&path).unwrap();
        writer
            .write_all(include_bytes!("../../../assets/icon-update.png"))
            .unwrap();
        assert_eq!(raster::stamp(&path).unwrap(), None);
        drop(writer);
        assert!(raster::stamp(&path).unwrap().is_some());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn raster_snapshot_rejects_a_replaced_file_even_when_size_and_mtime_match() {
        let root = make_temp_dir("overwritten_png");
        let path = root.join("test.png");
        let first = nsh_core::image::rgba_png(1, 1, &[255, 0, 0, 255]);
        let second = nsh_core::image::rgba_png(1, 1, &[0, 0, 255, 255]);
        assert_eq!(first.len(), second.len());
        fs::write(&path, &first).unwrap();
        let old = raster::stamp(&path).unwrap().unwrap();
        let stamp = fs::metadata(&path).unwrap().modified().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(30));
        fs::write(&path, &second).unwrap();
        fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(stamp)
            .unwrap();
        let new = raster::stamp(&path).unwrap().unwrap();
        assert_ne!(old, new);
        assert_eq!(raster::snapshot(&path, &old).unwrap(), None);
        assert_eq!(raster::snapshot(&path, &new).unwrap(), Some(second));
        fs::remove_dir_all(root).unwrap();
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
        let md_res = inspect::inspect(&md.to_string_lossy(), 8192, None).unwrap();
        assert_eq!(md_res.mode, PreviewMode::Markdown);
        assert!(md_res.content.contains("file:///"));
        assert!(md_res.content.contains("https://example.com/a.png"));

        // 2. CSV table
        let csv = root.join("data.csv");
        fs::write(
            &csv,
            "Name,Role,Score\nAlice,\"Lead, Eng\",98\nBob,Designer,95\n",
        )
        .unwrap();
        let csv_res = inspect::inspect(&csv.to_string_lossy(), 8192, None).unwrap();
        assert_eq!(csv_res.mode, PreviewMode::Table);
        let tbl = csv_res.table.unwrap();
        assert_eq!(tbl.headers, vec!["Name", "Role", "Score"]);
        assert_eq!(tbl.rows.len(), 2);
        assert_eq!(tbl.rows[0][1], "Lead, Eng");

        // 3. Binary -> Binary summary (no hex dump)
        let bin = root.join("blob.dat");
        fs::write(&bin, [0x4D, 0x5A, 0x00, 0x01, 0x41, 0x42]).unwrap();
        let bin_res = inspect::inspect(&bin.to_string_lossy(), 8192, None).unwrap();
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
        let zip_res = inspect::inspect(&zip_path.to_string_lossy(), 8192, None).unwrap();
        assert_eq!(zip_res.mode, PreviewMode::Binary);
        let zip_inner =
            archive::inspect_archive_entry(&zip_path, "hello.txt", 8192, None, None).unwrap();
        assert_eq!(zip_inner.mode, PreviewMode::Text);
        assert_eq!(zip_inner.content, "hi zip");

        // 5. Directory summary
        let dir_res = inspect::inspect(&root.to_string_lossy(), 8192, None).unwrap();
        assert_eq!(dir_res.mode, PreviewMode::Directory);

        // 6. Audio & Video classification
        let audio = root.join("track.mp3");
        fs::write(&audio, [0x49, 0x44, 0x33]).unwrap();
        let audio_res = inspect::inspect(&audio.to_string_lossy(), 8192, None).unwrap();
        assert_eq!(audio_res.mode, PreviewMode::Audio);
        assert!(audio_res.file_url.starts_with("file:///"));

        let video = root.join("clip.mp4");
        fs::write(&video, [0x00, 0x00, 0x00, 0x18]).unwrap();
        let video_res = inspect::inspect(&video.to_string_lossy(), 8192, None).unwrap();
        assert_eq!(video_res.mode, PreviewMode::Video);
        assert!(video_res.file_url.starts_with("file:///"));
        assert!(dir_res.child_count >= 5);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn formats_file_urls_and_image_extensions() {
        assert!(FilePreview::can_preview_image("PNG".into()));
        assert!(FilePreview::can_preview_image(".webp".into()));
        assert!(!FilePreview::can_preview_image("rs".into()));

        #[cfg(windows)]
        {
            assert_eq!(
                inspect::path_to_file_url(r"c:\Users\Demo User\pic+#1%.png"),
                "file:///C:/Users/Demo%20User/pic+%231%25.png"
            );
            assert_eq!(
                inspect::path_to_file_url(r"\\server\share\文档.png"),
                "file://server/share/%E6%96%87%E6%A1%A3.png"
            );
        }
        #[cfg(unix)]
        assert_eq!(
            inspect::path_to_file_url("/tmp/Demo User/pic+#1%.png"),
            "file:///tmp/Demo%20User/pic+%231%25.png"
        );
    }

    #[test]
    fn core_inspect_treats_3d_files_as_summary_without_plugin_and_parses_3mf() {
        let root = make_temp_dir("inspect_3mf_and_sidecar");

        // 1. Without the 3D plugin, core `inspect` returns Binary summary for `.stl` / `.obj` / `.glb`
        let stl = root.join("tri.stl");
        fs::write(
            &stl,
            "solid test\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 10 0 0\nvertex 0 20 5\nendloop\nendfacet\nendsolid test\n",
        )
        .unwrap();
        let stl_res = inspect::inspect(&stl.to_string_lossy(), 8192, None).unwrap();
        assert_eq!(stl_res.mode, PreviewMode::Binary);
        assert!(stl_res.model3d.is_none());

        // 2. `sidecar::parse_sidecar_stdout` decodes `mesh3d`, `kv`, and `markdown` responses
        let mut fake_mesh_stdout = Vec::new();
        fake_mesh_stdout.extend_from_slice(
            br#"{"ok":true,"kind":"mesh3d","vertexByteLen":36,"model":{"format":"STL","triangleCount":1,"vertexCount":3,"objectCount":1,"sizeX":10.0,"sizeY":20.0,"sizeZ":5.0,"heightYup":5.0,"quantScale":10.0,"unit":"mm","generator":"","thumbnailUrl":"","decimated":false,"renderedTriangles":1,"radius":11.5}}"#,
        );
        fake_mesh_stdout.push(b'\n');
        fake_mesh_stdout.extend_from_slice(&[0u8; 36]);
        let parsed_mesh = sidecar::parse_sidecar_stdout(&fake_mesh_stdout, 120.0).unwrap();
        assert_eq!(parsed_mesh.mode, PreviewMode::Model3d);
        let m = parsed_mesh.model3d.unwrap();
        assert_eq!(m.format, "STL");
        assert!(model3d::get_cached_mesh(m.mesh_id as u64).is_some());

        let kv_stdout = br#"{"ok":true,"kind":"kv","title":"Media Info","items":[{"label":"Codec","value":"H.265"}]}"#;
        let parsed_kv = sidecar::parse_sidecar_stdout(kv_stdout, 50.0).unwrap();
        assert_eq!(parsed_kv.mode, PreviewMode::KeyValue);
        assert_eq!(parsed_kv.kv_title, "Media Info");
        assert_eq!(parsed_kv.kv_items.unwrap()[0].value, "H.265");

        // 3. 3MF -> Archive mode (file list + inline XML inspection + embedded thumbnail)
        let threemf = root.join("part.3mf");
        {
            let file = fs::File::create(&threemf).unwrap();
            let mut zw = zip::ZipWriter::new(file);
            let opts = zip::write::SimpleFileOptions::default();
            zw.start_file("3D/3dmodel.model", opts).unwrap();
            zw.write_all(b"<?xml version=\"1.0\"?><model unit=\"millimeter\"></model>")
                .unwrap();
            zw.start_file("Metadata/thumbnail.png", opts).unwrap();
            zw.write_all(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
                .unwrap();
            zw.finish().unwrap();
        }
        let m3_res = inspect::inspect(&threemf.to_string_lossy(), 8192, None).unwrap();
        assert_eq!(m3_res.mode, PreviewMode::Binary);
        assert!(
            archive::extract_3mf_thumbnail(&threemf)
                .unwrap()
                .starts_with("file:///")
        );

        let entry_xml =
            archive::inspect_archive_entry(&threemf, "3D/3dmodel.model", 8192, None, None).unwrap();
        assert_eq!(entry_xml.mode, PreviewMode::Code);
        assert_eq!(entry_xml.language, "xml");
        assert!(entry_xml.content.contains("<model"));

        let entry_png =
            archive::inspect_archive_entry(&threemf, "Metadata/thumbnail.png", 8192, None, None)
                .unwrap();
        assert_eq!(entry_png.mode, PreviewMode::Image);
        assert!(entry_png.file_url.starts_with("file:///"));

        // 4. Streaming structural summary for huge `.model` XML
        let mut big_xml = String::from(
            "<model>\n  <resources>\n    <object id=\"1\">\n      <mesh>\n        <vertices>\n",
        );
        for i in 0..100 {
            big_xml.push_str(&format!("          <vertex x=\"{i}\" y=\"0\" z=\"0\"/>\n"));
        }
        big_xml.push_str("        </vertices>\n        <triangles>\n");
        for i in 0..80 {
            big_xml.push_str(&format!(
                "          <triangle v1=\"0\" v2=\"1\" v3=\"{i}\"/>\n"
            ));
        }
        big_xml.push_str("        </triangles>\n      </mesh>\n    </object>\n  </resources>\n  <build><item objectid=\"1\"/></build>\n</model>\n");

        let (summarized, orig_lines) = archive::summarize_large_model_xml(
            std::io::Cursor::new(big_xml.as_bytes()),
            5,
            64 * 1024,
        );
        assert_eq!(orig_lines, big_xml.lines().count() as u32);
        assert!(summarized.contains("95 more <vertex> elements omitted (total 100)"));
        assert!(summarized.contains("75 more <triangle> elements omitted (total 80)"));
        assert!(summarized.contains("</vertices>"));
        assert!(summarized.contains("<triangles>"));
        assert!(summarized.contains("<build><item objectid=\"1\"/></build>"));
        assert!(summarized.contains("</model>"));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn inspects_7z_entries_and_3mf_summary() {
        let root = make_temp_dir("inspect_7z_3mf");

        // 1. Create a 7z archive and test inline preview + temp extraction
        let stage = root.join("stage7z");
        fs::create_dir_all(stage.join("sub")).unwrap();
        fs::write(stage.join("sub").join("note.md"), "# Inside 7z\nHello").unwrap();

        let sz_path = root.join("bundle.7z");
        let mut writer = sevenz_rust2::ArchiveWriter::create(&sz_path).unwrap();
        let entry = sevenz_rust2::ArchiveEntry::from_path(
            stage.join("sub").join("note.md"),
            "sub/note.md".to_owned(),
        );
        let file = fs::File::open(stage.join("sub").join("note.md")).unwrap();
        writer.push_archive_entry(entry, Some(file)).unwrap();
        writer.finish().unwrap();

        let md_res =
            archive::inspect_archive_entry(&sz_path, "sub/note.md", 8192, None, None).unwrap();
        assert_eq!(md_res.mode, PreviewMode::Markdown);
        assert!(md_res.content.contains("# Inside 7z"));

        let temp_extracted = archive::extract_entry_to_temp(&sz_path, "sub/note.md", None).unwrap();
        assert!(Path::new(&temp_extracted).is_file());
        assert_eq!(
            fs::read_to_string(&temp_extracted).unwrap(),
            "# Inside 7z\nHello"
        );

        // 2. Create a .3mf package and inspect summary metadata + thumbnail + counts
        let threemf = root.join("print.3mf");
        {
            let file = fs::File::create(&threemf).unwrap();
            let mut zw = zip::ZipWriter::new(file);
            let opts = zip::write::SimpleFileOptions::default();
            zw.start_file("3D/3dmodel.model", opts).unwrap();
            zw.write_all(
                br#"<?xml version="1.0"?>
<model unit="millimeter">
  <metadata name="Title">Calibration Cube</metadata>
  <metadata name="Designer">Ada</metadata>
  <metadata name="Application">BambuStudio-01.09</metadata>
  <resources/>
</model>"#,
            )
            .unwrap();
            zw.start_file("Metadata/plate_1.png", opts).unwrap();
            zw.write_all(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
                .unwrap();
            zw.start_file("Metadata/plate_1.gcode", opts).unwrap();
            zw.write_all(b"G28\nG1 X10 Y10\n").unwrap();
            zw.start_file("Metadata/slice_info.config", opts).unwrap();
            zw.write_all(b"header=1").unwrap();
            zw.finish().unwrap();
        }

        let summary = archive::inspect_3mf_summary(&threemf).unwrap();
        assert_eq!(summary.title, "Calibration Cube");
        assert_eq!(summary.designer, "Ada");
        assert_eq!(summary.application, "BambuStudio-01.09");
        assert!(summary.thumbnail_url.starts_with("file:///"));
        assert_eq!(summary.model_count, 1);
        assert_eq!(summary.gcode_count, 1);
        assert_eq!(summary.image_count, 1);
        assert_eq!(summary.total_entries, 4);
        assert!(summary.has_models_dir);
        assert!(summary.has_metadata_dir);
        assert!(summary.total_uncompressed_bytes > 0.0);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn inspects_compressed_tar_entries_including_xz_and_images() {
        let root = make_temp_dir("inspect_tar_xz");
        let mut tar_bytes = Vec::new();
        {
            let mut builder = tar::Builder::new(&mut tar_bytes);
            let md_data = b"# Tar Preview\nFrom compressed tar";
            let mut md_hdr = tar::Header::new_gnu();
            md_hdr.set_size(md_data.len() as u64);
            md_hdr.set_mode(0o644);
            md_hdr.set_cksum();
            builder
                .append_data(&mut md_hdr, "./docs/readme.md", &md_data[..])
                .unwrap();

            let png_data = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
            let mut png_hdr = tar::Header::new_gnu();
            png_hdr.set_size(png_data.len() as u64);
            png_hdr.set_mode(0o644);
            png_hdr.set_cksum();
            builder
                .append_data(&mut png_hdr, "img/thumb.png", &png_data[..])
                .unwrap();
            builder.finish().unwrap();
        }

        // Write .tar.xz
        let txz_path = root.join("bundle.tar.xz");
        {
            let out = fs::File::create(&txz_path).unwrap();
            let mut writer =
                lzma_rust2::XzWriter::new(out, lzma_rust2::XzOptions::with_preset(6)).unwrap();
            writer.write_all(&tar_bytes).unwrap();
            writer.finish().unwrap();
        }

        let md_res =
            archive::inspect_archive_entry(&txz_path, "docs/readme.md", 8192, None, None).unwrap();
        assert_eq!(md_res.mode, PreviewMode::Markdown);
        assert!(md_res.content.contains("From compressed tar"));

        let img_res =
            archive::inspect_archive_entry(&txz_path, "img/thumb.png", 8192, None, None).unwrap();
        assert_eq!(img_res.mode, PreviewMode::Image);
        assert!(img_res.file_url.starts_with("file:///"));

        let temp_md = archive::extract_entry_to_temp(&txz_path, "docs/readme.md", None).unwrap();
        assert_eq!(
            fs::read_to_string(&temp_md).unwrap(),
            "# Tar Preview\nFrom compressed tar"
        );

        let _ = fs::remove_dir_all(&root);
    }
}
