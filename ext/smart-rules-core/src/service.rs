//! NDJSON service. Scans run off the request loop so polling never waits on disk I/O.
use crate::{
    query_smart_collection,
    types::{SmartQueryRequest, SmartQueryResult},
    validate_smart_regex,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    io::{self, BufRead, Write},
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
enum Request {
    Validate { pattern: String, sensitive: bool },
    Start { query: SmartQueryRequest },
    Poll { id: u64 },
}

enum Job {
    Running(JoinHandle<Result<SmartQueryResult, String>>, Instant),
    Ready(SmartQueryResult, Instant),
}

#[derive(Default)]
struct Service {
    jobs: HashMap<u64, Job>,
    next_id: u64,
}

impl Service {
    fn call(&mut self, request: Request) -> Result<Value, String> {
        match request {
            Request::Validate { pattern, sensitive } => {
                Ok(json!({"error":validate_smart_regex(&pattern, sensitive).err()}))
            }
            Request::Start { query } => {
                self.jobs.retain(|_, job| match job {
                    Job::Ready(_, since) => since.elapsed() < Duration::from_secs(60),
                    Job::Running(handle, since) => {
                        !handle.is_finished() || since.elapsed() < Duration::from_secs(60)
                    }
                });
                if self.jobs.len() >= 8 {
                    return Err("Too many active collection queries".into());
                }
                self.next_id += 1;
                let handle = thread::Builder::new()
                    .spawn(move || query_smart_collection(&query))
                    .map_err(|e| e.to_string())?;
                self.jobs
                    .insert(self.next_id, Job::Running(handle, Instant::now()));
                Ok(json!({"id":self.next_id}))
            }
            Request::Poll { id } => {
                if let Some(Job::Running(handle, _)) = self.jobs.get(&id) {
                    if !handle.is_finished() {
                        return Ok(json!({"pending":true}));
                    }
                }
                let mut result = match self.jobs.remove(&id).ok_or("Unknown collection query")? {
                    Job::Running(handle, _) => {
                        handle.join().map_err(|_| "Query worker stopped")??
                    }
                    Job::Ready(result, _) => result,
                };
                // Limit each reply by bytes as well as row count for long Windows paths.
                let mut bytes = 0;
                let mut count = 0;
                for entry in result.entries.iter().take(512) {
                    bytes += entry.path.len() + entry.name.len() + entry.extension.len() + 256;
                    if count > 0 && bytes > 1_000_000 {
                        break;
                    }
                    count += 1;
                }
                let page: Vec<_> = result.entries.drain(..count).collect();
                let more = !result.entries.is_empty();
                let reply = json!({"entries":page,"more":more,"scannedCount":result.scanned_count,
                    "missingRoots":result.missing_roots,"truncated":result.truncated,"elapsedMs":result.elapsed_ms});
                if more {
                    self.jobs.insert(id, Job::Ready(result, Instant::now()));
                }
                Ok(reply)
            }
        }
    }
}

/// Extra operations are provided by the individual plugin, never by a peer process.
pub fn serve(extra: impl Fn(&Value) -> Option<Result<Value, String>>) -> io::Result<()> {
    let mut service = Service::default();
    let mut out = io::stdout().lock();
    for line in io::stdin().lock().lines() {
        let reply = serde_json::from_str::<Value>(&line?)
            .map_err(|e| e.to_string())
            .and_then(|request| {
                if let Some(reply) = extra(&request) {
                    return reply;
                }
                service.call(serde_json::from_value(request).map_err(|e| e.to_string())?)
            })
            .unwrap_or_else(|error| json!({"error":error}));
        writeln!(out, "{reply}")?;
        out.flush()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{FileEntry, FileKind};

    #[test]
    fn round_trip_ndjson_and_reject_unknown_job() {
        let mut service = Service::default();
        let invalid =
            serde_json::from_value(json!({"op":"validate","pattern":"[","sensitive":false}))
                .unwrap();
        assert!(service.call(invalid).unwrap()["error"].is_string());
        let query = json!({
            "op": "start",
            "query": {
                "roots": [env!("CARGO_MANIFEST_DIR")], "recursive":false, "includeHidden":false,
                "maxDepth":1,"matchMode":"all","maxResults":100,"taggedEntries":[],
                "conditions":[{"field":"name","op":"equals","value":"Cargo.toml"}]
            }
        });
        let reply = service
            .call(serde_json::from_value(query).unwrap())
            .unwrap();
        let id = reply["id"].as_u64().unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let page = service.call(Request::Poll { id }).unwrap();
            if page["pending"] != true {
                assert_eq!(page["entries"][0]["name"], "Cargo.toml");
                assert_eq!(page["entries"][0]["isDir"], false);
                assert_eq!(page["more"], false);
                break;
            }
            assert!(Instant::now() < deadline);
            thread::sleep(Duration::from_millis(5));
        }
        assert!(service.call(Request::Poll { id }).is_err());
    }

    #[test]
    fn results_are_paged_once_in_order() {
        let mut service = Service::default();
        let entries = (0..513)
            .map(|i| FileEntry {
                name: i.to_string(),
                path: i.to_string(),
                is_dir: false,
                is_hidden: false,
                size: 0.,
                modified_ms: 0.,
                extension: String::new(),
                kind: FileKind::File,
                has_custom_icon: None,
            })
            .collect();
        service.jobs.insert(
            1,
            Job::Ready(
                SmartQueryResult {
                    entries,
                    scanned_count: 513,
                    truncated: false,
                    elapsed_ms: 2.,
                    missing_roots: vec![],
                },
                Instant::now(),
            ),
        );
        let first = service.call(Request::Poll { id: 1 }).unwrap();
        assert_eq!(first["entries"].as_array().unwrap().len(), 512);
        assert_eq!(first["more"], true);
        let second = service.call(Request::Poll { id: 1 }).unwrap();
        assert_eq!(second["entries"][0]["name"], "512");
        assert_eq!(second["more"], false);
        assert!(service.jobs.is_empty());
    }
}
