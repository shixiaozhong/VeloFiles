//! Persistent NDJSON services. A pipe worker can block, the owner of the job cannot.
//! Never hold the registry lock across process creation, pipe I/O or a response wait.
use plugin_process::Session;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, mpsc};
use std::time::{Duration, Instant};

const MAX_LINE: u64 = 8 * 1024 * 1024;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);
type Response = Result<String, String>;
type Request = (String, mpsc::Sender<Response>);

struct RunningService {
    path: PathBuf,
    process: Session,
    requests: mpsc::SyncSender<Request>,
}

impl RunningService {
    fn spawn(
        id: &str,
        path: &Path,
        policy: Option<plugin_io::host::Policy>,
    ) -> Result<Self, String> {
        let mut process = Session::start(id, path, false)?;
        let mut stdin = process.stdin.take().ok_or("Missing service stdin")?;
        let mut stdout = BufReader::new(process.stdout.take().ok_or("Missing service stdout")?);
        let broker = policy
            .map(|policy| plugin_io::host::Broker::start(policy, &mut process))
            .transpose()?;
        let (requests, rx) = mpsc::sync_channel::<Request>(16);
        std::thread::Builder::new()
            .name("plugin-service-io".into())
            .spawn(move || {
                for (mut message, reply) in rx {
                    let result = (|| {
                        if let Some(broker) = &broker {
                            broker.authorize(&mut message)?;
                        }
                        writeln!(stdin, "{message}")
                            .and_then(|_| stdin.flush())
                            .map_err(|e| format!("Plugin service write failed: {e}"))?;
                        let mut line = String::new();
                        stdout
                            .by_ref()
                            .take(MAX_LINE + 1)
                            .read_line(&mut line)
                            .map_err(|e| format!("Plugin service read failed: {e}"))?;
                        if !line.ends_with('\n') || line.len() as u64 > MAX_LINE {
                            return Err(
                                "Plugin service exited or exceeded its response limit".into()
                            );
                        }
                        line.pop();
                        if let Some(broker) = &broker {
                            broker.complete(&message, &line);
                        }
                        Ok(line)
                    })();
                    let failed = result.is_err();
                    if reply.send(result).is_err() || failed {
                        break;
                    }
                }
            })
            .map_err(|e| e.to_string())?;
        Ok(Self {
            path: path.to_owned(),
            process,
            requests,
        })
    }
}

// The slot is captured before dispatching blocking work. Removing it invalidates
// queued calls so a late request cannot revive a disabled or uninstalled service.
#[derive(Default)]
pub struct Slot {
    id: String,
    state: Mutex<State>,
    starting: Mutex<()>,
}

#[derive(Default)]
struct State {
    stopped: bool,
    service: Option<RunningService>,
}

fn registry() -> &'static Mutex<HashMap<String, Arc<Slot>>> {
    static REG: OnceLock<Mutex<HashMap<String, Arc<Slot>>>> = OnceLock::new();
    REG.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn slot_for(id: &str) -> Arc<Slot> {
    registry()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .entry(id.to_owned())
        .or_insert_with(|| {
            Arc::new(Slot {
                id: id.into(),
                ..Slot::default()
            })
        })
        .clone()
}

impl Slot {
    fn stop(&self) {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        state.stopped = true;
        let old = state.service.take();
        drop(state);
        drop(old);
    }

    fn stop_detached(&self) {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        state.stopped = true;
        let mut old = state.service.take();
        drop(state);
        if let Some(svc) = old.as_mut() {
            svc.process.begin_terminate();
        }
        if let Some(svc) = old {
            let _ = std::thread::Builder::new()
                .name("plugin-service-cleanup".into())
                .spawn(move || drop(svc));
        }
    }

    /// A persistent service has already loaded its image. Verify the package
    /// before each spawn, never on every 45 ms status poll of the same session.
    pub fn call_installed(&self, entry: &str, request: String) -> Response {
        let path = super::resolve_plugins_root()
            .join(&self.id)
            .join(super::validate_relative_subpath(entry)?);
        self.invoke(&path, request, Instant::now() + REQUEST_TIMEOUT, || {
            let (verified, manifest) = super::checked_entry(&self.id, entry)?;
            if verified != path || manifest.runtime != "sidecar" {
                return Err("Expected a native service plugin".into());
            }
            plugin_io::host::Policy::parse(manifest.service(), &manifest.contributes["tool"])
                .map(Some)
        })
    }

    #[cfg(test)]
    pub fn call(&self, path: &Path, request: String) -> Response {
        self.call_until(path, request, Instant::now() + REQUEST_TIMEOUT)
    }

    #[cfg(test)]
    fn call_until(&self, path: &Path, request: String, deadline: Instant) -> Response {
        self.invoke(path, request, deadline, || Ok(None))
    }

    fn invoke(
        &self,
        path: &Path,
        request: String,
        deadline: Instant,
        verify: impl FnOnce() -> Result<Option<plugin_io::host::Policy>, String>,
    ) -> Response {
        let request = request.replace(['\r', '\n'], " ");
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if state.stopped {
            return Err("Plugin service stopped".into());
        }
        let reuse = state.service.as_ref().is_some_and(|svc| svc.path == path);
        plugin_process::monitor::measure(&self.id, reuse, || {
            if !reuse {
                drop(state);
                let _start_guard = self.starting.lock().unwrap_or_else(|e| e.into_inner());
                state = self.state.lock().unwrap_or_else(|e| e.into_inner());
                if state.stopped {
                    return Err("Plugin service stopped".into());
                }
                if state.service.as_ref().is_none_or(|svc| svc.path != path) {
                    drop(state);
                    let new = RunningService::spawn(&self.id, path, verify()?)?;
                    state = self.state.lock().unwrap_or_else(|e| e.into_inner());
                    if state.stopped {
                        drop(state);
                        drop(new);
                        return Err("Plugin service stopped".into());
                    }
                    let discarded = if state.service.as_ref().is_none_or(|svc| svc.path != path) {
                        state.service.replace(new)
                    } else {
                        Some(new)
                    };
                    if discarded.is_some() {
                        drop(state);
                        drop(discarded);
                        state = self.state.lock().unwrap_or_else(|e| e.into_inner());
                        if state.stopped {
                            return Err("Plugin service stopped".into());
                        }
                    }
                }
            }
            let svc = state.service.as_ref().ok_or("Missing plugin service")?;
            let pid = svc.process.pid;
            let (tx, rx) = mpsc::channel();
            let sent = svc.requests.try_send((request, tx));
            drop(state);
            let response = match sent {
                Ok(()) => rx
                    .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                    .map_err(|e| match e {
                        mpsc::RecvTimeoutError::Timeout => "Plugin service timed out".to_owned(),
                        _ => "Plugin service disconnected".to_owned(),
                    })
                    .and_then(|v| v),
                Err(mpsc::TrySendError::Full(_)) => return Err("Plugin service busy".into()),
                Err(_) => Err("Plugin service disconnected".into()),
            };
            if response.is_err() {
                // Discard the entire session outside the state lock. Never replay
                // an operation on a new service with different job IDs.
                let old = {
                    let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
                    if state.service.as_ref().is_some_and(|s| s.process.pid == pid) {
                        state.service.take()
                    } else {
                        None
                    }
                };
                drop(old);
            }
            response
        })
    }
}

pub fn stop_service(id: &str) {
    plugin_process::stop(id);
    let old = registry()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(id);
    if let Some(slot) = old {
        slot.stop();
    }
}

pub fn stop_service_async(id: &str) {
    plugin_process::stop_detached(id);
    let old = registry()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(id);
    if let Some(slot) = old {
        slot.stop_detached();
    }
}

pub fn stop_all_services() {
    plugin_process::stop_all();
    let slots = std::mem::take(&mut *registry().lock().unwrap_or_else(|e| e.into_inner()));
    for slot in slots.into_values() {
        slot.stop();
    }
}

pub fn stop_all_services_async() {
    plugin_process::stop_all_detached();
    let slots = std::mem::take(&mut *registry().lock().unwrap_or_else(|e| e.into_inner()));
    for slot in slots.into_values() {
        slot.stop_detached();
    }
}

#[cfg(all(test, windows))]
mod tests;
