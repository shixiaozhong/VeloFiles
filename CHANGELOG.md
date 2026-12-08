# Changelog

All notable changes to **VeloFiles** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-08

### Added
- **Arke-inspired Tabbed Windows Explorer Shell**: custom integrated TitleBar tabs with pinning, duplication, `Ctrl+Shift+T` reopen, tab drag-to-detach into new windows, optional startup session restore, Home overview, and independent multi-window support (`Ctrl+N`, Single Window toggle, system tray minimize & single-window relaunch).
- **Dual Pane, File Shelf & Rich View Modes**: side-by-side Dual Pane (`Alt+Shift+P`, tab drag-to-split & detach, Swap/Sync), cross-folder **File Shelf** staging dock (`Alt+Shift+S`), Details / Grid / Miller Columns views, icon size presets, compact density, `Group by` per-folder persistence, live Address Bar path autocomplete (`Ctrl+L`), and in-app Recycle Bin (`trash://`).
- **TortoiseGit-Style Git Status Overlays (`ext/git`)**: standalone Git native module showing bottom-left Fluent status badges, ancestor folder bubbling, multi-repo parent scanning, status bar branch/ahead-behind pill, debounced live repository watching with `.gitignore` filtering, and dedicated Git Settings.
- **Cloud Drives & Registry-Based WSL Discovery**: automatic Sidebar detection for OneDrive, Dropbox, Google Drive, iCloud, Nutstore, and other cloud providers plus zero-VM-boot WSL distribution browsing (`\\wsl.localhost\...`).
- **Spacebar Quick Look & 3D Preview**: native video/audio players, syntax-highlighted code & Markdown, CSV/TSV tables, WinRT PDF preview, and interactive WebGL2 3D model viewer (`.stl`, `.obj`, `.glb`, `.gltf`) with dark-mode-aware initial viewport background.
- **Multi-Format Archives & Virtual Browsing**: browse `.zip`, `.7z`, `.3mf`, `.tar.*`, and `.rar` as read-only virtual folders (`archive://`) with Quick Look, selective extraction, dedicated `.3mf` package banner, and asynchronous background compress/extract with progress & cancellation.
- **Disk Space Analyzer (DiskTree)**: opt-in multi-threaded Rust scanner (`ext/disk-tree`) with 4-buffer CSR arena, squarified Treemap, category/age filters, subtree search, and LRU + idle TTL automatic memory reclamation.
- **Quick Launcher & Zero-UAC Full-Disk Search (`Ctrl+K` / `Alt+Space`)**: standalone `VeloFilesIndexService.exe` Windows service for NTFS MFT/USN & ReFS real-time indexing, multi-instance Named Pipe IPC with retry hardening, stale-binary sync banner, Chinese pinyin & acronym app search, colored file tags, and inline calculator.
- **Resilient File Operations & Windows Shell Integration**: concurrent multi-window transfer queue with **Pause/Resume** & cancel, non-blocking delete/Recycle Bin progress banners with silent-permanent-delete guard, per-window conflict dialogs (`Overwrite` / `Skip` / `Keep both` / `Apply to all`), two-phase atomic Batch Rename with Undo/Redo, background folder size calculation, live drive capacity refresh, and isolated STA COM context menu extensions.
- **Internationalization & Theming**: English & Simplified Chinese (`zh-CN`) live switching, 4 theme presets, 6 accent colors, Windows Mica/Mica Alt backdrop options, bundled Noto Sans SC + system font picker, and centralized semantic visualization tokens.
- **Built-In Whole-App Auto-Updater**: powered by NSH's `nsh/updater` and GitHub Releases (`latest.json`), featuring quiet background checks, optional auto-download with Sidebar update controls, rich What's New release notes modal, SHA-256 verification, and install-now / install-on-quit support.
