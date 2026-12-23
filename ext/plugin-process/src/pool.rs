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
    fn reap(&mut self, now: Instant) {
        self.failures.retain(|_, (_, until)| *until > now);
        self.slots.retain(|_, slot| {
            let Some(idle) = slot.idle_since else {
                return true;
            };
            now.duration_since(idle) < slot.kind.ttl()
                && slot.worker.as_mut().is_some_and(|w| w.process.running())
        });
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
                    let mut pool = pool();
                    pool.reap(Instant::now());
                    if pool.slots.is_empty() && pool.failures.is_empty() {
                        pool.reaping = false;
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
    ) -> Result<(u64, Option<mpsc::Sender<Request>>), String> {
        self.reap(Instant::now());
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
        if let Some((&id, slot)) = self.slots.iter_mut().find(|(_, s)| {
            s.idle_since.is_some() && s.plugin == plugin && s.exe == exe && s.kind == kind
        }) {
            slot.idle_since = None;
            return Ok((id, slot.worker.as_ref().map(|w| w.pipe.clone())));
        }
        if self.slots.len() >= MAX_WORKERS {
            let oldest = self
                .slots
                .iter()
                .filter_map(|(&id, s)| s.idle_since.map(|t| (t, id)))
                .min()
                .ok_or("All plugin workers are busy")?;
            self.slots.remove(&oldest.1);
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
        Ok((id, None))
    }

    fn finish(&mut self, id: u64, result: Response) -> Response {
        let Some(slot) = self.slots.get_mut(&id) else {
            return Err(STOPPED.into());
        };
        let now = Instant::now();
        if result.is_err() {
            let failure = self.failures.entry(slot.plugin.clone()).or_insert((0, now));
            failure.0 += 1;
            if failure.0 == 3 {
                crate::monitor::tripped(&slot.plugin);
            }
            failure.1 = now + COOLDOWN;
            self.slots.remove(&id);
        } else {
            self.failures.remove(&slot.plugin);
            slot.uses += 1;
            if slot.uses >= MAX_USES {
                self.slots.remove(&id);
            } else {
                slot.idle_since = Some(now);
            }
        }
        result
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
    let _permit = Permit::acquire()?;
    let deadline = Instant::now() + timeout;
    let (id, existing) = pool().reserve(plugin, exe, kind)?;
    crate::monitor::measure(plugin, existing.is_some(), || {
        let result = (|| {
            let pipe = match existing {
                Some(pipe) => pipe,
                None => {
                    let worker = Worker::spawn(plugin, exe, kind)?;
                    let pipe = worker.pipe.clone();
                    pool().slots.get_mut(&id).ok_or(STOPPED)?.worker = Some(worker);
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
        pool().finish(id, result)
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

pub fn stop(plugin: &str) {
    let mut pool = pool();
    pool.slots.retain(|_, s| s.plugin != plugin);
    pool.failures.remove(plugin);
}

pub fn stop_all() {
    let mut pool = pool();
    pool.slots.clear();
    pool.failures.clear();
}
