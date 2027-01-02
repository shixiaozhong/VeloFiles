<div align="center">

<img src="assets/icon.png" alt="VeloFiles icon" width="84" />

# VeloFiles

**A fast, lightweight native Windows file explorer built with Native Shell (NSH) and Rust.**

Tabs & dual panes · File Shelf · Quick Look · Instant search · Disk usage · Plugins

English · [简体中文](README.zh-CN.md)

[![CI](https://github.com/shixiaozhong/VeloFiles/actions/workflows/ci.yml/badge.svg)](https://github.com/shixiaozhong/VeloFiles/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/shixiaozhong/VeloFiles?display_name=tag)](https://github.com/shixiaozhong/VeloFiles/releases)
[![Downloads](https://img.shields.io/github/downloads/shixiaozhong/VeloFiles/total?color=8B5CF6)](https://github.com/shixiaozhong/VeloFiles/releases)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%20%2F%2011%20(x64%20%26%20ARM64)-0078D6)](#download--installation)
[![Built with](https://img.shields.io/badge/built%20with-NSH%20%2B%20Rust-F74C00)](docs/DEVELOPMENT.md)
[![License: MIT](https://img.shields.io/badge/license-MIT-22C55E)](LICENSE)

[Download for Windows](https://github.com/shixiaozhong/VeloFiles/releases/latest) · [Website](https://shixiaozhong.github.io/VeloFiles/) · [Features](#features) · [Screenshots](#screenshots) · [Plugins](#plugins) · [Development](docs/DEVELOPMENT.md) · [Changelog](CHANGELOG.md)

</div>

---

## Features

- **Design themes** — Open Settings → Appearance to switch from WinUI to VeloFiles Classic, Apple, shadcn, Material or HeroUI. Color mode and accent are saved separately.
- **Tabs and dual panes** — Switch between folders in tabs or open two side by side to drag files between them.
- **Windows address bar** — Press Ctrl+L and enter `..`, `%APPDATA%` or `shell:startup` to navigate. Enter `cmd` to open Command Prompt in the current folder or `notepad "meeting notes.txt"` to edit a file.
- **File Shelf** — Collect files from different folders, then copy, move or compress them together.
- **File search** — Find files by name or pinyin initials and filter by extension or tag. VeloFiles maintains the search index automatically.
- **Quick Look** — Press Space to preview images, videos, PDFs or code. Use the arrow keys to move between files.
- **Batch rename** — Replace text across filenames or number a set of photos. Preview the new names and check for conflicts before applying changes.
- **Archive browsing** — Browse ZIP, 7z and RAR archives like folders. Drag out just the files you want to extract.
- **Disk space analysis** — See which folders take up the most space on a color-coded map, drill down to large files or scan for duplicates.
- **[Plugins](#plugins)** — Use plugins to preview 3D models and PSD/RAW files, convert images in batches or see Git status badges.

## Screenshots

<p align="center">
  <a href="docs/shots/readme/workspace-en.png"><img src="docs/shots/readme/workspace-en.png" alt="Dual panes with three illustrations on the File Shelf" width="560"></a>
</p>

<details>
<summary>More screenshots · Quick Look, batch rename and disk usage</summary>

<table>
<tr>
<td width="33%" valign="top">
  <p><a href="docs/shots/readme/preview-en.png"><img src="docs/shots/readme/preview-en.png" alt="A mountain illustration in the dark Quick Look window" width="100%"></a></p>
  <strong>Quick Look</strong>
</td>
<td width="33%" valign="top">
  <p><a href="docs/shots/readme/rename-en.png"><img src="docs/shots/readme/rename-en.png" alt="Nine illustrations numbered in sequence starting with Landscape_01" width="100%"></a></p>
  <strong>Batch rename</strong>
</td>
<td width="33%" valign="top">
  <p><a href="docs/shots/readme/disk-en.png"><img src="docs/shots/readme/disk-en.png" alt="Video footage takes up the most space on the DiskTree map" width="100%"></a></p>
  <strong>Disk usage</strong>
</td>
</tr>
</table>

</details>

## Plugins

VeloFiles supports signed native plugins and reviewed [NSH UI extensions and hybrid plugins](docs/EXTENSIONS.md). Searching for `.stl` brings up **File Preview Extensions**, which lets you preview 3D models with Space.

<p align="center">
  <a href="docs/shots/readme/plugins-en.png"><img src="docs/shots/readme/plugins-en.png" alt="Plugin list, search and category filters in Settings" width="560"></a>
</p>

<details>
<summary>Browse all plugins</summary>

| Plugin | What it does |
| --- | --- |
| [File Preview Extensions](plugins/file-preview-pack) | Inspect STL, OBJ, GLB, glTF and 3MF models. Preview XLSX, DOCX and JSONL with Space. |
| [PSD & Camera RAW Preview](plugins/raw-psd-preview) | Preview PSD, PSB and supported camera RAW photos with Space, thumbnails and the details pane. |
| [Git Integration](plugins/git-integration) | See file and folder status, the current branch and commits ahead or behind. |
| [File Hasher & Verifier](plugins/file-hasher) | Calculate MD5, SHA-1, SHA-256 or SHA-512 and compare with a copied checksum. |
| [Batch Image Converter & Optimizer](plugins/image-tools) | Convert or resize images in batches, adjust JPEG quality and strip EXIF metadata. |
| [Ambient Wallpaper & Opacity](plugins/ambient-wallpaper) | Pick a local image or rotate a folder of wallpapers. Adjust blur and panel opacity. |
| [Directory Tree Exporter](plugins/export-tree) | Copy a folder tree as Markdown or ASCII with a depth limit and ignore rules. |
| [Batch Number Files](plugins/batch-number) | Prefix files or folders with sequential numbers, starting at a number you choose. |
| [Smart Collections](plugins/smart-collections) | Browse files that match saved filters across folders without moving them. |
| [Smart Organizer](plugins/smart-organize) | Preview and apply rules, watch for new files, or sort selected files by type. |
| [Developer Path Snippets](plugins/dev-snippets) | Copy selection paths as POSIX paths, a JSON array or Markdown links. |

</details>

<details>
<summary>How do I install and monitor plugins?</summary>

- Check response times, CPU, memory and I/O under **Activity**. Update or disable plugins under **Installed**.
- Install plugins from **Settings → Plugins → Browse Plugins**, or install a signed `.vfplugin` package from disk. VeloFiles only installs and runs plugins signed by VeloFiles. Native processes run in Windows AppContainer. Reviewed [NSH UI extensions](docs/EXTENSIONS.md) share VeloFiles’ access. Review the requested access before installing.

</details>

## Download & Installation

Choose a [release for Windows 10 or 11](https://github.com/shixiaozhong/VeloFiles/releases/latest) that matches your PC.

- **Intel or AMD** users should pick the installer ending in `x64-setup.exe`. For **Windows on ARM**, choose `arm64-setup.exe`.
- For the **portable version**, download the matching ZIP (`x86_64` for x64 or `aarch64` for ARM64), extract it in full and run `VeloFiles.exe`.

<details>
<summary>How can I verify the installer?</summary>

Run this in your downloads folder and compare the hash for your installer with `SHA256SUMS.txt` from the same release.

```powershell
Get-FileHash .\VeloFiles-v*-windows-*-setup.exe -Algorithm SHA256
```

</details>

## FAQ

<details>
<summary>How do full-disk search and automatic folder sizes work?</summary>

- **Index service** — The Windows installer sets up `VeloFilesIndexService`, sharing persistent NTFS and ReFS indexes between full-disk search and automatic folder sizes. The portable ZIP does not install a service on launch. Without the service or administrator access, search covers common user folders and folder sizes use recursive scans.
- **Independent controls** — Full-disk search is built in, while **Show folder sizes** and **Quick Launcher** are optional. Turn on **Quick Launcher** to set a global shortcut for its floating window; turning it off leaves **Ctrl+K** available for full-disk search. Legacy profiles with search disabled stay off until you click **Enable built-in search**.
- **Per-drive status & maintenance** — Open **Settings → Search & Launcher → Index status** to inspect each drive’s index state, rebuild the index, or clear saved snapshots. **Install service**, **Update service**, or **Repair service** appears only when needed.

</details>

<details>
<summary>How do I set VeloFiles as my default folder handler, use Win+E, or connect external apps?</summary>

- Open **Settings → General → Startup & Windows integration** to turn on **Open folders with VeloFiles** and **Open VeloFiles with Win+E** (or **Also open VeloFiles for Win+E and File Explorer icon**). All integrations are per-user (zero UAC) and can be turned off anytime to restore File Explorer.
- For **Win+E** to work after closing the window, keep **Keep running in background after closing window** enabled.
- To let local tools running under your Windows account read open tab paths, open folders, or select files, enable **Allow navigation from other apps** in **Settings → General** (off by default).

</details>

<details>
<summary>How do I restore folders or Win+E after uninstalling an older version?</summary>

1. Sign in to the affected Windows account and download the latest `setup.exe` installer from [GitHub Releases](https://github.com/shixiaozhong/VeloFiles/releases). The portable ZIP has no uninstaller.
2. Install VeloFiles in the **original installation folder** (by default, `%LOCALAPPDATA%\Programs\VeloFiles`). You can skip launching the app and enabling folder or Win+E integration.
3. Uninstall VeloFiles from **Windows Settings → Apps**, then try opening a folder and pressing `Win+E`. If the problem persists, report it in [#23](https://github.com/shixiaozhong/VeloFiles/issues/23).

</details>

## Feedback and contributions

When [reporting a bug](https://github.com/shixiaozhong/VeloFiles/issues/new?template=bug_report.yml), include your Windows version, VeloFiles version and steps to reproduce the problem. You can also [request a feature](https://github.com/shixiaozhong/VeloFiles/issues/new?template=feature_request.yml).

To contribute, see the [development guide](docs/DEVELOPMENT.md), [plugin protocol](docs/PLUGINS.md) and [design notes](DESIGN.md).

## Acknowledgments

[shadcn-nsh](https://github.com/aningdev/shadcn-nsh) provides the theme engine and shared controls.

Thank you to the [Native Shell (NSH)](https://nsh.dev/) team for the native desktop framework, the [Rust](https://www.rust-lang.org/) community for the tools and libraries VeloFiles relies on, and [Lucide](https://lucide.dev/) for the interface icons.

We’re grateful to every [contributor](https://github.com/shixiaozhong/VeloFiles/graphs/contributors) and everyone who reports bugs, shares steps to reproduce them, tests new releases or suggests improvements.

## License

Licensed under the [MIT License](LICENSE).

## Star History

<a href="https://www.star-history.com/#shixiaozhong/VeloFiles&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=shixiaozhong/VeloFiles&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=shixiaozhong/VeloFiles&type=Date" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=shixiaozhong/VeloFiles&type=Date" />
  </picture>
</a>
