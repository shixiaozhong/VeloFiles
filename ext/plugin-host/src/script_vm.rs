//! Isolated QuickJS sandbox VM (`quickjs-jit`) for executing user `"script"` plugins.
//!
//! Each invocation runs inside a fresh QuickJS `Runtime` with a 32 MB memory limit,
//! a hard wall-clock CPU interrupt handler, and a permission-gated host bridge (`fs:read`,
//! `fs:write`). Works identically in development, headless tests, and release builds without
//! relying on `new Function()` in NSH's UI VM.

use std::cell::RefCell;
use std::collections::HashSet;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::time::{Duration, Instant, UNIX_EPOCH};

use nsh_core::prelude::JsObject;
use rquickjs::{CatchResultExt, Context, Function, Runtime};
use serde::{Deserialize, Serialize};

const SCRIPT_VM_MEMORY_LIMIT_BYTES: usize = 32 * 1024 * 1024;
const SCRIPT_VM_MAX_STACK_BYTES: usize = 512 * 1024;

/// Toast notification queued by `velo.ui.notify(message, isError)` inside a script plugin.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ScriptNotice {
    /// Notification message text.
    pub message: String,
    /// Whether the notice represents an error.
    pub is_error: bool,
}

/// Recorded filesystem mutation (`rename`, `move`, or `copy`) performed by a script plugin,
/// returned to the host so it integrates with VeloFiles' built-in Undo/Redo (`Ctrl+Z`/`Ctrl+Y`)
/// stack, tag migration, and folder-size cache invalidation.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ScriptFsMutation {
    /// Mutation kind: `"rename"`, `"move"`, or `"copy"`.
    pub kind: String,
    /// Original source path before the mutation.
    pub from: String,
    /// Resulting destination path after the mutation.
    pub to: String,
}

/// Structured outcome of executing a JS script plugin inside the isolated QuickJS VM.
#[derive(Debug, Clone, PartialEq, JsObject)]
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

struct HostState {
    plugin_name: String,
    perms: HashSet<String>,
    mutated: bool,
    notices: Vec<ScriptNotice>,
    clipboard_text: Option<String>,
    trash_paths: Vec<String>,
    mutations: Vec<ScriptFsMutation>,
}

impl HostState {
    fn require_perm(&self, perm: &str) -> Result<(), String> {
        if self.perms.contains(perm) {
            Ok(())
        } else {
            Err(format!(
                "Plugin “{}” lacks required permission “{perm}”.",
                self.plugin_name
            ))
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DirEntryDto {
    path: String,
    name: String,
    extension: String,
    is_dir: bool,
    size: f64,
    modified_ms: f64,
}

fn read_text_capped(path: &Path, max_bytes: usize) -> Result<String, String> {
    let mut f =
        fs::File::open(path).map_err(|e| format!("Could not open “{}”: {e}", path.display()))?;
    let cap = max_bytes.clamp(256, 4 * 1024 * 1024);
    let mut buf = vec![0u8; cap];
    let n = f
        .read(&mut buf)
        .map_err(|e| format!("Read failed for “{}”: {e}", path.display()))?;
    Ok(String::from_utf8_lossy(&buf[..n]).into_owned())
}

fn list_dir_entries(dir_path: &Path) -> Result<Vec<DirEntryDto>, String> {
    let rd = fs::read_dir(dir_path)
        .map_err(|e| format!("Could not read folder “{}”: {e}", dir_path.display()))?;
    let mut out = Vec::new();
    for entry in rd.flatten() {
        let p = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        let meta = entry.metadata().ok();
        let is_dir = meta.as_ref().is_some_and(|m| m.is_dir());
        let size = if is_dir {
            0.0
        } else {
            meta.as_ref().map(|m| m.len() as f64).unwrap_or(0.0)
        };
        let modified_ms = meta
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as f64)
            .unwrap_or(0.0);
        let extension = if is_dir {
            String::new()
        } else {
            p.extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_owned()
        };
        out.push(DirEntryDto {
            path: p.to_string_lossy().into_owned(),
            name,
            extension,
            is_dir,
            size,
            modified_ms,
        });
    }
    Ok(out)
}

fn validate_single_name(name: &str) -> Result<&str, String> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed == "."
        || trimmed == ".."
        || trimmed.contains('/')
        || trimmed.contains('\\')
    {
        return Err(format!("Invalid file or folder name “{name}”."));
    }
    Ok(trimmed)
}

fn copy_entry_any(src: &Path, dst: &Path) -> Result<(), String> {
    if src.is_dir() {
        fs::create_dir_all(dst).map_err(|e| format!("Could not create folder: {e}"))?;
        for item in fs::read_dir(src).map_err(|e| format!("Could not read folder: {e}"))? {
            let entry = item.map_err(|e| format!("Directory entry error: {e}"))?;
            copy_entry_any(&entry.path(), &dst.join(entry.file_name()))?;
        }
        Ok(())
    } else {
        fs::copy(src, dst)
            .map(|_| ())
            .map_err(|e| format!("Could not copy “{}”: {e}", src.display()))
    }
}

fn unique_dest_path(dest_dir: &Path, file_name: &str) -> PathBuf {
    let direct = dest_dir.join(file_name);
    if !direct.exists() {
        return direct;
    }
    let p = Path::new(file_name);
    let stem = p
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(file_name);
    let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("");
    for i in 1..1000 {
        let cand_name = if ext.is_empty() {
            format!("{stem} ({i})")
        } else {
            format!("{stem} ({i}).{ext}")
        };
        let cand = dest_dir.join(cand_name);
        if !cand.exists() {
            return cand;
        }
    }
    direct
}

fn dispatch_host_call(state: &mut HostState, op: &str, args_json: &str) -> Result<serde_json::Value, String> {
    let args: serde_json::Value =
        serde_json::from_str(args_json).unwrap_or(serde_json::Value::Null);

    match op {
        "ui.notify" => {
            let msg = args
                .get("message")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_owned();
            let is_error = args
                .get("isError")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            if !msg.is_empty() {
                state.notices.push(ScriptNotice {
                    message: msg,
                    is_error,
                });
            }
            Ok(serde_json::Value::Null)
        }
        "clipboard.writeText" => {
            let text = args
                .get("text")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_owned();
            state.clipboard_text = Some(text);
            Ok(serde_json::Value::Null)
        }
        "fs.readText" => {
            state.require_perm("fs:read")?;
            let path = args
                .get("path")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "fs.readText requires `path`.".to_owned())?;
            let max_bytes = args
                .get("maxBytes")
                .and_then(|v| v.as_u64())
                .unwrap_or(256 * 1024) as usize;
            let content = read_text_capped(Path::new(path), max_bytes)?;
            Ok(serde_json::Value::String(content))
        }
        "fs.listDir" => {
            state.require_perm("fs:read")?;
            let path = args
                .get("path")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "fs.listDir requires `path`.".to_owned())?;
            let entries = list_dir_entries(Path::new(path))?;
            serde_json::to_value(entries).map_err(|e| e.to_string())
        }
        "fs.writeText" => {
            state.require_perm("fs:write")?;
            let path = args
                .get("path")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "fs.writeText requires `path`.".to_owned())?;
            let content = args
                .get("content")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            fs::write(path, content.as_bytes())
                .map_err(|e| format!("Could not write “{path}”: {e}"))?;
            state.mutated = true;
            Ok(serde_json::Value::Null)
        }
        "fs.createFile" => {
            state.require_perm("fs:write")?;
            let parent = args
                .get("parentDir")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "fs.createFile requires `parentDir`.".to_owned())?;
            let name = validate_single_name(
                args.get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or(""),
            )?;
            let target = Path::new(parent).join(name);
            fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&target)
                .map_err(|e| format!("Could not create file “{}”: {e}", target.display()))?;
            state.mutated = true;
            Ok(serde_json::Value::String(
                target.to_string_lossy().into_owned(),
            ))
        }
        "fs.createDir" => {
            state.require_perm("fs:write")?;
            let parent = args
                .get("parentDir")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "fs.createDir requires `parentDir`.".to_owned())?;
            let name = validate_single_name(
                args.get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or(""),
            )?;
            let target = Path::new(parent).join(name);
            if !target.is_dir() {
                fs::create_dir(&target)
                    .map_err(|e| format!("Could not create folder “{}”: {e}", target.display()))?;
                state.mutated = true;
            }
            Ok(serde_json::Value::String(
                target.to_string_lossy().into_owned(),
            ))
        }
        "fs.rename" => {
            state.require_perm("fs:write")?;
            let path = args
                .get("path")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "fs.rename requires `path`.".to_owned())?;
            let new_name = validate_single_name(
                args.get("newName")
                    .and_then(|v| v.as_str())
                    .unwrap_or(""),
            )?;
            let src = Path::new(path);
            let parent = src
                .parent()
                .ok_or_else(|| format!("Cannot rename root path “{path}”."))?;
            let dst = parent.join(new_name);
            if dst != src && dst.exists() {
                return Err(format!("“{}” already exists.", dst.display()));
            }
            fs::rename(src, &dst)
                .map_err(|e| format!("Could not rename “{path}” to “{new_name}”: {e}"))?;
            let dst_str = dst.to_string_lossy().into_owned();
            if dst_str != path {
                state.mutations.push(ScriptFsMutation {
                    kind: "rename".to_owned(),
                    from: path.to_owned(),
                    to: dst_str.clone(),
                });
            }
            state.mutated = true;
            Ok(serde_json::Value::String(dst_str))
        }
        "fs.copy" => {
            state.require_perm("fs:write")?;
            let dest_dir = Path::new(
                args.get("destDir")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| "fs.copy requires `destDir`.".to_owned())?,
            );
            let paths = args
                .get("paths")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let mut count = 0u32;
            for item in paths {
                if let Some(p_str) = item.as_str() {
                    let src = Path::new(p_str);
                    if let Some(fname) = src.file_name().and_then(|n| n.to_str()) {
                        let dst = unique_dest_path(dest_dir, fname);
                        copy_entry_any(src, &dst)?;
                        state.mutations.push(ScriptFsMutation {
                            kind: "copy".to_owned(),
                            from: p_str.to_owned(),
                            to: dst.to_string_lossy().into_owned(),
                        });
                        count += 1;
                    }
                }
            }
            if count > 0 {
                state.mutated = true;
            }
            Ok(serde_json::Value::from(count))
        }
        "fs.move" => {
            state.require_perm("fs:write")?;
            let dest_dir = Path::new(
                args.get("destDir")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| "fs.move requires `destDir`.".to_owned())?,
            );
            let paths = args
                .get("paths")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let mut count = 0u32;
            for item in paths {
                if let Some(p_str) = item.as_str() {
                    let src = Path::new(p_str);
                    if let Some(fname) = src.file_name().and_then(|n| n.to_str()) {
                        let dst = unique_dest_path(dest_dir, fname);
                        if fs::rename(src, &dst).is_err() {
                            copy_entry_any(src, &dst)?;
                            if src.is_dir() {
                                let _ = fs::remove_dir_all(src);
                            } else {
                                let _ = fs::remove_file(src);
                            }
                        }
                        let dst_str = dst.to_string_lossy().into_owned();
                        if dst_str != p_str {
                            state.mutations.push(ScriptFsMutation {
                                kind: "move".to_owned(),
                                from: p_str.to_owned(),
                                to: dst_str,
                            });
                        }
                        count += 1;
                    }
                }
            }
            if count > 0 {
                state.mutated = true;
            }
            Ok(serde_json::Value::from(count))
        }
        "fs.trash" => {
            state.require_perm("fs:write")?;
            let paths = args
                .get("paths")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let mut queued = 0u32;
            for item in paths {
                if let Some(p_str) = item.as_str() {
                    state.trash_paths.push(p_str.to_owned());
                    queued += 1;
                }
            }
            if queued > 0 {
                state.mutated = true;
            }
            Ok(serde_json::Value::from(queued))
        }
        other => Err(format!("Unknown host SDK operation “{other}”.")),
    }
}

#[derive(Deserialize)]
struct EnvelopeOut {
    ok: bool,
    #[serde(default)]
    result: serde_json::Value,
    #[serde(default)]
    error: String,
}

/// Evaluates `script_code` inside an isolated QuickJS VM and runs either `"preview"` or an action.
pub fn execute_script_plugin(
    plugin_id: &str,
    plugin_name: &str,
    script_code: &str,
    permissions: Vec<String>,
    mode: &str,
    action_id: &str,
    context_json: &str,
    settings_json: &str,
    locale: &str,
    timeout_ms: u32,
) -> Result<ScriptPluginOutcome, String> {
    let rt = Runtime::new().map_err(|e| format!("Failed to initialize QuickJS sandbox: {e}"))?;
    rt.set_memory_limit(SCRIPT_VM_MEMORY_LIMIT_BYTES);
    rt.set_max_stack_size(SCRIPT_VM_MAX_STACK_BYTES);

    let deadline = Instant::now() + Duration::from_millis((timeout_ms.clamp(250, 60_000)) as u64);
    rt.set_interrupt_handler(Some(Box::new(move || Instant::now() > deadline)));

    let ctx =
        Context::full(&rt).map_err(|e| format!("Failed to create QuickJS context: {e}"))?;

    let shared_state = Rc::new(RefCell::new(HostState {
        plugin_name: plugin_name.to_owned(),
        perms: permissions.into_iter().collect(),
        mutated: false,
        notices: Vec::new(),
        clipboard_text: None,
        trash_paths: Vec::new(),
        mutations: Vec::new(),
    }));

    let state_for_bridge = Rc::clone(&shared_state);

    ctx.with(|qctx| -> Result<(), String> {
        let globals = qctx.globals();
        let bridge = Function::new(qctx.clone(), move |op: String, args_json: String| -> String {
            let mut st = state_for_bridge.borrow_mut();
            match dispatch_host_call(&mut st, &op, &args_json) {
                Ok(data) => serde_json::json!({ "ok": true, "data": data }).to_string(),
                Err(err) => serde_json::json!({ "ok": false, "error": err }).to_string(),
            }
        })
        .map_err(|e| format!("Failed binding host bridge: {e}"))?;

        globals
            .set("__veloHostCall", bridge)
            .map_err(|e| format!("Failed setting __veloHostCall: {e}"))?;
        globals
            .set("__veloPluginId", plugin_id.to_owned())
            .map_err(|e| e.to_string())?;
        globals
            .set("__veloLocale", locale.to_owned())
            .map_err(|e| e.to_string())?;
        globals
            .set("__veloMode", mode.to_owned())
            .map_err(|e| e.to_string())?;
        globals
            .set("__veloActionId", action_id.to_owned())
            .map_err(|e| e.to_string())?;
        globals
            .set("__veloCtxJson", context_json.to_owned())
            .map_err(|e| e.to_string())?;
        globals
            .set("__veloSettingsJson", settings_json.to_owned())
            .map_err(|e| e.to_string())?;

        let harness = format!(
            r#"(function() {{
  const __settings = JSON.parse(__veloSettingsJson || "{{}}");
  const __ctx = JSON.parse(__veloCtxJson || "{{}}");
  function __callAsync(op, payload) {{
    const raw = __veloHostCall(op, JSON.stringify(payload || {{}}));
    const res = JSON.parse(raw);
    if (!res.ok) return Promise.reject(new Error(res.error || "Host call failed"));
    return Promise.resolve(res.data);
  }}
  const velo = Object.freeze({{
    pluginId: __veloPluginId,
    locale: __veloLocale,
    settings: Object.freeze({{
      get(key) {{ return __settings[key]; }},
      all() {{ return Object.assign({{}}, __settings); }},
    }}),
    ui: Object.freeze({{
      notify(message, isError) {{
        __veloHostCall("ui.notify", JSON.stringify({{ message: String(message ?? ""), isError: Boolean(isError) }}));
      }},
    }}),
    clipboard: Object.freeze({{
      writeText(text) {{
        return __callAsync("clipboard.writeText", {{ text: String(text ?? "") }});
      }},
    }}),
    fs: Object.freeze({{
      readText(path, maxBytes) {{ return __callAsync("fs.readText", {{ path, maxBytes }}); }},
      listDir(path) {{ return __callAsync("fs.listDir", {{ path }}); }},
      writeText(path, content) {{ return __callAsync("fs.writeText", {{ path, content: String(content ?? "") }}); }},
      createFile(parentDir, name) {{ return __callAsync("fs.createFile", {{ parentDir, name }}); }},
      createDir(parentDir, name) {{ return __callAsync("fs.createDir", {{ parentDir, name }}); }},
      rename(path, newName) {{ return __callAsync("fs.rename", {{ path, newName }}); }},
      copy(paths, destDir) {{ return __callAsync("fs.copy", {{ paths, destDir }}); }},
      move(paths, destDir) {{ return __callAsync("fs.move", {{ paths, destDir }}); }},
      trash(paths) {{ return __callAsync("fs.trash", {{ paths }}); }},
    }}),
  }});

  const module = {{ exports: {{}} }};
  const exports = module.exports;
  (function(module, exports) {{
{script_code}
  }})(module, exports);

  const mod = module.exports || exports;
  let fn = null;
  if (__veloMode === "preview") {{
    fn = mod && mod.preview;
    if (typeof fn !== "function") {{
      throw new Error("Plugin does not export a preview(ctx, velo) function.");
    }}
  }} else {{
    fn = mod && mod.actions && mod.actions[__veloActionId];
    if (typeof fn !== "function") {{
      throw new Error("Plugin does not export action \"" + __veloActionId + "\".");
    }}
  }}

  Promise.resolve()
    .then(() => fn(__ctx, velo))
    .then(
      (val) => {{ globalThis.__veloEnvelope = JSON.stringify({{ ok: true, result: val === undefined ? null : val }}); }},
      (err) => {{ globalThis.__veloEnvelope = JSON.stringify({{ ok: false, error: String(err && err.message ? err.message : err) }}); }}
    );
}})();"#
        );

        qctx.eval::<(), _>(harness)
            .catch(&qctx)
            .map_err(|e| format!("Plugin script error: {e}"))?;
        Ok(())
    })?;

    while rt.is_job_pending() {
        if let Err(e) = rt.execute_pending_job() {
            return Err(format!("Plugin async execution error: {e}"));
        }
    }

    let envelope_raw: Option<String> = ctx
        .with(|qctx| qctx.globals().get("__veloEnvelope"))
        .map_err(|e| format!("Failed reading plugin result: {e}"))?;

    let raw = envelope_raw
        .ok_or_else(|| "Plugin async promise did not settle before completion.".to_owned())?;
    let parsed: EnvelopeOut =
        serde_json::from_str(&raw).map_err(|e| format!("Invalid plugin result JSON: {e}"))?;
    if !parsed.ok {
        return Err(parsed.error);
    }

    let st = shared_state.borrow();
    Ok(ScriptPluginOutcome {
        result_json: parsed.result.to_string(),
        mutated: st.mutated,
        notices: st.notices.clone(),
        clipboard_text: st.clipboard_text.clone(),
        trash_paths: st.trash_paths.clone(),
        mutations: st.mutations.clone(),
    })
}
