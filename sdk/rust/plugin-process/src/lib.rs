//! Common supervision for action, preview and persistent service processes.
#[cfg(feature = "host")]
use std::sync::atomic::{AtomicUsize, Ordering};

#[cfg(feature = "host")]
pub mod monitor;
#[cfg(feature = "host")]
mod pool;
mod protocol;
#[cfg(feature = "host")]
pub use pool::{
    Related, WorkerKind, clear_failures, run_prepared, run_prepared_once, run_reused, stop,
    stop_all, stop_all_detached, stop_detached,
};
pub use protocol::{received_file, related_file, serve};
#[cfg(all(windows, feature = "host"))]
mod sandbox;
#[cfg(all(windows, feature = "host"))]
mod windows;
#[cfg(all(windows, feature = "host"))]
pub use sandbox::{Session, Target, run_selected};
#[cfg(all(windows, feature = "host"))]
pub use windows::{assign_process_to_job, create_tool_job};
#[cfg(all(not(windows), feature = "host"))]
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
        pub fn begin_terminate(&mut self) {}
        pub fn start(_: &str, _: &Path, _: bool) -> Result<Self, String> {
            Err("AppContainer requires Windows".into())
        }
    }
}
#[cfg(all(not(windows), feature = "host"))]
pub use unsupported::{Session, Target};

#[cfg(feature = "host")]
static ACTIVE: AtomicUsize = AtomicUsize::new(0);
#[cfg(feature = "host")]
struct Permit;
#[cfg(feature = "host")]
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
#[cfg(feature = "host")]
impl Drop for Permit {
    fn drop(&mut self) {
        ACTIVE.fetch_sub(1, Ordering::Relaxed);
    }
}
