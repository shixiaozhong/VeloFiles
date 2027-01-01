//! Keep only direct directory entries and a compact recursive count. Zero nodes
//! means that a complete answer cannot be certified (including cycles).
use super::{Directory, HashMap, HashSet, MAX_DIRS, Table, Total};

#[derive(Default, Debug, Clone, Copy)]
pub(super) struct Rollup {
    bytes: u64,
    files: u32,
    nodes: u32,
}

// Leaf totals are simply their direct totals. Allocate the child vector
// and its aggregate only for directories that actually have descendants.
#[cfg_attr(test, derive(Clone))]
#[derive(Default, Debug)]
pub(super) struct Branch {
    pub(super) children: Vec<u64>,
    rollup: Rollup,
}

impl Directory {
    pub(super) fn with_children(children: Vec<u64>) -> Self {
        let branch = (!children.is_empty()).then(|| {
            Box::new(Branch {
                children,
                ..Default::default()
            })
        });
        Self {
            branch,
            ..Default::default()
        }
    }
    pub(super) fn children(&self) -> &[u64] {
        self.branch.as_ref().map_or(&[], |b| b.children.as_slice())
    }
    pub(super) fn add_child(&mut self, id: u64) {
        self.branch
            .get_or_insert_with(Default::default)
            .children
            .push(id);
    }
    pub(super) fn compact(&mut self) {
        if let Some(b) = &mut self.branch {
            b.children.sort_unstable();
            b.children.shrink_to_fit();
            b.rollup = Rollup::default();
        }
    }
    fn total(&self) -> Rollup {
        match &self.branch {
            Some(b) => b.rollup,
            None if self.present && !self.incomplete => Rollup {
                bytes: self.bytes,
                files: self.files,
                nodes: 1,
            },
            None => Rollup::default(),
        }
    }
}

impl Table {
    pub(super) fn index(&mut self) -> Option<()> {
        let mut edges = Vec::new();
        for (&id, node) in &mut self.dirs {
            if id == 0 {
                return None;
            }
            node.compact();
            node.parent = 0;
            edges.extend(node.children().iter().map(|&child| (id, child)));
        }
        for (parent, child) in edges {
            let entry = self.dirs.get_mut(&child)?;
            if entry.parent != 0 {
                return None;
            }
            entry.parent = parent;
        }
        let roots = self
            .dirs
            .iter()
            .filter_map(|(&id, d)| (d.parent == 0).then_some(id));
        let stack = roots.map(|id| (id, false)).collect();
        self.recalculate(stack, None);
        Some(())
    }

    fn aggregate(&self, id: u64) -> Option<Rollup> {
        let d = &self.dirs[&id];
        if !d.present || d.incomplete {
            return None;
        }
        let mut result = Rollup {
            bytes: d.bytes,
            files: d.files,
            nodes: 1,
        };
        for child in d.children() {
            let sub = self.dirs.get(child)?.total();
            if sub.nodes == 0 {
                return None;
            }
            result.bytes = result.bytes.checked_add(sub.bytes)?;
            result.files = result.files.checked_add(sub.files)?;
            result.nodes = result.nodes.checked_add(sub.nodes)?;
        }
        Some(result)
    }

    // Iterative postorder. Children outside the changed paths already have
    // current totals. A disconnected cycle has no root and stays invalid.
    fn recalculate(&mut self, mut stack: Vec<(u64, bool)>, limit: Option<&HashSet<u64>>) {
        while let Some((id, visited)) = stack.pop() {
            let d = &self.dirs[&id];
            if d.branch.is_none() {
                continue;
            }
            if visited {
                let value = self.aggregate(id).unwrap_or_default();
                if let Some(b) = &mut self.dirs.get_mut(&id).unwrap().branch {
                    b.rollup = value;
                }
            } else {
                stack.push((id, true));
                stack.extend(
                    d.children()
                        .iter()
                        .filter(|c| limit.is_none_or(|s| s.contains(c)))
                        .map(|&c| (c, false)),
                );
            }
        }
    }

    fn ancestors(&self, mut id: u64, affected: &mut HashSet<u64>) {
        while id != 0 && affected.insert(id) {
            let Some(d) = self.dirs.get(&id) else {
                break;
            };
            id = d.parent;
        }
    }

    // The common case (file edits/creates/deletes) touches no directory
    // edges. Propagate only the difference, even for a very wide ancestor.
    fn adjust(&mut self, mut id: u64, new: &Directory) -> Option<()> {
        let node = self.dirs.get_mut(&id)?;
        let (bytes, files) = (node.bytes, node.files);
        node.bytes = new.bytes;
        node.files = new.files;
        while id != 0 {
            let d = self.dirs.get_mut(&id)?;
            if let Some(b) = &mut d.branch {
                if b.rollup.nodes == 0 {
                    break;
                }
                b.rollup.bytes = b.rollup.bytes.checked_sub(bytes)?.checked_add(new.bytes)?;
                b.rollup.files = b.rollup.files.checked_sub(files)?.checked_add(new.files)?;
            }
            id = d.parent;
        }
        Some(())
    }

    // Apply a whole journal batch together, so neither half of a move can
    // publish an intermediate total. On an inconsistent graph discard the table.
    pub(super) fn replace(&mut self, mut updates: HashMap<u64, Directory>) -> Option<bool> {
        // Writes of the snapshot itself must not cause an endless save loop.
        // A metadata-only event still invalidates client entries and triggers
        // a fresh caller access check, but need not rewrite the same table.
        updates.retain(|id, new| {
            let Some(old) = self.dirs.get(id) else {
                return new.present;
            };
            old.bytes != new.bytes
                || old.files != new.files
                || old.present != new.present
                || old.incomplete != new.incomplete
                || old.children() != new.children()
        });
        if updates.is_empty() {
            return Some(false);
        }
        if updates.iter().all(|(id, new)| {
            self.dirs.get(id).is_some_and(|old| {
                old.present
                    && new.present
                    && !old.incomplete
                    && !new.incomplete
                    && old.children() == new.children()
            })
        }) {
            for (id, new) in updates {
                self.adjust(id, &new)?;
            }
            return Some(true);
        }
        let mut affected = HashSet::new();
        for &id in updates.keys() {
            self.ancestors(id, &mut affected);
        }
        let mut edges = Vec::new();
        for (id, mut new) in updates {
            if id == 0 {
                return None;
            }
            let old = self.dirs.remove(&id).unwrap_or_default();
            new.parent = old.parent;
            for child in old.children() {
                self.dirs.get_mut(child)?.parent = 0;
            }
            new.compact();
            edges.extend(new.children().iter().map(|&c| (id, c)));
            self.dirs.insert(id, new);
        }
        for (parent, child) in edges {
            if child == 0 {
                return None;
            }
            let node = self.dirs.entry(child).or_default();
            if node.parent != 0 {
                return None;
            }
            node.parent = parent;
        }
        for &id in &affected {
            if let Some(node) = self.dirs.get_mut(&id) {
                if let Some(b) = &mut node.branch {
                    b.rollup = Rollup::default();
                }
                if node.parent == 0 && !node.present && node.branch.is_none() {
                    self.dirs.remove(&id);
                }
            }
        }
        if self.dirs.len() > MAX_DIRS {
            return None;
        }
        let roots = affected
            .iter()
            .filter_map(|id| {
                self.dirs
                    .get(id)
                    .filter(|d| d.parent == 0)
                    .map(|_| (*id, false))
            })
            .collect();
        self.recalculate(roots, Some(&affected));
        Some(true)
    }

    // Copy only the IDs needed for the caller's access checks. No table
    // lock survives a filesystem call. Reject over-budget trees in O(1).
    pub(super) fn plan(
        &self,
        id: u64,
        budget: usize,
        dirty: &HashSet<u64>,
        pending: &HashSet<u64>,
    ) -> Option<(Total, Vec<u64>)> {
        let cached = self.dirs.get(&id)?.total();
        if cached.nodes == 0 || cached.nodes as usize > budget {
            return None;
        }
        let mut ids = Vec::with_capacity(cached.nodes as usize);
        ids.push(id);
        let mut i = 0;
        while i < ids.len() {
            let current = ids[i];
            if dirty.contains(&current) || pending.contains(&current) {
                return None;
            }
            let node = self.dirs.get(&current)?;
            if ids.len() + node.children().len() > cached.nodes as usize {
                return None;
            }
            ids.extend_from_slice(node.children());
            i += 1;
        }
        (ids.len() == cached.nodes as usize).then_some((
            Total {
                id,
                bytes: cached.bytes,
                files: cached.files,
            },
            ids,
        ))
    }
}
