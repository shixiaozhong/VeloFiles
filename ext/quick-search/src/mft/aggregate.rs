//! Keep only direct directory entries and a compact recursive count. Zero nodes
//! means that a complete answer cannot be certified (including cycles).
use super::{Directory, HashMap, HashSet, Key, MAX_DIRS, Table, Total};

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
pub(super) struct Branch<I> {
    pub(super) children: Vec<I>,
    rollup: Rollup,
}

impl<I: Key> Directory<I> {
    pub(super) fn with_children(children: Vec<I>) -> Self {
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
    pub(super) fn children(&self) -> &[I] {
        self.branch.as_ref().map_or(&[], |b| b.children.as_slice())
    }
    pub(super) fn add_child(&mut self, id: I) {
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

#[cfg(windows)]
type CheckPlan<I> = (Total<I>, Vec<I>, Vec<(I, Vec<I>)>);

impl<I: Key, S> Table<I, S> {
    // Only ReFS can fill missing direct file totals with a caller-side read.
    // Missing nodes, dirty subtrees and malformed edges remain ineligible.
    #[cfg(windows)]
    pub(super) fn checked_plan(
        &self,
        id: I,
        budget: usize,
        dirty: &HashSet<I>,
        pending: &HashSet<I>,
        allow_gaps: bool,
    ) -> Option<CheckPlan<I>> {
        if !allow_gaps || self.subtree_len(id) > 0 {
            return self
                .plan(id, budget, dirty, pending)
                .map(|(total, ids)| (total, ids, Vec::new()));
        }
        let mut total = Total {
            id,
            bytes: 0,
            files: 0,
        };
        let mut ids = vec![id];
        let mut gaps = Vec::new();
        let mut pos = 0;
        while pos < ids.len() {
            let key = ids[pos];
            let node = self.dirs.get(&key)?;
            if !node.present
                || dirty.contains(&key)
                || pending.contains(&key)
                || ids.len() + node.children().len() > budget
                || node.children().contains(&id)
            {
                return None;
            }
            if node.incomplete {
                if gaps.len() >= 1024 {
                    return None;
                }
                gaps.push((key, node.children().to_vec()));
            } else {
                total.bytes = total.bytes.checked_add(node.bytes)?;
                total.files = total.files.checked_add(node.files)?;
            }
            ids.extend_from_slice(node.children());
            pos += 1;
        }
        (!gaps.is_empty()).then_some((total, ids, gaps))
    }

    pub(super) fn index(&mut self) -> Option<()> {
        let mut edges = Vec::new();
        for (&id, node) in &mut self.dirs {
            if id == I::default() {
                return None;
            }
            node.compact();
            node.parent = I::default();
            edges.extend(node.children().iter().map(|&child| (id, child)));
        }
        for (parent, child) in edges {
            let entry = self.dirs.get_mut(&child)?;
            if entry.parent != I::default() {
                return None;
            }
            entry.parent = parent;
        }
        let roots = self
            .dirs
            .iter()
            .filter_map(|(&id, d)| (d.parent == I::default()).then_some(id));
        let stack = roots.map(|id| (id, false)).collect();
        self.recalculate(stack, None);
        Some(())
    }

    fn aggregate(&self, id: I) -> Option<Rollup> {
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
    fn recalculate(&mut self, mut stack: Vec<(I, bool)>, limit: Option<&HashSet<I>>) {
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

    fn ancestors(&self, mut id: I, affected: &mut HashSet<I>) {
        while id != I::default() && affected.insert(id) {
            let Some(d) = self.dirs.get(&id) else {
                break;
            };
            id = d.parent;
        }
    }

    // The common case (file edits/creates/deletes) touches no directory
    // edges. Propagate only the difference, even for a very wide ancestor.
    fn adjust(&mut self, mut id: I, new: &Directory<I>) -> Option<()> {
        let node = self.dirs.get_mut(&id)?;
        let (bytes, files) = (node.bytes, node.files);
        node.bytes = new.bytes;
        node.files = new.files;
        while id != I::default() {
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
    pub(super) fn replace(&mut self, mut updates: HashMap<I, Directory<I>>) -> Option<bool> {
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
            if id == I::default() {
                return None;
            }
            let old = self.dirs.remove(&id).unwrap_or_default();
            new.parent = old.parent;
            for child in old.children() {
                self.dirs.get_mut(child)?.parent = I::default();
            }
            new.compact();
            edges.extend(new.children().iter().map(|&c| (id, c)));
            self.dirs.insert(id, new);
        }
        for (parent, child) in edges {
            if child == I::default() {
                return None;
            }
            let node = self.dirs.entry(child).or_default();
            if node.parent != I::default() {
                return None;
            }
            node.parent = parent;
        }
        for &id in &affected {
            if let Some(node) = self.dirs.get_mut(&id) {
                if let Some(b) = &mut node.branch {
                    b.rollup = Rollup::default();
                }
                if node.parent == I::default() && !node.present && node.branch.is_none() {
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
                    .filter(|d| d.parent == I::default())
                    .map(|_| (*id, false))
            })
            .collect();
        self.recalculate(roots, Some(&affected));
        Some(true)
    }

    #[cfg(windows)]
    pub(super) fn subtree_len(&self, id: I) -> usize {
        self.dirs.get(&id).map_or(0, |n| n.total().nodes as usize)
    }

    // Copy only the IDs needed for the caller's access checks. No table
    // lock survives a filesystem call. Reject over-budget trees in O(1).
    pub(super) fn plan(
        &self,
        id: I,
        budget: usize,
        dirty: &HashSet<I>,
        pending: &HashSet<I>,
    ) -> Option<(Total<I>, Vec<I>)> {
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
