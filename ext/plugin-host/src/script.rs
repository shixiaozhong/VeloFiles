use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::time::Duration;

/// Toast notification queued by `velo.ui.notify(message, isError)` inside a script plugin.
#[derive(Debug, Clone, PartialEq, JsObject, Serialize, Deserialize)]
pub struct ScriptNotice {
    /// Notification message text.
    pub message: String,
    /// Whether the notice represents an error.
    pub is_error: bool,
}

/// Recorded filesystem mutation (`rename`, `move`, or `copy`) performed by a script plugin,
/// returned to the host so it integrates with VeloFiles' built-in Undo/Redo (`Ctrl+Z`/`Ctrl+Y`)
/// stack, tag migration, and folder-size cache invalidation.
#[derive(Debug, Clone, PartialEq, JsObject, Serialize, Deserialize)]
pub struct ScriptFsMutation {
    /// Mutation kind: `"rename"`, `"move"`, or `"copy"`.
    pub kind: String,
    /// Original source path before the mutation.
    pub from: String,
    /// Resulting destination path after the mutation.
    pub to: String,
}

/// Structured outcome of executing a JS script plugin inside the isolated QuickJS VM.
#[derive(Debug, Clone, PartialEq, JsObject, Serialize, Deserialize)]
pub struct ScriptPluginOutcome {
    /// JSON-encoded return value from `exports.preview` or `exports.actions[id]`.
    pub result_json: String,
    /// Whether the plugin mutated files or directories on disk.
    pub mutated: bool,
    /// Toast notices emitted via `velo.ui.notify`.
    pub notices: Vec<ScriptNotice>,
    /// Optional clipboard text written via `velo.clipboard.writeText`.
    pub clipboard_text: Option<String>,
    /// Optional paths requested to move to the OS Recycle Bin via `velo.fs.trash`.
    pub trash_paths: Vec<String>,
    /// Ordered filesystem mutations (`rename`, `move`, `copy`) performed by the plugin.
    pub mutations: Vec<ScriptFsMutation>,
}

#[derive(Serialize, Deserialize)]
pub struct ScriptRequest {
    pub plugin_id: String,
    pub plugin_name: String,
    pub script: PathBuf,
    pub permissions: Vec<String>,
    pub mode: String,
    pub action_id: String,
    pub context_json: String,
    pub settings_json: String,
    pub locale: String,
    pub timeout_ms: u32,
}

fn worker_path() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let name = format!("VeloFilesPluginHost{}", std::env::consts::EXE_SUFFIX);
    let bundled = exe.with_file_name(&name);
    if bundled.is_file() {
        return Ok(bundled);
    }
    // NSH's headless runner and development host are built under the project.
    // Never search the current working directory or PATH for a worker.
    let crate_root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    if let Some(root) = crate_root.parent().and_then(|p| p.parent()) {
        if exe.starts_with(root.join("target")) || exe.starts_with(root.join(".nsh")) {
            let dev = crate_root.join("target/debug").join(&name);
            if dev.is_file() {
                return Ok(dev);
            }
        }
    }
    Err(format!(
        "Missing {name}. Build or reinstall the plugin host."
    ))
}

pub fn execute(req: ScriptRequest) -> Result<ScriptPluginOutcome, String> {
    let bytes = plugin_process::run_reused(
        &req.plugin_id,
        &worker_path()?,
        plugin_process::WorkerKind::Script,
        serde_json::to_vec(&req).map_err(|e| e.to_string())?,
        Duration::from_millis(req.timeout_ms as u64),
    )?;
    serde_json::from_slice::<Result<ScriptPluginOutcome, String>>(&bytes)
        .map_err(|e| format!("Invalid script worker response: {e}"))?
}
