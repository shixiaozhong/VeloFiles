//! Compact arena-backed in-memory volume representation shared by NTFS MFT,
//! ReFS/non-NTFS fixed drives, and non-elevated fallback indexers.
//!
//! Designed for 2M–5M+ files with minimal resident memory:
//! - Every filename lives contiguously in a single `Vec<u8>` arena (zero per-file heap allocations).
//! - Each [`FileRecord`] is exactly 12 bytes (`name_off: u32`, 48-bit `parent_frn`, 12-bit `name_len` + 4-bit flags).
//! - FRN-to-index lookup uses a compact 10-byte-per-entry sorted [`FrnEntry`] table (no 4M-bucket HashMap overhead)
//!   paired with a tiny `frn_delta` map for post-scan incremental USN inserts.
//! - No duplicate `name_lower` copy is stored; ASCII case-insensitive matching runs on the fly.
//! - Chinese pinyin initials are stored in a sparse side-table only for entries containing CJK chars.

use std::collections::HashMap;

use crate::pinyin_util::pinyin_initials;

/// 48-bit NTFS file reference number mask (strips the 16-bit reuse sequence number).
pub const FRN_MASK: u64 = 0x0000_FFFF_FFFF_FFFF;

/// Well-known NTFS root directory MFT record number.
pub const NTFS_ROOT_FRN: u64 = 5;

const NAME_LEN_MASK: u16 = 0x0FFF;
const FLAG_IS_DIR: u16 = 1 << 12;
const FLAG_DELETED: u16 = 1 << 13;
const FLAG_HAS_PINYIN: u16 = 1 << 14;

/// Compact 10-byte `(48-bit FRN, 32-bit entry index)` slot with zero alignment padding.
#[derive(Debug, Clone, Copy)]
pub struct FrnEntry([u8; 10]);

impl FrnEntry {
    #[inline]
    pub fn new(frn: u64, idx: u32) -> Self {
        let f = frn.to_le_bytes();
        let i = idx.to_le_bytes();
        Self([f[0], f[1], f[2], f[3], f[4], f[5], i[0], i[1], i[2], i[3]])
    }

    #[inline]
    pub fn frn(self) -> u64 {
        Self::unpack(&self.0)
    }
    fn unpack(b: &[u8]) -> u64 {
        u64::from_le_bytes([b[0], b[1], b[2], b[3], b[4], b[5], 0, 0])
    }

    #[inline]
    pub fn idx(self) -> u32 {
        u32::from_le_bytes([self.0[6], self.0[7], self.0[8], self.0[9]])
    }
}

const _: () = assert!(std::mem::size_of::<FrnEntry>() == 10);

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

/// Ultra-compact 12-byte file/folder entry stored in the flat scan slice.
///
/// Full paths are NOT stored per file — they are reconstructed on demand from `dirs`
/// when filtering by path or ranking top filename matches.
#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct FileRecord {
    pub name_off: u32,
    parent_lo: u32,
    parent_hi: u16,
    len_and_flags: u16,
}

const _: () = assert!(std::mem::size_of::<FileRecord>() == 12);

impl FileRecord {
    #[inline]
    pub fn new(parent_frn: u64, name_off: u32, name_len: u16, flags: u16) -> Self {
        let p = parent_frn & FRN_MASK;
        Self {
            name_off,
            parent_lo: p as u32,
            parent_hi: (p >> 32) as u16,
            len_and_flags: (name_len & NAME_LEN_MASK) | (flags & !NAME_LEN_MASK),
        }
    }

    #[inline]
    pub fn parent_frn(&self) -> u64 {
        (self.parent_lo as u64) | ((self.parent_hi as u64) << 32)
    }

    #[inline]
    pub fn name_len(&self) -> u16 {
        self.len_and_flags & NAME_LEN_MASK
    }

    #[inline]
    pub fn is_dir(&self) -> bool {
        (self.len_and_flags & FLAG_IS_DIR) != 0
    }

    #[inline]
    pub fn is_deleted(&self) -> bool {
        (self.len_and_flags & FLAG_DELETED) != 0
    }

    #[inline]
    pub fn has_pinyin(&self) -> bool {
        (self.len_and_flags & FLAG_HAS_PINYIN) != 0
    }
}

/// Compact 12-byte directory parent link referencing the shared `name_arena`.
#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct DirNode {
    pub name_off: u32,
    parent_lo: u32,
    parent_hi: u16,
    pub name_len: u16,
}

const _: () = assert!(std::mem::size_of::<DirNode>() == 12);

impl DirNode {
    #[inline]
    pub fn new(parent_frn: u64, name_off: u32, name_len: u16) -> Self {
        let p = parent_frn & FRN_MASK;
        Self {
            name_off,
            parent_lo: p as u32,
            parent_hi: (p >> 32) as u16,
            name_len,
        }
    }

    #[inline]
    pub fn parent_frn(&self) -> u64 {
        (self.parent_lo as u64) | ((self.parent_hi as u64) << 32)
    }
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
    /// Flat 12-byte-per-entry table scanned linearly in parallel during search.
    pub entries: Vec<FileRecord>,
    /// Sorted 10-byte-per-entry `(FRN, idx)` table built once per volume scan for low-RAM O(log N) USN lookups.
    pub frn_sorted: Vec<FrnEntry>,
    // When file records are already in FRN order the slot is implicit.
    pub(crate) dense: Vec<[u8; 6]>,
    // Bounded direct-mapped interner, discarded before publishing the volume.
    intern: Vec<u32>,
    /// Tiny post-scan incremental FRN -> `u32` overlay for live USN / watcher creates.
    pub frn_delta: HashMap<u64, u32>,
    /// Sparse Chinese pinyin initials map, populated ONLY for entries containing CJK characters.
    pub pinyin_map: HashMap<u32, Box<str>>,
    /// Count of non-deleted entries (O(1) status queries).
    pub live_count: u32,
    /// Active USN Journal ID (0 for non-NTFS / fallback volumes).
    pub journal_id: u64,
    /// Next USN cursor for incremental polling.
    pub next_usn: i64,
    /// ReFS uses an independent V3 size journal and 128-bit file identifiers.
    pub(crate) refs_serial: Option<u64>,
    pub(crate) sizes_only: bool,
    #[cfg(windows)]
    pub(crate) recovery: Option<crate::recovery::Recovery>,
    #[cfg(feature = "service-tests")]
    pub restored_search: bool,
    pub(crate) size_changes: crate::size_changes::History,
}

impl VolumeIndex {
    pub fn is_resyncing(&self) -> bool {
        #[cfg(windows)]
        {
            self.recovery.is_some()
        }
        #[cfg(not(windows))]
        {
            false
        }
    }

    pub fn resyncing_roots(volumes: &[Self]) -> Option<Vec<String>> {
        let roots: Vec<_> = volumes
            .iter()
            .filter(|v| v.is_resyncing())
            .map(|v| v.root.clone())
            .collect();
        (!roots.is_empty()).then_some(roots)
    }

    pub fn release_sizes(&mut self) {
        self.size_changes = Default::default();
    }

    /// Creates an empty volume rooted at `root`.
    pub fn new(root: String) -> Self {
        let trimmed = root.trim_end_matches(['\\', '/']);
        let normalized_root = if trimmed.len() == 2 && trimmed.as_bytes()[1] == b':' {
            format!("{trimmed}\\")
        } else {
            trimmed.to_owned()
        };
        let mut root_lower_prefix = normalized_root.replace('/', "\\").to_lowercase();
        if !root_lower_prefix.ends_with('\\') {
            root_lower_prefix.push('\\');
        }
        Self {
            root: normalized_root,
            root_lower_prefix,
            name_arena: Vec::new(),
            dirs: HashMap::new(),
            entries: Vec::new(),
            frn_sorted: Vec::new(),
            dense: Vec::new(),
            intern: Vec::new(),
            frn_delta: HashMap::new(),
            pinyin_map: HashMap::new(),
            live_count: 0,
            journal_id: 0,
            next_usn: 0,
            refs_serial: None,
            sizes_only: false,
            #[cfg(windows)]
            recovery: None,
            #[cfg(feature = "service-tests")]
            restored_search: false,
            size_changes: Default::default(),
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
        self.slice_name(rec.name_off, rec.name_len())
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
        if bytes.len() > NAME_LEN_MASK as usize {
            return None;
        }
        let len = bytes.len() as u16;
        let off = u32::try_from(self.name_arena.len()).ok()?;
        // Avoid doubling a multi-million-entry arena on the first live rename.
        if self.name_arena.len() + bytes.len() > self.name_arena.capacity()
            && self.name_arena.len() >= 1024 * 1024
        {
            self.name_arena
                .reserve_exact((self.name_arena.len() / 16).clamp(64 * 1024, 4 * 1024 * 1024));
        }
        self.name_arena.extend_from_slice(bytes);
        Some((off, len))
    }

    #[inline]
    fn lookup_frn(&self, frn: u64) -> Option<u32> {
        let masked = frn & FRN_MASK;
        if !self.frn_delta.is_empty()
            && let Some(&idx) = self.frn_delta.get(&masked)
        {
            return Some(idx);
        }
        if !self.dense.is_empty() {
            return self
                .dense
                .binary_search_by_key(&masked, |bytes| FrnEntry::unpack(bytes))
                .ok()
                .map(|n| n as u32);
        }
        if !self.frn_sorted.is_empty()
            && let Ok(pos) = self.frn_sorted.binary_search_by_key(&masked, |e| e.frn())
        {
            return Some(self.frn_sorted[pos].idx());
        }
        None
    }

    fn bulk_name(&mut self, name: &str) -> Option<(u32, u16)> {
        use std::hash::BuildHasher;
        if self.entries.len() < 4096 || name.len() < 4 {
            return self.push_arena_name(name);
        }
        if self.intern.is_empty() {
            self.intern.resize(1 << 17, u32::MAX);
        }
        let slot = self.dirs.hasher().hash_one(name) as usize & (self.intern.len() - 1);
        let prev = self.intern[slot] as usize;
        if let Some(rec) = self.entries.get(prev)
            && self.record_name(rec) == name
        {
            return Some((rec.name_off, rec.name_len()));
        }
        self.intern[slot] = self.entries.len().try_into().ok()?;
        self.push_arena_name(name)
    }

    #[cfg(windows)]
    pub(crate) fn unique_ids(&self) -> bool {
        self.dense.windows(2).all(|w| w[0] != w[1])
            && self.frn_sorted.windows(2).all(|w| w[0].frn() != w[1].frn())
    }

    #[cfg(windows)]
    pub(crate) fn records(&self) -> impl Iterator<Item = (u64, &FileRecord)> {
        // Merge only the small update overlay. A checkpoint stays ordered
        // even after inserts, without sorting a second copy of the base.
        let mut base = self
            .dense
            .iter()
            .enumerate()
            .map(|(idx, id)| (FrnEntry::unpack(id), idx))
            .chain(self.frn_sorted.iter().map(|e| (e.frn(), e.idx() as usize)))
            .peekable();
        let mut extra: Vec<_> = self
            .frn_delta
            .iter()
            .map(|(&id, &idx)| (id, idx as usize))
            .collect();
        extra.sort_unstable_by_key(|r| r.0);
        let mut extra = extra.into_iter().peekable();
        std::iter::from_fn(move || match (base.peek(), extra.peek()) {
            (Some(a), Some(b)) if b.0 < a.0 => extra.next(),
            (None, _) => extra.next(),
            _ => base.next(),
        })
        .filter_map(|(id, idx)| {
            self.entries
                .get(idx)
                .filter(|r| !r.is_deleted())
                .map(|rec| (id, rec))
        })
    }

    #[cfg(all(windows, feature = "service-tests"))]
    pub fn search_payload(&self) -> (usize, usize, usize) {
        let names = self
            .entries
            .iter()
            .map(|rec| rec.name_len() as usize)
            .sum::<usize>();
        let actual = self.name_arena.capacity()
            + self.entries.capacity() * 12
            + self.dense.capacity() * 6
            + self.frn_sorted.capacity() * 10;
        (
            actual,
            names + self.entries.len() * 22,
            self.name_arena.len(),
        )
    }

    /// Fast bulk append used during initial MFT / directory volume scan (avoids building a 4M-bucket HashMap).
    ///
    /// Call [`finalize_scan`](Self::finalize_scan) once all initial records have been pushed.
    pub fn push_bulk(&mut self, frn: u64, parent_frn: u64, name: &str, is_dir: bool) {
        let Some((name_off, name_len)) = self.bulk_name(name) else {
            return;
        };
        let Ok(idx_u32) = u32::try_from(self.entries.len()) else {
            return;
        };
        let pinyin_init = pinyin_initials(name);
        let mut flags: u16 = 0;
        if is_dir {
            flags |= FLAG_IS_DIR;
        }
        if pinyin_init.is_some() {
            flags |= FLAG_HAS_PINYIN;
        }
        let masked_frn = frn & FRN_MASK;
        self.entries
            .push(FileRecord::new(parent_frn, name_off, name_len, flags));
        // MFT and restored snapshots usually arrive in file-number order.
        // Materialize positions only if enumeration breaks that invariant.
        if self.frn_sorted.is_empty()
            && self
                .dense
                .last()
                .is_none_or(|last| FrnEntry::unpack(last) <= masked_frn)
        {
            self.dense
                .push(masked_frn.to_le_bytes()[..6].try_into().unwrap());
        } else {
            if !self.dense.is_empty() {
                self.frn_sorted.extend(
                    std::mem::take(&mut self.dense)
                        .into_iter()
                        .enumerate()
                        .map(|(idx, id)| FrnEntry::new(FrnEntry::unpack(&id), idx as u32)),
                );
            }
            self.frn_sorted.push(FrnEntry::new(masked_frn, idx_u32));
        }
        self.live_count = self.live_count.saturating_add(1);
        if let Some(py) = pinyin_init {
            self.pinyin_map.insert(idx_u32, py);
        }
        if is_dir {
            self.dirs
                .insert(masked_frn, DirNode::new(parent_frn, name_off, name_len));
        }
    }

    /// Finalizes the sorted FRN table after initial bulk scan and releases all excess capacity.
    pub fn finalize_scan(&mut self) {
        self.frn_sorted.sort_unstable_by_key(|e| e.frn());
        self.intern = Vec::new();
        self.shrink_to_fit();
    }

    /// Inserts or updates a record in this volume.
    pub fn upsert(&mut self, frn: u64, parent_frn: u64, name: String, is_dir: bool) {
        let masked_frn = frn & FRN_MASK;
        let pinyin_init = pinyin_initials(&name);
        let mut flags: u16 = 0;
        if is_dir {
            flags |= FLAG_IS_DIR;
        }
        if pinyin_init.is_some() {
            flags |= FLAG_HAS_PINYIN;
        }

        if let Some(idx_u32) = self.lookup_frn(masked_frn) {
            let idx = idx_u32 as usize;
            if idx < self.entries.len() {
                let existing = self.entries[idx];
                let existing_name = self.slice_name(existing.name_off, existing.name_len());
                let (name_off, name_len) = if existing_name == name.as_str() {
                    (existing.name_off, existing.name_len())
                } else {
                    let Some(pair) = self.push_arena_name(&name) else {
                        return;
                    };
                    pair
                };

                if existing.is_deleted() {
                    self.live_count = self.live_count.saturating_add(1);
                }
                self.entries[idx] = FileRecord::new(parent_frn, name_off, name_len, flags);
                if let Some(py) = pinyin_init {
                    self.pinyin_map.insert(idx_u32, py);
                } else if existing.has_pinyin() {
                    self.pinyin_map.remove(&idx_u32);
                }
                if is_dir {
                    self.dirs
                        .insert(masked_frn, DirNode::new(parent_frn, name_off, name_len));
                } else if existing.is_dir() {
                    self.dirs.remove(&masked_frn);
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

        if self.entries.len() == self.entries.capacity() && self.entries.len() >= 4096 {
            self.entries
                .reserve_exact((self.entries.len() / 32).clamp(512, 32768));
        }
        self.entries
            .push(FileRecord::new(parent_frn, name_off, name_len, flags));
        self.frn_delta.insert(masked_frn, idx_u32);
        self.live_count = self.live_count.saturating_add(1);
        if let Some(py) = pinyin_init {
            self.pinyin_map.insert(idx_u32, py);
        }
        if is_dir {
            self.dirs
                .insert(masked_frn, DirNode::new(parent_frn, name_off, name_len));
        }
    }

    /// Marks an entry deleted by FRN (used by real-time USN Journal updates).
    pub fn remove(&mut self, frn: u64) {
        let masked_frn = frn & FRN_MASK;
        self.dirs.remove(&masked_frn);
        if let Some(idx_u32) = self.lookup_frn(masked_frn) {
            let idx = idx_u32 as usize;
            if let Some(slot) = self.entries.get_mut(idx) {
                if !slot.is_deleted() {
                    slot.len_and_flags |= FLAG_DELETED;
                    self.live_count = self.live_count.saturating_sub(1);
                }
                if slot.has_pinyin() {
                    slot.len_and_flags &= !FLAG_HAS_PINYIN;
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
        self.frn_sorted.shrink_to_fit();
        self.dense.shrink_to_fit();
        self.frn_delta.shrink_to_fit();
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
        let parent = self.resolve_parent(rec)?;
        let rec_name = self.record_name(rec);
        let mut full = String::with_capacity(parent.len() + rec_name.len() + 2);
        full.push_str(&parent);
        if !full.ends_with('\\') {
            full.push('\\');
        }
        full.push_str(rec_name);
        Some((full, parent))
    }

    pub(crate) fn resolve_parent(&self, rec: &FileRecord) -> Option<String> {
        self.resolve_directory(rec.parent_frn(), true)
    }

    pub(crate) fn resolve_directory(&self, mut cur: u64, search: bool) -> Option<String> {
        let mut chain: Vec<&str> = Vec::with_capacity(8);
        let mut hops = 0u32;

        while cur != NTFS_ROOT_FRN {
            hops += 1;
            if hops > 64 {
                return None;
            }
            let node = self.dirs.get(&cur)?;
            let dir_name = self.slice_name(node.name_off, node.name_len);
            let node_parent = node.parent_frn();
            // Skip deleted Windows Recycle Bin or NTFS internal $Extend subtrees.
            if search
                && (dir_name.eq_ignore_ascii_case("$Recycle.Bin")
                    || dir_name.eq_ignore_ascii_case("System Volume Information")
                    || (node_parent == NTFS_ROOT_FRN && dir_name.starts_with('$')))
            {
                return None;
            }
            chain.push(dir_name);
            if node_parent == cur {
                return None;
            }
            cur = node_parent;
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

        Some(parent)
    }

    /// Lightweight Phase-1 score hint applied before full path reconstruction so shortcuts and
    /// executables survive top-K chunk pruning while build/runtime artifacts are demoted early.
    #[inline]
    pub fn phase1_entry_adjustment(name: &str, ext: &str, is_dir: bool) -> i32 {
        if is_dir {
            return 20;
        }
        if ext.eq_ignore_ascii_case("lnk")
            || ext.eq_ignore_ascii_case("url")
            || ext.eq_ignore_ascii_case("appref-ms")
        {
            return if is_noise_launch_name(name) { -80 } else { 55 };
        }
        if ext.eq_ignore_ascii_case("exe") {
            return if is_noise_exe_name(name) { -80 } else { 45 };
        }
        if is_artifact_ext(ext) {
            return -120;
        }
        0
    }

    /// Computes a unified Listary-style path & file-type ranking adjustment:
    /// - Start Menu shortcuts (`.lnk`, `.url`, `.appref-ms`, `.exe`) rank at the top.
    /// - Desktop shortcuts/executables and portable `.exe` executables rank above ordinary files
    ///   and folders, while uninstallers/help shortcuts, deep OS caches, build artifacts, and
    ///   runtime `.dll`/`.pdb` files are demoted.
    pub fn path_rank_adjustment(full_path: &str) -> i32 {
        Self::path_rank_adjustment_lower(&full_path.to_lowercase())
    }

    pub(crate) fn path_rank_adjustment_lower(lower: &str) -> i32 {
        let file_name = lower.rsplit(['\\', '/']).next().unwrap_or(lower);
        let ext = file_name
            .rfind('.')
            .filter(|&dot| dot > 0 && dot + 1 < file_name.len())
            .map(|dot| &file_name[dot + 1..])
            .unwrap_or("");
        let is_shortcut = matches!(ext, "lnk" | "url" | "appref-ms");
        let is_exe = ext == "exe";

        let mut adj = 0i32;

        if lower.contains("\\windows\\winsxs\\")
            || lower.contains("\\windows\\servicing\\")
            || lower.contains("\\windows\\assembly\\")
            || lower.contains("\\windows\\systemapps\\")
            || lower.contains("\\windows\\prefetch\\")
        {
            adj -= 320;
        } else if lower.contains("\\start menu\\programs\\") && (is_shortcut || is_exe) {
            if is_noise_launch_name(file_name) {
                adj -= 200;
            } else if is_obscure_start_menu_path(lower) {
                adj += 80;
            } else {
                adj += 420;
            }
        } else if lower.contains("\\node_modules\\")
            || lower.contains("\\.git\\")
            || lower.contains("\\.cache\\")
            || lower.contains("\\.tmp\\")
            || lower.contains("\\appdata\\local\\temp\\")
            || lower.contains("\\appdata\\local\\packages\\")
            || lower.contains("\\target\\debug\\")
            || lower.contains("\\target\\release\\")
            || lower.contains("\\build-ninja\\")
            || lower.contains("\\cmakefiles\\")
            || lower.contains("\\perl\\lib\\")
        {
            adj -= 140;
        } else if lower.contains("\\appdata\\local\\programs\\") {
            if is_exe {
                if is_noise_exe_name(file_name) {
                    adj -= 160;
                } else {
                    adj += 120;
                }
            } else {
                adj -= 120;
            }
        } else if lower.contains("\\appdata\\local\\") || lower.contains("\\appdata\\roaming\\") {
            adj -= 120;
        } else if lower.contains("\\program files\\") || lower.contains("\\program files (x86)\\") {
            if is_exe {
                if is_noise_exe_name(file_name) {
                    adj -= 160;
                } else {
                    adj += 60;
                }
            } else {
                adj -= 140;
            }
        } else if lower.contains("\\desktop\\") {
            if is_shortcut || is_exe {
                if is_noise_launch_name(file_name) || (is_exe && is_noise_exe_name(file_name)) {
                    adj -= 160;
                } else {
                    adj += 260;
                }
            } else {
                adj += 45;
            }
        } else {
            if lower.contains("\\documents\\") || lower.contains("\\downloads\\") {
                adj += 45;
            }
            if is_exe {
                if is_noise_exe_name(file_name) {
                    adj -= 120;
                } else {
                    adj += 160;
                }
            }
        }

        // Demote runtime binaries and compiler/indexer artifacts so source files & apps rank higher.
        if is_artifact_ext(ext) {
            adj -= 160;
        }

        // Slightly prefer shallower paths.
        let depth = lower.bytes().filter(|&b| b == b'\\').count() as i32;
        adj - (depth.min(16) * 4)
    }
}

#[inline]
fn is_artifact_ext(ext: &str) -> bool {
    ext.eq_ignore_ascii_case("dll")
        || ext.eq_ignore_ascii_case("sys")
        || ext.eq_ignore_ascii_case("mui")
        || ext.eq_ignore_ascii_case("cat")
        || ext.eq_ignore_ascii_case("winmd")
        || ext.eq_ignore_ascii_case("tlb")
        || ext.eq_ignore_ascii_case("rll")
        || ext.eq_ignore_ascii_case("obj")
        || ext.eq_ignore_ascii_case("o")
        || ext.eq_ignore_ascii_case("idx")
        || ext.eq_ignore_ascii_case("pdb")
        || ext.eq_ignore_ascii_case("ilk")
        || ext.eq_ignore_ascii_case("pyc")
        || ext.eq_ignore_ascii_case("pf")
        || ext.eq_ignore_ascii_case("lib")
        || ext.eq_ignore_ascii_case("exp")
}

fn is_noise_launch_name(name: &str) -> bool {
    let lower = name.to_lowercase();
    lower.starts_with("uninstall")
        || lower.contains("uninstall ")
        || lower.starts_with("卸载")
        || lower.contains("readme")
        || lower.contains("license")
        || lower.contains("release notes")
        || lower.contains("help")
        || lower.contains("documentation")
        || lower.contains("website")
        || lower.contains("manual")
}

fn is_noise_exe_name(name: &str) -> bool {
    let lower = name.to_lowercase();
    lower.starts_with("unins")
        || lower.starts_with("uninstall")
        || lower.starts_with("卸载")
        || lower.contains("crashpad_handler")
        || lower == "update.exe"
        || lower == "updater.exe"
        || lower.starts_with("elevate")
}

fn is_obscure_start_menu_path(lower_path: &str) -> bool {
    lower_path.contains("\\accessibility\\")
        || lower_path.contains("\\administrative tools\\")
        || lower_path.contains("\\maintenance\\")
        || lower_path.contains("\\windows ease of access\\")
        || lower_path.contains("\\system tools\\")
        || lower_path.contains("\\windows accessories\\")
        || lower_path.contains("\\vc\\")
}
