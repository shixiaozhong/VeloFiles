//! V3 names are not sufficient to reconstruct every delete. Resolve the
//! affected parents by full ID, then reconcile their actual directory entries.
//! Descendants have path-derived keys and must be regenerated after a move.
use super::*;
use crate::volume::{NTFS_ROOT_FRN, stable_path_frn};
use std::os::windows::fs::MetadataExt;
use std::path::PathBuf;

#[derive(Default)]
pub(super) struct Delta {
    pub parents: HashSet<Id>,
    pub removed: HashSet<Id>,
    pub created: HashSet<Id>,
}

pub(crate) fn catch_up_names(
    v: &mut VolumeIndex,
    until: i64,
    active: &dyn Fn() -> bool,
) -> Option<usize> {
    let serial = v.refs_serial?;
    let (changes, next) = journal::names(&v.root, v.journal_id, v.next_usn, until, active)?;
    if !changes.parents.is_empty() {
        let hint = root_handle(&v.root)?;
        if directory(&hint)?.0 != serial {
            return None;
        }
        let mut targets = HashMap::new();
        for id in changes.parents.union(&changes.created) {
            if !active() {
                return None;
            }
            if changes.removed.contains(id) {
                continue;
            }
            let path = journal::path(&hint, serial, *id, &v.root)?;
            let mut key = NTFS_ROOT_FRN;
            let mut depth = 0;
            let mut skip = false;
            for part in path[v.root.len()..].split('\\').filter(|s| !s.is_empty()) {
                if crate::ntfs::skip_search_name(part) {
                    skip = true;
                    break;
                }
                key = stable_path_frn(key, part);
                depth += 1;
            }
            if !skip && depth <= 26 {
                targets.insert(
                    key,
                    (PathBuf::from(path), depth, changes.created.contains(id)),
                );
            }
        }
        reconcile(v, targets, active)?;
    }
    v.next_usn = next;
    Some(changes.parents.len())
}

fn reconcile(
    v: &mut VolumeIndex,
    targets: HashMap<u64, (PathBuf, u32, bool)>,
    active: &dyn Fn() -> bool,
) -> Option<()> {
    if targets.is_empty() {
        return Some(());
    }
    let mut old_children: HashMap<u64, Vec<u64>> = HashMap::new();
    for (&key, dir) in &v.dirs {
        old_children.entry(dir.parent_frn()).or_default().push(key);
    }
    let mut pending = targets
        .iter()
        .map(|(&key, (path, depth, new))| (key, path.clone(), *depth, *new))
        .collect::<Vec<_>>();
    // Process a recreated ancestor before explicit descendant targets
    // so its recursive walk wins even if the same keys existed before.
    pending.sort_unstable_by_key(|(_, _, depth, _)| std::cmp::Reverse(*depth));
    let mut visited = HashSet::new();
    let mut entries = HashMap::new();
    let mut removed = Vec::new();
    while let Some((parent, path, depth, new)) = pending.pop() {
        if !active() {
            return None;
        }
        if !visited.insert(parent) {
            continue;
        }
        if visited.len() > 32768 {
            return None;
        }
        if std::fs::symlink_metadata(&path).ok()?.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0
            != 0
        {
            return None;
        }
        for item in std::fs::read_dir(&path).ok()? {
            let e = item.ok()?;
            let name = e.file_name().into_string().ok()?;
            if crate::ntfs::skip_search_name(&name) {
                continue;
            }
            let meta = e.metadata().ok()?;
            if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
                continue;
            }
            let key = stable_path_frn(parent, &name);
            let is_dir = meta.is_dir();
            if is_dir && depth < 26 && (new || !v.dirs.contains_key(&key)) {
                pending.push((key, e.path(), depth + 1, true));
            }
            if entries.insert(key, (parent, name, is_dir)).is_some() || entries.len() > 262144 {
                return None;
            }
        }
        if let Some(old) = old_children.get(&parent) {
            for &child in old {
                if new
                    || !entries.get(&child).is_some_and(|e| e.2)
                    || targets.get(&child).is_some_and(|t| t.2)
                {
                    removed.push(child);
                }
            }
        }
    }
    clear_children(v, &old_children, removed, visited);
    for (id, (parent, name, is_dir)) in entries {
        v.upsert(id, parent, name, is_dir);
    }
    Some(())
}

pub(crate) fn clear_children(
    v: &mut VolumeIndex,
    old_children: &HashMap<u64, Vec<u64>>,
    mut removed: Vec<u64>,
    mut visited: HashSet<u64>,
) {
    // Traverse only removed namespaces. Deleting a stale parent alone would
    // resurrect old children if that name were recreated later.
    let mut cleared = HashSet::new();
    while let Some(dir) = removed.pop() {
        if cleared.insert(dir)
            && let Some(children) = old_children.get(&dir)
        {
            removed.extend(children);
        }
    }
    visited.extend(cleared);
    let stale = v
        .records()
        .filter_map(|(id, r)| visited.contains(&r.parent_frn()).then_some(id))
        .collect::<Vec<_>>();
    for id in stale {
        v.remove(id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rename_rebuilds_descendants_and_preserves_siblings() {
        let root = std::env::temp_dir().join(format!("vf-names-{}", std::process::id()));
        std::fs::create_dir(&root).unwrap();
        let new = root.join("after");
        std::fs::create_dir(&new).unwrap();
        std::fs::write(new.join("file"), b"abc").unwrap();
        let mut v = VolumeIndex::new(root.to_string_lossy().into_owned());
        v.upsert_relative_path(r"before\file", false);
        v.upsert_relative_path(r"before\deep\old", false);
        reconcile(
            &mut v,
            HashMap::from([(NTFS_ROOT_FRN, (root.clone(), 0, false))]),
            &|| true,
        )
        .unwrap();
        std::fs::remove_file(new.join("file")).unwrap();
        std::fs::remove_dir(new).unwrap();
        std::fs::remove_dir(root).unwrap();
        assert_eq!(v.live_count, 2);
        assert!(
            v.records()
                .all(|(_, r)| v.resolve_paths(r).unwrap().0.contains("after"))
        );
    }
}
