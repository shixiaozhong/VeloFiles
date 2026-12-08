//! Standalone Git integration `nshm` crate (`git`).
//!
//! Provides host Git CLI detection, TortoiseGit-style folder/file status overlays
//! with ancestor bubbling, parent-directory multi-repository scanning, LRU caching,
//! and extensible CLI primitives for future Git workflows.

mod cache;
mod cli;
mod discovery;
mod jobs;
mod status;
mod types;
mod watcher;

use nsh_core::prelude::*;

pub use types::{
    GitEntryStatus, GitEnvironment, GitPollSnapshot, GitRepoSummary, GitStatusKind,
};

/// Exports the `git` native module to TSX.
#[native_module("git")]
fn native(registry: &mut Registry) {
    registry.module::<Git>();
}

/// Git repository status, environment detection, and cache control.
#[module]
pub struct Git;

#[module]
impl Git {
    /// Returns whether a working `git` executable is currently detected.
    pub fn is_available() -> bool {
        cli::is_available()
    }

    /// Probes the host Git CLI environment (version and resolved executable path).
    pub fn probe_environment(force: bool) -> GitEnvironment {
        cli::probe_environment(force)
    }

    /// Asynchronously probes the host Git CLI environment off the UI thread.
    pub async fn probe_environment_async(force: bool) -> GitEnvironment {
        #[cfg(not(target_arch = "wasm32"))]
        {
            blocking(move || cli::probe_environment(force))
                .await
                .unwrap_or_else(|_| GitEnvironment {
                    available: false,
                    version: String::new(),
                    executable_path: String::new(),
                    error: Some("Git probe worker failed".to_owned()),
                })
        }
        #[cfg(target_arch = "wasm32")]
        {
            cli::probe_environment(force)
        }
    }

    /// Configures a custom `git` executable path (empty string restores auto-detection from `PATH`).
    pub fn set_executable_path(path: String) -> GitEnvironment {
        cache::clear_all();
        cli::set_executable_path(path)
    }

    /// Asynchronously configures a custom `git` executable path and probes it off the UI thread.
    pub async fn set_executable_path_async(path: String) -> GitEnvironment {
        #[cfg(not(target_arch = "wasm32"))]
        {
            blocking(move || {
                cache::clear_all();
                cli::set_executable_path(path)
            })
            .await
            .unwrap_or_else(|_| GitEnvironment {
                available: false,
                version: String::new(),
                executable_path: String::new(),
                error: Some("Git probe worker failed".to_owned()),
            })
        }
        #[cfg(target_arch = "wasm32")]
        {
            cache::clear_all();
            cli::set_executable_path(path)
        }
    }

    /// Starts an asynchronous Git status scan for `dir_path` and its direct children.
    ///
    /// Inside a Git repository, resolves all child files and folders with ancestor bubbling.
    /// Outside a repository, optionally scans direct child directories that contain `.git`.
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
        jobs::start_dir_query(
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
        )
    }

    /// Returns newly resolved entry statuses and repository summary for `job_id`.
    pub fn poll_job(job_id: u32) -> Option<GitPollSnapshot> {
        jobs::poll_job(job_id)
    }

    /// Cancels and releases `job_id`.
    pub fn release_job(job_id: u32) {
        jobs::release_job(job_id);
    }

    /// Cancels all active Git status jobs.
    pub fn cancel_all_jobs() {
        jobs::cancel_all_jobs();
    }

    /// Invalidates cached Git status overlapping `path`.
    pub fn invalidate_path(path: String) {
        cache::invalidate_path(&path);
    }

    /// Clears all cached repository statuses and discovery entries.
    pub fn clear_cache() {
        cache::clear_all();
    }

    /// Replaces the set of actively watched Git repository roots for live subtree change detection.
    pub fn set_watched_repos(repo_roots: Vec<String>) {
        watcher::set_watched_repos(repo_roots);
    }

    /// Stops all active Git repository watchers immediately and releases OS directory handles.
    pub fn stop_all_watchers() {
        watcher::stop_all_watchers();
    }

    /// Synchronously releases Git directory watcher handles overlapping any of `paths` (call before delete/trash).
    pub fn unwatch_under(paths: Vec<String>) {
        watcher::unwatch_under(&paths);
    }

    /// Drains repository roots whose debounced working-tree or `.git` change window has settled.
    pub fn take_dirty_repos() -> Vec<String> {
        watcher::take_dirty_repos()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::status::parse_porcelain_v2;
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
        let dir = std::env::temp_dir().join(format!("velofiles_git_test_{prefix}_{nanos}"));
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
            if let Some(snap) = Git::poll_job(job_id) {
                if snap.repo_summary.is_some() {
                    summary = snap.repo_summary;
                }
                all_updates.extend(snap.updates);
                if snap.done {
                    Git::release_job(job_id);
                    return (summary, all_updates);
                }
            }
            std::thread::sleep(Duration::from_millis(15));
        }
        Git::release_job(job_id);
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
            data.resolve_entry(&p("brand_new_dir/inside.txt"), false, false).status,
            GitStatusKind::Untracked
        );
        // Ignored folder MUST NOT show green clean when include_ignored = false!
        assert_eq!(
            data.resolve_entry(&p("target"), true, false).status,
            GitStatusKind::None
        );
        assert_eq!(
            data.resolve_entry(&p("target/debug"), true, false).status,
            GitStatusKind::None
        );
        assert_eq!(
            data.resolve_entry(&p("target"), true, true).status,
            GitStatusKind::Ignored
        );
        assert_eq!(
            data.resolve_entry(&p("debug.log"), false, true).status,
            GitStatusKind::Ignored
        );
        assert_eq!(
            data.resolve_entry(&p("clean_dir"), true, false).status,
            GitStatusKind::Clean
        );
        assert_eq!(
            data.resolve_entry(&p(".git"), true, true).status,
            GitStatusKind::None
        );
    }

    #[test]
    fn scans_real_repo_nested_bubbling_ignored_and_parent_multi_repo() {
        let _guard = env_test_lock().lock().unwrap_or_else(|e| e.into_inner());
        let env = Git::probe_environment(true);
        if !env.available {
            // Gracefully skip integration checks on environments without git installed.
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

        // Set up clean repo
        run_git_ok(&repo_clean, &["init", "-b", "main"]);
        fs::write(repo_clean.join("sub").join("ok.txt"), "hello\n").unwrap();
        run_git_ok(&repo_clean, &["add", "."]);
        run_git_ok(&repo_clean, &["commit", "-m", "initial"]);

        // Set up dirty repo with modified nested file, untracked file, and ignored folder
        run_git_ok(&repo_dirty, &["init", "-b", "develop"]);
        fs::write(repo_dirty.join(".gitignore"), "build_out/\n*.tmp\n").unwrap();
        fs::write(repo_dirty.join("src").join("nested").join("app.rs"), "fn main() {}\n").unwrap();
        fs::write(repo_dirty.join("clean_pkg").join("lib.rs"), "pub fn x() {}\n").unwrap();
        run_git_ok(&repo_dirty, &["add", "."]);
        run_git_ok(&repo_dirty, &["commit", "-m", "initial"]);

        // Make nested file modified + create ignored file in build_out + untracked file
        fs::write(
            repo_dirty.join("src").join("nested").join("app.rs"),
            "fn main() { println!(\"changed\"); }\n",
        )
        .unwrap();
        fs::write(repo_dirty.join("build_out").join("artifact.bin"), "ignored").unwrap();
        fs::write(repo_dirty.join("notes.md"), "untracked").unwrap();

        // 1) Scan inside `repo_dirty`
        let child_paths = vec![
            repo_dirty.join("src").to_string_lossy().into_owned(),
            repo_dirty.join("clean_pkg").to_string_lossy().into_owned(),
            repo_dirty.join("build_out").to_string_lossy().into_owned(),
            repo_dirty.join("notes.md").to_string_lossy().into_owned(),
            repo_dirty.join(".git").to_string_lossy().into_owned(),
        ];
        let child_is_dirs = vec![true, true, true, false, true];
        let job_id = Git::start_dir_query(
            repo_dirty.to_string_lossy().into_owned(),
            child_paths.clone(),
            child_is_dirs.clone(),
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
        assert_eq!(by_name("build_out"), None); // ignored hidden when include_ignored=false
        assert_eq!(by_name(".git"), None);

        // 2) Scan parent workspace directory containing both repos + non-repo folder
        let parent_children = vec![
            repo_clean.to_string_lossy().into_owned(),
            repo_dirty.to_string_lossy().into_owned(),
            plain_dir.to_string_lossy().into_owned(),
        ];
        let parent_job = Git::start_dir_query(
            workspace.to_string_lossy().into_owned(),
            parent_children,
            vec![true, true, true],
            false,
            true,
            false,
            5,
            64,
            2,
            true,
        );
        let (parent_summary, parent_updates) = poll_until_done(parent_job);
        assert!(parent_summary.is_none());
        let clean_entry = parent_updates
            .iter()
            .find(|u| Path::new(&u.path).file_name().and_then(|n| n.to_str()) == Some("repo_clean"))
            .expect("clean child repo should be reported");
        assert_eq!(clean_entry.status, GitStatusKind::Clean);
        assert!(clean_entry.is_repo_root);
        assert_eq!(clean_entry.branch.as_deref(), Some("main"));

        let dirty_entry = parent_updates
            .iter()
            .find(|u| Path::new(&u.path).file_name().and_then(|n| n.to_str()) == Some("repo_dirty"))
            .expect("dirty child repo should be reported");
        assert_eq!(dirty_entry.status, GitStatusKind::Modified);
        assert!(dirty_entry.is_repo_root);
        assert_eq!(dirty_entry.branch.as_deref(), Some("develop"));

        assert!(parent_updates
            .iter()
            .all(|u| Path::new(&u.path).file_name().and_then(|n| n.to_str()) != Some("not_a_repo")));

        let _ = fs::remove_dir_all(&workspace);
    }

    #[test]
    fn gracefully_handles_invalid_custom_executable_path() {
        let _guard = env_test_lock().lock().unwrap_or_else(|e| e.into_inner());
        let missing = Git::set_executable_path("Z:\\definitely_missing_git_bin_12345.exe".into());
        assert!(!missing.available);
        assert!(missing.error.is_some());
        // Restore auto-detection
        let _ = Git::set_executable_path(String::new());
    }

    #[test]
    fn parses_notify_buffer_and_filters_git_noise_and_ignored_paths() {
        // Build a synthetic 2-entry Windows FILE_NOTIFY_INFORMATION buffer.
        let encode_entry = |name: &str, has_next: bool| -> Vec<u8> {
            let wide: Vec<u16> = name.encode_utf16().collect();
            let name_bytes = (wide.len() * 2) as u32;
            let raw_len = 12 + name_bytes as usize;
            let padded_len = (raw_len + 3) & !3;
            let next_offset: u32 = if has_next { padded_len as u32 } else { 0 };
            let mut buf = Vec::with_capacity(padded_len);
            buf.extend_from_slice(&next_offset.to_le_bytes());
            buf.extend_from_slice(&3u32.to_le_bytes()); // FILE_ACTION_MODIFIED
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

        // Noise filtering rules
        assert!(watcher::should_ignore_event("fake_key", ".git\\objects\\ab\\1234", false));
        assert!(watcher::should_ignore_event("fake_key", ".git\\logs\\HEAD", false));
        assert!(watcher::should_ignore_event("fake_key", ".git\\index.lock", false));
        assert!(!watcher::should_ignore_event("fake_key", ".git\\index", false));
        assert!(!watcher::should_ignore_event("fake_key", ".git\\HEAD", false));
        assert!(!watcher::should_ignore_event("fake_key", ".git\\refs\\heads\\main", false));
        assert!(!watcher::should_ignore_event("fake_key", "src\\deep\\file.ts", false));
    }

    #[cfg(windows)]
    #[test]
    fn watches_deep_repo_edits_filters_ignored_and_releases_handle_on_stop() {
        let _guard = env_test_lock().lock().unwrap_or_else(|e| e.into_inner());
        let env = Git::probe_environment(true);
        if !env.available {
            return;
        }

        let repo = make_temp_dir("live_watch");
        fs::create_dir_all(repo.join("src").join("deep")).unwrap();
        fs::create_dir_all(repo.join("target").join("debug")).unwrap();
        run_git_ok(&repo, &["init", "-b", "main"]);
        fs::write(repo.join(".gitignore"), "target/\n").unwrap();
        fs::write(repo.join("src").join("deep").join("mod.rs"), "pub fn v() -> u32 { 1 }\n").unwrap();
        run_git_ok(&repo, &["add", "."]);
        run_git_ok(&repo, &["commit", "-m", "init"]);

        let repo_str = repo.to_string_lossy().into_owned();
        // Prime cache so `target/` is recorded in `ignored_paths`.
        let prime_job = Git::start_dir_query(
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

        Git::stop_all_watchers();
        Git::set_watched_repos(vec![repo_str.clone()]);
        assert_eq!(watcher::watched_repo_count(), 1);
        std::thread::sleep(Duration::from_millis(80));

        // 1) Writing inside `.gitignore`-d `target/` must NOT trigger a dirty repo event.
        fs::write(repo.join("target").join("debug").join("artifact.bin"), "build output").unwrap();
        std::thread::sleep(Duration::from_millis(450));
        assert!(
            Git::take_dirty_repos().is_empty(),
            "ignored directory write should be filtered out"
        );

        // 2) Modifying a deeply nested tracked file MUST trigger a debounced dirty repo event.
        fs::write(repo.join("src").join("deep").join("mod.rs"), "pub fn v() -> u32 { 2 }\n").unwrap();
        let mut saw_dirty = false;
        for _ in 0..40 {
            let dirty = Git::take_dirty_repos();
            if dirty.iter().any(|p| p.eq_ignore_ascii_case(&repo_str)) {
                saw_dirty = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(saw_dirty, "expected deep file edit to mark repo dirty");

        // 3) Stopping watchers must immediately release directory handle so removal succeeds.
        Git::stop_all_watchers();
        assert_eq!(watcher::watched_repo_count(), 0);
        fs::remove_dir_all(&repo).expect("repo folder should be removable once watcher stops");
    }
}
