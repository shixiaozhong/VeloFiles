//! Session totals survive worker retirement. No payloads, paths or plugin output are kept.
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::Instant;

#[derive(Default)]
struct Registry {
    totals: BTreeMap<String, Totals>,
    live: BTreeMap<u32, Live>,
    disabled: BTreeSet<String>,
}

struct Live {
    id: String,
    started: Instant,
    #[cfg(windows)]
    sample: crate::windows::Sampler,
}

#[derive(Default, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Totals {
    active: u64,
    calls: u64,
    reused: u64,
    failures: u64,
    timeouts: u64,
    trips: u64,
    elapsed_ms: f64,
    #[serde(skip)]
    recent: VecDeque<f64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub cpu: Option<f64>,
    pub working_set: usize,
    pub peak_commit: usize,
    pub read: u64,
    pub written: u64,
}

#[derive(Serialize)]
struct Worker {
    pid: u32,
    seconds: u64,
    usage: Option<Usage>,
}

#[derive(Serialize)]
pub struct Snapshot {
    id: String,
    #[serde(flatten)]
    totals: Totals,
    p95: Option<f64>,
    paused: bool,
    workers: Vec<Worker>,
}

fn registry() -> MutexGuard<'static, Registry> {
    static REGISTRY: OnceLock<Mutex<Registry>> = OnceLock::new();
    REGISTRY
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

pub fn is_disabled(id: &str) -> bool {
    registry().disabled.contains(id)
}

pub fn terminate(id: &str) {
    #[cfg(windows)]
    {
        let reg = registry();
        for worker in reg.live.values().filter(|worker| worker.id == id) {
            worker.sample.terminate();
        }
    }
    #[cfg(not(windows))]
    {
        let _ = id;
    }
}

// Also stop one-shot jobs, which are not owned by the reusable worker pool.
// Serialize with registration so no pending launch escapes a disable.
pub fn set_disabled(id: &str, disabled: bool) {
    let mut reg = registry();
    if !disabled {
        reg.disabled.remove(id);
        return;
    }
    reg.disabled.insert(id.to_owned());
    #[cfg(windows)]
    for worker in reg.live.values().filter(|worker| worker.id == id) {
        worker.sample.terminate();
    }
}

pub(crate) fn register(
    id: &str,
    pid: u32,
    #[cfg(windows)] sample: crate::windows::Sampler,
) -> std::io::Result<()> {
    let mut reg = registry();
    if reg.disabled.contains(id) {
        return Err(std::io::Error::other("Plugin is disabled"));
    }
    reg.totals.entry(id.into()).or_default();
    reg.live.insert(
        pid,
        Live {
            id: id.into(),
            started: Instant::now(),
            #[cfg(windows)]
            sample,
        },
    );
    Ok(())
}

pub(crate) fn detach(pid: u32) {
    registry().live.remove(&pid);
}

pub(crate) fn tripped(id: &str) {
    registry().totals.entry(id.into()).or_default().trips += 1;
}

pub fn measure<T>(
    id: &str,
    reused: bool,
    run: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    struct ActiveGuard<'a> {
        id: &'a str,
        completed: bool,
    }
    impl Drop for ActiveGuard<'_> {
        fn drop(&mut self) {
            if !self.completed {
                let mut reg = registry();
                if let Some(stats) = reg.totals.get_mut(self.id) {
                    stats.active = stats.active.saturating_sub(1);
                }
            }
        }
    }
    let start = Instant::now();
    registry().totals.entry(id.into()).or_default().active += 1;
    let mut guard = ActiveGuard {
        id,
        completed: false,
    };
    let result = run();
    let ms = start.elapsed().as_secs_f64() * 1000.;
    let mut reg = registry();
    let stats = reg.totals.get_mut(id).unwrap();
    stats.active = stats.active.saturating_sub(1);
    guard.completed = true;
    stats.calls += 1;
    stats.reused += u64::from(reused);
    stats.elapsed_ms += ms;
    if stats.recent.len() == 100 {
        stats.recent.pop_front();
    }
    stats.recent.push_back(ms);
    if let Err(message) = &result {
        stats.failures += 1;
        stats.timeouts += u64::from(
            message.starts_with("Plugin timed out") || message == "Plugin service timed out",
        );
    }
    result
}

pub fn snapshot() -> Vec<Snapshot> {
    // Always take pool state before registry state, never the reverse.
    let paused = crate::pool::paused();
    let mut reg = registry();
    let Registry { live, totals, .. } = &mut *reg;
    let mut groups = BTreeMap::<String, Vec<Worker>>::new();
    for (&pid, item) in live.iter_mut() {
        groups.entry(item.id.clone()).or_default().push(Worker {
            pid,
            seconds: item.started.elapsed().as_secs(),
            #[cfg(windows)]
            usage: item.sample.read(),
            #[cfg(not(windows))]
            usage: None,
        });
    }
    totals
        .iter()
        .map(|(id, t)| {
            let mut recent: Vec<_> = t.recent.iter().copied().collect();
            recent.sort_unstable_by(f64::total_cmp);
            Snapshot {
                id: id.clone(),
                totals: t.clone(),
                p95: recent
                    .get((recent.len() * 95).div_ceil(100).saturating_sub(1))
                    .copied(),
                paused: paused.contains(id),
                workers: groups.remove(id).unwrap_or_default(),
            }
        })
        .collect()
}
