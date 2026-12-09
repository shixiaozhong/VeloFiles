//! Lightweight size-rotating local file logger and Rust panic hook for VeloFiles.
//!
//! Writes structured single-line records to `%LocalAppData%\VeloFiles\logs\velofiles.log`
//! (with automatic 2 MiB rotation keeping 2 backups, capping disk usage at ~6 MiB).

use std::fs::{self, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, Once, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

const LOG_FILE_NAME: &str = "velofiles.log";
const MAX_LOG_BYTES: u64 = 2 * 1024 * 1024;
const MAX_ROTATED_FILES: usize = 2;
const MAX_MESSAGE_CHARS: usize = 4096;
const MAX_SCOPE_CHARS: usize = 64;
const RECENT_TAIL_BYTES: u64 = 256 * 1024;

static LOG_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
static PANIC_HOOK_ONCE: Once = Once::new();

fn log_mutex() -> &'static Mutex<()> {
    LOG_LOCK.get_or_init(|| Mutex::new(()))
}

/// Resolves the per-user logs directory (`%LocalAppData%\VeloFiles\logs` on Windows).
pub fn resolve_log_dir() -> PathBuf {
    if let Ok(custom) = std::env::var("VELOFILES_LOG_DIR") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }

    #[cfg(windows)]
    {
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            let trimmed = local_app_data.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed).join("VeloFiles").join("logs");
            }
        }
        std::env::temp_dir().join("VeloFiles").join("logs")
    }

    #[cfg(not(windows))]
    {
        if let Ok(state_home) = std::env::var("XDG_STATE_HOME") {
            let trimmed = state_home.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed).join("velofiles").join("logs");
            }
        }
        if let Ok(home) = std::env::var("HOME") {
            let trimmed = home.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed)
                    .join(".local")
                    .join("state")
                    .join("velofiles")
                    .join("logs");
            }
        }
        std::env::temp_dir().join("velofiles").join("logs")
    }
}

/// Ensures the logs directory exists and returns its path string.
pub fn ensure_log_dir_string() -> String {
    let dir = resolve_log_dir();
    let _ = fs::create_dir_all(&dir);
    dir.to_string_lossy().into_owned()
}

/// Installs an idempotent panic hook that records Rust panics to the rolling log file
/// before chaining to the previously registered hook.
pub fn install_panic_hook() {
    PANIC_HOOK_ONCE.call_once(|| {
        let prev_hook = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            let payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
                (*s).to_owned()
            } else if let Some(s) = info.payload().downcast_ref::<String>() {
                s.clone()
            } else {
                "non-string panic payload".to_owned()
            };
            let location = info
                .location()
                .map(|loc| format!("{}:{}:{}", loc.file(), loc.line(), loc.column()))
                .unwrap_or_else(|| "unknown location".to_owned());
            write_log("error", "rust-panic", &format!("{payload} at {location}"));
            prev_hook(info);
        }));
    });
}

fn normalize_level(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "error" | "err" => "ERROR",
        "warn" | "warning" => "WARN",
        "debug" => "DEBUG",
        _ => "INFO",
    }
}

fn sanitize_inline(raw: &str, max_chars: usize) -> String {
    let mut out = String::with_capacity(raw.len().min(max_chars));
    let mut count = 0usize;
    let mut prev_sep = false;

    for ch in raw.trim().chars() {
        if ch == '\r' || ch == '\n' {
            if !prev_sep && !out.is_empty() {
                if count + 3 > max_chars {
                    out.push('…');
                    break;
                }
                out.push_str(" | ");
                count += 3;
                prev_sep = true;
            }
            continue;
        }
        prev_sep = false;
        if ch.is_control() && ch != '\t' {
            continue;
        }
        if count >= max_chars {
            out.push('…');
            break;
        }
        out.push(if ch == '\t' { ' ' } else { ch });
        count += 1;
    }

    out.trim().to_owned()
}

/// Converts Unix epoch milliseconds to an ISO-8601 UTC timestamp (`YYYY-MM-DDTHH:MM:SS.mmmZ`).
fn format_utc_timestamp_ms(epoch_ms: u128) -> String {
    let total_secs = (epoch_ms / 1000) as i64;
    let millis = (epoch_ms % 1000) as u32;
    let days = total_secs.div_euclid(86_400);
    let secs_of_day = total_secs.rem_euclid(86_400);
    let hour = secs_of_day / 3600;
    let minute = (secs_of_day % 3600) / 60;
    let second = secs_of_day % 60;

    // Howard Hinnant's civil_from_days algorithm (proleptic Gregorian calendar).
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + i64::from(month <= 2);

    format!(
        "{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z"
    )
}

fn current_utc_timestamp() -> String {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    format_utc_timestamp_ms(ms)
}

fn rotated_path(base: &Path, index: usize) -> PathBuf {
    PathBuf::from(format!("{}.{index}", base.display()))
}

fn rotate_if_needed(log_path: &Path, max_bytes: u64) {
    let Ok(meta) = fs::metadata(log_path) else {
        return;
    };
    if meta.len() < max_bytes {
        return;
    }

    let oldest = rotated_path(log_path, MAX_ROTATED_FILES);
    let _ = fs::remove_file(&oldest);

    for idx in (1..MAX_ROTATED_FILES).rev() {
        let src = rotated_path(log_path, idx);
        let dst = rotated_path(log_path, idx + 1);
        if src.exists() {
            let _ = fs::rename(&src, &dst);
        }
    }

    let first_backup = rotated_path(log_path, 1);
    let _ = fs::rename(log_path, &first_backup);
}

fn append_log_to_dir(dir: &Path, max_bytes: u64, level: &str, scope: &str, message: &str) {
    let clean_msg = sanitize_inline(message, MAX_MESSAGE_CHARS);
    if clean_msg.is_empty() {
        return;
    }
    let clean_scope = {
        let s = sanitize_inline(scope, MAX_SCOPE_CHARS);
        if s.is_empty() {
            "app".to_owned()
        } else {
            s
        }
    };
    let lvl = normalize_level(level);
    let ts = current_utc_timestamp();
    let line = format!("[{ts}] [{lvl}] [{clean_scope}] {clean_msg}\n");

    let _guard = match log_mutex().lock() {
        Ok(g) => g,
        Err(e) => e.into_inner(),
    };

    if fs::create_dir_all(dir).is_err() {
        return;
    }
    let log_path = dir.join(LOG_FILE_NAME);
    rotate_if_needed(&log_path, max_bytes);

    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&log_path) {
        let _ = file.write_all(line.as_bytes());
    }
}

/// Appends one structured entry to VeloFiles' rolling local log file. Never panics or throws.
pub fn write_log(level: &str, scope: &str, message: &str) {
    let dir = resolve_log_dir();
    append_log_to_dir(&dir, MAX_LOG_BYTES, level, scope, message);
}

fn read_recent_from_dir(dir: &Path, max_lines: usize, errors_only: bool) -> String {
    if max_lines == 0 {
        return String::new();
    }
    let log_path = dir.join(LOG_FILE_NAME);
    let Ok(mut file) = fs::File::open(&log_path) else {
        return String::new();
    };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    if len == 0 {
        return String::new();
    }
    if len > RECENT_TAIL_BYTES {
        let _ = file.seek(SeekFrom::Start(len - RECENT_TAIL_BYTES));
    }
    let mut buf = Vec::new();
    if file.read_to_end(&mut buf).is_err() {
        return String::new();
    }
    let text = String::from_utf8_lossy(&buf);
    let mut lines: Vec<&str> = text
        .lines()
        .filter(|line| {
            if !errors_only {
                return !line.trim().is_empty();
            }
            line.contains("] [ERROR] ") || line.contains("] [WARN] ")
        })
        .collect();
    if lines.len() > max_lines {
        lines = lines.split_off(lines.len() - max_lines);
    }
    lines.join("\n")
}

/// Returns up to `max_lines` recent entries from `velofiles.log` (optionally filtered to WARN/ERROR).
pub fn recent_logs(max_lines: u32, errors_only: bool) -> String {
    let dir = resolve_log_dir();
    let clamped = (max_lines as usize).min(200);
    read_recent_from_dir(&dir, clamped, errors_only)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_utc_timestamps_accurately() {
        assert_eq!(format_utc_timestamp_ms(0), "1970-01-01T00:00:00.000Z");
        // 2026-12-09T12:34:56.789Z = 1_796_819_696_789 ms
        assert_eq!(
            format_utc_timestamp_ms(1_796_819_696_789),
            "2026-12-09T12:34:56.789Z"
        );
    }

    #[test]
    fn writes_rotates_and_reads_recent_error_lines() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("velofiles_log_test_{stamp}"));
        let _ = fs::remove_dir_all(&dir);

        // Use a small max_bytes threshold to exercise rotation cleanly.
        for i in 0..8 {
            append_log_to_dir(
                &dir,
                220,
                if i % 2 == 0 { "info" } else { "error" },
                "updater",
                &format!("line {i}\nsecond part {i}"),
            );
        }

        let active = dir.join(LOG_FILE_NAME);
        let backup1 = rotated_path(&active, 1);
        assert!(active.is_file());
        assert!(backup1.is_file());

        let active_content = fs::read_to_string(&active).unwrap();
        assert!(active_content.contains("second part"));
        assert!(!active_content.contains("\r"));

        append_log_to_dir(&dir, 10_000, "warn", "ipc", "pipe timeout");
        let recent_errors = read_recent_from_dir(&dir, 10, true);
        assert!(recent_errors.contains("[WARN] [ipc] pipe timeout"));
        assert!(!recent_errors.contains("[INFO]"));

        let _ = fs::remove_dir_all(&dir);
    }
}
