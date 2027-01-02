//! Low-volume lifecycle diagnostics. Never enqueue paths, queries, file IDs or
//! raw OS errors. Slow or unavailable logging must not stall the corpus lock.
use std::time::{Instant, SystemTime, UNIX_EPOCH};

fn line(root: &str, event: std::fmt::Arguments<'_>) -> String {
    let drive = match root.as_bytes() {
        [c, b':', b'\\'] if c.is_ascii_alphabetic() => c.to_ascii_uppercase() as char,
        _ => '?',
    };
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    format!(
        "{timestamp} service={} drive={drive} {event}\n",
        crate::service_ipc::SERVICE_RELEASE
    )
}

pub(crate) fn record(root: &str, event: std::fmt::Arguments<'_>) {
    let message = line(root, event);
    #[cfg(any(test, feature = "service-tests"))]
    eprint!("{message}");
    #[cfg(not(any(test, feature = "service-tests")))]
    {
        use std::sync::{OnceLock, mpsc};
        static LOG: OnceLock<mpsc::SyncSender<String>> = OnceLock::new();
        let tx = LOG.get_or_init(|| {
            let (tx, rx) = mpsc::sync_channel::<String>(128);
            let _ = std::thread::Builder::new()
                .name("index-log".into())
                .spawn(move || {
                    for message in rx {
                        if let Some(dir) = crate::mft::snapshot::cache_dir("logs") {
                            let _ = append(&dir, &message, 512 * 1024);
                        }
                    }
                });
            tx
        });
        let _ = tx.try_send(message);
    }
}

#[cfg(any(test, not(feature = "service-tests")))]
fn append(dir: &std::path::Path, message: &str, limit: u64) -> std::io::Result<()> {
    use std::fs::{self, OpenOptions};
    use std::io::Write;
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use windows::Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT,
    };
    let path = dir.join("index.log");
    let open = || {
        OpenOptions::new()
            .create(true)
            .append(true)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
            .open(&path)
    };
    let mut file = open()?;
    let meta = file.metadata()?;
    if !meta.is_file() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
        return Ok(());
    }
    if meta.len().saturating_add(message.len() as u64) > limit {
        drop(file);
        fs::rename(&path, dir.join("index.log.1"))?;
        file = OpenOptions::new().write(true).create_new(true).open(path)?;
    }
    file.write_all(message.as_bytes())
}

/// Track the failure stage even on early returns from snapshot decoding.
pub(crate) struct Snapshot<'a> {
    root: &'a str,
    kind: &'static str,
    start: Instant,
    pub outcome: &'static str,
}

impl<'a> Snapshot<'a> {
    pub fn new(root: &'a str, kind: &'static str) -> Self {
        Self {
            root,
            kind,
            start: Instant::now(),
            outcome: "no_checkpoint",
        }
    }
    pub fn reading(&mut self, path: &std::path::Path) {
        self.outcome = match path.try_exists() {
            Ok(true) => "read_or_validation_failed",
            Ok(false) => "missing",
            Err(_) => "inaccessible",
        };
    }
}

impl Drop for Snapshot<'_> {
    fn drop(&mut self) {
        record(
            self.root,
            format_args!(
                "snapshot={} outcome={} elapsed_ms={}",
                self.kind,
                self.outcome,
                self.start.elapsed().as_millis()
            ),
        );
    }
}

#[cfg(test)]
#[test]
fn log_omits_paths_and_keeps_one_backup() {
    let msg = line(r"F:\private-name", format_args!("begin"));
    assert!(!msg.contains("private-name"));
    assert!(line("f:\\", format_args!("ready")).contains("drive=F "));
    let dir = std::env::temp_dir().join(format!("vf-index-log-{}", std::process::id()));
    std::fs::create_dir(&dir).unwrap();
    for message in ["one\n", "two\n", "new\n"] {
        append(&dir, message, 4).unwrap();
    }
    for (name, expected) in [("index.log", "new\n"), ("index.log.1", "two\n")] {
        let p = dir.join(name);
        assert_eq!(std::fs::read_to_string(&p).unwrap(), expected);
        std::fs::remove_file(p).unwrap();
    }
    std::fs::remove_dir(dir).unwrap();
}
