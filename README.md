<div align="center">

<img src="assets/icon.png" alt="VeloFiles icon" width="84" />

# VeloFiles

**A fast, lightweight native Windows file explorer built with Native Shell (NSH) and Rust.**

Tabbed workspace · Dual pane · Spacebar Quick Look & 3D preview · Virtual archives · DiskTree analyzer · Zero-UAC full-disk search

English · [简体中文](README.zh-CN.md)

[![CI](https://github.com/shixiaozhong/VeloFiles/actions/workflows/ci.yml/badge.svg)](https://github.com/shixiaozhong/VeloFiles/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/shixiaozhong/VeloFiles?display_name=tag)](https://github.com/shixiaozhong/VeloFiles/releases)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%20%2F%2011%20(x64)-0078D6)](#download--installation)
[![Built with](https://img.shields.io/badge/built%20with-NSH%20%2B%20Rust-F74C00)](#architecture)
[![License: MIT](https://img.shields.io/badge/license-MIT-22C55E)](LICENSE)

[Download](#download--installation) · [Features](#features) · [Shortcuts](#keyboard-shortcuts) · [Architecture](#architecture) · [Development](#development) · [Changelog](CHANGELOG.md)

</div>

---

## Features

### 🗂️ Tabbed Workspace & Dual Pane
- **Custom TitleBar Tabs & Multi-Window**: Pin/duplicate tabs, startup session restore, closed-tab reopening (`Ctrl+Shift+T`), Home overview, and isolated multi-window sessions (`Ctrl+N`) with independent state and per-window dialogs.
- **Flexible Views & Per-Folder Memory**: Details, Grid (**Extra large / Large / Medium / Small icons**), Miller Columns, Compact view, and `Group by` (Name / Date modified / Type / Size) with remembered per-folder layout, icon size, sort, and grouping.
- **Side-by-Side Dual Pane (`Alt+Shift+P`)**: Drag any tab onto another tab or left/right workspace half to split, detach back with one click, swap/sync panes, switch active pane with `Tab`, and use independent history, breadcrumbs, and view modes per pane.
- **Smart Address Bar & Live Refresh**: Live path autocomplete (`Ctrl+L`) with `Tab` longest-common-prefix completion, real-time `ReadDirectoryChangesW` directory auto-refresh, and on-demand or automatic Details-view folder size calculation with LRU caching.

### 👁️ Spacebar Quick Look & Interactive 3D Preview
- **Instant Preview (`Space`)**: Step through files with `←` / `→` for syntax-highlighted code/text (with line numbers & folding), Markdown (with relative local image resolution), CSV/TSV tables, images, inline native audio/video playback, and native Windows WinRT PDF multi-page preview.
- **Interactive 3D Models (`.stl`, `.obj`, `.glb`, `.gltf`)**: Pure-Rust parsers with watertight O(N) Vertex Clustering simplification and an offline WebGL2 viewport (orbit/pan/zoom, wireframe, build plate grid) in both Quick Look and the right-side Details Pane.
- **File Properties (`Alt+Enter`)**: Metadata inspection with on-demand SHA-256 checksum calculation.

### 📦 Virtual Archive Browsing & `.3mf` Inspector
- **Browse Archives as Folders (`archive://`)**: Open `.zip`, `.7z`, `.3mf`, `.tar`, `.tar.gz`/`.tgz`, `.tar.bz2`/`.tbz2`, `.tar.xz`/`.txz`, `.tar.zst`/`.tzst`, and `.rar` as read-only virtual folders with breadcrumbs, Spacebar Quick Look for inner files, external temp-file opening, selective extraction, and drag-out extraction.
- **Dedicated `.3mf` Inspector**: Header banner with embedded thumbnail, slicer/designer/title metadata, model/G-code/image counts, one-click `3D` / `Metadata` jumps, streaming structural summaries for large `.model` XML files, and native `Open in app` / `Open with…` launching.
- **Async Multi-Format Compress & Extract**: Background progress banner, Windows taskbar progress, and mid-operation cancellation across `.zip`, `.7z`, `.tar.*`, `.gz`, and `.rar`.

### 📊 Disk Space Analyzer (`DiskTree`)
- **Opt-In Built-In Analyzer**: Enable in Settings (`Ctrl+,`) and launch from the Command Bar, folder/drive context menus, or Quick Launcher.
- **Compact Rust CSR Arena Scanner**: Multi-threaded scanning with worker presets (`Miser`, `Balanced`, `Aggressive`, `Drain My Battery`), instant drill-down, incremental updates on Recycle Bin deletion, and automatic memory release + idle LRU/TTL pruning when tabs close.
- **Interactive Treemap & Insights**: Squarified Treemap (`Depth 1–3`) with context menu, category pill filters, subtree file search, `Size` / `Files` metrics, `Largest` / `Oldest` / `Newest` sorting, and `Items` / `Largest files` / `Most files` views.

### ⚡ Quick Launcher & Zero-UAC Full-Disk Search
- **Quick Launcher (`Alt+Space`) & In-App Global Search (`Ctrl+K`)**: Indexes Start Menu, Desktop shortcuts, and system tools alongside full-disk files with MRU ranking, Chinese pinyin full/initial matching, acronym matching (`vcode`, `vscode`, `vs`), filter prefixes (`a:`, `f:`, `d:`, `in:`, `ext:stl`, `tag:red`, `>`), and inline math calculator (`= (128 + 32) * 2`).
- **Zero-UAC Background Index Service (`VeloFilesIndexService.exe`)**: Optional one-time UAC install runs a `LocalSystem` Windows service using NTFS MFT (`FSCTL_ENUM_USN_DATA`) + live USN Journal (`FSCTL_READ_USN_JOURNAL`) plus parallel ReFS / exFAT `ReadDirectoryChangesW` indexing over a local-only Named Pipe — handling 2.8M+ files at 0% idle CPU and ~5–15 MB light-sleep memory.
- **Global Wake Hotkey**: Optional system-wide hotkey (`Alt+Space`, `Ctrl+Shift+Space`, `Ctrl+Alt+Space`, or `Alt+Q`) with system tray support.

### 🛡️ Resilient File Ops & Windows Integration
- **Concurrent Multi-Job Transfers & Safe Conflicts**: Asynchronous chunked copy/move queue with cancel support, atomic backup-swap conflict resolution (`Overwrite` / `Skip` / `Keep both` + `Apply to all`), and full `Ctrl+Z` / `Ctrl+Y` Undo/Redo stack.
- **Drag-and-Drop & Batch Rename**: Drag files into subfolders, across tabs, Dual Panes, File Shelf, Sidebar Favorites/Tags/drives, or the Top Tab Bar (`Ctrl`-drag to copy, drag Sidebar shortcuts out like folders, drag out of archives to extract). Press `F2` on 2+ items for two-phase Batch Rename (Find/Replace, Prefix/Suffix, Numbering, Case/Extension) with live collision preview.
- **Native Windows Touchpoints**: In-app Recycle Bin (`trash://`), Finder-style colored file tags (`tag:`) preserved across moves/undos, one-click Windows Quick Access import, native STA COM shell icons & `Open with…`, Windows Terminal (`` Ctrl+` ``) / VS Code actions, built-in whole-app updates (**Settings → About**), English & Simplified Chinese (`en` / `zh-CN`), 4 theme presets (`System` / `Light` / `Dark` / `Dark Gray`), and 6 accent colors.

---

## Download & Installation

Download the latest release for **Windows 10 / 11 (x64)** from [GitHub Releases](https://github.com/shixiaozhong/VeloFiles/releases):

| Package | File Pattern | Best For |
| :--- | :--- | :--- |
| **Windows Installer** | `VeloFiles-v*-windows-x64-setup.exe` | Standard installation with Start Menu shortcut & uninstaller |
| **Portable / Auto-Update ZIP** | `VeloFiles-*-windows-x86_64.zip` | Unzip and run anywhere (also powers built-in whole-app updates via `latest.json`) |
| **Checksums** | `SHA256SUMS.txt` | Verifying download integrity |

Verify file integrity in PowerShell:

```powershell
Get-FileHash .\VeloFiles-v0.2.0-windows-x64-setup.exe -Algorithm SHA256
```

> **Note on `VeloFilesIndexService.exe` (Optional):** Both the installer and portable ZIP bundle `VeloFilesIndexService.exe`. The service is **not** installed or started automatically—if you want instant full-disk NTFS/ReFS search without running VeloFiles as Administrator, enable Quick Search in **Settings (`Ctrl+,`) → Tools** and click **Install Service** once. Communication is strictly local-only via Windows Named Pipe with zero network access.

---

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Alt+Space` | Toggle Quick Launcher (also configurable as global wake hotkey) |
| `Ctrl+K` | Focus Address Bar in **full-disk global search** scope |
| `Ctrl+F` | Filter / search in current folder |
| `Ctrl+L` | Edit Address Bar path (with live autocomplete & `Tab` completion) |
| `Space` | Toggle Quick Look preview (`←` / `→` to step between files) |
| `Alt+Enter` | Open File Properties dialog (with on-demand SHA-256) |
| `Alt+Shift+P` | Toggle side-by-side Dual Pane (`Tab` switches active pane) |
| `Alt+Shift+S` | Toggle cross-folder **File Shelf** staging dock |
| `Ctrl+N` | Open a new VeloFiles window |
| `Ctrl+T` / `Ctrl+W` / `Ctrl+Shift+T` | New tab / Close tab / Reopen last closed tab |
| `Alt+←` / `Alt+→` / `Alt+↑` (`Backspace`) | Back / Forward / Parent folder |
| `F5` / `Ctrl+R` | Refresh current directory |
| `Ctrl+Shift+N` | Create new folder |
| `F2` | Inline rename (1 item) or **Batch Rename** (2+ items) |
| `Ctrl+C` / `Ctrl+X` / `Ctrl+V` | Copy / Cut / Paste |
| `Ctrl+Shift+C` | Copy selected file paths to clipboard |
| `Ctrl+Z` / `Ctrl+Y` (`Ctrl+Shift+Z`) | Undo / Redo file operation |
| `Delete` / `Shift+Delete` | Move to Recycle Bin / Permanent delete |
| `` Ctrl+` `` | Open current folder in Windows Terminal |
| `Ctrl+,` | Open Settings |

---

## Architecture

VeloFiles uses **NSH Mixed Mode**: a reactive TSX UI layer communicating with **6 standalone Rust `nshm` native modules** (with blocking filesystem/COM/Git/archive workloads offloaded off the UI thread) plus an optional standalone Windows service binary.

```mermaid
flowchart LR
  UI["TSX Reactive UI<br/>App.tsx · src/components/ · src/store/"]
  FS["ext/explorer-fs<br/>FS · Transfers · Archives · Watch"]
  PV["ext/file-preview<br/>3D · PDF · 3MF · Text/CSV/MD"]
  DT["ext/disk-tree<br/>CSR Arena Scanner · Treemap"]
  GT["ext/git<br/>Status Overlays · Live Repo Watch"]
  OS["ext/os-shell<br/>Drives · Cloud/WSL · Recycle Bin · COM"]
  QS["ext/quick-search<br/>Launcher · Pinyin · Hotkey"]
  SVC["VeloFilesIndexService.exe<br/>NTFS MFT/USN · ReFS Indexer"]

  UI --> FS
  UI --> PV
  UI --> DT
  UI --> GT
  UI --> OS
  UI --> QS
  QS <-->|"Local Named Pipe"| SVC
```

```text
App.tsx                              Multi-window shell, tray lifecycle & global keymaps
nsh.json                             App manifest, permissions & native extension declarations
src/
├── archivePath.ts                   Virtual `archive://` path parser & format detection
├── batchRename.ts                   Two-phase batch-rename engine & collision validator
├── pathAutocomplete.ts              Address Bar draft parser & LCP completion engine
├── format.ts / i18n.ts              Formatting utilities & en / zh-CN localization
├── ui/                              Design tokens, theme & viz palettes, styled controls
├── store/
│   ├── actionsCore.ts               Per-window origin context, CRUD, dialogs & tag sync
│   ├── actionsHistory.ts            Undo/Redo history stack & reverse-execution engine
│   ├── actionsTransfer.ts           Concurrent transfer queue, conflict policy & compress/extract
│   ├── tabsFactory.ts / tabsSession.ts / tabsDiskTree.ts
│   │                                Per-window tabs, dual-pane state, session restore & DiskTree
│   └── prefs.ts / launcher.ts / dragDrop.ts / folderSizes.ts / tags.ts / directoryWatch.ts / windows.ts
└── components/
    ├── file-list/                   Details/Grid views, archive/.3mf banner, context menus & interactions
    ├── disk-tree/                   Controls bar, rows, squarified Treemap & helpers
    ├── settings/                    General, Appearance, Files, Tools & About sections
    ├── preview/                     Media, WinRT PDF & CSV/TSV table previews
    └── ...                          TitleBar, Sidebar, AddressBar, CommandBar, DetailsPane,
                                     QuickLookModal, Model3dViewer, QuickLauncherModal, TrashView, etc.
ext/
├── explorer-fs/                     Directory listing, CRUD, async transfers (pause/resume), delete jobs, archive/{browse,compress,extract}, watch
├── file-preview/                    3D STL/OBJ/GLB parser & simplifier, PDF renderer, archive/.3mf preview
├── disk-tree/                       Multi-threaded CSR arena scanner, Treemap aggregation & LRU/TTL pruning
├── git/                             TortoiseGit-style status overlays, ancestor bubbling, multi-repo scan & debounced live repo watcher
├── os-shell/                        Drives, Cloud/WSL discovery, Recycle Bin (capacity guard + progress), Win32 icons & Quick Access COM
└── quick-search/                    App/file search, pinyin matcher, global hotkey & VeloFilesIndexService binary
tests/                               Domain E2E test suites (fileOps, archivesAndPreview, viewsAndTabs, settingsAndLauncher, gitStatus, p1Productivity)
scripts/package-windows.ps1          Windows release bundler (portable ZIP, Inno Setup installer & SHA256SUMS)
```

---

## Development

### Prerequisites
- **Windows 10 / 11 (x64)**
- **Rust toolchain** (`rustup` / `cargo`, MSVC target)
- **NSH CLI** (`nsh 0.8.0`):
  ```powershell
  irm https://nsh.dev/install.ps1 | iex
  ```
- *(Optional)* **Inno Setup 6** (`iscc`) for building the Windows `.exe` installer

### Build & Run

```powershell
# 1. Build the optional background index service binary
cargo build --release --manifest-path ext/quick-search/Cargo.toml --bin VeloFilesIndexService

# 2. Type-check Rust crates and TSX
nsh check

# 3. Bundle the desktop application
nsh build

# 4. Launch VeloFiles
nsh run
```

### Testing

```powershell
# Rust unit tests
cargo test --manifest-path ext/disk-tree/Cargo.toml
cargo test --manifest-path ext/explorer-fs/Cargo.toml
cargo test --manifest-path ext/file-preview/Cargo.toml
cargo test --manifest-path ext/git/Cargo.toml
cargo test --manifest-path ext/os-shell/Cargo.toml
cargo test --manifest-path ext/quick-search/Cargo.toml

# TSX unit tests
nsh test src/archivePath.test.tsx src/batchRename.test.tsx src/format.test.tsx src/pathAutocomplete.test.tsx src/store/actions.test.tsx

# Headless desktop UI E2E suites
nsh test App.test.tsx
nsh test tests/fileOps.test.tsx
nsh test tests/archivesAndPreview.test.tsx
nsh test tests/viewsAndTabs.test.tsx
nsh test tests/settingsAndLauncher.test.tsx
nsh test tests/gitStatus.test.tsx
nsh test tests/p1Productivity.test.tsx
```

### Release Packaging

```powershell
# Generates .nsh/out/release/ with portable ZIP, Inno Setup installer, and SHA256SUMS.txt
pwsh -File scripts/package-windows.ps1
```

---

## Contributing & Docs

- Read [CHANGELOG.md](CHANGELOG.md) for release history and [DESIGN.md](DESIGN.md) for design notes.
- Found a bug or have a feature idea? Open a [Bug Report](https://github.com/shixiaozhong/VeloFiles/issues/new?template=bug_report.yml) or [Feature Request](https://github.com/shixiaozhong/VeloFiles/issues/new?template=feature_request.yml).
- Pull requests are welcome — please run `nsh check` and relevant unit/E2E tests before submitting.

## License

Licensed under the [MIT License](LICENSE).
