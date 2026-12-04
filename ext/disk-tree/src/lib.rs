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
    CategoryBreakdown, DiskBreadcrumb, DiskChildItem, DiskNodeView, LargestFileItem, ScanProgress,
    TreemapItem,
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
    /// Starts an asynchronous scan rooted at `root_path` and returns its `scan_id`.
    pub fn start_scan(root_path: String) -> Result<u32, String> {
        scanner::start_scan(root_path)
    }

    /// Cancels an active scan job.
    pub fn cancel_scan(scan_id: u32) {
        scanner::cancel_scan(scan_id)
    }

    /// Cancels and releases all scan jobs.
    pub fn cancel_all() {
        scanner::cancel_all()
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
    ) -> Result<DiskNodeView, String> {
        scanner::inspect_node(scan_id, node_path, max_children, treemap_depth, treemap_limit)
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
    use std::fs;
    use std::time::{Duration, SystemTime, UNIX_EPOCH};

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
        let scan_id = DiskTree::start_scan(root_str.clone()).unwrap();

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

        let view = DiskTree::inspect_node(scan_id, root_str.clone(), 100, 2, 120).unwrap();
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
        let src_view = DiskTree::inspect_node(scan_id, src_path, 100, 2, 120).unwrap();
        assert_eq!(src_view.breadcrumbs.len(), 2);
        assert_eq!(src_view.total_bytes, 900.0);

        // Remove `media/clip.mp4` incrementally and re-check totals
        let clip_path = root.join("media").join("clip.mp4").to_string_lossy().into_owned();
        assert!(DiskTree::remove_path(scan_id, clip_path));
        let updated = DiskTree::inspect_node(scan_id, root_str, 100, 2, 120).unwrap();
        assert_eq!(updated.total_bytes, 900.0);
        assert_eq!(updated.file_count, 2.0);

        DiskTree::cancel_all();
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn large_tree_inspect_and_delete_stay_exact_and_fast() {
        let mut arena = DiskArena::new("Z:\\large_root");
        for d in 0..500usize {
            let dir_name = format!("dir_{d:03}");
            let dir_path = format!("Z:\\large_root\\{dir_name}");
            let dir_id = arena.add_node(0, dir_name, dir_path.clone(), true, 0, "folder");
            let sub_path = format!("{dir_path}\\nested");
            let sub_id = arena.add_node(dir_id, "nested".to_owned(), sub_path.clone(), true, 0, "folder");
            for f in 0..50u64 {
                let file_name = format!("f_{f:02}.ts");
                let file_path = format!("{sub_path}\\{file_name}");
                let size = 100 + f;
                arena.add_node(sub_id, file_name, file_path, false, size, "code");
            }
        }
        // Add prominent large files inside two separate subtrees and reorder test.
        let top_dir = arena.index_by_path[&tree::normalize_key("Z:\\large_root\\dir_010")];
        let other_dir = arena.index_by_path[&tree::normalize_key("Z:\\large_root\\dir_020")];
        let huge_path = "Z:\\large_root\\dir_010\\huge.mp4".to_owned();
        arena.add_node(top_dir, "huge.mp4".to_owned(), huge_path.clone(), false, 1_000_000, "media");
        arena.add_node(
            other_dir,
            "second.zip".to_owned(),
            "Z:\\large_root\\dir_020\\second.zip".to_owned(),
            false,
            500_000,
            "archive",
        );
        arena.finalize();

        let started = std::time::Instant::now();
        let root_view = arena
            .inspect_node(1, "Z:\\large_root", 150, 2, 120)
            .unwrap();
        let drill_view = arena
            .inspect_node(1, "Z:\\large_root\\dir_010", 150, 2, 120)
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
            .inspect_node(1, "Z:\\large_root", 150, 2, 120)
            .unwrap();
        assert_eq!(after_delete.children[0].name, "dir_020");
        assert_eq!(after_delete.largest_files[0].name, "second.zip");
        assert!(!after_delete.categories.iter().any(|c| c.category == "media"));
    }
}
