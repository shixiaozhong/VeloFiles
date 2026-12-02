//! Compact in-memory volume representation shared by NTFS MFT and fallback indexers.

use std::collections::HashMap;

use crate::pinyin_util::pinyin_initials;

/// 48-bit NTFS file reference number mask (strips the 16-bit reuse sequence number).
pub const FRN_MASK: u64 = 0x0000_FFFF_FFFF_FFFF;

/// Well-known NTFS root directory MFT record number.
pub const NTFS_ROOT_FRN: u64 = 5;

/// Deterministic 48-bit synthetic FRN derived from `(parent_frn, lowercase_name)`
/// so non-NTFS drives (ReFS / exFAT / FAT32) can upsert and delete paths in O(1).
pub fn stable_path_frn(parent_frn: u64, name: &str) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325 ^ parent_frn.wrapping_mul(0x9e37_79b9_7f4a_7c15);
    for b in name.bytes() {
        h ^= b.to_ascii_lowercase() as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    let masked = h & FRN_MASK;
    if masked <= NTFS_ROOT_FRN {
        masked + 1024
    } else {
        masked
    }
}

/// Lightweight file/folder entry stored in the flat scan slice.
///
/// Full paths are NOT stored per file — they are reconstructed on demand from `dirs`
/// only for the top-K search hits, keeping 1M+ file indexes compact and scan-friendly.
#[derive(Debug, Clone)]
pub struct FileRecord {
    pub parent_frn: u64,
    pub name: Box<str>,
    pub name_lower: Box<str>,
    pub pinyin_init: Option<Box<str>>,
    pub is_dir: bool,
    pub deleted: bool,
}

/// Directory parent link used to reconstruct full paths on demand.
#[derive(Debug, Clone)]
pub struct DirNode {
    pub parent_frn: u64,
    pub name: Box<str>,
}

/// Indexed entries for a single NTFS volume (e.g. `C:\`) or fallback directory root.
#[derive(Debug)]
pub struct VolumeIndex {
    /// Root path without trailing backslash except drive roots (e.g. `"C:\\"` or `"C:\\Users\\Alice\\Desktop"`).
    pub root: String,
    /// Lowercased root with trailing backslash for fast prefix filtering.
    pub root_lower_prefix: String,
    /// Directory FRN -> `(parent_frn, name)` map. Root FRN is [`NTFS_ROOT_FRN`].
    pub dirs: HashMap<u64, DirNode>,
    /// Flat entry table scanned linearly in parallel during search.
    pub entries: Vec<FileRecord>,
    /// Optional lookup from FRN -> index in `entries` for O(1) USN incremental updates.
    pub frn_to_idx: HashMap<u64, usize>,
    /// Active USN Journal ID (0 for non-NTFS / fallback volumes).
    pub journal_id: u64,
    /// Next USN cursor for incremental polling.
    pub next_usn: i64,
}

impl VolumeIndex {
    /// Creates an empty volume rooted at `root`.
    pub fn new(root: String) -> Self {
        let trimmed = root.trim_end_matches(['\\', '/']);
        let normalized_root = if trimmed.len() == 2 && trimmed.as_bytes()[1] == b':' {
            format!("{trimmed}\\")
        } else {
            trimmed.to_owned()
        };
        let mut root_lower_prefix = normalized_root.to_lowercase();
        if !root_lower_prefix.ends_with('\\') {
            root_lower_prefix.push('\\');
        }
        Self {
            root: normalized_root,
            root_lower_prefix,
            dirs: HashMap::new(),
            entries: Vec::new(),
            frn_to_idx: HashMap::new(),
            journal_id: 0,
            next_usn: 0,
        }
    }

    /// Inserts or updates a record in this volume.
    pub fn upsert(&mut self, frn: u64, parent_frn: u64, name: String, is_dir: bool) {
        let name_lower = name.to_lowercase();
        let pinyin_init = pinyin_initials(&name);
        let name_box: Box<str> = name.into_boxed_str();
        let lower_box: Box<str> = name_lower.into_boxed_str();

        if is_dir {
            self.dirs.insert(
                frn,
                DirNode {
                    parent_frn,
                    name: name_box.clone(),
                },
            );
        }

        if let Some(&idx) = self.frn_to_idx.get(&frn) {
            if let Some(slot) = self.entries.get_mut(idx) {
                slot.parent_frn = parent_frn;
                slot.name = name_box;
                slot.name_lower = lower_box;
                slot.pinyin_init = pinyin_init;
                slot.is_dir = is_dir;
                slot.deleted = false;
                return;
            }
        }

        let idx = self.entries.len();
        self.entries.push(FileRecord {
            parent_frn,
            name: name_box,
            name_lower: lower_box,
            pinyin_init,
            is_dir,
            deleted: false,
        });
        self.frn_to_idx.insert(frn, idx);
    }

    /// Marks an entry deleted by FRN (used by real-time USN Journal updates).
    pub fn remove(&mut self, frn: u64) {
        self.dirs.remove(&frn);
        if let Some(&idx) = self.frn_to_idx.get(&frn) {
            if let Some(slot) = self.entries.get_mut(idx) {
                slot.deleted = true;
            }
        }
    }

    /// Upserts a relative path like `repos\BambuStudio\Plater.cpp` into a non-NTFS volume
    /// (used by real-time `ReadDirectoryChangesW` updates on ReFS / exFAT drives).
    pub fn upsert_relative_path(&mut self, rel_path: &str, is_dir: bool) {
        let parts: Vec<&str> = rel_path
            .split(['\\', '/'])
            .filter(|s| !s.is_empty())
            .collect();
        if parts.is_empty() {
            return;
        }
        let mut parent_frn = NTFS_ROOT_FRN;
        for dir_name in &parts[..parts.len() - 1] {
            let dir_frn = stable_path_frn(parent_frn, dir_name);
            if !self.dirs.contains_key(&dir_frn) {
                self.upsert(dir_frn, parent_frn, (*dir_name).to_owned(), true);
            }
            parent_frn = dir_frn;
        }
        let leaf = parts[parts.len() - 1];
        let leaf_frn = stable_path_frn(parent_frn, leaf);
        self.upsert(leaf_frn, parent_frn, leaf.to_owned(), is_dir);
    }

    /// Removes a relative path like `repos\BambuStudio\Plater.cpp` from a non-NTFS volume.
    pub fn remove_relative_path(&mut self, rel_path: &str) {
        let parts: Vec<&str> = rel_path
            .split(['\\', '/'])
            .filter(|s| !s.is_empty())
            .collect();
        if parts.is_empty() {
            return;
        }
        let mut parent_frn = NTFS_ROOT_FRN;
        for dir_name in &parts[..parts.len() - 1] {
            parent_frn = stable_path_frn(parent_frn, dir_name);
        }
        let leaf_frn = stable_path_frn(parent_frn, parts[parts.len() - 1]);
        self.remove(leaf_frn);
    }

    /// Reconstructs `(full_path, parent_dir)` for a record by walking its parent FRN chain.
    ///
    /// Returns `None` if the entry is an orphaned NTFS record whose ancestor chain does not reach root.
    pub fn resolve_paths(&self, rec: &FileRecord) -> Option<(String, String)> {
        let mut chain: Vec<&str> = Vec::with_capacity(8);
        let mut cur = rec.parent_frn;
        let mut hops = 0u32;

        while cur != NTFS_ROOT_FRN {
            hops += 1;
            if hops > 64 {
                return None;
            }
            let node = self.dirs.get(&cur)?;
            // Skip deleted Windows Recycle Bin or NTFS internal $Extend subtrees.
            if node.name.eq_ignore_ascii_case("$Recycle.Bin")
                || node.name.eq_ignore_ascii_case("System Volume Information")
                || (node.parent_frn == NTFS_ROOT_FRN && node.name.starts_with('$'))
            {
                return None;
            }
            chain.push(&node.name);
            if node.parent_frn == cur {
                return None;
            }
            cur = node.parent_frn;
        }

        let base = self.root.trim_end_matches('\\');
        let mut parent = String::with_capacity(base.len() + chain.len() * 16 + 8);
        parent.push_str(base);
        if chain.is_empty() {
            if base.len() == 2 && base.as_bytes()[1] == b':' {
                parent.push('\\');
            }
        } else {
            for seg in chain.iter().rev() {
                parent.push('\\');
                parent.push_str(seg);
            }
        }

        let mut full = String::with_capacity(parent.len() + rec.name.len() + 2);
        full.push_str(&parent);
        if !full.ends_with('\\') {
            full.push('\\');
        }
        full.push_str(&rec.name);

        Some((full, parent))
    }

    /// Computes a path & artifact quality adjustment so user files rank above deep OS cache,
    /// build artifacts (`.obj`, `.idx`, `.pdb`), and runtime `.dll` noise.
    pub fn path_rank_adjustment(full_path: &str) -> i32 {
        let lower = full_path.to_lowercase();
        let mut adj = 0i32;

        if lower.contains("\\windows\\winsxs\\")
            || lower.contains("\\windows\\servicing\\")
            || lower.contains("\\windows\\assembly\\")
            || lower.contains("\\windows\\systemapps\\")
        {
            adj -= 320;
        } else if lower.contains("\\node_modules\\")
            || lower.contains("\\.git\\")
            || lower.contains("\\.cache\\")
            || lower.contains("\\appdata\\local\\temp\\")
            || lower.contains("\\appdata\\local\\packages\\")
            || lower.contains("\\target\\debug\\")
            || lower.contains("\\target\\release\\")
            || lower.contains("\\build-ninja\\")
            || lower.contains("\\cmakefiles\\")
            || lower.contains("\\program files\\")
            || lower.contains("\\program files (x86)\\")
            || lower.contains("\\perl\\lib\\")
        {
            adj -= 140;
        } else if lower.contains("\\desktop\\")
            || lower.contains("\\documents\\")
            || lower.contains("\\downloads\\")
        {
            adj += 45;
        }

        // Demote runtime binaries and compiler/indexer artifacts so source files & apps rank higher.
        if let Some(dot) = lower.rfind('.') {
            let ext = &lower[dot + 1..];
            if matches!(
                ext,
                "dll" | "sys" | "mui" | "cat" | "winmd" | "tlb" | "rll" | "obj" | "o" | "idx" | "pdb" | "ilk" | "pyc" | "lib" | "exp"
            ) {
                adj -= 160;
            }
        }

        // Slightly prefer shallower paths.
        let depth = full_path.bytes().filter(|&b| b == b'\\').count() as i32;
        adj - (depth.min(16) * 4)
    }
}
