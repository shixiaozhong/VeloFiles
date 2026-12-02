# VeloFiles

A fast, lightweight native Windows desktop file explorer built with **Native Shell (NSH)** and **Rust** (`nshm` crates), combining an Arke-inspired tabbed workspace, deep Spacebar Quick Look previews, and a Listary-style Quick Launcher backed by a low-memory NTFS MFT & ReFS background indexing service.

## Highlights

- **Arke-Inspired Tabbed Shell**
  - Custom integrated TitleBar tabs with pinning, duplication, and a Home overview page
  - Details table, Thumbnail Grid, Miller Columns, and side-by-side **Dual Pane** (`Alt+Shift+P`)
  - Drag-and-drop Sidebar shortcut & Favorites reordering, plus opt-in Windows Quick Access sync (`Off` / `Sync now` / `Auto sync`)
  - Full-page Arke-style **Settings** tab (`Ctrl+,`) with live `Find a setting` search, 4 theme presets (`System` / `Light` / `Dark` / `Dark Gray`), 6 accent colors, and Lucide / Windows native shell icon toggle

- **Spacebar Quick Look & Details Inspector**
  - **Interactive 3D Models** (`.stl`, `.obj`, `.glb`, `.gltf`): pure-Rust parsers + watertight O(N) Vertex Clustering simplification + offline WebGL2 viewport (orbit/pan/zoom, wireframe, build plate grid) in both Quick Look and right-side Details Pane
  - **Archives & `.3mf` Inspector**: collapsible folder tree preview, embedded `.3mf` thumbnail extraction, inline text/XML structure inspection, and native `Open` / `Open with…` launching
  - **Native PDF Page Preview** via Windows WinRT `Windows.Data.Pdf.PdfDocument` with multi-page navigation
  - **Syntax-Highlighted Code & Text** with line numbers & folding, **Markdown** with relative local image resolution, and **CSV/TSV** tabular preview
  - Multi-format compress/extract (`.zip`, `.7z`, `.tar`, `.tar.gz`, `.tar.bz2`, `.tar.xz`, `.tar.zst`, `.rar`) & Properties dialog (`Alt+Enter`) with on-demand SHA-256 hashing

- **Listary-Style Quick Launcher & Full-Disk Search (`Ctrl+K` / `Alt+Space`)**
  - **Zero-UAC Full-Disk Background Service (`nsh-index-service.exe`)**: one-time UAC install runs a `LocalSystem` Windows service that enumerates NTFS MFT (`FSCTL_ENUM_USN_DATA`) + live USN Journal (`FSCTL_READ_USN_JOURNAL`) AND parallel-indexes ReFS Dev Drives / exFAT with `ReadDirectoryChangesW`, serving queries over a local-only Named Pipe
  - **Compact 16-Byte Arena Index**: ~190 MB RAM for 2.8M+ live-indexed files at 0% idle CPU, with multi-core chunked top-K scanning
  - **Windows App Launcher**: indexes Start Menu, Desktop shortcuts, and built-in system tools with native Windows icons, MRU frequency ranking, Chinese pinyin initials/full matching, acronym matching (`vcode`, `vscode`, `vs`, `qlm`), prefixes (`a:`, `f:`, `d:`, `in:`, `ext:stl`, `>` commands), and inline calculator (`= (128 + 32) * 2`)
  - Optional Windows **Global Wake Hotkey** (`Alt+Space`, `Ctrl+Shift+Space`, `Ctrl+Alt+Space`, `Alt+Q`)

## Architecture

VeloFiles uses NSH **Mixed Mode** (TSX reactive UI + 4 standalone Rust `nshm` crates):

```text
App.tsx                         Main window shell & global keymaps
src/
├── ui/                         Design system tokens, theme presets, styled controls
├── store/                      Reactive state (tabs, prefs, file actions, launcher)
└── components/                 TitleBar, Sidebar, AddressBar, FileListView, FileColumnsView,
                                DetailsPane, QuickLookModal, Model3dViewer, QuickLauncherModal,
                                PropertiesDialog, SettingsView
ext/
├── explorer-fs/                Directory listing, CRUD, copy/move, multi-format archives, SHA-256
├── file-preview/               3D STL/OBJ/GLB parser & simplifier, PDF renderer, archive/3MF/CSV/MD preview
├── os-shell/                   Drives, Recycle Bin, Win32 shell icons, Open With, Quick Access COM
└── quick-search/               Quick Launcher engine, NTFS MFT/USN + ReFS indexer, pinyin matcher,
                                global hotkey, and standalone `nsh-index-service` Windows service binary
```

## Development

Prerequisites: [NSH CLI](https://nsh.dev) (`nsh 0.7.2`) and Rust toolchain (`cargo`).

```powershell
# Build the optional Windows background index service binary (for full-disk NTFS/ReFS search)
cargo build --release --manifest-path ext/quick-search/Cargo.toml --bin nsh-index-service

# Type-check Rust + TSX
nsh check

# Bundle app
nsh build

# Run all Rust unit tests + headless desktop UI tests
nsh test

# Launch desktop app
nsh run
```
