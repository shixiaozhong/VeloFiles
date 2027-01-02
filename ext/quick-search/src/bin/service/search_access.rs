// Never open a search result with the service token. The scanner only ranks
// in-memory records. Filesystem probes run on the impersonating pipe thread.
use super::*;
use quick_search::{SearchHit, svc_runtime::as_client};
use std::collections::HashSet;
use std::os::windows::fs::MetadataExt;
use windows::Wdk::Foundation::OBJECT_ATTRIBUTES;
use windows::Wdk::Storage::FileSystem::{
    FILE_DIRECTORY_FILE, FILE_NON_DIRECTORY_FILE, FILE_OPEN, FILE_OPEN_NO_RECALL,
    FILE_OPEN_REPARSE_POINT, NtCreateFile,
};
use windows::Win32::Foundation::UNICODE_STRING;
use windows::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_LIST_DIRECTORY, FILE_READ_ATTRIBUTES, FILE_READ_DATA,
    FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
};
use windows::Win32::System::IO::IO_STATUS_BLOCK;

// Open one exact component relative to a previously checked directory handle.
// No backup intent, DOS device aliases, traversal through a junction, or file reads.
fn open_component(parent: Option<&File>, name: &str, directory: bool) -> Option<File> {
    let mut wide: Vec<_> = name.encode_utf16().collect();
    let bytes = u16::try_from(wide.len() * 2).ok()?;
    let mut name = UNICODE_STRING {
        Buffer: PWSTR(wide.as_mut_ptr()),
        Length: bytes,
        MaximumLength: bytes,
    };
    let attrs = OBJECT_ATTRIBUTES {
        Length: size_of::<OBJECT_ATTRIBUTES>() as u32,
        RootDirectory: parent
            .map(|f| HANDLE(f.as_raw_handle()))
            .unwrap_or_default(),
        ObjectName: &mut name,
        ..Default::default()
    };
    let mut handle = HANDLE::default();
    let mut io = IO_STATUS_BLOCK::default();
    let (access, kind) = if directory {
        (FILE_LIST_DIRECTORY, FILE_DIRECTORY_FILE)
    } else {
        // FILE_OPEN_NO_RECALL is invalid with FILE_DIRECTORY_FILE.
        (
            FILE_READ_DATA,
            FILE_NON_DIRECTORY_FILE | FILE_OPEN_NO_RECALL,
        )
    };
    unsafe {
        NtCreateFile(
            &mut handle,
            access | FILE_READ_ATTRIBUTES,
            &attrs,
            &mut io,
            None,
            Default::default(),
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            FILE_OPEN,
            kind | FILE_OPEN_REPARSE_POINT,
            None,
            0,
        )
        .ok()
        .ok()?;
    }
    if handle.is_invalid() {
        return None;
    }
    let file = unsafe { File::from_raw_handle(handle.0) };
    (file.metadata().ok()?.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 == 0).then_some(file)
}

fn visible(dirs: &mut HashMap<String, Option<File>>, hit: &SearchHit) -> bool {
    let path = &hit.path;
    let Some(root) = path.get(..3) else {
        return false;
    };
    if !root.as_bytes()[0].is_ascii_alphabetic() || !root.ends_with(":\\") {
        return false;
    }
    let mut parts = path[3..].split('\\').peekable();
    let mut prefix = root;
    if dirs.len() >= 512 {
        dirs.clear();
    }
    dirs.entry(root.into())
        .or_insert_with(|| open_component(None, &format!(r"\GLOBAL??\{root}"), true));
    for depth in 0..512 {
        let Some(part) = parts.next() else {
            return false;
        };
        if matches!(part, "" | "." | "..") || part.contains([':', '/', '\0']) {
            return false;
        }
        let Some(parent) = dirs.get(prefix).and_then(Option::as_ref) else {
            return false;
        };
        if parts.peek().is_none() {
            return hit.name == part
                && open_component(Some(parent), part, hit.kind == "folder").is_some();
        }
        let end = prefix.len() + usize::from(depth > 0) + part.len();
        prefix = &path[..end];
        if !dirs.contains_key(prefix) {
            let dir = open_component(Some(parent), part, true);
            dirs.insert(prefix.to_owned(), dir);
        }
    }
    false
}

impl SharedService {
    pub(super) fn visible_hits(
        &self,
        client: &File,
        query: &str,
        scope: &str,
        current_dir: &str,
        limit: usize,
        cancelled: &(dyn Fn() -> bool + Sync),
    ) -> (Vec<SearchHit>, f64, u32) {
        let parsed = parse_query(query, scope);
        let empty_mru = HashMap::new();
        let mut queue_ms = 0.0;
        let mut window = (2 * limit).max(64);
        let mut denied = HashSet::new();
        // Bound both CPU and handles on broad searches in inaccessible trees.
        // Widen only if hidden candidates crowded out accessible results.
        let started = Instant::now();
        let stop = || cancelled() || started.elapsed() >= Duration::from_secs(4);
        loop {
            let (batch, waited, total) = {
                let guard = self.corpus.read().unwrap_or_else(|e| e.into_inner());
                let total = guard.volumes.iter().map(|v| v.live_count).sum();
                let (batch, waited) = search_volumes_raw(
                    &guard.volumes,
                    &empty_mru,
                    &parsed,
                    current_dir,
                    window,
                    &stop,
                );
                (batch, waited, total)
            };
            queue_ms += waited;
            let exhausted = batch.len() < window;
            // Scope both the token and the directory-handle cache to this batch.
            // Never hold a corpus lock during filesystem I/O.
            let checked = as_client(client, || {
                let mut dirs = HashMap::new();
                let mut hits = Vec::new();
                for hit in batch {
                    if stop() || hits.len() == limit {
                        break;
                    }
                    if denied.contains(&hit.path) {
                        continue;
                    }
                    if visible(&mut dirs, &hit) {
                        hits.push(hit);
                    } else {
                        denied.insert(hit.path);
                    }
                }
                Some(hits)
            });
            let Some(hits) = checked else {
                return (Vec::new(), queue_ms, total);
            };
            if hits.len() == limit || exhausted || stop() || window >= 4096 {
                return (hits, queue_ms, total);
            }
            window = (window * 4).min(4096);
        }
    }
}
