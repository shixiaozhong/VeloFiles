use std::path::Path;

use nsh_core::prelude::*;

/// Rendered PDF page payload returned by `FilePreview.renderPdfPage`.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct PdfPageResult {
    /// Zero-based page index that was rendered.
    pub page_index: u32,
    /// Total number of pages in the PDF document.
    pub page_count: u32,
    /// `file:///` URL pointing to the rendered PNG image of this page.
    pub image_url: String,
    /// Rendered image width in pixels.
    pub width: u32,
    /// Rendered image height in pixels.
    pub height: u32,
}

/// Renders a single PDF page (`0`-based) to a cached PNG file and returns its `file:///` URL.
pub fn render_pdf_page(
    path: &Path,
    page_index: u32,
    max_width: u32,
) -> Result<PdfPageResult, String> {
    #[cfg(windows)]
    {
        render_pdf_page_windows(path, page_index, max_width)
    }

    #[cfg(not(windows))]
    {
        let _ = (path, page_index, max_width);
        Err("PDF preview is currently supported on Windows.".to_owned())
    }
}

#[cfg(windows)]
fn render_pdf_page_windows(
    path: &Path,
    page_index: u32,
    max_width: u32,
) -> Result<PdfPageResult, String> {
    use std::collections::hash_map::DefaultHasher;
    use std::fs;
    use std::hash::{Hash, Hasher};
    use std::time::UNIX_EPOCH;

    use windows::Data::Pdf::{PdfDocument, PdfPageRenderOptions};
    use windows::Storage::StorageFile;
    use windows::Storage::Streams::{DataReader, InMemoryRandomAccessStream};
    use windows::core::HSTRING;

    use crate::inspect::path_to_file_url;

    let canonical = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    let clean_path = canonical
        .to_string_lossy()
        .strip_prefix(r"\\?\")
        .map(str::to_owned)
        .unwrap_or_else(|| canonical.to_string_lossy().into_owned());

    let hpath = HSTRING::from(&clean_path);
    let file = StorageFile::GetFileFromPathAsync(&hpath)
        .map_err(|e| format!("Cannot open PDF file: {e}"))?
        .join()
        .map_err(|e| format!("Cannot access PDF file: {e}"))?;

    let doc = PdfDocument::LoadFromFileAsync(&file)
        .map_err(|e| format!("Cannot load PDF document: {e}"))?
        .join()
        .map_err(|e| format!("Invalid or password-protected PDF: {e}"))?;

    let page_count = doc
        .PageCount()
        .map_err(|e| format!("Cannot read PDF page count: {e}"))?;
    if page_count == 0 {
        return Err("PDF document has no pages.".to_owned());
    }

    let clamped_index = page_index.min(page_count - 1);
    let page = doc
        .GetPage(clamped_index)
        .map_err(|e| format!("Cannot open PDF page {}: {e}", clamped_index + 1))?;

    let size = page
        .Size()
        .map_err(|e| format!("Cannot read PDF page size: {e}"))?;
    let target_w = max_width.clamp(480, 1800);
    let render_w = if size.Width > 0.0 {
        ((size.Width * 2.0) as u32).clamp(600, target_w)
    } else {
        target_w
    };
    let render_h = if size.Width > 0.0 && size.Height > 0.0 {
        ((render_w as f32) * (size.Height / size.Width))
            .round()
            .max(1.0) as u32
    } else {
        render_w
    };

    // Build deterministic cache path keyed by canonical path + mtime + page + width
    let mtime = fs::metadata(&canonical)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let mut hasher = DefaultHasher::new();
    clean_path.hash(&mut hasher);
    mtime.hash(&mut hasher);
    clamped_index.hash(&mut hasher);
    render_w.hash(&mut hasher);
    let cache_dir = std::env::temp_dir().join("nsh-file-preview-pdf");
    let _ = fs::create_dir_all(&cache_dir);
    let out_file = cache_dir.join(format!("{:016x}_p{}.png", hasher.finish(), clamped_index));

    if !out_file.is_file() {
        let options = PdfPageRenderOptions::new()
            .map_err(|e| format!("Cannot create PDF render options: {e}"))?;
        options
            .SetDestinationWidth(render_w)
            .map_err(|e| format!("Cannot set PDF render width: {e}"))?;

        let stream = InMemoryRandomAccessStream::new()
            .map_err(|e| format!("Cannot allocate PDF render stream: {e}"))?;
        page.RenderWithOptionsToStreamAsync(&stream, &options)
            .map_err(|e| format!("PDF render failed: {e}"))?
            .join()
            .map_err(|e| format!("PDF render failed: {e}"))?;

        let byte_len = stream
            .Size()
            .map_err(|e| format!("Cannot read PDF stream size: {e}"))?
            as u32;
        let input = stream
            .GetInputStreamAt(0)
            .map_err(|e| format!("Cannot seek PDF stream: {e}"))?;
        let reader = DataReader::CreateDataReader(&input)
            .map_err(|e| format!("Cannot create PDF stream reader: {e}"))?;
        reader
            .LoadAsync(byte_len)
            .map_err(|e| format!("Cannot load PDF bytes: {e}"))?
            .join()
            .map_err(|e| format!("Cannot load PDF bytes: {e}"))?;

        let mut buf = vec![0u8; byte_len as usize];
        reader
            .ReadBytes(&mut buf)
            .map_err(|e| format!("Cannot copy PDF bytes: {e}"))?;

        fs::write(&out_file, &buf).map_err(|e| format!("Cannot write cached PDF preview: {e}"))?;
    }

    Ok(PdfPageResult {
        page_index: clamped_index,
        page_count,
        image_url: path_to_file_url(&out_file.to_string_lossy()),
        width: render_w,
        height: render_h,
    })
}
