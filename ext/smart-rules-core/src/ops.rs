use crate::types::FileKind;
use std::fs;

pub(crate) fn classify_kind(is_dir: bool, ext: &str) -> FileKind {
    if is_dir {
        return FileKind::Folder;
    }
    match ext {
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "bmp" | "ico" | "heic" | "avif" => {
            FileKind::Image
        }
        "rs" | "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" | "py" | "go" | "c" | "cc" | "cpp"
        | "h" | "hpp" | "java" | "cs" | "swift" | "kt" | "rb" | "php" | "json" | "toml"
        | "yaml" | "yml" | "xml" | "html" | "css" | "scss" | "sql" | "sh" | "ps1" | "bat"
        | "cmd" | "lock" | "ini" | "cfg" => FileKind::Code,
        "md" | "txt" | "pdf" | "doc" | "docx" | "rtf" | "odt" | "xls" | "xlsx" | "csv" | "ppt"
        | "pptx" | "log" => FileKind::Document,
        "zip" | "tar" | "gz" | "tgz" | "bz2" | "xz" | "7z" | "rar" | "zst" => FileKind::Archive,
        "mp3" | "wav" | "flac" | "aac" | "m4a" | "ogg" | "opus" => FileKind::Audio,
        // Video containers. Windows Explorer lists these as video, and third-party codec and
        // thumbnail packs (K-Lite, Icaros, FFmpeg-based providers, ...) register poster providers
        // for many more, so this covers every widely used container family instead of the handful
        // NSH's own `<Video>` renderer can play. Note that `ts` stays a TypeScript file.
        "mp4" | "m4v" | "mov" | "qt" | "mkv" | "mk3d" | "webm" | "avi" | "divx" | "xvid"
        | "wmv" | "asf" | "dvr-ms" | "wtv" | "flv" | "f4v" | "mpg" | "mpeg" | "mpe" | "m1v"
        | "m2v" | "m2p" | "m2t" | "mts" | "m2ts" | "vob" | "evo" | "ogv" | "ogm" | "rm"
        | "rmvb" | "rv" | "3gp" | "3g2" | "amv" | "mxf" | "braw" | "r3d" | "dv" | "hdv" | "tod"
        | "dav" | "h264" | "h265" | "264" | "265" | "hevc" | "avc" | "nsv" | "ivf" | "y4m"
        | "mvi" | "roq" => FileKind::Video,
        "exe" | "msi" | "dll" | "so" | "dylib" | "app" | "bin" | "deb" | "rpm" => {
            FileKind::Executable
        }
        _ => FileKind::File,
    }
}

pub(crate) fn is_protected_system_entry(meta: Option<&fs::Metadata>) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
        const FILE_ATTRIBUTE_SYSTEM: u32 = 0x4;
        const SUPER_HIDDEN: u32 = FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM;
        if let Some(m) = meta {
            return (m.file_attributes() & SUPER_HIDDEN) == SUPER_HIDDEN;
        }
    }
    let _ = meta;
    false
}

pub(crate) fn has_custom_folder_icon(is_dir: bool, meta: Option<&fs::Metadata>) -> Option<bool> {
    if !is_dir {
        return None;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_READONLY: u32 = 0x1;
        const FILE_ATTRIBUTE_SYSTEM: u32 = 0x4;
        if let Some(m) = meta {
            if (m.file_attributes() & (FILE_ATTRIBUTE_READONLY | FILE_ATTRIBUTE_SYSTEM)) != 0 {
                return Some(true);
            }
        }
    }
    let _ = meta;
    None
}

pub(crate) fn is_entry_hidden(name: &str, meta: Option<&fs::Metadata>) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
        let _ = name;
        if let Some(m) = meta {
            return (m.file_attributes() & FILE_ATTRIBUTE_HIDDEN) != 0;
        }
        false
    }
    #[cfg(not(windows))]
    {
        let _ = meta;
        name.starts_with('.')
    }
}
