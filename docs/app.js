/**
 * VeloFiles GitHub Pages — zero-dependency interactive controller.
 *
 * To replace any live HTML preview with your real screenshots later, drop images into
 * `docs/shots/` (see `docs/shots/README.md`) and populate the matching entry below:
 *
 *   workspace: { light: './shots/workspace-light.webp', dark: './shots/workspace-dark.webp' }
 */
const SHOT_IMAGES = {
  workspace: null,
  preview: null,
  disktree: null,
  launcher: null,
};

const REPO = "shixiaozhong/VeloFiles";

const I18N = {
  en: {
    _title: "VeloFiles — Fast, Native Windows File Explorer",
    _desc:
      "A native Windows file manager with dual panes, Quick Look, DiskTree and optional plugins for Git, 3D models and batch operations.",
    "nav.skip": "Skip to content",
    "nav.showcase": "Preview",
    "nav.features": "Features",
    "nav.shortcuts": "Shortcuts",
    "nav.architecture": "Architecture",
    "nav.releases": "Releases",
    "theme.toDark": "Switch to dark theme",
    "theme.toLight": "Switch to light theme",
    "hero.badge": "Windows 10 / 11 (x64 & ARM64) · Native Rust + NSH · MIT",
    "hero.what": "A native file manager for Windows.",
    "hero.sub":
      "Organize files across two panes, preview with Space and search your drives. Add <a href=\"#plugins\">plugins</a> for Git status, 3D models and batch tools.",
    "install.tabInstaller": "Installer (.exe)",
    "install.tabPortable": "Portable (.zip)",
    "install.tabSource": "Build from Source",
    "install.installerHint":
      "Includes a Start menu shortcut and an uninstaller. Choose x64 or ARM64 for your PC.",
    "install.downloadExe": "Download Installer",
    "install.verifyNote": "Copy the PowerShell command to check the SHA-256 hash.",
    "install.allAssets": "All release assets & SHA256SUMS",
    "install.portableHint":
      "Portable Windows build for x64 or ARM64.",
    "install.downloadZip": "Download ZIP",
    "install.portableNote":
      "Launch VeloFiles.exe after extracting the entire ZIP. Indexing is optional.",
    "install.changelog": "Changelog",
    "install.sourceNote":
      "Windows 10/11 · Rust 1.100+ (MSVC) · NSH CLI 0.10.1+",
    "install.devGuide": "Build guide",
    "shots.workspace": "Workspace & Dual Pane",
    "shots.preview": "Quick Look & 3D",
    "shots.disktree": "DiskTree Analyzer",
    "shots.launcher": "Quick Launcher",
    "mock.dualPane": "Dual Pane",
    "mock.fileShelf": "File Shelf (3)",
    "mock.quickAccess": "Quick Access",
    "mock.cloudWsl": "Cloud & WSL",
    "mock.drives": "Drives",
    "mock.shelfLabel": "Shelf",
    "mock.copyHere": "Copy Here",
    "mock.compress": "Compress",
    "mock.inspectorTitle": "File Preview Extensions · 3D",
    "mock.formatsTitle": "Also Instant via Spacebar",
    "mock.dtAnalyzer": "Analyzer",
    "mock.dtDuplicates": "Duplicates",
    "mock.dtHealth": "Space Health",
    "metrics.m1": "Open the Quick Launcher",
    "metrics.m2": "Preview the selected file",
    "metrics.m3": "Toggle Dual Pane",
    "metrics.m4": "Open the File Shelf",
    "features.kicker": "Capabilities",
    "features.heading": "Find, preview and organize files",
    "features.sub":
      "Switch between folders, inspect archives and manage transfers from one workspace.",
    "features.f1t": "Tabs, Dual Pane and File Shelf",
    "features.f1d":
      "Titlebar tabs with drag-to-detach windows, side-by-side Dual Pane, Miller Columns, per-folder view memory, and a cross-folder File Shelf staging dock.",
    "features.f2t": "Quick Launcher and full-disk search",
    "features.f2d":
      "Press Alt+Space for apps and calculations, or Ctrl+K to search your drives. Narrow results with pinyin initials, extensions or tags. Enable the optional index service under Settings → Search & Launcher.",
    "features.f3t": "Quick Look and 3D previews",
    "features.f3d":
      "Preview code, Markdown, images, media and PDFs with Space. Add File Preview Extensions for 3D models, spreadsheets and Word documents. Use the arrow keys to move between files.",
    "features.f4t": "Virtual archives and .3mf inspector",
    "features.f4d":
      "Browse .zip, .7z, .rar, .3mf, and .tar.* like folders with Spacebar preview and drag-out extraction, plus embedded slicer metadata for .3mf files.",
    "features.f5t": "Built-in DiskTree and dedupe",
    "features.f5d":
      "Multi-threaded Rust CSR Arena scanner with interactive Squarified Treemap, duplicate finder, NTFS hardlink merge, and instant RAM release on tab close.",
    "features.f6t": "Git Integration plugin",
    "features.f6d":
      "Install Git Integration to see changes on files and parent folders. Check the current branch and how far it is ahead or behind from the status bar.",
    "features.f7t": "Cloud drives and zero-boot WSL",
    "features.f7d":
      "Detects OneDrive, iCloud, Dropbox, Google Drive, Nutstore, Nextcloud, and CfApi sync roots alongside registry-discovered WSL distros without waking VMs.",
    "features.f8t": "Transfer queue and batch rename",
    "features.f8d":
      "Pause or resume transfers from the bottom bar. Preview name conflicts with F2, identify deleted files by icon and restore them in the Recycle Bin.",
    "nav.plugins": "Plugins",
    "plugins.kicker": "Plugin Marketplace",
    "plugins.title": "Nine official plugins",
    "plugins.intro": "The Plugin Marketplace is still in development. Here’s a preview of the official plugins.",
    "plugins.guide": "Plugin guide (中文) ↗",
    "help.heading": "Installation and troubleshooting",
    "help.appearance": "How do I change the window background?",
    "help.appearanceText": "In Settings → Appearance, choose an accent color and a window material such as Mica or Acrylic on supported systems. Install Ambient Wallpaper & Opacity to use local photos or adjust panel transparency.",
    "help.install": "Why can’t I find the Plugin Marketplace in Settings?",
    "help.installText": "The Plugin Marketplace isn’t available in the public release yet. The plugin descriptions on this page refer to the development build.",
    "help.trust": "What does a verified signature mean?",
    "help.trustText": "VeloFiles only installs and runs officially signed plugins. The signature verifies the publisher and the integrity of the files. Plugins run in Windows AppContainer. Review which files and operations VeloFiles makes available before installing.",
    "help.monitor": "Where can I check plugin activity?",
    "help.monitorText": "Open Settings → Plugin Marketplace → Activity to check response times, timeouts, CPU and memory. Stop idle processes here or disable a plugin under Installed.",
    "help.explorer": "Folders or Win+E stopped working after uninstall. What can I do?",
    "help.explorerText": "Sign in to the affected Windows account. Install the updated version with the setup.exe installer in the original folder, then uninstall it from Windows Settings → Apps. You can skip launching VeloFiles. The portable ZIP has no uninstaller.",
    "help.download": "Get the installer",
    "plugins.file-preview-pack": "File Preview Extensions",
    "plugins.file-preview-pack.desc": "Inspect STL, OBJ, GLB, glTF and 3MF models. Preview XLSX, DOCX and JSONL with Space.",
    "plugins.git-integration": "Git Integration",
    "plugins.git-integration.desc": "See file and folder status, the current branch and commits ahead or behind.",
    "plugins.file-hasher": "File Hasher & Verifier",
    "plugins.file-hasher.desc": "Calculate MD5, SHA-1, SHA-256 or SHA-512 and compare with a copied checksum.",
    "plugins.image-tools": "Batch Image Converter & Optimizer",
    "plugins.image-tools.desc": "Convert or resize images in batches, adjust JPEG quality and strip EXIF metadata.",
    "plugins.ambient-wallpaper": "Ambient Wallpaper & Opacity",
    "plugins.ambient-wallpaper.desc": "Pick a local image or rotate a folder of wallpapers. Adjust blur and panel opacity.",
    "plugins.export-tree": "Directory Tree Exporter",
    "plugins.export-tree.desc": "Copy a folder tree as Markdown or ASCII with a depth limit and ignore rules.",
    "plugins.batch-number": "Batch Number Files",
    "plugins.batch-number.desc": "Prefix files or folders with sequential numbers, starting at a number you choose.",
    "plugins.smart-organize": "Smart Folder Organizer",
    "plugins.smart-organize.desc": "Move selected files into subfolders by category or extension.",
    "plugins.dev-snippets": "Developer Path Snippets",
    "plugins.dev-snippets.desc": "Copy selection paths as POSIX paths, a JSON array or Markdown links.",
    "keymaps.kicker": "Keyboard-First",
    "keymaps.heading": "Instant flow, hands on keys",
    "keymaps.fAll": "All",
    "keymaps.fSearch": "Search & Preview",
    "keymaps.fNav": "Workspace",
    "keymaps.fOps": "File Ops",
    "keymaps.caption": "VeloFiles keyboard shortcuts",
    "keymaps.colAction": "Action",
    "keymaps.colShortcut": "Shortcut",
    "keymaps.colScope": "Scope",
    "keymaps.r1a": "Toggle Quick Launcher",
    "keymaps.r1s": "Global / In-app",
    "keymaps.r2a": "Full-disk global search",
    "keymaps.r2s": "Address bar",
    "keymaps.r3a": "Quick Look preview",
    "keymaps.r3s": "← / → steps files",
    "keymaps.r4a": "Side-by-side Dual Pane",
    "keymaps.r4s": "Tab switches pane",
    "keymaps.r5a": "Cross-folder File Shelf",
    "keymaps.r5s": "Staging dock",
    "keymaps.r6a": "Edit path with autocomplete",
    "keymaps.r6s": "Tab completes prefix",
    "keymaps.r7a": "Inline / Batch Rename",
    "keymaps.r7s": "1 item / 2+ items",
    "keymaps.r8a": "New / Close / Reopen tab",
    "keymaps.r8s": "Workspace",
    "keymaps.r9a": "Open the configured terminal",
    "keymaps.r9s": "Current folder",
    "keymaps.r10a": "Undo / Redo file ops",
    "keymaps.r10s": "Copy, move, rename",
    "arch.kicker": "Architecture",
    "arch.heading": "Inside VeloFiles",
    "arch.sub":
      "Native Shell powers the desktop interface. Rust modules handle file operations, search and previews. Plugins run in separate processes.",
    "arch.c1":
      "Directory listing, ReadDirectoryChangesW live watching, virtual archive:// browsing, chunked Pause/Resume transfers, and SHA-256 hashing.",
    "arch.c2":
      "An optional local service tracks NTFS changes through the USN Journal. Installation needs administrator approval. Everyday searches run as a regular user.",
    "arch.c3":
      "Renders PDF pages and SVG images. File Preview Extensions supplies 3D geometry for the native GPU viewer.",
    "arch.c4":
      "Multi-threaded storage scanner with compact CSR arena memory layout, squarified treemap layout, funnel deduplication, and NTFS hardlink merge.",
    "arch.c5":
      "Verifies official signatures and starts plugins in Windows AppContainer. The host grants file handles and directory metadata on demand and retires idle or unresponsive workers.",
    "arch.c6":
      "Native STA COM shell icons, Open with… dialogs, CfApi cloud sync roots, HKCU zero-boot WSL discovery, and Windows Recycle Bin integration.",
    "callout.title": "Open source, MIT licensed, and strictly local-first.",
    "callout.desc":
      "The optional VeloFilesIndexService.exe communicates exclusively over a local Windows Named Pipe with zero network access — and is never installed without your consent.",
    "callout.star": "Star on GitHub",
    "callout.feedback": "Feedback",
    "footer.left":
      "MIT License · Independent open-source project, not affiliated with Microsoft.",
    "footer.changelog": "Changelog",
    "footer.design": "Design Notes",
  },
  "zh-CN": {
    _title: "VeloFiles — 轻量级原生 Windows 文件管理器",
    _desc:
      "原生 Windows 文件管理器，支持双栏、空格预览和磁盘分析，可按需安装 Git、3D 模型预览与批量处理插件。",
    "nav.skip": "跳到正文",
    "nav.showcase": "界面预览",
    "nav.features": "核心特性",
    "nav.shortcuts": "快捷键",
    "nav.architecture": "底层架构",
    "nav.releases": "发行版",
    "theme.toDark": "切换到深色模式",
    "theme.toLight": "切换到浅色模式",
    "hero.badge": "Windows 10 / 11 (x64 / ARM64) · Rust + NSH 原生构建 · MIT 开源",
    "hero.what": "原生 Windows 文件管理器",
    "hero.sub":
      "用双栏整理文件，按空格快速预览，跨磁盘搜索。通过<a href=\"#plugins\">插件市场</a>按需添加 Git 角标、3D 模型预览与批量工具。",
    "install.tabInstaller": "安装包 (.exe)",
    "install.tabPortable": "便携版 (.zip)",
    "install.tabSource": "源码构建",
    "install.installerHint":
      "包含开始菜单快捷方式和卸载程序。请按设备选择 x64 或 ARM64。",
    "install.downloadExe": "下载安装包",
    "install.verifyNote": "点击复制按钮获取 PowerShell SHA-256 校验命令。",
    "install.allAssets": "查看全部安装包与 SHA256SUMS",
    "install.portableHint": "适用于 Windows x64 或 ARM64 的便携版。",
    "install.downloadZip": "下载便携版 ZIP",
    "install.portableNote": "完整解压后运行 VeloFiles.exe。可按需启用索引服务。",
    "install.changelog": "更新日志",
    "install.sourceNote": "Windows 10/11 · Rust 1.100+（MSVC）· NSH CLI 0.10.1+",
    "install.devGuide": "开发与构建文档",
    "shots.workspace": "工作区与双栏",
    "shots.preview": "3D & 空格预览",
    "shots.disktree": "DiskTree 空间分析",
    "shots.launcher": "全盘秒搜",
    "mock.dualPane": "左右双栏",
    "mock.fileShelf": "文件暂存架 (3)",
    "mock.quickAccess": "快速访问",
    "mock.cloudWsl": "云盘与 WSL",
    "mock.drives": "磁盘驱动器",
    "mock.shelfLabel": "暂存架",
    "mock.copyHere": "复制到此",
    "mock.compress": "打包压缩",
    "mock.inspectorTitle": "文件预览扩展 · 3D",
    "mock.formatsTitle": "空格键同时秒开",
    "mock.dtAnalyzer": "空间分析",
    "mock.dtDuplicates": "重复文件",
    "mock.dtHealth": "空间健康",
    "metrics.m1": "打开快速启动器",
    "metrics.m2": "预览选中文件",
    "metrics.m3": "切换左右双栏",
    "metrics.m4": "打开文件暂存架",
    "features.kicker": "核心能力",
    "features.heading": "查找、预览与整理文件",
    "features.sub":
      "在同一个工作区切换目录、查看压缩包内容并管理传输任务。",
    "features.f1t": "标签页、双栏与文件暂存架",
    "features.f1d":
      "自定义标题栏标签页支持拖出成独立窗口，内置左右双栏分屏、Miller 分栏、按目录记忆视图以及跨目录文件暂存架。",
    "features.f2t": "快速启动器与全盘搜索",
    "features.f2d":
      "用 Alt+Space 启动应用或计算算式，按 Ctrl+K 搜索全盘。用拼音首字母、扩展名或标签缩小范围。可在「设置 → 搜索与启动器」中启用索引服务。",
    "features.f3t": "空格预览与 3D 模型",
    "features.f3d":
      "按空格预览代码、Markdown、图片、音视频和 PDF。安装「文件预览扩展」后还能查看 3D 模型、电子表格和 Word 文档。用左右方向键切换文件。",
    "features.f4t": "压缩包虚拟浏览与 .3mf 检视器",
    "features.f4d":
      "像普通文件夹一样只读浏览 .zip、.7z、.rar、.3mf 与 .tar.*，支持空格预览与拖出即解压；内置 .3mf 专属切片元数据检视。",
    "features.f5t": "内置 DiskTree 空间分析与去重",
    "features.f5d":
      "多线程 Rust CSR Arena 扫描引擎，支持交互式矩形树图、重复文件查找与 NTFS 硬链接合并，关闭标签页即刻释放内存。",
    "features.f6t": "Git 仓库集成插件",
    "features.f6d":
      "安装「Git 仓库集成」后，文件和上级文件夹会显示状态角标。底部状态栏可查看当前分支和领先或落后的提交数。",
    "features.f7t": "云盘识别与零唤醒 WSL 浏览",
    "features.f7d":
      "侧边栏自动识别 OneDrive、iCloud、Dropbox、Google Drive、坚果云、Nextcloud 与 CfApi 同步根目录，并免唤醒直连 WSL 发行版。",
    "features.f8t": "传输队列与批量重命名",
    "features.f8d":
      "在底部任务栏暂停或恢复传输。按 F2 批量重命名并预览冲突，在回收站通过文件类型图标识别并还原文件。",
    "nav.plugins": "插件市场",
    "plugins.kicker": "插件市场",
    "plugins.title": "九款官方插件",
    "plugins.intro": "插件市场尚未正式发布。以下是开发版中的官方插件预览。",
    "plugins.guide": "插件开发指南 ↗",
    "help.heading": "安装与常见问题",
    "help.appearance": "如何自定义窗口背景？",
    "help.appearanceText": "在「设置 → 外观」中自定义强调色，并在支持的系统上选择 Mica 或 Acrylic 窗口材质。若要使用本地照片或调节面板透明度，可安装「个性壁纸与透明度」插件。",
    "help.install": "为什么设置里找不到插件市场？",
    "help.installText": "当前正式版尚未提供插件市场。本页展示的插件功能来自开发版。",
    "help.trust": "签名验证能确认什么？",
    "help.trustText": "VeloFiles 只安装和运行通过官方签名验证的插件。签名用于确认发布者和文件完整性。插件在 Windows AppContainer 中运行。安装前可查看 VeloFiles 提供的文件访问范围和操作权限。",
    "help.monitor": "如何查看插件的资源占用？",
    "help.monitorText": "进入「设置 → 插件市场 → 运行监控」，查看响应耗时、超时次数、CPU 和内存占用。可停止空闲进程，或在「已安装」中禁用插件。",
    "help.explorer": "卸载旧版后无法打开文件夹或使用 Win+E，怎么办？",
    "help.explorerText": "用原 Windows 账户运行新版 setup.exe 安装包，安装到原目录，再从 Windows「设置 → 应用」卸载。无需启动 VeloFiles。便携 ZIP 不含卸载程序。",
    "help.download": "下载安装包",
    "plugins.file-preview-pack": "文件预览扩展",
    "plugins.file-preview-pack.desc": "按空格查看 STL、OBJ、GLB、glTF 和 3MF 模型，预览 XLSX、DOCX 和 JSONL。",
    "plugins.git-integration": "Git 仓库集成",
    "plugins.git-integration.desc": "查看文件和目录状态角标、当前分支及领先或落后的提交数。",
    "plugins.file-hasher": "文件哈希校验",
    "plugins.file-hasher.desc": "计算 MD5、SHA-1、SHA-256 或 SHA-512，与剪贴板中的校验值比对。",
    "plugins.image-tools": "图片批量转换与压缩",
    "plugins.image-tools.desc": "批量转换图片格式和尺寸，调整 JPEG 质量或移除 EXIF 信息。",
    "plugins.ambient-wallpaper": "个性壁纸与透明度",
    "plugins.ambient-wallpaper.desc": "选用本地图片或轮换文件夹中的壁纸，调整模糊度和面板透明度。",
    "plugins.export-tree": "目录树导出",
    "plugins.export-tree.desc": "以 Markdown 或 ASCII 复制目录树，可限制层级并设置忽略规则。",
    "plugins.batch-number": "批量顺序编号",
    "plugins.batch-number.desc": "给文件或文件夹添加连续编号前缀，可指定起始值和分隔符。",
    "plugins.smart-organize": "按类型自动归档",
    "plugins.smart-organize.desc": "将选中的文件按类别或扩展名移入对应子文件夹。",
    "plugins.dev-snippets": "开发者路径复制工具",
    "plugins.dev-snippets.desc": "把选中项的路径复制为 POSIX 路径、JSON 数组或 Markdown 链接。",
    "keymaps.kicker": "键盘优先",
    "keymaps.heading": "双手不离键盘的高效流",
    "keymaps.fAll": "全部",
    "keymaps.fSearch": "搜索与预览",
    "keymaps.fNav": "工作区",
    "keymaps.fOps": "文件操作",
    "keymaps.caption": "VeloFiles 快捷键速查表",
    "keymaps.colAction": "操作",
    "keymaps.colShortcut": "快捷键",
    "keymaps.colScope": "适用范围",
    "keymaps.r1a": "打开/关闭快速启动器",
    "keymaps.r1s": "全局 / 应用内",
    "keymaps.r2a": "全盘搜索模式",
    "keymaps.r2s": "地址栏搜索框",
    "keymaps.r3a": "Quick Look 快速预览",
    "keymaps.r3s": "← / → 切换相邻文件",
    "keymaps.r4a": "左右双栏分屏",
    "keymaps.r4s": "Tab 切换活动面板",
    "keymaps.r5a": "跨目录文件暂存架",
    "keymaps.r5s": "底部暂存停靠栏",
    "keymaps.r6a": "编辑路径与自动补全",
    "keymaps.r6s": "Tab 最长公共前缀补全",
    "keymaps.r7a": "单个 / 批量重命名",
    "keymaps.r7s": "1 项 / 2 项及以上",
    "keymaps.r8a": "新建 / 关闭 / 恢复标签页",
    "keymaps.r8s": "标签页工作区",
    "keymaps.r9a": "打开默认终端",
    "keymaps.r9s": "当前目录",
    "keymaps.r10a": "撤销 / 重做文件操作",
    "keymaps.r10s": "复制、移动、重命名",
    "arch.kicker": "底层架构",
    "arch.heading": "VeloFiles 的工作原理",
    "arch.sub":
      "Native Shell 构建桌面界面，Rust 模块负责文件操作、搜索和预览。插件在独立进程中运行。",
    "arch.c1":
      "高速目录遍历、ReadDirectoryChangesW 实时监听、archive:// 虚拟压缩包浏览、分块暂停/恢复传输与按需 SHA-256 校验。",
    "arch.c2":
      "可选的本地索引服务通过 USN 日志跟踪 NTFS 变更。安装服务时需要管理员批准，日常搜索可使用普通账户。",
    "arch.c3":
      "渲染 PDF 页面和 SVG 图像。文件预览扩展负责解析 3D 模型，并将几何数据交给原生 GPU 视口。",
    "arch.c4":
      "多线程紧凑 CSR Arena 内存池扫描引擎，驱动交互式矩形树图、漏斗式重复文件排查与 NTFS 硬链接去重合并。",
    "arch.c5":
      "校验官方签名，在 Windows AppContainer 中启动插件。宿主按需提供文件句柄和目录信息，回收空闲和超时的进程。",
    "arch.c6":
      "STA COM 原生系统图标与「打开方式…」、CfApi 云盘同步根目录、HKCU 零唤醒 WSL 探测与应用内回收站集成。",
    "callout.title": "MIT 开源免费，坚持纯粹的本地优先。",
    "callout.desc":
      "可选的 VeloFilesIndexService.exe 仅通过本机 Windows 命名管道通信，无任何网络访问，且绝不会在未经你允许的情况下自动安装。",
    "callout.star": "GitHub 点个 Star",
    "callout.feedback": "反馈与建议",
    "footer.left": "MIT 开源协议 · 独立开源项目，与 Microsoft 无关联。",
    "footer.changelog": "更新日志",
    "footer.design": "设计文档",
  },
};

/* ============================================================================
 * 1. Two-State Dark/Light Theme Toggle (following modern-web-guidance)
 * ============================================================================ */
const colorSchemeMeta = document.querySelector('meta[name="color-scheme"]');
const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");

function getSystemScheme() {
  return darkQuery.matches ? "dark" : "light";
}

function getStoredScheme() {
  try {
    const val = localStorage.getItem("color-scheme");
    return val === "light" || val === "dark" ? val : null;
  } catch {
    return null;
  }
}

function getEffectiveScheme() {
  return getStoredScheme() ?? getSystemScheme();
}

function applySchemeMeta(stored) {
  if (colorSchemeMeta) {
    colorSchemeMeta.content = stored ?? "light dark";
  }
  scheduleCanvasRedraw();
}

document.getElementById("theme-toggle")?.addEventListener("click", () => {
  const current = getEffectiveScheme();
  const target = current === "dark" ? "light" : "dark";
  const system = getSystemScheme();

  if (target === system) {
    try {
      localStorage.removeItem("color-scheme");
    } catch {}
    applySchemeMeta(null);
  } else {
    try {
      localStorage.setItem("color-scheme", target);
    } catch {}
    applySchemeMeta(target);
  }
});

window.addEventListener("storage", (e) => {
  if (e.key === "color-scheme") {
    applySchemeMeta(e.newValue === "light" || e.newValue === "dark" ? e.newValue : null);
  }
});

darkQuery.addEventListener("change", () => {
  scheduleCanvasRedraw();
});

/* ============================================================================
 * 2. Bilingual Switcher (EN / zh-CN)
 * ============================================================================ */
const langButtons = [...document.querySelectorAll("[data-lang-btn]")];

function detectInitialLang() {
  try {
    const saved = localStorage.getItem("velofiles-lang");
    if (saved === "en" || saved === "zh-CN") return saved;
  } catch {}
  return navigator.language?.toLowerCase().startsWith("zh") ? "zh-CN" : "en";
}

function applyLang(lang, persist = false) {
  const dict = I18N[lang] ?? I18N.en;
  document.documentElement.lang = lang;
  document.title = dict._title;
  const metaDesc = document.querySelector('meta[name="description"]');
  if (metaDesc) metaDesc.content = dict._desc;

  for (const el of document.querySelectorAll("[data-i18n]")) {
    const key = el.getAttribute("data-i18n");
    if (key && key in dict) el.textContent = dict[key];
  }

  for (const el of document.querySelectorAll("[data-i18n-html]")) {
    const key = el.getAttribute("data-i18n-html");
    if (key && key in dict) el.innerHTML = dict[key];
  }

  const changelog = lang === "zh-CN" ? "CHANGELOG.zh-CN.md" : "CHANGELOG.md";
  for (const link of document.querySelectorAll('a[data-i18n$=".changelog"]')) {
    link.href = `https://github.com/${REPO}/blob/main/${changelog}`;
  }

  const devGuideHref =
    lang === "zh-CN"
      ? `https://github.com/${REPO}/blob/main/docs/DEVELOPMENT.zh-CN.md`
      : `https://github.com/${REPO}/blob/main/docs/DEVELOPMENT.md`;
  for (const link of document.querySelectorAll('a[data-i18n="install.devGuide"]')) {
    link.href = devGuideHref;
  }

  const keymapTable = document.getElementById("keymap-table");
  if (keymapTable) {
    keymapTable.style.setProperty("--label-2", JSON.stringify(dict["keymaps.colShortcut"]));
    keymapTable.style.setProperty("--label-3", JSON.stringify(dict["keymaps.colScope"]));
  }

  for (const btn of langButtons) {
    btn.setAttribute("aria-pressed", String(btn.dataset.langBtn === lang));
  }

  if (persist) {
    try {
      localStorage.setItem("velofiles-lang", lang);
    } catch {}
  }
}

for (const btn of langButtons) {
  btn.addEventListener("click", () => applyLang(btn.dataset.langBtn, true));
}

applyLang(detectInitialLang(), false);

/* ============================================================================
 * 3. Accessible Tablists (focusgroup + keyboard fallback + beforematch)
 * ============================================================================ */
const hasNativeFocusgroup = Object.hasOwn(HTMLElement.prototype, "focusGroup");

function initTabs(tablistId, onSelect) {
  const tablist = document.getElementById(tablistId);
  if (!tablist) return;

  const tabs = [...tablist.querySelectorAll('[role="tab"]')];
  const panels = tabs
    .map((tab) => document.querySelector(`[role="tabpanel"][aria-labelledby="${tab.id}"]`))
    .filter(Boolean);

  if (!hasNativeFocusgroup) {
    for (const tab of tabs) {
      tab.tabIndex = tab.getAttribute("aria-selected") === "true" ? 0 : -1;
    }
  }

  function selectTab(selected, { moveFocus = false } = {}) {
    for (const tab of tabs) {
      const isSelected = tab === selected;
      tab.setAttribute("aria-selected", String(isSelected));
      tab.toggleAttribute("focusgroupstart", isSelected);
      if (!hasNativeFocusgroup) {
        tab.tabIndex = isSelected ? 0 : -1;
      }
    }

    for (const panel of panels) {
      const isActive = panel.getAttribute("aria-labelledby") === selected.id;
      if (isActive) {
        panel.removeAttribute("hidden");
      } else {
        panel.hidden = "until-found";
      }
    }

    if (moveFocus) selected.focus();

    try {
      selected.scrollIntoView({ block: "nearest", inline: "nearest", container: "nearest" });
    } catch {
      selected.scrollIntoView({ block: "nearest", inline: "nearest" });
    }

    onSelect?.(selected);
  }

  for (const tab of tabs) {
    tab.addEventListener("click", () => selectTab(tab));

    tab.addEventListener("keydown", (e) => {
      const idx = tabs.indexOf(tab);
      let nextIdx = -1;
      if (e.key === "ArrowRight") nextIdx = (idx + 1) % tabs.length;
      else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + tabs.length) % tabs.length;
      else if (e.key === "Home") nextIdx = 0;
      else if (e.key === "End") nextIdx = tabs.length - 1;

      if (nextIdx !== -1) {
        e.preventDefault();
        selectTab(tabs[nextIdx], { moveFocus: true });
      }
    });
  }

  for (const panel of panels) {
    panel.addEventListener("beforematch", () => {
      const owner = tabs.find((t) => t.id === panel.getAttribute("aria-labelledby"));
      if (owner) selectTab(owner);
    });
  }
}

let activeInstallTab = "tab-installer";
initTabs("install-tabs", (tab) => {
  activeInstallTab = tab.id;
});
initTabs("shot-tabs");
document.querySelector("#help-explorer a[href='#download']")?.addEventListener("click", () => {
  document.getElementById("tab-installer")?.click();
});

function openTargetedDetails() {
  if (!location.hash) return;
  let id = location.hash.slice(1);
  try {
    id = decodeURIComponent(id);
  } catch {}
  const target = document.getElementById(id);
  if (target?.tagName === "DETAILS") {
    target.open = true;
  }
}

openTargetedDetails();
window.addEventListener("hashchange", openTargetedDetails);

/* ============================================================================
 * 4. Interactive Showcase Demos (Workspace, 3D Viewport, DiskTree, Launcher)
 * ============================================================================ */
// 4a. Workspace row selection
const wsRows = [...document.querySelectorAll("#mock-ws-rows .vf-row")];
const wsStatus = document.getElementById("mock-ws-status");
for (const row of wsRows) {
  row.addEventListener("click", () => {
    for (const r of wsRows) r.classList.toggle("selected", r === row);
    if (wsStatus && row.dataset.wsItem) wsStatus.textContent = row.dataset.wsItem;
  });
}

// 4b. Quick Look 3D wireframe & build plate toggles
const qlViewport = document.getElementById("ql-viewport");
const btnWireframe = document.getElementById("btn-wireframe");
const btnPlate = document.getElementById("btn-plate");

btnWireframe?.addEventListener("click", () => {
  const active = qlViewport?.classList.toggle("wireframe-only") ?? false;
  btnWireframe.classList.toggle("active", active);
  btnWireframe.setAttribute("aria-pressed", String(active));
});

btnPlate?.addEventListener("click", () => {
  const hidden = qlViewport?.classList.toggle("hide-plate") ?? false;
  btnPlate.classList.toggle("active", !hidden);
  btnPlate.setAttribute("aria-pressed", String(!hidden));
});

// 4c. DiskTree cross-highlighting between list & treemap
const dtNodes = [...document.querySelectorAll("[data-dt-key]")];
function selectDiskTreeKey(key) {
  for (const el of dtNodes) {
    el.classList.toggle("active", el.dataset.dtKey === key);
  }
}
for (const el of dtNodes) {
  el.addEventListener("click", () => selectDiskTreeKey(el.dataset.dtKey));
  el.addEventListener("mouseenter", () => selectDiskTreeKey(el.dataset.dtKey));
}

// 4d. Quick Launcher live query presets
const LAUNCHER_PRESETS = {
  stl: {
    prefix: "ext:stl",
    query: "bracket",
    metric: "ext:stl",
    rows: [
      { glyph: "3D", cls: "archive", title: 'fan_<mark>bracket</mark>_v3.<mark>stl</mark>', path: "F:\\3D-Models\\Voron\\StealthBurner\\fan_bracket_v3.stl", meta: "4.2 MB", tag: "var(--git-mod)" },
      { glyph: "3D", cls: "archive", title: 'cable_chain_<mark>bracket</mark>.<mark>stl</mark>', path: "F:\\3D-Models\\Voron\\Frame\\cable_chain_bracket.stl", meta: "1.9 MB" },
      { glyph: "3D", cls: "archive", title: 'monitor_arm_<mark>bracket</mark>_left.<mark>stl</mark>', path: "C:\\Users\\dev\\Documents\\CAD\\monitor_arm_bracket_left.stl", meta: "812 KB" },
      { glyph: "=", cls: "code", title: 'Inline Math &amp; Pinyin: <code>= (128 + 32) * 2</code> &rarr; <strong>320</strong>', path: "Filters: a: f: d: in: tag:red · Chinese pinyin · acronyms (vscode)", meta: "Built-in" },
    ],
  },
  math: {
    prefix: "=",
    query: "(128 + 32) * 2",
    metric: "Inline Calculator",
    rows: [
      { glyph: "=", cls: "code", title: 'Result: <mark>320</mark>  <span style="opacity:.65">(Press Enter to copy)</span>', path: "Expression: (128 + 32) * 2 · Supports +, -, *, /, ^, %, parentheses", meta: "Copy" },
      { glyph: "JS", cls: "code", title: "0x140 (Hex) · 0b101000000 (Bin)", path: "Instant expression evaluation right inside Alt+Space", meta: "Calc" },
    ],
  },
  tag: {
    prefix: "tag:red",
    query: "",
    metric: "3 tagged items",
    rows: [
      { glyph: "3D", cls: "archive", title: "fan_bracket_v3.stl", path: "F:\\3D-Models\\Voron\\StealthBurner\\fan_bracket_v3.stl", meta: "4.2 MB", tag: "var(--git-mod)" },
      { glyph: "PF", cls: "media", title: "Q4_release_checklist.pdf", path: "C:\\Users\\dev\\Documents\\Work\\Q4_release_checklist.pdf", meta: "1.4 MB", tag: "var(--git-mod)" },
      { glyph: "7Z", cls: "archive", title: "backup-signing-keys.7z", path: "F:\\Archive\\backup-signing-keys.7z", meta: "64 KB", tag: "var(--git-mod)" },
    ],
  },
  app: {
    prefix: "a:",
    query: "vscode",
    metric: "Start Menu + MRU",
    rows: [
      { glyph: "VS", cls: "code", title: '<mark>V</mark>isual <mark>S</mark>tudio <mark>Code</mark>', path: "App · Start Menu Shortcut · Acronym match (vcode / vscode / vs)", meta: "Launch" },
      { glyph: "D", cls: "folder", title: "VeloFiles (.vscode workspace)", path: "F:\\repos\\VeloFiles", meta: "Folder" },
      { glyph: "WT", cls: "media", title: "Windows Terminal", path: "App · System Tool · MRU #2", meta: "Launch" },
    ],
  },
};

const lqBtns = [...document.querySelectorAll("[data-lq]")];
const lqPrefix = document.getElementById("lq-prefix");
const lqQuery = document.getElementById("lq-query");
const lqMetric = document.getElementById("lq-metric");
const lqResults = document.getElementById("lq-results");

function applyLauncherPreset(key) {
  const preset = LAUNCHER_PRESETS[key];
  if (!preset || !lqResults) return;
  for (const b of lqBtns) b.classList.toggle("active", b.dataset.lq === key);
  if (lqPrefix) lqPrefix.textContent = preset.prefix;
  if (lqQuery) lqQuery.textContent = preset.query;
  if (lqMetric) lqMetric.textContent = preset.metric;

  lqResults.innerHTML = preset.rows
    .map(
      (r, idx) => `
      <div class="vf-l-row${idx === 0 ? " active" : ""}">
        <span class="vf-glyph ${r.cls}">${r.glyph}</span>
        <div class="vf-l-text">
          <div class="vf-l-title">${r.title}${r.tag ? `<i class="vf-tag-pill" style="background:${r.tag}"></i>` : ""}</div>
          <div class="vf-l-path">${r.path}</div>
        </div>
        <span class="vf-row-meta">${r.meta}</span>
      </div>`,
    )
    .join("");
}

for (const btn of lqBtns) {
  btn.addEventListener("click", () => applyLauncherPreset(btn.dataset.lq));
}

// 4e. Keymaps category filter
const kmFilterBtns = [...document.querySelectorAll("[data-km-filter]")];
const kmRows = [...document.querySelectorAll("#keymap-table tbody tr")];
for (const btn of kmFilterBtns) {
  btn.addEventListener("click", () => {
    const filter = btn.dataset.kmFilter;
    for (const b of kmFilterBtns) b.setAttribute("aria-pressed", String(b === btn));
    for (const row of kmRows) {
      row.hidden = filter !== "all" && row.dataset.kmCat !== filter;
    }
  });
}

/* ============================================================================
 * 5. Optional Drop-In Real Screenshots
 * ============================================================================ */
function hydrateRealScreenshots() {
  for (const [slotKey, cfg] of Object.entries(SHOT_IMAGES)) {
    if (!cfg) continue;
    const container = document.querySelector(`[data-shot-slot="${slotKey}"]`);
    if (!container) continue;

    container.textContent = "";
    const lightSrc = typeof cfg === "string" ? cfg : cfg.light;
    const darkSrc = typeof cfg === "string" ? cfg : cfg.dark || cfg.light;

    const imgLight = document.createElement("img");
    imgLight.className = "shot-real-img shot-img-light";
    imgLight.src = lightSrc;
    imgLight.alt = `VeloFiles ${slotKey} screenshot (light theme)`;
    imgLight.loading = "lazy";

    const imgDark = document.createElement("img");
    imgDark.className = "shot-real-img shot-img-dark";
    imgDark.src = darkSrc;
    imgDark.alt = `VeloFiles ${slotKey} screenshot (dark theme)`;
    imgDark.loading = "lazy";

    container.append(imgLight, imgDark);
  }
}

hydrateRealScreenshots();

/* ============================================================================
 * 6. GitHub Releases Auto-Sync & Copy Command Button
 * ============================================================================ */
// Keep release links usable when the GitHub API is unavailable.
const releaseState = {
  installerName: "VeloFiles-v*-windows-*-setup.exe",
  portableName: "VeloFiles-*-windows-*.zip",
};

async function detectArm64Visitor() {
  try {
    if (navigator.userAgentData?.getHighEntropyValues) {
      const info = await navigator.userAgentData.getHighEntropyValues(["architecture"]);
      if (typeof info?.architecture === "string" && info.architecture.toLowerCase() === "arm") {
        return true;
      }
    }
  } catch {
    // Fall back to x64
  }
  return false;
}

async function hydrateLatestRelease() {
  try {
    const [res, isArm64] = await Promise.all([
      fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
        headers: { Accept: "application/vnd.github+json" },
      }),
      detectArm64Visitor(),
    ]);
    if (!res.ok) return;
    const data = await res.json();
    if (!data?.tag_name) return;

    const versionBadge = document.getElementById("version-badge");
    if (versionBadge) versionBadge.textContent = data.tag_name;

    // Only copy canonical asset names into the PowerShell command.
    const assets = (Array.isArray(data.assets) ? data.assets : []).filter(
      (asset) => /^VeloFiles-v?[\w.-]+-windows-[\w-]+\.(exe|zip)$/i.test(asset?.name)
    );
    const exeAsset = assets.find((a) => a.name.endsWith(isArm64 ? "-arm64-setup.exe" : "-x64-setup.exe"));
    const zipAsset = assets.find((a) => a.name.endsWith(isArm64 ? "-aarch64.zip" : "-x86_64.zip"));

    if (exeAsset) {
      releaseState.installerName = exeAsset.name;
      const fn = document.getElementById("installer-filename");
      const link = document.getElementById("installer-link");
      if (fn) fn.textContent = exeAsset.name;
      if (link) link.href = exeAsset.browser_download_url;
    }

    if (zipAsset) {
      releaseState.portableName = zipAsset.name;
      const fn = document.getElementById("portable-filename");
      const link = document.getElementById("portable-link");
      if (fn) fn.textContent = zipAsset.name;
      if (link) link.href = zipAsset.browser_download_url;
    }
  } catch {
    // Static fallback remains intact
  }
}

hydrateLatestRelease();

const copyBtn = document.getElementById("copy-cmd");
let copyTimer = 0;

function getCopyPayload() {
  if (activeInstallTab === "tab-installer") {
    return `Get-FileHash .\\${releaseState.installerName} -Algorithm SHA256`;
  }
  if (activeInstallTab === "tab-portable") {
    return `Get-FileHash .\\${releaseState.portableName} -Algorithm SHA256`;
  }
  return [...document.querySelectorAll("#source-cmd .cmd-line")].map(line => line.textContent).join("\n");
}

copyBtn?.addEventListener("click", async () => {
  const text = getCopyPayload();
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }

  copyBtn.classList.add("copied");
  copyBtn.querySelector(".icon-copy")?.setAttribute("hidden", "");
  copyBtn.querySelector(".icon-check")?.removeAttribute("hidden");

  window.clearTimeout(copyTimer);
  copyTimer = window.setTimeout(() => {
    copyBtn.classList.remove("copied");
    copyBtn.querySelector(".icon-copy")?.removeAttribute("hidden");
    copyBtn.querySelector(".icon-check")?.setAttribute("hidden", "");
  }, 1800);
});

/* ============================================================================
 * 7. Luminous Hero Ambient Wave Field (<canvas id="field">)
 * ============================================================================ */
const canvas = document.getElementById("field");
const ctx = canvas?.getContext("2d");
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const GLYPHS = ["·", ":", "▫", "▸", "┼", "▢"];

let rafId = 0;
let startTime = performance.now();

function resizeCanvas() {
  if (!canvas) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  canvas.width = Math.max(1, Math.floor(w * dpr));
  canvas.height = Math.max(1, Math.floor(h * dpr));
  ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function drawField(now) {
  if (!canvas || !ctx) return;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  ctx.clearRect(0, 0, w, h);

  const isDark = getEffectiveScheme() === "dark";
  const t = reducedMotion.matches ? 2.1 : (now - startTime) * 0.00062;
  const cellX = 26;
  const cellY = 24;
  const cols = Math.ceil(w / cellX);
  const rows = Math.ceil(h / cellY);

  ctx.font = '12.5px "Cascadia Mono", Consolas, monospace';
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  for (let r = 0; r < rows; r++) {
    const y = r * cellY + cellY * 0.5;
    const verticalFade = Math.max(0, 1 - y / (h * 0.9));
    if (verticalFade <= 0.01) break;

    for (let c = 0; c < cols; c++) {
      const x = c * cellX + cellX * 0.5;
      const nx = x / Math.max(1, w);
      const ny = y / Math.max(1, h);

      const wave =
        Math.sin(nx * 6.8 + t) * Math.cos(ny * 5.2 - t * 0.85) +
        Math.sin((nx - ny) * 9.5 + t * 1.1) * 0.5;

      const intensity = (wave + 1.5) / 3.0;
      if (intensity < 0.34) continue;

      const dx = (nx - 0.5) * 2;
      const dy = (ny - 0.22) * 3.0;
      const centerMask = Math.min(1, Math.hypot(dx, dy) * 0.85);

      const alpha = (intensity - 0.32) * 0.58 * verticalFade * (0.25 + 0.75 * centerMask);
      if (alpha < 0.025) continue;

      const idx = Math.min(GLYPHS.length - 1, Math.floor((intensity - 0.34) * 9.5));
      const hash = (c * 13 + r * 7) % 31;

      if (hash === 0 && intensity > 0.66) {
        ctx.fillStyle = isDark
          ? `rgba(245, 190, 79, ${alpha * 1.15})`
          : `rgba(217, 148, 22, ${alpha * 0.9})`;
      } else if (hash < 7 && intensity > 0.58) {
        ctx.fillStyle = isDark
          ? `rgba(45, 212, 191, ${alpha})`
          : `rgba(13, 148, 136, ${alpha * 0.85})`;
      } else {
        ctx.fillStyle = isDark
          ? `rgba(96, 205, 255, ${alpha})`
          : `rgba(0, 103, 192, ${alpha * 0.8})`;
      }

      ctx.fillText(GLYPHS[idx], x, y);
    }
  }
}

function tick(now) {
  drawField(now);
  if (!reducedMotion.matches) {
    rafId = window.requestAnimationFrame(tick);
  }
}

function scheduleCanvasRedraw() {
  if (!canvas || !ctx) return;
  if (reducedMotion.matches) {
    window.cancelAnimationFrame(rafId);
    drawField(performance.now());
  }
}

if (canvas && ctx) {
  resizeCanvas();
  window.addEventListener("resize", () => {
    resizeCanvas();
    if (reducedMotion.matches) drawField(performance.now());
  });
  reducedMotion.addEventListener("change", () => {
    window.cancelAnimationFrame(rafId);
    tick(performance.now());
  });
  tick(performance.now());
}
