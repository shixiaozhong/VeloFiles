//! Only immutable arguments from an approved signed tool profile reach the process.
use serde::Deserialize;
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Profile {
    program: String,
    pub(crate) marker: String,
    probe: Vec<String>,
    version_prefix: String,
    args: Vec<String>,
    env: std::collections::BTreeMap<String, String>,
    pointer: Option<String>,
    pub(crate) backlink: Option<String>,
    index: Vec<String>,
    head: String,
    reference: Option<String>,
    shared: Option<String>,
}
impl Profile {
    pub fn parse(value: &serde_json::Value) -> Result<Self, String> {
        let profile: Self = serde_json::from_value(value.clone()).map_err(|e| e.to_string())?;
        if !profile
            .program
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c))
            || profile.program.is_empty()
            || profile.args.is_empty()
            || [&profile.marker, &profile.head]
                .into_iter()
                .chain(profile.index.iter())
                .chain(profile.backlink.iter())
                .chain(profile.shared.iter())
                .any(|s| s.is_empty() || s.contains(['/', '\\', ':']) || s == "." || s == "..")
        {
            return Err("Invalid workspace tool profile".into());
        }
        Ok(profile)
    }
}

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use std::thread;
use std::time::{Duration, Instant};

use crate::ToolEnvironment;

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

fn is_local_absolute(path: &Path) -> bool {
    if !path.is_absolute() {
        return false;
    }
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        matches!(
            path.components().next(),
            Some(Component::Prefix(pre))
                if matches!(pre.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_))
        )
    }
    #[cfg(not(windows))]
    {
        true
    }
}

pub fn detect(profile: &Profile, custom_path: &str) -> ToolEnvironment {
    let resolved_path: String = if !custom_path.is_empty() {
        let p = Path::new(custom_path);
        if !is_local_absolute(p)
            || !p.is_file()
            || !p
                .file_stem()
                .and_then(|s| s.to_str())
                .is_some_and(|s| s.eq_ignore_ascii_case(&profile.program))
            || (cfg!(windows)
                && !p
                    .extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("exe")))
        {
            return ToolEnvironment {
                available: false,
                version: String::new(),
                executable_path: custom_path.to_owned(),
                error: Some(format!("Tool executable not found: {custom_path}")),
            };
        }
        custom_path.to_owned()
    } else if let Some(found) = resolve_on_path(&format!(
        "{}{}",
        profile.program,
        std::env::consts::EXE_SUFFIX
    )) {
        found.to_string_lossy().into_owned()
    } else {
        return ToolEnvironment {
            error: Some("Tool not found on PATH".into()),
            ..Default::default()
        };
    };

    match run_raw_command(
        &resolved_path,
        None,
        profile,
        &profile.probe,
        Duration::from_secs(3),
        || true,
    ) {
        Ok(stdout) => {
            let text = String::from_utf8_lossy(&stdout).trim().to_owned();
            let version = text
                .strip_prefix(&profile.version_prefix)
                .unwrap_or(&text)
                .trim()
                .to_owned();
            ToolEnvironment {
                available: !version.is_empty(),
                version,
                executable_path: resolved_path,
                error: None,
            }
        }
        Err(err) => ToolEnvironment {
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

pub fn query(
    profile: &Profile,
    exe: &str,
    root: &Path,
    timeout: Duration,
) -> Result<Vec<u8>, String> {
    query_until(profile, exe, root, timeout, || true)
}
pub(crate) fn query_until(
    profile: &Profile,
    exe: &str,
    root: &Path,
    timeout: Duration,
    running: impl Fn() -> bool,
) -> Result<Vec<u8>, String> {
    if !running() || !has_marker(profile, root) {
        return Err("Missing repository or closed session".into());
    }
    // Only this operation is exposed. No argument or shell string comes from the worker.
    run_raw_command(exe, Some(root), profile, &profile.args, timeout, running)
}

fn run_raw_command(
    exe: &str,
    cwd: Option<&Path>,
    profile: &Profile,
    args: &[String],
    timeout: Duration,
    running: impl Fn() -> bool,
) -> Result<Vec<u8>, String> {
    let mut cmd = Command::new(exe);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .envs(&profile.env);

    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }

    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn tool: {e}"))?;

    #[cfg(all(windows, feature = "host"))]
    let tool_job = {
        use std::os::windows::io::AsHandle;
        plugin_process::create_tool_job()
            .ok()
            .filter(|job| plugin_process::assign_process_to_job(job, child.as_handle()).is_ok())
    };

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
                    #[cfg(all(windows, feature = "host"))]
                    drop(tool_job);
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = stdout_handle.join();
                    let _ = stderr_handle.join();
                    return Err(format!(
                        "tool command timed out after {}ms",
                        timeout.as_millis()
                    ));
                }
                thread::sleep(Duration::from_millis(8));
            }
            Err(e) => {
                #[cfg(all(windows, feature = "host"))]
                drop(tool_job);
                let _ = child.kill();
                let _ = child.wait();
                let _ = stdout_handle.join();
                let _ = stderr_handle.join();
                return Err(format!("Failed waiting for tool: {e}"));
            }
        }
    };
    #[cfg(all(windows, feature = "host"))]
    drop(tool_job);

    let stdout = stdout_handle.join().unwrap_or_default();
    let stderr = stderr_handle.join().unwrap_or_default();

    if stdout.len() > 16 * 1024 * 1024 {
        return Err("Tool output limit exceeded".into());
    }
    if status.success() {
        Ok(stdout)
    } else {
        let msg = String::from_utf8_lossy(&stderr).trim().to_owned();
        if msg.is_empty() {
            Err(format!("Tool exited with status {status}"))
        } else {
            Err(msg)
        }
    }
}

pub fn has_marker(profile: &Profile, dir: &Path) -> bool {
    let marker = dir.join(&profile.marker);
    fs::metadata(&marker).is_ok()
}

pub fn find_root(profile: &Profile, start: &Path) -> Option<PathBuf> {
    let mut cur = if start.is_file() {
        start.parent()?.to_path_buf()
    } else {
        start.to_path_buf()
    };

    for _ in 0..64 {
        if has_marker(profile, &cur) {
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

pub fn metadata_dir(profile: &Profile, repo_root: &Path) -> Option<PathBuf> {
    let marker = repo_root.join(&profile.marker);
    let meta = fs::metadata(&marker).ok()?;
    if meta.is_dir() {
        return Some(marker);
    }
    if meta.is_file() {
        let content = small_text(&marker)?;
        let line = content.lines().next()?.trim();
        let raw = line.strip_prefix(profile.pointer.as_ref()?)?.trim();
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
        if let Ok(mtime) = meta.modified()
            && let Ok(dur) = mtime.duration_since(UNIX_EPOCH)
        {
            dur.as_secs().hash(hasher);
            dur.subsec_nanos().hash(hasher);
        }
    } else {
        0u8.hash(hasher);
    }
}

/// Fingerprint only declared metadata and safe relative references.
pub fn fingerprint(profile: &Profile, root: &Path) -> u64 {
    let Some(dir) = metadata_dir(profile, root) else {
        return 0;
    };
    let mut hasher = DefaultHasher::new();
    let head = dir.join(&profile.head);
    hash_file_meta(&head, &mut hasher);
    for name in &profile.index {
        hash_file_meta(&dir.join(name), &mut hasher);
    }
    if let Some(text) = small_text(&head) {
        text.trim().hash(&mut hasher);
        if let Some(prefix) = &profile.reference
            && let Some(raw) = text.trim().strip_prefix(prefix)
        {
            let rel = Path::new(raw.trim());
            if rel
                .components()
                .all(|part| matches!(part, std::path::Component::Normal(_)))
            {
                let direct = dir.join(rel);
                if direct.exists() {
                    hash_file_meta(&direct, &mut hasher);
                } else if let Some(shared) = &profile.shared
                    && let Some(base) = small_text(&dir.join(shared))
                {
                    let base = dir.join(base.trim());
                    hash_file_meta(&base.join(rel), &mut hasher);
                    for name in &profile.index {
                        hash_file_meta(&base.join(name), &mut hasher);
                    }
                }
            }
        }
    }
    hasher.finish()
}
