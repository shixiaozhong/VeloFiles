//! Host `git` CLI detection, custom path override, and timeout-guarded command execution.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use crate::types::GitEnvironment;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

struct CliConfig {
    custom_path: String,
    cached_env: Option<GitEnvironment>,
}

fn cli_config() -> &'static Mutex<CliConfig> {
    static CFG: OnceLock<Mutex<CliConfig>> = OnceLock::new();
    CFG.get_or_init(|| {
        Mutex::new(CliConfig {
            custom_path: String::new(),
            cached_env: None,
        })
    })
}

/// Updates the optional custom `git` executable path (empty string restores auto-detection).
pub fn set_executable_path(path: String) -> GitEnvironment {
    let trimmed = path.trim().to_owned();
    {
        let mut cfg = cli_config().lock().unwrap_or_else(|e| e.into_inner());
        cfg.custom_path = trimmed;
        cfg.cached_env = None;
    }
    probe_environment(true)
}

/// Returns the cached Git CLI environment, probing once if not yet checked.
pub fn probe_environment(force: bool) -> GitEnvironment {
    let custom_path = {
        let cfg = cli_config().lock().unwrap_or_else(|e| e.into_inner());
        if !force {
            if let Some(env) = &cfg.cached_env {
                return env.clone();
            }
        }
        cfg.custom_path.clone()
    };

    let env = detect_git(&custom_path);
    let mut cfg = cli_config().lock().unwrap_or_else(|e| e.into_inner());
    if cfg.custom_path == custom_path {
        cfg.cached_env = Some(env.clone());
    }
    env
}

/// Fast check for whether Git is currently detected as available.
pub fn is_available() -> bool {
    probe_environment(false).available
}

/// Returns the currently configured executable string (`custom_path` or `"git"`).
pub fn current_executable() -> String {
    let cfg = cli_config().lock().unwrap_or_else(|e| e.into_inner());
    if !cfg.custom_path.is_empty() {
        cfg.custom_path.clone()
    } else if let Some(env) = &cfg.cached_env {
        if !env.executable_path.is_empty() {
            return env.executable_path.clone();
        }
        "git".to_owned()
    } else {
        "git".to_owned()
    }
}

fn resolve_on_path(binary_name: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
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

fn detect_git(custom_path: &str) -> GitEnvironment {
    let resolved_path: String = if !custom_path.is_empty() {
        let p = Path::new(custom_path);
        if !p.is_file() {
            return GitEnvironment {
                available: false,
                version: String::new(),
                executable_path: custom_path.to_owned(),
                error: Some(format!("Git executable not found: {custom_path}")),
            };
        }
        custom_path.to_owned()
    } else if let Some(found) = resolve_on_path("git") {
        found.to_string_lossy().into_owned()
    } else {
        "git".to_owned()
    };

    match run_raw_command(&resolved_path, None, &["--version"], Duration::from_secs(3)) {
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

/// Runs a Git subcommand inside `repo_root` with optional-locks disabled and a strict timeout.
pub fn run_git(repo_root: &Path, args: &[&str], timeout: Duration) -> Result<Vec<u8>, String> {
    let exe = current_executable();
    let mut full_args: Vec<&str> = Vec::with_capacity(args.len() + 3);
    full_args.push("--no-optional-locks");
    full_args.push("-c");
    full_args.push("core.quotepath=false");
    full_args.extend_from_slice(args);
    run_raw_command(&exe, Some(repo_root), &full_args, timeout)
}

fn run_raw_command(
    exe: &str,
    cwd: Option<&Path>,
    args: &[&str],
    timeout: Duration,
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

    let mut child = cmd.spawn().map_err(|e| format!("Failed to spawn git: {e}"))?;

    let mut stdout_pipe = child.stdout.take();
    let mut stderr_pipe = child.stderr.take();

    let stdout_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stdout_pipe.take() {
            let _ = pipe.read_to_end(&mut buf);
        }
        buf
    });
    let stderr_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stderr_pipe.take() {
            let _ = pipe.read_to_end(&mut buf);
        }
        buf
    });

    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = stdout_handle.join();
                    let _ = stderr_handle.join();
                    return Err(format!("git command timed out after {}ms", timeout.as_millis()));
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
