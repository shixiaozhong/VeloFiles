use super::*;
use std::thread;

fn fixture() -> &'static Path {
    static BIN: OnceLock<PathBuf> = OnceLock::new();
    BIN.get_or_init(|| {
        let path = std::env::current_exe().unwrap().with_file_name(format!(
            "fault-{}{}",
            std::process::id(),
            std::env::consts::EXE_SUFFIX
        ));
        assert!(
            std::process::Command::new("rustc")
                .args(["--edition=2024", "tests/fixtures/fault.rs", "-o"])
                .arg(&path)
                .status()
                .unwrap()
                .success()
        );
        path
    })
}

#[test]
fn service_recovers_after_crash_timeout_and_overflow() {
    let path = fixture();
    let slot = Slot::default();
    for op in ["crash", "hang", "oversize"] {
        let start = Instant::now();
        assert!(
            slot.call_until(path, op.into(), start + Duration::from_millis(600))
                .is_err()
        );
        assert!(start.elapsed() < Duration::from_secs(2));
        assert_eq!(slot.call(path, "ping".into()).unwrap(), "ok");
    }
}

#[test]
fn shutdown_interrupts_a_blocked_service_and_invalidates_queued_calls() {
    let path = fixture();
    let slot = slot_for("test.stop");
    assert_eq!(slot.call(path, "ping".into()).unwrap(), "ok");
    let pending = slot.clone();
    let worker = thread::spawn(move || pending.call(path, "hang".into()));
    thread::sleep(Duration::from_millis(100));
    let start = Instant::now();
    stop_service("test.stop");
    assert!(worker.join().unwrap().is_err());
    assert!(start.elapsed() < Duration::from_secs(1));
    assert!(slot.call(path, "ping".into()).is_err());
}

fn once(path: &Path, input: Vec<u8>, timeout: Duration) -> Result<Vec<u8>, String> {
    plugin_process::run_selected("test.once", path, vec![], timeout, |_| input)
}

#[test]
fn one_shot_checks_exit_code_and_discards_stderr() {
    let run = |op: &str| once(fixture(), op.as_bytes().to_vec(), Duration::from_secs(3));
    assert!(run("crash").is_err());
    assert!(run("bad-exit").unwrap_err().contains("42"));
    assert!(run("oversize").unwrap_err().contains("limit"));
    assert_eq!(run("noisy").unwrap(), b"ok\n");
}

#[test]
fn deadline_covers_blocked_write_read_and_exit() {
    let path = fixture();
    let mut inputs = vec![
        "hang".to_string(),
        format!("hang\n{}", "x".repeat(2 * 1024 * 1024)),
    ];
    if cfg!(windows) {
        inputs.push("close".to_string());
    }
    for input in inputs {
        let start = Instant::now();
        let err = once(path, input.into_bytes(), Duration::from_millis(500)).unwrap_err();
        assert!(err.contains("timed out"), "{err}");
        assert!(start.elapsed() < Duration::from_secs(2));
    }
}

#[cfg(windows)]
#[test]
fn job_denies_descendants() {
    let path = fixture();
    let marker = path.with_extension("marker");
    let input = format!("tree {}", marker.display());
    let reply = once(path, input.into_bytes(), Duration::from_secs(3)).unwrap();
    assert_eq!(reply, b"blocked\n");
    assert!(!marker.exists());
}

fn invoke(id: &str, mode: &str, ms: u64) -> Result<Vec<u8>, String> {
    plugin_process::run_reused(
        id,
        fixture(),
        plugin_process::WorkerKind::Action,
        mode.as_bytes().to_vec(),
        Duration::from_millis(ms),
    )
}

#[test]
fn reusable_worker_is_exclusive_and_replaced_after_faults() {
    let id = "test.recovery";
    let mut pid = invoke(id, "ping", 2000).unwrap();
    assert_eq!(invoke(id, "ping", 2000).unwrap(), pid);
    for fault in ["crash", "hang", "partial", "oversize", "mismatch"] {
        let start = Instant::now();
        let err = invoke(id, fault, 400).unwrap_err();
        assert!(start.elapsed() < Duration::from_secs(2));
        if matches!(fault, "hang" | "partial") {
            assert!(err.contains("timed out"), "{err}");
        }
        let next = invoke(id, "ping", 2000).unwrap();
        assert_ne!(next, pid);
        pid = next;
    }
    assert_eq!(invoke(id, "no-read", 2000).unwrap(), pid);
    assert!(
        invoke(id, &"x".repeat(2 * 1024 * 1024), 400)
            .unwrap_err()
            .contains("timed out")
    );
    plugin_process::stop(id);
}

#[test]
fn stopping_a_busy_pool_does_not_block_other_plugins() {
    let id = "test.parallel";
    let pid = invoke(id, "ping", 2000).unwrap();
    let blocked = thread::spawn(move || invoke(id, "hang", 5000));
    thread::sleep(Duration::from_millis(150));
    let second = invoke(id, "ping", 2000).unwrap();
    let other = invoke("test.neighbor", "ping", 2000).unwrap();
    assert_ne!(pid, second);
    assert_ne!(other, pid);
    assert_ne!(other, second);
    let start = Instant::now();
    plugin_process::stop(id);
    assert!(blocked.join().unwrap().is_err());
    assert!(start.elapsed() < Duration::from_secs(1));
    assert_eq!(invoke("test.neighbor", "ping", 2000).unwrap(), other);
    plugin_process::stop("test.neighbor");
}

#[test]
fn repeated_crashes_open_a_per_plugin_circuit_until_reset() {
    let id = "test.breaker";
    for _ in 0..3 {
        assert!(invoke(id, "crash", 1500).is_err());
    }
    assert!(invoke(id, "ping", 1500).unwrap_err().contains("paused"));
    plugin_process::stop(id);
    assert!(invoke(id, "ping", 1500).is_ok());
    plugin_process::stop(id);
}

#[test]
fn warm_worker_retires_after_256_calls() {
    let id = "test.retire";
    let first = invoke(id, "ping", 2000).unwrap();
    for _ in 1..256 {
        assert_eq!(invoke(id, "ping", 2000).unwrap(), first);
    }
    assert_ne!(invoke(id, "ping", 2000).unwrap(), first);
    plugin_process::stop(id);
}

#[test]
#[ignore = "wall-clock idle reaping (62 seconds)"]
fn idle_reaper_reclaims_preview_before_action() {
    use plugin_process::{WorkerKind, run_reused};
    let call = |name, kind| {
        run_reused(
            name,
            fixture(),
            kind,
            b"ping".to_vec(),
            Duration::from_secs(2),
        )
        .unwrap()
    };
    let preview = call("idle.preview", WorkerKind::Preview);
    let action = call("idle.action", WorkerKind::Action);
    thread::sleep(Duration::from_secs(32));
    assert_ne!(call("idle.preview", WorkerKind::Preview), preview);
    thread::sleep(Duration::from_secs(30));
    assert_ne!(call("idle.action", WorkerKind::Action), action);
    plugin_process::stop("idle.preview");
    plugin_process::stop("idle.action");
}

#[test]
fn disable_interrupts_one_shot_and_blocks_new_workers_until_enabled() {
    let id = "test.disabled";
    let path = fixture();
    let (ready, started) = std::sync::mpsc::channel();
    let job = thread::spawn(move || {
        plugin_process::run_selected(id, path, vec![], Duration::from_secs(10), |_| {
            ready.send(()).unwrap();
            b"hang".to_vec()
        })
    });
    started.recv_timeout(Duration::from_secs(4)).unwrap();
    let start = Instant::now();
    plugin_process::monitor::set_disabled(id, true);
    stop_service(id);
    assert!(job.join().unwrap().is_err());
    assert!(start.elapsed() < Duration::from_secs(3));
    assert!(invoke(id, "ping", 2500).is_err());
    plugin_process::monitor::set_disabled(id, false);
    invoke(id, "ping", 2500).unwrap();
    stop_service(id);
}

#[test]
fn monitor_tracks_active_and_retired_workers() {
    let id = "test.monitor";
    let snapshot = || {
        serde_json::to_value(plugin_process::monitor::snapshot())
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["id"] == id)
            .unwrap()
            .clone()
    };
    invoke(id, "ping", 2500).unwrap();
    invoke(id, "ping", 2500).unwrap();
    let row = snapshot();
    assert_eq!(row["calls"], 2);
    assert_eq!(row["reused"], 1);
    assert_eq!(row["workers"].as_array().unwrap().len(), 1);
    #[cfg(windows)]
    {
        assert!(row["workers"][0]["usage"]["workingSet"].as_u64().unwrap() > 0);
        thread::sleep(Duration::from_millis(270));
        assert!(snapshot()["workers"][0]["usage"]["cpu"].is_number());
    }
    assert!(invoke(id, "hang", 200).is_err());
    let row = snapshot();
    assert_eq!(row["timeouts"], 1);
    assert_eq!(row["workers"], serde_json::json!([]));
    stop_service(id);
}

#[test]
fn service_rechecks_integrity_only_when_starting_an_image() {
    let slot = Slot::default();
    let verify = || Err("denied".to_owned());
    assert_eq!(
        slot.invoke(
            fixture(),
            "ping".into(),
            Instant::now() + REQUEST_TIMEOUT,
            verify
        )
        .unwrap_err(),
        "denied"
    );
    assert_eq!(slot.call(fixture(), "ping".into()).unwrap(), "ok");
    assert_eq!(
        slot.invoke(
            fixture(),
            "ping".into(),
            Instant::now() + REQUEST_TIMEOUT,
            verify
        )
        .unwrap(),
        "ok"
    );
    assert!(slot.call(fixture(), "crash".into()).is_err());
    assert_eq!(
        slot.invoke(
            fixture(),
            "ping".into(),
            Instant::now() + REQUEST_TIMEOUT,
            verify
        )
        .unwrap_err(),
        "denied"
    );
}

#[cfg(windows)]
#[test]
fn service_and_reused_worker_cannot_open_ungranted_files() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("private.txt");
    std::fs::write(&path, "private").unwrap();
    let message = format!("read {}", path.display());
    let slot = slot_for("test.isolated-service");
    for _ in 0..2 {
        assert_eq!(slot.call(fixture(), message.clone()).unwrap(), "true");
        assert_eq!(
            invoke("test.isolated-worker", &message, 5000).unwrap(),
            b"true"
        );
    }
    stop_service("test.isolated-service");
    stop_service("test.isolated-worker");
}

#[test]
fn disabled_pooled_calls_do_not_trip_circuit_breaker() {
    let id = "test.disabled-no-trip";
    crate::PluginHost::set_plugin_disabled(id.into(), true);
    for _ in 0..4 {
        let err = invoke(id, "ping", 2000).unwrap_err();
        assert!(err.contains("disabled"), "{err}");
    }
    crate::PluginHost::set_plugin_disabled(id.into(), false);
    let reply = invoke(id, "ping", 5000).unwrap();
    assert!(!reply.is_empty());
    stop_service(id);
}

#[test]
fn run_prepared_once_retires_worker_before_returning() {
    let id = "test.oneshot-retire";
    let reply = plugin_process::run_prepared_once(
        id,
        fixture(),
        plugin_process::WorkerKind::Action,
        Duration::from_secs(5),
        |_| Ok((b"ping".to_vec(), None)),
    )
    .unwrap();
    assert!(!reply.is_empty());
    let snap = serde_json::to_value(plugin_process::monitor::snapshot()).unwrap();
    let row = snap
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["id"] == id)
        .unwrap();
    assert_eq!(row["workers"], serde_json::json!([]));
    stop_service(id);
}
