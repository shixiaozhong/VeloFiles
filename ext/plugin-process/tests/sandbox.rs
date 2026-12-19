#![cfg(windows)]
use std::{fs, process::Command, time::Duration};

#[test]
fn reads_brokered_handle_but_cannot_open_sibling() {
    let dir = tempfile::tempdir().unwrap();
    let worker = dir.path().join("worker.exe");
    assert!(
        Command::new("rustc")
            .args(["--edition=2024", "tests/fixtures/selected.rs", "-o"])
            .arg(&worker)
            .status()
            .unwrap()
            .success()
    );
    let selected = dir.path().join("selected.txt");
    let other = dir.path().join("sibling.txt");
    fs::write(&selected, "hello").unwrap();
    fs::write(&other, "private").unwrap();
    let result = plugin_process::run_selected(
        "test.broker",
        &worker,
        vec![fs::File::open(selected).unwrap()],
        Duration::from_secs(10),
        |handles| format!("{}\n{}", handles[0], other.display()).into_bytes(),
    )
    .unwrap();
    assert_eq!(result, b"hello true");
}
