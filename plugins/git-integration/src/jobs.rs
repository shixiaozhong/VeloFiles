//! Background directory Git status job manager with bounded concurrency and incremental polling.

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::Duration;

use crate::cache;
use crate::cli;
use crate::discovery::{has_git_marker, is_local_fixed_drive};
use crate::types::{GitEntryStatus, GitPollSnapshot, GitRepoSummary, GitStatusKind};

static NEXT_JOB_ID: AtomicU32 = AtomicU32::new(1);

struct JobInner {
    cancelled: AtomicBool,
    done: AtomicBool,
    state: Mutex<JobState>,
}

struct JobState {
    repo_summary: Option<GitRepoSummary>,
    pending_updates: Vec<GitEntryStatus>,
}

fn jobs_map() -> &'static Mutex<HashMap<u32, Arc<JobInner>>> {
    static MAP: OnceLock<Mutex<HashMap<u32, Arc<JobInner>>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

#[allow(clippy::too_many_arguments)]
pub fn start_dir_query(
    dir_path: String,
    child_paths: Vec<String>,
    child_is_dirs: Vec<bool>,
    include_ignored: bool,
    scan_child_repos: bool,
    local_drives_only: bool,
    timeout_secs: u32,
    max_child_repos: u32,
    max_concurrency: u32,
    force: bool,
) -> u32 {
    let job_id = NEXT_JOB_ID.fetch_add(1, Ordering::Relaxed);
    let inner = Arc::new(JobInner {
        cancelled: AtomicBool::new(false),
        done: AtomicBool::new(false),
        state: Mutex::new(JobState {
            repo_summary: None,
            pending_updates: Vec::new(),
        }),
    });

    {
        let mut map = jobs_map().lock().unwrap_or_else(|e| e.into_inner());
        map.insert(job_id, Arc::clone(&inner));
    }

    let trimmed_dir = dir_path.trim().to_owned();
    if trimmed_dir.is_empty() || (local_drives_only && !is_local_fixed_drive(&trimmed_dir)) {
        inner.done.store(true, Ordering::Release);
        return job_id;
    }

    let timeout = Duration::from_secs(u64::from(timeout_secs.clamp(1, 60)));
    let max_repos = (max_child_repos.clamp(1, 256)) as usize;
    let concurrency = (max_concurrency.clamp(1, 4)) as usize;

    let children: Vec<(String, bool)> = child_paths
        .into_iter()
        .enumerate()
        .map(|(i, p)| (p, child_is_dirs.get(i).copied().unwrap_or(false)))
        .collect();

    let job_ref = Arc::clone(&inner);
    thread::spawn(move || {
        if !cli::is_available() {
            job_ref.done.store(true, Ordering::Release);
            return;
        }
        run_query_job(
            job_ref,
            PathBuf::from(trimmed_dir),
            children,
            include_ignored,
            scan_child_repos,
            timeout,
            max_repos,
            concurrency,
            force,
        );
    });

    job_id
}

#[allow(clippy::too_many_arguments)]
fn run_query_job(
    job: Arc<JobInner>,
    dir_path: PathBuf,
    children: Vec<(String, bool)>,
    include_ignored: bool,
    scan_child_repos: bool,
    timeout: Duration,
    max_repos: usize,
    concurrency: usize,
    force: bool,
) {
    if job.cancelled.load(Ordering::Acquire) {
        job.done.store(true, Ordering::Release);
        return;
    }

    // Case 1: Current directory is inside a Git repository.
    if let Some(repo_root) = cache::cached_find_repo_root(&dir_path) {
        if let Ok(repo_data) = cache::get_or_scan_repo(&repo_root, timeout, force) {
            if job.cancelled.load(Ordering::Acquire) {
                job.done.store(true, Ordering::Release);
                return;
            }
            let mut updates = Vec::with_capacity(children.len());
            for (child_path, is_dir) in &children {
                let entry = repo_data.resolve_entry(child_path, *is_dir, include_ignored);
                if entry.status != GitStatusKind::None {
                    updates.push(entry);
                }
            }
            let mut st = job.state.lock().unwrap_or_else(|e| e.into_inner());
            st.repo_summary = Some(repo_data.summary.clone());
            st.pending_updates.extend(updates);
        }
        job.done.store(true, Ordering::Release);
        return;
    }

    // Case 2: Current directory is outside any Git repo (e.g. `C:\Projects`).
    // Probe direct child directories for `.git` markers and scan them concurrently.
    if !scan_child_repos {
        job.done.store(true, Ordering::Release);
        return;
    }

    let mut child_repos: VecDeque<String> = VecDeque::new();
    for (child_path, is_dir) in children {
        if !is_dir {
            continue;
        }
        if job.cancelled.load(Ordering::Acquire) {
            job.done.store(true, Ordering::Release);
            return;
        }
        if has_git_marker(Path::new(&child_path)) {
            child_repos.push_back(child_path);
            if child_repos.len() >= max_repos {
                break;
            }
        }
    }

    if child_repos.is_empty() {
        job.done.store(true, Ordering::Release);
        return;
    }

    let worker_count = concurrency.min(child_repos.len());
    let queue = Arc::new(Mutex::new(child_repos));
    let mut handles = Vec::with_capacity(worker_count);

    for _ in 0..worker_count {
        let q = Arc::clone(&queue);
        let j = Arc::clone(&job);
        handles.push(thread::spawn(move || {
            loop {
                if j.cancelled.load(Ordering::Acquire) {
                    break;
                }
                let next_path = {
                    let mut guard = q.lock().unwrap_or_else(|e| e.into_inner());
                    guard.pop_front()
                };
                let Some(repo_path) = next_path else {
                    break;
                };
                if let Ok(repo_data) =
                    cache::get_or_scan_repo(Path::new(&repo_path), timeout, force)
                {
                    if j.cancelled.load(Ordering::Acquire) {
                        break;
                    }
                    let update = GitEntryStatus {
                        path: repo_path,
                        status: repo_data.root_status(),
                        is_repo_root: true,
                        branch: if repo_data.summary.branch.is_empty() {
                            None
                        } else {
                            Some(repo_data.summary.branch.clone())
                        },
                        ahead: repo_data.summary.ahead,
                        behind: repo_data.summary.behind,
                    };
                    let mut st = j.state.lock().unwrap_or_else(|e| e.into_inner());
                    st.pending_updates.push(update);
                }
            }
        }));
    }

    for h in handles {
        let _ = h.join();
    }

    job.done.store(true, Ordering::Release);
}

/// Drains newly completed updates for `job_id`.
pub fn poll_job(job_id: u32) -> Option<GitPollSnapshot> {
    let job = {
        let map = jobs_map().lock().unwrap_or_else(|e| e.into_inner());
        map.get(&job_id).cloned()
    }?;

    let done = job.done.load(Ordering::Acquire);
    let (repo_summary, updates) = {
        let mut st = job.state.lock().unwrap_or_else(|e| e.into_inner());
        let updates = std::mem::take(&mut st.pending_updates);
        (st.repo_summary.clone(), updates)
    };

    Some(GitPollSnapshot {
        job_id,
        done,
        repo_summary,
        updates,
    })
}

/// Cancels and removes `job_id`.
pub fn release_job(job_id: u32) {
    let job = {
        let mut map = jobs_map().lock().unwrap_or_else(|e| e.into_inner());
        map.remove(&job_id)
    };
    if let Some(j) = job {
        j.cancelled.store(true, Ordering::Release);
    }
}

/// Cancels and removes all active Git status jobs.
pub fn cancel_all_jobs() {
    let drained: Vec<Arc<JobInner>> = {
        let mut map = jobs_map().lock().unwrap_or_else(|e| e.into_inner());
        map.drain().map(|(_, v)| v).collect()
    };
    for j in drained {
        j.cancelled.store(true, Ordering::Release);
    }
}
