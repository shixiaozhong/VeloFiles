//! Only a probe and the fixed status operation are available to the worker.
use crate::types::GitEnvironment;
#[cfg(not(test))]
use plugin_io::{Op, call};
use std::{path::Path, time::Duration};

#[cfg(test)]
fn custom() -> &'static std::sync::Mutex<String> {
    static PATH: std::sync::Mutex<String> = std::sync::Mutex::new(String::new());
    &PATH
}

pub fn set_executable_path(_path: String) -> GitEnvironment {
    // The host takes the setting directly from the UI before forwarding this message.
    #[cfg(test)]
    {
        *custom().lock().unwrap() = _path;
    }
    probe_environment(true)
}
pub fn probe_environment(force: bool) -> GitEnvironment {
    #[cfg(test)]
    {
        let _ = force;
        plugin_io::tool::detect(&profile(), &custom().lock().unwrap())
    }
    #[cfg(not(test))]
    {
        call(Op::Probe(force)).unwrap_or_else(|e| GitEnvironment {
            error: Some(e),
            ..Default::default()
        })
    }
}
pub fn is_available() -> bool {
    probe_environment(false).available
}
pub fn status(root: &Path, timeout: Duration) -> Result<Vec<u8>, String> {
    #[cfg(test)]
    {
        plugin_io::tool::query(
            &profile(),
            &probe_environment(false).executable_path,
            root,
            timeout,
        )
    }
    #[cfg(not(test))]
    {
        use base64::{Engine, engine::general_purpose::STANDARD};
        let data: String = call(Op::Query(root.into(), timeout.as_secs()))?;
        STANDARD.decode(data).map_err(|e| e.to_string())
    }
}

#[cfg(test)]
pub fn profile() -> plugin_io::tool::Profile {
    let m: serde_json::Value = serde_json::from_str(include_str!("../plugin.json")).unwrap();
    plugin_io::tool::Profile::parse(&m["contributes"]["tool"]).unwrap()
}
