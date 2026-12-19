//! Run after building the release worker and the official native plugins.
//! Both modes time the same binaries, bytes, IPC and response checks.
use plugin_process::{WorkerKind, run, run_reused, stop};
use serde_json::json;
use std::path::Path;
use std::time::{Duration, Instant};

fn compare(
    name: &str,
    exe: &Path,
    kind: WorkerKind,
    input: Vec<u8>,
    expected: &str,
    cap: usize,
    output: Option<&Path>,
) {
    let timeout = Duration::from_secs(10);
    let mut reference = None;
    let mut file_reference = None;
    for reuse in [false, true, true, false] {
        stop(name);
        let mut times = Vec::new();
        for _ in 0..101 {
            let start = Instant::now();
            let bytes = if reuse {
                run_reused(name, exe, kind, input.clone(), timeout)
            } else {
                run(exe, input.clone(), timeout, cap)
            }
            .unwrap();
            times.push(start.elapsed().as_secs_f64() * 1000.0);
            assert!(String::from_utf8_lossy(&bytes).contains(expected));
            assert_eq!(reference.get_or_insert_with(|| bytes.clone()), &bytes);
            if let Some(path) = output {
                let webp = std::fs::read(path).unwrap();
                assert!(webp.starts_with(b"RIFF") && webp[8..].starts_with(b"WEBP"));
                assert!(file_reference.get_or_insert_with(|| webp.clone()) == &webp);
                std::fs::remove_file(path).unwrap();
            }
        }
        let first = times.remove(0);
        times.sort_by(f64::total_cmp);
        let total: f64 = times.iter().sum();
        println!(
            "{name},{reuse},{first:.3},{:.3},{:.3},{:.3},{total:.3}",
            (times[49] + times[50]) / 2.0,
            times[94],
            total / 100.0
        );
    }
    stop(name);
}

fn main() {
    let host = Path::new(env!("CARGO_MANIFEST_DIR"));
    let root = host.parent().unwrap().parent().unwrap();
    let target = format!("{}-pc-windows-msvc", std::env::consts::ARCH);
    let binary = |name: &str| {
        root.join(format!(
            "plugins/{name}/target/{target}/release/velofiles-{name}.exe"
        ))
    };
    let dir = host.join(format!("target/bench-{}", std::process::id()));
    std::fs::create_dir(&dir).unwrap();
    let sample = dir.join("tiny.jsonl");
    let icon = dir.join("icon.png");
    std::fs::copy(root.join("assets/icon.png"), &icon).unwrap();
    std::fs::write(
        &sample,
        "{\"id\":1,\"name\":\"Alice\"}\n{\"id\":2,\"name\":\"Bob\"}\n",
    )
    .unwrap();
    println!("plugin,reuse,first_ms,median_ms,p95_ms,mean_ms,total_100_ms");
    let script = plugin_host::ScriptRequest {
        plugin_id: "example.number-files".into(),
        plugin_name: "Benchmark".into(),
        script: root.join("examples/plugins/number-files/index.js"),
        permissions: vec![],
        mode: "action".into(),
        action_id: "number-selected".into(),
        context_json: r#"{"entries":[]}"#.into(),
        settings_json: "{}".into(),
        locale: "en".into(),
        timeout_ms: 3000,
    };
    compare(
        "js",
        &host.join("target/release/VeloFilesPluginHost.exe"),
        WorkerKind::Script,
        serde_json::to_vec(&script).unwrap(),
        "Numbered 0 item",
        16 << 20,
        None,
    );
    compare(
        "preview",
        &binary("file-preview-pack"),
        WorkerKind::Preview,
        json!({"op":"preview","path":sample,"extension":"jsonl"})
            .to_string()
            .into_bytes(),
        "Alice",
        64 << 20,
        None,
    );
    compare(
        "image",
        &binary("image-tools"),
        WorkerKind::Action,
        json!({"actionId":"convert-webp","entries":[{"path":icon}],"locale":"en"})
            .to_string()
            .into_bytes(),
        "Processed 1 image",
        4 << 20,
        Some(&dir.join("icon.webp")),
    );
    std::fs::remove_file(sample).unwrap();
    std::fs::remove_file(icon).unwrap();
    std::fs::remove_dir(dir).unwrap();
}
