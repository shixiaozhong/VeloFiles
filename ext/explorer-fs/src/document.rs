//! Starter content for the New menu. Build it before reserving the destination
//! so a missing shortcut target never leaves an empty file.
use std::path::Path;

pub fn create_document(parent: &str, name: &str, target: &str) -> Result<String, String> {
    #[cfg(not(windows))]
    let _ = target;
    let ext = Path::new(name.trim())
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let generated;
    let bytes: &[u8] = match ext.as_str() {
        "docx" => include_bytes!("templates/blank.docx"),
        "xlsx" => include_bytes!("templates/blank.xlsx"),
        "pptx" => include_bytes!("templates/blank.pptx"),
        "json" => b"{}\r\n",
        "csv" => b"\xef\xbb\xbf", // Excel recognizes UTF-8 with a BOM.
        "bmp" => {
            generated = blank_bitmap();
            &generated
        }
        #[cfg(windows)]
        "lnk" => {
            generated = shortcut(target)?;
            &generated
        }
        _ => return Err("Unsupported document type.".into()),
    };
    crate::ops::create_file_with_contents(parent, name, bytes)
}

fn blank_bitmap() -> Vec<u8> {
    // A 24-bit white canvas. At 800 pixels each row is DWORD aligned.
    let (width, height) = (800_u32, 600_u32);
    let size = 54 + width * height * 3;
    let mut data = vec![0; 54];
    data[..2].copy_from_slice(b"BM");
    data[2..6].copy_from_slice(&size.to_le_bytes());
    data[10] = 54;
    data[14] = 40;
    data[18..22].copy_from_slice(&width.to_le_bytes());
    data[22..26].copy_from_slice(&height.to_le_bytes());
    data[26] = 1;
    data[28] = 24;
    data.resize(size as usize, 255);
    data
}

#[cfg(windows)]
fn shortcut(target: &str) -> Result<Vec<u8>, String> {
    use windows::Win32::System::Com::{
        CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx,
        CoUninitialize, IPersistStream, STREAM_SEEK_END, STREAM_SEEK_SET,
    };
    use windows::Win32::UI::Shell::{IShellLinkW, SHCreateMemStream, ShellLink};
    use windows::core::{Interface, PCWSTR};

    let path = Path::new(target);
    if !path.is_absolute() || !path.exists() {
        return Err("Invalid shortcut target.".into());
    }
    let wide: Vec<u16> = target.encode_utf16().chain([0]).collect();
    // Persist to memory, not directly via IPersistFile::Save (which overwrites).
    // Use a separate apartment so the caller's COM model doesn't matter.
    std::thread::spawn(move || unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
        let result = (|| -> windows::core::Result<Vec<u8>> {
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
            link.SetPath(PCWSTR(wide.as_ptr()))?;
            let persist: IPersistStream = link.cast()?;
            let stream = SHCreateMemStream(None).ok_or_else(windows::core::Error::from_win32)?;
            persist.Save(&stream, true)?;
            let mut size = 0;
            stream.Seek(0, STREAM_SEEK_END, Some(&mut size))?;
            stream.Seek(0, STREAM_SEEK_SET, None)?;
            let mut data = vec![0u8; size as usize];
            let mut read = 0;
            stream
                .Read(data.as_mut_ptr().cast(), data.len() as u32, Some(&mut read))
                .ok()?;
            if read == 0 || u64::from(read) != size {
                return Err(windows::Win32::Foundation::E_FAIL.into());
            }
            Ok(data)
        })();
        CoUninitialize();
        result
    })
    .join()
    .map_err(|_| "Could not create shortcut.".to_owned())?
    .map_err(|e| format!("Could not create file: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn new_documents_have_valid_content_and_do_not_overwrite() {
        let dir = crate::tests::make_temp_dir("new_documents");
        let parent = dir.to_str().unwrap();
        for (name, part) in [
            ("blank.docx", "word/document.xml"),
            ("blank.xlsx", "xl/worksheets/sheet1.xml"),
            ("blank.pptx", "ppt/slides/slide1.xml"),
        ] {
            let path = create_document(parent, name, "").unwrap();
            let mut zip = zip::ZipArchive::new(fs::File::open(path).unwrap()).unwrap();
            assert!(zip.by_name(part).unwrap().size() > 0);
            assert!(zip.by_name("[Content_Types].xml").is_ok());
        }
        let bitmap = fs::read(create_document(parent, "image.bmp", "").unwrap()).unwrap();
        assert_eq!(&bitmap[..2], b"BM");
        assert_eq!(bitmap.len(), 54 + 800 * 600 * 3);
        let json = create_document(parent, "test.JSON", "").unwrap();
        assert_eq!(fs::read(&json).unwrap(), b"{}\r\n");
        fs::write(&json, b"keep").unwrap();
        assert!(create_document(parent, "test.JSON", "").is_err());
        assert_eq!(fs::read(json).unwrap(), b"keep");
        assert!(create_document(parent, "../test.docx", "").is_err());
        assert!(create_document(parent, "invalid.lnk", "not a path").is_err());
        assert!(!dir.join("invalid.lnk").exists());
        fs::remove_dir_all(dir).unwrap();
    }
}
