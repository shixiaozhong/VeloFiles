//! Bounded, per-plugin worker leases. The registry owns child handles, never
//! the pipe threads. Stopping a busy worker interrupts both ends of its IPC.
use crate::{Permit, Session, Target, protocol};
use std::collections::HashMap;
use std::io::BufReader;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, OnceLock, mpsc};
use std::thread;
use std::time::{Duration, Instant};

const MAX_WORKERS: usize = 8;
const MAX_USES: u64 = 256;
const COOLDOWN: Duration = Duration::from_secs(30);
const STOPPED: &str = "Plugin worker stopped";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WorkerKind {
    Preview,
    Action,
}

impl WorkerKind {
    fn ttl(self) -> Duration {
        Duration::from_secs(if self == Self::Preview { 30 } else { 60 })
    }
    fn cap(self) -> usize {
        (match self {
            Self::Preview => 64,
            Self::Action => 4,
        }) * 1024
            * 1024
    }
}

type Response = Result<Vec<u8>, String>;
pub type Related = Box<dyn Fn(&Path) -> Option<usize> + Send>;
type Request = (Vec<u8>, Option<Related>, mpsc::Sender<Response>);

struct Worker {
    process: Session,
    pipe: mpsc::Sender<Request>,
}

impl Worker {
    fn spawn(id: &str, exe: &Path, kind: WorkerKind) -> Result<Self, String> {
        let mut process = Session::start(id, exe, true)?;
        let mut stdin = process.stdin.take().ok_or("Missing plugin stdin")?;
        let mut stdout = BufReader::new(process.stdout.take().ok_or("Missing plugin stdout")?);
        let (pipe, rx) = mpsc::channel::<Request>();
        thread::Builder::new()
            .name("plugin-worker-io".into())
            .spawn(move || {
                for (seq, (input, related, reply)) in (1..).zip(rx) {
                    let result = protocol::write_frame(&mut stdin, seq, &input)
                        .and_then(|_| {
                            for _ in 0..=64 {
                                let data = protocol::read_frame(&mut stdout, seq, kind.cap())?;
                                let Some(name) = data.strip_prefix(protocol::RELATED) else {
                                    return Ok(data);
                                };
                                let open = related.as_ref().ok_or_else(|| {
                                    std::io::Error::other("Unexpected resource request")
                                })?;
                                let handle = std::str::from_utf8(name)
                                    .ok()
                                    .and_then(|s| open(Path::new(s)))
                                    .unwrap_or(0);
                                protocol::write_frame(&mut stdin, seq, &handle.to_le_bytes())?;
                            }
                            Err(std::io::Error::other("Too many resource requests"))
                        })
                        .map_err(|err| format!("Plugin worker I/O failed: {err}"));
                    let failed = result.is_err();
                    if reply.send(result).is_err() || failed {
                        break;
                    }
                }
            })
            .map_err(|e| e.to_string())?;
        Ok(Self { process, pipe })
    }
}

struct Slot {
    plugin: String,
    exe: PathBuf,
    kind: WorkerKind,
    worker: Option<Worker>,
    idle_since: Option<Instant>,
    uses: u64,
}

#[derive(Default)]
struct Pool {
    slots: HashMap<u64, Slot>,
    next: u64,
    // Consecutive transport failures only. A plugin-reported application error
    // is a valid reply and does not count as a broken process.
    failures: HashMap<String, (u32, Instant)>,
    reaping: bool,
}

fn pool() -> MutexGuard<'static, Pool> {
    static POOL: OnceLock<Mutex<Pool>> = OnceLock::new();
    POOL.get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

impl Pool {
    fn reap(&mut self, now: Instant) -> Vec<Slot> {
        self.failures.retain(|_, (_, until)| *until > now);
        let expired: Vec<u64> = self
            .slots
            .iter_mut()
            .filter_map(|(&id, slot)| {
                let idle = slot.idle_since?;
                let alive = now.duration_since(idle) < slot.kind.ttl()
                    && slot.worker.as_mut().is_some_and(|w| w.process.running());
                (!alive).then_some(id)
            })
            .collect();
        expired
            .into_iter()
            .filter_map(|id| self.slots.remove(&id))
            .collect()
    }

    fn start_reaper(&mut self) -> Result<(), String> {
        if self.reaping {
            return Ok(());
        }
        thread::Builder::new()
            .name("plugin-idle-cleanup".into())
            .spawn(|| {
                loop {
                    thread::sleep(Duration::from_secs(1));
                    let (dropped, done) = {
                        let mut pool = pool();
                        let dropped = pool.reap(Instant::now());
                        let done = pool.slots.is_empty() && pool.failures.is_empty();
                        if done {
                            pool.reaping = false;
                        }
                        (dropped, done)
                    };
                    drop(dropped);
                    if done {
                        break;
                    }
                }
            })
            .map_err(|e| e.to_string())?;
        self.reaping = true;
        Ok(())
    }

    fn reserve(
        &mut self,
        plugin: &str,
        exe: &Path,
        kind: WorkerKind,
        reusable: bool,
    ) -> Result<(u64, Option<mpsc::Sender<Request>>, Vec<Slot>), String> {
        let mut dropped = self.reap(Instant::now());
        if crate::monitor::is_disabled(plugin) {
            return Err("Plugin is disabled".into());
        }
        if self
            .failures
            .get(plugin)
            .is_some_and(|(count, _)| *count >= 3)
        {
            return Err(format!(
                "Plugin {plugin} temporarily paused after repeated failures"
            ));
        }
        if self
            .slots
            .values()
            .filter(|s| s.plugin == plugin && s.idle_since.is_none())
            .count()
            >= 2
        {
            return Err(format!("Plugin {plugin} is busy"));
        }
        if reusable
            && let Some((&id, slot)) = self.slots.iter_mut().find(|(_, s)| {
                s.idle_since.is_some() && s.plugin == plugin && s.exe == exe && s.kind == kind
            })
        {
            slot.idle_since = None;
            return Ok((id, slot.worker.as_ref().map(|w| w.pipe.clone()), dropped));
        }
        if self.slots.len() >= MAX_WORKERS {
            let oldest = self
                .slots
                .iter()
                .filter_map(|(&id, s)| s.idle_since.map(|t| (t, id)))
                .min()
                .ok_or("All plugin workers are busy")?;
            if let Some(evicted) = self.slots.remove(&oldest.1) {
                dropped.push(evicted);
            }
        }
        self.start_reaper()?;
        self.next += 1;
        let id = self.next;
        self.slots.insert(
            id,
            Slot {
                plugin: plugin.to_owned(),
                exe: exe.to_owned(),
                kind,
                worker: None,
                idle_since: None,
                uses: 0,
            },
        );
        Ok((id, None, dropped))
    }

    fn finish(&mut self, id: u64, result: Response, retire: bool) -> (Response, Option<Slot>) {
        let Some(slot) = self.slots.get_mut(&id) else {
            return (Err(STOPPED.into()), None);
        };
        let now = Instant::now();
        let removed = if result.is_err() {
            let plugin = slot.plugin.clone();
            if !crate::monitor::is_disabled(&plugin) {
                let failure = self.failures.entry(plugin.clone()).or_insert((0, now));
                failure.0 += 1;
                if failure.0 == 3 {
                    crate::monitor::tripped(&plugin);
                }
                failure.1 = now + COOLDOWN;
            }
            self.slots.remove(&id)
        } else {
            self.failures.remove(&slot.plugin);
            slot.uses += 1;
            if retire || slot.uses >= MAX_USES {
                self.slots.remove(&id)
            } else {
                slot.idle_since = Some(now);
                None
            }
        };
        (result, removed)
    }
}

/// Called only on a blocking thread. Never replay a request: a timed-out action
/// may already have written files. Stop/disable can invalidate even a spawn in progress.
pub fn run_reused(
    plugin: &str,
    exe: &Path,
    kind: WorkerKind,
    input: Vec<u8>,
    timeout: Duration,
) -> Response {
    run_prepared(plugin, exe, kind, timeout, |_| Ok((input, None)))
}

/// A lease is exclusive until the response has been consumed. Discard a worker
/// even on partial preparation so no duplicated handles leak into later requests.
pub fn run_prepared(
    plugin: &str,
    exe: &Path,
    kind: WorkerKind,
    timeout: Duration,
    prepare: impl FnOnce(&Target) -> Result<(Vec<u8>, Option<Related>), String>,
) -> Response {
    run_prepared_inner(plugin, exe, kind, timeout, false, prepare)
}

/// Run a framed request on a fresh worker and tear it down before returning so
/// all duplicated file handles are closed prior to post-processing or publishing.
pub fn run_prepared_once(
    plugin: &str,
    exe: &Path,
    kind: WorkerKind,
    timeout: Duration,
    prepare: impl FnOnce(&Target) -> Result<(Vec<u8>, Option<Related>), String>,
) -> Response {
    run_prepared_inner(plugin, exe, kind, timeout, true, prepare)
}

fn run_prepared_inner(
    plugin: &str,
    exe: &Path,
    kind: WorkerKind,
    timeout: Duration,
    retire: bool,
    prepare: impl FnOnce(&Target) -> Result<(Vec<u8>, Option<Related>), String>,
) -> Response {
    if crate::monitor::is_disabled(plugin) {
        return Err("Plugin is disabled".into());
    }
    let _permit = Permit::acquire()?;
    let deadline = Instant::now() + timeout;
    let (id, existing, dropped) = {
        let mut p = pool();
        p.reserve(plugin, exe, kind, !retire)?
    };
    drop(dropped);
    crate::monitor::measure(plugin, existing.is_some(), || {
        let result = (|| {
            let pipe = match existing {
                Some(pipe) => pipe,
                None => {
                    let worker = Worker::spawn(plugin, exe, kind)?;
                    let pipe = worker.pipe.clone();
                    let mut p = pool();
                    match p.slots.get_mut(&id) {
                        Some(slot) => slot.worker = Some(worker),
                        None => {
                            drop(p);
                            drop(worker);
                            return Err(STOPPED.into());
                        }
                    }
                    pipe
                }
            };
            let target = pool()
                .slots
                .get(&id)
                .and_then(|s| s.worker.as_ref())
                .map(|w| w.process.target.clone())
                .ok_or(STOPPED)?;
            let (input, related) = prepare(&target)?;
            if input.len() > protocol::MAX_REQUEST {
                return Err("Plugin request exceeds 32 MiB".into());
            }
            let timed_out = || format!("Plugin timed out after {} ms", timeout.as_millis());
            if Instant::now() >= deadline {
                return Err(timed_out());
            }
            let (reply, rx) = mpsc::channel();
            pipe.send((input, related, reply))
                .map_err(|_| STOPPED.to_string())?;
            let response = rx
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .map_err(|e| match e {
                    mpsc::RecvTimeoutError::Timeout => timed_out(),
                    mpsc::RecvTimeoutError::Disconnected => STOPPED.to_string(),
                })?;
            // On Windows the timed wait can wake late with a queued reply. A VM
            // interruption racing the deadline must retire the worker as well.
            if Instant::now() >= deadline {
                return Err(timed_out());
            }
            response
        })();
        let (response, removed) = {
            let mut p = pool();
            p.finish(id, result, retire)
        };
        drop(removed);
        response
    })
}

pub(crate) fn paused() -> Vec<String> {
    let now = Instant::now();
    pool()
        .failures
        .iter()
        .filter(|(_, (n, until))| *n >= 3 && *until > now)
        .map(|(id, _)| id.clone())
        .collect()
}

pub fn clear_failures(plugin: &str) {
    pool().failures.remove(plugin);
}

fn drop_slots_detached(mut slots: Vec<Slot>) {
    if slots.is_empty() {
        return;
    }
    for slot in &mut slots {
        if let Some(worker) = slot.worker.as_mut() {
            worker.process.begin_terminate();
        }
    }
    if thread::Builder::new()
        .name("plugin-stop-cleanup".into())
        .spawn(move || drop(slots))
        .is_err()
    {
        // Fallback: drop inline only if the OS refused thread creation.
    }
}

pub fn stop(plugin: &str) {
    let removed: Vec<Slot> = {
        let mut pool = pool();
        let ids: Vec<u64> = pool
            .slots
            .iter()
            .filter_map(|(&id, s)| (s.plugin == plugin).then_some(id))
            .collect();
        pool.failures.remove(plugin);
        ids.into_iter()
            .filter_map(|id| pool.slots.remove(&id))
            .collect()
    };
    drop(removed);
}

/// Immediately terminates and detaches matching workers, deferring blocking
/// exit waits and AppContainer profile removal off the caller thread.
pub fn stop_detached(plugin: &str) {
    let removed: Vec<Slot> = {
        let mut pool = pool();
        let ids: Vec<u64> = pool
            .slots
            .iter()
            .filter_map(|(&id, s)| (s.plugin == plugin).then_some(id))
            .collect();
        pool.failures.remove(plugin);
        ids.into_iter()
            .filter_map(|id| pool.slots.remove(&id))
            .collect()
    };
    drop_slots_detached(removed);
}

pub fn stop_all() {
    let removed: Vec<Slot> = {
        let mut pool = pool();
        pool.failures.clear();
        pool.slots.drain().map(|(_, s)| s).collect()
    };
    drop(removed);
}

/// Immediately terminates and detaches all pooled workers off the caller thread.
pub fn stop_all_detached() {
    let removed: Vec<Slot> = {
        let mut pool = pool();
        pool.failures.clear();
        pool.slots.drain().map(|(_, s)| s).collect()
    };
    drop_slots_detached(removed);
}
