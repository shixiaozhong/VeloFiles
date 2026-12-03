//! OS Shell integration nshm crate (`os-shell`).
//!
//! Exports [`OsShell`] to TSX for Recycle Bin / Trash, mounted drives & capacity,
//! native Windows shell file icons, and launching files with default system apps.

mod drives;
mod icons;
mod open;
mod quick_access;
mod trash;

use nsh_core::prelude::*;

pub use drives::DriveInfo;
pub use quick_access::PinnedFolder;

/// Exports the `os-shell` native module to TSX.
#[native_module("os-shell")]
fn native(registry: &mut Registry) {
    registry.module::<OsShell>();
}

/// Operating system shell integration helpers.
#[module]
pub struct OsShell;

#[module]
impl OsShell {
    /// Lists mounted drives / root volumes with capacity and free space.
    pub fn drives() -> Vec<DriveInfo> {
        drives::list_drives()
    }

    /// Moves all files and folders in `paths` to the system Recycle Bin / Trash, returning the count moved.
    pub fn trash_entries(paths: Vec<String>) -> Result<u32, String> {
        trash::trash_entries(paths)
    }

    /// Returns a `data:image/png;base64,...` URI for the OS native shell icon of a file or folder.
    ///
    /// On Windows this queries `SHGetFileInfoW` and caches icons per extension (or per path for `.exe`/`.ico`/`.lnk`).
    /// Returns `null` when unavailable.
    pub fn system_icon(path: String, is_dir: bool, extension: String) -> Option<String> {
        icons::extract_system_icon(&path, is_dir, &extension)
    }

    /// Opens `path` with the operating system's default application.
    pub fn open_external(path: String) -> Result<(), String> {
        open::open_external(&path)
    }

    /// Opens the OS native "Open with…" application chooser dialog for `path`.
    pub fn open_with_dialog(path: String) -> Result<(), String> {
        open::open_with_dialog(&path)
    }

    /// Launches the system terminal rooted at `path` (or its parent folder if `path` is a file).
    pub fn open_in_terminal(path: String) -> Result<(), String> {
        open::open_in_terminal(&path)
    }

    /// Opens a file or folder in Visual Studio Code.
    pub fn open_in_vs_code(path: String) -> Result<(), String> {
        open::open_in_vscode(&path)
    }

    /// Reads pinned filesystem folders from Windows File Explorer's Quick Access namespace.
    pub async fn windows_quick_access() -> Result<Vec<PinnedFolder>, String> {
        quick_access::read_windows_quick_access()
    }

    /// Returns the last-modified timestamp (ms) of Windows Quick Access's Jump List file
    /// for lightweight change detection, or `0` when unavailable.
    pub fn windows_quick_access_mtime() -> f64 {
        quick_access::quick_access_file_mtime_ms()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_double_null_utf16_for_shell_op() {
        let buf = trash::format_double_null_utf16(&["C:\\a".to_owned(), "C:\\b".to_owned()]);
        assert_eq!(buf[buf.len() - 1], 0);
        assert_eq!(buf[buf.len() - 2], 0);
        assert_eq!(
            OsShell::trash_entries(vec!["Z:\\definitely_nonexistent_nsh_file".to_owned()]).unwrap(),
            0
        );
    }

    #[test]
    fn encodes_png_and_extracts_windows_folder_icon() {
        let uri = icons::encode_rgba_to_png_data_uri(2, 2, &[255u8; 16]);
        assert!(uri.starts_with("data:image/png;base64,iVBORw0KGgo"));
        #[cfg(windows)]
        {
            let icon = OsShell::system_icon("C:\\".to_owned(), true, String::new());
            assert!(
                icon.as_deref()
                    .unwrap_or("")
                    .starts_with("data:image/png;base64,iVBORw0KGgo")
            );
        }
    }

    #[test]
    fn parses_quick_access_tsv_and_deduplicates() {
        let raw = "3mf\tD:\\Work\\3mf\r\n3mf\tD:\\Work\\3mf\\\r\nUI\tF:\\Design\\UI\r\n";
        let items = quick_access::parse_quick_access_output(raw);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].label, "3mf");
        assert_eq!(items[0].path, r"D:\Work\3mf");
        assert_eq!(items[1].label, "UI");
    }
}
