//! Standalone DiskTree-style storage analyzer `nshm` crate (`disk-tree`).
//!
//! Performs multi-threaded filesystem traversal, aggregates folder sizes and
//! file-type breakdowns bottom-up, formats stratified Treemap nodes for
//! `nsh/base/plot`, and supports incremental deletion updates.

mod scanner;
mod tree;
mod types;

use nsh_core::prelude::*;

pub use types::{
    CategoryBreakdown, CrowdedFolderItem, DiskBreadcrumb, DiskChildItem, DiskNodeView,
    DiskSearchResult, LargestFileItem, ScanProgress, TreemapItem,
};

/// Exports the `disk-tree` native module to TSX.
#[native_module("disk-tree")]
fn native(registry: &mut Registry) {
    registry.module::<DiskTree>();
}

/// High-speed multi-threaded disk space analyzer.
#[module]
pub struct DiskTree;

#[module]
impl DiskTree {
    /// Returns the host machine's logical CPU thread count.
    pub fn cpu_count() -> u32 {
        scanner::cpu_count()
    }

    /// Starts an asynchronous scan rooted at `root_path` and returns its `scan_id`.
    pub fn start_scan(
        root_path: String,
        include_hidden: bool,
        apparent_size: bool,
        workers: u32,
    ) -> Result<u32, String> {
        scanner::start_scan(root_path, include_hidden, apparent_size, workers)
    }

    /// Cancels an active scan job and frees any cached arena.
    pub fn cancel_scan(scan_id: u32) {
        scanner::cancel_scan(scan_id)
    }

    /// Releases and frees a scan job completely from memory.
    pub fn release_scan(scan_id: u32) {
        scanner::release_scan(scan_id)
    }

    /// Cancels and releases all scan jobs.
    pub fn cancel_all() {
        scanner::cancel_all()
    }

    /// Evicts finished scan arenas that have remained idle for at least `max_idle_secs` seconds.
    pub fn prune_idle_scans(max_idle_secs: u64) -> u32 {
        scanner::prune_idle_scans(max_idle_secs)
    }

    /// Returns live or final scan progress and totals for `scan_id`.
    pub fn poll_status(scan_id: u32) -> ScanProgress {
        scanner::poll_status(scan_id)
    }

    /// Returns breadcrumbs, ranked direct children, `<Treemap>` nodes, category stats,
    /// and largest individual files for `node_path` within `scan_id`.
    pub fn inspect_node(
        scan_id: u32,
        node_path: String,
        max_children: u32,
        treemap_depth: u32,
        treemap_limit: u32,
        metric: String,
        sort_by: String,
    ) -> Result<DiskNodeView, String> {
        scanner::inspect_node(
            scan_id,
            node_path,
            max_children,
            treemap_depth,
            treemap_limit,
            metric,
            sort_by,
        )
    }

    /// Searches matching files under `node_path` within `scan_id` filtered by `query` and/or `category`.
    pub fn search_files(
        scan_id: u32,
        node_path: String,
        query: String,
        category: String,
        limit: u32,
    ) -> Result<DiskSearchResult, String> {
        scanner::search_files(scan_id, node_path, query, category, limit)
    }

    /// Removes `target_path` from the in-memory tree after deletion and updates ancestor totals.
    pub fn remove_path(scan_id: u32, target_path: String) -> bool {
        scanner::remove_path(scan_id, target_path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tree::DiskArena;
    use crate::types::TreemapItem;
    use std::fs;
    use std::time::{Duration, SystemTime, UNIX_EPOCH};

    fn assert_valid_treemap_hierarchy(items: &[TreemapItem]) {
        let mut ids = std::collections::HashSet::with_capacity(items.len());
        for item in items {
            assert!(!item.id.is_empty(), "treemap item id must not be empty");
            assert!(
                ids.insert(item.id.as_str()),
                "duplicate treemap item id: {}",
                item.id
            );
        }
        for (idx, item) in items.iter().enumerate() {
            if !item.parent.is_empty() {
                assert_ne!(
                    item.parent, item.id,
                    "treemap row {idx} cannot be its own parent"
                );
                assert!(
                    ids.contains(item.parent.as_str()),
                    "treemap row {idx} parent {:?} is not any row's id",
                    item.parent
                );
            }
        }
    }

    fn make_temp_tree() -> std::path::PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("velofiles_disktree_test_{nanos}"));
        let media = root.join("media");
        let src = root.join("src");
        let sub = src.join("sub");
        let empty_dir = root.join("empty_dir");
        fs::create_dir_all(&media).unwrap();
        fs::create_dir_all(&sub).unwrap();
        fs::create_dir_all(&empty_dir).unwrap();

        fs::write(media.join("clip.mp4"), vec![b'x'; 2048]).unwrap();
        fs::write(src.join("main.rs"), vec![b'a'; 600]).unwrap();
        fs::write(sub.join("deep.txt"), vec![b'b'; 300]).unwrap();
        root
    }

    #[test]
    fn scans_aggregates_drills_and_updates_on_delete() {
        let root = make_temp_tree();
        let root_str = root.to_string_lossy().into_owned();
        let scan_id = DiskTree::start_scan(root_str.clone(), true, true, 2).unwrap();

        let mut done = false;
        for _ in 0..80 {
            let p = DiskTree::poll_status(scan_id);
            if p.state == "done" {
                done = true;
                break;
            }
            assert_ne!(p.state, "error", "unexpected scan error: {:?}", p.error);
            std::thread::sleep(Duration::from_millis(25));
        }
        assert!(done, "expected scan to complete");

        let view = DiskTree::inspect_node(
            scan_id,
            root_str.clone(),
            100,
            2,
            120,
            "size".to_owned(),
            "metric".to_owned(),
        )
        .unwrap();
        assert_eq!(view.total_bytes, 2948.0);
        assert_eq!(view.file_count, 3.0);
        assert_eq!(view.dir_count, 4.0);
        assert_eq!(view.children.len(), 3);
        assert_eq!(view.children[0].name, "media");
        assert_eq!(view.children[0].size, 2048.0);
        assert_eq!(view.children[1].name, "src");
        assert_eq!(view.children[1].size, 900.0);
        assert_eq!(view.children[2].name, "empty_dir");
        assert_eq!(view.children[2].size, 0.0);

        // Largest file & categories
        assert_eq!(view.largest_files[0].name, "clip.mp4");
        assert_eq!(view.largest_files[0].size, 2048.0);
        let cat_sum: f64 = view.categories.iter().map(|c| c.bytes).sum();
        assert_eq!(cat_sum, 2948.0);

        // Treemap non-leaf-group leaf sum matches non-zero root total bytes
        let group_ids: std::collections::HashSet<&str> = view
            .treemap_nodes
            .iter()
            .filter(|t| !t.parent.is_empty())
            .map(|t| t.parent.as_str())
            .collect();
        let leaf_sum: f64 = view
            .treemap_nodes
            .iter()
            .filter(|t| !group_ids.contains(t.id.as_str()))
            .map(|t| t.value)
            .sum();
        assert_eq!(leaf_sum, 2948.0);

        // Drill into `src` subfolder -> verify breadcrumbs
        let src_path = root.join("src").to_string_lossy().into_owned();
        let src_view = DiskTree::inspect_node(
            scan_id,
            src_path,
            100,
            2,
            120,
            "size".to_owned(),
            "metric".to_owned(),
        )
        .unwrap();
        assert_eq!(src_view.breadcrumbs.len(), 2);
        assert_eq!(src_view.total_bytes, 900.0);

        // Remove `media/clip.mp4` incrementally and re-check totals
        let clip_path = root.join("media").join("clip.mp4").to_string_lossy().into_owned();
        assert!(DiskTree::remove_path(scan_id, clip_path));
        let updated = DiskTree::inspect_node(
            scan_id,
            root_str,
            100,
            2,
            120,
            "size".to_owned(),
            "metric".to_owned(),
        )
        .unwrap();
        assert_eq!(updated.total_bytes, 900.0);
        assert_eq!(updated.file_count, 2.0);
        assert!(updated.crowded_folders.iter().all(|f| f.name != "media"));

        DiskTree::release_scan(scan_id);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn large_tree_inspect_and_delete_stay_exact_and_fast() {
        let mut arena = DiskArena::new("Z:\\large_root");
        let mut top_dir = 0usize;
        let mut other_dir = 0usize;
        for d in 0..500usize {
            let dir_name = format!("dir_{d:03}");
            let dir_id = arena.add_node(0, &dir_name, true, 0, "folder", 1_700_000_000);
            if d == 10 {
                top_dir = dir_id;
            } else if d == 20 {
                other_dir = dir_id;
            }
            let sub_id = arena.add_node(
                dir_id,
                "nested",
                true,
                0,
                "folder",
                1_700_000_000,
            );
            for f in 0..50u64 {
                let file_name = format!("f_{f:02}.ts");
                let size = 100 + f;
                arena.add_node(sub_id, &file_name, false, size, "code", 1_700_000_000 + f);
            }
        }
        // Add prominent large files inside two separate subtrees and reorder test.
        let huge_path = "Z:\\large_root\\dir_010\\huge.mp4".to_owned();
        arena.add_node(top_dir, "huge.mp4", false, 1_000_000, "media", 1_700_001_000);
        arena.add_node(
            other_dir,
            "second.zip",
            false,
            500_000,
            "archive",
            1_700_000_500,
        );
        arena.finalize();

        let started = std::time::Instant::now();
        let root_view = arena
            .inspect_node(1, "Z:\\large_root", 150, 2, 120, "size", "metric")
            .unwrap();
        let drill_view = arena
            .inspect_node(1, "Z:\\large_root\\dir_010", 150, 2, 120, "size", "metric")
            .unwrap();
        let inspect_elapsed = started.elapsed();

        assert!(
            inspect_elapsed < Duration::from_millis(50),
            "expected large-tree inspection to finish under 50ms, took {inspect_elapsed:?}"
        );
        assert_eq!(root_view.total_children_count, 500);
        assert_eq!(root_view.children.len(), 150);
        assert_eq!(root_view.children[0].name, "dir_010");
        assert_eq!(root_view.children[1].name, "dir_020");
        assert_eq!(root_view.largest_files.len(), 25);
        assert_eq!(root_view.largest_files[0].name, "huge.mp4");
        assert_eq!(root_view.largest_files[1].name, "second.zip");
        assert_eq!(drill_view.largest_files[0].name, "huge.mp4");
        assert!(root_view.categories.iter().any(|c| c.category == "media" && c.bytes == 1_000_000.0));

        // Only significant folders (>= 6%) expand as parent groups; tiny siblings stay flat leaves.
        assert_valid_treemap_hierarchy(&root_view.treemap_nodes);
        assert_valid_treemap_hierarchy(&drill_view.treemap_nodes);
        let group_ids: std::collections::HashSet<&str> = root_view
            .treemap_nodes
            .iter()
            .filter(|t| !t.parent.is_empty())
            .map(|t| t.parent.as_str())
            .collect();
        let expected_groups: std::collections::HashSet<&str> = [
            "Z:\\large_root\\dir_010",
            "Z:\\large_root\\dir_020",
        ]
        .into_iter()
        .collect();
        assert_eq!(group_ids, expected_groups);
        let treemap_leaf_sum: f64 = root_view
            .treemap_nodes
            .iter()
            .filter(|t| !group_ids.contains(t.id.as_str()))
            .map(|t| t.value)
            .sum();
        assert_eq!(treemap_leaf_sum, root_view.total_bytes);

        assert!(arena.remove_path(&huge_path));
        let after_delete = arena
            .inspect_node(1, "Z:\\large_root", 150, 2, 120, "size", "metric")
            .unwrap();
        assert_eq!(after_delete.children[0].name, "dir_020");
        assert_eq!(after_delete.largest_files[0].name, "second.zip");
        assert!(!after_delete.categories.iter().any(|c| c.category == "media"));

        // Verify age sorting ("oldest" puts non-zero oldest first & 0 timestamps last; "newest" reverses).
        let mut sort_arena = DiskArena::new("Z:\\sort_root");
        let unknown_dir = sort_arena.add_node(0, "dir_unknown", true, 0, "folder", 0);
        let oldest_dir = sort_arena.add_node(0, "dir_oldest", true, 0, "folder", 0);
        let newest_dir = sort_arena.add_node(0, "dir_newest", true, 0, "folder", 0);
        let _ = unknown_dir;
        sort_arena.add_node(oldest_dir, "old.bin", false, 64, "other", 1_400_000_000);
        sort_arena.add_node(newest_dir, "new.bin", false, 128, "other", 1_800_000_000);
        sort_arena.finalize();

        let oldest_view = sort_arena
            .inspect_node(2, "Z:\\sort_root", 50, 2, 120, "size", "oldest")
            .unwrap();
        let oldest_names: Vec<&str> = oldest_view.children.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(oldest_names, vec!["dir_oldest", "dir_newest", "dir_unknown"]);

        let newest_view = sort_arena
            .inspect_node(2, "Z:\\sort_root", 50, 2, 120, "size", "newest")
            .unwrap();
        let newest_names: Vec<&str> = newest_view.children.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(newest_names, vec!["dir_newest", "dir_oldest", "dir_unknown"]);
    }

    #[test]
    fn respects_hidden_apparent_size_files_metric_and_depth_3() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("velofiles_dt_opts_{nanos}"));
        let many_dir = root.join("many_small").join("sub").join("deep");
        let big_dir = root.join("single_big");
        let hidden_dir = root.join(".hidden_cfg");
        fs::create_dir_all(&many_dir).unwrap();
        fs::create_dir_all(&big_dir).unwrap();
        fs::create_dir_all(&hidden_dir).unwrap();

        for i in 0..8 {
            fs::write(many_dir.join(format!("s{i}.txt")), vec![b'a'; 100]).unwrap();
        }
        fs::write(big_dir.join("huge.bin"), vec![b'b'; 20_000]).unwrap();
        fs::write(hidden_dir.join("secret.dat"), vec![b'c'; 300]).unwrap();

        let root_str = root.to_string_lossy().into_owned();
        let wait_scan = |id: u32| {
            for _ in 0..100 {
                let p = DiskTree::poll_status(id);
                if p.state == "done" {
                    return;
                }
                assert_ne!(p.state, "error", "unexpected scan error: {:?}", p.error);
                std::thread::sleep(Duration::from_millis(20));
            }
            panic!("scan timed out");
        };

        // 1) Hidden excluded + allocated (cluster) size + Size metric
        let scan_alloc = DiskTree::start_scan(root_str.clone(), false, false, 2).unwrap();
        wait_scan(scan_alloc);
        let alloc_view = DiskTree::inspect_node(
            scan_alloc,
            root_str.clone(),
            100,
            3,
            120,
            "size".to_owned(),
            "metric".to_owned(),
        )
        .unwrap();
        assert_eq!(alloc_view.children.len(), 2);
        assert_eq!(alloc_view.children[0].name, "many_small"); // 8 * 4096 = 32768 > 20480 (5 * 4096)
        assert!(alloc_view.children[0].modified_secs > 0.0);

        // Depth 3 leaf sum preserves exact total bytes
        assert_valid_treemap_hierarchy(&alloc_view.treemap_nodes);
        let groups_d3: std::collections::HashSet<&str> = alloc_view
            .treemap_nodes
            .iter()
            .filter(|t| !t.parent.is_empty())
            .map(|t| t.parent.as_str())
            .collect();
        let sum_d3: f64 = alloc_view
            .treemap_nodes
            .iter()
            .filter(|t| !groups_d3.contains(t.id.as_str()))
            .map(|t| t.value)
            .sum();
        assert_eq!(sum_d3, alloc_view.total_bytes);

        // 2) Hidden included + apparent size + Files metric
        let scan_app = DiskTree::start_scan(root_str.clone(), true, true, 2).unwrap();
        wait_scan(scan_app);
        let app_size = DiskTree::inspect_node(
            scan_app,
            root_str.clone(),
            100,
            2,
            120,
            "size".to_owned(),
            "metric".to_owned(),
        )
        .unwrap();
        assert_eq!(app_size.total_bytes, 20_000.0 + 800.0 + 300.0);
        assert_eq!(app_size.children.len(), 3);
        assert_eq!(app_size.children[0].name, "single_big");
        assert_eq!(app_size.children[2].name, ".hidden_cfg");
        assert_eq!(app_size.children[2].size, 300.0);

        let files_view = DiskTree::inspect_node(
            scan_app,
            root_str,
            100,
            3,
            120,
            "files".to_owned(),
            "metric".to_owned(),
        )
        .unwrap();
        assert_eq!(files_view.children[0].name, "many_small");
        assert_eq!(files_view.children[0].file_count, 8.0);
        assert_eq!(files_view.crowded_folders[0].name, "deep");
        assert_eq!(files_view.crowded_folders[0].direct_files, 8.0);
        assert_valid_treemap_hierarchy(&files_view.treemap_nodes);
        let groups_files: std::collections::HashSet<&str> = files_view
            .treemap_nodes
            .iter()
            .filter(|t| !t.parent.is_empty())
            .map(|t| t.parent.as_str())
            .collect();
        let leaf_file_sum: f64 = files_view
            .treemap_nodes
            .iter()
            .filter(|t| !groups_files.contains(t.id.as_str()))
            .map(|t| t.value)
            .sum();
        assert_eq!(leaf_file_sum, files_view.file_count);

        DiskTree::release_scan(scan_alloc);
        DiskTree::release_scan(scan_app);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn release_scan_and_drive_root_paths_work_cleanly() {
        let mut arena = DiskArena::new("Z:\\");
        let repos = arena.add_node(0, "repos", true, 0, "folder", 1_700_000_000);
        let file = arena.add_node(repos, "app.rs", false, 512, "code", 1_700_000_100);
        arena.finalize();

        assert_eq!(arena.node_path(0), "Z:\\");
        assert_eq!(arena.node_path(repos), "Z:\\repos");
        assert_eq!(arena.node_path(file), "Z:\\repos\\app.rs");
        assert_eq!(arena.find_node("Z:\\"), Some(0));
        assert_eq!(arena.find_node("z:/repos/app.rs/"), Some(file));

        let root = make_temp_tree();
        let root_str = root.to_string_lossy().into_owned();
        let id = DiskTree::start_scan(root_str.clone(), true, true, 2).unwrap();
        for _ in 0..80 {
            if DiskTree::poll_status(id).state == "done" {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(DiskTree::inspect_node(id, root_str.clone(), 50, 2, 120, "size".into(), "metric".into()).is_ok());

        DiskTree::release_scan(id);
        let _ = scanner::active_scan_count();
        assert!(DiskTree::inspect_node(id, root_str, 50, 2, 120, "size".into(), "metric".into()).is_err());

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn searches_files_by_category_extension_and_ancestor_folder() {
        let mut arena = DiskArena::new("Z:\\search_root");
        let dir_a = arena.add_node(0, "dir_010", true, 0, "folder", 1_700_000_000);
        let dir_b = arena.add_node(0, "assets", true, 0, "folder", 1_700_000_000);
        arena.add_node(dir_a, "main.ts", false, 400, "code", 1_700_000_010);
        arena.add_node(dir_a, "lib.ts", false, 200, "code", 1_700_000_020);
        arena.add_node(dir_a, "bundle.zip", false, 800, "archive", 1_700_000_030);
        arena.add_node(dir_b, "hero.mp4", false, 1500, "media", 1_700_000_040);
        arena.add_node(dir_b, "notes.txt", false, 100, "document", 1_700_000_050);
        arena.finalize();

        let media = arena
            .search_files("Z:\\search_root", "", "media", 20)
            .unwrap();
        assert_eq!(media.total_matches, 1.0);
        assert_eq!(media.total_bytes, 1500.0);
        assert_eq!(media.items[0].name, "hero.mp4");

        let ts_files = arena
            .search_files("Z:\\search_root", "*.ts", "", 20)
            .unwrap();
        assert_eq!(ts_files.total_matches, 2.0);
        assert_eq!(ts_files.total_bytes, 600.0);
        assert_eq!(ts_files.items[0].name, "main.ts");
        assert_eq!(ts_files.items[1].name, "lib.ts");

        let dir_match = arena
            .search_files("Z:\\search_root", "dir_010", "", 20)
            .unwrap();
        assert_eq!(dir_match.total_matches, 3.0);
        assert_eq!(dir_match.total_bytes, 1400.0);
        assert_eq!(dir_match.items[0].name, "bundle.zip");

        let combo = arena
            .search_files("Z:\\search_root", "dir_010", "code", 20)
            .unwrap();
        assert_eq!(combo.total_matches, 2.0);
        assert_eq!(combo.total_bytes, 600.0);

        assert!(arena.remove_path("Z:\\search_root\\dir_010\\main.ts"));
        let after_del = arena
            .search_files("Z:\\search_root", "", "code", 20)
            .unwrap();
        assert_eq!(after_del.total_matches, 1.0);
        assert_eq!(after_del.total_bytes, 200.0);
        assert_eq!(after_del.items[0].name, "lib.ts");
    }

    #[test]
    fn prunes_idle_finished_scans_when_ttl_elapsed() {
        let root = make_temp_tree();
        let root_str = root.to_string_lossy().into_owned();
        let id = DiskTree::start_scan(root_str.clone(), true, true, 1).unwrap();
        for _ in 0..100 {
            if DiskTree::poll_status(id).state == "done" {
                break;
            }
            std::thread::sleep(Duration::from_millis(15));
        }
        assert_eq!(DiskTree::poll_status(id).state, "done");
        // High TTL keeps freshly finished scan intact.
        assert_eq!(DiskTree::prune_idle_scans(3600), 0);
        assert!(DiskTree::inspect_node(id, root_str.clone(), 50, 2, 120, "size".into(), "metric".into()).is_ok());

        // Backdate ONLY this test's scan so concurrent Rust unit tests' fresh scans stay untouched.
        scanner::backdate_scan_access_for_test(id, 4_000_000);
        assert!(DiskTree::prune_idle_scans(3600) >= 1);
        assert!(DiskTree::inspect_node(id, root_str, 50, 2, 120, "size".into(), "metric".into()).is_err());

        let _ = fs::remove_dir_all(root);
    }
}
