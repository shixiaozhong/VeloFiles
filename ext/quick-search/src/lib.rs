//! Ultra-fast NTFS MFT / USN Journal file search & Windows App Launcher (`quick-search`).
//!
//! Exports [`QuickSearch`] to TSX:
//! - Windows NTFS MFT direct enumeration (`FSCTL_ENUM_USN_DATA`) with real-time USN Journal sync
//!   via the background `VeloFilesIndexService` or when elevated, plus automatic non-elevated fallback.
//! - Windows Start Menu, Desktop shortcut, and curated system tool launcher.
//! - Multi-token fuzzy, acronym, extension (`ext:stl`), scope (`a:`, `f:`, `d:`, `in:`),
//!   Chinese pinyin initials/full matching, and inline math calculator (`= 128 * 3`).

mod apps;
mod calc;
#[cfg(windows)]
mod diagnostics;
mod elevation;
mod fallback;
mod index;
#[cfg(windows)]
mod index_cache;
mod matcher;
mod mft;
mod ntfs;
#[cfg(windows)]
mod path_changes;
mod pinyin_util;
#[cfg(windows)]
mod recovery;
#[cfg(windows)]
mod search_snapshot;
mod service_ipc;
mod size_changes;
mod types;
mod volume;

use nsh_core::prelude::*;

pub use types::{
    FolderSizeChanges, FolderSizeIndexStatus, IndexStatus, IndexedFolderBatch, IndexedFolderTotal,
    MruEntry, SearchHit, SearchResponse,
};

/// Internal shared runtime helpers consumed by the standalone `VeloFilesIndexService` binary.
#[doc(hidden)]
pub mod svc_runtime {
    pub use crate::index::search_volumes_raw;
    #[cfg(windows)]
    pub use crate::index_cache::{manage_cache, reset_size_cache};
    pub use crate::matcher::parse_query;
    #[cfg(all(windows, feature = "service-tests"))]
    pub use crate::mft::fixtures::*;
    #[cfg(windows)]
    pub use crate::mft::refs::{
        identify as refs_identify, query as refs_query, serve as serve_refs,
    };
    #[cfg(windows)]
    pub use crate::mft::windows::as_client;
    pub use crate::mft::{Checked, size_index_status};
    #[cfg(windows)]
    pub use crate::mft::{query as layout_query, serve as serve_layout};
    pub use crate::ntfs::load_volumes;
    pub use crate::ntfs::scan_with_sizes;
    pub use crate::ntfs::{FixedDrive, list_fixed_drives, poll_usn_updates, scan_fixed_volume};
    #[cfg(windows)]
    pub use crate::path_changes::spawn_path_watcher;
    #[cfg(all(windows, feature = "service-tests"))]
    pub use crate::search_snapshot::FAIL_INITIAL_SCAN;
    #[cfg(windows)]
    pub use crate::search_snapshot::size_volumes;
    #[cfg(windows)]
    pub use crate::service_ipc::owns_service;
    pub use crate::service_ipc::{
        BUNDLED_SERVICE_BUILD, BUNDLED_SERVICE_VERSION, LEGACY_SERVICE_NAME, PIPE_NAME, PipeHit,
        PipeRequest, PipeResponse, SERVICE_DISPLAY_NAME, SERVICE_NAME, SERVICE_RELEASE,
        SetupFailure, compare_service_release, installed_service_exe_path, legacy_service_exe_path,
        parse_semver_tuple, send_request,
    };
    pub use crate::size_changes::volume_changes;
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
    /// Set independent search and automatic size preferences for all windows.
    pub fn configure_index(search: bool, folder_sizes: bool) {
        index::configure(search, folder_sizes);
    }

    /// Only affects the next cold scan. Never starts a service or a job.
    pub fn set_folder_size_hint(enabled: bool) {
        index::FOLDER_SIZES.store(enabled, std::sync::atomic::Ordering::Release);
    }

    /// Deferred IDs are resolved back to this request's paths before reaching JS.
    pub async fn folder_size_batch(
        root: String,
        paths: Vec<String>,
        extended: bool,
    ) -> IndexedFolderBatch {
        #[cfg(windows)]
        {
            blocking(move || index::folder_size_totals(root, paths, extended))
                .await
                .unwrap_or_default()
        }
        #[cfg(not(windows))]
        {
            let _ = (root, paths, extended);
            IndexedFolderBatch::default()
        }
    }

    /// Return only complete directory totals that this caller may read.
    pub async fn folder_size_totals(root: String, paths: Vec<String>) -> Vec<IndexedFolderTotal> {
        #[cfg(windows)]
        {
            blocking(move || index::folder_size_totals(root, paths, false).totals)
                .await
                .unwrap_or_default()
        }
        #[cfg(not(windows))]
        {
            let _ = (root, paths);
            Vec::new()
        }
    }

    /// Consult only an already active index. Unsupported services return an empty cursor.
    pub async fn folder_size_changes(root: String, cursor: String) -> FolderSizeChanges {
        #[cfg(not(target_arch = "wasm32"))]
        {
            blocking(move || index::folder_size_changes(root, cursor))
                .await
                .unwrap_or_default()
        }
        #[cfg(target_arch = "wasm32")]
        {
            index::folder_size_changes(root, cursor)
        }
    }

    /// Returns the current indexing state, backend mode (`"ntfs-mft"` or `"fallback"`),
    /// Administrator elevation status, and file/app counts.
    pub fn status() -> IndexStatus {
        index::status()
    }

    /// Return snapshot bytes, optionally removing only persisted copies.
    pub async fn index_cache_bytes(clear: bool) -> Result<f64, String> {
        #[cfg(windows)]
        {
            blocking(move || index::cache_bytes(clear))
                .await
                .map_err(|e| e.to_string())?
        }
        #[cfg(not(windows))]
        {
            let _ = clear;
            Ok(0.0)
        }
    }

    /// Asynchronously probes the background index service and returns current indexing status
    /// without blocking the UI thread.
    pub async fn status_async() -> Result<IndexStatus, String> {
        #[cfg(not(target_arch = "wasm32"))]
        {
            blocking(index::status).await.map_err(|e| e.to_string())
        }
        #[cfg(target_arch = "wasm32")]
        {
            Ok(index::status())
        }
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

    /// Notifies the background index service whether the UI is idle in the system tray so it can
    /// enter low-memory light sleep (pausing periodic USN polls and trimming working set) while
    /// preserving instant search readiness.
    pub fn set_idle(idle: bool) {
        index::set_idle(idle);
    }

    /// Queries the in-memory application and file index with fuzzy, acronym, and Chinese pinyin matching.
    ///
    /// Supports inline prefixes `a:` (apps), `f:` (files), `d:` (folders), `in:` (current folder),
    /// `ext:stl,obj` (extension filter), and `= 1+2*3` (inline calculator).
    pub fn search(query: String, scope: String, current_dir: String, limit: u32) -> SearchResponse {
        index::search(&query, &scope, &current_dir, limit)
    }

    /// Reserve an independent cancellation ticket before queuing a query.
    pub fn begin_search() -> u32 {
        index::begin_search()
    }

    /// Release the ticket and stop any work still associated with it.
    pub fn cancel_search(request_id: u32) {
        index::cancel_search(request_id);
    }

    /// Runs a search on a blocking worker. Unticketed callers remain independent.
    pub async fn search_async(
        query: String,
        scope: String,
        current_dir: String,
        limit: u32,
        request_id: Option<u32>,
    ) -> SearchResponse {
        let submitted = std::time::Instant::now();
        let flag = request_id.map(index::request_flag);
        let run = move || {
            index::search_cancellable(&query, &scope, &current_dir, limit, submitted, &|| {
                flag.as_ref()
                    .is_some_and(|f| f.load(std::sync::atomic::Ordering::Acquire))
            })
        };
        #[cfg(not(target_arch = "wasm32"))]
        let mut response = blocking(run).await.unwrap_or_default();
        #[cfg(target_arch = "wasm32")]
        let mut response = run();
        if let Some(id) = request_id {
            index::cancel_search(id);
        }
        let elapsed = submitted.elapsed().as_secs_f64() * 1000.0;
        if response.elapsed_ms > 0.0 {
            response.return_ms += (elapsed - response.elapsed_ms).max(0.0);
        }
        response.elapsed_ms = (elapsed * 100.0).round() / 100.0;
        response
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

    /// Prompts once via Windows UAC to install and start the `VeloFilesIndexService` background Windows
    /// service so normal non-elevated runs get instant full-disk NTFS MFT search with zero UAC.
    pub async fn install_service() -> Result<(), String> {
        #[cfg(not(target_arch = "wasm32"))]
        return blocking(service_ipc::install_service)
            .await
            .map_err(|e| e.to_string())?;
        #[cfg(target_arch = "wasm32")]
        service_ipc::install_service()
    }

    /// Prompts via Windows UAC to stop and remove the `VeloFilesIndexService` background Windows service.
    pub async fn uninstall_service() -> Result<(), String> {
        #[cfg(not(target_arch = "wasm32"))]
        return blocking(service_ipc::uninstall_service)
            .await
            .map_err(|e| e.to_string())?;
        #[cfg(target_arch = "wasm32")]
        service_ipc::uninstall_service()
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
        assert_eq!(
            calc::try_eval_query("= (128 + 32) * 2").as_deref(),
            Some("320")
        );
        assert_eq!(calc::try_eval_query("2^10").as_deref(), Some("1024"));
        assert_eq!(calc::try_eval_query("10 / 4").as_deref(), Some("2.5"));
        assert_eq!(calc::try_eval_query("2026"), None);
        assert_eq!(calc::try_eval_query("App.tsx"), None);
    }

    #[test]
    fn parses_scopes_and_extension_filters() {
        let q = parse_query("ext:stl,3mf trump", "files");
        assert_eq!(q.scope, QueryScope::Files);
        assert_eq!(q.ext_filters, vec!["stl", "3mf"]);
        assert_eq!(q.tokens, vec!["trump"]);

        let q2 = parse_query("terminal", "apps");
        assert_eq!(q2.scope, QueryScope::Apps);
        assert_eq!(q2.tokens, vec!["terminal"]);

        let q3 = parse_query("*.tsx modal", "all");
        assert_eq!(q3.ext_filters, vec!["tsx"]);
        assert_eq!(q3.tokens, vec!["modal"]);
    }

    #[test]
    fn matches_acronyms_and_chinese_pinyin() {
        let qlm = score_candidate("QuickLookModal.tsx", "", None, None, &["qlm".to_owned()]);
        assert!(qlm.is_some());

        // Filename with dot should not loosely subsequence-match unrelated files.
        let noisy = score_candidate(
            "StripDuplicateBenchmark.cpp",
            "",
            None,
            None,
            &["plater.cpp".to_owned()],
        );
        assert!(noisy.is_none());

        // Ordinary word should not match scattered letters across unrelated words.
        let scattered = score_candidate(
            "Strawberry Perl Release Notes",
            "",
            None,
            None,
            &["preset".to_owned()],
        );
        assert!(scattered.is_none());

        // Common launcher shorthands for Visual Studio Code must match cleanly.
        for alias in ["vcode", "vscode", "vsc", "code"] {
            let hit = score_candidate("Visual Studio Code", "", None, None, &[alias.to_owned()]);
            assert!(
                hit.is_some(),
                "expected Visual Studio Code to match {alias}"
            );
        }

        // Leading acronym ("vs" -> "Visual Studio") should outrank late trailing substring
        // ("Developer PowerShell for VS").
        let vs_main = score_candidate("Visual Studio", "", None, None, &["vs".to_owned()])
            .expect("Visual Studio should match vs");
        let vs_shell = score_candidate(
            "Developer PowerShell for VS",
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
            "",
            init.as_deref(),
            full.as_deref(),
            &["zhmx".to_owned()],
        );
        assert!(py_hit.is_some());
    }

    #[test]
    fn reconstructs_volume_paths_and_handles_deletes() {
        use crate::volume::{DirNode, FileRecord, FrnEntry};
        // Guard against struct size regressions on 2M+ entry corpora.
        assert_eq!(std::mem::size_of::<FileRecord>(), 12);
        assert_eq!(std::mem::size_of::<DirNode>(), 12);
        assert_eq!(std::mem::size_of::<FrnEntry>(), 10);

        let mut vol = VolumeIndex::new("F:\\".to_owned());
        vol.push_bulk(101, 100, "nsh-file-explorer", true);
        vol.push_bulk(100, NTFS_ROOT_FRN, "repos", true);
        vol.push_bulk(102, 101, "App.tsx", false);
        vol.finalize_scan();
        assert_eq!(vol.live_count, 3);

        let rec = vol.entries[2];
        let (full, parent) = vol.resolve_paths(&rec).expect("path should resolve");
        assert_eq!(full, r"F:\repos\nsh-file-explorer\App.tsx");
        assert_eq!(parent, r"F:\repos\nsh-file-explorer");

        // Update existing bulk-scanned entry in place via sorted FRN lookup
        vol.upsert(102, 101, "Main.tsx".to_owned(), false);
        assert_eq!(vol.live_count, 3);
        let (renamed, _) = vol.resolve_paths(&vol.entries[2]).expect("renamed path");
        assert_eq!(renamed, r"F:\repos\nsh-file-explorer\Main.tsx");

        // Insert new entry via delta map and then remove both
        vol.upsert(103, 101, "NewFile.rs".to_owned(), false);
        assert_eq!(vol.live_count, 4);
        vol.remove(102);
        vol.remove(103);
        assert!(vol.entries[2].is_deleted());
        assert!(vol.entries[3].is_deleted());
        assert_eq!(vol.live_count, 2);
    }

    #[test]
    fn scans_builtin_apps() {
        let list = apps::scan_applications();
        assert!(list.iter().any(|a| a.name.as_ref() == "Calculator"));
    }

    #[test]
    fn ranks_start_menu_shortcuts_and_portable_exes_above_noise() {
        let start_menu_app = VolumeIndex::path_rank_adjustment(
            r"C:\ProgramData\Microsoft\Windows\Start Menu\Programs\Visual Studio Code\Visual Studio Code.lnk",
        );
        let start_menu_uninstall = VolumeIndex::path_rank_adjustment(
            r"C:\ProgramData\Microsoft\Windows\Start Menu\Programs\SomeApp\Uninstall SomeApp.lnk",
        );
        let desktop_shortcut =
            VolumeIndex::path_rank_adjustment(r"C:\Users\admin\Desktop\WeChat.lnk");
        let portable_exe = VolumeIndex::path_rank_adjustment(r"D:\Tools\GeekUninstaller\geek.exe");
        let program_files_exe =
            VolumeIndex::path_rank_adjustment(r"C:\Program Files\OrcaSlicer\orca-slicer.exe");
        let program_files_dll =
            VolumeIndex::path_rank_adjustment(r"C:\Program Files\OrcaSlicer\orca-core.dll");
        let user_programs_exe =
            VolumeIndex::path_rank_adjustment(r"C:\Users\admin\AppData\Local\Programs\Nex\Nex.exe");
        let appdata_folder = VolumeIndex::path_rank_adjustment(r"C:\Users\admin\AppData\Local\nex");
        let prefetch_pf =
            VolumeIndex::path_rank_adjustment(r"C:\Windows\Prefetch\NEX.EXE-4140F596.pf");
        let plain_folder = VolumeIndex::path_rank_adjustment(r"D:\Tools\GeekUninstaller");
        let temp_exe =
            VolumeIndex::path_rank_adjustment(r"C:\Users\admin\AppData\Local\Temp\installer.exe");

        assert!(start_menu_app > desktop_shortcut);
        assert!(desktop_shortcut > portable_exe);
        assert!(portable_exe > plain_folder);
        assert!(portable_exe > program_files_exe);
        assert!(user_programs_exe > appdata_folder);
        assert!(plain_folder > appdata_folder);
        assert!(appdata_folder > prefetch_pf);
        assert!(program_files_exe > program_files_dll);
        assert!(start_menu_app > start_menu_uninstall);
        assert!(portable_exe > temp_exe);
        assert!(VolumeIndex::phase1_entry_adjustment("Visual Studio Code.lnk", "lnk", false) > 0);
        assert!(VolumeIndex::phase1_entry_adjustment("geek.exe", "exe", false) > 0);
        assert!(VolumeIndex::phase1_entry_adjustment("unins000.exe", "exe", false) < 0);
        assert!(VolumeIndex::phase1_entry_adjustment("core.dll", "dll", false) < 0);
        assert!(VolumeIndex::phase1_entry_adjustment("NEX.EXE-4140F596.pf", "pf", false) < 0);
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
        assert!(raw.contains("visible_search"));
        assert!(matches!(
            serde_json::from_str::<PipeRequest>(&raw.replace("visible_search", "search")),
            Ok(PipeRequest::Search { .. })
        ));
        let parsed: PipeRequest = serde_json::from_str(&raw).expect("deserialize req");
        match parsed {
            PipeRequest::Search { query, limit, .. } => {
                assert_eq!(query, "Plater.cpp");
                assert_eq!(limit, 40);
            }
            _ => panic!("unexpected variant"),
        }

        let legacy: PipeResponse = serde_json::from_str(
            r#"{"kind":"search","items":[],"elapsed_ms":1.5,"total_indexed":2}"#,
        )
        .expect("search response from a service without queue timings");
        assert!(matches!(legacy, PipeResponse::Search { queue_ms, .. } if queue_ms == 0.0));

        for cmd in [
            r#"{"cmd":"status"}"#,
            r#"{"cmd":"rebuild","include_drives":[]}"#,
        ] {
            assert!(matches!(
                serde_json::from_str::<PipeRequest>(cmd).unwrap(),
                PipeRequest::Status {
                    folder_sizes: false
                } | PipeRequest::Rebuild {
                    folder_sizes: false,
                    ..
                }
            ));
        }
        #[derive(serde::Deserialize)]
        #[serde(tag = "cmd", rename_all = "snake_case")]
        enum OldRequest {
            Status,
        }
        let status = serde_json::to_string(&PipeRequest::Status { folder_sizes: true }).unwrap();
        assert!(matches!(
            serde_json::from_str::<OldRequest>(&status),
            Ok(OldRequest::Status)
        ));

        let hb: PipeRequest =
            serde_json::from_str(r#"{"cmd":"heartbeat","idle":true}"#).expect("heartbeat idle");
        assert!(matches!(
            hb,
            PipeRequest::Heartbeat {
                idle: true,
                folder_sizes: false
            }
        ));
        let set_idle_raw =
            serde_json::to_string(&PipeRequest::SetIdle { idle: true }).expect("set_idle");
        assert!(matches!(
            serde_json::from_str::<PipeRequest>(&set_idle_raw).expect("parse set_idle"),
            PipeRequest::SetIdle { idle: true }
        ));

        let resp = PipeResponse::Status {
            state: "ready".to_owned(),
            indexed_files: 123_456,
            indexed_volumes: vec!["C:\\".to_owned(), "F:\\".to_owned()],
            resyncing_volumes: None,
            recovery_revision: None,
            folder_size_index: None,
            scan_ms: 820.5,
            usn_watching: true,
            error: None,
            filtered_search: true,
            service_version: Some(service_ipc::BUNDLED_SERVICE_VERSION.to_owned()),
            service_build: Some(service_ipc::BUNDLED_SERVICE_BUILD),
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
