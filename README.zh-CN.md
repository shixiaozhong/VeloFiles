<div align="center">

<img src="assets/icon.png" alt="VeloFiles 图标" width="84" />

# VeloFiles

**基于 Native Shell (NSH) 与 Rust 构建的轻量级原生 Windows 文件管理器。**

标签页工作区 · 双栏分屏 · 空格键 Quick Look 与 3D 预览 · 压缩包虚拟浏览 · DiskTree 空间分析 · 零 UAC 全盘秒搜

[English](README.md) · 简体中文

[![CI](https://github.com/shixiaozhong/VeloFiles/actions/workflows/ci.yml/badge.svg)](https://github.com/shixiaozhong/VeloFiles/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/shixiaozhong/VeloFiles?display_name=tag)](https://github.com/shixiaozhong/VeloFiles/releases)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%20%2F%2011%20(x64)-0078D6)](#下载与安装)
[![Built with](https://img.shields.io/badge/built%20with-NSH%20%2B%20Rust-F74C00)](#项目架构)
[![License: MIT](https://img.shields.io/badge/license-MIT-22C55E)](LICENSE)

[下载与安装](#下载与安装) · [核心特性](#核心特性) · [快捷键](#快捷键速查) · [项目架构](#项目架构) · [开发与构建](#开发与构建) · [更新日志](CHANGELOG.md)

</div>

---

## 核心特性

### 🗂️ 标签页工作区与双栏分屏
- **自定义标题栏标签页与多窗口**：支持固定/复制标签页、启动会话恢复、`Ctrl+Shift+T` 恢复已关闭标签页、主页总览以及相互隔离的多窗口实例（`Ctrl+N`）。
- **多视图与按目录记忆**：支持详细信息、网格（**超大 / 大 / 中 / 小图标**）、分栏（Miller Columns）、紧凑视图以及按名称 / 修改日期 / 类型 / 大小分组，并自动按目录记忆布局、图标大小、排序与分组方式。
- **左右双栏分屏（`Alt+Shift+P`）**：支持直接将顶部标签页拖拽到另一标签页或工作区左/右半区完成分屏，一键拆回独立标签页，支持互换/同步路径、`Tab` 切换活动面板，两侧拥有独立的导航历史、面包屑与视图模式。
- **智能地址栏与实时刷新**：`Ctrl+L` 编辑路径时提供实时路径自动补全与 `Tab` 最长公共前缀补全；基于 `ReadDirectoryChangesW` 实时监听目录变更；详细信息视图支持按需或自动计算文件夹大小（带 LRU 缓存）。

### 👁️ 空格键 Quick Look 与交互式 3D 预览
- **极速空格预览（`Space`）**：预览时可用 `←` / `→` 快速切换文件，支持代码/文本语法高亮（含行号与折叠）、Markdown（自动解析本地相对图片）、CSV/TSV 表格、图片、原生音视频内联播放，以及基于 Windows WinRT 的原生 PDF 多页预览。
- **交互式 3D 模型（`.stl`、`.obj`、`.glb`、`.gltf`）**：纯 Rust 解析器配合水密 O(N) 顶点聚类简化算法，在 Quick Look 与右侧详细信息面板中均提供离线 WebGL2 3D 视口（旋转/平移/缩放、线框模式、打印平台网格）。
- **文件属性（`Alt+Enter`）**：支持查看详细属性并按需计算 SHA-256 校验和。

### 📦 压缩包虚拟目录与 `.3mf` 检视器
- **像普通文件夹一样浏览压缩包（`archive://`）**：原生只读浏览 `.zip`、`.7z`、`.3mf`、`.tar`、`.tar.gz`/`.tgz`、`.tar.bz2`/`.tbz2`、`.tar.xz`/`.txz`、`.tar.zst`/`.tzst` 与 `.rar`，支持面包屑导航、空格键直接预览内部文件、外部程序打开临时文件、按选区解压以及拖出即解压。
- **专属 `.3mf` 3D 打印包检视器**：顶部横幅展示内嵌缩略图、切片软件/设计师/标题等元数据、模型/G-code/图片数量，一键跳转 `3D` / `Metadata`，对大型 `.model` XML 提供流式结构摘要，支持原生「在应用中打开」与「打开方式…」。
- **多格式异步压缩与解压**：支持 `.zip`、`.7z`、`.tar.*`、`.gz`、`.rar`，提供顶部进度横幅、Windows 任务栏进度与中途取消。

### 📊 磁盘空间分析（`DiskTree`）
- **按需启用的内置分析器**：在设置（`Ctrl+,`）中开启后，可从命令栏、目录/磁盘右键菜单或快速启动器一键扫描。
- **紧凑 Rust CSR Arena 扫描引擎**：多线程扫描并内置性能预设（`Miser` / `Balanced` / `Aggressive` / `Drain My Battery`），支持瞬时下钻、删除到回收站后的增量树更新，以及关闭标签页时的即时内存释放与空闲 LRU/TTL 清理。
- **交互式矩形树图（Treemap）**：支持 `Depth 1–3` 下钻与右键菜单、分类胶囊筛选、子树文件搜索、`大小` / `文件数` 指标切换、`最大` / `最旧` / `最新` 排序以及 `项目` / `最大文件` / `最多文件` 视图。

### ⚡ 快速启动器与零 UAC 全盘秒搜
- **快速启动器（`Alt+Space`）与窗口内全盘搜索（`Ctrl+K`）**：同时索引开始菜单、桌面快捷方式、系统工具与全盘文件；支持 MRU 频次排序、中文拼音全拼/首字母匹配、首字母缩写（`vcode`、`vscode`、`vs`）、前缀筛选（`a:`、`f:`、`d:`、`in:`、`ext:stl`、`tag:red`、`>`）以及内联计算器（`= (128 + 32) * 2`）。
- **零 UAC 后台索引服务（`VeloFilesIndexService.exe`）**：一次性 UAC 安装为 `LocalSystem` 服务后，利用 NTFS MFT（`FSCTL_ENUM_USN_DATA`）+ 实时 USN 日志（`FSCTL_READ_USN_JOURNAL`）与 ReFS / exFAT 并行 `ReadDirectoryChangesW` 维护索引，通过仅限本机的命名管道提供毫秒级查询——可承载 280 万+ 文件，空闲 0% CPU，轻睡眠内存仅约 5–15 MB。
- **全局唤醒快捷键**：支持自定义系统级热键（`Alt+Space`、`Ctrl+Shift+Space`、`Ctrl+Alt+Space`、`Alt+Q`）与最小化到系统托盘。

### 🛡️ 可靠文件操作与 Windows 原生集成
- **多任务并发传输与安全冲突处理**：支持多组异步分块复制/移动任务并发与取消、基于原子备份交换的命名冲突处理（覆盖 / 跳过 / 保留两者 + 应用到剩余冲突），以及完整的 `Ctrl+Z` / `Ctrl+Y` 撤销/重做栈。
- **拖拽操作与批量重命名**：支持跨目录、跨标签页、双栏、文件暂存架、侧边栏收藏夹/标签/磁盘及顶部标签栏拖拽（支持将文件夹拖入收藏夹固定、拖到标签打标、拖到顶部标签栏新建标签页，也支持从收藏夹拖出；默认移动，按住 `Ctrl` 复制，压缩包内拖出解压）；选中 2 个及以上文件按 `F2` 进入两阶段批量重命名（查找替换、前后缀、编号、大小写/扩展名），实时预览重名冲突。
- **原生 Windows 体验**：应用内回收站（`trash://`）、Finder 风格彩色文件标签（`tag:`，移动/撤销自动迁移）、一键导入 Windows 快速访问、STA COM 原生系统图标与「打开方式…」、Windows Terminal（`` Ctrl+` ``）/ VS Code 集成、内置整包自动更新（**设置 → 关于**）、中英双语（`zh-CN` / `en`）、4 套主题预设与 6 种强调色。

---

## 下载与安装

前往 [GitHub Releases](https://github.com/shixiaozhong/VeloFiles/releases) 下载最新 **Windows 10 / 11 (x64)** 版本：

| 安装包类型 | 文件命名格式 | 适用场景 |
| :--- | :--- | :--- |
| **Windows 安装包** | `VeloFiles-v*-windows-x64-setup.exe` | 标准安装，自动创建开始菜单快捷方式与卸载程序 |
| **绿色便携 / 自动更新 ZIP** | `VeloFiles-*-windows-x86_64.zip` | 解压即用，同时供内置整包自动更新（`latest.json`）拉取 |
| **校验和文件** | `SHA256SUMS.txt` | 用于校验下载文件完整性 |

在 PowerShell 中校验 SHA-256：

```powershell
Get-FileHash .\VeloFiles-v0.2.0-windows-x64-setup.exe -Algorithm SHA256
```

> **关于 `VeloFilesIndexService.exe`（可选组件）：** 安装包与便携版均已内置 `VeloFilesIndexService.exe`，但**不会**在安装或启动时自动注册服务。如需在不以管理员身份运行 VeloFiles 的前提下享受全盘 NTFS/ReFS 秒搜，请在 **设置（`Ctrl+,`）→ 工具** 中启用快速搜索并点击一次 **安装服务**。该服务仅通过本机 Named Pipe 通信，无任何网络访问。

---

## 快捷键速查

| 快捷键 | 功能说明 |
| :--- | :--- |
| `Alt+Space` | 打开/关闭快速启动器（可配置为全局唤醒热键） |
| `Ctrl+K` | 聚焦搜索框并切换至 **全盘搜索** 模式 |
| `Ctrl+F` | 在当前目录内过滤/搜索 |
| `Ctrl+L` | 编辑地址栏路径（支持实时补全与 `Tab` 补全） |
| `Space` | 打开/关闭 Quick Look 快速预览（`←` / `→` 切换相邻文件） |
| `Alt+Enter` | 打开文件属性弹窗（支持按需计算 SHA-256） |
| `Alt+Shift+P` | 开启/关闭左右双栏分屏（`Tab` 切换活动面板） |
| `Alt+Shift+S` | 开启/关闭跨目录 **文件暂存架** |
| `Ctrl+N` | 新建独立窗口 |
| `Ctrl+T` / `Ctrl+W` / `Ctrl+Shift+T` | 新建标签页 / 关闭标签页 / 恢复上次关闭的标签页 |
| `Alt+←` / `Alt+→` / `Alt+↑`（`Backspace`） | 后退 / 前进 / 返回上级目录 |
| `F5` / `Ctrl+R` | 刷新当前目录 |
| `Ctrl+Shift+N` | 新建文件夹 |
| `F2` | 单个文件内联重命名 / 选中 2+ 项打开 **批量重命名** |
| `Ctrl+C` / `Ctrl+X` / `Ctrl+V` | 复制 / 剪切 / 粘贴 |
| `Ctrl+Shift+C` | 复制选中文件的完整路径 |
| `Ctrl+Z` / `Ctrl+Y`（`Ctrl+Shift+Z`） | 撤销 / 重做文件操作 |
| `Delete` / `Shift+Delete` | 移至回收站 / 永久删除 |
| `` Ctrl+` `` | 在 Windows Terminal 中打开当前目录 |
| `Ctrl+,` | 打开设置 |

---

## 项目架构

VeloFiles 采用 **NSH 混合模式（Mixed Mode）**：前端为响应式 TSX 界面层，后端由 **6 个独立 Rust `nshm` 原生扩展 Crate**（阻塞型文件/COM/Git/压缩包任务均已卸载至后台线程池）以及可选的独立 Windows 索引服务二进制组成。

```mermaid
flowchart LR
  UI["TSX 响应式界面<br/>App.tsx · src/components/ · src/store/"]
  FS["ext/explorer-fs<br/>文件系统 · 传输队列 · 压缩包 · 目录监听"]
  PV["ext/file-preview<br/>3D 模型 · PDF · 3MF · 文本/表格/MD"]
  DT["ext/disk-tree<br/>CSR Arena 扫描器 · 矩形树图聚合"]
  GT["ext/git<br/>Git 状态角标 · 实时仓库监听"]
  OS["ext/os-shell<br/>磁盘 · 云盘/WSL · 回收站 · COM 壳层"]
  QS["ext/quick-search<br/>快速启动器 · 拼音匹配 · 全局热键"]
  SVC["VeloFilesIndexService.exe<br/>NTFS MFT/USN · ReFS 后台索引"]

  UI --> FS
  UI --> PV
  UI --> DT
  UI --> GT
  UI --> OS
  UI --> QS
  QS <-->|"本机 Named Pipe"| SVC
```

```text
App.tsx                              多窗口壳层、托盘生命周期与全局快捷键映射
nsh.json                             应用清单、权限声明与原生扩展配置
src/
├── archivePath.ts                   虚拟 `archive://` 路径解析与格式识别
├── batchRename.ts                   两阶段批量重命名规则引擎与冲突校验
├── pathAutocomplete.ts              地址栏草稿解析与最长公共前缀补全引擎
├── format.ts / i18n.ts              格式化工具与中/英本地化加载器
├── ui/                              设计系统 Token、主题/可视化色板与基础控件
├── store/
│   ├── actionsCore.ts               多窗口来源上下文、CRUD、弹窗与标签同步
│   ├── actionsHistory.ts            撤销/重做历史栈与逆操作执行器
│   ├── actionsTransfer.ts           并发传输队列、冲突策略与压缩/解压任务
│   ├── tabsFactory.ts / tabsSession.ts / tabsDiskTree.ts
│   │                                多窗口标签页、双栏状态、会话恢复与 DiskTree 联动
│   └── prefs.ts / launcher.ts / dragDrop.ts / folderSizes.ts / tags.ts / directoryWatch.ts / windows.ts
└── components/
    ├── file-list/                   详情/网格列表、压缩包/.3mf 横幅、右键菜单与交互
    ├── disk-tree/                   控制栏、目录行、矩形树图面板与辅助模块
    ├── settings/                    常规、外观、文件、工具与关于分节页面
    ├── preview/                     音视频、WinRT PDF 与 CSV/TSV 表格预览组件
    └── ...                          TitleBar、Sidebar、AddressBar、CommandBar、DetailsPane、
                                     QuickLookModal、Model3dViewer、QuickLauncherModal、TrashView 等
ext/
├── explorer-fs/                     目录枚举、CRUD、异步传输（暂停/恢复）、删除任务、archive/{browse,compress,extract}、监听
├── file-preview/                    STL/OBJ/GLB 解析与网格简化、PDF 渲染、压缩包/.3mf 预览
├── disk-tree/                       多线程 CSR Arena 扫描器、Treemap 聚合与空闲 LRU/TTL 清理
├── git/                             TortoiseGit 风格状态角标、祖先冒泡、多仓库扫描与防抖实时仓库监听
├── os-shell/                        驱动器、云盘与 WSL 探测、回收站（超限防护与进度）、Win32 图标与快速访问 COM
└── quick-search/                    应用/文件检索、拼音匹配、全局热键与 VeloFilesIndexService 二进制
tests/                               按业务域拆分的 E2E 测试套件（fileOps、archivesAndPreview、viewsAndTabs、settingsAndLauncher、gitStatus、p1Productivity）
scripts/package-windows.ps1          Windows 发版打包脚本（便携 ZIP、Inno Setup 安装包与 SHA256SUMS）
```

---

## 开发与构建

### 环境要求
- **Windows 10 / 11 (x64)**
- **Rust 工具链**（`rustup` / `cargo`，MSVC 目标）
- **NSH CLI**（`nsh 0.8.0`）：
  ```powershell
  irm https://nsh.dev/install.ps1 | iex
  ```
- *（可选）* **Inno Setup 6**（`iscc`），用于生成 `.exe` 安装包

### 编译与运行

```powershell
# 1. 编译可选的后台全盘索引服务二进制
cargo build --release --manifest-path ext/quick-search/Cargo.toml --bin VeloFilesIndexService

# 2. 对 Rust 扩展与 TSX 代码进行类型检查
nsh check

# 3. 打包桌面应用
nsh build

# 4. 启动 VeloFiles
nsh run
```

### 运行测试

```powershell
# Rust 单元测试
cargo test --manifest-path ext/disk-tree/Cargo.toml
cargo test --manifest-path ext/explorer-fs/Cargo.toml
cargo test --manifest-path ext/file-preview/Cargo.toml
cargo test --manifest-path ext/git/Cargo.toml
cargo test --manifest-path ext/os-shell/Cargo.toml
cargo test --manifest-path ext/quick-search/Cargo.toml

# TSX 单元测试
nsh test src/archivePath.test.tsx src/batchRename.test.tsx src/format.test.tsx src/pathAutocomplete.test.tsx src/store/actions.test.tsx

# 无头桌面 UI 端到端测试套件
nsh test App.test.tsx
nsh test tests/fileOps.test.tsx
nsh test tests/archivesAndPreview.test.tsx
nsh test tests/viewsAndTabs.test.tsx
nsh test tests/settingsAndLauncher.test.tsx
nsh test tests/gitStatus.test.tsx
nsh test tests/p1Productivity.test.tsx
```

### 发版打包

```powershell
# 在 .nsh/out/release/ 下生成便携版 ZIP、Inno Setup 安装包与 SHA256SUMS.txt
pwsh -File scripts/package-windows.ps1
```

---

## 参与贡献与文档

- 查看 [CHANGELOG.md](CHANGELOG.md) 了解版本变更，查看 [DESIGN.md](DESIGN.md) 了解设计说明。
- 欢迎通过 [Bug 反馈](https://github.com/shixiaozhong/VeloFiles/issues/new?template=bug_report.yml) 或 [功能建议](https://github.com/shixiaozhong/VeloFiles/issues/new?template=feature_request.yml) 提交 Issue。
- 欢迎提交 Pull Request——请在提交前运行 `nsh check` 及相关单元/E2E 测试。

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
