// Structured Keep-a-Changelog / GitHub Release Notes parser for the What's New modal.

export type ReleaseSectionTone = "breaking" | "added" | "changed" | "fixed" | "other";

export interface ReleaseNoteItem {
  title: string;
  body: string;
}

export interface ReleaseNoteSection {
  heading: string;
  tone: ReleaseSectionTone;
  items: ReleaseNoteItem[];
}

export interface ParsedReleaseNotes {
  introParagraphs: string[];
  sections: ReleaseNoteSection[];
  hasStructuredSections: boolean;
}

export interface ReleaseNotesEntry {
  version: string;
  date?: string;
  notes: string;
  url?: string;
  /** Optional context when previewing an update before installing. */
  source?: "current" | "available" | "post-update";
}

function classifyHeadingTone(heading: string): ReleaseSectionTone {
  const lower = heading.trim().toLowerCase();
  if (
    lower.includes("breaking") ||
    lower.includes("破坏") ||
    lower.includes("removed") ||
    lower.includes("移除") ||
    lower.includes("deprecated")
  ) {
    return "breaking";
  }
  if (
    lower.includes("added") ||
    lower.includes("feature") ||
    lower.includes("new") ||
    lower.includes("新功能") ||
    lower.includes("新增")
  ) {
    return "added";
  }
  if (
    lower.includes("fixed") ||
    lower.includes("bug") ||
    lower.includes("fix") ||
    lower.includes("修复")
  ) {
    return "fixed";
  }
  if (
    lower.includes("changed") ||
    lower.includes("improved") ||
    lower.includes("perf") ||
    lower.includes("优化") ||
    lower.includes("变更") ||
    lower.includes("改进")
  ) {
    return "changed";
  }
  return "other";
}

function stripInlineMarkdown(raw: string): string {
  return raw
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .trim();
}

function capitalizeCardBody(body: string): string {
  // When `- **Title**: description` splits into a card heading + standalone paragraph,
  // capitalize a leading plain English word while keeping paths/identifiers intact.
  if (!/^[a-z]{2,}(?:[\s,.;:!?]|$)/.test(body)) return body;
  return body[0].toUpperCase() + body.slice(1);
}

function parseBulletItem(rawLine: string): ReleaseNoteItem {
  const cleaned = rawLine.replace(/^[-*•]\s+/, "").trim();
  // Match `- **Title**: description` or `- **Title**：description` or `- **Title** — description`
  const boldMatch = /^\*\*([^*]+)\*\*\s*(?:[:：—–-]\s*)?(.*)$/.exec(cleaned);
  if (boldMatch) {
    const title = stripInlineMarkdown(boldMatch[1]);
    const body = capitalizeCardBody(stripInlineMarkdown(boldMatch[2] ?? ""));
    return { title, body };
  }
  return {
    title: "",
    body: stripInlineMarkdown(cleaned),
  };
}

/**
 * Parses Keep-a-Changelog or GitHub Release Markdown into intro paragraphs and categorized sections.
 * When no structured `### ` sections with bullets are found, `hasStructuredSections` is `false` so
 * callers can render the raw Markdown cleanly via NSH's native `<TextView>`.
 */
export function parseReleaseNotesMarkdown(markdown: string): ParsedReleaseNotes {
  const lines = markdown.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").split("\n");
  const introParagraphs: string[] = [];
  const sections: ReleaseNoteSection[] = [];

  let currentSection: ReleaseNoteSection | null = null;
  let introBuf: string[] = [];

  const flushIntro = () => {
    if (introBuf.length > 0) {
      const text = stripInlineMarkdown(introBuf.join(" "));
      if (text) introParagraphs.push(text);
      introBuf = [];
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      if (!currentSection) flushIntro();
      continue;
    }

    // Skip top-level `# Changelog` or `## [x.y.z] - YYYY-MM-DD` headers if present
    if (/^#{1,2}\s+/.test(line)) {
      if (!currentSection) flushIntro();
      continue;
    }

    const headingMatch = /^###\s+(.+)$/.exec(line);
    if (headingMatch) {
      if (!currentSection) flushIntro();
      currentSection = {
        heading: headingMatch[1].trim(),
        tone: classifyHeadingTone(headingMatch[1]),
        items: [],
      };
      sections.push(currentSection);
      continue;
    }

    if (currentSection && /^[-*•]\s+/.test(line)) {
      const item = parseBulletItem(line);
      if (item.title || item.body) {
        currentSection.items.push(item);
      }
      continue;
    }

    if (currentSection && currentSection.items.length > 0) {
      // Continuation line of the previous bullet item
      const last = currentSection.items[currentSection.items.length - 1];
      const extra = stripInlineMarkdown(line);
      if (extra) {
        last.body = last.body ? `${last.body} ${extra}` : extra;
      }
      continue;
    }

    if (!currentSection) {
      introBuf.push(line);
    }
  }
  flushIntro();

  const nonEmptySections = sections.filter((s) => s.items.length > 0);
  return {
    introParagraphs,
    sections: nonEmptySections,
    hasStructuredSections: nonEmptySections.length > 0,
  };
}

/**
 * Extracts release date (if present in `## [x.y.z] - YYYY-MM-DD`) and section Markdown for `version`
 * from a full Keep-a-Changelog document.
 */
export function extractVersionFromChangelog(
  changelogMarkdown: string,
  version: string,
): { date?: string; notes: string } | null {
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(
    `^##\\s+\\[${escaped}\\](?:\\s*-\\s*([0-9]{4}-[0-9]{2}-[0-9]{2}))?[^\\r\\n]*\\r?\\n([\\s\\S]*?)(?=^##\\s+\\[|$)`,
    "m",
  );
  const m = re.exec(changelogMarkdown);
  if (!m) return null;
  const date = m[1]?.trim() || undefined;
  const notes = (m[2] ?? "").trim();
  if (!notes) return null;
  return { date, notes };
}

export interface LocalizedBundledReleaseNotes {
  date: string;
  en: string;
  zh: string;
}

/** Bundled fallback changelog notes (EN + ZH) aligned with CHANGELOG.md when not read from disk. */
export const BUNDLED_RELEASE_NOTES: Record<string, LocalizedBundledReleaseNotes> = {
  "0.3.0": {
    date: "2026-12-10",
    en: `### Added
- **Marquee Drag-Selection in Details & Grid Views**: Drag across empty space in Details or Grid view to select multiple files with \`Ctrl\` toggle, \`Shift\` additive mode, and edge auto-scroll without interfering with file drag-and-drop.
- **Floating Toast Notification Stack & Localized Errors**: Floating bottom-right toast notifications with hover-pause, one-click error copy, Windows filename validation, and localized native error messages.
- **Rolling Local Logging & UI Error Boundary**: 2 MiB rolling local log file with Rust panic hooks, quick "Open logs folder" button in Settings → About, and resilient UI recovery fallbacks.
- **Extract-Here Conflict Confirmation**: Inspects collisions across \`.zip\`, \`.7z\`, \`.tar.*\`, \`.gz\`, and \`.rar\` before extracting into the current folder, prompting with Skip / Keep both / Overwrite / Apply to all.
- **System Tray Update Badge & Actions**: Badged tray icon, dynamic version/progress tooltip, and tray menu actions to view updates or restart to install.
- **Address Bar Overflow & Navigation Polish**: Caps long breadcrumb names with tooltips, collapses overflowing ancestors into a \`···\` dropdown, opens Home when clicking "This PC", and displays target folder names in extract context menus.

### Changed
- **Faster Archive Extraction (\`zlib-rs\` SIMD + Parallel ZIP)**: Enabled \`zlib-rs\` SIMD decoding, directory creation caching, and multi-threaded parallel ZIP extraction.
- **Faster Permanent Delete & Recycle Bin Preflight**: Single-pass multi-threaded permanent deletion with Windows long-path support, plus \`FindNextFileW\` metadata reuse and 120ms budgeted Recycle Bin preflight checks.
- **Streamlined Delete & System Tray Settings**: Moving items to the Recycle Bin runs immediately without an extra confirmation dialog (keeping confirmation for \`Shift+Delete\`), and the tray icon automatically follows background-resident mode.
- **Upgraded to NSH 0.9.0**: Updated all native extensions and modules to NSH 0.9.0 for faster list/layout rendering, hidden-window memory reclamation, and embedded Windows executable version metadata.

### Fixed
- **Folder Size Calculation Infinite Loop**: Fixed a reactive effect read-write loop when auto-calculating folder sizes.
- **Global Hotkey & Native Error Localization**: Localized global hotkey conflict messages and native filesystem error notices across English and Simplified Chinese.
- **Marquee Blank-Press Timing**: Cleared post-marquee blank-click suppression immediately on the next pointer press so rapid deselection clicks never drop.`,
    zh: `### Added
- **详细信息与网格视图鼠标框选**：在空白区域按住左键拖动即可拉出选框多选文件，支持 \`Ctrl\` 反选、\`Shift\` 增选与边缘自动滚动，不干扰原有文件拖拽。
- **悬浮 Toast 通知栈与中文化报错**：右下角多条悬浮通知支持悬停暂停与错误一键复制，补齐 Windows 非法文件名校验与原生文件系统报错中文化。
- **本地滚动日志与 UI 错误边界**：在本地生成 2 MiB 自动轮转日志并接入 Rust panic 钩子，在“设置 → 关于”提供一键打开日志目录，并为关键界面接入容错恢复卡片。
- **“解压到当前位置”同名冲突确认**：支持 \`.zip\`、\`.7z\`、\`.tar.*\`、\`.gz\`、\`.rar\` 预检冲突，弹出统一冲突对话框选择跳过、保留两者、覆盖或应用到全部。
- **系统托盘更新角标与快捷操作**：发现新版本或待重启安装时托盘自动显示红点角标、版本/进度悬停提示，并在托盘菜单提供一键查看或重启安装入口。
- **地址栏超长折叠与导航体验打磨**：限制超长面包屑宽度并把溢出父级收进 \`···\` 下拉菜单，支持点击“此电脑”进入主页、箭头折叠展开，并在解压右键菜单直接显示目标文件夹名。

### Changed
- **解压性能大幅提速（\`zlib-rs\` SIMD + 多线程并行 ZIP）**：切换 \`zlib-rs\` SIMD 编解码后端、缓存已建目录，并实现自适应多线程并行 ZIP 解压。
- **永久删除与移至回收站提速**：永久删除升级为单遍扫描多线程并行删除并兼容 Windows 超长路径；回收站预检复用 \`FindNextFileW\` 元数据并引入 120ms 限时放行机制。
- **精简删除与系统托盘交互**：移至回收站直接执行不再弹窗（\`Shift+Delete\` 永久删除与超配额回退仍确认），托盘图标直接跟随后台驻留开关。
- **升级至 NSH 0.9.0**：全量原生扩展与官方模块升级到 NSH 0.9.0，获得更快的列表渲染、隐藏到托盘内存回收及 Windows 可执行文件版本号写入。

### Fixed
- **文件夹大小计算死循环修复**：修复开启自动计算文件夹大小时触发响应式读写无限循环的问题。
- **全局快捷键与错误提示本地化**：修复全局快捷键被占用时的英文硬编码提示，统一中英文报错体验。
- **框选后快速取消选中响应修复**：在下一次按下指针时立即清除上次框选的空白点击抑制标记，避免快速点空白取消选中失效。`,
  },
  "0.2.0": {
    date: "2026-12-08",
    en: `### Added
- **TortoiseGit-Style Git Status Overlays**: standalone \`ext/git\` native module with bottom-left Fluent status badges, ancestor folder bubbling, multi-repo parent scanning, status bar branch/ahead-behind pill, debounced live repository watching with \`.gitignore\` filtering, and dedicated Git Settings.
- **File Shelf, Transfer Pause/Resume & Tab Drag-to-Detach**: cross-folder File Shelf staging dock (\`Alt+Shift+S\`), pause/resume controls for active copy/move transfers, and dragging any tab outside the window to detach it into a new VeloFiles window.
- **Cloud Drives & WSL Discovery**: automatic Sidebar detection for OneDrive, iCloud, Dropbox, Google Drive, Nutstore, and other cloud providers plus registry-based WSL distribution browsing without waking stopped VMs.
- **Enhanced Sidebar & Tab Bar Drag-and-Drop**: drag folders directly onto Favorites to pin, drag items onto colored Tags (with 320ms spring-load tab switching), drag folders onto the Top Tab Bar to open new tabs, and drag Sidebar shortcuts out like regular folders.
- **Non-Blocking Delete/Recycle Bin Progress & Nuke Guard**: live progress banner with cancellation for permanent delete and Recycle Bin jobs, plus automatic confirmation before permanently deleting items that exceed Recycle Bin limits.
- **Sidebar Update Controls & Release Notes Modal**: unobtrusive Sidebar footer update actions, optional auto-download with live progress spinner, and a built-in What's New dialog.

### Fixed
- **Directory/Git Watcher & Shutdown Hang Prevention**: fixed Win32 stop-event starvation under write floods, offloaded directory & Git watcher open/stop joins off the UI thread, balanced COM icon extraction (skipping UNC/WSL disk queries), added overlapped Named Pipe timeouts for \`VeloFilesIndexService\`, and released shell menu sessions on quit.
- **Drag Measurement & Slow Directory Feedback**: eliminated per-mouse-move \`.measure()\` IPC storms during drags, added measurement timeout guards, and added non-flickering slow directory switching indicators.
- **Drive Capacities & Multi-Window Reliability**: live-refresh drive free space aligned with Windows Explorer, localized default disk labels, accurate Windows 11 version detection, semver-based index service update checks, and hardened multi-window edge cases.`,
    zh: `### Added
- **TortoiseGit 风格 Git 状态角标**：独立原生 Git 模块，支持左下角 Fluent 状态徽标、父目录状态冒泡、多仓库父级扫描、状态栏分支与领先/落后胶囊、带防抖与 \`.gitignore\` 过滤的实时仓库监听，以及专属 Git 设置页。
- **文件暂存架、传输暂停/恢复与标签拖出拆窗**：跨目录文件暂存架（\`Alt+Shift+S\`）、复制/移动任务暂停与恢复控制，以及将任意标签页拖出窗口独立成新窗口。
- **云盘与 WSL 发行版自动发现**：侧边栏自动识别 OneDrive、iCloud、Dropbox、Google Drive、坚果云等云盘目录，并通过注册表浏览 WSL 发行版（不唤醒已停止的虚拟机）。
- **侧边栏与顶部标签栏拖放增强**：支持将文件夹直接拖入收藏夹固定、拖入彩色标签自动打标（含 320ms 悬停切换）、拖至顶部标签栏新建标签，以及将侧边栏快捷项作为常规文件夹拖出。
- **非阻塞删除/回收站进度与大文件保护**：永久删除与移至回收站均提供可取消的实时进度条，并在项目超出回收站容量限制时自动弹窗确认。
- **侧边栏更新控制与更新说明弹窗**：侧边栏底部提供轻量化更新入口、支持可选自动静默下载与实时进度显示，并内置应用内更新说明弹窗。

### Fixed
- **目录/Git 监听与退出卡死修复**：修复高并发写入下的监听停止饥饿与主线程退出阻塞，补齐图标提取 COM 生命周期（跳过 UNC/WSL 磁盘图标查询），为索引服务 Named Pipe 增加超时控制，并在退出时释放 Shell 菜单会话。
- **拖拽测量风暴与慢速目录切换反馈**：消除拖拽过程中逐帧触发的测量 IPC 风暴并加入超时保护，同时在文件列表中为慢速目录切换提供无闪烁加载提示。
- **磁盘容量、系统识别与多窗口稳定性**：实时刷新磁盘可用空间并与资源管理器口径对齐、本地化默认磁盘名称、修复 Windows 11 版本识别与索引服务语义化版本比对，并加固多窗口边界场景。`,
  },
  "0.1.0": {
    date: "2026-12-08",
    en: `### Added
- **Arke-inspired Tabbed Windows Explorer Shell**: custom integrated TitleBar tabs with pinning, duplication, \`Ctrl+Shift+T\` reopen, tab drag-to-detach into new windows, optional startup session restore, Home overview, and independent multi-window support.
- **Dual Pane, File Shelf & Transfer Controls**: side-by-side Dual Pane (\`Alt+Shift+P\`, tab drag-to-split & detach, Swap/Sync), cross-folder File Shelf staging dock (\`Alt+Shift+S\`), transfer Pause/Resume, non-blocking delete/Recycle Bin progress banners with silent-permanent-delete guard, and live drive capacity refresh.
- **TortoiseGit-Style Git Status Overlays**: standalone \`ext/git\` native module showing bottom-left Fluent status badges, ancestor folder bubbling, multi-repo parent scanning, status bar branch pill, and debounced live repository watching.
- **Cloud Drives & WSL Discovery**: automatic Sidebar detection for OneDrive, Dropbox, Google Drive, iCloud, Nutstore, and other cloud providers plus registry-based WSL distribution browsing without booting VMs.
- **Spacebar Quick Look & 3D Preview**: native video/audio players, syntax-highlighted code & Markdown, CSV/TSV tables, WinRT PDF preview, and interactive WebGL2 3D model viewer (\`.stl\`, \`.obj\`, \`.glb\`, \`.gltf\`).
- **Multi-Format Archives & Disk Space Analyzer**: browse \`.zip\`, \`.7z\`, \`.3mf\`, \`.tar.*\`, and \`.rar\` as virtual folders, plus a multi-threaded DiskTree treemap storage analyzer.
- **Quick Launcher & Zero-UAC Full-Disk Search**: standalone \`VeloFilesIndexService.exe\` Windows service for NTFS MFT/USN & ReFS real-time indexing, stale-service update prompt, Chinese pinyin & acronym app search, colored file tags, and inline calculator.
- **Built-In Auto-Updater**: quiet background update checks, optional auto-download with live Sidebar progress spinner, install-on-quit staging, and post-update release notes dialog.`,
    zh: `### Added
- **一体化标签页 Windows 文件管理器**：自定义标题栏标签页，支持固定、复制、\`Ctrl+Shift+T\` 恢复关闭标签、拖出拆分为独立窗口、启动恢复会话、主页概览与多窗口协同。
- **双栏视图、暂存架与传输队列**：左右双栏对比（\`Alt+Shift+P\`，支持拖拽分屏、交换与同步）、跨目录文件暂存架（\`Alt+Shift+S\`）、传输暂停/恢复、非阻塞删除进度与磁盘容量实时刷新。
- **TortoiseGit 风格 Git 状态角标**：内置原生 Git 模块，提供左下角状态徽标、父目录冒泡、多仓库扫描、状态栏分支胶囊与实时防抖监听。
- **云盘与 WSL 发行版发现**：侧边栏自动发现 OneDrive、Dropbox、Google Drive、iCloud、坚果云等云盘，并支持免唤醒浏览 WSL 发行版目录。
- **空格键快速预览与 3D 查看器**：内置音视频播放、代码与 Markdown 高亮、CSV/TSV 表格、WinRT PDF 预览以及 WebGL2 交互式 3D 模型预览（\`.stl\`、\`.obj\`、\`.glb\`、\`.gltf\`）。
- **多格式压缩包虚拟浏览与磁盘空间分析**：支持将 \`.zip\`、\`.7z\`、\`.3mf\`、\`.tar.*\`、\`.rar\` 当作普通文件夹浏览，并内置多线程 DiskTree 矩形树图空间分析器。
- **快速启动器与免 UAC 全盘秒搜**：独立 Windows 索引服务实现 NTFS MFT/USN 与 ReFS 实时索引，支持拼音与首字母应用搜索、彩色文件标签与行内计算器。
- **内置应用自动更新**：后台静默检测更新、可选自动下载与侧边栏进度提示、退出时自动安装，以及升级后更新说明弹窗。`,
  },
};

/** True when `notes` matches the script expected by `lang` (CJK for `zh*`, non-CJK otherwise). */
export function notesMatchLocale(notes: string, lang?: string): boolean {
  const trimmed = notes.trim();
  if (!trimmed) return false;
  const isZh = (lang ?? "").trim().toLowerCase().startsWith("zh");
  const hasCjk = /[\u3400-\u9fff]/.test(trimmed);
  return isZh ? hasCjk : !hasCjk;
}

/** Returns localized bundled release notes for `version` matching `lang` (`zh*` -> Simplified Chinese, else English). */
export function getBundledReleaseNotes(
  version: string,
  lang?: string,
): { date: string; notes: string } | undefined {
  const entry = BUNDLED_RELEASE_NOTES[version];
  if (!entry) return undefined;
  const isZh = (lang ?? "").trim().toLowerCase().startsWith("zh");
  return {
    date: entry.date,
    notes: isZh ? entry.zh : entry.en,
  };
}
