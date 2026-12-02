//! Ultra-fast NTFS MFT / USN Journal file search & Windows App Launcher (`quick-search`).
//!
//! Exports [`QuickSearch`] to TSX:
//! - Windows NTFS MFT direct enumeration (`FSCTL_ENUM_USN_DATA`) with real-time USN Journal sync
//!   when running elevated as Administrator, plus automatic non-elevated user-folder fallback.
//! - Windows Start Menu, Desktop shortcut, and curated system tool launcher.
//! - Multi-token fuzzy, acronym, extension (`ext:stl`), scope (`a:`, `f:`, `d:`, `in:`),
//!   Chinese pinyin initials/full matching, and inline math calculator (`= 128 * 3`).
//! - Optional system-wide Windows global hotkey (`RegisterHotKey`) that brings the app to foreground.

mod apps;
mod calc;
mod elevation;
mod fallback;
mod hotkey;
mod index;
mod matcher;
mod ntfs;
mod pinyin_util;
mod service_ipc;
mod types;
mod volume;

use nsh_core::prelude::*;

pub use types::{IndexStatus, MruEntry, SearchHit, SearchResponse};

/// Internal shared runtime helpers consumed by the standalone `nsh-index-service` binary.
#[doc(hidden)]
pub mod svc_runtime {
    pub use crate::index::search_volumes_raw;
    pub use crate::matcher::parse_query;
    pub use crate::ntfs::{
        FixedDrive, list_fixed_drives, poll_usn_updates, scan_fixed_volume, watch_non_ntfs_volume,
    };
    pub use crate::service_ipc::{
        PIPE_NAME, PipeHit, PipeRequest, PipeResponse, SERVICE_DISPLAY_NAME, SERVICE_NAME,
        installed_service_exe_path,
    };
    pub use crate::volume::VolumeIndex;
}

/// Exports the `quick-search` native module to TSX.
#[native_module("quick-search")]
fn native(registry: &mut Registry) {
    registry.module::<QuickSearch>();
}

/// Ultra-fast file search and Windows application launcher engine.
#[module]
pub struct QuickSearch;

#[module]
impl QuickSearch {
    /// Returns the current indexing state, backend mode (`"ntfs-mft"` or `"fallback"`),
    /// Administrator elevation status, and file/app counts.
    pub fn status() -> IndexStatus {
        index::status()
    }

    /// Starts or restarts background indexing for the optional list of NTFS drive letters
    /// (empty means all local fixed NTFS drives) plus installed Windows applications.
    pub fn start_index(include_drives: Vec<String>) -> IndexStatus {
        index::start_index(include_drives)
    }

    /// Stops background indexing and USN Journal monitoring and releases index memory.
    pub fn stop_index() {
        index::stop_index();
    }

    /// Queries the in-memory application and file index with fuzzy, acronym, and Chinese pinyin matching.
    ///
    /// Supports inline prefixes `a:` (apps), `f:` (files), `d:` (folders), `in:` (current folder),
    /// `ext:stl,obj` (extension filter), and `= 1+2*3` (inline calculator).
    pub fn search(
        query: String,
        scope: String,
        current_dir: String,
        limit: u32,
    ) -> SearchResponse {
        index::search(&query, &scope, &current_dir, limit)
    }

    /// Launches an application, `.lnk` shortcut, `.url`, or shell URI (`ms-settings:`).
    pub fn launch_app(path: String) -> Result<(), String> {
        apps::launch_app(&path)
    }

    /// Records a usage hit for MRU frequency ranking.
    pub fn record_usage(path: String) {
        index::record_usage(&path);
    }

    /// Hydrates saved MRU frequency entries from persistent app storage.
    pub fn hydrate_mru(entries: Vec<MruEntry>) {
        index::hydrate_mru(entries);
    }

    /// Returns `true` when the current process has Windows Administrator elevation.
    pub fn is_elevated() -> bool {
        elevation::is_elevated()
    }

    /// Relaunches the current process via Windows UAC (`runas`) to enable full-disk NTFS MFT indexing.
    pub fn relaunch_as_admin() -> Result<(), String> {
        elevation::relaunch_as_admin()
    }

    /// Prompts once via Windows UAC to install and start the `NshIndexService` background Windows
    /// service so normal non-elevated runs get instant full-disk NTFS MFT search with zero UAC.
    pub fn install_service() -> Result<(), String> {
        service_ipc::install_service()
    }

    /// Prompts via Windows UAC to stop and remove the `NshIndexService` background Windows service.
    pub fn uninstall_service() -> Result<(), String> {
        service_ipc::uninstall_service()
    }

    /// Registers or unregisters the optional Windows global hotkey (e.g. `"alt+space"`).
    pub fn set_global_hotkey(enabled: bool, combo: String) -> Result<bool, String> {
        hotkey::set_global_hotkey(enabled, &combo)
    }

    /// Returns the monotonically increasing trigger sequence incremented by the global hotkey.
    pub fn poll_hotkey_seq() -> f64 {
        hotkey::poll_hotkey_seq() as f64
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::matcher::{QueryScope, parse_query, score_candidate};
    use crate::pinyin_util::{pinyin_full, pinyin_initials};
    use crate::volume::{NTFS_ROOT_FRN, VolumeIndex};

    #[test]
    fn evaluates_inline_math_expressions() {
        assert_eq!(calc::try_eval_query("= (128 + 32) * 2").as_deref(), Some("320"));
        assert_eq!(calc::try_eval_query("2^10").as_deref(), Some("1024"));
        assert_eq!(calc::try_eval_query("10 / 4").as_deref(), Some("2.5"));
        assert_eq!(calc::try_eval_query("2026"), None);
        assert_eq!(calc::try_eval_query("App.tsx"), None);
    }

    #[test]
    fn parses_scopes_and_extension_filters() {
        let q = parse_query("f: ext:stl,3mf trump", "all");
        assert_eq!(q.scope, QueryScope::Files);
        assert_eq!(q.ext_filters, vec!["stl", "3mf"]);
        assert_eq!(q.tokens, vec!["trump"]);

        let q2 = parse_query("a: terminal", "all");
        assert_eq!(q2.scope, QueryScope::Apps);
        assert_eq!(q2.tokens, vec!["terminal"]);

        let q3 = parse_query("*.tsx modal", "all");
        assert_eq!(q3.ext_filters, vec!["tsx"]);
        assert_eq!(q3.tokens, vec!["modal"]);
    }

    #[test]
    fn matches_acronyms_and_chinese_pinyin() {
        let qlm = score_candidate(
            "QuickLookModal.tsx",
            "quicklookmodal.tsx",
            "",
            None,
            None,
            &["qlm".to_owned()],
        );
        assert!(qlm.is_some());

        // Filename with dot should not loosely subsequence-match unrelated files.
        let noisy = score_candidate(
            "StripDuplicateBenchmark.cpp",
            "stripduplicatebenchmark.cpp",
            "",
            None,
            None,
            &["plater.cpp".to_owned()],
        );
        assert!(noisy.is_none());

        // Ordinary word should not match scattered letters across unrelated words.
        let scattered = score_candidate(
            "Strawberry Perl Release Notes",
            "strawberry perl release notes",
            "",
            None,
            None,
            &["preset".to_owned()],
        );
        assert!(scattered.is_none());

        // Common launcher shorthands for Visual Studio Code must match cleanly.
        for alias in ["vcode", "vscode", "vsc", "code"] {
            let hit = score_candidate(
                "Visual Studio Code",
                "visual studio code",
                "",
                None,
                None,
                &[alias.to_owned()],
            );
            assert!(hit.is_some(), "expected Visual Studio Code to match {alias}");
        }

        // Leading acronym ("vs" -> "Visual Studio") should outrank late trailing substring
        // ("Developer PowerShell for VS").
        let vs_main = score_candidate(
            "Visual Studio",
            "visual studio",
            "",
            None,
            None,
            &["vs".to_owned()],
        )
        .expect("Visual Studio should match vs");
        let vs_shell = score_candidate(
            "Developer PowerShell for VS",
            "developer powershell for vs",
            "",
            None,
            None,
            &["vs".to_owned()],
        )
        .expect("Developer PowerShell for VS should match vs");
        assert!(vs_main > vs_shell, "expected {vs_main} > {vs_shell}");

        let init = pinyin_initials("展会模型.stl");
        let full = pinyin_full("展会模型.stl");
        assert_eq!(init.as_deref(), Some("zhmxstl"));
        assert!(full.as_deref().unwrap_or("").starts_with("zhanhuimoxing"));

        let py_hit = score_candidate(
            "展会模型.stl",
            "展会模型.stl",
            "",
            init.as_deref(),
            full.as_deref(),
            &["zhmx".to_owned()],
        );
        assert!(py_hit.is_some());
    }

    #[test]
    fn reconstructs_volume_paths_and_handles_deletes() {
        let mut vol = VolumeIndex::new("F:\\".to_owned());
        vol.upsert(100, NTFS_ROOT_FRN, "repos".to_owned(), true);
        vol.upsert(101, 100, "nsh-file-explorer".to_owned(), true);
        vol.upsert(102, 101, "App.tsx".to_owned(), false);

        let rec = &vol.entries[2];
        let (full, parent) = vol.resolve_paths(rec).expect("path should resolve");
        assert_eq!(full, r"F:\repos\nsh-file-explorer\App.tsx");
        assert_eq!(parent, r"F:\repos\nsh-file-explorer");

        vol.remove(102);
        assert!(vol.entries[2].deleted);
    }

    #[test]
    fn scans_builtin_apps() {
        let list = apps::scan_applications();
        assert!(list.iter().any(|a| a.name.as_ref() == "Calculator"));
    }

    #[test]
    fn round_trips_service_ipc_messages() {
        use crate::service_ipc::{PipeRequest, PipeResponse};
        let req = PipeRequest::Search {
            query: "Plater.cpp".to_owned(),
            scope: "all".to_owned(),
            current_dir: r"F:\repos".to_owned(),
            limit: 40,
        };
        let raw = serde_json::to_string(&req).expect("serialize req");
        let parsed: PipeRequest = serde_json::from_str(&raw).expect("deserialize req");
        match parsed {
            PipeRequest::Search { query, limit, .. } => {
                assert_eq!(query, "Plater.cpp");
                assert_eq!(limit, 40);
            }
            _ => panic!("unexpected variant"),
        }

        let resp = PipeResponse::Status {
            state: "ready".to_owned(),
            indexed_files: 123_456,
            indexed_volumes: vec!["C:\\".to_owned(), "F:\\".to_owned()],
            scan_ms: 820.5,
            usn_watching: true,
            error: None,
        };
        let raw_resp = serde_json::to_string(&resp).expect("serialize resp");
        let parsed_resp: PipeResponse = serde_json::from_str(&raw_resp).expect("deserialize resp");
        match parsed_resp {
            PipeResponse::Status {
                indexed_files,
                usn_watching,
                ..
            } => {
                assert_eq!(indexed_files, 123_456);
                assert!(usn_watching);
            }
            _ => panic!("unexpected resp variant"),
        }
    }
}
