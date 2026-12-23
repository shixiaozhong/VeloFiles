//! Host `git` CLI detection, custom path override, and timeout-guarded command execution.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use std::thread;
use std::time::{Duration, Instant};

use crate::GitEnvironment;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

use std::{
    collections::hash_map::DefaultHasher,
    fs,
    hash::{Hash, Hasher},
    time::UNIX_EPOCH,
};

fn resolve_on_path(binary_name: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        if !dir.is_absolute() {
            continue;
        }
        let candidate = dir.join(binary_name);
        if candidate.is_file() {
            return Some(candidate);
        }
        #[cfg(windows)]
        {
            if !binary_name.to_ascii_lowercase().ends_with(".exe") {
                let exe = dir.join(format!("{binary_name}.exe"));
                if exe.is_file() {
                    return Some(exe);
                }
            }
        }
    }
    None
}

pub fn detect_git(custom_path: &str) -> GitEnvironment {
    let resolved_path: String = if !custom_path.is_empty() {
        let p = Path::new(custom_path);
        if !p.is_absolute()
            || !p.is_file()
            || (cfg!(windows)
                && !p
                    .extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("exe")))
        {
            return GitEnvironment {
                available: false,
                version: String::new(),
                executable_path: custom_path.to_owned(),
                error: Some(format!("Git executable not found: {custom_path}")),
            };
        }
        custom_path.to_owned()
    } else if let Some(found) = resolve_on_path(if cfg!(windows) { "git.exe" } else { "git" }) {
        found.to_string_lossy().into_owned()
    } else {
        return GitEnvironment {
            error: Some("Git not found on PATH".into()),
            ..Default::default()
        };
    };

    match run_raw_command(
        &resolved_path,
        None,
        &["--version"],
        Duration::from_secs(3),
        || true,
    ) {
        Ok(stdout) => {
            let text = String::from_utf8_lossy(&stdout).trim().to_owned();
            let version = text
                .strip_prefix("git version ")
                .unwrap_or(&text)
                .trim()
                .to_owned();
            GitEnvironment {
                available: !version.is_empty(),
                version,
                executable_path: resolved_path,
                error: None,
            }
        }
        Err(err) => GitEnvironment {
            available: false,
            version: String::new(),
            executable_path: if custom_path.is_empty() {
                String::new()
            } else {
                custom_path.to_owned()
            },
            error: Some(err),
        },
    }
}

pub fn status(exe: &str, root: &Path, timeout: Duration) -> Result<Vec<u8>, String> {
    status_until(exe, root, timeout, || true)
}
pub(crate) fn status_until(
    exe: &str,
    root: &Path,
    timeout: Duration,
    running: impl Fn() -> bool,
) -> Result<Vec<u8>, String> {
    if !running() || !has_git_marker(root) {
        return Err("Missing repository or closed session".into());
    }
    // Only this operation is exposed. No argument or shell string comes from the worker.
    run_raw_command(
        exe,
        Some(root),
        &[
            "--no-optional-locks",
            "-c",
            "core.quotepath=false",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.hooksPath=NUL",
            "status",
            "--porcelain=v2",
            "--branch",
            "-z",
            "--untracked-files=normal",
            "--ignored=matching",
        ],
        timeout,
        running,
    )
}

fn run_raw_command(
    exe: &str,
    cwd: Option<&Path>,
    args: &[&str],
    timeout: Duration,
    running: impl Fn() -> bool,
) -> Result<Vec<u8>, String> {
    let mut cmd = Command::new(exe);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("LC_ALL", "C");

    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }

    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn git: {e}"))?;

    let mut stdout_pipe = child.stdout.take();
    let mut stderr_pipe = child.stderr.take();

    let stdout_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stdout_pipe.take() {
            let _ = pipe
                .by_ref()
                .take(16 * 1024 * 1024 + 1)
                .read_to_end(&mut buf);
            let _ = std::io::copy(&mut pipe, &mut std::io::sink());
        }
        buf
    });
    let stderr_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stderr_pipe.take() {
            let _ = pipe
                .by_ref()
                .take(16 * 1024 * 1024 + 1)
                .read_to_end(&mut buf);
            let _ = std::io::copy(&mut pipe, &mut std::io::sink());
        }
        buf
    });

    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if !running() || Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = stdout_handle.join();
                    let _ = stderr_handle.join();
                    return Err(format!(
                        "git command timed out after {}ms",
                        timeout.as_millis()
                    ));
                }
                thread::sleep(Duration::from_millis(8));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stdout_handle.join();
                let _ = stderr_handle.join();
                return Err(format!("Failed waiting for git: {e}"));
            }
        }
    };

    let stdout = stdout_handle.join().unwrap_or_default();
    let stderr = stderr_handle.join().unwrap_or_default();

    if stdout.len() > 16 * 1024 * 1024 {
        return Err("Git output limit exceeded".into());
    }
    if status.success() {
        Ok(stdout)
    } else {
        let msg = String::from_utf8_lossy(&stderr).trim().to_owned();
        if msg.is_empty() {
            Err(format!("git exited with status {status}"))
        } else {
            Err(msg)
        }
    }
}

/// Returns true when `dir` directly contains a `.git` folder or worktree `.git` file.
pub fn has_git_marker(dir: &Path) -> bool {
    let marker = dir.join(".git");
    fs::metadata(&marker).is_ok()
}

/// Walks upward from `start` to locate the nearest enclosing Git repository root.
pub fn find_repo_root(start: &Path) -> Option<PathBuf> {
    let mut cur = if start.is_file() {
        start.parent()?.to_path_buf()
    } else {
        start.to_path_buf()
    };

    for _ in 0..64 {
        if has_git_marker(&cur) {
            return Some(cur);
        }
        if !cur.pop() {
            break;
        }
    }
    None
}

fn normalize_lexical_path(path: &Path) -> PathBuf {
    use std::path::Component;
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                if !out.pop() {
                    out.push(comp.as_os_str());
                }
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// Resolves the actual `.git` metadata directory (supporting standard repos, worktrees, and submodules).
pub fn resolve_git_dir(repo_root: &Path) -> Option<PathBuf> {
    let dot_git = repo_root.join(".git");
    let meta = fs::metadata(&dot_git).ok()?;
    if meta.is_dir() {
        return Some(dot_git);
    }
    if meta.is_file() {
        let content = small_text(&dot_git)?;
        let line = content.lines().next()?.trim();
        let raw = line.strip_prefix("gitdir:")?.trim();
        let candidate = PathBuf::from(raw);
        if candidate.is_absolute() {
            return Some(normalize_lexical_path(&candidate));
        }
        return Some(normalize_lexical_path(&repo_root.join(candidate)));
    }
    None
}

fn small_text(path: &Path) -> Option<String> {
    let mut text = String::new();
    fs::File::open(path)
        .ok()?
        .take(65536)
        .read_to_string(&mut text)
        .ok()?;
    Some(text)
}

fn hash_file_meta(path: &Path, hasher: &mut DefaultHasher) {
    if let Ok(meta) = fs::metadata(path) {
        1u8.hash(hasher);
        meta.len().hash(hasher);
        if let Ok(mtime) = meta.modified() {
            if let Ok(dur) = mtime.duration_since(UNIX_EPOCH) {
                dur.as_secs().hash(hasher);
                dur.subsec_nanos().hash(hasher);
            }
        }
    } else {
        0u8.hash(hasher);
    }
}

/// Computes a fast metadata fingerprint over `.git/HEAD`, `.git/index`, active branch ref, and `packed-refs`.
pub fn git_meta_fingerprint(repo_root: &Path) -> u64 {
    let Some(git_dir) = resolve_git_dir(repo_root) else {
        return 0;
    };
    let mut hasher = DefaultHasher::new();
    let head_path = git_dir.join("HEAD");
    hash_file_meta(&head_path, &mut hasher);
    hash_file_meta(&git_dir.join("index"), &mut hasher);
    hash_file_meta(&git_dir.join("packed-refs"), &mut hasher);
    hash_file_meta(&git_dir.join("MERGE_HEAD"), &mut hasher);
    hash_file_meta(&git_dir.join("REBASE_HEAD"), &mut hasher);

    if let Some(head_text) = small_text(&head_path) {
        let trimmed = head_text.trim();
        trimmed.hash(&mut hasher);
        if let Some(ref_rel) = trimmed.strip_prefix("ref:") {
            let ref_rel = ref_rel.trim();
            // For linked worktrees, refs may live under commondir.
            let direct_ref = git_dir.join(ref_rel);
            if direct_ref.exists() {
                hash_file_meta(&direct_ref, &mut hasher);
            } else if let Some(common_raw) = small_text(&git_dir.join("commondir")) {
                let common_dir = git_dir.join(common_raw.trim());
                hash_file_meta(&common_dir.join(ref_rel), &mut hasher);
                hash_file_meta(&common_dir.join("packed-refs"), &mut hasher);
            }
        }
    }

    hasher.finish()
}
