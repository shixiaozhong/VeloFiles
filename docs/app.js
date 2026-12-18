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
const FALLBACK_VERSION = "0.5.0";

const I18N = {
  en: {
    _title: "VeloFiles — Fast, Native Windows File Explorer",
    _desc:
      "A fast, lightweight native Windows file explorer built with Native Shell (NSH) and Rust. Dual pane, Git overlays, 3D Quick Look, DiskTree, and zero-UAC full-disk search.",
    "nav.skip": "Skip to content",
    "nav.showcase": "Preview",
    "nav.features": "Features",
    "nav.shortcuts": "Shortcuts",
    "nav.architecture": "Architecture",
    "nav.releases": "Releases",
    "theme.toDark": "Switch to dark theme",
    "theme.toLight": "Switch to light theme",
    "hero.badge": "Windows 10 / 11 (x64 & ARM64) · Native Rust + NSH · MIT",
    "hero.what": "A fast, lightweight native Windows file explorer.",
    "hero.sub":
      'Built with <a href="https://nsh.dev" target="_blank" rel="noopener">Native Shell (NSH)</a> and <a href="https://www.rust-lang.org" target="_blank" rel="noopener">Rust</a> — dual pane, Git overlays, native wgpu 3D Quick Look, DiskTree, and zero-UAC full-disk search.',
    "install.tabInstaller": "Installer (.exe)",
    "install.tabPortable": "Portable (.zip)",
    "install.tabSource": "Build from Source",
    "install.installerHint":
      "Standard Windows 10 / 11 (x64 & ARM64) setup with Start Menu shortcut & clean uninstaller.",
    "install.downloadExe": "Download Installer",
    "install.verifyNote": "Click copy to get the PowerShell SHA-256 checksum command.",
    "install.allAssets": "All release assets & SHA256SUMS",
    "install.portableHint":
      "Unzip and run anywhere — also powers built-in signed auto-updates.",
    "install.downloadZip": "Download ZIP",
    "install.portableNote":
      "Zero registry clutter. Optional index service is never installed automatically.",
    "install.changelog": "Changelog",
    "install.sourceNote":
      "Requires Windows 10/11 (x64 or ARM64), Rust MSVC toolchain, and NSH CLI 0.10.1+.",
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
    "mock.inspectorTitle": "Native GPU 3D Viewport",
    "mock.formatsTitle": "Also Instant via Spacebar",
    "mock.dtAnalyzer": "Analyzer",
    "mock.dtDuplicates": "Duplicates",
    "mock.dtHealth": "Space Health",
    "metrics.m1": "Full-disk NTFS MFT + USN instant search",
    "metrics.m2": "Idle CPU usage in background service",
    "metrics.m3": "Light-sleep RAM footprint",
    "metrics.m4": "Native Rust subsystems, zero Electron",
    "features.kicker": "Capabilities",
    "features.heading": "Everything a power explorer should have",
    "features.sub":
      "Engineered for daily Windows workflows — from rapid multi-folder staging and Git repos to 3D models and disk hygiene.",
    "features.f1t": "Tabs, Dual Pane & File Shelf",
    "features.f1d":
      "Titlebar tabs with drag-to-detach windows, side-by-side Dual Pane, Miller Columns, per-folder view memory, and a cross-folder File Shelf staging dock.",
    "features.f2t": "Zero-UAC Full-Disk Search & Quick Launcher",
    "features.f2d":
      "Optional LocalSystem NTFS MFT + USN Journal service scales effortlessly to millions of files with 0% idle CPU and ~5–15 MB sleep RAM. Search apps, files, pinyin, acronyms, tags, or inline math from Alt+Space or Ctrl+K.",
    "features.f3t": "Spacebar Quick Look & Native GPU 3D",
    "features.f3d":
      "Press Space to preview syntax-highlighted code, Markdown, CSV, SVG (resvg), WinRT PDFs, media, and interactive 3D models rendered directly via native wgpu (nsh-gpu) with 4x MSAA, zero-copy 12B quantized buffers, 3-point studio lighting, and watertight simplification above 400K tris.",
    "features.f4t": "Virtual Archives & .3mf Inspector",
    "features.f4d":
      "Browse .zip, .7z, .rar, .3mf, and .tar.* like folders with Spacebar preview and drag-out extraction, plus embedded slicer metadata for .3mf files.",
    "features.f5t": "Built-In DiskTree & Dedupe",
    "features.f5d":
      "Multi-threaded Rust CSR Arena scanner with interactive Squarified Treemap, duplicate finder, NTFS hardlink merge, and instant RAM release on tab close.",
    "features.f6t": "TortoiseGit-Style Git Overlays",
    "features.f6d":
      "Fluent status badges on files and ancestor folders, multi-repo parent scanning, .gitignore-aware watching, and Status Bar branch ahead/behind pill.",
    "features.f7t": "Cloud Drives & Zero-Boot WSL",
    "features.f7d":
      "Detects OneDrive, iCloud, Dropbox, Google Drive, Nutstore, Nextcloud, and CfApi sync roots alongside registry-discovered WSL distros without waking VMs.",
    "features.f8t": "Resilient Ops & Native Mica Polish",
    "features.f8d":
      "Concurrent Pause/Resume transfers, Ctrl+Z undo stack, F2 Batch Rename with collision preview, colored file tags, Mica backdrop, and signed auto-updates.",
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
    "keymaps.r9a": "Open in Windows Terminal",
    "keymaps.r9s": "Current folder",
    "keymaps.r10a": "Undo / Redo file ops",
    "keymaps.r10s": "Copy, move, rename",
    "arch.kicker": "Architecture",
    "arch.heading": "Six native Rust crates under the hood",
    "arch.sub":
      "Performance-critical filesystem, indexing, 3D parsing, and Win32 shell operations run directly in compiled Rust — paired with Native Shell's lightweight desktop UI.",
    "arch.c1":
      "Directory listing, ReadDirectoryChangesW live watching, virtual archive:// browsing, chunked Pause/Resume transfers, and SHA-256 hashing.",
    "arch.c2":
      "Zero-UAC LocalSystem index service using FSCTL_ENUM_USN_DATA + USN Journal over a local-only Named Pipe with pinyin and acronym ranking.",
    "arch.c3":
      "Native wgpu (nsh-gpu) 4x MSAA 3D renderer for .stl/.obj/.glb/.gltf with 12B quantized zero-copy mesh cache and >400K watertight simplification, resvg SVG, and WinRT PDF rendering.",
    "arch.c4":
      "Multi-threaded storage scanner with compact CSR arena memory layout, squarified treemap layout, funnel deduplication, and NTFS hardlink merge.",
    "arch.c5":
      "Concurrent multi-repo status scanner with ancestor directory bubbling, .gitignore-aware debounced watching, and branch ahead/behind inspection.",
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
      "基于 Native Shell (NSH) 与 Rust 构建的轻量级原生 Windows 文件管理器。支持双栏分屏、Git 角标、离线 3D 快速预览、DiskTree 与零 UAC 全盘秒搜。",
    "nav.skip": "跳到正文",
    "nav.showcase": "界面预览",
    "nav.features": "核心特性",
    "nav.shortcuts": "快捷键",
    "nav.architecture": "底层架构",
    "nav.releases": "发行版",
    "theme.toDark": "切换到深色模式",
    "theme.toLight": "切换到浅色模式",
    "hero.badge": "Windows 10 / 11 (x64 / ARM64) · Rust + NSH 原生构建 · MIT 开源",
    "hero.what": "基于 Native Shell (NSH) 与 Rust 构建的轻量级原生 Windows 文件管理器。",
    "hero.sub":
      '采用 <a href="https://nsh.dev" target="_blank" rel="noopener">Native Shell (NSH)</a> 与 <a href="https://www.rust-lang.org" target="_blank" rel="noopener">Rust</a> 原生编译 — 集双栏与文件暂存架、Git 状态角标、原生 wgpu 3D 预览、DiskTree 与零 UAC 全盘秒搜于一身。',
    "install.tabInstaller": "安装包 (.exe)",
    "install.tabPortable": "便携版 (.zip)",
    "install.tabSource": "源码构建",
    "install.installerHint":
      "标准 Windows 10 / 11（x64 与 ARM64）安装程序，自动创建开始菜单快捷方式与干净卸载程序。",
    "install.downloadExe": "下载安装包",
    "install.verifyNote": "点击右上角复制按钮即可获取 PowerShell SHA-256 校验命令。",
    "install.allAssets": "查看全部安装包与 SHA256SUMS",
    "install.portableHint": "解压即用，同时也是内置整包签名自动更新的拉取包。",
    "install.downloadZip": "下载便携版 ZIP",
    "install.portableNote": "不写入多余注册表；可选全盘索引服务默认不会自动安装。",
    "install.changelog": "更新日志",
    "install.sourceNote": "需要 Windows 10/11（x64 或 ARM64）、Rust MSVC 工具链以及 NSH CLI 0.10.1+。",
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
    "mock.inspectorTitle": "原生 GPU 3D 视口",
    "mock.formatsTitle": "空格键同时秒开",
    "mock.dtAnalyzer": "空间分析",
    "mock.dtDuplicates": "重复文件",
    "mock.dtHealth": "空间健康",
    "metrics.m1": "免提权 NTFS MFT + USN 全盘百万级秒搜",
    "metrics.m2": "后台索引服务空闲 CPU 占用",
    "metrics.m3": "后台服务轻睡眠内存占用",
    "metrics.m4": "原生 Rust 扩展模块，告别 Electron",
    "features.kicker": "核心能力",
    "features.heading": "为效率而生的全能桌面文件管理器",
    "features.sub":
      "从日常跨目录暂存、多仓库 Git 开发，到离线 3D 模型预览与磁盘空间治理，一站式原生解决。",
    "features.f1t": "标签页、双栏与文件暂存架",
    "features.f1d":
      "自定义标题栏标签页支持拖出成独立窗口，内置左右双栏分屏、Miller 分栏、按目录记忆视图以及跨目录文件暂存架。",
    "features.f2t": "零 UAC 全盘秒搜与快速启动器",
    "features.f2d":
      "可选 LocalSystem NTFS MFT + USN 日志服务，轻松承载百万级全盘文件，空闲 0% CPU、休眠仅 5–15 MB 内存。Alt+Space / Ctrl+K 支持拼音、缩写、标签与内联计算器。",
    "features.f3t": "空格 Quick Look 与原生 GPU 3D 预览",
    "features.f3d":
      "按空格即可预览代码高亮、Markdown、CSV、SVG（resvg）、原生 WinRT PDF 与音视频；3D 模型基于原生 wgpu（nsh-gpu）独立渲染线程直出，支持 4x MSAA、零拷贝 12 字节量化顶点缓存、三点影棚光照，40 万面内 100% 全分辨率渲染，超限自动水密体素简化。",
    "features.f4t": "压缩包虚拟浏览与 .3mf 检视器",
    "features.f4d":
      "像普通文件夹一样只读浏览 .zip、.7z、.rar、.3mf 与 .tar.*，支持空格预览与拖出即解压；内置 .3mf 专属切片元数据检视。",
    "features.f5t": "内置 DiskTree 空间分析与去重",
    "features.f5d":
      "多线程 Rust CSR Arena 扫描引擎，支持交互式矩形树图、重复文件查找与 NTFS 硬链接合并，关闭标签页即刻释放内存。",
    "features.f6t": "TortoiseGit 风格 Git 状态角标",
    "features.f6d":
      "文件与祖先文件夹左下角展示 Fluent 状态角标，支持父目录多仓库并发扫描、.gitignore 监听及状态栏分支领先/落后胶囊。",
    "features.f7t": "云盘识别与零唤醒 WSL 浏览",
    "features.f7d":
      "侧边栏自动识别 OneDrive、iCloud、Dropbox、Google Drive、坚果云、Nextcloud 与 CfApi 同步根目录，并免唤醒直连 WSL 发行版。",
    "features.f8t": "可靠传输、批量重命名与 Mica 质感",
    "features.f8d":
      "异步并发传输支持暂停/恢复与完整 Ctrl+Z 撤销栈，F2 批量重命名带重名预览，配合彩色标签、Mica 材质与整包签名自动更新。",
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
    "keymaps.r9a": "在 Windows Terminal 打开",
    "keymaps.r9s": "当前目录",
    "keymaps.r10a": "撤销 / 重做文件操作",
    "keymaps.r10s": "复制、移动、重命名",
    "arch.kicker": "底层架构",
    "arch.heading": "6 个原生 Rust Crate 驱动核心性能",
    "arch.sub":
      "所有性能敏感的文件 I/O、全盘索引、3D 解析与 Win32 Shell 集成全部使用原生 Rust 编译，搭配 Native Shell 轻量桌面渲染。",
    "arch.c1":
      "高速目录遍历、ReadDirectoryChangesW 实时监听、archive:// 虚拟压缩包浏览、分块暂停/恢复传输与按需 SHA-256 校验。",
    "arch.c2":
      "零 UAC 后台索引服务，利用 FSCTL_ENUM_USN_DATA 与实时 USN 日志通过本机命名管道提供拼音与缩写毫秒级检索。",
    "arch.c3":
      "基于原生 wgpu（nsh-gpu）的 4x MSAA 3D 渲染器（.stl / .obj / .glb / .gltf，零拷贝 12B 量化缓存与 >40 万面水密简化），并内置 resvg SVG 与原生 WinRT PDF 渲染。",
    "arch.c4":
      "多线程紧凑 CSR Arena 内存池扫描引擎，驱动交互式矩形树图、漏斗式重复文件排查与 NTFS 硬链接去重合并。",
    "arch.c5":
      "父目录多仓库并发扫描、祖先文件夹状态冒泡、带 .gitignore 过滤的防抖仓库监听及分支领先/落后检测。",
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
    metric: "2.84M indexed · 1.8 ms",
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
    metric: "Inline Calculator · 0.1 ms",
    rows: [
      { glyph: "=", cls: "code", title: 'Result: <mark>320</mark>  <span style="opacity:.65">(Press Enter to copy)</span>', path: "Expression: (128 + 32) * 2 · Supports +, -, *, /, ^, %, parentheses", meta: "Copy" },
      { glyph: "JS", cls: "code", title: "0x140 (Hex) · 0b101000000 (Bin)", path: "Instant expression evaluation right inside Alt+Space", meta: "Calc" },
    ],
  },
  tag: {
    prefix: "tag:red",
    query: "",
    metric: "3 tagged items · 0.6 ms",
    rows: [
      { glyph: "3D", cls: "archive", title: "fan_bracket_v3.stl", path: "F:\\3D-Models\\Voron\\StealthBurner\\fan_bracket_v3.stl", meta: "4.2 MB", tag: "var(--git-mod)" },
      { glyph: "PF", cls: "media", title: "Q4_release_checklist.pdf", path: "C:\\Users\\dev\\Documents\\Work\\Q4_release_checklist.pdf", meta: "1.4 MB", tag: "var(--git-mod)" },
      { glyph: "7Z", cls: "archive", title: "backup-signing-keys.7z", path: "F:\\Archive\\backup-signing-keys.7z", meta: "64 KB", tag: "var(--git-mod)" },
    ],
  },
  app: {
    prefix: "a:",
    query: "vscode",
    metric: "Start Menu + MRU · 0.4 ms",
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
const releaseState = {
  tag: `v${FALLBACK_VERSION}`,
  installerName: `VeloFiles-v${FALLBACK_VERSION}-windows-x64-setup.exe`,
  installerUrl: `https://github.com/${REPO}/releases/latest`,
  portableName: `VeloFiles-${FALLBACK_VERSION}-windows-x86_64.zip`,
  portableUrl: `https://github.com/${REPO}/releases/latest`,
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

    releaseState.tag = data.tag_name;
    const versionBadge = document.getElementById("version-badge");
    if (versionBadge) versionBadge.textContent = data.tag_name;

    const assets = Array.isArray(data.assets) ? data.assets : [];
    const exeAsset =
      (isArm64
        ? assets.find((a) => /windows-arm64-setup\.exe$/i.test(a.name))
        : assets.find((a) => /windows-x64-setup\.exe$/i.test(a.name))) ||
      assets.find((a) => /windows-x64-setup\.exe$/i.test(a.name)) ||
      assets.find((a) => /setup\.exe$/i.test(a.name));
    const zipAsset =
      (isArm64
        ? assets.find((a) => /windows-aarch64\.zip$/i.test(a.name))
        : assets.find((a) => /windows-x86_64\.zip$/i.test(a.name))) ||
      assets.find((a) => /windows-x86_64\.zip$/i.test(a.name));

    if (exeAsset) {
      releaseState.installerName = exeAsset.name;
      releaseState.installerUrl = exeAsset.browser_download_url;
      const fn = document.getElementById("installer-filename");
      const link = document.getElementById("installer-link");
      if (fn) fn.textContent = exeAsset.name;
      if (link) link.href = exeAsset.browser_download_url;
    }

    if (zipAsset) {
      releaseState.portableName = zipAsset.name;
      releaseState.portableUrl = zipAsset.browser_download_url;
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
  return `git clone https://github.com/${REPO}.git && cd VeloFiles\nnsh check && nsh build && nsh run`;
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
