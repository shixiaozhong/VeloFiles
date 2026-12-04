use std::collections::BinaryHeap;
use std::path::Path;

use crate::types::{
    CategoryBreakdown, DiskBreadcrumb, DiskChildItem, DiskNodeView, LargestFileItem, TreemapItem,
};

const CATEGORY_COUNT: usize = 6;
const CATEGORY_KEYS: [&str; CATEGORY_COUNT] =
    ["media", "code", "archive", "document", "app", "other"];

fn category_index(category: &str) -> usize {
    match category {
        "media" => 0,
        "code" => 1,
        "archive" => 2,
        "document" => 3,
        "app" => 4,
        _ => 5,
    }
}

pub struct ArenaNode {
    pub parent: Option<usize>,
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub own_size: u64,
    pub total_size: u64,
    pub max_file_size: u64,
    pub file_count: u64,
    pub dir_count: u64,
    pub category: &'static str,
    pub cat_bytes: [u64; CATEGORY_COUNT],
    pub cat_counts: [u64; CATEGORY_COUNT],
    pub removed: bool,
    pub children: Vec<usize>,
}

/// In-memory directory space tree supporting fast O(1) drill-down, ranking, and deletion updates.
pub struct DiskArena {
    pub nodes: Vec<ArenaNode>,
    pub index_by_path: std::collections::HashMap<String, usize>,
}

pub fn normalize_key(path: &str) -> String {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    #[cfg(windows)]
    {
        let mut s = trimmed.replace('/', "\\").to_lowercase();
        while s.len() > 3 && s.ends_with('\\') {
            s.pop();
        }
        s
    }
    #[cfg(not(windows))]
    {
        let mut s = trimmed.to_owned();
        while s.len() > 1 && s.ends_with('/') {
            s.pop();
        }
        s
    }
}

pub fn display_name(path: &str) -> String {
    let p = Path::new(path);
    if let Some(name) = p.file_name().and_then(|n| n.to_str())
        && !name.is_empty()
    {
        return name.to_owned();
    }
    let clean = path.trim_end_matches(['\\', '/']);
    if clean.is_empty() {
        path.to_owned()
    } else {
        clean.to_owned()
    }
}

pub fn classify_category(ext: &str) -> &'static str {
    match ext {
        "mp4" | "mkv" | "mov" | "avi" | "webm" | "wmv" | "m4v" | "flv" | "mp3" | "wav"
        | "flac" | "aac" | "m4a" | "ogg" | "opus" | "wma" | "png" | "jpg" | "jpeg" | "gif"
        | "webp" | "bmp" | "svg" | "ico" | "heic" | "avif" | "tif" | "tiff" | "raw" | "psd" => {
            "media"
        }
        "rs" | "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" | "py" | "go" | "c" | "cc" | "cpp"
        | "h" | "hpp" | "java" | "cs" | "swift" | "kt" | "rb" | "php" | "json" | "toml"
        | "yaml" | "yml" | "xml" | "html" | "css" | "scss" | "sql" | "sh" | "ps1" | "bat"
        | "cmd" | "lock" | "wasm" => "code",
        "zip" | "7z" | "rar" | "tar" | "gz" | "tgz" | "bz2" | "xz" | "zst" | "iso" | "cab"
        | "vhd" | "vhdx" | "vmdk" | "3mf" => "archive",
        "pdf" | "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "md" | "txt" | "rtf"
        | "csv" | "tsv" | "epub" | "log" | "odt" => "document",
        "exe" | "msi" | "dll" | "sys" | "so" | "dylib" | "app" | "pdb" | "lib" | "rlib"
        | "bin" => "app",
        _ => "other",
    }
}

pub fn category_label(category: &str) -> &'static str {
    match category {
        "folder" => "Folders",
        "media" => "Media",
        "code" => "Code",
        "archive" => "Archives",
        "document" => "Documents",
        "app" => "Apps & Binaries",
        _ => "Other",
    }
}

impl DiskArena {
    pub fn new(root_path: &str) -> Self {
        let key = normalize_key(root_path);
        let root = ArenaNode {
            parent: None,
            name: display_name(root_path),
            path: root_path.to_owned(),
            is_dir: true,
            own_size: 0,
            total_size: 0,
            max_file_size: 0,
            file_count: 0,
            dir_count: 0,
            category: "folder",
            cat_bytes: [0; CATEGORY_COUNT],
            cat_counts: [0; CATEGORY_COUNT],
            removed: false,
            children: Vec::new(),
        };
        let mut index_by_path = std::collections::HashMap::new();
        index_by_path.insert(key, 0);
        Self {
            nodes: vec![root],
            index_by_path,
        }
    }

    pub fn add_node(
        &mut self,
        parent_id: usize,
        name: String,
        path: String,
        is_dir: bool,
        own_size: u64,
        category: &'static str,
    ) -> usize {
        let id = self.nodes.len();
        let key = normalize_key(&path);
        let resolved_cat = if is_dir { "folder" } else { category };
        let mut cat_bytes = [0u64; CATEGORY_COUNT];
        let mut cat_counts = [0u64; CATEGORY_COUNT];
        if !is_dir {
            let slot = category_index(resolved_cat);
            cat_bytes[slot] = own_size;
            cat_counts[slot] = 1;
        }
        self.nodes.push(ArenaNode {
            parent: Some(parent_id),
            name,
            path,
            is_dir,
            own_size,
            total_size: if is_dir { 0 } else { own_size },
            max_file_size: if is_dir { 0 } else { own_size },
            file_count: if is_dir { 0 } else { 1 },
            dir_count: 0,
            category: resolved_cat,
            cat_bytes,
            cat_counts,
            removed: false,
            children: Vec::new(),
        });
        self.nodes[parent_id].children.push(id);
        self.index_by_path.insert(key, id);
        id
    }

    /// Aggregates sizes & counts bottom-up and sorts every folder's children largest-first.
    pub fn finalize(&mut self) {
        let mut order = Vec::with_capacity(self.nodes.len());
        order.push(0usize);
        let mut cursor = 0;
        while cursor < order.len() {
            let id = order[cursor];
            cursor += 1;
            let children = &self.nodes[id].children;
            order.extend(children.iter().copied());
        }

        for &id in order.iter().rev() {
            if !self.nodes[id].is_dir || self.nodes[id].removed {
                continue;
            }
            let child_len = self.nodes[id].children.len();
            let mut sum_bytes = 0u64;
            let mut sum_files = 0u64;
            let mut sum_dirs = 0u64;
            let mut max_file = 0u64;
            let mut cat_bytes = [0u64; CATEGORY_COUNT];
            let mut cat_counts = [0u64; CATEGORY_COUNT];
            for k in 0..child_len {
                let cid = self.nodes[id].children[k];
                let child = &self.nodes[cid];
                if child.removed {
                    continue;
                }
                sum_bytes = sum_bytes.saturating_add(child.total_size);
                sum_files = sum_files.saturating_add(child.file_count);
                sum_dirs = sum_dirs.saturating_add(child.dir_count + u64::from(child.is_dir));
                max_file = max_file.max(child.max_file_size);
                for c in 0..CATEGORY_COUNT {
                    cat_bytes[c] = cat_bytes[c].saturating_add(child.cat_bytes[c]);
                    cat_counts[c] = cat_counts[c].saturating_add(child.cat_counts[c]);
                }
            }
            let node = &mut self.nodes[id];
            node.total_size = sum_bytes;
            node.file_count = sum_files;
            node.dir_count = sum_dirs;
            node.max_file_size = max_file;
            node.cat_bytes = cat_bytes;
            node.cat_counts = cat_counts;
        }

        for i in 0..self.nodes.len() {
            if self.nodes[i].children.len() > 1 {
                let mut child_ids = std::mem::take(&mut self.nodes[i].children);
                child_ids.sort_by(|&a, &b| {
                    let na = &self.nodes[a];
                    let nb = &self.nodes[b];
                    nb.total_size
                        .cmp(&na.total_size)
                        .then_with(|| na.name.cmp(&nb.name))
                });
                self.nodes[i].children = child_ids;
            }
        }
    }

    /// Marks `target_path` and its subtree as removed and subtracts its weight from ancestors.
    pub fn remove_path(&mut self, target_path: &str) -> bool {
        let key = normalize_key(target_path);
        let Some(&idx) = self.index_by_path.get(&key) else {
            return false;
        };
        if idx == 0 || self.nodes[idx].removed {
            return false;
        }

        let delta_bytes = self.nodes[idx].total_size;
        let delta_files = self.nodes[idx].file_count;
        let delta_dirs = self.nodes[idx].dir_count + u64::from(self.nodes[idx].is_dir);
        let delta_cat_bytes = self.nodes[idx].cat_bytes;
        let delta_cat_counts = self.nodes[idx].cat_counts;
        let mut removed_max = self.nodes[idx].max_file_size;
        let parent_opt = self.nodes[idx].parent;

        // Mark subtree removed iteratively.
        let mut stack = vec![idx];
        while let Some(cur) = stack.pop() {
            if self.nodes[cur].removed {
                continue;
            }
            self.nodes[cur].removed = true;
            let kids = self.nodes[cur].children.clone();
            stack.extend(kids);
        }

        if let Some(pid) = parent_opt {
            self.nodes[pid].children.retain(|&c| c != idx);
        }

        let mut maybe_recompute_max = removed_max > 0;
        let mut reposition_child: Option<usize> = None;
        let mut anc = parent_opt;
        while let Some(a) = anc {
            {
                let node = &mut self.nodes[a];
                node.total_size = node.total_size.saturating_sub(delta_bytes);
                node.file_count = node.file_count.saturating_sub(delta_files);
                node.dir_count = node.dir_count.saturating_sub(delta_dirs);
                for c in 0..CATEGORY_COUNT {
                    node.cat_bytes[c] = node.cat_bytes[c].saturating_sub(delta_cat_bytes[c]);
                    node.cat_counts[c] = node.cat_counts[c].saturating_sub(delta_cat_counts[c]);
                }
            }

            if maybe_recompute_max && self.nodes[a].max_file_size == removed_max {
                let new_max = self.nodes[a]
                    .children
                    .iter()
                    .filter(|&&c| !self.nodes[c].removed)
                    .map(|&c| self.nodes[c].max_file_size)
                    .max()
                    .unwrap_or(0);
                if new_max == self.nodes[a].max_file_size {
                    maybe_recompute_max = false;
                } else {
                    removed_max = self.nodes[a].max_file_size;
                    self.nodes[a].max_file_size = new_max;
                }
            } else {
                maybe_recompute_max = false;
            }

            if delta_bytes > 0
                && let Some(ch_id) = reposition_child
                && let Some(mut pos) = self.nodes[a].children.iter().position(|&c| c == ch_id)
            {
                let len = self.nodes[a].children.len();
                while pos + 1 < len {
                    let cur_id = self.nodes[a].children[pos];
                    let next_id = self.nodes[a].children[pos + 1];
                    let cur = &self.nodes[cur_id];
                    let next = &self.nodes[next_id];
                    let should_swap = next.total_size > cur.total_size
                        || (next.total_size == cur.total_size && next.name < cur.name);
                    if !should_swap {
                        break;
                    }
                    self.nodes[a].children.swap(pos, pos + 1);
                    pos += 1;
                }
            }

            reposition_child = Some(a);
            anc = self.nodes[a].parent;
        }

        true
    }

    pub fn inspect_node(
        &self,
        scan_id: u32,
        node_path: &str,
        max_children: u32,
        treemap_depth: u32,
        treemap_limit: u32,
    ) -> Result<DiskNodeView, String> {
        let node_id = if node_path.trim().is_empty() {
            0
        } else {
            let key = normalize_key(node_path);
            let Some(&id) = self.index_by_path.get(&key) else {
                return Err(format!("Path “{node_path}” is not in this scan."));
            };
            if self.nodes[id].removed {
                0
            } else {
                id
            }
        };

        let root_total = self.nodes[0].total_size;
        let node = &self.nodes[node_id];
        let node_total = node.total_size;

        // Build breadcrumbs from root down to `node_id`.
        let mut chain = Vec::new();
        let mut cur = Some(node_id);
        while let Some(id) = cur {
            chain.push(id);
            cur = self.nodes[id].parent;
        }
        chain.reverse();
        let breadcrumbs = chain
            .into_iter()
            .map(|id| {
                let n = &self.nodes[id];
                DiskBreadcrumb {
                    path: n.path.clone(),
                    name: n.name.clone(),
                    total_bytes: n.total_size as f64,
                }
            })
            .collect();

        // Build ranked direct children without scanning/allocating the entire child slice.
        let total_children_count = u32::try_from(node.children.len()).unwrap_or(u32::MAX);
        let limit = max_children.clamp(1, 500) as usize;
        let children = node
            .children
            .iter()
            .take(limit)
            .map(|&cid| {
                let c = &self.nodes[cid];
                DiskChildItem {
                    path: c.path.clone(),
                    name: c.name.clone(),
                    is_dir: c.is_dir,
                    size: c.total_size as f64,
                    file_count: c.file_count as f64,
                    dir_count: c.dir_count as f64,
                    share_of_parent: if node_total > 0 {
                        c.total_size as f64 / node_total as f64
                    } else {
                        0.0
                    },
                    share_of_root: if root_total > 0 {
                        c.total_size as f64 / root_total as f64
                    } else {
                        0.0
                    },
                    category: c.category.to_owned(),
                }
            })
            .collect();

        let treemap_nodes = self.build_treemap_nodes(
            node_id,
            treemap_depth.clamp(1, 2),
            treemap_limit.clamp(10, 300) as usize,
        );

        let categories = self.build_categories(node_id);
        let largest_files = self.collect_largest_files(node_id, 25);

        Ok(DiskNodeView {
            scan_id,
            path: node.path.clone(),
            name: node.name.clone(),
            total_bytes: node.total_size as f64,
            file_count: node.file_count as f64,
            dir_count: node.dir_count as f64,
            share_of_root: if root_total > 0 {
                node.total_size as f64 / root_total as f64
            } else {
                0.0
            },
            breadcrumbs,
            children,
            total_children_count,
            treemap_nodes,
            categories,
            largest_files,
        })
    }

    fn build_treemap_nodes(
        &self,
        focused_id: usize,
        depth: u32,
        max_rows: usize,
    ) -> Vec<TreemapItem> {
        let focused = &self.nodes[focused_id];
        let non_zero_len = focused
            .children
            .partition_point(|&cid| self.nodes[cid].total_size > 0);
        if non_zero_len == 0 {
            return Vec::new();
        }

        const MAX_TREEMAP_GROUPS: usize = 6;
        let focused_path = &focused.path;
        let min_group_bytes = ((focused.total_size as u128 * 6).div_ceil(100)) as u64;
        let top_cap = 18usize.min(non_zero_len);
        let mut out = Vec::with_capacity(max_rows.min(128));
        let mut expanded_groups = 0usize;
        let mut emitted_top_count = 0usize;
        let mut emitted_top_bytes = 0u64;
        let mut emitted_top_files = 0u64;

        for &cid in &focused.children[..top_cap] {
            if out.len() >= max_rows.saturating_sub(2) {
                // Fold remaining children into the top-level other bucket below.
                break;
            }
            let child = &self.nodes[cid];
            if child.removed || child.total_size == 0 {
                continue;
            }
            let allow_group = child.is_dir
                && depth >= 2
                && expanded_groups < MAX_TREEMAP_GROUPS
                && child.total_size >= min_group_bytes;
            let sub_non_zero_len = if allow_group {
                child
                    .children
                    .partition_point(|&gid| self.nodes[gid].total_size > 0)
            } else {
                0
            };

            emitted_top_count += 1;
            emitted_top_bytes = emitted_top_bytes.saturating_add(child.total_size);
            emitted_top_files = emitted_top_files.saturating_add(child.file_count);

            if sub_non_zero_len > 0 && out.len() + 2 <= max_rows {
                expanded_groups += 1;
                out.push(TreemapItem {
                    id: child.path.clone(),
                    parent: String::new(),
                    name: child.name.clone(),
                    path: child.path.clone(),
                    drill_path: child.path.clone(),
                    value: child.total_size as f64,
                    total_bytes: child.total_size as f64,
                    is_dir: true,
                    category: "folder".to_owned(),
                    file_count: child.file_count as f64,
                    is_other: false,
                });

                let max_sub = 8usize.min(sub_non_zero_len);
                let remaining_budget = max_rows.saturating_sub(out.len()).saturating_sub(1);
                let sub_take = max_sub.min(remaining_budget.max(1));
                let mut sub_sum = 0u64;
                let mut sub_files_sum = 0u64;
                let mut sub_taken = 0usize;

                for &gid in &child.children[..sub_take] {
                    let grand = &self.nodes[gid];
                    if grand.removed || grand.total_size == 0 {
                        continue;
                    }
                    sub_sum = sub_sum.saturating_add(grand.total_size);
                    sub_files_sum = sub_files_sum.saturating_add(grand.file_count);
                    sub_taken += 1;
                    out.push(TreemapItem {
                        id: grand.path.clone(),
                        parent: child.path.clone(),
                        name: grand.name.clone(),
                        path: grand.path.clone(),
                        drill_path: if grand.is_dir {
                            grand.path.clone()
                        } else {
                            child.path.clone()
                        },
                        value: grand.total_size as f64,
                        total_bytes: grand.total_size as f64,
                        is_dir: grand.is_dir,
                        category: grand.category.to_owned(),
                        file_count: grand.file_count as f64,
                        is_other: false,
                    });
                }

                let rem_bytes = child.total_size.saturating_sub(sub_sum);
                let rem_count = sub_non_zero_len.saturating_sub(sub_taken);
                if rem_bytes > 0 && rem_count > 0 {
                    let other_files = child.file_count.saturating_sub(sub_files_sum);
                    out.push(TreemapItem {
                        id: format!("{}::__other", child.path),
                        parent: child.path.clone(),
                        name: format!("Other ({rem_count} items)"),
                        path: child.path.clone(),
                        drill_path: child.path.clone(),
                        value: rem_bytes as f64,
                        total_bytes: rem_bytes as f64,
                        is_dir: true,
                        category: "other".to_owned(),
                        file_count: other_files as f64,
                        is_other: true,
                    });
                }
            } else {
                out.push(TreemapItem {
                    id: child.path.clone(),
                    parent: String::new(),
                    name: child.name.clone(),
                    path: child.path.clone(),
                    drill_path: if child.is_dir {
                        child.path.clone()
                    } else {
                        String::new()
                    },
                    value: child.total_size as f64,
                    total_bytes: child.total_size as f64,
                    is_dir: child.is_dir,
                    category: child.category.to_owned(),
                    file_count: child.file_count as f64,
                    is_other: false,
                });
            }
        }

        // Summarize any omitted top-level siblings in O(1) using pre-aggregated node totals.
        let omitted_bytes = focused.total_size.saturating_sub(emitted_top_bytes);
        let omitted_count = non_zero_len.saturating_sub(emitted_top_count);
        let omitted_files = focused.file_count.saturating_sub(emitted_top_files);
        if omitted_bytes > 0 && omitted_count > 0 {
            out.push(TreemapItem {
                id: format!("{focused_path}::__other_root"),
                parent: String::new(),
                name: format!("Other ({omitted_count} items)"),
                path: focused_path.clone(),
                drill_path: String::new(),
                value: omitted_bytes as f64,
                total_bytes: omitted_bytes as f64,
                is_dir: false,
                category: "other".to_owned(),
                file_count: omitted_files as f64,
                is_other: true,
            });
        }

        out
    }

    fn build_categories(&self, node_id: usize) -> Vec<CategoryBreakdown> {
        let node = &self.nodes[node_id];
        let total_bytes = node.total_size;
        let mut categories: Vec<CategoryBreakdown> = CATEGORY_KEYS
            .iter()
            .enumerate()
            .filter_map(|(i, &cat)| {
                let bytes = node.cat_bytes[i];
                let count = node.cat_counts[i];
                if bytes == 0 {
                    return None;
                }
                Some(CategoryBreakdown {
                    category: cat.to_owned(),
                    label: category_label(cat).to_owned(),
                    bytes: bytes as f64,
                    file_count: count as f64,
                    share: if total_bytes > 0 {
                        bytes as f64 / total_bytes as f64
                    } else {
                        0.0
                    },
                })
            })
            .collect();
        categories.sort_by(|a, b| {
            b.bytes
                .total_cmp(&a.bytes)
                .then_with(|| a.category.cmp(&b.category))
        });
        categories
    }

    fn collect_largest_files(&self, root_id: usize, limit: usize) -> Vec<LargestFileItem> {
        let root = &self.nodes[root_id];
        if root.removed || root.file_count == 0 || limit == 0 {
            return Vec::new();
        }

        let mut heap: BinaryHeap<(u64, bool, usize)> = BinaryHeap::with_capacity(64);
        let mut top_ids: Vec<usize> = Vec::with_capacity(limit);
        heap.push((root.max_file_size, !root.is_dir, root_id));

        while top_ids.len() < limit
            && let Some((_, is_file, id)) = heap.pop()
        {
            if is_file {
                top_ids.push(id);
                continue;
            }
            let remaining = limit - top_ids.len();
            let mut direct_files_pushed = 0usize;
            for &cid in &self.nodes[id].children {
                let c = &self.nodes[cid];
                if c.removed || c.file_count == 0 {
                    continue;
                }
                if c.is_dir {
                    if c.max_file_size > 0 {
                        heap.push((c.max_file_size, false, cid));
                    }
                } else {
                    heap.push((c.own_size, true, cid));
                    direct_files_pushed += 1;
                    if direct_files_pushed >= remaining {
                        break;
                    }
                }
            }
        }

        top_ids.sort_by(|&a, &b| {
            self.nodes[b]
                .own_size
                .cmp(&self.nodes[a].own_size)
                .then_with(|| self.nodes[a].name.cmp(&self.nodes[b].name))
        });

        top_ids
            .into_iter()
            .map(|id| {
                let f = &self.nodes[id];
                let parent_path = f
                    .parent
                    .map(|pid| self.nodes[pid].path.clone())
                    .unwrap_or_default();
                LargestFileItem {
                    path: f.path.clone(),
                    name: f.name.clone(),
                    parent_path,
                    size: f.own_size as f64,
                    category: f.category.to_owned(),
                }
            })
            .collect()
    }
}
