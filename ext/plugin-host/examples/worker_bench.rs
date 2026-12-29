//! Compare fresh and reused AppContainers after building the native plugins.
//! Both modes time the same binaries, bytes, IPC and response checks.
use plugin_process::{WorkerKind, run_prepared, stop};
use serde_json::json;
use std::path::Path;
use std::time::{Duration, Instant};

fn compare(
    name: &str,
    exe: &Path,
    kind: WorkerKind,
    source: &Path,
    expected: &str,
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
            if !reuse {
                stop(name)
            }
            let bytes=run_prepared(name,exe,kind,timeout,|target|{
                let send=|file:std::fs::File|target.transfer(&file).unwrap();
                let input=send(std::fs::File::open(source).unwrap());
                let request=if let Some(path)=output{
                    let dest=send(std::fs::File::create_new(path).unwrap());
                    json!({"actionId":"convert-webp","entries":[{"name":"icon.png","input":input,"output":dest}],"locale":"en"})
                }else{
                    json!({"op":"preview","path":format!("handle-{input}.jsonl"),"extension":"jsonl"})
                };
                Ok((request.to_string().into_bytes(),None))
            }).unwrap();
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
    let mut workers = std::env::args_os().skip(1).map(std::path::PathBuf::from);
    let preview = workers.next().expect("pass a JSONL preview worker path");
    let image = workers.next().expect("pass a WebP conversion worker path");
    assert!(
        preview.is_file() && image.is_file(),
        "missing worker binary"
    );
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
    compare(
        "preview",
        &preview,
        WorkerKind::Preview,
        &sample,
        "Alice",
        None,
    );
    compare(
        "image",
        &image,
        WorkerKind::Action,
        &icon,
        "Processed 1 image",
        Some(&dir.join("icon.webp")),
    );
    std::fs::remove_file(sample).unwrap();
    std::fs::remove_file(icon).unwrap();
    std::fs::remove_dir(dir).unwrap();
}
