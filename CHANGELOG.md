# Changelog

All notable changes to **VeloFiles** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.8.0] - 2027-01-01

### Added
- **Plugin updates** — Open Settings → Plugins to update installed plugins or install a local package signed by VeloFiles. The badge clears when you view the updates. UI extensions can update without restarting the app.
- **PSD & Camera RAW Preview (Beta)** — Install this optional plugin for PSD, PSB and supported camera RAW files. See thumbnails in Grid view, inspect images in the details pane or press Space for Quick Look.
- **External navigation on Windows** — Enable “Allow navigation from other apps” in Settings → General to let local apps running under your account read folder paths in tabs, open folders and select files. This option is off by default.
- **Plugin SDK** — The [internal SDK 0.1.0](docs/EXTENSIONS.md) provides UI slots, commands, events, per-plugin storage and sandboxed Rust workers. Official plugins can be built and released independently. UI extensions use API 1.0.

### Changed
- **Upgrading from 0.7.0** — Update older UI plugins in Settings → Plugins. VeloFiles loads plugins only when enabled. Disabling a plugin keeps its package and preferences so you can re-enable it offline.
- **Quick Look** — VeloFiles caches plugin previews and preloads adjacent images. Plugin previews now work inside archives, and plugin images animate when opened from the grid. CSV and TSV previews always use the built-in viewer.
- **Address bar** — Enter a program name to launch it in the active folder. Both panes now resolve Windows paths and program names the same way.
- **Welcome guide and release notes** — The guide shows your current shortcuts and identifies previews that need a plugin. What’s New opens in its own tab, and settings descriptions stay readable in narrow windows.

### Fixed
- **Batch deletion** — If an item fails, deletion continues with the remaining items. View the error for each file and retry one or all failed items. You can still undo successful moves to the Recycle Bin.
- **Audio and video** — Fixed playback failures for Windows paths containing Chinese characters. Closing a video preview or switching files now stops its audio.
- **Plugin upgrades** — Upgrading from older plugins preserves the Git integration’s enabled state and the selected 3D model detail level.
- **Long paths on Windows** — Fixed an NSH 0.12.0 issue that could make a UI extension disappear after restart when its cache path was long.
- **Startup and recent folders** — Opening a folder from Windows or checking recent items in the launcher no longer scans the entire folder tree to identify a directory.
- **File selection** — Marquee selection follows the actual row positions. Keyboard navigation scrolls just enough to keep the selected item visible.

## [0.7.0] - 2026-12-27

### Added
- **Six interface styles** — Choose WinUI (the default), VeloFiles Classic, Apple, shadcn, Material or HeroUI in Settings → Appearance. Color mode and accent color are saved separately.
- **Live font preview** — Use the system font size or choose a size from 12 to 18. Drag the slider for a live preview and release it to save.
- **New documents and shortcuts** — Create blank Word, Excel and PowerPoint files, bitmaps, Markdown, CSV and JSON files from the New menu. Create a Windows shortcut to a file or folder without leaving VeloFiles.
- **Address bar drops** — Drag files onto a parent folder in the address bar to move them up the folder tree. Hold Ctrl when dropping to keep the originals.

### Changed
- **File and folder pickers** — Browse or enter a path in VeloFiles when choosing an extraction folder, a shortcut target, a custom terminal, wallpaper or folders for Smart Collections and Smart Organizer.
- **Task status** — The bottom bar now lists only active tasks and failures. Completed and cancelled tasks no longer accumulate.
- **Search index service** — The service now has its own version. An upgrade backs up the previous service, checks that the new version responds and attempts to restore the backup if the upgrade fails.
- **Plugins** — Official plugins can ship independently of the app. Installation progress is easier to read, and cancelling an installation no longer makes the panel flicker.

### Fixed
- **Ctrl-drag on Windows** — Releasing Ctrl immediately after the mouse button could turn a copy into a move. VeloFiles now uses the Ctrl state at mouse release and keeps the source if that state is unavailable.
- **Cut and paste** — VeloFiles discards stale clipboard reads and rejects unconfirmed cuts to prevent unintended moves.
- **SMB and NAS folders** — Fixed a reload loop that could prevent large network folders from opening when a share rejected change notifications. Refreshes are combined while a folder loads.
- **File selection** — Items stay under the pointer when clicked while thumbnails are loading in Details, List, Columns and Grid views.
- **Windows launches** — Fixed how VeloFiles handles the default File Explorer icon and repeated launches just after restoring from the tray. Settings now explain when Win+E requires VeloFiles to be running.
- **Focus and previews** — NSH 0.11.1 improves keyboard focus after menu actions, shortcuts across windows and local image caching. File previews now handle special characters in paths more reliably.

## [0.6.1] - 2026-12-24

### Fixed
- **Plugin installation and updates** — Fixed a write permission error in 0.6.0 that blocked new plugin installations and updates, including upgrades to sandboxed plugins. Retry in Settings → Plugins without removing existing plugins.

## [0.6.0] - 2026-12-24

### Added
- **10 optional plugins** — Open **Settings → Plugins → Browse Plugins** to install tools for file previews, Git, wallpaper, file hashing, image conversion, directory tree export, batch numbering and developer path snippets. Plugins can be updated independently of VeloFiles.
- **Smart Collections and Smart Organizer (Beta)** — Group files from multiple folders without moving them. Preview and run sorting rules, watch for new files, or organize a selection by type or extension ([#25](https://github.com/shixiaozhong/VeloFiles/issues/25)).
- **Type to select** — Start typing a filename in the file list to select a match. Chinese input methods match the text you commit. Repeat a letter to cycle through matches.
- **Delete and undo** — Use `Ctrl+Z` and `Ctrl+Y` to undo and redo moves to the Recycle Bin. Hold `Shift` while clicking Delete in the toolbar or context menu to delete permanently after confirmation ([#26](https://github.com/shixiaozhong/VeloFiles/issues/26)).
- **Quick Look** — Reopen code and table previews at the last scroll position during the current session. Tables also remember sorting, column widths and order. Control audio and video from Windows media controls. Grid images zoom into and out of preview unless reduced motion is enabled.
- **Windows integration and appearance** — Choose a detected or custom terminal, use folder context menus in the sidebar, and customize the accent color, color style and Acrylic backdrop.
- **Windows ARM64** — Native installers, portable archives and updates are available for ARM64 alongside x64.
- View and cancel queued file operations in the bottom bar, and expand or clear finished results. Adjust concurrency in Settings → Files & folders. File operations get priority in the queue and Windows scan threads request background mode.
- File operations now reject conflicting paths immediately across windows, including during pauses. Cross-volume moves check copied entries before removing their sources.

### Changed
- **Upgrading from 0.5.0** — To keep using Git status badges and 3D previews, install **Git Integration** and **File Preview Extensions** under **Settings → Plugins**. File Preview Extensions also supports XLSX, JSONL and DOCX files.
- Only plugins signed by VeloFiles can be installed and run. Each runs in a Windows AppContainer sandbox. Review requested permissions before installation.
- Upgraded to NSH 0.11.0. Shortcut recording now uses the native control and still supports conflict resolution and binding Delete or Backspace.
- Windows Shell thumbnails and file details load on separate background workers. The Recycle Bin now displays file types and embedded icons.
- Split preferences, per-window tabs, and file transfers into smaller modules while retaining their existing entry points.
- Background jobs share lifecycle tracking and cleanup. Replacing a folder-size or Git scan invalidates pending polls from the previous request.
- The launcher and file windows reuse search workers and cancel superseded queries independently. Search responses include queue, execution, and result handling times.
- File operations now refresh affected folders across windows and split panes. Unrelated listings stay open without reloading, and capacity updates skip cloud and WSL discovery.
- Same-volume moves skip folder size scans and report progress by item count. Moves across mount points fall back to copying with byte progress.

### Fixed
- Fixed `Win+E` opening File Explorer even when VeloFiles was configured to handle it ([#27](https://github.com/shixiaozhong/VeloFiles/issues/27)).
- Grid thumbnails, the details pane and Quick Look now refresh when an image finishes writing or is replaced at the same path ([#24](https://github.com/shixiaozhong/VeloFiles/issues/24)). Increased grid filename line height to avoid clipping letters such as g and p.
- Fixed plugin settings losing their place when switching tabs, and improved recovery from interrupted transfers and cross-window drag operations.
- Uninstall now rechecks folder and Win+E associations and preserves other apps' settings. If File Explorer stopped opening after removing an older build, install this version in the original folder under the same Windows account, then uninstall it from Windows Settings ([#23](https://github.com/shixiaozhong/VeloFiles/issues/23)).
- Path and folder searches now check the directory before limiting candidates, so files with common names are no longer missed. Exact paths rank ahead of partial matches.
- Copy and redo now warn when a verification snapshot is unavailable and keep earlier undo actions accessible. Cloud files are no longer rejected solely for having a Windows reparse point.
- Undo and redo of cross-volume moves refresh both paths and preserve tags on remaining files when cleanup fails. Committed moves are not replayed.
- Dangling links reserve their names during transfers and rollback. Cleaning up replaced directory links leaves their targets intact.
- Cross-volume moves preserve the committed copy and previous destination backup if source cleanup fails. The transfer report distinguishes incomplete source cleanup from backup cleanup errors and includes recovery paths.
- Undo now verifies the copied item's identity, contents and directory entries before recycling it. Verification supports pre-1970 timestamps and new copies created through conflict policies. If verification fails, undo stops without deleting the copy.
- Copies and cross-volume moves preserve symbolic links and Windows directory junctions without traversing their targets. Link creation failures offer Skip or Cancel. Special files such as named pipes are still rejected.
- Localized transfer, recovery, verification and Recycle Bin messages. Cut operations now remove only processed paths from the clipboard, including when parallel transfers finish out of order.

## [0.5.0] - 2026-12-17

### Added
- **Native `wgpu` 3D Model Preview (`ext/file-preview`)**: Replaced the WebView2 3D viewer with a native `nsh-gpu` (`wgpu`) hardware-accelerated renderer for `.stl`, `.obj`, `.glb`, and `.gltf` models.
- **First-Run Welcome & Setup Guide Modal**: Added a 5-step onboarding guide covering language, appearance, Windows integration, Quick Launcher hotkey, and startup behavior (re-openable anytime from **Settings → About**).
- **Signed Auto-Updater, Proxy Acceleration Routes & Background Notifications**: Upgraded to Ed25519-signed runtime update manifests with selectable GitHub / acceleration proxy routes (including custom HTTPS proxies), background update notifications, and grouped update controls in **Settings → About**.
- **Video Poster Thumbnails, Click-to-Rename & Shell Infotips (#17, #19)**: Added Windows Shell poster thumbnails for video and codec-backed files in Grid view and the Details pane, polished video thumbnail cards with native Windows Shell hover infotips, and added click-on-selected-entry inline rename.
- **System Accent Color, Native Font Scaling, Smooth Scrolling & Pixelated Preview**: Added **Follow Windows system accent color**, native `setFontScale` global typography scaling with a Follow System option, smooth wheel scrolling preference (`smoothWheel`), pixelated image rendering mode in Quick Look, silent-in-tray Windows login autostart, middle-click open folder in new tab, `Ctrl+D` Recycle Bin alias, and interactive Windows uninstaller data/registry cleanup options.

### Changed
- **NSH 0.10.0 Upgrade & Unified Real-Time Quick Launcher**: Upgraded to NSH 0.10.0 (`linkedSignal`, `computed`, async `computed` loaders, `List` `onPrefetch` thumbnail/icon prefetching, native drag-and-drop pinned context menu reordering, and fading horizontal scroll edges), and unified app and file search in the Quick Launcher real-time index with MRU folder badges.
- **Centered Wide-Window Settings & Refined What's New Layout**: Centered the Settings content column on wide windows with live search docked in the left rail, aligned the What's New modal hierarchy, and adopted cached `Intl.Collator` natural sorting plus system short date formatting.

### Fixed
- **DWM Backdrop Transitions, Video Scrubber & Context Menu Responsiveness**: Staged Mica / Mica Alt / Solid transitions across DWM frames to prevent flicker, unified Quick Look video controls with a smooth 60fps scrubber and no startup flash, enabled immediate secondary right-click context menu reopening, and moved window mouse side-button navigation to `onMouseUp`.
- **Windows Shell, Clipboard, Drag-and-Drop & Details View Fixes (#11–#16)**: Published copied/cut files to the Windows clipboard (#13), launched external files and apps in their parent working directory (#11), restored window focus after shell selection (#12), pre-selected the default folder name in the New Folder dialog (#14), enabled resizing the Details Name column with synced horizontal scrolling (#15), fixed external drag-and-drop onto subfolders (#16), isolated shell thumbnail negative caching, and restored Quick Launcher global hotkey focus and blur-close sync.

## [0.4.3] - 2026-12-13

### Added
- **DiskTree Duplicate Finder & Safe NTFS Hardlink Deduplication**: Added a 4-stage funnel duplicate scanner built on DiskTree's CSR Arena with OS inode hardlink collapsing, partial/full BLAKE3 hashing, smart keep policies, Last-Copy Guard, crash-safe 4-step NTFS hardlink merging (dual-side TOCTOU verification plus cloud/system/VCS/ADS guards), and lightweight live external-change detection with a Rescan banner.
- **DiskTree Smart Space Health Analyzer**: Added instantaneous in-memory cleanup suggestions for regenerable developer build caches (`target`, `node_modules`, `.next`, `.vite`, `__pycache__`, etc.), old installers & disk images, already-extracted archives, and large crash dumps/stale logs, paired with a tri-state safe-selection checkbox and one-click Treemap drill-in.
- **Column-Major List View (#10)**: Added a Windows File Explorer-style column-major **List** view alongside Details, Grid, and Columns views.
- **SVG Image Rendering Across Previews & Thumbnails**: Added native SVG rendering in Quick Look, the Details pane, and Grid view thumbnails.
- **Mouse Side-Button Navigation & `Ctrl + Wheel` View Cycling**: Added mouse Back/Forward side-button directory navigation and `Ctrl + Wheel` cycling across icon sizes and view modes.

### Changed
- **Parallel Win32 Folder-Size Scanning & Sibling Cache Preservation**: Parallelized Win32 folder-size traversal and preserved unaffected sibling directory caches across file mutations.
- **Native Special Folder Icons, Hidden Item Dimming & Compact Update Indicator**: Rendered native Windows special folder icons, synced shortcut icon styles, dimmed hidden files and folders, and simplified the sidebar update indicator to an icon-only button.
- **Dynamic DiskTree Worker Presets & Scan-Time Control Guards**: Dynamically adapted DiskTree scan worker presets to the host CPU core count without duplicate tiers, and disabled conflicting toolbar/threshold controls while scans or dedupe jobs run.

### Fixed
- **1:1 DPI-Sharp Multi-Tier Windows Shell Icons**: Extracted multi-tier Windows Shell icons for crisp 1:1 DPI rendering across all icon sizes.
- **Relocated Windows User Folders via Known Folder API**: Resolved moved user folders (Desktop, Documents, Downloads, etc.) via the Windows Known Folder API with live refresh.
- **Flicker-Free Quick Look File Stepping**: Eliminated dialog fade flicker and toolbar layout shift when stepping between adjacent files in Quick Look.
- **Same-Folder Folder-Size Scan Stability**: Prevented same-folder updates from prematurely aborting in-progress folder-size scans.

## [0.4.2] - 2026-12-12

### Added
- **Customizable Keyboard Shortcuts**: Redesigned **Settings → Shortcuts** into an interactive keybinding editor grouped by **Navigation & Tabs**, **File Operations**, and **Views & Tools** with live key recording, platform-reserved key validation, inline conflict detection & replacement, per-action clear/reset, one-click reset-all, instant hot rebinding, and synced shortcut hints across toolbars, menus, and tray items.
- **Dedicated File Preview Settings**: Added **Settings → File Preview** to configure Spacebar Quick Look, default video/audio playback behavior (auto-play, mute, loop), code soft-wrap, Markdown rendered/source mode (plus live header toggle inside Quick Look), max inline text preview size, and Details pane inline text / 3D previews.
- **Global Columns View & Per-Folder View Toggle (#2)**: Columns view now applies globally across all hierarchical folders without clobbering saved per-folder Details/Grid layouts, preserves Columns view inside empty subfolders, and adds a **Remember view per folder** toggle under **Settings → Files & folders**.
- **Tab Bar Quick Gestures & Pinned Tab Ordering (#1)**: Added double-click and middle-click tab closing, mouse-wheel tab switching, automatic window close when closing the last unpinned tab, left-grouped pinned tab ordering, and streamlined tab context menus.

### Changed
- **Streamlined `.3mf` Interaction & Details Pane Layout**: Double-clicking `.3mf` files now opens them in the system default application (e.g. slicer) while pressing `Space` opens Quick Look and **Browse contents** enters the virtual archive view; fixed Details pane action button overflow.

### Fixed
- **RTL Arabic/Persian Cursive Shaping & Tab Path Tooltips (#3)**: Removed legacy zero-width Word Joiner injection that broke Arabic/Persian cursive ligatures, locked LTR base direction on single-line labels so RTL filenames keep proper layout and trailing extensions, calibrated Arabic/Persian width estimation, and added full-path hover tooltips to truncated tabs.
- **Tab-Switch Scroll & View State Preservation**: Preserved file list/grid scroll offsets, active Settings section/search/scroll position, Trash filter/sort state, and collapsed folder groups when switching between tabs.
- **Click Flicker & List Viewport Jump Prevention**: Stabilized `resource()` source keys and skipped no-op pane updates to eliminate redundant disk reloads and empty-folder flicker on click, and consumed `selectionScrollSeq` once so clicking list items never causes repeated viewport jumps.
- **Windows Shell Virtual Namespaces & Stale Favorites/Tags**: Forwarded Control Panel and virtual Windows shell namespaces back to Windows Explorer when registered as default handler; added one-click **Unpin from Favorites** on missing favorite folders and pruned deleted local paths from colored tags.
- **Auto-Updater Startup Retries & Clean Quit**: Retried failed startup update checks cleanly and aborted in-progress update downloads automatically when quitting from the system tray.

## [0.4.1] - 2026-12-11

### Added
- **CommandBar "Extract All" & Custom Destination Dialog**: Selecting any supported archive (`.zip`, `.7z`, `.rar`, `.tar.*`, `.gz`, `.3mf`) shows a contextual **Extract all** button in the CommandBar (alongside **Extract to…** in the context menu) that opens a Windows-style **Extract Compressed Folder** dialog with pre-filled destination path, native Windows folder picker (`Browse…`), automatic creation of new destination directories, and a **Show extracted files when complete** toggle.
- **Collapsible Group Headers in Details & Grid Views**: Added Windows File Explorer-style expand/collapse chevrons to group headers with click-to-toggle, right-click actions (**Collapse/Expand group**, **Collapse all groups**, **Expand all groups**), per-folder session memory, temporary auto-expand during search filtering, and auto-expand when revealing a file inside a collapsed group.
- **Windows Explorer-Style Downloads Defaults**: Uncustomized **Downloads** folders now default to **Group by Date modified** and **Sort by Date modified (descending)** while preserving any manual layout overrides.

### Changed
- **Explorer-Aligned Sort & Group Bucket Ordering**: Aligned folder/file positioning with Windows File Explorer (`IShellFolder::CompareIDs`, folders first when ascending and last when descending), reversed group bucket order when toggling ascending/descending direction, and defaulted first-click sorting on **Date modified** and **Size** columns to descending.
- **Reliable Automated Release Pipeline**: Adopted cached `native-shell/setup-nsh@v1` pinned to NSH `0.9.0` and fixed PowerShell `-PreviousArchives` argument binding in `scripts/package-windows.ps1` for delta patch packaging.

## [0.4.0] - 2026-12-11

### Added
- **Native Windows OLE Outbound File Drag-and-Drop**: Drag local files and folders out of VeloFiles directly into browsers, chat apps, Desktop, or other native Windows applications via `SHDoDragDrop` with self-drop protection.
- **Enhanced Tab Management & Drag Interactions**: Overflowing top tabs shrink and scroll smoothly with a pinned `+` button; tab context menus add Close Others / Close to Left / Close to Right / Close All (preserving pinned tabs); drag tabs across windows to merge, drag horizontally to reorder, or dwell 400ms (or hold `Shift`) over another tab to split into Dual Pane.
- **Encrypted Archives & Legacy GBK ZIP Support**: Browse and extract password-protected `.zip`, `.7z`, and `.rar` archives with password prompts, plus automatic GBK/GB18030 filename fallback for legacy Windows ZIP files.
- **Windows 11-Style WSL Linux Integration**: Collapsible top-level `Linux` Sidebar tree node with Tux icon, lazy distribution & subfolder expansion, `linux://` overview view, and `Linux > Distro > …` breadcrumb navigation.
- **File Shelf Drag-and-Drop Cues**: Displays a blue dashed drop bar above the Status Bar when dragging files while Shelf is collapsed, along with active highlights and an inline drop pill when Shelf is open.
- **Cancelable Update Downloads & Delta Patch Releases**: Auto-updater supports `AbortSignal` download cancellation and publishes binary `.patch` delta updates against recent releases.

### Changed
- **Large Folder Virtualization & Parallel Bulk Transfers**: Adopted NSH 0.9.0 `ReadonlyListSource` for large folders and parallelized cross-volume copy/move transfers.
- **Streaming `.tar.xz` & Faster `.7z` Extraction**: Switched `.tar.xz` extraction to streaming I/O without loading full archives into memory and improved `.7z` decoding throughput.
- **Unified Desktop Typography & Layout Alignment**: Standardized desktop font sizing across Sidebar, Settings, Address Bar, and compact controls, aligned the full-bleed Sidebar settings footer with the Status Bar, and eliminated CJK vertical clipping.
- **Modular Core Refactoring**: Split `actionsTransfer`, `App`, and `Sidebar` into focused, maintainable modules.

### Fixed
- **Exact File Selection for "Show in Folder" (`SHOpenFolderAndSelectItems`)**: Added an `IShellWindows` COM proxy and cold-start `/select` argument handling so revealing a file from external apps opens its folder, scrolls to it, and selects it directly.
- **Launch-at-Login Switch Jump**: Cached Windows login-startup state so re-entering Settings no longer causes the startup toggle to animate unexpectedly.
- **Release Notes Locale Sync**: Synced the What's New dialog immediately when switching UI languages and included localized Chinese release notes in update manifests.

## [0.3.0] - 2026-12-10

### Added
- **Marquee Drag-Selection in Details & Grid Views**: Click and drag across empty space in Details or Grid view to lasso-select multiple files with live visual highlight, `Ctrl` toggle and `Shift` additive modes, edge auto-scroll, and zero conflict with file drag-and-drop.
- **Floating Toast Notification Stack & Localized Errors**: Upgraded cramped status bar notices into a floating multi-toast stack with hover-pause, one-click error copying, Windows illegal filename validation, and localized native error messages.
- **Rolling Local Logging & UI Error Boundary**: Added a 2 MiB rolling local log file under `%LocalAppData%\VeloFiles\logs` with Rust panic hooks, an "Open logs folder" shortcut in Settings → About, and resilient `AppErrorBoundary` recovery cards.
- **Extract-Here Conflict Confirmation**: Extracting an archive directly into the current folder now inspects collisions across `.zip`, `.7z`, `.tar.*`, `.gz`, and `.rar` first and prompts with `Skip` / `Keep both` / `Overwrite` / `Apply to all` before writing.
- **System Tray Update Badge & Actions**: Shows a badged tray icon, dynamic version/progress tooltip, and one-click "Update Available…" / "Restart to Install" tray menu actions when updates are detected or ready.
- **Address Bar Breadcrumb Overflow & Sidebar Navigation Polish**: Caps overly long breadcrumb folder names with end ellipsis and full-name tooltips, collapses overflowing ancestor segments into a `···` dropdown menu, opens Home when clicking the "This PC" header (folding via chevron), and shows target subfolder names in extract context menu labels.

### Changed
- **Faster Archive Extraction (`zlib-rs` SIMD + Multi-Threaded ZIP)**: Switched `flate2` to the `zlib-rs` SIMD backend, added directory creation caching and raw metadata scanning, and implemented multi-threaded work-stealing parallel ZIP extraction.
- **Faster Permanent Delete & Instant Recycle Bin Preflight**: Upgraded permanent deletion to a single-pass multi-threaded leaf-file remover with Windows `\\?\` long-path support, and optimized Recycle Bin preflight with `FindNextFileW` metadata reuse plus a 120ms scan budget backed by `RecycleGuardSink`.
- **Streamlined Delete & System Tray Settings**: Moving items to the Recycle Bin now executes immediately without a confirmation dialog (while `Shift+Delete` and Recycle Bin overflow still confirm), and the system tray icon now follows background-resident mode directly.
- **Upgraded to NSH 0.9.0**: Upgraded all native extensions to `nsh-core 0.9.0` and icon modules to `0.2.4` for lower hidden-window memory usage, faster list/layout rendering, and embedded Windows executable version metadata.

### Fixed
- **Folder Size Calculation Infinite Loop**: Eliminated a reactive read-write ping-pong loop in `folderSizes.ts` when auto-calculating folder sizes during directory navigation.
- **Global Hotkey & Native Error Localization**: Localized global hotkey conflict error messages and native filesystem error feedback cleanly across English and Simplified Chinese.
- **Marquee Blank-Press Timing**: Cleared post-marquee blank-click suppression immediately on the next pointer down so rapid follow-up clicks to deselect always register.

## [0.2.0] - 2026-12-08

### Added
- **TortoiseGit-Style Git Status Overlays (`ext/git`)**: standalone Git native module showing bottom-left Fluent status badges, ancestor folder bubbling, multi-repo parent scanning, status bar branch/ahead-behind pill, debounced live repository watching with `.gitignore` filtering, and dedicated Git Settings.
- **File Shelf, Transfer Pause/Resume & Tab Drag-to-Detach**: cross-folder **File Shelf** staging dock (`Alt+Shift+S`), pause/resume support for active copy/move transfers, and dragging any tab outside the window to detach it into a new VeloFiles window.
- **Cloud Drives & WSL Discovery**: automatic Sidebar detection for OneDrive, iCloud, Dropbox, Google Drive, Nutstore, and other cloud providers plus registry-based WSL distribution browsing (`\\wsl.localhost\...`) without booting stopped VMs.
- **Enhanced Sidebar & Tab Bar Drag-and-Drop**: drag folders directly onto Sidebar **Favorites** to pin, drag files/folders onto colored **Tags** (with 320ms spring-load tab switching), drag folders onto the **Top Tab Bar** to open new tabs, and drag Sidebar shortcuts out onto tabs, folders, panes, Shelf, or Tags.
- **Non-Blocking Delete/Recycle Bin Progress & Nuke Guard**: live progress banner with cancellation for permanent delete and Recycle Bin jobs, plus automatic confirmation before permanently deleting items that exceed Recycle Bin limits.
- **Sidebar Update Controls & Release Notes Modal**: unobtrusive Sidebar footer update actions, optional auto-download with live progress spinner, and a built-in What's New dialog.

### Fixed
- **Directory/Git Watcher & Shutdown Hang Prevention**: fixed Win32 `WaitForMultipleObjects` stop-event starvation under write floods, offloaded directory & Git watcher open/stop joins off the UI thread, balanced COM `CoInitializeEx`/`CoUninitialize` in icon extraction (skipping disk icon queries on UNC/WSL paths), added overlapped Named Pipe timeouts for `VeloFilesIndexService`, and released retained shell menu COM sessions on app quit.
- **Drag Measurement & Slow Directory Feedback**: eliminated per-mouse-move `.measure()` IPC storms during drags, added measurement timeout guards, and added non-flickering slow directory switching indicators in `FileListView`.
- **Drive Capacities & Multi-Window Reliability**: live-refresh drive free space truncated to match Windows Explorer, localized default disk labels, and hardened transfer/delete/updater/multi-window edge cases.

## [0.1.0] - 2026-12-08

### Added
- **Tabbed file browsing on Windows** — Pin or duplicate tabs in the title bar, reopen closed tabs with `Ctrl+Shift+T`, or drag a tab into a new window. The app also includes a Home overview, optional session restore at startup, and support for multiple windows. Use `Ctrl+N` to open a new window, minimize to the system tray, or enable Single Window mode to reuse the existing window on relaunch.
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
