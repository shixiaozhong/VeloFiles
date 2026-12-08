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

function parseBulletItem(rawLine: string): ReleaseNoteItem {
  const cleaned = rawLine.replace(/^[-*•]\s+/, "").trim();
  // Match `- **Title**: description` or `- **Title**：description` or `- **Title** — description`
  const boldMatch = /^\*\*([^*]+)\*\*\s*(?:[:：—–-]\s*)?(.*)$/.exec(cleaned);
  if (boldMatch) {
    const title = stripInlineMarkdown(boldMatch[1]);
    const body = stripInlineMarkdown(boldMatch[2] ?? "");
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
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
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

/** Bundled fallback changelog notes for the current version when CHANGELOG.md is not read from disk. */
export const BUNDLED_RELEASE_NOTES: Record<string, { date: string; notes: string }> = {
  "0.2.0": {
    date: "2026-12-08",
    notes: `### Added
- **TortoiseGit-Style Git Status Overlays**: standalone \`ext/git\` native module with bottom-left Fluent status badges, ancestor folder bubbling, multi-repo parent scanning, status bar branch pill, and debounced live repository watching.
- **File Shelf, Transfer Pause/Resume & Tab Drag-to-Detach**: cross-folder File Shelf staging dock (\`Alt+Shift+S\`), transfer pause/resume controls, and dragging tabs out to detach into new windows.
- **Cloud Drives & WSL Discovery**: automatic Sidebar detection for OneDrive, iCloud, Dropbox, Google Drive, Nutstore, and more, plus registry-based WSL browsing without waking stopped VMs.
- **Sidebar & Tab Bar Drag-and-Drop**: drag folders to Favorites to pin, drag items to colored Tags (with spring-loaded tab switching), drag folders to the Top Tab Bar to open new tabs, and drag Sidebar shortcuts out like regular folders.
- **Non-Blocking Delete/Trash Progress & Sidebar Updates**: live delete/Recycle Bin progress with cancellation and large-item guard, plus Sidebar update controls and in-app What's New dialog.

### Fixed
- **Watcher, COM & IPC Hang Prevention**: eliminated directory/Git watcher stop starvation and main-thread quit joins, balanced COM icon extraction, added Named Pipe timeouts, eliminated drag measurement storms, and added slow directory switch loading feedback.`,
  },
  "0.1.0": {
    date: "2026-12-08",
    notes: `### Added
- **Arke-inspired Tabbed Windows Explorer Shell**: custom integrated TitleBar tabs with pinning, duplication, \`Ctrl+Shift+T\` reopen, tab drag-to-detach into new windows, optional startup session restore, Home overview, and independent multi-window support.
- **Dual Pane, File Shelf & Transfer Controls**: side-by-side Dual Pane (\`Alt+Shift+P\`, tab drag-to-split & detach, Swap/Sync), cross-folder File Shelf staging dock (\`Alt+Shift+S\`), transfer Pause/Resume, non-blocking delete/Recycle Bin progress banners with silent-permanent-delete guard, and live drive capacity refresh.
- **TortoiseGit-Style Git Status Overlays**: standalone \`ext/git\` native module showing bottom-left Fluent status badges, ancestor folder bubbling, multi-repo parent scanning, status bar branch pill, and debounced live repository watching.
- **Cloud Drives & WSL Discovery**: automatic Sidebar detection for OneDrive, Dropbox, Google Drive, iCloud, Nutstore, and other cloud providers plus registry-based WSL distribution browsing without booting VMs.
- **Spacebar Quick Look & 3D Preview**: native video/audio players, syntax-highlighted code & Markdown, CSV/TSV tables, WinRT PDF preview, and interactive WebGL2 3D model viewer (\`.stl\`, \`.obj\`, \`.glb\`, \`.gltf\`).
- **Multi-Format Archives & Disk Space Analyzer**: browse \`.zip\`, \`.7z\`, \`.3mf\`, \`.tar.*\`, and \`.rar\` as virtual folders, plus a multi-threaded DiskTree treemap storage analyzer.
- **Quick Launcher & Zero-UAC Full-Disk Search**: standalone \`VeloFilesIndexService.exe\` Windows service for NTFS MFT/USN & ReFS real-time indexing, stale-service update prompt, Chinese pinyin & acronym app search, colored file tags, and inline calculator.
- **Built-In Auto-Updater**: quiet background update checks, optional auto-download with live Sidebar progress spinner, install-on-quit staging, and post-update release notes dialog.`,
  },
};
