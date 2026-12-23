//! Standalone test child. It can act as either an NDJSON service or a one-shot.
use std::io::{self, BufRead, Read, Write};
use std::time::Duration;

fn hang() -> ! {
    loop {
        std::thread::sleep(Duration::from_secs(60));
    }
}

// Intentionally independent of the host codec: malformed replies exercise the boundary.
fn framed() {
    let mut input = io::stdin().lock();
    let mut out = io::stdout().lock();
    let mut header = [0; 12];
    while input.read_exact(&mut header).is_ok() {
        let mut bytes = vec![0; u32::from_le_bytes(header[8..].try_into().unwrap()) as usize];
        input.read_exact(&mut bytes).unwrap();
        let mode = std::str::from_utf8(&bytes).unwrap();
        let response = if let Some(path) = mode.strip_prefix("read ") {
            std::fs::read(path).is_err().to_string()
        } else {
            std::process::id().to_string()
        };
        header[8..].copy_from_slice(&(response.len() as u32).to_le_bytes());
        match mode {
            "crash" => std::process::abort(),
            "hang" => hang(),
            "oversize" => header[8..].fill(255),
            "mismatch" => header[0] ^= 1,
            "partial" => {
                out.write_all(&header).unwrap();
                out.flush().unwrap();
                hang();
            }
            "no-read" => (),
            _ => (),
        }
        out.write_all(&header).unwrap();
        out.write_all(response.as_bytes()).unwrap();
        out.flush().unwrap();
        if mode == "no-read" {
            hang();
        }
    }
}

fn main() {
    if std::env::args().nth(1).as_deref() == Some("--velofiles-worker-v1") {
        return framed();
    }
    if let Some(marker) = std::env::args()
        .nth(1)
        .filter(|m| m != "--selected-files-v1")
    {
        std::thread::sleep(Duration::from_millis(1200));
        std::fs::write(marker, "orphan").unwrap();
        return;
    }
    let mut input = io::stdin().lock();
    let mut line = String::new();
    loop {
        line.clear();
        if input.read_line(&mut line).unwrap() == 0 {
            break;
        }
        match line.trim() {
            "crash" => std::process::abort(),
            "hang" => hang(),
            "oversize" => println!("{}", "x".repeat(9 * 1024 * 1024)),
            s if s.starts_with("read ") => println!("{}", std::fs::read(&s[5..]).is_err()),
            "noisy" => {
                io::stderr().write_all(&vec![b'e'; 1024 * 1024]).unwrap();
                println!("ok");
            }
            "bad-exit" => {
                println!("ok");
                std::process::exit(42);
            }
            #[cfg(windows)]
            "close" => {
                #[link(name = "kernel32")]
                unsafe extern "system" {
                    fn CloseHandle(handle: *mut std::ffi::c_void) -> i32;
                    fn GetStdHandle(which: u32) -> *mut std::ffi::c_void;
                }
                unsafe {
                    CloseHandle(GetStdHandle(-11i32 as u32));
                    CloseHandle(GetStdHandle(-12i32 as u32));
                }
                hang();
            }
            s if s.starts_with("tree ") => {
                match std::process::Command::new(std::env::current_exe().unwrap())
                    .arg(&s[5..])
                    .spawn()
                {
                    Ok(mut child) => {
                        let _ = child.wait();
                        println!("unexpected");
                    }
                    Err(_) => println!("blocked"),
                }
            }
            _ => println!("ok"),
        }
        io::stdout().flush().unwrap();
    }
}
