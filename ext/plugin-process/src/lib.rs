//! Common supervision for action, preview, script and persistent service processes.
use std::io::{self, Read, Write};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

pub mod monitor;
mod pool;
mod protocol;
pub use pool::{WorkerKind, run_reused, stop, stop_all};
pub use protocol::serve;
#[cfg(windows)]
mod sandbox;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use sandbox::run_selected;

pub struct Process {
    pub child: Child,
    #[cfg(windows)]
    job: std::sync::Arc<std::os::windows::io::OwnedHandle>,
}

impl Process {
    pub fn spawn(exe: &Path, capture_errors: bool) -> Result<Self, String> {
        Self::start(exe, capture_errors, false)
    }

    fn start(exe: &Path, capture_errors: bool, framed: bool) -> Result<Self, String> {
        let mut cmd = Command::new(exe);
        if framed {
            cmd.arg(protocol::FLAG);
        }
        if let Some(parent) = exe.parent() {
            cmd.current_dir(parent);
        }
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(if capture_errors {
                Stdio::piped()
            } else {
                Stdio::null()
            });
        let failed = |e| format!("Failed to start plugin “{}”: {e}", exe.display());
        #[cfg(windows)]
        {
            let (child, _job) = windows::spawn(&mut cmd).map_err(failed)?;
            Ok(Self {
                child,
                job: _job.into(),
            })
        }
        #[cfg(not(windows))]
        Ok(Self {
            child: cmd.spawn().map_err(failed)?,
        })
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        monitor::detach(self.child.id());
        // Never wait on an uncooperative plugin in teardown.
        if !matches!(self.child.try_wait(), Ok(Some(_))) {
            let _ = self.child.kill();
            #[cfg(unix)]
            let _ = self.child.wait();
        }
    }
}

static ACTIVE: AtomicUsize = AtomicUsize::new(0);
struct Permit;
impl Permit {
    fn acquire() -> Result<Self, String> {
        ACTIVE
            .try_update(Ordering::Relaxed, Ordering::Relaxed, |n| {
                (n < 8).then_some(n + 1)
            })
            .map_err(|_| "Too many active plugin processes".to_owned())?;
        Ok(Self)
    }
}
impl Drop for Permit {
    fn drop(&mut self) {
        ACTIVE.fetch_sub(1, Ordering::Relaxed);
    }
}

enum Event {
    Sent,
    Output(Vec<u8>),
    Diagnostic(Vec<u8>),
}

/// One deadline covers writing stdin, draining both pipes and observing exit.
/// Only the supervisor owns the job. No blocked pipe thread can keep it alive.
pub fn run(exe: &Path, input: Vec<u8>, timeout: Duration, cap: usize) -> Result<Vec<u8>, String> {
    run_named(
        exe.file_stem()
            .and_then(|n| n.to_str())
            .unwrap_or("sidecar"),
        exe,
        input,
        timeout,
        cap,
    )
}

pub fn run_named(
    id: &str,
    exe: &Path,
    input: Vec<u8>,
    timeout: Duration,
    cap: usize,
) -> Result<Vec<u8>, String> {
    let _permit = Permit::acquire()?;
    monitor::measure(id, false, || run_once(id, exe, input, timeout, cap))
}

fn run_once(
    id: &str,
    exe: &Path,
    input: Vec<u8>,
    timeout: Duration,
    cap: usize,
) -> Result<Vec<u8>, String> {
    let deadline = Instant::now() + timeout;
    let mut process = Process::spawn(exe, true)?;
    monitor::attach(id, &process);
    let child = &mut process.child;
    let mut stdin = child.stdin.take().ok_or("Missing plugin stdin")?;
    let stdout = child.stdout.take().ok_or("Missing plugin stdout")?;
    let mut stderr = child.stderr.take().ok_or("Missing plugin stderr")?;
    let (tx, rx) = mpsc::channel::<io::Result<Event>>();
    let launch = |task: Box<dyn FnOnce() -> io::Result<Event> + Send>| {
        let tx = tx.clone();
        thread::Builder::new()
            .spawn(move || {
                let _ = tx.send(task());
            })
            .map_err(|e| e.to_string())
    };
    launch(Box::new(move || {
        stdin.write_all(&input)?;
        Ok(Event::Sent)
    }))?;
    launch(Box::new(move || {
        let mut bytes = Vec::new();
        stdout.take(cap as u64 + 1).read_to_end(&mut bytes)?;
        if bytes.len() > cap {
            return Err(io::Error::other("Plugin output limit exceeded"));
        }
        Ok(Event::Output(bytes))
    }))?;
    launch(Box::new(move || {
        let mut bytes = Vec::new();
        stderr.by_ref().take(4096).read_to_end(&mut bytes)?;
        io::copy(&mut stderr, &mut io::sink())?;
        Ok(Event::Diagnostic(bytes))
    }))?;
    drop(tx);
    let mut output = Vec::new();
    let mut diagnostic = Vec::new();
    let timeout_error = || format!("Plugin timed out after {} ms", timeout.as_millis());
    for _ in 0..3 {
        let event = rx
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .map_err(|e| match e {
                mpsc::RecvTimeoutError::Timeout => timeout_error(),
                mpsc::RecvTimeoutError::Disconnected => "Plugin I/O failed".to_owned(),
            })?
            .map_err(|e| e.to_string())?;
        match event {
            Event::Sent => (),
            Event::Output(bytes) => output = bytes,
            Event::Diagnostic(bytes) => diagnostic = bytes,
        }
    }
    loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            let detail = String::from_utf8_lossy(&diagnostic);
            if !status.success() || (output.is_empty() && !detail.trim().is_empty()) {
                return Err(format!("Plugin failed ({status}): {}", detail.trim()));
            }
            return Ok(output);
        }
        if Instant::now() >= deadline {
            return Err(timeout_error());
        }
        thread::sleep(Duration::from_millis(5));
    }
}
