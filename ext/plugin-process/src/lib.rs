//! Common supervision for action, preview and persistent service processes.
use std::sync::atomic::{AtomicUsize, Ordering};

pub mod monitor;
mod pool;
mod protocol;
pub use pool::{Related, WorkerKind, run_prepared, run_reused, stop, stop_all};
pub use protocol::{received_file, related_file, serve};
#[cfg(windows)]
mod sandbox;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use sandbox::{Session, Target, run_selected};
#[cfg(not(windows))]
mod unsupported {
    use std::{io, path::Path};
    #[derive(Clone)]
    pub struct Target;
    impl Target {
        pub fn running(&self) -> bool {
            false
        }
        pub fn transfer(&self, _: &std::fs::File) -> io::Result<usize> {
            Err(io::Error::other("Requires Windows"))
        }
    }
    pub struct Session {
        pub pid: u32,
        pub target: Target,
        pub stdin: Option<io::PipeWriter>,
        pub stdout: Option<io::PipeReader>,
        pub broker: Option<(io::PipeReader, io::PipeWriter)>,
    }
    impl Session {
        pub fn running(&self) -> bool {
            false
        }
        pub fn start(_: &str, _: &Path, _: bool) -> Result<Self, String> {
            Err("AppContainer requires Windows".into())
        }
    }
}
#[cfg(not(windows))]
pub use unsupported::{Session, Target};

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
