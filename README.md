# VeloFiles

A fast, lightweight native Windows desktop file explorer built with **Native Shell (NSH)** and **Rust** (`nshm` crates), combining an Arke-inspired tabbed workspace, deep Spacebar Quick Look previews, an opt-in DiskTree space analyzer, and a Listary-style Quick Launcher backed by a low-memory NTFS MFT & ReFS background indexing service.

## Highlights

- **Arke-Inspired Tabbed Shell**
  - Custom integrated TitleBar tabs with pinning, duplication, **startup session restore** (toggleable in Settings), **`Ctrl+Shift+T`** closed-tab reopening, and a Home overview page
  - Windows 11-style Command Bar **`Sort ▾`** (with **`Group by`**: None / Name / Date modified / Type / Size) and **`View ▾`** (**Extra large / Large / Medium / Small icons**, Details, Miller Columns, **Compact view**, and **Show** submenu for File name extensions, Hidden items, Details pane), plus side-by-side **Dual Pane** (`Alt+Shift+P`, drag any top tab onto another tab or left/right workspace half to split, one-click detach back to separate tab, independent per-pane Back/Up/Home/breadcrumbs/inline path editing, independent Grid/Details view modes, Swap/Sync actions, and `Tab` pane switching) and **per-folder remembered layout, icon size, sort & grouping**
  - **Address Bar live path autocomplete** (`Ctrl+L`) with `Tab` longest-common-prefix / folder completion and keyboard dropdown navigation
  - **In-App Recycle Bin (`trash://`)** from Sidebar or Quick Launcher to filter, sort, inspect original paths & deletion times, restore, permanently delete, or empty Recycle Bin
  - **Details view folder size calculation** (on-demand per-folder or all-folders scan + optional **Auto-calculate folder sizes** setting) with LRU caching, size-aware sorting, and StatusBar selection totals
  - Full keyboard navigation, `Shift`/`Ctrl` multi-selection, Undo/Redo stack (`Ctrl+Z` / `Ctrl+Y`), live `ReadDirectoryChangesW` directory auto-refresh, and Windows Terminal (`` Ctrl+` ``) / VS Code / Copy Path context actions
  - **Virtual Archive Directory Browsing (`archive://`)**: open `.zip`, `.7z`, `.3mf`, `.tar`, `.tar.gz`/`.tgz`, `.tar.bz2`/`.tbz2`, `.tar.xz`/`.txz`, `.tar.zst`/`.tzst`, and `.rar` archives uniformly as read-only virtual folders with breadcrumb navigation, Spacebar Quick Look for inner files, external temp-file opening, selective extraction, and drag-out to extract
  - **`.3mf` Package Banner & Inspector**: dedicated header banner with embedded thumbnail, slicer/designer/title metadata, model/gcode/image counts, one-click `3D` / `Metadata` jumps, streaming structural skeleton summaries for large `.model` XML files, and native `Open in app` / `Open with…` launching
  - **Internal drag-and-drop** into subfolders, across top tabs, Dual Panes, and Sidebar folders/favorites/drives (Move by default, `Ctrl`-drag to Copy, drag out of archives to Extract, floating preview pill)
  - **Copy / Move Name Conflict Dialog** (`Overwrite` / `Skip` / `Keep both` + `Apply to all remaining conflicts`) backed by atomic backup-swap replacement
  - **Asynchronous progress banner & Windows taskbar progress** with mid-operation cancellation for both chunked file copy/move and multi-format archive compress/extract (`.zip`, `.7z`, `.tar.*`, `.gz`, `.rar`)
  - **Multi-select Batch Rename** (`F2` with 2+ items selected) supporting Find/Replace, Prefix/Suffix, Numbering, and Case/Extension transforms with live collision preview and atomic `Ctrl+Z` / `Ctrl+Y` Undo/Redo
  - Finder-style **Colored File Tags** with Sidebar Favorites & Tags views, automatic tag migration across moves and undos, and `tag:` filtering
  - Drag-and-drop Sidebar shortcut & Favorites reordering, plus one-click Windows Quick Access import (`Sync now`)
  - Full-page Arke-style **Settings** tab (`Ctrl+,`) with live `Find a setting` search, 4 theme presets (`System` / `Light` / `Dark` / `Dark Gray`), 6 accent colors, and Lucide / Windows native shell icon toggle

- **Spacebar Quick Look & Details Inspector**
  - **Interactive 3D Models** (`.stl`, `.obj`, `.glb`, `.gltf`): pure-Rust parsers + watertight O(N) Vertex Clustering simplification + offline WebGL2 viewport (orbit/pan/zoom, wireframe, build plate grid) in both Quick Look and right-side Details Pane
  - **Native Video & Audio Playback**: inline playback controls directly inside Quick Look
  - **Archive Inner Preview & `.3mf` Inspector**: Spacebar Quick Look inside `.zip`, `.7z`, `.3mf`, `.tar.*`, and `.rar` virtual folders (code/text, Markdown, CSV/TSV, full images, streaming `.model` XML skeleton), embedded `.3mf` thumbnail extraction, and native `Open` / `Open with…` launching
  - **Native PDF Page Preview** via Windows WinRT `Windows.Data.Pdf.PdfDocument` with multi-page navigation
  - **Syntax-Highlighted Code & Text** with line numbers & folding, **Markdown** with relative local image resolution, and **CSV/TSV** tabular preview
  - Multi-format compress/extract (`.zip`, `.7z`, `.tar`, `.tar.gz`, `.tar.bz2`, `.tar.xz`, `.tar.zst`, `.rar`) & Properties dialog (`Alt+Enter`) with on-demand SHA-256 hashing

- **Disk Space Analyzer (DiskTree)**
  - Opt-in toggle in Settings (`Ctrl+,`), launchable from the Command Bar, folder/drive context menus, or Quick Launcher
  - Standalone multi-threaded Rust scanner (`ext/disk-tree`) built on a compact 4-buffer CSR arena with per-tab session caching, instant drill-down, incremental tree updates on Recycle Bin deletion, and immediate memory release + Windows heap compaction when DiskTree tabs close
  - Interactive squarified **Treemap** (`Depth 1–3`) with context menu, **category pill filtering**, **subtree file search**, `Size` / `Files` metrics, `Largest` / `Oldest` / `Newest` (Age) sorting, `Items` / `Largest files` / `Most files` panels, keyboard shortcuts (`Backspace` / `Alt+Up` / `F5`), `Hidden files` / `Apparent size` toggles, and worker presets (`Miser`, `Balanced`, `Aggressive`, `Drain My Battery`)

- **Listary-Style Quick Launcher & Full-Disk Search (`Ctrl+K` / `Alt+Space`)**
  - **Zero-UAC Full-Disk Background Service (`VeloFilesIndexService.exe`)**: one-time UAC install runs a `LocalSystem` Windows service that enumerates NTFS MFT (`FSCTL_ENUM_USN_DATA`) + live USN Journal (`FSCTL_READ_USN_JOURNAL`) AND parallel-indexes ReFS Dev Drives / exFAT with `ReadDirectoryChangesW`, serving queries over a local-only Named Pipe with automatic light-sleep working-set trimming (~5–15 MB idle)
  - **Compact 12-Byte Arena Index**: compact 12-byte file records + 10-byte sorted FRN lookup table for 2.8M+ live-indexed files at 0% idle CPU, with multi-core chunked top-K scanning
  - **Windows App Launcher**: indexes Start Menu, Desktop shortcuts, and built-in system tools with native Windows icons, MRU frequency ranking, Chinese pinyin initials/full matching, acronym matching (`vcode`, `vscode`, `vs`, `qlm`), prefixes (`a:`, `f:`, `d:`, `in:`, `ext:stl`, `tag:red`, `>` commands), and inline calculator (`= (128 + 32) * 2`)
  - Optional Windows **Global Wake Hotkey** (`Alt+Space`, `Ctrl+Shift+Space`, `Ctrl+Alt+Space`, `Alt+Q`)

## Architecture

VeloFiles uses NSH **Mixed Mode** (TSX reactive UI + 5 standalone Rust `nshm` crates):

```text
App.tsx                         Main window shell & global keymaps
src/
├── archivePath.ts              Virtual `archive://` path parser, format detection & breadcrumb helpers
├── batchRename.ts              Pure batch-rename rule engine & collision validator
├── pathAutocomplete.ts         Path draft parser, longest-common-prefix & dropdown completion helpers
├── ui/                         Design system tokens, theme presets, styled controls
├── store/                      Reactive state (tabs, prefs, actions, dragDrop, folderSizes, launcher, tags, directoryWatch)
└── components/                 TitleBar, Sidebar, AddressBar, FileListView, FileColumnsView,
                                DetailsPane, DiskTreeView, TrashView, QuickLookModal, Model3dViewer,
                                QuickLauncherModal, PropertiesDialog, SettingsView, BatchRenameDialog,
                                TransferConflictDialog, TransferProgressBanner, FileDragGhost, preview/
ext/
├── disk-tree/                  Multi-threaded space scanner, CSR arena tree, Treemap/category/age aggregation
├── explorer-fs/                Directory listing, CRUD, chunked async transfer/cancel, conflict policies,
│                               virtual archive browsing/selective extract, async compress/extract
│                               progress & cancel, background folder sizes, SHA-256
├── file-preview/               3D STL/OBJ/GLB parser & simplifier, PDF renderer, archive/3MF/CSV/MD preview
├── os-shell/                   Drives, Recycle Bin (`list/restore/delete/empty`), Win32 shell icons, Open With, Quick Access COM
└── quick-search/               Quick Launcher engine, NTFS MFT/USN + ReFS indexer, pinyin matcher,
                                global hotkey, and standalone `VeloFilesIndexService` Windows service binary
```

## Development

Prerequisites: [NSH CLI](https://nsh.dev) (`nsh 0.8.0`) and Rust toolchain (`cargo`).

```powershell
# Build the optional Windows background index service binary (for full-disk NTFS/ReFS search)
cargo build --release --manifest-path ext/quick-search/Cargo.toml --bin VeloFilesIndexService

# Type-check Rust + TSX
nsh check

# Bundle app
nsh build

# Run all Rust unit tests + headless desktop UI tests
nsh test

# Launch desktop app
nsh run

# Build Windows release directory, portable ZIP, and Inno Setup installer with `VeloFilesIndexService.exe` bundled
pwsh -File scripts/package-windows.ps1
```

## License

Licensed under the [MIT License](LICENSE).
