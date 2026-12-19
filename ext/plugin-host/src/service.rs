//! Persistent JSON-lines (NDJSON) sidecar service manager for stateful plugins
//! (such as `official.git-integration`).
//!
//! Spawns a plugin's sidecar executable lazily on the first request (windowless on Windows),
//! exchanges 1-line JSON requests/responses over stdin/stdout pipes, automatically respawns
//! once if a pipe breaks, and shuts down + reaps the process immediately when the plugin is
//! disabled, updated, uninstalled, or the app exits.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

struct RunningService {
    exe_path: PathBuf,
    child: Child,
    stdin: Option<ChildStdin>,
    stdout: BufReader<ChildStdout>,
}

impl RunningService {
    fn spawn(exe_path: &Path) -> Result<Self, String> {
        let mut cmd = Command::new(exe_path);
        if let Some(parent) = exe_path.parent() {
            cmd.current_dir(parent);
        }
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());

        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to start plugin service “{}”: {e}", exe_path.display()))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Failed to attach stdin pipe to plugin service.".to_owned())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Failed to attach stdout pipe to plugin service.".to_owned())?;

        Ok(Self {
            exe_path: exe_path.to_path_buf(),
            child,
            stdin: Some(stdin),
            stdout: BufReader::new(stdout),
        })
    }

    fn is_alive_for(&mut self, exe_path: &Path) -> bool {
        if self.exe_path != exe_path {
            return false;
        }
        matches!(self.child.try_wait(), Ok(None))
    }

    fn roundtrip(&mut self, req_json: &str) -> Result<String, String> {
        let stdin = self
            .stdin
            .as_mut()
            .ok_or_else(|| "Plugin service stdin is closed.".to_owned())?;
        let compact = req_json.replace(['\r', '\n'], " ");
        stdin
            .write_all(compact.as_bytes())
            .and_then(|_| stdin.write_all(b"\n"))
            .and_then(|_| stdin.flush())
            .map_err(|e| format!("Plugin service write failed: {e}"))?;

        let mut line = String::new();
        let n = self
            .stdout
            .read_line(&mut line)
            .map_err(|e| format!("Plugin service read failed: {e}"))?;
        if n == 0 {
            return Err("Plugin service exited unexpectedly (EOF).".to_owned());
        }
        Ok(line.trim().to_owned())
    }

    fn shutdown(mut self) {
        if let Some(mut stdin) = self.stdin.take() {
            let _ = stdin.write_all(b"{\"op\":\"shutdown\"}\n");
            let _ = stdin.flush();
        }
        let deadline = Instant::now() + Duration::from_millis(250);
        while Instant::now() < deadline {
            if matches!(self.child.try_wait(), Ok(Some(_))) {
                return;
            }
            std::thread::sleep(Duration::from_millis(12));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

type ServiceSlot = Arc<Mutex<Option<RunningService>>>;

fn service_registry() -> &'static Mutex<HashMap<String, ServiceSlot>> {
    static REG: OnceLock<Mutex<HashMap<String, ServiceSlot>>> = OnceLock::new();
    REG.get_or_init(|| Mutex::new(HashMap::new()))
}

fn slot_for(plugin_id: &str) -> ServiceSlot {
    let mut reg = service_registry().lock().unwrap_or_else(|e| e.into_inner());
    reg.entry(plugin_id.to_owned())
        .or_insert_with(|| Arc::new(Mutex::new(None)))
        .clone()
}

pub fn call_service(plugin_id: &str, exe_path: &Path, req_json: &str) -> Result<String, String> {
    let slot = slot_for(plugin_id);
    let mut guard = slot.lock().unwrap_or_else(|e| e.into_inner());

    for attempt in 0..2 {
        let needs_spawn = match guard.as_mut() {
            Some(svc) => !svc.is_alive_for(exe_path),
            None => true,
        };
        if needs_spawn {
            if let Some(old) = guard.take() {
                old.shutdown();
            }
            *guard = Some(RunningService::spawn(exe_path)?);
        }

        if let Some(svc) = guard.as_mut() {
            match svc.roundtrip(req_json) {
                Ok(resp) => return Ok(resp),
                Err(err) => {
                    if let Some(broken) = guard.take() {
                        broken.shutdown();
                    }
                    if attempt == 1 {
                        return Err(err);
                    }
                }
            }
        }
    }
    Err("Plugin service call failed after respawn.".to_owned())
}

pub fn stop_service(plugin_id: &str) {
    let slot = {
        let mut reg = service_registry().lock().unwrap_or_else(|e| e.into_inner());
        reg.remove(plugin_id)
    };
    if let Some(slot) = slot {
        let svc = slot.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(running) = svc {
            running.shutdown();
        }
    }
}

pub fn stop_all_services() {
    let slots: Vec<ServiceSlot> = {
        let mut reg = service_registry().lock().unwrap_or_else(|e| e.into_inner());
        reg.drain().map(|(_, v)| v).collect()
    };
    for slot in slots {
        let svc = slot.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(running) = svc {
            running.shutdown();
        }
    }
}
