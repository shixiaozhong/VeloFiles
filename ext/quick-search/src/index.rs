//! Global thread-safe search engine coordinating NTFS MFT indexing, USN Journal watching,
//! non-elevated fallback indexing, application scanning, MRU ranking, and parallel top-K queries.

use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, OnceLock, RwLock};
use std::time::{Duration, Instant};

use crate::apps::{self, AppRecord};
use crate::elevation;
use crate::fallback;
use crate::matcher::{
    ParsedQuery, QueryScope, ext_from_name, find_ci, matches_ext_filter, parse_query,
    score_candidate,
};
use crate::ntfs;
use crate::service_ipc::{self, PipeRequest, PipeResponse};
use crate::types::{IndexStatus, MruEntry, SearchHit, SearchResponse};
use crate::volume::VolumeIndex;

static SEARCH: AtomicBool = AtomicBool::new(true);

#[cfg(windows)]
pub(crate) fn search_enabled() -> bool {
    SEARCH.load(Ordering::Acquire)
}

/// One process-wide preference transition, independent of the initiating window.
pub fn configure(search: bool, sizes: bool) {
    let names_changed = SEARCH.swap(search, Ordering::AcqRel) != search;
    let sizes_changed = FOLDER_SIZES.swap(sizes, Ordering::AcqRel) != sizes;
    #[cfg(windows)]
    if search || sizes {
        service_ipc::managed::schedule();
    }
    if !search && !sizes {
        stop_index();
    } else if names_changed || (!search && sizes_changed) {
        reset_index();
    } else if sizes_changed && !sizes {
        let mut state = engine().inner.write().unwrap_or_else(|e| e.into_inner());
        for v in &mut state.volumes {
            v.release_sizes();
        }
    }
}

pub(crate) static FOLDER_SIZES: AtomicBool = AtomicBool::new(false);

struct EngineState {
    state: String,
    mode: String,
    volumes: Vec<VolumeIndex>,
    apps: Vec<AppRecord>,
    scan_ms: f64,
    usn_watching: bool,
    error: Option<String>,
    mru: HashMap<String, u32>,
    service_indexed_files: u32,
    service_volumes: Vec<String>,
    service_resyncing_volumes: Option<Vec<String>>,
    service_recovery_revision: Option<u32>,
    service_size_index: Option<Box<crate::FolderSizeIndexStatus>>,
    service_version: Option<String>,
    service_build: Option<u32>,
    reconnecting: bool,
    service_warming: bool,
    needs_compatibility_update: bool,
}

impl Default for EngineState {
    fn default() -> Self {
        Self {
            state: "idle".to_owned(),
            mode: "idle".to_owned(),
            volumes: Vec::new(),
            apps: Vec::new(),
            scan_ms: 0.0,
            usn_watching: false,
            error: None,
            mru: HashMap::new(),
            service_indexed_files: 0,
            service_volumes: Vec::new(),
            service_resyncing_volumes: None,
            service_recovery_revision: None,
            service_size_index: None,
            service_version: None,
            service_build: None,
            reconnecting: false,
            service_warming: false,
            needs_compatibility_update: false,
        }
    }
}

impl EngineState {
    fn service_connected(&self) -> bool {
        self.mode == "service" || self.service_warming
    }
}

struct SearchEngine {
    inner: Arc<RwLock<EngineState>>,
    generation: Arc<AtomicU64>,
    probe_lock: std::sync::Mutex<()>,
    boot: Instant,
    last_usn_poll_ms: Arc<AtomicU64>,
    usn_sync_lock: Arc<std::sync::Mutex<()>>,
}

static ENGINE: OnceLock<SearchEngine> = OnceLock::new();
static UI_IDLE: AtomicBool = AtomicBool::new(false);

fn engine() -> &'static SearchEngine {
    ENGINE.get_or_init(|| SearchEngine {
        inner: Arc::new(RwLock::new(EngineState::default())),
        generation: Arc::new(AtomicU64::new(0)),
        probe_lock: std::sync::Mutex::new(()),
        boot: Instant::now(),
        last_usn_poll_ms: Arc::new(AtomicU64::new(0)),
        usn_sync_lock: Arc::new(std::sync::Mutex::new(())),
    })
}

#[cfg(windows)]
pub fn folder_size_totals(
    root: String,
    paths: Vec<String>,
    extended: bool,
) -> crate::IndexedFolderBatch {
    if crate::mft::refs::is_refs(&root) {
        return refs_totals(root, paths, extended);
    }
    let Some((serial, selected)) = crate::mft::identify(&root, &paths) else {
        return Default::default();
    };
    if selected.is_empty() {
        return Default::default();
    }
    let ids: Vec<_> = selected.iter().map(|&(id, _)| id).collect();
    let snapshot = {
        let state = engine().inner.read().unwrap_or_else(|e| e.into_inner());
        if state.state != "ready" || !state.usn_watching {
            return Default::default();
        }
        match state.mode.as_str() {
            "service" => None,
            "ntfs-mft" => match crate::mft::query(&state.volumes, &root) {
                Some(q) => Some(q),
                None => return Default::default(),
            },
            _ => return Default::default(),
        }
    };
    let batch = match snapshot {
        Some(q) => q.check(&ids, serial, extended, None),
        None => {
            match service_ipc::send_request(&PipeRequest::FolderSizeTotals {
                root,
                serial,
                ids,
                extended,
            }) {
                Ok(PipeResponse::FolderSizeTotals { batch }) => batch,
                _ => return Default::default(),
            }
        }
    };
    selected_totals(paths, selected, batch)
}

#[cfg(windows)]
fn refs_totals(root: String, paths: Vec<String>, extended: bool) -> crate::IndexedFolderBatch {
    let Some((serial, selected)) = crate::mft::refs::identify(&root, &paths) else {
        return Default::default();
    };
    if selected.is_empty() {
        return Default::default();
    }
    let ids: Vec<_> = selected.iter().map(|&(id, _)| id).collect();
    let snapshot = {
        let state = engine().inner.read().unwrap_or_else(|e| e.into_inner());
        if state.state != "ready" || !state.usn_watching {
            return Default::default();
        }
        match state.mode.as_str() {
            "service" => None,
            "ntfs-mft" => match crate::mft::refs::query(&state.volumes, &root) {
                Some(q) => Some(q),
                None => return Default::default(),
            },
            _ => return Default::default(),
        }
    };
    let batch = match snapshot {
        Some(q) => q.run_refs(&ids, serial, extended, None),
        None => {
            match service_ipc::send_request(&PipeRequest::RefsFolderSizeTotals {
                extended,
                root,
                serial,
                ids,
            }) {
                Ok(PipeResponse::RefsFolderSizeTotals { batch }) => batch,
                _ => return Default::default(),
            }
        }
    };
    selected_totals(paths, selected, batch)
}

#[cfg(windows)]
fn selected_totals<I: Eq + std::hash::Hash + Copy>(
    paths: Vec<String>,
    selected: Vec<(I, usize)>,
    batch: crate::mft::Checked<I>,
) -> crate::IndexedFolderBatch {
    let deferred = selected
        .iter()
        .filter(|(id, _)| batch.deferred.contains(id))
        .map(|(_, n)| paths[*n].clone())
        .collect();
    let totals: HashMap<_, _> = batch.totals.into_iter().map(|t| (t.id, t)).collect();
    let totals = selected
        .into_iter()
        .filter_map(|(id, idx)| {
            let t = totals.get(&id)?;
            Some(crate::IndexedFolderTotal {
                path: paths[idx].clone(),
                bytes: t.bytes as f64,
                file_count: t.files,
            })
        })
        .collect();
    crate::IndexedFolderBatch {
        totals,
        deferred,
        checks: batch.checks,
        rechecked: batch.rechecked,
        denied: batch.denied,
        unavailable: batch.unavailable,
        check_ms: batch.check_us as f64 / 1000.0,
    }
}

pub fn folder_size_changes(root: String, cursor: String) -> crate::FolderSizeChanges {
    let eng = engine();
    let service = {
        let guard = eng.inner.read().unwrap_or_else(|e| e.into_inner());
        if guard.state != "ready" || !guard.usn_watching {
            return Default::default();
        }
        match guard.mode.as_str() {
            "service" => true,
            "ntfs-mft" => false,
            _ => return Default::default(),
        }
    };
    if service {
        return match service_ipc::send_request(&PipeRequest::FolderSizeChanges { root, cursor }) {
            Ok(PipeResponse::FolderSizeChanges { changes }) => changes,
            _ => Default::default(),
        };
    }
    let mut guard = eng.inner.write().unwrap_or_else(|e| e.into_inner());
    crate::size_changes::volume_changes(&mut guard.volumes, &root, &cursor)
}

/// Updates whether the desktop UI is currently idle in the system tray and notifies
/// `VeloFilesIndexService` immediately so it can enter/leave light sleep.
pub fn set_idle(idle: bool) {
    let prev = UI_IDLE.swap(idle, Ordering::AcqRel);
    if prev == idle {
        return;
    }
    let eng = engine();
    let is_service = {
        let guard = eng.inner.read().unwrap_or_else(|e| e.into_inner());
        guard.mode == "service"
    };
    if is_service {
        let _ = std::thread::Builder::new()
            .name("velofiles-set-idle".to_owned())
            .spawn(move || {
                let _ = service_ipc::send_request(&PipeRequest::SetIdle { idle });
            });
    }
}

// A disconnected service is still an active index. Only stop_index() disables probing.
fn apply_probe(guard: &mut EngineState, response: Option<PipeResponse>) -> bool {
    if guard.state == "idle" {
        return false;
    }
    guard.service_warming = false;
    let incompatible = matches!(
        response,
        Some(
            PipeResponse::Error { .. }
                | PipeResponse::Status {
                    filtered_search: false,
                    ..
                }
        )
    ) && SEARCH.load(Ordering::Acquire);
    // Reject unfiltered results even if the service is newer than this client.
    guard.needs_compatibility_update = incompatible
        && !matches!(
            &response,
            Some(PipeResponse::Status { service_version: Some(version), service_build, .. })
                if service_ipc::compare_service_release(version, *service_build)
                    .is_some_and(|order| order.is_lt())
        );
    let response = response.filter(|reply| {
        !incompatible
            && matches!(reply,
                PipeResponse::Status { state, .. } if matches!(state.as_str(), "ready" | "indexing")
            )
    });
    let Some(PipeResponse::Status {
        state,
        indexed_files,
        indexed_volumes,
        resyncing_volumes,
        recovery_revision,
        folder_size_index,
        scan_ms,
        usn_watching,
        error,
        service_version,
        service_build,
        ..
    }) = response
    else {
        guard.service_version = None;
        guard.service_build = None;
        if guard.mode == "service" {
            guard.mode = "idle".to_owned();
            guard.state = "indexing".to_owned();
            guard.reconnecting = true;
            guard.service_indexed_files = 0;
            guard.service_volumes.clear();
            guard.service_resyncing_volumes = None;
            guard.service_recovery_revision = None;
            guard.service_size_index = None;
            guard.usn_watching = false;
            guard.scan_ms = 0.0;
            guard.error = None;
        }
        return false;
    };
    // The service is responding even when the active results still come
    // from a local index. Maintenance must not suggest reinstalling it.
    guard.service_version = service_version;
    guard.service_build = service_build;
    if state == "indexing"
        && (guard.reconnecting || guard.state == "ready" && guard.mode != "service")
    {
        guard.service_warming = true;
        return false;
    }
    guard.reconnecting = false;
    guard.volumes.clear();
    guard.mode = "service".to_owned();
    guard.state = state;
    guard.service_indexed_files = indexed_files;
    guard.service_volumes = indexed_volumes;
    guard.service_resyncing_volumes = resyncing_volumes;
    guard.service_recovery_revision = recovery_revision;
    guard.service_size_index = folder_size_index;
    guard.scan_ms = scan_ms;
    guard.usn_watching = usn_watching;
    guard.error = error;
    true
}

fn probe_and_sync_service(eng: &SearchEngine, epoch: u64) -> bool {
    // Keep IPC outside the state lock. Serialize probes so a slow failure cannot undo a reconnect.
    let _probe = eng.probe_lock.lock().unwrap_or_else(|e| e.into_inner());
    if eng.generation.load(Ordering::Acquire) != epoch
        || eng.inner.read().unwrap_or_else(|e| e.into_inner()).state == "idle"
    {
        return false;
    }
    let search = SEARCH.load(Ordering::Acquire);
    let folder_sizes = FOLDER_SIZES.load(Ordering::Acquire);
    let idle = UI_IDLE.load(Ordering::Acquire);
    let request = if search {
        PipeRequest::SearchSession { folder_sizes, idle }
    } else {
        PipeRequest::Session {
            search,
            folder_sizes,
            idle,
        }
    };
    let response = service_ipc::send_request(&request).ok();
    let mut guard = eng.inner.write().unwrap_or_else(|e| e.into_inner());
    eng.generation.load(Ordering::Acquire) == epoch && apply_probe(&mut guard, response)
}

#[cfg(windows)]
pub fn cache_bytes(clear: bool) -> Result<f64, String> {
    let mut bytes = 0u64;
    if service_ipc::is_service_installed() {
        let req = if clear {
            PipeRequest::ClearCache
        } else {
            PipeRequest::Inspect
        };
        match service_ipc::send_request(&req)? {
            PipeResponse::Cache { bytes: used } => bytes += used,
            _ => return Err("Service cache maintenance unavailable".into()),
        }
    }
    bytes += crate::index_cache::manage_cache(clear)?;
    Ok(bytes as f64)
}

/// Refresh on a worker. The synchronous start path only returns a memory snapshot.
pub fn status() -> IndexStatus {
    let eng = engine();
    let epoch = eng.generation.load(Ordering::Acquire);
    probe_and_sync_service(eng, epoch);
    #[cfg(windows)]
    if eng
        .inner
        .read()
        .unwrap_or_else(|e| e.into_inner())
        .volumes
        .iter()
        .any(VolumeIndex::is_resyncing)
    {
        let mut guard = eng.inner.write().unwrap_or_else(|e| e.into_inner());
        if guard.state == "ready" && guard.mode == "ntfs-mft" {
            for v in &mut guard.volumes {
                v.progress_resync();
            }
        }
    }
    let installed = service_ipc::is_service_installed();
    let (connected, version, build) = {
        let guard = eng.inner.read().unwrap_or_else(|e| e.into_inner());
        (
            guard.service_connected(),
            guard.service_version.clone(),
            guard.service_build,
        )
    };
    let update =
        installed && service_ipc::is_service_update_available(connected, version.as_deref(), build);
    snapshot(eng, installed, update)
}

fn snapshot(eng: &SearchEngine, installed: bool, update: bool) -> IndexStatus {
    let elevated = elevation::is_elevated();
    let guard = eng.inner.read().unwrap_or_else(|e| e.into_inner());
    let service_connected = guard.service_connected();
    let service_installed = service_connected || installed;
    let service_update_available =
        service_installed && (guard.needs_compatibility_update || service_connected && update);
    let (indexed_files, indexed_volumes) = if guard.mode == "service" {
        (guard.service_indexed_files, guard.service_volumes.clone())
    } else {
        let count: u32 = guard.volumes.iter().map(|v| v.live_count).sum();
        let vols = guard
            .volumes
            .iter()
            .filter(|v| !v.is_resyncing())
            .map(|v| v.root.clone())
            .collect();
        (count, vols)
    };

    IndexStatus {
        state: guard.state.clone(),
        mode: guard.mode.clone(),
        is_elevated: elevated,
        service_installed,
        service_connected,
        service_update_available,
        indexed_files,
        indexed_apps: guard.apps.len() as u32,
        indexed_volumes,
        recovery_revision: if guard.mode == "service" {
            guard.service_recovery_revision
        } else {
            VolumeIndex::recovery_revision(&guard.volumes)
        },
        resyncing_volumes: if guard.mode == "service" {
            guard.service_resyncing_volumes.clone()
        } else {
            VolumeIndex::resyncing_roots(&guard.volumes)
        },
        folder_size_index: if !FOLDER_SIZES.load(Ordering::Acquire) {
            None
        } else if guard.mode == "service" {
            guard.service_size_index.as_deref().cloned()
        } else if guard.mode == "ntfs-mft" {
            Some(crate::mft::size_index_status(&guard.volumes))
        } else {
            None
        },
        scan_ms: guard.scan_ms,
        usn_watching: guard.usn_watching,
        error: guard.error.clone(),
    }
}

/// Starts or restarts background indexing:
/// 1. Prefers the live `VeloFilesIndexService` Named Pipe (zero-UAC full-disk NTFS MFT + USN).
/// 2. Else uses in-process NTFS MFT if elevated as Administrator.
/// 3. Else uses graceful non-elevated user-folder fallback.
pub fn start_index(include_drives: Vec<String>) -> IndexStatus {
    let eng = engine();
    start_generation(eng, include_drives, None);
    snapshot(eng, false, false)
}

fn start_generation(eng: &'static SearchEngine, include_drives: Vec<String>, retry: Option<u64>) {
    let (epoch, was_service, force) = {
        let mut guard = eng.inner.write().unwrap_or_else(|e| e.into_inner());
        if let Some(expected) = retry
            && (eng.generation.load(Ordering::Acquire) != expected || !guard.reconnecting)
        {
            return;
        }
        let epoch = eng.generation.fetch_add(1, Ordering::AcqRel) + 1;
        let prev = guard.mode == "service";
        guard.volumes.retain(|v| !v.is_resyncing());
        guard.service_resyncing_volumes = None;
        guard.service_recovery_revision = None;
        guard.reconnecting = false;
        guard.state = "indexing".to_owned();
        guard.error = None;
        guard.usn_watching = false;
        (epoch, prev, retry.is_none() && guard.mode == "ntfs-mft")
    };

    // One monitor per active generation, including when the service is temporarily offline
    // and a local fallback is serving searches.
    #[cfg(windows)]
    {
        let drives = include_drives.clone();
        let _ = std::thread::Builder::new()
            .name("velofiles-service-heartbeat".to_owned())
            .spawn(move || run_service_heartbeat_loop(eng, epoch, drives));
    }

    let inner = Arc::clone(&eng.inner);
    let generation = Arc::clone(&eng.generation);
    let boot = eng.boot;
    let last_usn_poll_ms = Arc::clone(&eng.last_usn_poll_ms);
    let usn_sync_lock = Arc::clone(&eng.usn_sync_lock);

    let _ = std::thread::Builder::new()
        .name("nsh-quick-search-indexer".to_owned())
        .spawn(move || {
            let started = Instant::now();

            // 1. Populate tiny static virtual Windows system tools (~16 entries, zero disk I/O).
            let search = SEARCH.load(Ordering::Acquire);
            let apps = if search {
                apps::scan_applications()
            } else {
                Vec::new()
            };
            if generation.load(Ordering::Acquire) != epoch {
                return;
            }
            {
                let mut guard = inner.write().unwrap_or_else(|e| e.into_inner());
                if generation.load(Ordering::Acquire) != epoch {
                    return;
                }
                guard.apps = apps;
            }

            // 2. If VeloFilesIndexService is online, attach directly (or trigger service rebuild when requested).
            if FOLDER_SIZES.load(Ordering::Acquire) {
                if was_service {
                    let _ = service_ipc::send_request(&PipeRequest::ResetSizes);
                } else if force {
                    #[cfg(windows)]
                    {
                        let mut state = inner.write().unwrap_or_else(|e| e.into_inner());
                        if generation.load(Ordering::Acquire) != epoch {
                            return;
                        }
                        for vol in &mut state.volumes {
                            vol.release_sizes();
                        }
                        let _ = crate::index_cache::reset_size_cache();
                    }
                }
            }
            if was_service && search {
                let _ = service_ipc::send_request(&PipeRequest::Rebuild {
                    folder_sizes: FOLDER_SIZES.load(Ordering::Acquire),
                    include_drives: include_drives.clone(),
                });
            }
            if probe_and_sync_service(eng, epoch) || generation.load(Ordering::Acquire) != epoch {
                return;
            }

            // 3. Otherwise build local file index via NTFS MFT + ReFS/fixed drives (if elevated) or user-folder fallback.
            let elevated = elevation::is_elevated();
            #[cfg(windows)]
            let mut watch_paths = Vec::new();
            let (mode, volumes, err_msg, watch_usn) = if !search {
                #[cfg(windows)]
                let vols = if elevated {
                    crate::search_snapshot::size_volumes(&ntfs::list_fixed_drives(&include_drives))
                } else {
                    Vec::new()
                };
                #[cfg(not(windows))]
                let vols: Vec<VolumeIndex> = Vec::new();
                let available = !vols.is_empty();
                (
                    if available { "ntfs-mft" } else { "fallback" }.to_owned(),
                    vols,
                    None,
                    available,
                )
            } else if elevated {
                let fixed_drives = ntfs::list_fixed_drives(&include_drives);
                if fixed_drives.is_empty() {
                    let fb = fallback::scan_user_folders();
                    (
                        "fallback".to_owned(),
                        fb,
                        Some("No local fixed drives found; using user folder index.".to_owned()),
                        false,
                    )
                } else {
                    #[cfg(windows)]
                    watch_paths.extend(
                        fixed_drives
                            .iter()
                            .filter(|d| !d.is_ntfs)
                            .map(|d| d.root.clone()),
                    );
                    let results = ntfs::load_volumes(
                        &fixed_drives,
                        false, // Wait for a request for this drive before building sizes.
                        force,
                        &|| generation.load(Ordering::Acquire) == epoch,
                    );

                    let mut vols = Vec::new();
                    let mut errs = Vec::new();
                    for res in results {
                        match res {
                            Ok(v) => vols.push(v),
                            Err(e) => errs.push(e),
                        }
                    }

                    if vols.is_empty() {
                        let fb = fallback::scan_user_folders();
                        ("fallback".to_owned(), fb, Some(errs.join("; ")), false)
                    } else {
                        let has_usn = vols.iter().any(|v| v.journal_id != 0 || v.is_resyncing());
                        let err = if errs.is_empty() {
                            None
                        } else {
                            Some(errs.join("; "))
                        };
                        ("ntfs-mft".to_owned(), vols, err, has_usn)
                    }
                }
            } else {
                let fb = fallback::scan_user_folders();
                ("fallback".to_owned(), fb, None, false)
            };

            if generation.load(Ordering::Acquire) != epoch {
                return;
            }

            let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
            {
                let mut guard = inner.write().unwrap_or_else(|e| e.into_inner());
                // A reconnect during a slow local scan wins over its stale result.
                if generation.load(Ordering::Acquire) != epoch || guard.mode == "service" {
                    return;
                }
                guard.reconnecting = false;
                guard.volumes = volumes;
                if !FOLDER_SIZES.load(Ordering::Acquire) {
                    for v in &mut guard.volumes {
                        v.release_sizes();
                    }
                }
                guard.mode = mode;
                guard.state = "ready".to_owned();
                guard.scan_ms = (elapsed_ms * 10.0).round() / 10.0;
                guard.usn_watching = watch_usn;
                guard.error = err_msg;
            }

            #[cfg(windows)]
            for root in watch_paths {
                let gen_id = Arc::clone(&generation);
                crate::path_changes::spawn_path_watcher(
                    root,
                    Arc::clone(&inner),
                    move |c| gen_id.load(Ordering::Acquire) == epoch && c.mode == "ntfs-mft",
                    |c| &mut c.volumes,
                );
            }

            // 3. Start lightweight USN Journal incremental sync loop if NTFS MFT is active.
            if watch_usn && search {
                last_usn_poll_ms.store(boot.elapsed().as_millis() as u64, Ordering::Release);
                run_usn_watcher_loop(
                    inner,
                    generation,
                    epoch,
                    boot,
                    last_usn_poll_ms,
                    usn_sync_lock,
                );
            }
        });
}

/// Stops indexing / USN watcher and releases in-memory index buffers.
pub fn stop_index() {
    let connected = engine()
        .inner
        .read()
        .unwrap_or_else(|e| e.into_inner())
        .mode
        == "service";
    reset_index();
    #[cfg(windows)]
    if connected {
        let eng = engine();
        let epoch = eng.generation.load(Ordering::Acquire);
        let _ = std::thread::Builder::new()
            .name("index-session-close".into())
            .spawn(move || {
                let _probe = eng.probe_lock.lock().unwrap_or_else(|e| e.into_inner());
                if eng.generation.load(Ordering::Acquire) == epoch
                    && eng.inner.read().unwrap_or_else(|e| e.into_inner()).state == "idle"
                {
                    let _ = service_ipc::send_request(&PipeRequest::Session {
                        search: false,
                        folder_sizes: false,
                        idle: true,
                    });
                }
            });
    }
    #[cfg(not(windows))]
    let _ = connected;
}
fn reset_index() {
    let eng = engine();
    let mut guard = eng.inner.write().unwrap_or_else(|e| e.into_inner());
    eng.generation.fetch_add(1, Ordering::AcqRel);
    guard.reconnecting = false;
    guard.service_indexed_files = 0;
    guard.service_volumes.clear();
    guard.service_resyncing_volumes = None;
    guard.service_recovery_revision = None;
    guard.service_size_index = None;
    guard.state = "idle".to_owned();
    guard.mode = "idle".to_owned();
    guard.volumes.clear();
    guard.apps.clear();
    guard.service_version = None;
    guard.service_build = None;
    guard.service_warming = false;
    guard.needs_compatibility_update = false;
    guard.scan_ms = 0.0;
    guard.usn_watching = false;
    guard.error = None;
}

/// Increments the MRU usage counter for a launched app or opened file.
pub fn record_usage(path: &str) {
    let key = path.trim().to_lowercase();
    if key.is_empty() {
        return;
    }
    let eng = engine();
    let mut guard = eng.inner.write().unwrap_or_else(|e| e.into_inner());
    let entry = guard.mru.entry(key).or_insert(0);
    *entry = entry.saturating_add(1);
}

/// Hydrates MRU frequency counts loaded from persistent storage.
pub fn hydrate_mru(entries: Vec<MruEntry>) {
    let eng = engine();
    let mut guard = eng.inner.write().unwrap_or_else(|e| e.into_inner());
    for e in entries {
        let key = e.path.trim().to_lowercase();
        if !key.is_empty() && e.count > 0 {
            let slot = guard.mru.entry(key).or_insert(0);
            *slot = (*slot).max(e.count);
        }
    }
}

#[cfg(windows)]
fn run_service_heartbeat_loop(eng: &'static SearchEngine, epoch: u64, drives: Vec<String>) {
    let mut failures = 0;
    loop {
        std::thread::sleep(Duration::from_secs(if failures == 0 { 6 } else { 1 }));
        if eng.generation.load(Ordering::Acquire) != epoch {
            return;
        }
        let (connected, reconnecting) = {
            let guard = eng.inner.read().unwrap_or_else(|e| e.into_inner());
            (guard.mode == "service", guard.reconnecting)
        };
        if !connected && !reconnecting && !service_ipc::is_service_installed() {
            continue;
        }
        if probe_and_sync_service(eng, epoch) {
            failures = 0;
        } else if connected || reconnecting {
            failures += 1;
            if failures >= 3 {
                // The replacement may be down for longer. Build the usual local fallback
                // without sending a Rebuild to a service that just came back.
                start_generation(eng, drives.clone(), Some(epoch));
                failures = 0;
            }
        }
    }
}

fn run_usn_watcher_loop(
    inner: Arc<RwLock<EngineState>>,
    generation: Arc<AtomicU64>,
    my_gen: u64,
    boot: Instant,
    last_usn_poll_ms: Arc<AtomicU64>,
    usn_sync_lock: Arc<std::sync::Mutex<()>>,
) {
    loop {
        std::thread::sleep(Duration::from_millis(1500));
        if generation.load(Ordering::Acquire) != my_gen {
            break;
        }
        if UI_IDLE.load(Ordering::Acquire) {
            continue;
        }
        let _sync_guard = usn_sync_lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut guard = inner.write().unwrap_or_else(|e| e.into_inner());
        if generation.load(Ordering::Acquire) != my_gen || guard.mode != "ntfs-mft" {
            break;
        }
        for vol in &mut guard.volumes {
            if vol.journal_id != 0 || vol.is_resyncing() {
                let _ = ntfs::poll_usn_updates(vol);
            }
        }
        last_usn_poll_ms.store(boot.elapsed().as_millis() as u64, Ordering::Release);
    }
}

fn sync_local_usn_if_stale(eng: &SearchEngine, min_interval_ms: u64) {
    let now = eng.boot.elapsed().as_millis() as u64;
    if now.saturating_sub(eng.last_usn_poll_ms.load(Ordering::Acquire)) < min_interval_ms {
        return;
    }
    let _sync_guard = eng.usn_sync_lock.lock().unwrap_or_else(|e| e.into_inner());
    let now_after = eng.boot.elapsed().as_millis() as u64;
    if now_after.saturating_sub(eng.last_usn_poll_ms.load(Ordering::Acquire)) < min_interval_ms {
        return;
    }
    let mut guard = eng.inner.write().unwrap_or_else(|e| e.into_inner());
    if SEARCH.load(Ordering::Acquire) && guard.mode == "ntfs-mft" && guard.usn_watching {
        for vol in &mut guard.volumes {
            if vol.journal_id != 0 || vol.is_resyncing() {
                let _ = ntfs::poll_usn_updates(vol);
            }
        }
        eng.last_usn_poll_ms
            .store(eng.boot.elapsed().as_millis() as u64, Ordering::Release);
    }
}

/// Each UI request has a separate ticket. Reserving it synchronously makes cancellation
/// effective even when the blocking executor has not started the query yet.
fn requests() -> &'static std::sync::Mutex<HashMap<u32, Arc<AtomicBool>>> {
    static REQUESTS: OnceLock<std::sync::Mutex<HashMap<u32, Arc<AtomicBool>>>> = OnceLock::new();
    REQUESTS.get_or_init(Default::default)
}

pub fn begin_search() -> u32 {
    static NEXT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(1);
    let mut active = requests().lock().unwrap_or_else(|e| e.into_inner());
    loop {
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        if id != 0 && !active.contains_key(&id) {
            active.insert(id, Arc::new(AtomicBool::new(false)));
            return id;
        }
    }
}

pub fn cancel_search(id: u32) {
    if let Some(flag) = requests()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&id)
    {
        flag.store(true, Ordering::Release);
    }
}

pub fn request_flag(id: u32) -> Arc<AtomicBool> {
    requests()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&id)
        .cloned()
        .unwrap_or_else(|| Arc::new(AtomicBool::new(true)))
}

pub fn search(query: &str, ui_scope: &str, current_dir: &str, limit: u32) -> SearchResponse {
    let mut response =
        search_cancellable(query, ui_scope, current_dir, limit, Instant::now(), &|| {
            false
        });
    response.elapsed_ms = (response.elapsed_ms * 100.0).round() / 100.0;
    response
}

pub fn search_cancellable(
    query: &str,
    ui_scope: &str,
    current_dir: &str,
    limit: u32,
    submitted: Instant,
    cancelled: &(dyn Fn() -> bool + Sync),
) -> SearchResponse {
    if !SEARCH.load(Ordering::Acquire) || cancelled() {
        return SearchResponse::default();
    }
    let mut queue_ms = submitted.elapsed().as_secs_f64() * 1000.0;
    let limit = (limit as usize).clamp(1, 200);
    let parsed = parse_query(query, ui_scope);

    let eng = engine();
    let mut hits: Vec<SearchHit> = Vec::with_capacity(limit * 2);

    // 1. Search Applications locally when scope allows Apps and no file-extension filter is active.
    let include_apps =
        matches!(parsed.scope, QueryScope::All | QueryScope::Apps) && parsed.ext_filters.is_empty();
    if include_apps {
        let guard = eng.inner.read().unwrap_or_else(|e| e.into_inner());
        search_apps(
            &guard.apps,
            &guard.mru,
            &parsed,
            limit,
            &mut hits,
            cancelled,
        );
    }

    // 2. Search Indexed Files & Folders (either via VeloFilesIndexService Named Pipe or in-process volumes).
    let include_files = matches!(
        parsed.scope,
        QueryScope::All | QueryScope::Files | QueryScope::CurrentFolder
    );
    let want_files_now = include_files
        && (!parsed.tokens.is_empty()
            || !parsed.ext_filters.is_empty()
            || matches!(parsed.scope, QueryScope::CurrentFolder));

    let (use_service, mut total_indexed) = {
        let guard = eng.inner.read().unwrap_or_else(|e| e.into_inner());
        if guard.mode == "service" {
            (true, guard.service_indexed_files)
        } else {
            (false, guard.volumes.iter().map(|v| v.live_count).sum())
        }
    };

    if want_files_now && !cancelled() {
        if use_service {
            match service_ipc::send_cancellable(
                &PipeRequest::Search {
                    query: query.to_owned(),
                    scope: ui_scope.to_owned(),
                    current_dir: current_dir.to_owned(),
                    limit: limit as u32,
                },
                cancelled,
            ) {
                Ok(PipeResponse::Search {
                    items,
                    total_indexed: svc_total,
                    queue_ms: waited,
                    ..
                }) => {
                    queue_ms += waited;
                    total_indexed = svc_total;
                    let guard = eng.inner.read().unwrap_or_else(|e| e.into_inner());
                    for h in items {
                        let usage = mru_boost(&guard.mru, &h.path);
                        hits.push(SearchHit {
                            id: h.id,
                            kind: h.kind,
                            name: h.name,
                            path: h.path,
                            parent_dir: h.parent_dir,
                            extension: h.extension,
                            score: h.score + usage,
                        });
                    }
                }
                _ if cancelled() => return SearchResponse::default(),
                _ => {
                    // Service disconnected mid-session; fall back gracefully and report local count accurately.
                    let guard = eng.inner.read().unwrap_or_else(|e| e.into_inner());
                    total_indexed = guard.volumes.iter().map(|v| v.live_count).sum();
                    let (local_hits, waited) = search_volumes_raw(
                        &guard.volumes,
                        &guard.mru,
                        &parsed,
                        current_dir,
                        limit,
                        cancelled,
                    );
                    queue_ms += waited;
                    hits.extend(local_hits);
                }
            }
        } else {
            sync_local_usn_if_stale(eng, 250);
            let guard = eng.inner.read().unwrap_or_else(|e| e.into_inner());
            let (local_hits, waited) = search_volumes_raw(
                &guard.volumes,
                &guard.mru,
                &parsed,
                current_dir,
                limit,
                cancelled,
            );
            queue_ms += waited;
            hits.extend(local_hits);
        }
    }

    if cancelled() {
        return SearchResponse::default();
    }
    let execution_ms = (submitted.elapsed().as_secs_f64() * 1000.0 - queue_ms).max(0.0);
    hits.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| a.name.len().cmp(&b.name.len()))
    });
    hits.truncate(limit);
    let elapsed_ms = submitted.elapsed().as_secs_f64() * 1000.0;
    SearchResponse {
        items: hits,
        elapsed_ms,
        queue_ms,
        execution_ms,
        return_ms: (elapsed_ms - queue_ms - execution_ms).max(0.0),
        total_indexed,
        calc_result: parsed.calc_result,
    }
}

// The service and the local backend each own one process-wide pool. Borrow
// the locked index for the duration of install(), without cloning volume arenas.
#[cfg(not(target_arch = "wasm32"))]
fn search_pool() -> Option<&'static rayon::ThreadPool> {
    static POOL: OnceLock<Option<rayon::ThreadPool>> = OnceLock::new();
    POOL.get_or_init(|| {
        let workers = std::thread::available_parallelism()
            .map(|n| n.get().min(16))
            .unwrap_or(4);
        rayon::ThreadPoolBuilder::new()
            .num_threads(workers)
            .thread_name(|i| format!("quick-search-{i}"))
            .build()
            .ok() // Use the serial scanner if the OS cannot create workers.
    })
    .as_ref()
}

fn mru_boost(mru: &HashMap<String, u32>, path: &str) -> i32 {
    if mru.is_empty() {
        return 0;
    }
    mru_boost_lower(mru, &path.to_lowercase())
}

fn mru_boost_lower(mru: &HashMap<String, u32>, key: &str) -> i32 {
    match mru.get(key) {
        Some(&cnt) if cnt > 0 => (cnt.min(20) as i32) * 35 + 80,
        _ => 0,
    }
}

fn search_apps(
    apps: &[AppRecord],
    mru: &HashMap<String, u32>,
    parsed: &ParsedQuery,
    limit: usize,
    out: &mut Vec<SearchHit>,
    cancelled: &dyn Fn() -> bool,
) {
    let mut matched: Vec<SearchHit> = Vec::with_capacity(limit);

    for (i, app) in apps.iter().enumerate() {
        if i % 128 == 0 && cancelled() {
            return;
        }
        let base_score = if parsed.tokens.is_empty() {
            // Empty query: show top MRU + high-priority apps.
            200 + app.priority
        } else {
            let Some(s) = score_candidate(
                &app.name,
                &app.keywords_lower,
                app.pinyin_init.as_deref(),
                app.pinyin_all.as_deref(),
                &parsed.tokens,
            ) else {
                continue;
            };
            // Built-in virtual system utilities (ms-settings:, wt.exe, calc.exe) sit cleanly
            // alongside real Start Menu shortcuts and portable executables.
            s + app.priority + 380
        };

        let score = base_score + mru_boost(mru, &app.path);
        matched.push(SearchHit {
            id: format!("app:{}", app.path),
            kind: "app".to_owned(),
            name: app.name.to_string(),
            path: app.path.to_string(),
            parent_dir: app.subtitle.to_string(),
            extension: app.extension.to_string(),
            score,
        });
    }

    matched.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| a.name.cmp(&b.name)));
    matched.truncate(limit);
    out.extend(matched);
}

fn normalize_dir_prefix(dir: &str) -> Option<String> {
    let trimmed = dir.trim();
    if trimmed.is_empty() || trimmed.starts_with("home://") {
        return None;
    }
    let mut lower = trimmed.to_lowercase();
    if lower.contains('/') {
        lower = lower.replace('/', "\\");
    }
    if !lower.ends_with('\\') {
        lower.push('\\');
    }
    Some(lower)
}

/// Returns the matching entries and time spent waiting for a search worker.
pub fn search_volumes_raw(
    volumes: &[VolumeIndex],
    mru: &HashMap<String, u32>,
    parsed: &ParsedQuery,
    current_dir: &str,
    limit: usize,
    cancelled: &(dyn Fn() -> bool + Sync),
) -> (Vec<SearchHit>, f64) {
    if limit == 0 || cancelled() {
        return (Vec::new(), 0.0);
    }
    let dir_filter = if matches!(parsed.scope, QueryScope::CurrentFolder) {
        normalize_dir_prefix(current_dir)
    } else {
        None
    };
    let dir_filter_lower = dir_filter.as_deref();
    const CHUNK_SIZE: usize = 131_072;
    let per_chunk_cap = (limit * 2).max(48);

    let mut tasks: Vec<(&VolumeIndex, usize, usize)> = Vec::new();
    for vol in volumes {
        if let Some(dir_pref) = dir_filter_lower
            && !dir_pref.starts_with(&vol.root_lower_prefix)
            && !vol.root_lower_prefix.starts_with(dir_pref)
        {
            continue;
        }
        let len = vol.entries.len();
        if len == 0 {
            continue;
        }
        let mut start = 0usize;
        while start < len {
            let end = (start + CHUNK_SIZE).min(len);
            tasks.push((vol, start, end));
            start = end;
        }
    }

    if tasks.is_empty() || cancelled() {
        return (Vec::new(), 0.0);
    }
    let scan = |&(vol, start, end): &(&VolumeIndex, usize, usize)| {
        scan_volume_slice(
            vol,
            start,
            end,
            mru,
            parsed,
            dir_filter_lower,
            per_chunk_cap,
            cancelled,
        )
    };
    let serial = || (tasks.iter().map(scan).collect::<Vec<_>>(), 0.0);
    #[cfg(not(target_arch = "wasm32"))]
    let (batches, queue_ms) = if let Some(pool) = search_pool() {
        use rayon::prelude::*;
        let queued = Instant::now();
        pool.install(|| {
            let waited = queued.elapsed().as_secs_f64() * 1000.0;
            if cancelled() {
                return (Vec::new(), waited);
            }
            (tasks.par_iter().map(scan).collect::<Vec<_>>(), waited)
        })
    } else {
        serial()
    };
    #[cfg(target_arch = "wasm32")]
    let (batches, queue_ms) = serial();

    if cancelled() {
        return (Vec::new(), queue_ms);
    }
    let mut hits: Vec<_> = batches.into_iter().flatten().collect();
    hits.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| a.name.len().cmp(&b.name.len()))
    });
    hits.truncate(limit);
    (hits, queue_ms)
}

fn scan_volume_slice(
    vol: &VolumeIndex,
    start: usize,
    end: usize,
    mru: &HashMap<String, u32>,
    parsed: &ParsedQuery,
    dir_filter_lower: Option<&str>,
    cap: usize,
    cancelled: &(dyn Fn() -> bool + Sync),
) -> Vec<SearchHit> {
    let only_files = matches!(parsed.scope, QueryScope::Files);

    // Filename-only queries retain the inexpensive shortlist. A path or folder
    // constraint must be verified before the heap can discard another candidate.
    let constrained = parsed.path_mode || dir_filter_lower.is_some();
    let candidate_cap = if constrained { cap } else { cap * 3 };
    let mut heap = BinaryHeap::with_capacity(candidate_cap.min(384) + 1);
    let mut parents = HashMap::new();
    let mut lower = String::new();
    let path_tokens: Vec<_> = if parsed.path_mode {
        parsed.tokens.iter().map(|t| t.replace('/', "\\")).collect()
    } else {
        Vec::new()
    };
    let leaf = path_tokens
        .last()
        .and_then(|t| t.rsplit('\\').next())
        .unwrap_or("");

    for (offset, rec) in vol.entries[start..end].iter().enumerate() {
        // Check at every shard boundary and during long-running chunks.
        if offset % 8192 == 0 && cancelled() {
            return Vec::new();
        }
        let idx = start + offset;
        let is_dir = rec.is_dir();
        if rec.is_deleted() || (only_files && is_dir) {
            continue;
        }
        let name = vol.record_name(rec);
        let ext = ext_from_name(name, is_dir);
        if !matches_ext_filter(ext, &parsed.ext_filters) {
            continue;
        }
        let mut score = if parsed.path_mode {
            if !leaf.is_empty() && find_ci(name, leaf).is_none() {
                continue;
            }
            500
        } else {
            let pinyin = vol.record_pinyin(idx, rec);
            let Some(s) = score_candidate(name, "", pinyin, None, &parsed.tokens) else {
                continue;
            };
            s + VolumeIndex::phase1_entry_adjustment(name, ext, is_dir)
        };

        if constrained {
            // Cache normalized parent paths (including misses) within a shard.
            // Bound the cache even for queries matching every entry on a volume.
            if parents.len() >= 1024 {
                parents.clear();
            }
            let parent = parents.entry(rec.parent_frn()).or_insert_with(|| {
                let parent = vol.resolve_parent(rec)?;
                let prefix = normalize_dir_prefix(&parent)?;
                if dir_filter_lower.is_some_and(|dir| !prefix.starts_with(dir)) {
                    return None;
                }
                Some(prefix)
            });
            let Some(parent) = parent.as_deref() else {
                continue;
            };
            lower.clear();
            lower.push_str(parent);
            if name.is_ascii() {
                for b in name.bytes() {
                    lower.push(b.to_ascii_lowercase() as char);
                }
            } else {
                lower.push_str(&name.to_lowercase());
            }
            if parsed.path_mode {
                if !path_tokens
                    .iter()
                    .all(|token| lower.contains(token.as_str()))
                {
                    continue;
                }
                // A full path outranks a component-aligned suffix, which in turn
                // outranks a partial filename or a match in the middle of a component.
                if let [token] = path_tokens.as_slice() {
                    if lower == *token {
                        score += 5000;
                    } else if lower
                        .strip_suffix(token.as_str())
                        .is_some_and(|p| token.starts_with('\\') || p.ends_with('\\'))
                    {
                        score += 2500;
                    }
                }
            }
            score += VolumeIndex::path_rank_adjustment_lower(&lower) + mru_boost_lower(mru, &lower);
        }

        let key = (score, Reverse(name.len()), Reverse(idx));
        if heap.len() < candidate_cap {
            heap.push(Reverse(key));
        } else if let Some(mut worst) = heap.peek_mut()
            && key > worst.0
        {
            *worst = Reverse(key);
        }
    }

    if cancelled() {
        return Vec::new();
    }
    let mut hits = Vec::with_capacity(cap.min(heap.len()));
    for Reverse((score, _, Reverse(idx))) in heap.into_sorted_vec() {
        let rec = &vol.entries[idx];
        let Some((path, parent_dir)) = vol.resolve_paths(rec) else {
            continue;
        };
        let name = vol.record_name(rec);
        let is_dir = rec.is_dir();
        let score = if constrained {
            score
        } else {
            score + VolumeIndex::path_rank_adjustment(&path) + mru_boost(mru, &path)
        };
        hits.push(SearchHit {
            id: path.clone(),
            kind: if is_dir { "folder" } else { "file" }.to_owned(),
            name: name.to_owned(),
            path,
            parent_dir,
            extension: ext_from_name(name, is_dir).to_ascii_lowercase(),
            score,
        });
        if hits.len() >= cap {
            break;
        }
    }
    hits
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::volume::NTFS_ROOT_FRN;

    fn online(version: &str, count: u32) -> Option<PipeResponse> {
        Some(PipeResponse::Status {
            state: "ready".into(),
            indexed_files: count,
            indexed_volumes: vec!["C:".into()],
            scan_ms: 12.0,
            usn_watching: true,
            error: None,
            resyncing_volumes: None,
            recovery_revision: None,
            folder_size_index: None,
            service_version: Some(version.into()),
            service_build: Some(123),
            filtered_search: true,
        })
    }

    #[test]
    fn service_disconnect_is_retryable_and_replaces_stale_counts() {
        let mut state = EngineState {
            state: "indexing".into(),
            ..Default::default()
        };
        assert!(apply_probe(&mut state, online("0.6.1", 100)));
        assert!(!apply_probe(&mut state, None));
        assert!(state.reconnecting);
        assert_eq!(state.state, "indexing");
        assert_eq!(state.service_indexed_files, 0);
        assert_eq!(state.service_version, None);
        assert_eq!(state.service_build, None);
        assert!(!state.usn_watching);
        assert!(!apply_probe(&mut state, None));
        assert!(apply_probe(&mut state, online("1.0.0", 125)));
        assert_eq!(state.mode, "service");
        assert!(!state.reconnecting);
        assert_eq!(state.service_indexed_files, 125);
        assert_eq!(state.service_version.as_deref(), Some("1.0.0"));
        assert_eq!(state.service_build, Some(123));
    }

    #[test]
    fn local_search_survives_legacy_services_and_recovery_until_ready() {
        let mut guard = EngineState {
            state: "ready".into(),
            mode: "fallback".into(),
            ..Default::default()
        };
        guard.volumes.push(VolumeIndex::new("C:".into()));
        for (build, expect_update) in [(None, true), (Some(u32::MAX), false)] {
            let mut reply = online(service_ipc::BUNDLED_SERVICE_VERSION, 10);
            if let Some(PipeResponse::Status {
                filtered_search,
                service_build,
                ..
            }) = &mut reply
            {
                *filtered_search = false;
                *service_build = build;
            }
            assert!(!apply_probe(&mut guard, reply));
            assert_eq!(guard.needs_compatibility_update, expect_update);
            assert_eq!(guard.mode, "fallback");
        }
        for status in ["error", "standby", "indexing"] {
            let mut reply = online("1.0.0", 0);
            if let Some(PipeResponse::Status { state, .. }) = &mut reply {
                *state = status.into();
            }
            assert!(!apply_probe(&mut guard, reply));
            assert_eq!(guard.volumes.len(), 1);
            assert_eq!(guard.mode, "fallback");
            assert_eq!(guard.service_connected(), status == "indexing");
        }
        assert!(!apply_probe(&mut guard, None));
        assert!(!guard.service_connected());
        assert_eq!(guard.service_version, None);
        assert!(apply_probe(&mut guard, online("1.0.0", 10)));
        assert!(guard.service_connected());
        assert!(!guard.needs_compatibility_update);
        assert!(guard.volumes.is_empty());
    }

    #[test]
    fn probes_respect_explicit_stop_and_keep_fallback_until_reconnected() {
        let mut state = EngineState::default();
        assert!(!apply_probe(&mut state, online("1.0.0", 10)));
        assert_eq!(state.state, "idle");
        state.mode = "fallback".into();
        state.state = "ready".into();
        state.volumes.push(VolumeIndex::new("C:".into()));
        assert!(!apply_probe(&mut state, None));
        assert_eq!(state.volumes.len(), 1);
        assert!(!state.reconnecting);
        assert!(apply_probe(&mut state, online("1.0.0", 10)));
        assert!(state.volumes.is_empty());
        assert_eq!(state.mode, "service");
    }

    #[test]
    fn path_and_folder_filters_precede_candidate_truncation() {
        let mut vol = VolumeIndex::new(r"D:\".into());
        for i in 0..2000 {
            vol.upsert_relative_path(&format!(r"Other{i}\src\index.ts"), false);
        }
        vol.upsert_relative_path(r"MyProject999\src\index.ts", false);
        vol.upsert_relative_path(r"Project999\src-old\index.ts", false);
        vol.upsert_relative_path(r"Project999\src\index.ts.bak", false);
        vol.upsert_relative_path(r"Project999\src\index.ts", false);
        vol.upsert_relative_path(r"Project999\src\sub\index.ts", false);
        let mut mru = HashMap::new();
        mru.insert(r"d:\myproject999\src\index.ts".to_owned(), 20);
        let search = |query, scope, dir, limit| {
            search_volumes_raw(
                std::slice::from_ref(&vol),
                &mru,
                &parse_query(query, scope),
                dir,
                limit,
                &|| false,
            )
            .0
        };
        let target = r"D:\Project999\src\index.ts";
        for query in ["project999/SRC/index.ts", target] {
            let hits = search(query, "files", "", 1);
            assert_eq!(hits.len(), 1);
            assert_eq!(hits[0].path, target);
        }
        let hits = search("index.ts ext:ts", "folder", "D:/PROJECT999/src/", 10);
        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0].path, target);
        assert_eq!(hits[1].path, r"D:\Project999\src\sub\index.ts");
        assert!(search("index.ts", "folder", r"E:\Project999", 10).is_empty());
    }

    #[test]
    fn cancelling_a_queued_or_running_request_leaves_other_windows_alone() {
        let first = begin_search();
        let other = begin_search();
        let running = request_flag(first);
        cancel_search(first);
        assert!(running.load(Ordering::Acquire));
        assert!(request_flag(first).load(Ordering::Acquire));
        assert!(!request_flag(other).load(Ordering::Acquire));
        cancel_search(other);
    }

    #[test]
    fn cancelled_scan_drops_partial_hits_within_a_shard() {
        let mut vol = VolumeIndex::new(r"D:\".into());
        for i in 0..20_000 {
            vol.push_bulk(i + 10, NTFS_ROOT_FRN, "index.ts", false);
        }
        vol.finalize_scan();
        let polls = std::sync::atomic::AtomicUsize::new(0);
        let hits = scan_volume_slice(
            &vol,
            0,
            vol.entries.len(),
            &HashMap::new(),
            &parse_query("index", "files"),
            None,
            48,
            &|| polls.fetch_add(1, Ordering::Relaxed) == 1,
        );
        assert!(hits.is_empty());
        assert_eq!(polls.load(Ordering::Relaxed), 2);
    }
}
