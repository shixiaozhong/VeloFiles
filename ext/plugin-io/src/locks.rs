use std::{fs, path::Path};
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

#[cfg(test)]
mod tests {
    use super::*;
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
