//! A separate bounded pipe for service I/O. No paths, command lines or file
//! operations are implicitly authorized by possession of the pipe.
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
};
#[cfg(feature = "host")]
pub mod host;
#[cfg(feature = "host")]
mod locks;
#[cfg(feature = "host")]
pub mod tool;

/// Detected host tool environment details.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolEnvironment {
    /// Whether a working tool executable is available.
    pub available: bool,
    /// Parsed tool version string (e.g. `"2.47.1.windows.1"`), or empty when unavailable.
    pub version: String,
    /// Resolved executable path (or `"git"`), or empty when unavailable.
    pub executable_path: String,
    /// Diagnostic error message when unavailable.
    pub error: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub enum Op {
    List(u64, PathBuf),
    Next(u64),
    Probe(bool),
    Root(PathBuf),
    Marker(PathBuf),
    Fingerprint(PathBuf),
    MetadataDir(PathBuf),
    Query(PathBuf, u64),
    Watch(PathBuf),
}

#[derive(Serialize, Deserialize)]
pub struct Item {
    pub name: String,
    pub dir: bool,
    pub size: u64,
    pub modified_ms: u64,
    pub hidden: bool,
    pub protected: bool,
    pub custom_icon: bool,
    pub link: bool,
}

pub fn item(entry: fs::DirEntry) -> io::Result<Item> {
    let meta = entry.metadata()?;
    let name = entry.file_name().to_string_lossy().into_owned();
    #[cfg(windows)]
    let attrs = {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes()
    };
    #[cfg(not(windows))]
    let attrs = if name.starts_with('.') { 2u32 } else { 0 };
    Ok(Item {
        name,
        dir: meta.is_dir(),
        size: meta.len(),
        modified_ms: meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map_or(0, |t| t.as_millis() as u64),
        hidden: attrs & 2 != 0,
        protected: attrs & 6 == 6,
        custom_icon: meta.is_dir() && attrs & 5 != 0,
        link: meta.is_symlink() || attrs & 0x400 != 0,
    })
}
pub type Page = (Vec<Item>, bool);
type Reply = Result<serde_json::Value, String>;

fn send(mut out: impl Write, v: &impl Serialize) -> io::Result<()> {
    let bytes = serde_json::to_vec(v)?;
    if bytes.len() > 32 * 1024 * 1024 {
        return Err(io::Error::other("Broker reply too large"));
    }
    out.write_all(&(bytes.len() as u32).to_le_bytes())?;
    out.write_all(&bytes)?;
    out.flush()
}

fn receive<T: DeserializeOwned>(mut input: impl Read, max: usize) -> io::Result<T> {
    let mut len = [0; 4];
    input.read_exact(&mut len)?;
    let size = u32::from_le_bytes(len) as usize;
    if size == 0 || size > max {
        return Err(io::Error::other("Invalid broker frame"));
    }
    let mut bytes = vec![0; size];
    input.read_exact(&mut bytes)?;
    Ok(serde_json::from_slice(&bytes)?)
}

#[cfg(windows)]
fn exchange(op: Op) -> io::Result<Reply> {
    use std::{
        collections::HashMap,
        fs::File,
        os::windows::io::FromRawHandle,
        sync::{Arc, Mutex, OnceLock, mpsc},
    };
    type Waiters = Arc<Mutex<HashMap<u64, mpsc::Sender<Reply>>>>;
    struct Channel {
        writer: Mutex<(u64, File)>,
        waiters: Waiters,
    }
    static CHANNEL: OnceLock<Option<Channel>> = OnceLock::new();
    let channel = CHANNEL
        .get_or_init(|| {
            let raw = std::env::var("VELOFILES_BROKER").ok()?;
            let (a, b) = raw.split_once(',')?;
            let (a, b) = (a.parse::<usize>().ok()?, b.parse::<usize>().ok()?);
            if a == b || a < 4 || b < 4 {
                return None;
            }
            // The launcher supplies two distinct, exclusively inherited pipe ends.
            let (mut reader, writer) =
                unsafe { (File::from_raw_handle(a as _), File::from_raw_handle(b as _)) };
            let waiters: Waiters = Default::default();
            let pending = waiters.clone();
            std::thread::Builder::new()
                .name("broker-replies".into())
                .spawn(move || {
                    while let Ok((id, response)) =
                        receive::<(u64, Reply)>(&mut reader, 32 * 1024 * 1024)
                    {
                        if let Some(tx) = pending.lock().unwrap().remove(&id) {
                            let _ = tx.send(response);
                        }
                    }
                    pending.lock().unwrap().clear();
                })
                .ok()?;
            Some(Channel {
                writer: Mutex::new((0, writer)),
                waiters,
            })
        })
        .as_ref()
        .ok_or_else(|| io::Error::other("Missing AppContainer broker"))?;
    let (tx, rx) = mpsc::channel();
    let mut pair = channel
        .writer
        .lock()
        .map_err(|_| io::Error::other("Broker disconnected"))?;
    pair.0 += 1;
    let id = pair.0;
    channel.waiters.lock().unwrap().insert(id, tx);
    let sent = send(&mut pair.1, &(id, op));
    drop(pair);
    let result = sent.and_then(|_| {
        rx.recv_timeout(std::time::Duration::from_secs(65))
            .map_err(|_| io::Error::other("Broker disconnected or timed out"))
    });
    if result.is_err() {
        channel.waiters.lock().unwrap().remove(&id);
    }
    result
}

pub fn call<T: DeserializeOwned>(op: Op) -> Result<T, String> {
    #[cfg(windows)]
    {
        serde_json::from_value(exchange(op).map_err(|e| e.to_string())??).map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    {
        let _ = op;
        Err("Requires Windows".into())
    }
}

pub fn directory(
    id: u64,
    path: &Path,
) -> Result<impl Iterator<Item = Result<Item, String>> + use<>, String> {
    let (items, mut more): Page = call(Op::List(id, path.into()))?;
    let mut page = items.into_iter();
    Ok(std::iter::from_fn(move || {
        if let Some(x) = page.next() {
            return Some(Ok(x));
        }
        if !more {
            return None;
        }
        match call::<Page>(Op::Next(id)) {
            Ok((items, again)) => {
                more = again;
                page = items.into_iter();
                page.next().map(Ok)
            }
            Err(err) => {
                more = false;
                Some(Err(err))
            }
        }
    }))
}
