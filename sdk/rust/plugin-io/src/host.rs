//! Only the application's outgoing service requests can mint grants. The reverse
//! pipe accepts a closed set of operations, never commands, arbitrary reads or writes.
use super::*;
use plugin_process::{Session, Target};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

#[derive(Clone)]
pub enum Policy {
    Listing,
    Planning,
    Tool(Arc<tool::Profile>),
}
impl Policy {
    pub fn parse(name: Option<&str>, spec: &Value) -> Result<Self, String> {
        match name {
            Some("directory-query-v1") => Ok(Self::Listing),
            Some("directory-plan-v1") => Ok(Self::Planning),
            Some("workspace-tool-v1") => Ok(Self::Tool(Arc::new(tool::Profile::parse(spec)?))),
            _ => Err("Expected a sandboxed service".into()),
        }
    }
}
struct Scope {
    roots: Vec<PathBuf>,
    depth: usize,
    started: Instant,
    cursor: Mutex<Option<fs::ReadDir>>,
}

fn absolute(p: &Path) -> bool {
    p.is_absolute()
        && !p
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
}

impl Scope {
    fn allows(&self, path: &Path) -> bool {
        if !absolute(path) {
            return false;
        }
        self.roots.iter().any(|root| {
            let Ok(tail) = path.strip_prefix(root) else {
                return false;
            };
            if tail.components().count() >= self.depth {
                return false;
            }
            let Ok(base) = root.canonicalize() else {
                return false;
            };
            path.canonicalize().is_ok_and(|p| p.starts_with(base))
        })
    }

    fn page(&self, path: Option<&Path>) -> Reply {
        if self.started.elapsed().as_secs() >= 120 {
            return Err("Query scope expired".into());
        }
        let mut cursor = self.cursor.lock().map_err(|e| e.to_string())?;
        if let Some(path) = path {
            if !self.allows(path) {
                return Err("Directory outside query scope".into());
            }
            *cursor = Some(fs::read_dir(path).map_err(|e| e.to_string())?);
        }
        let it = cursor.as_mut().ok_or("Listing not open")?;
        let mut page = Vec::new();
        for _ in 0..512 {
            let Some(entry) = it.next() else {
                *cursor = None;
                break;
            };
            page.push(entry.and_then(item).map_err(|e| e.to_string())?);
        }
        Ok(json!((page, cursor.is_some())))
    }
}

#[derive(Default)]
struct Grants {
    queries: HashMap<u64, Arc<Scope>>,
    dirs: VecDeque<(PathBuf, bool)>,
    watched: HashSet<PathBuf>,
    executable: String,
}
pub struct Broker {
    policy: Policy,
    grants: Arc<Mutex<Grants>>,
}

impl Broker {
    pub fn start(policy: Policy, process: &mut Session) -> Result<Self, String> {
        let (mut reader, writer) = process.broker.take().ok_or("Missing service pipe")?;
        let target = process.target.clone();
        let grants = Arc::new(Mutex::new(Grants::default()));
        let worker = Self {
            policy: policy.clone(),
            grants: grants.clone(),
        };
        std::thread::Builder::new()
            .name("plugin-capabilities".into())
            .spawn(move || {
                let mut workspace = Workspace::default();
                let writer = Arc::new(Mutex::new(writer));
                let mut jobs: Vec<std::thread::JoinHandle<()>> = Vec::new();
                while let Ok((id, op)) = receive::<(u64, Op)>(&mut reader, 256 * 1024) {
                    // A slow status query must not stall watches or other repositories.
                    if let Op::Query(ref path, secs) = op
                        && let Policy::Tool(profile) = &worker.policy
                    {
                        jobs.retain(|j| !j.is_finished());
                        if jobs.len() < 4
                            && workspace.known.contains(path)
                            && let Some(env) = workspace.env.as_ref().filter(|e| e.available)
                            && worker.grants.lock().unwrap().executable == workspace.custom
                        {
                            let profile = profile.clone();
                            let exe = env.executable_path.clone();
                            let path = path.clone();
                            let target = target.clone();
                            let reply = writer.clone();
                            if let Ok(job) = std::thread::Builder::new()
                                .name("workspace-query".into())
                                .spawn(move || {
                                    use base64::{Engine, engine::general_purpose::STANDARD};
                                    let result = tool::query_until(
                                        &profile,
                                        &exe,
                                        &path,
                                        Duration::from_secs(secs.clamp(1, 60)),
                                        || target.running(),
                                    )
                                    .map(|bytes| json!(STANDARD.encode(bytes)));
                                    let _ = send(&mut *reply.lock().unwrap(), &(id, result));
                                })
                            {
                                jobs.push(job);
                                continue;
                            }
                        }
                    }
                    let result = worker.dispatch(op, &target, &mut workspace);
                    if send(&mut *writer.lock().unwrap(), &(id, result)).is_err() {
                        break;
                    }
                }
            })
            .map_err(|e| e.to_string())?;
        Ok(Self { policy, grants })
    }

    pub fn authorize(&self, message: &mut String) -> Result<(), String> {
        let v: Value = serde_json::from_str(message).map_err(|e| e.to_string())?;
        let op = v["op"].as_str().unwrap_or("");
        let id = v["id"].as_u64().unwrap_or_default();
        if matches!(self.policy, Policy::Planning) && op == "writable" {
            let path = v["path"].as_str().ok_or("Missing selected path")?;
            let available = absolute(Path::new(path)) && crate::locks::is_file_writable(path);
            *message = json!({"op":op,"available":available}).to_string();
            return Ok(());
        }
        let mut g = self.grants.lock().map_err(|e| e.to_string())?;
        if matches!(self.policy, Policy::Tool(_)) {
            let scope = &v["scope"];
            if let Some(path) = scope["executable"].as_str() {
                g.executable = path.trim().into();
            }
            if let Some(path) = scope["directory"].as_str() {
                let dir = PathBuf::from(path.trim());
                if absolute(&dir) {
                    g.dirs.retain(|(p, _)| p != &dir);
                    g.dirs.push_back((dir, scope["children"] == true));
                    if g.dirs.len() > 32 {
                        g.dirs.pop_front();
                    }
                }
            }
            if let Some(watch) = scope["watch"].as_array() {
                g.watched = watch
                    .iter()
                    .filter_map(Value::as_str)
                    .take(256)
                    .map(PathBuf::from)
                    .collect();
            }
            if scope["clear"] == true {
                g.dirs.clear();
            }
            if v.get("scope").is_some() {
                let mut body = v;
                body.as_object_mut().unwrap().remove("scope");
                *message = body.to_string();
            }
        } else if op == "start" {
            g.queries.retain(|_, s| s.started.elapsed().as_secs() < 120);
            if id == 0 || g.queries.len() >= 8 || g.queries.contains_key(&id) {
                return Err("Invalid query scope".into());
            }
            let query = &v["query"];
            let roots = query["roots"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .map(|s| PathBuf::from(s.trim()))
                .filter(|p| absolute(p))
                .collect();
            let depth = if query["recursive"] == true {
                query["maxDepth"].as_u64().unwrap_or(1).clamp(1, 16) as usize
            } else {
                1
            };
            g.queries.insert(
                id,
                Arc::new(Scope {
                    roots,
                    depth,
                    started: Instant::now(),
                    cursor: Mutex::new(None),
                }),
            );
        } else if op == "cancel" {
            g.queries.remove(&id);
        }
        Ok(())
    }

    pub fn complete(&self, message: &str, reply: &str) {
        if matches!(self.policy, Policy::Tool(_)) {
            return;
        }
        let Ok(v) = serde_json::from_str::<Value>(message) else {
            return;
        };
        if v["op"] != "poll" && v["op"] != "start" {
            return;
        }
        let Ok(response) = serde_json::from_str::<Value>(reply) else {
            return;
        };
        if (response.get("error").is_some() || (v["op"] == "poll" && response["pending"] != true))
            && let Some(id) = v["id"].as_u64()
        {
            self.grants
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .queries
                .remove(&id);
        }
    }

    fn dispatch(&self, op: Op, target: &Target, workspace: &mut Workspace) -> Reply {
        if let Policy::Tool(profile) = &self.policy {
            return workspace.execute(profile, op, target, &self.grants);
        }
        let (id, path) = match op {
            Op::List(id, p) => (id, Some(p)),
            Op::Next(id) => (id, None),
            _ => return Err("Unsupported directory operation".into()),
        };
        let scope = self
            .grants
            .lock()
            .map_err(|e| e.to_string())?
            .queries
            .get(&id)
            .cloned()
            .ok_or("Unknown query scope")?;
        scope.page(path.as_deref())
    }
}

#[derive(Default)]
struct Workspace {
    custom: String,
    env: Option<ToolEnvironment>,
    known: HashSet<PathBuf>,
}
impl Workspace {
    fn execute(
        &mut self,
        profile: &tool::Profile,
        op: Op,
        target: &Target,
        grants: &Mutex<Grants>,
    ) -> Reply {
        let g = grants.lock().map_err(|e| e.to_string())?;
        if g.executable != self.custom {
            self.env = None;
            self.custom = g.executable.clone();
        }
        match op {
            Op::Probe(force) => {
                drop(g);
                if force || self.env.is_none() {
                    self.env = Some(tool::detect(profile, &self.custom))
                }
                Ok(json!(self.env))
            }
            Op::Root(dir) if g.dirs.iter().any(|(d, _)| *d == dir) => {
                drop(g);
                let root = tool::find_root(profile, &dir);
                if let Some(path) = &root {
                    self.remember(path)
                }
                Ok(json!(root))
            }
            Op::Marker(path)
                if absolute(&path)
                    && g.dirs
                        .iter()
                        .any(|(d, children)| *children && path.parent() == Some(d)) =>
            {
                drop(g);
                let found = tool::has_marker(profile, &path);
                if found {
                    self.remember(&path)
                }
                Ok(json!(found))
            }
            Op::Fingerprint(path) if self.known.contains(&path) => {
                drop(g);
                Ok(json!(tool::fingerprint(profile, &path)))
            }
            Op::MetadataDir(path) if self.known.contains(&path) && g.watched.contains(&path) => {
                drop(g);
                Ok(json!(external_metadata(profile, &path)))
            }
            Op::Watch(path) => {
                let roots: Vec<_> = g.watched.intersection(&self.known).cloned().collect();
                drop(g);
                if !roots
                    .iter()
                    .any(|r| *r == path || external_metadata(profile, r).as_ref() == Some(&path))
                {
                    return Err("Unapproved watch".into());
                }
                watch(target, &path)
            }
            _ => Err("Operation outside repository scope".into()),
        }
    }

    fn remember(&mut self, path: &Path) {
        if self.known.len() >= 1024 {
            self.known.clear()
        }
        self.known.insert(path.into());
    }
}

// For linked worktrees require a backlink to this checkout. Never follow an
// arbitrary directory named by a workspace marker into a recursive watcher.
fn external_metadata(profile: &tool::Profile, root: &Path) -> Option<PathBuf> {
    let dir = tool::metadata_dir(profile, root)?;
    if dir.starts_with(root) {
        return None;
    }
    let mut link = String::new();
    fs::File::open(dir.join(profile.backlink.as_ref()?))
        .ok()?
        .take(65536)
        .read_to_string(&mut link)
        .ok()?;
    (Path::new(link.trim()).canonicalize().ok()?
        == root.join(&profile.marker).canonicalize().ok()?)
    .then_some(dir)
}

#[cfg(windows)]
fn watch(target: &Target, dir: &Path) -> Reply {
    use std::os::windows::fs::OpenOptionsExt;
    // FILE_LIST_DIRECTORY, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OVERLAPPED
    let file = fs::OpenOptions::new()
        .access_mode(1)
        .custom_flags(0x42000000)
        .open(dir)
        .map_err(|e| e.to_string())?;
    Ok(json!(target.transfer(&file).map_err(|e| e.to_string())?))
}
#[cfg(not(windows))]
fn watch(_: &Target, _: &Path) -> Reply {
    Err("Requires Windows".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn request_scopes_are_bounded_and_revoked() {
        let broker = Broker {
            policy: Policy::Listing,
            grants: Default::default(),
        };
        let root = std::env::current_dir().unwrap();
        let mut msg =
            json!({"op":"start","id":4,"query":{"roots":[root],"recursive":false,"maxDepth":8}})
                .to_string();
        broker.authorize(&mut msg).unwrap();
        assert!(broker.authorize(&mut msg).is_err());
        let scope = broker.grants.lock().unwrap().queries[&4].clone();
        assert!(scope.page(Some(&root)).is_ok());
        assert!(!scope.allows(&root.join("src")));
        assert!(!scope.allows(&root.join("src/..")));
        assert!(!scope.allows(root.parent().unwrap()));
        broker.complete(r#"{"op":"poll","id":4}"#, r#"{"pending":true}"#);
        assert!(broker.grants.lock().unwrap().queries.contains_key(&4));
        broker
            .authorize(&mut r#"{"op":"cancel","id":4}"#.into())
            .unwrap();
        assert!(broker.grants.lock().unwrap().queries.is_empty());
    }
}
