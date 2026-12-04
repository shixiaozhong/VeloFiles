use std::borrow::Cow;
use std::collections::BinaryHeap;
use std::path::Path;

use crate::types::{
    CategoryBreakdown, CrowdedFolderItem, DiskBreadcrumb, DiskChildItem, DiskNodeView,
    LargestFileItem, TreemapItem,
};

#[derive(Copy, Clone, PartialEq, Eq)]
pub enum InspectMetric {
    Size,
    Files,
}

impl InspectMetric {
    pub fn parse(s: &str) -> Self {
        match s.trim().to_ascii_lowercase().as_str() {
            "files" => Self::Files,
            _ => Self::Size,
        }
    }
}

#[derive(Copy, Clone, PartialEq, Eq)]
pub enum InspectSort {
    Metric,
    Oldest,
    Newest,
}

impl InspectSort {
    pub fn parse(s: &str) -> Self {
        match s.trim().to_ascii_lowercase().as_str() {
            "oldest" => Self::Oldest,
            "newest" => Self::Newest,
            _ => Self::Metric,
        }
    }
}

fn node_weight(n: &ArenaNode, metric: InspectMetric) -> u64 {
    match metric {
        InspectMetric::Files => n.file_count,
        InspectMetric::Size => n.total_size,
    }
}

fn rank_top_ids(
    children: &[usize],
    limit: usize,
    cmp: impl Fn(&usize, &usize) -> std::cmp::Ordering,
) -> Vec<usize> {
    let mut indices = children.to_vec();
    if indices.len() > limit && limit > 0 {
        indices.select_nth_unstable_by(limit, &cmp);
        indices.truncate(limit);
    }
    indices.sort_by(cmp);
    indices
}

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
    pub modified_secs: u64,
    pub file_count: u64,
    pub direct_files: u64,
    pub max_direct_files: u64,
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
            modified_secs: 0,
            file_count: 0,
            direct_files: 0,
            max_direct_files: 0,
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
        modified_secs: u64,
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
            modified_secs,
            file_count: if is_dir { 0 } else { 1 },
            direct_files: 0,
            max_direct_files: 0,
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
            let mut direct_files = 0u64;
            let mut max_child_direct = 0u64;
            let mut sum_dirs = 0u64;
            let mut max_file = 0u64;
            let mut max_mtime = self.nodes[id].modified_secs;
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
                if child.is_dir {
                    max_child_direct = max_child_direct.max(child.max_direct_files);
                } else {
                    direct_files = direct_files.saturating_add(1);
                }
                max_file = max_file.max(child.max_file_size);
                max_mtime = max_mtime.max(child.modified_secs);
                for c in 0..CATEGORY_COUNT {
                    cat_bytes[c] = cat_bytes[c].saturating_add(child.cat_bytes[c]);
                    cat_counts[c] = cat_counts[c].saturating_add(child.cat_counts[c]);
                }
            }
            let node = &mut self.nodes[id];
            node.total_size = sum_bytes;
            node.file_count = sum_files;
            node.direct_files = direct_files;
            node.max_direct_files = direct_files.max(max_child_direct);
            node.dir_count = sum_dirs;
            node.max_file_size = max_file;
            node.modified_secs = max_mtime;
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
        let removed_is_file = !self.nodes[idx].is_dir;
        let mut removed_max_direct = if removed_is_file {
            parent_opt.map(|p| self.nodes[p].direct_files).unwrap_or(0)
        } else {
            self.nodes[idx].max_direct_files
        };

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
            if removed_is_file {
                self.nodes[pid].direct_files = self.nodes[pid].direct_files.saturating_sub(1);
            }
        }

        let mut maybe_recompute_max = removed_max > 0;
        let mut maybe_recompute_direct = removed_max_direct > 0;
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

            if maybe_recompute_direct && self.nodes[a].max_direct_files == removed_max_direct {
                let child_max = self.nodes[a]
                    .children
                    .iter()
                    .filter(|&&c| !self.nodes[c].removed && self.nodes[c].is_dir)
                    .map(|&c| self.nodes[c].max_direct_files)
                    .max()
                    .unwrap_or(0);
                let new_max = self.nodes[a].direct_files.max(child_max);
                if new_max == self.nodes[a].max_direct_files {
                    maybe_recompute_direct = false;
                } else {
                    removed_max_direct = self.nodes[a].max_direct_files;
                    self.nodes[a].max_direct_files = new_max;
                }
            } else {
                maybe_recompute_direct = false;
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
        metric: &str,
        sort_by: &str,
    ) -> Result<DiskNodeView, String> {
        let metric_kind = InspectMetric::parse(metric);
        let sort_kind = InspectSort::parse(sort_by);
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

        let root_node = &self.nodes[0];
        let root_total = root_node.total_size;
        let root_weight = node_weight(root_node, metric_kind);
        let node = &self.nodes[node_id];
        let node_weight_val = node_weight(node, metric_kind);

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

        // Build ranked direct children ordered by the requested sort and metric.
        let total_children_count = u32::try_from(node.children.len()).unwrap_or(u32::MAX);
        let limit = (max_children.clamp(1, 500) as usize).min(node.children.len());
        let top_child_ids: Cow<'_, [usize]> = match (sort_kind, metric_kind) {
            (InspectSort::Metric, InspectMetric::Size) => Cow::Borrowed(&node.children[..limit]),
            (InspectSort::Metric, InspectMetric::Files) => Cow::Owned(rank_top_ids(
                &node.children,
                limit,
                |&a, &b| {
                    let na = &self.nodes[a];
                    let nb = &self.nodes[b];
                    nb.file_count
                        .cmp(&na.file_count)
                        .then_with(|| nb.total_size.cmp(&na.total_size))
                        .then_with(|| na.name.cmp(&nb.name))
                },
            )),
            (InspectSort::Oldest, _) => Cow::Owned(rank_top_ids(&node.children, limit, |&a, &b| {
                let na = &self.nodes[a];
                let nb = &self.nodes[b];
                // Push entries without a timestamp (`0`) to the end of oldest-first results.
                (na.modified_secs == 0)
                    .cmp(&(nb.modified_secs == 0))
                    .then_with(|| na.modified_secs.cmp(&nb.modified_secs))
                    .then_with(|| nb.total_size.cmp(&na.total_size))
                    .then_with(|| na.name.cmp(&nb.name))
            })),
            (InspectSort::Newest, _) => Cow::Owned(rank_top_ids(&node.children, limit, |&a, &b| {
                let na = &self.nodes[a];
                let nb = &self.nodes[b];
                nb.modified_secs
                    .cmp(&na.modified_secs)
                    .then_with(|| nb.total_size.cmp(&na.total_size))
                    .then_with(|| na.name.cmp(&nb.name))
            })),
        };

        let children = top_child_ids
            .iter()
            .map(|&cid| {
                let c = &self.nodes[cid];
                let w = node_weight(c, metric_kind);
                DiskChildItem {
                    path: c.path.clone(),
                    name: c.name.clone(),
                    is_dir: c.is_dir,
                    size: c.total_size as f64,
                    file_count: c.file_count as f64,
                    dir_count: c.dir_count as f64,
                    share_of_parent: if node_weight_val > 0 {
                        w as f64 / node_weight_val as f64
                    } else {
                        0.0
                    },
                    share_of_root: if root_weight > 0 {
                        w as f64 / root_weight as f64
                    } else {
                        0.0
                    },
                    category: c.category.to_owned(),
                    modified_secs: c.modified_secs as f64,
                }
            })
            .collect();

        let treemap_nodes = self.build_treemap_nodes(
            node_id,
            treemap_depth.clamp(1, 3),
            treemap_limit.clamp(10, 300) as usize,
            metric_kind,
        );

        let categories = self.build_categories(node_id);
        let largest_files = self.collect_largest_files(node_id, 25);
        let crowded_folders = self.collect_crowded_folders(node_id, 25);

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
            crowded_folders,
        })
    }

    fn ordered_nonzero_children(&self, parent_id: usize, metric: InspectMetric) -> Cow<'_, [usize]> {
        let ch = &self.nodes[parent_id].children;
        if metric != InspectMetric::Files {
            let len = ch.partition_point(|&cid| self.nodes[cid].total_size > 0);
            return Cow::Borrowed(&ch[..len]);
        }
        let mut items: Vec<usize> = ch
            .iter()
            .copied()
            .filter(|&cid| !self.nodes[cid].removed && self.nodes[cid].file_count > 0)
            .collect();
        items.sort_by(|&a, &b| {
            let na = &self.nodes[a];
            let nb = &self.nodes[b];
            nb.file_count
                .cmp(&na.file_count)
                .then_with(|| nb.total_size.cmp(&na.total_size))
                .then_with(|| na.name.cmp(&nb.name))
        });
        Cow::Owned(items)
    }

    fn build_treemap_nodes(
        &self,
        focused_id: usize,
        depth: u32,
        max_rows: usize,
        metric: InspectMetric,
    ) -> Vec<TreemapItem> {
        const MAX_TREEMAP_GROUPS: usize = 6;
        const MAX_SUB_GROUPS: usize = 3;

        let focused = &self.nodes[focused_id];
        let focused_weight = node_weight(focused, metric);
        let top_children = self.ordered_nonzero_children(focused_id, metric);
        if top_children.is_empty() || focused_weight == 0 {
            return Vec::new();
        }

        let focused_path = &focused.path;
        let min_group_weight = ((focused_weight as u128 * 6).div_ceil(100)) as u64;
        let min_sub_group_weight = ((focused_weight as u128 * 10).div_ceil(100)) as u64;
        let top_cap = 18usize.min(top_children.len());
        let mut out = Vec::with_capacity(max_rows.min(128));
        let mut expanded_groups = 0usize;
        let mut emitted_top_count = 0usize;
        let mut emitted_top_bytes = 0u64;
        let mut emitted_top_files = 0u64;

        for &cid in &top_children[..top_cap] {
            if out.len() >= max_rows.saturating_sub(2) {
                break;
            }
            let child = &self.nodes[cid];
            let child_weight = node_weight(child, metric);
            if child.removed || child_weight == 0 {
                continue;
            }
            let allow_group = child.is_dir
                && depth >= 2
                && expanded_groups < MAX_TREEMAP_GROUPS
                && child_weight >= min_group_weight;
            let sub_children = if allow_group {
                self.ordered_nonzero_children(cid, metric)
            } else {
                Cow::Borrowed(&[][..])
            };

            emitted_top_count += 1;
            emitted_top_bytes = emitted_top_bytes.saturating_add(child.total_size);
            emitted_top_files = emitted_top_files.saturating_add(child.file_count);

            if !sub_children.is_empty() && out.len() + 2 <= max_rows {
                expanded_groups += 1;
                out.push(TreemapItem {
                    id: child.path.clone(),
                    parent: String::new(),
                    name: child.name.clone(),
                    path: child.path.clone(),
                    drill_path: child.path.clone(),
                    value: child_weight as f64,
                    total_bytes: child.total_size as f64,
                    is_dir: true,
                    category: "folder".to_owned(),
                    file_count: child.file_count as f64,
                    is_other: false,
                    modified_secs: child.modified_secs as f64,
                });

                let max_sub = 8usize.min(sub_children.len());
                let remaining_budget = max_rows.saturating_sub(out.len()).saturating_sub(1);
                let sub_take = max_sub.min(remaining_budget.max(1));
                let mut sub_bytes_sum = 0u64;
                let mut sub_files_sum = 0u64;
                let mut sub_taken = 0usize;
                let mut expanded_sub_groups = 0usize;

                for &gid in &sub_children[..sub_take] {
                    if out.len() >= max_rows.saturating_sub(2) {
                        break;
                    }
                    let grand = &self.nodes[gid];
                    let grand_weight = node_weight(grand, metric);
                    if grand.removed || grand_weight == 0 {
                        continue;
                    }
                    let allow_sub_group = grand.is_dir
                        && depth >= 3
                        && expanded_sub_groups < MAX_SUB_GROUPS
                        && grand_weight >= min_sub_group_weight;
                    let great_children = if allow_sub_group {
                        self.ordered_nonzero_children(gid, metric)
                    } else {
                        Cow::Borrowed(&[][..])
                    };

                    sub_bytes_sum = sub_bytes_sum.saturating_add(grand.total_size);
                    sub_files_sum = sub_files_sum.saturating_add(grand.file_count);
                    sub_taken += 1;

                    let rem_for_grand = max_rows.saturating_sub(out.len()).saturating_sub(2);
                    if !great_children.is_empty() && rem_for_grand >= 2 {
                        expanded_sub_groups += 1;
                        out.push(TreemapItem {
                            id: grand.path.clone(),
                            parent: child.path.clone(),
                            name: grand.name.clone(),
                            path: grand.path.clone(),
                            drill_path: grand.path.clone(),
                            value: grand_weight as f64,
                            total_bytes: grand.total_size as f64,
                            is_dir: true,
                            category: "folder".to_owned(),
                            file_count: grand.file_count as f64,
                            is_other: false,
                            modified_secs: grand.modified_secs as f64,
                        });

                        let great_take = 6usize
                            .min(great_children.len())
                            .min(max_rows.saturating_sub(out.len()).saturating_sub(2).max(1));
                        let mut great_bytes_sum = 0u64;
                        let mut great_files_sum = 0u64;
                        let mut great_taken = 0usize;

                        for &ggid in &great_children[..great_take] {
                            let great = &self.nodes[ggid];
                            let great_weight = node_weight(great, metric);
                            if great.removed || great_weight == 0 {
                                continue;
                            }
                            great_bytes_sum = great_bytes_sum.saturating_add(great.total_size);
                            great_files_sum = great_files_sum.saturating_add(great.file_count);
                            great_taken += 1;
                            out.push(TreemapItem {
                                id: great.path.clone(),
                                parent: grand.path.clone(),
                                name: great.name.clone(),
                                path: great.path.clone(),
                                drill_path: if great.is_dir {
                                    great.path.clone()
                                } else {
                                    grand.path.clone()
                                },
                                value: great_weight as f64,
                                total_bytes: great.total_size as f64,
                                is_dir: great.is_dir,
                                category: great.category.to_owned(),
                                file_count: great.file_count as f64,
                                is_other: false,
                                modified_secs: great.modified_secs as f64,
                            });
                        }

                        let great_rem_bytes = grand.total_size.saturating_sub(great_bytes_sum);
                        let great_rem_files = grand.file_count.saturating_sub(great_files_sum);
                        let great_rem_weight = match metric {
                            InspectMetric::Files => great_rem_files,
                            InspectMetric::Size => great_rem_bytes,
                        };
                        let great_rem_count = great_children.len().saturating_sub(great_taken);
                        if great_rem_weight > 0 && great_rem_count > 0 {
                            out.push(TreemapItem {
                                id: format!("{}::__other", grand.path),
                                parent: grand.path.clone(),
                                name: format!("Other ({great_rem_count} items)"),
                                path: grand.path.clone(),
                                drill_path: grand.path.clone(),
                                value: great_rem_weight as f64,
                                total_bytes: great_rem_bytes as f64,
                                is_dir: true,
                                category: "other".to_owned(),
                                file_count: great_rem_files as f64,
                                is_other: true,
                                modified_secs: grand.modified_secs as f64,
                            });
                        }
                    } else {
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
                            value: grand_weight as f64,
                            total_bytes: grand.total_size as f64,
                            is_dir: grand.is_dir,
                            category: grand.category.to_owned(),
                            file_count: grand.file_count as f64,
                            is_other: false,
                            modified_secs: grand.modified_secs as f64,
                        });
                    }
                }

                let rem_bytes = child.total_size.saturating_sub(sub_bytes_sum);
                let rem_files = child.file_count.saturating_sub(sub_files_sum);
                let rem_weight = match metric {
                    InspectMetric::Files => rem_files,
                    InspectMetric::Size => rem_bytes,
                };
                let rem_count = sub_children.len().saturating_sub(sub_taken);
                if rem_weight > 0 && rem_count > 0 {
                    out.push(TreemapItem {
                        id: format!("{}::__other", child.path),
                        parent: child.path.clone(),
                        name: format!("Other ({rem_count} items)"),
                        path: child.path.clone(),
                        drill_path: child.path.clone(),
                        value: rem_weight as f64,
                        total_bytes: rem_bytes as f64,
                        is_dir: true,
                        category: "other".to_owned(),
                        file_count: rem_files as f64,
                        is_other: true,
                        modified_secs: child.modified_secs as f64,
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
                    value: child_weight as f64,
                    total_bytes: child.total_size as f64,
                    is_dir: child.is_dir,
                    category: child.category.to_owned(),
                    file_count: child.file_count as f64,
                    is_other: false,
                    modified_secs: child.modified_secs as f64,
                });
            }
        }

        // Summarize any omitted top-level siblings in O(1) using pre-aggregated node totals.
        let omitted_bytes = focused.total_size.saturating_sub(emitted_top_bytes);
        let omitted_files = focused.file_count.saturating_sub(emitted_top_files);
        let omitted_weight = match metric {
            InspectMetric::Files => omitted_files,
            InspectMetric::Size => omitted_bytes,
        };
        let omitted_count = top_children.len().saturating_sub(emitted_top_count);
        if omitted_weight > 0 && omitted_count > 0 {
            out.push(TreemapItem {
                id: format!("{focused_path}::__other_root"),
                parent: String::new(),
                name: format!("Other ({omitted_count} items)"),
                path: focused_path.clone(),
                drill_path: String::new(),
                value: omitted_weight as f64,
                total_bytes: omitted_bytes as f64,
                is_dir: false,
                category: "other".to_owned(),
                file_count: omitted_files as f64,
                is_other: true,
                modified_secs: focused.modified_secs as f64,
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
                    modified_secs: f.modified_secs as f64,
                }
            })
            .collect()
    }

    fn collect_crowded_folders(&self, root_id: usize, limit: usize) -> Vec<CrowdedFolderItem> {
        let root = &self.nodes[root_id];
        if root.removed || root.max_direct_files == 0 || limit == 0 {
            return Vec::new();
        }

        let mut heap: BinaryHeap<(u64, bool, usize)> = BinaryHeap::with_capacity(64);
        for &cid in &root.children {
            let c = &self.nodes[cid];
            if c.is_dir && !c.removed && c.max_direct_files > 0 {
                heap.push((c.max_direct_files, false, cid));
            }
        }

        let mut top_ids: Vec<usize> = Vec::with_capacity(limit);
        while top_ids.len() < limit
            && let Some((_, is_emit, id)) = heap.pop()
        {
            if is_emit {
                top_ids.push(id);
                continue;
            }
            let node = &self.nodes[id];
            if node.removed {
                continue;
            }
            if node.direct_files > 0 {
                heap.push((node.direct_files, true, id));
            }
            for &cid in &node.children {
                let c = &self.nodes[cid];
                if c.is_dir && !c.removed && c.max_direct_files > 0 {
                    heap.push((c.max_direct_files, false, cid));
                }
            }
        }

        top_ids.sort_by(|&a, &b| {
            let na = &self.nodes[a];
            let nb = &self.nodes[b];
            nb.direct_files
                .cmp(&na.direct_files)
                .then_with(|| nb.total_size.cmp(&na.total_size))
                .then_with(|| na.name.cmp(&nb.name))
        });

        top_ids
            .into_iter()
            .map(|id| {
                let d = &self.nodes[id];
                let parent_path = d
                    .parent
                    .map(|pid| self.nodes[pid].path.clone())
                    .unwrap_or_default();
                CrowdedFolderItem {
                    path: d.path.clone(),
                    name: d.name.clone(),
                    parent_path,
                    direct_files: d.direct_files as f64,
                    total_files: d.file_count as f64,
                    size: d.total_size as f64,
                    modified_secs: d.modified_secs as f64,
                }
            })
            .collect()
    }
}
