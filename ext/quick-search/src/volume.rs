//! Compact arena-backed in-memory volume representation shared by NTFS MFT,
//! ReFS/non-NTFS fixed drives, and non-elevated fallback indexers.
//!
//! Designed for 2M–5M+ files with minimal resident memory:
//! - Every filename lives contiguously in a single `Vec<u8>` arena (zero per-file heap allocations).
//! - Each [`FileRecord`] is exactly 16 bytes (`parent_frn: u64`, `name_off: u32`, `name_len: u16`, `flags: u16`).
//! - No duplicate `name_lower` copy is stored; ASCII case-insensitive matching runs on the fly.
//! - Chinese pinyin initials are stored in a sparse side-table only for entries containing CJK chars.

use std::collections::HashMap;

use crate::pinyin_util::pinyin_initials;

/// 48-bit NTFS file reference number mask (strips the 16-bit reuse sequence number).
pub const FRN_MASK: u64 = 0x0000_FFFF_FFFF_FFFF;

/// Well-known NTFS root directory MFT record number.
pub const NTFS_ROOT_FRN: u64 = 5;

const FLAG_IS_DIR: u16 = 1 << 0;
const FLAG_DELETED: u16 = 1 << 1;
const FLAG_HAS_PINYIN: u16 = 1 << 2;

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

/// Ultra-compact 16-byte file/folder entry stored in the flat scan slice.
///
/// Full paths are NOT stored per file — they are reconstructed on demand from `dirs`
/// only for the top-K search hits.
#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct FileRecord {
    pub parent_frn: u64,
    pub name_off: u32,
    pub name_len: u16,
    pub flags: u16,
}

impl FileRecord {
    #[inline]
    pub fn is_dir(&self) -> bool {
        (self.flags & FLAG_IS_DIR) != 0
    }

    #[inline]
    pub fn is_deleted(&self) -> bool {
        (self.flags & FLAG_DELETED) != 0
    }

    #[inline]
    pub fn has_pinyin(&self) -> bool {
        (self.flags & FLAG_HAS_PINYIN) != 0
    }
}

/// Compact 16-byte directory parent link referencing the shared `name_arena`.
#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct DirNode {
    pub parent_frn: u64,
    pub name_off: u32,
    pub name_len: u16,
    _pad: u16,
}

/// Indexed entries for a single NTFS volume (e.g. `C:\`), ReFS Dev Drive, or fallback root.
#[derive(Debug)]
pub struct VolumeIndex {
    /// Root path without trailing backslash except drive roots (e.g. `"C:\\"`).
    pub root: String,
    /// Lowercased root with trailing backslash for fast prefix filtering.
    pub root_lower_prefix: String,
    /// Contiguous UTF-8 arena holding all file and directory names (zero per-entry heap overhead).
    pub name_arena: Vec<u8>,
    /// Directory FRN -> `(parent_frn, name_off, name_len)` map. Root FRN is [`NTFS_ROOT_FRN`].
    pub dirs: HashMap<u64, DirNode>,
    /// Flat 16-byte-per-entry table scanned linearly in parallel during search.
    pub entries: Vec<FileRecord>,
    /// Lookup from FRN -> `u32` index in `entries` for O(1) USN / watcher incremental updates.
    pub frn_to_idx: HashMap<u64, u32>,
    /// Sparse Chinese pinyin initials map, populated ONLY for entries containing CJK characters.
    pub pinyin_map: HashMap<u32, Box<str>>,
    /// Count of non-deleted entries (O(1) status queries).
    pub live_count: u32,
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
            name_arena: Vec::new(),
            dirs: HashMap::new(),
            entries: Vec::new(),
            frn_to_idx: HashMap::new(),
            pinyin_map: HashMap::new(),
            live_count: 0,
            journal_id: 0,
            next_usn: 0,
        }
    }

    /// Borrows the UTF-8 filename slice for `(off, len)` from the contiguous arena.
    #[inline]
    pub fn slice_name(&self, off: u32, len: u16) -> &str {
        let start = off as usize;
        let end = start + len as usize;
        if end <= self.name_arena.len() {
            // Arena is exclusively populated from valid UTF-8 `&str` bytes.
            unsafe { std::str::from_utf8_unchecked(&self.name_arena[start..end]) }
        } else {
            ""
        }
    }

    /// Borrows the filename of a [`FileRecord`].
    #[inline]
    pub fn record_name(&self, rec: &FileRecord) -> &str {
        self.slice_name(rec.name_off, rec.name_len)
    }

    /// Looks up optional precomputed Chinese pinyin initials for entry index `idx`.
    #[inline]
    pub fn record_pinyin(&self, idx: usize, rec: &FileRecord) -> Option<&str> {
        if !rec.has_pinyin() {
            return None;
        }
        self.pinyin_map.get(&(idx as u32)).map(|b| b.as_ref())
    }

    #[inline]
    fn push_arena_name(&mut self, name: &str) -> Option<(u32, u16)> {
        let bytes = name.as_bytes();
        let len = u16::try_from(bytes.len()).ok()?;
        let off = u32::try_from(self.name_arena.len()).ok()?;
        self.name_arena.extend_from_slice(bytes);
        Some((off, len))
    }

    /// Inserts or updates a record in this volume.
    pub fn upsert(&mut self, frn: u64, parent_frn: u64, name: String, is_dir: bool) {
        let pinyin_init = pinyin_initials(&name);
        let mut flags: u16 = 0;
        if is_dir {
            flags |= FLAG_IS_DIR;
        }
        if pinyin_init.is_some() {
            flags |= FLAG_HAS_PINYIN;
        }

        if let Some(&idx_u32) = self.frn_to_idx.get(&frn) {
            let idx = idx_u32 as usize;
            if idx < self.entries.len() {
                let existing = self.entries[idx];
                let existing_name = self.slice_name(existing.name_off, existing.name_len);
                let (name_off, name_len) = if existing_name == name.as_str() {
                    (existing.name_off, existing.name_len)
                } else {
                    let Some(pair) = self.push_arena_name(&name) else {
                        return;
                    };
                    pair
                };

                if existing.is_deleted() {
                    self.live_count = self.live_count.saturating_add(1);
                }
                self.entries[idx] = FileRecord {
                    parent_frn,
                    name_off,
                    name_len,
                    flags,
                };
                if let Some(py) = pinyin_init {
                    self.pinyin_map.insert(idx_u32, py);
                } else if existing.has_pinyin() {
                    self.pinyin_map.remove(&idx_u32);
                }
                if is_dir {
                    self.dirs.insert(
                        frn,
                        DirNode {
                            parent_frn,
                            name_off,
                            name_len,
                            _pad: 0,
                        },
                    );
                } else if existing.is_dir() {
                    self.dirs.remove(&frn);
                }
                return;
            }
        }

        let Some((name_off, name_len)) = self.push_arena_name(&name) else {
            return;
        };
        let Ok(idx_u32) = u32::try_from(self.entries.len()) else {
            return;
        };

        self.entries.push(FileRecord {
            parent_frn,
            name_off,
            name_len,
            flags,
        });
        self.frn_to_idx.insert(frn, idx_u32);
        self.live_count = self.live_count.saturating_add(1);
        if let Some(py) = pinyin_init {
            self.pinyin_map.insert(idx_u32, py);
        }
        if is_dir {
            self.dirs.insert(
                frn,
                DirNode {
                    parent_frn,
                    name_off,
                    name_len,
                    _pad: 0,
                },
            );
        }
    }

    /// Marks an entry deleted by FRN (used by real-time USN Journal updates).
    pub fn remove(&mut self, frn: u64) {
        self.dirs.remove(&frn);
        if let Some(&idx_u32) = self.frn_to_idx.get(&frn) {
            let idx = idx_u32 as usize;
            if let Some(slot) = self.entries.get_mut(idx) {
                if !slot.is_deleted() {
                    slot.flags |= FLAG_DELETED;
                    self.live_count = self.live_count.saturating_sub(1);
                }
                if slot.has_pinyin() {
                    slot.flags &= !FLAG_HAS_PINYIN;
                    self.pinyin_map.remove(&idx_u32);
                }
            }
        }
    }

    /// Releases over-allocated Vec and HashMap capacity after a full volume scan finishes.
    pub fn shrink_to_fit(&mut self) {
        self.name_arena.shrink_to_fit();
        self.entries.shrink_to_fit();
        self.dirs.shrink_to_fit();
        self.frn_to_idx.shrink_to_fit();
        self.pinyin_map.shrink_to_fit();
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
            let dir_name = self.slice_name(node.name_off, node.name_len);
            // Skip deleted Windows Recycle Bin or NTFS internal $Extend subtrees.
            if dir_name.eq_ignore_ascii_case("$Recycle.Bin")
                || dir_name.eq_ignore_ascii_case("System Volume Information")
                || (node.parent_frn == NTFS_ROOT_FRN && dir_name.starts_with('$'))
            {
                return None;
            }
            chain.push(dir_name);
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

        let rec_name = self.record_name(rec);
        let mut full = String::with_capacity(parent.len() + rec_name.len() + 2);
        full.push_str(&parent);
        if !full.ends_with('\\') {
            full.push('\\');
        }
        full.push_str(rec_name);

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
