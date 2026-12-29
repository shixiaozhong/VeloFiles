//! Official VeloFiles Sidecar Service Plugin: `official.git-integration`.
//!
//! Runs as a persistent JSON-lines (NDJSON) stdio service managed lazily by `plugin-host`.
//! Provides host Git CLI detection, TortoiseGit-style folder/file status overlays with
//! ancestor bubbling, parent-directory multi-repository scanning, LRU caching, and live
//! recursive Windows `ReadDirectoryChangesW` watchers.

mod cache;
mod cli;
mod discovery;
mod jobs;
mod status;
mod types;
mod watcher;

use std::io::{self, BufRead, Write};

use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
enum ServiceRequest {
    IsAvailable,
    ProbeEnvironment {
        #[serde(default)]
        force: bool,
    },
    SetExecutablePath {
        #[serde(default)]
        path: String,
    },
    StartDirQuery {
        #[serde(rename = "dirPath")]
        dir_path: String,
        #[serde(rename = "childPaths", default)]
        child_paths: Vec<String>,
        #[serde(rename = "childIsDirs", default)]
        child_is_dirs: Vec<bool>,
        #[serde(rename = "includeIgnored", default)]
        include_ignored: bool,
        #[serde(rename = "scanChildRepos", default)]
        scan_child_repos: bool,
        #[serde(rename = "localDrivesOnly", default)]
        local_drives_only: bool,
        #[serde(rename = "timeoutSecs", default = "default_timeout_secs")]
        timeout_secs: u32,
        #[serde(rename = "maxChildRepos", default = "default_max_child_repos")]
        max_child_repos: u32,
        #[serde(rename = "maxConcurrency", default = "default_max_concurrency")]
        max_concurrency: u32,
        #[serde(default)]
        force: bool,
    },
    PollJob {
        #[serde(rename = "jobId")]
        job_id: u32,
    },
    ReleaseJob {
        #[serde(rename = "jobId")]
        job_id: u32,
    },
    CancelAllJobs,
    InvalidatePath {
        path: String,
    },
    ClearCache,
    SetWatchedRepos {
        #[serde(rename = "repoRoots", default)]
        repo_roots: Vec<String>,
    },
    StopAllWatchers,
    UnwatchUnder {
        #[serde(default)]
        paths: Vec<String>,
    },
    TakeDirtyRepos,
    Shutdown,
}

fn default_timeout_secs() -> u32 {
    5
}
fn default_max_child_repos() -> u32 {
    64
}
fn default_max_concurrency() -> u32 {
    2
}

fn handle_request(req: ServiceRequest) -> (bool, Value) {
    match req {
        ServiceRequest::IsAvailable => (false, json!({ "ok": true, "data": cli::is_available() })),
        ServiceRequest::ProbeEnvironment { force } => {
            let env = cli::probe_environment(force);
            (false, json!({ "ok": true, "data": env }))
        }
        ServiceRequest::SetExecutablePath { path } => {
            cache::clear_all();
            let env = cli::set_executable_path(path);
            (false, json!({ "ok": true, "data": env }))
        }
        ServiceRequest::StartDirQuery {
            dir_path,
            child_paths,
            child_is_dirs,
            include_ignored,
            scan_child_repos,
            local_drives_only,
            timeout_secs,
            max_child_repos,
            max_concurrency,
            force,
        } => {
            let id = jobs::start_dir_query(
                dir_path,
                child_paths,
                child_is_dirs,
                include_ignored,
                scan_child_repos,
                local_drives_only,
                timeout_secs,
                max_child_repos,
                max_concurrency,
                force,
            );
            (false, json!({ "ok": true, "data": id }))
        }
        ServiceRequest::PollJob { job_id } => {
            let snap = jobs::poll_job(job_id);
            (false, json!({ "ok": true, "data": snap }))
        }
        ServiceRequest::ReleaseJob { job_id } => {
            jobs::release_job(job_id);
            (false, json!({ "ok": true, "data": Value::Null }))
        }
        ServiceRequest::CancelAllJobs => {
            jobs::cancel_all_jobs();
            (false, json!({ "ok": true, "data": Value::Null }))
        }
        ServiceRequest::InvalidatePath { path } => {
            cache::invalidate_path(&path);
            (false, json!({ "ok": true, "data": Value::Null }))
        }
        ServiceRequest::ClearCache => {
            cache::clear_all();
            (false, json!({ "ok": true, "data": Value::Null }))
        }
        ServiceRequest::SetWatchedRepos { repo_roots } => {
            watcher::set_watched_repos(repo_roots);
            (false, json!({ "ok": true, "data": Value::Null }))
        }
        ServiceRequest::StopAllWatchers => {
            watcher::stop_all_watchers();
            (false, json!({ "ok": true, "data": Value::Null }))
        }
        ServiceRequest::UnwatchUnder { paths } => {
            watcher::unwatch_under(&paths);
            (false, json!({ "ok": true, "data": Value::Null }))
        }
        ServiceRequest::TakeDirtyRepos => {
            let dirty = watcher::take_dirty_repos();
            (false, json!({ "ok": true, "data": dirty }))
        }
        ServiceRequest::Shutdown => {
            jobs::cancel_all_jobs();
            watcher::stop_all_watchers();
            (true, json!({ "ok": true, "data": Value::Null }))
        }
    }
}

fn main() {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = stdout.lock();

    for line_res in stdin.lock().lines() {
        let Ok(line) = line_res else {
            break;
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let (should_exit, resp) = match serde_json::from_str::<ServiceRequest>(trimmed) {
            Ok(req) => handle_request(req),
            Err(err) => (
                false,
                json!({ "ok": false, "error": format!("Invalid Git service request: {err}") }),
            ),
        };
        if let Ok(encoded) = serde_json::to_string(&resp)
            && (out.write_all(encoded.as_bytes()).is_err()
                || out.write_all(b"\n").is_err()
                || out.flush().is_err())
        {
            break;
        }
        if should_exit {
            break;
        }
    }

    jobs::cancel_all_jobs();
    watcher::stop_all_watchers();
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::status::parse_porcelain_v2;
    use crate::types::{GitEntryStatus, GitRepoSummary, GitStatusKind};
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::process::Command;
    use std::sync::{Mutex, OnceLock};
    use std::time::{Duration, SystemTime, UNIX_EPOCH};

    fn env_test_lock() -> &'static Mutex<()> {
        static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
        LOCK.get_or_init(|| Mutex::new(()))
    }

    fn make_temp_dir(prefix: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("velofiles_git_plugin_test_{prefix}_{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn run_git_ok(dir: &Path, args: &[&str]) {
        let out = Command::new("git")
            .args(args)
            .current_dir(dir)
            .env("GIT_AUTHOR_NAME", "VeloFiles Test")
            .env("GIT_AUTHOR_EMAIL", "test@velofiles.local")
            .env("GIT_COMMITTER_NAME", "VeloFiles Test")
            .env("GIT_COMMITTER_EMAIL", "test@velofiles.local")
            .output()
            .expect("git command should execute");
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
    }

    fn poll_until_done(job_id: u32) -> (Option<GitRepoSummary>, Vec<GitEntryStatus>) {
        let mut all_updates = Vec::new();
        let mut summary = None;
        for _ in 0..200 {
            if let Some(snap) = jobs::poll_job(job_id) {
                if snap.repo_summary.is_some() {
                    summary = snap.repo_summary;
                }
                all_updates.extend(snap.updates);
                if snap.done {
                    jobs::release_job(job_id);
                    return (summary, all_updates);
                }
            }
            std::thread::sleep(Duration::from_millis(15));
        }
        jobs::release_job(job_id);
        panic!("git status job {job_id} timed out");
    }

    #[test]
    fn parses_porcelain_v2_and_bubbles_priorities_correctly() {
        let root = PathBuf::from(if cfg!(windows) {
            r"C:\fake_repo"
        } else {
            "/fake_repo"
        });
        let payload = concat!(
            "# branch.oid 1234567890abcdef\0",
            "# branch.head main\0",
            "# branch.ab +2 -1\0",
            "1 .M N... 100644 100644 100644 aaaa bbbb src/ui/button.tsx\0",
            "1 A. N... 100644 100644 100644 aaaa bbbb docs/new.md\0",
            "2 R. N... 100644 100644 100644 aaaa bbbb R100 src/renamed.ts\0src/old.ts\0",
            "u UU N... 100644 100644 100644 100644 aaaa bbbb cccc conflict_dir/file.rs\0",
            "? scratch/temp.txt\0",
            "? brand_new_dir/\0",
            "! target/\0",
            "! debug.log\0",
        );

        let data = parse_porcelain_v2(&root, payload.as_bytes(), 42);
        assert_eq!(data.summary.branch, "main");
        assert!(!data.summary.detached);
        assert_eq!(data.summary.ahead, 2);
        assert_eq!(data.summary.behind, 1);
        assert_eq!(data.summary.conflict_count, 1);
        assert!(!data.summary.is_clean);
        assert_eq!(data.root_status(), GitStatusKind::Conflict);

        let p = |rel: &str| root.join(rel).to_string_lossy().into_owned();
        assert_eq!(
            data.resolve_entry(&p("src"), true, false).status,
            GitStatusKind::Modified
        );
        assert_eq!(
            data.resolve_entry(&p("docs"), true, false).status,
            GitStatusKind::Added
        );
        assert_eq!(
            data.resolve_entry(&p("conflict_dir"), true, false).status,
            GitStatusKind::Conflict
        );
        assert_eq!(
            data.resolve_entry(&p("brand_new_dir"), true, false).status,
            GitStatusKind::Untracked
        );
        assert_eq!(
            data.resolve_entry(&p("target"), true, false).status,
            GitStatusKind::None
        );
        assert_eq!(
            data.resolve_entry(&p("target"), true, true).status,
            GitStatusKind::Ignored
        );
        assert_eq!(
            data.resolve_entry(&p("clean_dir"), true, false).status,
            GitStatusKind::Clean
        );
    }

    #[test]
    fn scans_real_repo_nested_bubbling_ignored_and_parent_multi_repo() {
        let _guard = env_test_lock().lock().unwrap_or_else(|e| e.into_inner());
        let env = cli::probe_environment(true);
        if !env.available {
            return;
        }

        let workspace = make_temp_dir("multi");
        let repo_clean = workspace.join("repo_clean");
        let repo_dirty = workspace.join("repo_dirty");
        let plain_dir = workspace.join("not_a_repo");
        fs::create_dir_all(repo_clean.join("sub")).unwrap();
        fs::create_dir_all(repo_dirty.join("src").join("nested")).unwrap();
        fs::create_dir_all(repo_dirty.join("clean_pkg")).unwrap();
        fs::create_dir_all(repo_dirty.join("build_out")).unwrap();
        fs::create_dir_all(&plain_dir).unwrap();

        run_git_ok(&repo_clean, &["init", "-b", "main"]);
        fs::write(repo_clean.join("sub").join("ok.txt"), "hello\n").unwrap();
        run_git_ok(&repo_clean, &["add", "."]);
        run_git_ok(&repo_clean, &["commit", "-m", "initial"]);

        run_git_ok(&repo_dirty, &["init", "-b", "develop"]);
        fs::write(repo_dirty.join(".gitignore"), "build_out/\n*.tmp\n").unwrap();
        fs::write(
            repo_dirty.join("src").join("nested").join("app.rs"),
            "fn main() {}\n",
        )
        .unwrap();
        fs::write(
            repo_dirty.join("clean_pkg").join("lib.rs"),
            "pub fn x() {}\n",
        )
        .unwrap();
        run_git_ok(&repo_dirty, &["add", "."]);
        run_git_ok(&repo_dirty, &["commit", "-m", "initial"]);

        fs::write(
            repo_dirty.join("src").join("nested").join("app.rs"),
            "fn main() { println!(\"changed\"); }\n",
        )
        .unwrap();
        fs::write(repo_dirty.join("build_out").join("artifact.bin"), "ignored").unwrap();
        fs::write(repo_dirty.join("notes.md"), "untracked").unwrap();

        let child_paths = vec![
            repo_dirty.join("src").to_string_lossy().into_owned(),
            repo_dirty.join("clean_pkg").to_string_lossy().into_owned(),
            repo_dirty.join("build_out").to_string_lossy().into_owned(),
            repo_dirty.join("notes.md").to_string_lossy().into_owned(),
            repo_dirty.join(".git").to_string_lossy().into_owned(),
        ];
        let job_id = jobs::start_dir_query(
            repo_dirty.to_string_lossy().into_owned(),
            child_paths,
            vec![true, true, true, false, true],
            false,
            true,
            false,
            5,
            64,
            2,
            true,
        );
        let (summary, updates) = poll_until_done(job_id);
        let summary = summary.expect("expected repo summary");
        assert_eq!(summary.branch, "develop");
        assert!(!summary.is_clean);
        assert_eq!(summary.modified_count, 1);
        assert_eq!(summary.untracked_count, 1);

        let by_name = |name: &str| {
            updates
                .iter()
                .find(|u| Path::new(&u.path).file_name().and_then(|n| n.to_str()) == Some(name))
                .map(|u| u.status)
        };
        assert_eq!(by_name("src"), Some(GitStatusKind::Modified));
        assert_eq!(by_name("clean_pkg"), Some(GitStatusKind::Clean));
        assert_eq!(by_name("notes.md"), Some(GitStatusKind::Untracked));
        assert_eq!(by_name("build_out"), None);

        let _ = fs::remove_dir_all(&workspace);
    }

    #[test]
    fn gracefully_handles_invalid_custom_executable_path() {
        let _guard = env_test_lock().lock().unwrap_or_else(|e| e.into_inner());
        let missing = cli::set_executable_path("Z:\\definitely_missing_git_bin_12345.exe".into());
        assert!(!missing.available);
        assert!(missing.error.is_some());
        let _ = cli::set_executable_path(String::new());
    }

    #[test]
    fn parses_notify_buffer_and_filters_git_noise_and_ignored_paths() {
        let encode_entry = |name: &str, has_next: bool| -> Vec<u8> {
            let wide: Vec<u16> = name.encode_utf16().collect();
            let name_bytes = (wide.len() * 2) as u32;
            let raw_len = 12 + name_bytes as usize;
            let padded_len = (raw_len + 3) & !3;
            let next_offset: u32 = if has_next { padded_len as u32 } else { 0 };
            let mut buf = Vec::with_capacity(padded_len);
            buf.extend_from_slice(&next_offset.to_le_bytes());
            buf.extend_from_slice(&3u32.to_le_bytes());
            buf.extend_from_slice(&name_bytes.to_le_bytes());
            for u in wide {
                buf.extend_from_slice(&u.to_le_bytes());
            }
            buf.resize(padded_len, 0);
            buf
        };

        let mut combined = encode_entry("src\\nested\\app.rs", true);
        combined.extend_from_slice(&encode_entry(".git\\index", false));
        let parsed = watcher::parse_notify_filenames(&combined, combined.len());
        assert_eq!(parsed, vec!["src\\nested\\app.rs", ".git\\index"]);

        assert!(watcher::should_ignore_event(
            "fake_key",
            ".git\\objects\\ab\\1234",
            false
        ));
        assert!(watcher::should_ignore_event(
            "fake_key",
            ".git\\index.lock",
            false
        ));
        assert!(!watcher::should_ignore_event(
            "fake_key",
            ".git\\index",
            false
        ));
        assert!(!watcher::should_ignore_event(
            "fake_key",
            "src\\deep\\file.ts",
            false
        ));
    }

    #[cfg(windows)]
    #[test]
    fn watches_deep_repo_edits_filters_ignored_and_releases_handle_on_stop() {
        let _guard = env_test_lock().lock().unwrap_or_else(|e| e.into_inner());
        let env = cli::probe_environment(true);
        if !env.available {
            return;
        }

        let repo = make_temp_dir("live_watch");
        fs::create_dir_all(repo.join("src").join("deep")).unwrap();
        fs::create_dir_all(repo.join("target").join("debug")).unwrap();
        run_git_ok(&repo, &["init", "-b", "main"]);
        fs::write(repo.join(".gitignore"), "target/\n").unwrap();
        fs::write(
            repo.join("src").join("deep").join("mod.rs"),
            "pub fn v() -> u32 { 1 }\n",
        )
        .unwrap();
        run_git_ok(&repo, &["add", "."]);
        run_git_ok(&repo, &["commit", "-m", "init"]);

        let repo_str = repo.to_string_lossy().into_owned();
        let prime_job = jobs::start_dir_query(
            repo_str.clone(),
            vec![repo.join("src").to_string_lossy().into_owned()],
            vec![true],
            false,
            false,
            false,
            5,
            16,
            1,
            true,
        );
        let _ = poll_until_done(prime_job);

        watcher::stop_all_watchers();
        watcher::set_watched_repos(vec![repo_str.clone()]);
        assert_eq!(watcher::watched_repo_count(), 1);
        std::thread::sleep(Duration::from_millis(80));

        fs::write(
            repo.join("target").join("debug").join("artifact.bin"),
            "build output",
        )
        .unwrap();
        std::thread::sleep(Duration::from_millis(450));
        assert!(watcher::take_dirty_repos().is_empty());

        fs::write(
            repo.join("src").join("deep").join("mod.rs"),
            "pub fn v() -> u32 { 2 }\n",
        )
        .unwrap();
        let mut saw_dirty = false;
        for _ in 0..40 {
            let dirty = watcher::take_dirty_repos();
            if dirty.iter().any(|p| p.eq_ignore_ascii_case(&repo_str)) {
                saw_dirty = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(saw_dirty, "expected deep file edit to mark repo dirty");

        watcher::stop_all_watchers();
        assert_eq!(watcher::watched_repo_count(), 0);
        fs::remove_dir_all(&repo).expect("repo folder should be removable once watcher stops");
    }
}
