use crate::types::FileKind;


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
