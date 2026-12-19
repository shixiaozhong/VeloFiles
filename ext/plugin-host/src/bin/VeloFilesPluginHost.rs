//! One fresh QuickJS runtime per request, including on a reused worker.
#[path = "../script_vm.rs"]
mod script_vm;

use plugin_host::{ScriptPluginOutcome, ScriptRequest};
use std::io;

fn execute(input: &[u8]) -> Result<ScriptPluginOutcome, String> {
    let req: ScriptRequest =
        serde_json::from_slice(input).map_err(|e| e.to_string())?;
    let code = std::fs::read_to_string(&req.script)
        .map_err(|e| format!("Could not read plugin script: {e}"))?;
    script_vm::execute_script_plugin(
        &req.plugin_id,
        &req.plugin_name,
        &code,
        req.permissions,
        &req.mode,
        &req.action_id,
        &req.context_json,
        &req.settings_json,
        &req.locale,
        req.timeout_ms,
    )
}

fn main() -> io::Result<()> {
    plugin_process::serve(|input| Ok(serde_json::to_vec(&execute(input))?))
}
