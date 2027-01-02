// E2E tests for Settings, Quick Launcher, i18n locale switching, and typography customization.
import { expect, open, test } from "nsh/test";
import { FileSystem } from "explorer-fs";
import { OsShell } from "os-shell";
import manifest from "../nsh.json";
import { folderTitleFromPath } from "../src/format";
import { formatError } from "../src/logger";
import { getBundledReleaseNotes, parseReleaseNotesMarkdown } from "../src/releaseNotes";
import {
  describeTrayUpdateState,
  isAutostartLaunchArgs,
  isReservedKeystroke,
  nativeWindowBackdrop,
  normalizeKeystroke,
  validateRecordedShortcut,
  resetAllShortcuts,
  setShortcutKey,
  setWindowBackdrop,
  shortcutKey,
  shortcutLabel,
  surfaceBackdropTranslucent,
  windowBackdrop,
} from "../src/store";
import {
  DESIGNS,
  resolveDesignTheme,
  isDesignTheme,
  ACCENT_PRESETS,
  buildExplorerTheme,
  deriveAccentPaletteFromHex,
  isAccentColor,
  normalizeHexColor,
} from "../src/ui";
import { APP_ENTRY, DESKTOP, enterPickerPath, relaunchOnWindows } from "./testHelpers";

test("opens Settings tab, searches settings, and switches file icon style, theme, and accent color", async () => {
  const app = await open(APP_ENTRY, DESKTOP);
  await app.waitFor("App.tsx");

  await app.press("label:Settings");
  await app.waitFor("id:settings-view");
  // General opens by default with startup/tray controls
  await app.waitFor("id:startup-settings-group");
  await app.waitFor("Restore tabs on startup");
  await app.waitFor("Keep running in background after closing window");
  await app.waitFor("id:default-open-location-trigger");

  // Switch to Appearance for language, theme, accent, window material, and file icons
  await app.press("id:settings-nav-appearance");
  await app.waitFor("id:language-selector");
  await app.waitFor("File icons");
  await app.press("label:Lucide");
  await app.press("label:Windows System (Default)");

  // Switch appearance preset, accent color (including Follow system), & window material
  await app.press("label:Dark Gray theme");
  await app.press("id:accent-option-system");
  await app.waitUntil(() => {
    const raw = app.storage()["explorer.prefs.v1"];
    return typeof raw === "string" && JSON.parse(raw).accentColor === "system";
  });
  // Custom accent color picker inline panel & hex input
  await app.press("id:accent-option-custom");
  await app.waitFor("id:accent-custom-popover");
  await app.clear("id:accent-custom-hex-field");
  await app.type("id:accent-custom-hex-field", "#0d9488");
  await app.submit("id:accent-custom-hex-field");
  await app.waitUntil(() => {
    const raw = app.storage()["explorer.prefs.v1"];
    if (typeof raw !== "string") return false;
    const saved = JSON.parse(raw);
    return saved.accentColor === "custom" && saved.customAccentColor === "#0d9488";
  });
  await app.press("id:accent-option-custom");
  await app.waitFor("id:accent-custom-popover", { state: "gone" });

  // Color style dropdown (Vibrant / Ambient / Soft / Monochrome)
  await app.press("id:color-style-dropdown");
  await app.waitFor("Ambient");
  await app.press("Ambient");
  await app.waitUntil(() => {
    const raw = app.storage()["explorer.prefs.v1"];
    return typeof raw === "string" && JSON.parse(raw).colorStyle === "ambient";
  });
  await app.press("id:color-style-dropdown");
  await app.waitFor("Monochrome");
  await app.press("Monochrome");
  await app.waitUntil(() => {
    const raw = app.storage()["explorer.prefs.v1"];
    return typeof raw === "string" && JSON.parse(raw).colorStyle === "monochrome";
  });
  await app.press("id:color-style-dropdown");
  await app.waitFor("Vibrant");
  await app.press("Vibrant");
  await app.waitUntil(() => {
    const raw = app.storage()["explorer.prefs.v1"];
    return typeof raw === "string" && JSON.parse(raw).colorStyle === "vibrant";
  });

  await app.press("label:Purple accent");
  await app.press("label:Solid window material");
  await app.press("label:Acrylic window material");
  await app.waitUntil(() => {
    const raw = app.storage()["explorer.prefs.v1"];
    return typeof raw === "string" && JSON.parse(raw).windowBackdrop === "popover";
  });
  await app.press("label:Mica Alt window material");
  await app.press("label:Mica window material");
  await app.press("label:Light theme");
  await app.press("label:Blue accent");
  await app.press("id:smooth-scrolling-switch");
  await app.waitUntil(() => {
    const raw = app.storage()["explorer.prefs.v1"];
    return typeof raw === "string" && JSON.parse(raw).smoothScrolling === true;
  });
  await app.press("id:smooth-scrolling-switch");

  // Open dedicated About section and verify hero card, grouped update controls & copy action
  await app.press("id:settings-nav-about");
  await app.waitFor("id:about-hero-card");
  await app.waitFor("id:about-updates-group");
  expect(app.shows("Application & environment")).toBe(false);
  expect(app.shows("explorer-fs")).toBe(false);
  await app.press("id:about-copy-info-btn");
  await app.waitFor("Copied");

  // Search across categories via "Find a setting"
  await app.type("id:settings-search-input", "hidden");
  await app.waitFor("Show hidden items");
  await app.press("label:Clear setting search");

  // Close the Settings tab cleanly
  await app.press("label:Close Settings tab");
  await app.waitFor("id:settings-view", { state: "gone" });
});

test("location and color style selects share compact sizing and persist independent choices", async () => {
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    storage: {
      "explorer.prefs.v1": JSON.stringify({ designTheme: "material", language: "en" }),
    },
  });
  await app.waitFor("App.tsx");
  await app.keyboard.press("mod+,");
  const location = "id:default-open-location-trigger";
  const style = "id:color-style-dropdown";
  await app.waitFor(location);
  const trigger = app.layout(location)!;
  expect(trigger.height).toBe(32);
  const section = app.spanStyle("text:Startup & Windows integration");
  expect(app.spanStyle("id:settings-content-column >> text:General").fontSize).toBe(18);
  expect(section.fontSize).toBe(14);
  expect(section.fontWeight).toBe(500);
  expect(Math.abs(section.letterSpacing - 0.15)).toBeLessThan(0.01);
  const setting = app.spanStyle("text:Default open location");
  expect(setting.fontSize).toBe(13);
  expect(setting.fontWeight).toBe(500);
  expect(app.layout("id:terminal-app-trigger")!.height).toBe(trigger.height);
  expect(app.spanStyle("text:System default").fontSize).toBe(13);
  await app.press(location);
  await app.waitFor("User folder");
  expect(app.spanStyle("text:User folder").fontSize).toBe(13);
  const folder = app.layout("text:User folder")!;
  await app.press("User folder");
  const prefs = () => JSON.parse(String(app.storage()["explorer.prefs.v1"] ?? "{}"));
  await app.waitUntil(() => prefs().defaultOpenLocation === "user");
  expect(app.spanStyle("text:User folder").fontSize).toBe(13);

  await app.press("id:settings-nav-appearance");
  await app.waitFor(style);
  expect(app.layout(style)!.height).toBe(trigger.height);
  expect(app.layout(style)!.width).toBe(trigger.width);
  await app.press(style);
  await app.waitFor("Ambient");
  expect(app.layout("text:Ambient")!.height).toBe(folder.height);
  await app.press("Ambient");
  await app.waitUntil(() => prefs().colorStyle === "ambient");
  expect(app.spanStyle("text:Ambient").fontSize).toBe(13);
  expect(prefs().defaultOpenLocation).toBe("user");

  await app.press("id:settings-nav-about");
  for (const id of ["about-update-route-trigger", "about-update-proxy-trigger"]) {
    await app.waitFor("id:" + id);
    expect(app.layout("id:" + id)!.height).toBe(trigger.height);
  }
  expect(app.spanStyle("text:Auto (GitHub, proxy)").fontSize).toBe(13);
  expect(app.spanStyle("text:gh-proxy.com").fontSize).toBe(13);
});

test("moves the task limit to file settings and discards previous task records", async () => {
  const key = "explorer.tasks.v1";
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    storage: { [key]: JSON.stringify({ limit: 4, records: [{ label: "old.txt" }] }) },
  });
  await app.waitFor("App.tsx");
  await app.waitUntil(() => app.storage()[key] === JSON.stringify({ limit: 4 }));
  await app.press("label:Settings");
  await app.press("id:settings-nav-files");
  await app.waitFor("id:tasks-increase");
  await app.press("id:tasks-increase");
  await app.waitUntil(() => app.storage()[key] === JSON.stringify({ limit: 5 }));
  await app.press("id:settings-nav-appearance");
  await app.type("id:settings-search-input", "concurrency");
  await app.waitFor("id:tasks-decrease");
  await app.press("id:tasks-decrease");
  await app.waitUntil(() => app.storage()[key] === JSON.stringify({ limit: 4 }));
});

test("opens Quick Launcher in a floating popup window, searches apps, evaluates math, and closes", async () => {
  // An active legacy shortcut migrates to the standalone launcher even from the old inline mode.
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    storage: { "explorer.prefs.v1": JSON.stringify({ globalHotkeyEnabled: true, floatingLauncher: false }) },
  });
  await app.waitFor("App.tsx");

  // External Quick Launcher is summoned via its hotkey (Alt+Space), not an AddressBar button
  expect(app.shows("label:Quick Launcher")).toBe(false);
  await app.keyboard.press("alt+space");
  await app.waitFor("id:quick-launcher-modal");
  expect(app.windowIds()).toContain("launcher");

  // Unified launcher searches system tools and local files directly without switching scopes
  await app.keyboard.press("c");
  await app.waitUntil(() => app.value("id:launcher-search-input") === "c");
  await app.type("id:launcher-search-input", "alc");
  await app.waitFor("Calculator");

  await app.press("label:Clear launcher query");
  await app.type("id:launcher-search-input", "App.tsx");
  await app.waitFor("App.tsx");

  // Inline calculator expression
  await app.press("label:Clear launcher query");
  await app.type("id:launcher-search-input", "= 12 * 8");
  await app.waitFor("= 96");

  await app.keyboard.press("escape");
  await app.waitFor("id:quick-launcher-modal", { state: "gone" });
  expect(app.windowIds()).not.toContain("launcher");

  await app.keyboard.press("alt+space");
  await app.waitFor("id:launcher-search-input");
  await app.keyboard.press("a");
  await app.waitUntil(() => app.value("id:launcher-search-input") === "a");
  await app.keyboard.press("escape");
  await app.waitFor("id:quick-launcher-modal", { state: "gone" });
});

test("the launcher switch gates hotkeys without disabling built-in search", async () => {
  const app = await open(APP_ENTRY, DESKTOP);
  await app.waitFor("App.tsx");
  await app.waitFor("id:search-scope-toggle");

  await app.press("label:Settings");
  await app.waitFor("id:settings-view");
  // Background & tray settings live under General (default section)
  await app.waitFor("Keep running in background after closing window");
  await app.press("label:Keep running in background after closing window");
  await app.press("label:Keep running in background after closing window");

  await app.press("id:settings-nav-launcher");
  await app.waitFor("Index status");
  await app.waitFor("id:index-rebuild");
  expect(app.shows("Quick Launcher & Search")).toBe(false);
  expect(app.shows("Press Ctrl+K to find files and folders. VeloFiles keeps the index up to date.")).toBe(false);
  await app.waitFor("id:quick-launcher-settings");
  await app.waitFor("Quick Launcher");
  expect(app.shows("label:Use floating launcher window")).toBe(false);
  expect(app.shows("label:Enable global shortcut")).toBe(false);
  expect(app.shows("label:Global hotkey Alt+Q")).toBe(false);
  expect(app.shows("id:index-enable-built-in")).toBe(false);
  await app.press("label:Enable Quick Launcher");
  await app.waitFor("Global shortcut");
  await app.press("label:Global hotkey Alt+Q");
  const saved = () => JSON.parse(app.storage()["explorer.prefs.v1"] ?? "{}");
  await app.waitUntil(() => saved().launcherEnabled && saved().globalHotkeyCombo === "alt+q");
  await app.press("label:Enable Quick Launcher");
  await app.waitFor("Global shortcut", { state: "gone" });
  await app.waitUntil(() => saved().launcherEnabled === false);
  expect(saved().globalHotkeyCombo).toBe("alt+q");
  expect(saved().globalHotkeyEnabled).toBe(undefined);
  expect(saved().floatingLauncher).toBe(undefined);
  await app.press("label:Close Settings tab");
  await app.waitFor("id:settings-view", { state: "gone" });
  await app.keyboard.press("alt+q");
  await app.wait(120);
  expect(app.shows("id:quick-launcher-modal")).toBe(false);
  await app.keyboard.press("mod+k");
  await app.waitFor("label:Search all disks…");
});

test("a saved shortcut only opens the standalone launcher when enabled", async () => {
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    storage: { "explorer.prefs.v1": JSON.stringify({
      globalHotkeyEnabled: false, floatingLauncher: true, globalHotkeyCombo: "alt+q",
    }) },
  });
  await app.waitFor("App.tsx");
  await app.keyboard.press("alt+q");
  await app.wait(120);
  expect(app.windowIds()).not.toContain("launcher");
  await app.press("label:Settings");
  await app.press("id:settings-nav-launcher");
  await app.press("label:Enable Quick Launcher");
  await app.waitFor("label:Global hotkey Alt+Q");
  await app.press("label:Close Settings tab");
  await app.waitFor("id:settings-view", { state: "gone" });
  await app.keyboard.press("alt+q");
  await app.waitFor("id:quick-launcher-modal");
  expect(app.windowIds()).toContain("launcher");
  await app.keyboard.press("escape");
  await app.waitFor("id:quick-launcher-modal", { state: "gone" });
});

test("auto-detects Simplified Chinese system locale (zh-Hans-CN and zh-CN)", async () => {
  const app = await open(APP_ENTRY, { ...DESKTOP, locale: "zh-Hans-CN" });
  await app.waitFor("App.tsx");
  expect(app.texts()).toContain("主页");
  expect(app.texts()).toContain("此电脑");
  expect(app.texts()).toContain("回收站");
  expect(app.texts()).toContain("设置");
  expect(app.texts()).toContain("修改日期");
  expect(app.texts()).toContain("类型");
  expect(app.texts()).toContain("大小");

  await app.press("nsh.json");
  await app.keyboard.press("alt+Enter");
  await app.waitFor("id:properties-dialog");
  expect(app.texts()).toContain("属性");
  expect(app.texts()).toContain("系统属性");
  expect(app.texts()).toContain("关闭");
  await app.keyboard.press("Escape");
});

test("hot-switches display language live in Settings between English and Simplified Chinese", async () => {
  const app = await open(APP_ENTRY, DESKTOP);
  await app.waitFor("App.tsx");
  expect(app.texts()).toContain("This PC");
  expect(app.texts()).toContain("Recycle Bin");

  // Open Settings -> Appearance and switch to Simplified Chinese
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-view");
  await app.press("id:settings-nav-appearance");
  await app.waitFor("id:language-selector");
  expect(app.texts()).toContain("Language");

  await app.press("id:lang-option-zh-CN");
  await app.waitFor("此电脑");
  expect(app.texts()).toContain("语言");
  expect(app.texts()).toContain("外观");
  expect(app.texts()).toContain("文件与文件夹");
  expect(app.texts()).toContain("回收站");
  expect(app.texts()).toContain("跟随系统");

  // Dismissing a localized picker must leave the selection and Settings intact.
  const picker = "id:color-style-dropdown";
  await app.press(picker);
  await app.waitFor("氛围");
  await app.keyboard.press("escape");
  await app.waitFor("氛围", { state: "gone" });
  expect(app.shows(picker + " >> text:鲜明")).toBe(true);

  // Switch back to English live
  await app.press("id:lang-option-en");
  await app.waitFor("This PC");
  expect(app.texts()).toContain("Language");
  expect(app.texts()).toContain("Appearance");
  expect(app.texts()).toContain("Recycle Bin");

  await app.press(picker);
  await app.waitFor("Ambient");
  await app.press("Ambient");
  await app.waitFor(picker + " >> text:Ambient");

  // Switch to System (which resolves to en-US in this headless test)
  await app.press("id:lang-option-system");
  await app.waitFor("This PC");
});

test("uses bundled Noto Sans SC by default, enumerates system fonts, and scales font size live", async () => {
  const app = await open(APP_ENTRY, DESKTOP);
  await app.waitFor("App.tsx");

  // Default frame 0 uses bundled Noto Sans SC Variable font and unified 13px sidebar nav size
  const initialStyle = app.spanStyle("text:Home");
  expect(initialStyle.fontFamily ?? "").toContain("Noto Sans SC");
  expect(initialStyle.fontSize).toBe(13);

  // Open Settings -> Appearance -> Font & size card
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-view");
  await app.press("id:settings-nav-appearance");
  await app.waitFor("id:font-family-selector");
  await app.waitFor("id:font-size-selector");

  // Open installed system fonts picker and verify real Windows fonts are enumerated & searchable
  await app.press("id:font-picker-toggle");
  await app.waitFor("id:system-fonts-panel");
  await app.waitFor("id:system-font-search");
  const installed = await OsShell.systemFonts();
  expect(installed.length).toBeGreaterThan(0);
  const pickFont =
    installed.find((f) => f.toLowerCase() === "consolas") ??
    installed.find((f) => f.toLowerCase() === "segoe ui") ??
    installed[0];

  await app.type("id:system-font-search", pickFont);
  await app.waitFor(`label:${pickFont}`);
  await app.press(`label:${pickFont}`);
  expect(app.spanStyle("text:Home").fontFamily ?? "").toContain(pickFont);
  // Bundled Noto Sans SC remains as CJK fallback behind the selected system font
  expect(app.spanStyle("text:Home").fontFamily ?? "").toContain("Noto Sans SC");

  // The scale has seven stops, from 12px through 18px.
  const slider = "id:font-size-slider";
  const thumb = "label:Font size";
  const canvas = app.layout("id:settings-scroll-canvas")!;
  const savedSize = () => JSON.parse(app.storage()["explorer.prefs.v1"] ?? "{}").fontSize;
  expect(app.accessibility(thumb)?.role).toBe("adjustable");
  await app.wheel("id:settings-scroll-canvas", { y: app.layout(slider)!.y - canvas.y - canvas.height / 2 });
  const rail = app.layout(slider)!;
  const travel = rail.width - app.layout(thumb)!.width;
  await app.dragAndHold(thumb, { x: travel / 3, y: 0 });
  expect(app.texts()).toContain("16px");
  expect(app.layout(slider)!.y).toBe(rail.y);
  expect(app.spanStyle("id:typography-preview >> text:VeloFiles").fontSize).toBe(16);
  expect(app.spanStyle("text:Home").fontSize).toBe(13);
  expect(savedSize()).toBe(14);
  await app.drop();
  await app.waitUntil(() => savedSize() === 16);
  expect(app.accessibility(thumb)?.value).toBe("16");
  expect(Math.abs(app.spanStyle("text:Home").fontSize - (13 * 16) / 14)).toBeLessThan(0.05);
  const page = app.spanStyle("id:settings-content-column >> text:Appearance");
  expect(Math.abs(page.fontSize - (18 * 16) / 14)).toBeLessThan(0.05);
  expect(Math.abs(app.spanStyle("text:Font size").fontSize - (12 * 16) / 14)).toBeLessThan(0.05);
  expect(Math.abs(app.spanStyle("text:Font & size").fontSize - (13 * 16) / 14)).toBeLessThan(0.05);

  await app.press("id:font-size-inc");
  expect(Math.abs(app.spanStyle("text:Home").fontSize - (13 * 17) / 14)).toBeLessThan(0.05);
  await app.press("id:font-size-inc");
  await app.waitUntil(() => savedSize() === 18);
  expect(app.enabled("id:font-size-inc")).toBe(false);
  await app.press("id:font-size-dec");

  // Switch to Follow system font scale and verify persistence
  await app.press("id:font-size-option-system");
  await app.waitUntil(() => savedSize() === "system");
  expect(app.enabled("id:font-size-inc")).toBe(false);
  expect(app.enabled("id:font-size-dec")).toBe(false);
  expect(app.accessibility(thumb)?.disabled).toBe(true);
  await app.press("id:font-size-option-system");
  await app.waitUntil(() => savedSize() === 17);
  await app.drag(thumb, { x: -travel, y: 0 });
  await app.waitUntil(() => savedSize() === 12);
  expect(app.enabled("id:font-size-dec")).toBe(false);

  // Reset restores bundled Noto Sans SC + 13px default sidebar nav size
  await app.press("id:typography-reset-btn");
  expect(app.spanStyle("text:Home").fontFamily ?? "").toContain("Noto Sans SC");
  expect(app.spanStyle("text:Home").fontSize).toBe(13);

  // Verify Follow system font scale respects OS fontScale (1.25x -> 13 * 1.25 = 16.25px)
  const scaledApp = await open(APP_ENTRY, {
    ...DESKTOP,
    fontScale: 1.25,
    storage: {
      "explorer.prefs.v1": JSON.stringify({ fontSize: "system" }),
    },
  });
  await scaledApp.waitFor("App.tsx");
  expect(Math.abs(scaledApp.spanStyle("text:Home").fontSize - 13 * 1.25)).toBeLessThan(0.05);
});

test("Settings About exposes auto-download toggle, manual update check, Sidebar update button, and Release Notes tab", async () => {
  // 1) Verify structured Keep-a-Changelog parser produces categorized sections
  const parsed = parseReleaseNotesMarkdown(`Intro summary paragraph.

### Breaking Changes
- **Protocol v2**: Service IPC upgraded cleanly.

### Added
- **Git Badges**: TortoiseGit-style folder icons.
- **Release Notes**: Post-update changelog tab.`);
  expect(parsed.hasStructuredSections).toBe(true);
  expect(parsed.introParagraphs).toEqual(["Intro summary paragraph."]);
  expect(parsed.sections.map((s) => s.tone)).toEqual(["breaking", "added"]);
  expect(parsed.sections[1].items.length).toBe(2);

  // 2) Dev/non-packaged runtime: auto-download toggle present, auto-check switch removed, changelog tab opens
  const devApp = await open(APP_ENTRY, DESKTOP);
  await devApp.waitFor("App.tsx");
  expect(devApp.shows("id:sidebar-update-btn")).toBe(false);

  await devApp.keyboard.press("mod+,");
  await devApp.waitFor("id:settings-view");
  await devApp.type("id:settings-search-input", "update");
  await devApp.waitFor("id:settings-about-section");
  await devApp.waitFor("id:about-check-updates-btn");
  await devApp.waitFor("id:about-auto-download-switch");
  expect(devApp.shows("id:about-auto-update-switch")).toBe(false);

  // Toggle auto-download switch off and back on
  await devApp.press("id:about-auto-download-switch");
  await devApp.press("id:about-auto-download-switch");

  // Open current version changelog tab from hero button
  await devApp.press("id:about-changelog-btn");
  await devApp.waitFor("id:release-notes-view");
  await devApp.waitFor("id:release-notes-github-btn");
  await devApp.waitFor("label:Close Release notes tab");
  expect(devApp.shows("id:settings-view")).toBe(false);
  expect(devApp.shows("label:Dual pane")).toBe(false);
  await devApp.keyboard.press("mod+,");
  await devApp.waitFor("id:about-changelog-btn");
  await devApp.press("id:about-changelog-btn");
  await devApp.waitFor("id:release-notes-view");
  await devApp.press("label:Close Release notes tab");
  await devApp.waitFor("label:Close Release notes tab", { state: "gone" });
  await devApp.waitFor("id:settings-view");
  await devApp.waitFor("id:release-notes-view", { state: "gone" });

  // Manual check in dev runtime shows friendly non-packaged notice
  await devApp.press("id:about-check-updates-btn");
  await devApp.waitFor("id:about-update-status");
  await devApp.waitFor("Automatic updates are only available in packaged release builds.");

  // 3) Packaged runtime with auto-download disabled -> check finds update -> Sidebar Update button -> downloads to ready
  let finishDownload!: () => void;
  let restartRequested = false;
  const updApp = await open(APP_ENTRY, {
    ...DESKTOP,
    storage: {
      "explorer.prefs.v1": JSON.stringify({ autoDownloadUpdates: false }),
    },
    modules: {
      "nsh/updater": {
        shellInfo: { version: "0.1.0", build: 1, nshVersion: "0.9.0", packages: false },
        checkForUpdate: {
          version: "0.2.0",
          notes: "### Added\n- **Sidebar Updater**: Inline download spinner and one-click restart.",
          url: "https://github.com/shixiaozhong/VeloFiles/releases/tag/v0.2.0",
          canInstall: true,
          shell: false,
        },
        downloadUpdate: () => new Promise<void>((resolve) => { finishDownload = resolve; }),
        installOnQuit: null,
        installAndRestart: () => { restartRequested = true; },
      },
    },
  });
  await updApp.waitFor("App.tsx");
  await updApp.keyboard.press("mod+,");
  await updApp.waitFor("id:settings-view");
  await updApp.press("id:settings-nav-about");
  await updApp.waitFor("id:about-check-updates-btn");

  // Trigger check -> stays in `available` because autoDownloadUpdates is false, showing Sidebar button
  await updApp.press("id:about-check-updates-btn");
  await updApp.waitFor("id:sidebar-update-btn");
  const settingsButton = updApp.layout("id:sidebar-settings")!;
  const updateButton = updApp.layout("id:sidebar-update-btn")!;
  expect(updateButton.width).toBe(24);
  expect(updateButton.height).toBe(24);
  expect(settingsButton.x + settingsButton.width).toBeLessThanOrEqual(updateButton.x);
  expect(settingsButton.y + settingsButton.height / 2).toBe(updateButton.y + updateButton.height / 2);
  await updApp.waitFor("id:about-view-release-notes-btn");

  // Open incoming update's What's New tab
  await updApp.press("id:about-view-release-notes-btn");
  await updApp.waitFor("id:release-notes-view");
  await updApp.waitFor("What's New in VeloFiles 0.2.0");
  await updApp.waitFor("Sidebar Updater");
  await updApp.waitFor("id:release-notes-download-btn");
  await updApp.keyboard.press("mod+,");
  await updApp.press("id:about-changelog-btn");
  await updApp.waitFor(`What's New in VeloFiles ${manifest.version}`);
  expect(updApp.shows("id:release-notes-download-btn")).toBe(false);
  await updApp.keyboard.press("mod+,");
  await updApp.press("id:about-view-release-notes-btn");
  await updApp.waitFor("id:release-notes-download-btn");

  // Changing the icon must not resize the Settings row or move the update target.
  await updApp.press("id:sidebar-update-btn");
  await updApp.waitFor("label:Downloading update v0.2.0");
  expect(updApp.layout("id:sidebar-update-btn")).toEqual(updateButton);
  expect(updApp.layout("id:sidebar-settings")).toEqual(settingsButton);
  finishDownload();
  await updApp.waitFor("id:release-notes-install-btn");
  await updApp.keyboard.press("mod+w");
  await updApp.waitFor("id:about-install-now-btn");
  expect(updApp.shows("label:Close Release notes tab")).toBe(false);
  await updApp.waitFor("label:Update v0.2.0 ready, restart to install");
  expect(updApp.layout("id:sidebar-update-btn")).toEqual(updateButton);
  expect(updApp.layout("id:sidebar-settings")).toEqual(settingsButton);
  await updApp.press("id:sidebar-update-btn");
  await updApp.waitUntil(() => restartRequested);
});

test("release notes tab downloads an update and shows installation errors without leaving the tab", async () => {
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    width: 820,
    height: 520,
    storage: {
      "explorer.prefs.v1": JSON.stringify({ autoDownloadUpdates: false, sidebarWidth: 340 }),
    },
    modules: {
      "nsh/updater": {
        shellInfo: { version: manifest.version, build: manifest.build, nshVersion: "0.12.0", packages: false },
        checkForUpdate: { version: "0.8.1", notes: "New version", canInstall: true, shell: false },
        downloadUpdate: null,
        installOnQuit: null,
        installAndRestart: () => { throw new Error("Installer unavailable"); },
      },
    },
  });
  await app.waitFor("App.tsx");
  await app.keyboard.press("mod+,");
  await app.press("id:settings-nav-about");
  await app.press("id:about-check-updates-btn");
  await app.waitFor("id:about-view-release-notes-btn");
  await app.press("id:about-view-release-notes-btn");
  await app.waitFor("id:release-notes-download-btn");
  expect(app.layout("id:release-notes-download-btn")!.clipped).toBe(false);
  await app.press("id:release-notes-download-btn");
  await app.waitFor("id:release-notes-install-btn");
  await app.press("id:release-notes-install-btn");
  await app.waitFor("Update failed: Installer unavailable");
  expect(app.shows("id:release-notes-view")).toBe(true);
});

test("automatically opens What's New release notes tab once after upgrading from a previous version", async () => {
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    modules: {
      "nsh/updater": {
        shellInfo: { version: manifest.version, build: manifest.build, nshVersion: "0.12.0", packages: false },
        checkForUpdate: null,
        downloadUpdate: null,
        installOnQuit: null,
        installAndRestart: null,
      },
    },
    storage: {
      "explorer.session.v1": JSON.stringify({
        activeIndex: 0,
        tabs: [{ leftPath: FileSystem.currentDir() + "\\src", dualPane: false, pinned: false }],
      }),
      "explorer.updater.lastSeenVersion.v1": "0.7.0",
      "explorer.updater.pendingReleaseNotes.v1": JSON.stringify({
        version: manifest.version,
        date: "2027-01-01",
        notes: "### Added\n- **Post-Update Notes**: Automatically shown once after upgrading.",
        url: `https://github.com/shixiaozhong/VeloFiles/releases/tag/v${manifest.version}`,
        source: "post-update",
      }),
    },
  });
  await app.waitFor("id:release-notes-view");
  await app.waitFor(`What's New in VeloFiles ${manifest.version}`);
  await app.waitFor("Post-Update Notes");
  await app.keyboard.press("mod+w");
  await app.waitFor("id:release-notes-view", { state: "gone" });
  await app.waitFor("label:store");
});

test("defers post-update release notes until the first window opens after silent startup", async () => {
  const app = await open("./fixtures/relaunch.tsx", {
    ...DESKTOP,
    host: {},
    storage: { "explorer.updater.lastSeenVersion.v1": "0.7.0" },
    modules: { "os-shell": { "OsShell.launchArgs": ["--autostart"] } },
  });
  await app.wait(100);
  expect(app.windowIds()).toEqual([]);
  await relaunchOnWindows(app);
  await app.waitFor("id:release-notes-view");
  await app.keyboard.press("mod+w");
  await app.waitFor("App.tsx");
});

test("renders localized Simplified Chinese release notes aligned with CHANGELOG and keeps body text upright", async () => {
  const enBundled = getBundledReleaseNotes(manifest.version, "en");
  const zhBundled = getBundledReleaseNotes(manifest.version, "zh-CN");
  expect(enBundled).toBeDefined();
  expect(zhBundled).toBeDefined();

  const enParsed = parseReleaseNotesMarkdown(enBundled!.notes);
  const zhParsed = parseReleaseNotesMarkdown(zhBundled!.notes);
  const expectedSections = [["added", 4], ["changed", 4], ["fixed", 6]];
  expect(enParsed.sections.map((s) => [s.tone, s.items.length])).toEqual(expectedSections);
  expect(zhParsed.sections.map((s) => [s.tone, s.items.length])).toEqual(expectedSections);

  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    locale: "zh-CN",
  });
  await app.waitFor("App.tsx");

  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-view");
  await app.press("id:settings-nav-about");
  await app.waitFor("id:about-changelog-btn");
  await app.press("id:about-changelog-btn");

  await app.waitFor("id:release-notes-view");
  await app.waitFor(`VeloFiles ${manifest.version} 的更新内容`);
  await app.waitFor("插件更新提醒");
  await app.waitFor("优化与变更");
  await app.waitFor("问题修复");
  await app.waitFor("批量删除");
  expect(app.spanStyle("text:插件更新提醒").italic).toBe(false);

  const first = "text:插件更新提醒";
  const second = "text:PSD 与相机 RAW 预览（Beta）";
  expect(app.layout(first)!.y).toBe(app.layout(second)!.y);
  await app.setViewport(820, 520);
  expect(app.layout(second)!.y).toBeGreaterThan(app.layout(first)!.y);
  const github = app.layout("id:release-notes-github-btn")!;
  expect(github.clipped).toBe(false);
  const lastItems = zhParsed.sections[zhParsed.sections.length - 1].items;
  const lastTitle = "text:" + lastItems[lastItems.length - 1].title;
  expect(app.layout(lastTitle)!.clipped).toBe(true);
  await app.scroll("id:release-notes-body", 5000);
  expect(app.layout(lastTitle)!.clipped).toBe(false);
  expect(app.layout("id:release-notes-github-btn")!.y).toBe(github.y);
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-view");
  await app.press("label:更新内容");
  await app.waitFor("id:release-notes-view");
  expect(app.layout(lastTitle)!.clipped).toBe(false);
  await app.keyboard.press("mod+w");
  await app.waitFor("id:release-notes-view", { state: "gone" });
});

test("exposes local logs folder in Settings About and formats structured errors cleanly", async () => {
  expect(formatError(new TypeError("Invalid path"))).toContain("TypeError: Invalid path");
  expect(formatError("disk full")).toBe("disk full");

  const app = await open(APP_ENTRY, DESKTOP);
  await app.waitFor("App.tsx");

  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-view");
  await app.press("id:settings-nav-about");
  await app.waitFor("id:about-open-logs-btn");

  const logDir = OsShell.logDirPath();
  expect(logDir.length).toBeGreaterThan(0);

  await app.press("id:about-open-logs-btn");
  await app.waitFor("id:settings-view", { state: "gone" });
});

test("derives system tray badge, tooltip, and menu action for each updater state", async () => {
  const idle = describeTrayUpdateState("idle", "", null);
  expect(idle.showBadgeIcon).toBe(false);
  expect(idle.tooltip).toBe("VeloFiles");
  expect(idle.action).toBe("check");

  const available = describeTrayUpdateState("available", "0.3.0", null);
  expect(available.showBadgeIcon).toBe(true);
  expect(available.tooltip).toContain("0.3.0");
  expect(available.menuLabel).toContain("0.3.0");
  expect(available.action).toBe("openAbout");

  const downloadingPct = describeTrayUpdateState("downloading", "0.3.0", 42);
  expect(downloadingPct.showBadgeIcon).toBe(false);
  expect(downloadingPct.tooltip).toContain("42%");
  expect(downloadingPct.menuLabel).toContain("42%");
  expect(downloadingPct.action).toBe("openAbout");

  const ready = describeTrayUpdateState("ready", "0.3.0", 100);
  expect(ready.showBadgeIcon).toBe(true);
  expect(ready.tooltip).toContain("0.3.0");
  expect(ready.menuLabel).toContain("0.3.0");
  expect(ready.action).toBe("install");
});

test("keeps Launch at Windows login switch hydrated across Settings re-entries and syncs external changes", async () => {
  let enabled = true;
  let queryCalls = 0;

  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    modules: {
      "nsh/desktop": {
        "Application.launchAtLogin": () => {
          queryCalls += 1;
          return enabled;
        },
        "Application.setLaunchAtLogin": (next: boolean) => {
          enabled = next;
        },
      },
    },
  });
  await app.waitFor("App.tsx");
  // Startup pre-hydration already queried OS login state before Settings was ever opened
  expect(queryCalls).toBe(1);

  // First open: switch renders checked immediately and refreshes in background
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-view");
  await app.waitFor("id:launch-at-login-switch");
  expect(app.accessibility("id:launch-at-login-switch")?.checked).toBe("true");
  expect(queryCalls).toBe(2);

  // Close and re-open Settings: switch stays checked and refreshes cleanly
  await app.press("label:Close Settings tab");
  await app.waitFor("id:settings-view", { state: "gone" });

  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-view");
  await app.waitFor("id:launch-at-login-switch");
  expect(app.accessibility("id:launch-at-login-switch")?.checked).toBe("true");
  expect(queryCalls).toBe(3);

  // Toggling updates both the switch and the underlying OS setting
  await app.press("id:launch-at-login-switch");
  expect(app.accessibility("id:launch-at-login-switch")?.checked).toBe("false");
  expect(enabled).toBe(false);

  await app.press("id:launch-at-login-switch");
  expect(app.accessibility("id:launch-at-login-switch")?.checked).toBe("true");
  expect(enabled).toBe(true);

  // External change in Windows Settings while Settings tab is closed is picked up on re-entry
  await app.press("label:Close Settings tab");
  await app.waitFor("id:settings-view", { state: "gone" });
  enabled = false;

  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-view");
  await app.waitFor("id:launch-at-login-switch");
  expect(app.accessibility("id:launch-at-login-switch")?.checked).toBe("false");
});

test("passes AbortSignal to downloadUpdate, handles AbortError cleanly without error banner, and retries", async () => {
  let attempt = 0;
  let receivedOptions: unknown = null;

  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    storage: {
      "explorer.prefs.v1": JSON.stringify({ autoDownloadUpdates: false }),
    },
    modules: {
      "nsh/updater": {
        shellInfo: { version: "0.5.0", build: 8, nshVersion: "0.10.0", packages: false },
        checkForUpdate: {
          version: "0.5.1",
          notes: "### Added\n- Cancelable updates",
          url: "https://github.com/shixiaozhong/VeloFiles/releases/tag/v0.5.1",
          canInstall: true,
          shell: false,
        },
        downloadUpdate: (_onProgress?: unknown, options?: unknown) => {
          attempt += 1;
          receivedOptions = options ?? null;
          if (attempt === 1) {
            const err = new Error("The operation was aborted");
            err.name = "AbortError";
            (err as Error & { code?: string }).code = "ABORT_ERR";
            return Promise.reject(err);
          }
          return Promise.resolve();
        },
        installOnQuit: null,
        installAndRestart: null,
      },
    },
  });

  await app.waitFor("App.tsx");
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-view");
  await app.press("id:settings-nav-about");
  await app.waitFor("id:about-check-updates-btn");

  // 1. Check for update -> lands in available state
  await app.press("id:about-check-updates-btn");
  await app.waitFor("id:about-download-update-btn");

  // 2. First download aborts -> passes { signal } and returns cleanly to available (no error banner)
  await app.press("id:about-download-update-btn");
  await app.waitFor("id:about-download-update-btn");
  expect(attempt).toBe(1);
  expect(receivedOptions).not.toBeNull();
  expect(typeof (receivedOptions as { signal?: unknown }).signal).toBe("object");
  expect(app.texts().some((txt) => txt.includes("Update check failed"))).toBe(false);

  // 3. Retry download -> completes cleanly and offers Install & Restart
  await app.press("id:about-download-update-btn");
  await app.waitFor("id:about-install-now-btn");
  expect(attempt).toBe(2);
});

test("shortcut registry normalizes keys, validates reserved/standalone keys, and resolves conflicts", () => {
  resetAllShortcuts();
  expect(normalizeKeystroke("Ctrl+Shift+C")).toBe("mod+shift+c");
  expect(normalizeKeystroke("Alt+Left")).toBe("alt+left");
  expect(normalizeKeystroke("F2")).toBe("f2");
  expect(isReservedKeystroke("alt+f4")).toBe(true);
  expect(isReservedKeystroke("f11")).toBe(true);
  expect(isReservedKeystroke("mod+k")).toBe(false);

  expect(validateRecordedShortcut("a").kind).toBe("needs-modifier");
  expect(validateRecordedShortcut("shift+a").kind).toBe("needs-modifier");
  expect(validateRecordedShortcut("alt+f4").kind).toBe("reserved");
  expect(validateRecordedShortcut("super+d").kind).toBe("unsupported");
  expect(validateRecordedShortcut("ctrl+shift+d")).toMatchObject({
    kind: "ok",
    keystroke: "mod+shift+d",
  });

  // Conflict detection and replacement
  expect(setShortcutKey("dualPane", "mod+t")).toEqual({ ok: false, conflictId: "newTab" });
  expect(shortcutKey("dualPane")).toBe("alt+shift+p");
  expect(setShortcutKey("dualPane", "mod+t", { replaceConflict: true })).toEqual({ ok: true });
  expect(shortcutKey("dualPane")).toBe("mod+t");
  expect(shortcutKey("newTab")).toBe(null);
  expect(shortcutLabel("newTab")).toBe(undefined);

  resetAllShortcuts();
  expect(shortcutKey("dualPane")).toBe("alt+shift+p");
  expect(shortcutKey("newTab")).toBe("mod+t");
});

async function openShortcutSettings(app: Awaited<ReturnType<typeof open>>) {
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-view");
  await app.press("id:settings-nav-shortcuts");
  await app.waitFor("id:settings-shortcuts-section");
}

test("Windows shortcut settings load saved keys, filter actions and reset live bindings", async () => {
  const key = "explorer.shortcuts.v1";
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    storage: { [key]: JSON.stringify({ dualPane: "alt+shift+d" }) },
  });
  await app.waitFor("App.tsx");
  await app.keyboard.press("alt+shift+d");
  await app.waitFor("id:pane-right");
  await app.keyboard.press("alt+shift+d");
  await app.waitFor("id:pane-right", { state: "gone" });

  await openShortcutSettings(app);
  await app.waitFor("id:shortcuts-group-navigation");
  await app.waitFor("id:shortcuts-group-files");
  await app.waitFor("id:shortcuts-group-workspace");
  await app.waitFor("id:shortcut-row-fullDiskSearch");
  expect(app.shows("id:shortcut-row-quickLauncher")).toBe(false);
  await app.waitFor("id:shortcuts-builtin-group");

  // Inline filter narrows to Dual Pane
  await app.type("id:shortcuts-filter-input", "Dual Pane");
  await app.waitFor("id:shortcut-row-dualPane");
  expect(app.shows("id:shortcut-row-newTab")).toBe(false);
  await app.press("label:Clear shortcut filter");
  await app.waitFor("id:shortcut-row-newTab");

  await app.waitFor("Alt+Shift+D");
  await app.press("id:shortcuts-reset-all-btn");
  await app.waitFor("Alt+Shift+P");
  await app.waitUntil(() => app.storage()[key] === "{}");
  await app.press("label:Close Settings tab");
  await app.waitFor("id:settings-view", { state: "gone" });
  await app.keyboard.press("alt+shift+d");
  expect(app.shows("id:pane-right")).toBe(false);
  await app.keyboard.press("alt+shift+p");
  await app.waitFor("id:pane-right");
});

test("Settings Shortcuts section records custom keybindings, resolves conflicts and rebinds live keys", async () => {
  // Only recording needs raw view key events. Use DESKTOP once the pinned
  // NSH includes longbridge/nsh#7692 (missing from 0.11.1).
  const app = await open(APP_ENTRY, DESKTOP);
  await app.waitFor("App.tsx");
  await openShortcutSettings(app);

  // Start recording Dual Pane shortcut and cancel with Escape
  await app.press("id:shortcut-edit-dualPane");
  await app.waitFor("id:shortcuts-recording-banner");
  await app.waitFor("id:shortcut-capture-dualPane");
  await app.wait(40);
  await app.keyboard.press("a");
  await app.waitFor("id:shortcut-error-dualPane");
  await app.keyboard.press("escape");
  await app.waitFor("id:shortcuts-recording-banner", { state: "gone" });

  // Native ShortcutInput normally clears on either key. Both remain assignable here.
  for (const key of ["delete", "backspace"]) {
    await app.press("id:shortcut-edit-dualPane");
    await app.waitFor("id:shortcut-capture-dualPane");
    await app.wait(40);
    await app.keyboard.press(key);
    await app.waitFor("id:shortcut-edit-dualPane");
    if (key === "delete") {
      await app.waitFor("id:shortcut-conflict-dualPane");
      await app.press("id:shortcut-conflict-cancel-dualPane");
    } else {
      await app.waitFor("Backspace");
    }
  }

  // Record a conflicting shortcut (Ctrl+T, owned by New Tab) -> inline conflict bar appears -> Replace
  await app.press("id:shortcut-edit-dualPane");
  await app.waitFor("id:shortcut-capture-dualPane");
  await app.wait(40);
  await app.keyboard.press("mod+t");
  await app.waitFor("id:shortcut-conflict-dualPane");
  await app.press("id:shortcut-conflict-replace-dualPane");
  await app.waitFor("id:shortcut-conflict-dualPane", { state: "gone" });
  await app.waitFor("Unbound");

  // Rebind Dual Pane to a fresh keybinding (Alt+Shift+D)
  await app.press("id:shortcut-edit-dualPane");
  await app.waitFor("id:shortcut-capture-dualPane");
  await app.wait(40);
  await app.keyboard.press("alt+shift+d");
  await app.waitFor("id:shortcuts-recording-banner", { state: "gone" });
  await app.waitFor("Alt+Shift+D");

  // Close Settings and verify the new live shortcut Alt+Shift+D toggles Dual Pane while old Alt+Shift+P does not
  await app.press("label:Close Settings tab");
  await app.waitFor("id:settings-view", { state: "gone" });
  await app.keyboard.press("alt+shift+p");
  await app.wait(120);
  expect(app.shows("id:pane-right")).toBe(false);
  await app.keyboard.press("alt+shift+d");
  await app.waitFor("id:pane-right");
  await app.keyboard.press("alt+shift+d");
  await app.waitFor("id:pane-right", { state: "gone" });

  await app.waitUntil(() => {
    const saved = JSON.parse(app.storage()["explorer.shortcuts.v1"] ?? "{}");
    return saved.dualPane === "alt+shift+d" && saved.newTab === null;
  });
});

test("detects login auto-start CLI flags and shows autostartOpenWindow switch only when launchAtLogin is enabled", async () => {
  expect(isAutostartLaunchArgs([])).toBe(false);
  expect(isAutostartLaunchArgs(["C:\\Projects"])).toBe(false);
  expect(isAutostartLaunchArgs(["--autostart"])).toBe(true);
  expect(isAutostartLaunchArgs(["/AUTOSTART"])).toBe(true);
  expect(isAutostartLaunchArgs(['"--autostart"'])).toBe(true);

  let loginEnabled = false;
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    modules: {
      "nsh/desktop": {
        "Application.launchAtLogin": () => loginEnabled,
        "Application.setLaunchAtLogin": (next: boolean) => {
          loginEnabled = next;
        },
      },
    },
  });
  await app.waitFor("App.tsx");

  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-view");
  await app.waitFor("id:launch-at-login-switch");
  expect(app.accessibility("id:launch-at-login-switch")?.checked).toBe("false");
  expect(app.shows("id:autostart-open-window-switch")).toBe(false);

  // Turning Launch at Windows login ON reveals the sub-option, defaulting to off (silent in tray)
  await app.press("id:launch-at-login-switch");
  await app.waitFor("id:autostart-open-window-switch");
  expect(app.accessibility("id:autostart-open-window-switch")?.checked).toBe("false");

  await app.press("id:autostart-open-window-switch");
  expect(app.accessibility("id:autostart-open-window-switch")?.checked).toBe("true");

  await app.press("id:autostart-open-window-switch");
  expect(app.accessibility("id:autostart-open-window-switch")?.checked).toBe("false");

  // Turning Launch at Windows login OFF hides the sub-option again
  await app.press("id:launch-at-login-switch");
  await app.waitFor("id:autostart-open-window-switch", { state: "gone" });
});

const taskbarHint = "On this PC, the File Explorer taskbar icon still opens File Explorer. You can unpin it and pin VeloFiles instead.";

test("Direct Launch explains the taskbar icon only while folder integration is active", async () => {
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    colorScheme: "dark",
    modules: {
      "os-shell": {
        "OsShell.shellIntegrationStatus": {
          available: true,
          exePath: "C:\\Program Files\\VeloFiles\\VeloFiles.exe",
          defaultFolderHandler: true,
          winEHandler: false,
          directLaunchActive: true,
        },
        "OsShell.setDefaultFolderHandler": false,
        "OsShell.syncWindowsLaunchAtLogin": "absent",
      },
    },
  });
  await app.waitFor("id:onboarding-modal");
  await app.press("id:onboarding-step-tab-browsing");
  await app.waitFor(taskbarHint);
  expect(app.accessibility("id:onboarding-win-e-switch")?.checked).toBe("false");
  await app.press("id:onboarding-default-folder-switch");
  await app.waitFor(taskbarHint, { state: "gone" });
  await app.waitFor("Open VeloFiles with Win+E");
});

test("Direct Launch explains Win+E in Settings without hiding shortcut errors", async () => {
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    modules: {
      "os-shell": {
        "OsShell.shellIntegrationStatus": {
          available: true,
          exePath: "C:\\Program Files\\VeloFiles\\VeloFiles.exe",
          defaultFolderHandler: false,
          winEHandler: true,
          directLaunchActive: true,
        },
        "OsShell.setWinEHandler": false,
        "OsShell.syncWindowsLaunchAtLogin": "absent",
      },
    },
  });
  await app.waitFor("id:onboarding-modal");
  await app.press("id:onboarding-skip-btn");
  await app.press("label:Settings");
  await app.waitFor("id:startup-settings-group");
  await app.waitFor(taskbarHint);
  await app.waitFor("Setting saved, but Win+E is unavailable. Turn this option off and back on to retry.");
  const shortcut = "label:Open VeloFiles with Win+E";
  expect(app.accessibility(shortcut)?.checked).toBe("true");
  await app.press(shortcut);
  await app.waitFor(taskbarHint, { state: "gone" });
  expect(app.accessibility(shortcut)?.checked).toBe("false");
});

test("Win+E restores the saved preference, reports a refused listener and lets the user switch it off", async () => {
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    modules: {
      "os-shell": {
        "OsShell.shellIntegrationStatus": {
          available: true,
          exePath: "C:\\Program Files\\VeloFiles\\VeloFiles.exe",
          defaultFolderHandler: false,
          winEHandler: true,
          directLaunchActive: false,
        },
        // The actual native listener refuses to install in a test host.
        // Stub the registration change so no real Shell settings are touched.
        "OsShell.setWinEHandler": false,
        "OsShell.syncWindowsLaunchAtLogin": "absent",
      },
    },
  });
  await app.waitFor("id:onboarding-modal");
  await app.press("id:onboarding-step-tab-browsing");
  const warning = "Setting saved, but Win+E is unavailable. Turn this option off and back on to retry.";
  await app.waitFor(warning);
  expect(app.texts()).not.toContain(taskbarHint);
  expect(app.accessibility("id:onboarding-win-e-switch")?.checked).toBe("true");
  await app.press("id:onboarding-win-e-switch");
  await app.waitFor(warning, { state: "gone" });
  expect(app.accessibility("id:onboarding-win-e-switch")?.checked).toBe("false");
  await app.press("id:onboarding-skip-btn");
  await app.press("label:Settings");
  await app.waitFor("id:startup-settings-group");
  expect(app.accessibility("label:Also open VeloFiles for Win+E and File Explorer icon")?.checked).toBe("false");
});

test("starts silently in system tray on --autostart by default and wakes main window on Windows relaunch", async () => {
  const quitModes: string[] = [];
  const traySnapshots: Array<unknown> = [];

  const app = await open("./fixtures/relaunch.tsx", {
    ...DESKTOP,
    host: {},
    modules: {
      "os-shell": {
        "OsShell.launchArgs": ["--autostart"],
      },
      "nsh/desktop": {
        "Application.setQuitMode": (mode: string) => {
          quitModes.push(mode);
        },
        "Tray.set": (opts: unknown) => {
          traySnapshots.push(opts);
        },
      },
    },
  });

  // Give async preference hydration time to settle: app must stay alive in tray with no window open.
  await app.wait(80);
  expect(app.quit()).toBe(false);
  expect(app.windowIds()).toEqual([]);
  expect(app.shows("id:explorer-window-main")).toBe(false);
  expect(quitModes[quitModes.length - 1]).toBe("explicit");
  expect(traySnapshots[traySnapshots.length - 1]).not.toBeNull();

  await app.reopen();
  expect(app.windowIds()).toEqual([]);
  await relaunchOnWindows(app, ["--autostart"]);
  expect(app.windowIds()).toEqual([]);

  // A bare relaunch wakes the main Explorer window and exits temporary silent-tray mode
  // when minimizeToTray is disabled.
  await relaunchOnWindows(app);
  await app.waitFor("id:explorer-window-main");
  expect(app.windowIds()).toEqual(["main"]);
  expect(quitModes[quitModes.length - 1]).toBe("platform");
  expect(traySnapshots[traySnapshots.length - 1]).toBeNull();
});

test("keeps tray active after waking from silent --autostart when minimizeToTray is enabled", async () => {
  const quitModes: string[] = [];
  const traySnapshots: Array<unknown> = [];

  const app = await open("./fixtures/relaunch.tsx", {
    ...DESKTOP,
    host: {},
    storage: {
      "explorer.prefs.v1": JSON.stringify({
        autostartOpenWindow: false,
        minimizeToTray: true,
      }),
    },
    modules: {
      "os-shell": {
        "OsShell.launchArgs": ["--autostart"],
      },
      "nsh/desktop": {
        "Application.setQuitMode": (mode: string) => {
          quitModes.push(mode);
        },
        "Tray.set": (opts: unknown) => {
          traySnapshots.push(opts);
        },
      },
    },
  });

  await app.wait(80);
  expect(app.windowIds()).toEqual([]);
  expect(quitModes[quitModes.length - 1]).toBe("explicit");
  expect(traySnapshots[traySnapshots.length - 1]).not.toBeNull();

  await relaunchOnWindows(app);
  await app.waitFor("id:explorer-window-main");
  expect(app.windowIds()).toEqual(["main"]);
  expect(quitModes[quitModes.length - 1]).toBe("explicit");
  expect(traySnapshots[traySnapshots.length - 1]).not.toBeNull();
});

test("automatically opens main window on --autostart when autostartOpenWindow is enabled", async () => {
  const quitModes: string[] = [];

  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    storage: {
      "explorer.prefs.v1": JSON.stringify({
        autostartOpenWindow: true,
        minimizeToTray: false,
      }),
    },
    modules: {
      "os-shell": {
        "OsShell.launchArgs": ["--autostart"],
      },
      "nsh/desktop": {
        "Application.setQuitMode": (mode: string) => {
          quitModes.push(mode);
        },
      },
    },
  });

  await app.waitFor("id:explorer-window-main");
  expect(app.windowIds()).toEqual(["main"]);
  expect(quitModes[quitModes.length - 1]).toBe("platform");
});

test("derives WCAG-adapted light and dark accent tokens for Follow system accent color", () => {
  expect(isAccentColor("system")).toBe(true);
  expect(isAccentColor("blue")).toBe(true);
  expect(isAccentColor("invalid")).toBe(false);

  expect(normalizeHexColor("#0078D4")).toBe("#0078d4");
  expect(normalizeHexColor(" #abc ")).toBe("#aabbcc");
  expect(normalizeHexColor("not-a-color")).toBeNull();
  expect(normalizeHexColor(null)).toBeNull();

  // Bright yellow should darken for light surfaces and stay high-contrast on dark surfaces
  const yellow = deriveAccentPaletteFromHex("#ffb900");
  expect(yellow.swatchLight).not.toBe("#ffb900");
  expect(yellow.light["primary-foreground"]).toBe("#ffffff");
  expect(yellow.dark["primary-foreground"]).toBe("#000000");

  // Deep Windows purple should keep deep tone in light mode and lighten cleanly in dark mode
  const purple = deriveAccentPaletteFromHex("#881798");
  expect(purple.swatchLight).toBe("#881798");
  expect(purple.swatchDark).not.toBe("#881798");
  expect(purple.light["primary-foreground"]).toBe("#ffffff");
  expect(purple.dark["primary-foreground"]).toBe("#000000");

  // buildExplorerTheme applies derived system color when available, and falls back to Blue when null
  const customTheme = buildExplorerTheme("system", "system", "bundled", "#107c10");
  expect(customTheme.cssVars?.light?.primary).toBe("#107c10");
  expect(customTheme.cssVars?.dark?.primary).not.toBe(ACCENT_PRESETS[0].dark.primary);

  const fallbackTheme = buildExplorerTheme("system", "system", "bundled", null);
  expect(fallbackTheme.cssVars?.light?.primary).toBe(ACCENT_PRESETS[0].light.primary);
  expect(fallbackTheme.cssVars?.dark?.primary).toBe(ACCENT_PRESETS[0].dark.primary);

  // Custom hex accent + ColorStyle modes (Vibrant, Ambient, Soft, Monochrome)
  const vibrantCustom = buildExplorerTheme("dark", "custom", "bundled", null, "#0d9488", "vibrant");
  const ambientCustom = buildExplorerTheme("dark", "custom", "bundled", null, "#0d9488", "ambient");
  const softCustom = buildExplorerTheme("dark", "custom", "bundled", null, "#0d9488", "soft");
  const monoCustom = buildExplorerTheme("dark", "custom", "bundled", null, "#0d9488", "monochrome");

  expect(vibrantCustom.cssVars?.light?.primary).toBe("#0d9488");
  expect(vibrantCustom.cssVars?.dark?.background).toBe("#1c1c1c");
  // Ambient tints neutral surfaces with the active accent color
  expect(ambientCustom.cssVars?.light?.background).not.toBe(vibrantCustom.cssVars?.light?.background);
  expect(ambientCustom.cssVars?.dark?.background).not.toBe(vibrantCustom.cssVars?.dark?.background);
  expect(ambientCustom.cssVars?.dark?.sidebar).not.toBe(vibrantCustom.cssVars?.dark?.sidebar);
  // Soft desaturates primary and gently softens surfaces
  expect(softCustom.cssVars?.light?.primary).not.toBe(vibrantCustom.cssVars?.light?.primary);
  expect(softCustom.cssVars?.dark?.background).not.toBe(vibrantCustom.cssVars?.dark?.background);
  // Monochrome enforces pure grayscale highlights on neutral surfaces
  expect(monoCustom.cssVars?.light?.primary).toBe("#18181b");
  expect(monoCustom.cssVars?.dark?.primary).toBe("#f4f4f5");
  expect(monoCustom.cssVars?.dark?.background).toBe("#1c1c1c");
});

test("opens welcome onboarding guide on fresh packaged launch, steps through all 5 pages, persists completion, and reopens from About", async () => {
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    storage: { "explorer.shortcuts.v1": JSON.stringify({ dualPane: "alt+shift+d" }) },
    modules: {
      "os-shell": {
        "OsShell.shellIntegrationStatus": {
          available: true,
          exePath: "C:\\Program Files\\VeloFiles\\VeloFiles.exe",
          defaultFolderHandler: false,
          winEHandler: false,
        },
        "OsShell.syncWindowsLaunchAtLogin": "absent",
      },
    },
  });

  // Brand-new packaged install opens on the calm Welcome Intro page (Step 1)
  await app.waitFor("id:onboarding-modal");
  await app.waitFor("id:onboarding-step-welcome");
  expect(app.spanStyle("text:Welcome to VeloFiles").fontSize).toBe(20);
  expect(app.shows("text:Built-in Quick Look")).toBe(true);
  expect(app.shows("text:Add more formats and tools with plugins")).toBe(true);
  expect(app.shows("id:onboarding-back-btn")).toBe(false);

  // Step 2: Personalize Appearance (pick Dark theme & Green accent live)
  await app.press("id:onboarding-next-btn");
  await app.waitFor("id:onboarding-step-appearance");
  await app.press("id:onboarding-theme-dark");
  expect(app.accessibility("id:onboarding-theme-dark")?.selected).toBe(true);
  await app.press("id:onboarding-accent-green");
  expect(app.accessibility("id:onboarding-accent-green")?.selected).toBe(true);

  // Step 3: Browsing & Windows Integration
  await app.press("id:onboarding-next-btn");
  await app.waitFor("id:onboarding-step-browsing");
  await app.press("id:onboarding-view-grid");
  expect(app.accessibility("id:onboarding-view-grid")?.selected).toBe(true);
  await app.press("id:onboarding-loc-downloads");
  expect(app.accessibility("id:onboarding-loc-downloads")?.selected).toBe(true);

  // Back button returns cleanly to Appearance, then step tab jumps to Tools (Step 4)
  await app.press("id:onboarding-back-btn");
  await app.waitFor("id:onboarding-step-appearance");
  await app.press("id:onboarding-step-tab-tools");
  await app.waitFor("id:onboarding-step-tools");
  expect(app.shows("id:onboarding-quick-search-switch")).toBe(false);
  await app.waitFor("id:onboarding-plugin-guide");
  expect(app.shows("text:PSD & Camera RAW Preview")).toBe(true);
  expect(app.shows("text:File Preview Extensions")).toBe(true);

  // Step 4: Toggle DiskTree on
  expect(app.accessibility("id:onboarding-disktree-switch")?.checked).toBe("false");
  await app.press("id:onboarding-disktree-switch");
  expect(app.accessibility("id:onboarding-disktree-switch")?.checked).toBe("true");

  // Step 5: Shortcuts overview & Finish
  await app.press("id:onboarding-next-btn");
  await app.waitFor("id:onboarding-step-shortcuts");
  expect(app.shows("text:Alt+Shift+D")).toBe(true);
  expect(app.shows("text:Alt+Shift+P")).toBe(false);
  await app.waitFor("id:onboarding-finish-btn");
  expect(app.shows("id:onboarding-skip-btn")).toBe(false);

  await app.press("id:onboarding-finish-btn");
  await app.waitFor("id:onboarding-modal", { state: "gone" });

  // Reopen anytime from Settings -> About -> Welcome guide; resets to Step 1 (Welcome) and Skip closes
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-view");
  await app.press("id:settings-nav-about");
  await app.waitFor("id:about-onboarding-btn");
  await app.press("id:about-onboarding-btn");
  await app.waitFor("id:onboarding-modal");
  await app.waitFor("id:onboarding-step-welcome");
  await app.press("id:onboarding-skip-btn");
  await app.waitFor("id:onboarding-modal", { state: "gone" });
});

test("keeps onboarding navigation visible in a small window with large Chinese text", async () => {
  const app = await open(APP_ENTRY, {
    ...DESKTOP, width: 820, height: 520,
    storage: {
      "explorer.prefs.v1": JSON.stringify({ language: "zh-CN", fontSize: 18, onboardingCompleted: false }),
    },
  });
  await app.waitFor("text:欢迎使用 VeloFiles");
  expect(app.layout("id:onboarding-step-strip")!.y >= 0).toBe(true);
  const next = app.layout("id:onboarding-next-btn")!;
  expect(next.y + next.height <= 520).toBe(true);
  await app.scroll("id:onboarding-body", 1000);
  await app.press("id:onboarding-step-tab-shortcuts");
  await app.waitFor("id:onboarding-finish-btn");
  expect(app.layout("text:常用快捷键")!.clipped).toBe(false);
  const finish = app.layout("id:onboarding-finish-btn")!;
  expect(finish.y + finish.height <= 520).toBe(true);
  await app.press("id:onboarding-finish-btn");
  await app.waitFor("id:onboarding-modal", { state: "gone" });
});

test("does not auto-open onboarding for existing upgrading users on packaged launch", async () => {
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    storage: {
      "explorer.prefs.v1": JSON.stringify({
        theme: "dark",
      }),
    },
    modules: {
      "os-shell": {
        "OsShell.shellIntegrationStatus": {
          available: true,
          exePath: "C:\\Program Files\\VeloFiles\\VeloFiles.exe",
          defaultFolderHandler: false,
          winEHandler: false,
        },
      },
    },
  });

  await app.waitFor("App.tsx");
  await app.wait(80);
  expect(app.shows("id:onboarding-modal")).toBe(false);
});

test("exposes grouped update preferences in About, records last checked time, and respects showReleaseNotesAfterUpdate=false", async () => {
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    modules: {
      "nsh/updater": {
        shellInfo: { version: manifest.version, build: manifest.build, nshVersion: "0.12.0", packages: false },
        checkForUpdate: null,
        downloadUpdate: null,
        installOnQuit: null,
        installAndRestart: null,
      },
    },
    storage: {
      "explorer.prefs.v1": JSON.stringify({
        showReleaseNotesAfterUpdate: false,
      }),
      "explorer.updater.lastSeenVersion.v1": "0.7.0",
      "explorer.updater.pendingReleaseNotes.v1": JSON.stringify({
        version: manifest.version,
        date: "2027-01-01",
        notes: "### Added\n- **Post-Update Notes**: Should stay suppressed when toggle is off.",
        url: `https://github.com/shixiaozhong/VeloFiles/releases/tag/v${manifest.version}`,
        source: "post-update",
      }),
    },
  });

  await app.waitFor("App.tsx");
  await app.wait(100);
  // With showReleaseNotesAfterUpdate=false, upgrading shows a toast without opening the tab
  expect(app.shows("id:release-notes-view")).toBe(false);
  await app.waitFor(`Updated to VeloFiles v${manifest.version}`);

  // Open Settings -> About and verify the new Argus-style grouped update controls & removed env card
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-view");
  await app.press("id:settings-nav-about");
  await app.waitFor("id:about-updates-group");
  await app.waitFor("id:about-auto-check-switch");
  await app.waitFor("id:about-auto-download-switch");
  await app.waitFor("id:about-notify-update-switch");
  await app.waitFor("id:about-show-release-notes-switch");
  expect(app.accessibility("id:about-show-release-notes-switch")?.checked).toBe("false");
  expect(app.shows("text:Software & Environment")).toBe(false);

  // Manual check updates status and records last checked timestamp
  await app.press("id:about-check-updates-btn");
  await app.waitFor("id:about-last-checked-text");

  // Download route & acceleration proxy dropdowns are visible and interactive
  await app.waitFor("id:about-update-route-trigger");
  await app.waitFor("id:about-update-proxy-trigger");
  await app.press("id:about-update-proxy-trigger");
  await app.waitFor("gh-proxy.org");
  await app.press("Custom…");
  await app.waitFor("id:about-custom-proxy-input");
  await app.type("id:about-custom-proxy-input", "http://bad.example");
  await app.waitFor("Enter a valid HTTPS proxy URL (e.g. https://gh-proxy.com).");
  const savedProxy = () => JSON.parse(app.storage()["explorer.prefs.v1"] ?? "{}").updateCustomProxyUrl;
  expect(savedProxy()).not.toBe("http://bad.example");
  await app.clear("id:about-custom-proxy-input");
  await app.type("id:about-custom-proxy-input", "https://proxy.example/ ");
  await app.submit("id:about-custom-proxy-input");
  await app.waitUntil(() => savedProxy() === "https://proxy.example/");
});

test("About keeps update descriptions readable when the controls no longer fit beside them", async () => {
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    width: 952,
    locale: "zh-CN",
    storage: { "explorer.prefs.v1": JSON.stringify({ sidebarWidth: 340, designTheme: "heroui" }) },
  });
  await app.waitFor("App.tsx");
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-nav-about");
  await app.press("id:settings-nav-about");
  await app.waitFor("id:about-update-route-trigger");
  const rows = [
    ["更新后显示更新内容", "about-changelog-btn"],
    ["下载线路", "about-update-route-trigger"],
    ["加速代理", "about-update-proxy-trigger"],
  ];
  // With a wide sidebar these give the settings group 322, 760 and 190 points.
  for (const width of [952, 1400, 820]) {
    await app.setViewport(width, 800);
    const group = app.layout("id:about-updates-group")!;
    for (const [title, control] of rows) {
      const label = app.layout("text:" + title)!;
      const field = app.layout("id:" + control)!;
      expect(field.x).toBeGreaterThan(group.x);
      expect(field.x + field.width).toBeLessThan(group.x + group.width);
      if (width === 1400) {
        expect(field.x).toBeGreaterThan(label.x + label.width);
      } else {
        expect(label.width).toBeGreaterThan(group.width * 0.6);
        expect(field.y).toBeGreaterThan(label.y + label.height);
      }
    }
  }
  await app.scroll("id:settings-scroll-canvas", 5000);
  await app.press("id:about-update-route-trigger");
  await app.press("仅 GitHub");
  await app.waitFor("id:about-update-proxy-trigger", { state: "gone" });
});

test("restores Settings scroll on tab return and resets it on section change", async () => {
  const app = await open(APP_ENTRY, { ...DESKTOP, height: 540 });
  await app.waitFor("App.tsx");
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-nav-appearance");
  await app.press("id:settings-nav-appearance");
  await app.waitFor("id:language-selector");
  const column = "id:settings-content-column";
  const top = app.layout(column)!.y;
  await app.wheel("id:settings-scroll-canvas", { y: 300 });
  await app.waitUntil(() => app.layout(column)!.y < top - 100);
  const saved = app.layout(column)!.y;
  await app.press("label:New tab");
  await app.waitFor("Recent locations");
  await app.keyboard.press("mod+w");
  await app.waitFor("id:language-selector");
  await app.waitUntil(() => Math.abs(app.layout(column)!.y - saved) <= 1);
  await app.press("id:settings-nav-files");
  await app.waitUntil(() => app.layout(column)!.y === top);
  await app.wheel("id:settings-scroll-canvas", { y: 200 });
  await app.waitUntil(() => app.layout(column)!.y < top);
  await app.type("id:settings-search-input", "hidden");
  await app.waitUntil(() => app.layout(column)!.y === top);
});

test("centers Settings content column on wide windows and keeps search docked in the left rail", async () => {
  const findNodeByTestId = (
    nodes: ReturnType<Awaited<ReturnType<typeof open>>["layoutTree"]>,
    id: string,
  ): ReturnType<Awaited<ReturnType<typeof open>>["layoutTree"]>[number] | null => {
    for (const node of nodes) {
      if (node.testID === id) return node;
      const found = findNodeByTestId(node.children, id);
      if (found) return found;
    }
    return null;
  };

  const app = await open(APP_ENTRY, { ...DESKTOP, width: 1680, height: 900 });
  await app.waitFor("App.tsx");

  await app.press("label:Settings");
  await app.waitFor("id:settings-view");
  await app.waitFor("id:settings-content-column");

  const wideTree = app.layoutTree();
  const rail = findNodeByTestId(wideTree, "settings-nav-rail");
  const search = findNodeByTestId(wideTree, "settings-search-input");
  const canvas = findNodeByTestId(wideTree, "settings-scroll-canvas");
  const column = findNodeByTestId(wideTree, "settings-content-column");

  expect(rail).not.toBeNull();
  expect(search).not.toBeNull();
  expect(canvas).not.toBeNull();
  expect(column).not.toBeNull();

  // Search box lives inside the left settings rail rather than stranded at the far-right window edge
  expect(search!.frame.x).toBeGreaterThanOrEqual(rail!.frame.x);
  expect(search!.frame.x + search!.frame.width).toBeLessThanOrEqual(rail!.frame.x + rail!.frame.width + 1);

  // Content column is capped for comfortable reading and horizontally centered inside the wide canvas
  expect(column!.frame.width).toBeLessThanOrEqual(761);
  expect(column!.frame.width).toBeGreaterThanOrEqual(700);
  const leftMargin = column!.frame.x - canvas!.frame.x;
  const rightMargin = canvas!.frame.x + canvas!.frame.width - (column!.frame.x + column!.frame.width);
  expect(leftMargin).toBeGreaterThan(80);
  expect(Math.abs(leftMargin - rightMargin)).toBeLessThanOrEqual(2);

  // Narrow viewport: column shrinks cleanly inside the canvas without overflowing horizontally
  await app.setViewport(900, 620);
  const footer = app.layout("id:sidebar-settings")!;
  const category = app.layout("id:settings-nav-general")!;
  const window = app.layout("id:explorer-window-main")!;
  expect(footer.height).toBe(category.height);
  expect(footer.y + footer.height).toBeLessThan(window.y + window.height);

  const narrowTree = app.layoutTree();
  const narrowCanvas = findNodeByTestId(narrowTree, "settings-scroll-canvas");
  const narrowColumn = findNodeByTestId(narrowTree, "settings-content-column");
  expect(narrowCanvas).not.toBeNull();
  expect(narrowColumn).not.toBeNull();
  expect(narrowColumn!.frame.x).toBeGreaterThanOrEqual(narrowCanvas!.frame.x);
  expect(narrowColumn!.frame.x + narrowColumn!.frame.width).toBeLessThanOrEqual(
    narrowCanvas!.frame.x + narrowCanvas!.frame.width + 1,
  );
});

test("shares a window-sized tint across the sidebar, address bar and settings", async () => {
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    storage: {
      "explorer.prefs.v1": JSON.stringify({
        designTheme: "material", theme: "light", windowBackdrop: "window", language: "en",
      }),
    },
  });
  await app.waitFor("App.tsx");
  const tint = "id:explorer-surface-tint";
  const checkTint = async () => {
    await app.waitFor(tint);
    const window = app.layout("id:explorer-window-main")!;
    const layer = app.layout(tint)!;
    expect(layer.width).toBe(window.width);
    expect(layer.height).toBe(window.height);
  };
  await checkTint();
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-view");
  await app.press("id:settings-nav-appearance");
  await app.press("label:Solid window material");
  await app.waitFor(tint, { state: "gone" });
  for (const material of ["Acrylic", "Mica Alt", "Mica"]) {
    await app.press("label:" + material + " window material");
    await checkTint();
  }
});

test("stages window backdrop transitions so surface turns opaque before DWM disables Mica", async () => {
  const waitMs = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  // Ensure steady translucent Mica Alt starting state
  setWindowBackdrop("sidebar");
  await waitMs(120);
  expect(windowBackdrop()).toBe("sidebar");
  expect(nativeWindowBackdrop()).toBe("sidebar");
  expect(surfaceBackdropTranslucent()).toBe(true);

  // Switching to Solid ("none"): UI immediately marks Solid & opaque while DWM backdrop stays on
  setWindowBackdrop("none");
  expect(windowBackdrop()).toBe("none");
  expect(surfaceBackdropTranslucent()).toBe(false);
  expect(nativeWindowBackdrop()).toBe("sidebar");

  // After staging settles, native DWM backdrop disables cleanly
  await waitMs(120);
  expect(nativeWindowBackdrop()).toBe("none");
  expect(surfaceBackdropTranslucent()).toBe(false);

  // Switching back to Mica ("window"): DWM enables first behind the opaque surface
  setWindowBackdrop("window");
  expect(windowBackdrop()).toBe("window");
  expect(nativeWindowBackdrop()).toBe("window");
  expect(surfaceBackdropTranslucent()).toBe(false);

  // After staging settles, translucent shell surfaces reveal Mica
  await waitMs(120);
  expect(nativeWindowBackdrop()).toBe("window");
  expect(surfaceBackdropTranslucent()).toBe(true);

  // Rapid toggle Mica -> Solid -> Mica Alt cancels the pending DWM disable immediately
  setWindowBackdrop("none");
  expect(surfaceBackdropTranslucent()).toBe(false);
  expect(nativeWindowBackdrop()).toBe("window");
  setWindowBackdrop("sidebar");
  expect(windowBackdrop()).toBe("sidebar");
  expect(nativeWindowBackdrop()).toBe("sidebar");
  expect(surfaceBackdropTranslucent()).toBe(true);

  // Restore default "window"
  setWindowBackdrop("window");
});

test("terminal file picker accepts a pasted executable path and filters other files", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "picker-terminal-" + Date.now());
  try {
    const exe = FileSystem.createFile(root, "Terminal.EXE");
    FileSystem.createFile(root, "notes.txt");
    const app = await open(APP_ENTRY, DESKTOP);
    await app.waitFor("App.tsx");
    await app.press("label:Settings");
    await app.waitFor("id:terminal-app-trigger");
    await app.press("id:terminal-app-trigger");
    await app.waitFor("Custom executable…");
    await app.press("label:Custom executable…");
    await app.waitFor("id:terminal-custom-browse-btn");
    await app.press("id:terminal-custom-browse-btn");
    await enterPickerPath(app, '"' + exe + '"');
    await app.waitFor("id:file-picker-entry-Terminal.EXE");
    expect(app.shows("id:file-picker-entry-notes.txt")).toBe(false);
    expect(app.value("id:file-picker-name")).toBe("Terminal.EXE");
    expect(app.value("id:file-picker-path")).toBe(root);
    await app.press("id:file-picker-type");
    await app.waitFor("label:Executable files (*.exe)");
    await app.press("label:All files (*.*)");
    await app.waitFor("id:file-picker-entry-notes.txt");
    await app.press("id:file-picker-confirm");
    await app.waitFor("id:terminal-custom-row", { state: "gone" });
    await app.waitUntil(() => JSON.parse(app.storage()["explorer.prefs.v1"] ?? "{}").terminalCustomPath === exe);
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("scans installed terminals, switches default terminal in Settings, and persists custom executable path", async () => {
  const detected = await OsShell.detectedTerminalsAsync();
  expect(detected.length).toBeGreaterThan(0);
  for (const item of detected) {
    expect(item.iconUri ?? "").toContain("data:image/png;base64,");
  }

  const app = await open(APP_ENTRY, DESKTOP);
  await app.waitFor("App.tsx");

  await app.press("label:Settings");
  await app.waitFor("id:settings-view");
  await app.waitFor("id:terminal-settings-group");
  await app.waitFor("id:terminal-app-trigger");
  await app.waitFor("System default");

  // Open dropdown and select a detected terminal (e.g. Command Prompt (CMD) or the first detected one)
  const target = detected.find((d) => d.id === "cmd") ?? detected[0];
  await app.press("id:terminal-app-trigger");
  await app.waitFor(target.name);
  await app.press(`label:${target.name}`);
  await app.waitUntil(() => {
    const raw = app.storage()["explorer.prefs.v1"];
    return typeof raw === "string" && JSON.parse(raw).terminalApp === target.id;
  });

  // Switch to Custom executable, enter a custom .exe path, then collapse the editor
  await app.press("id:terminal-app-trigger");
  await app.waitFor("Custom executable…");
  await app.press("label:Custom executable…");
  await app.waitFor("id:terminal-custom-row");
  await app.waitFor("id:terminal-custom-browse-btn");
  await app.type("id:terminal-custom-path-input", "C:\\Program");
  await app.type("id:terminal-custom-path-input", " ");
  expect(app.value("id:terminal-custom-path-input")).toBe("C:\\Program ");
  await app.type("id:terminal-custom-path-input", "Files\\WezTerm\\wezterm-gui.exe");
  expect(JSON.parse(app.storage()["explorer.prefs.v1"] ?? "{}").terminalCustomPath ?? "").toBe("");
  await app.waitFor("Custom (wezterm-gui.exe)");
  await app.press("id:terminal-custom-done-btn");
  await app.waitFor("id:terminal-custom-row", { state: "gone" });
  await app.waitUntil(() => {
    const raw = app.storage()["explorer.prefs.v1"];
    if (typeof raw !== "string") return false;
    const parsed = JSON.parse(raw);
    return (
      parsed.terminalApp === "custom" &&
      parsed.terminalCustomPath === "C:\\Program Files\\WezTerm\\wezterm-gui.exe"
    );
  });

  // Reopen the custom editor from the dropdown's "Change custom executable…" item
  await app.press("id:terminal-app-trigger");
  await app.waitFor("Change custom executable…");
  await app.press("label:Change custom executable…");
  await app.waitFor("id:terminal-custom-row");
  await app.press("id:terminal-custom-done-btn");
  await app.waitFor("id:terminal-custom-row", { state: "gone" });

  // Search for "terminal" across settings sections and verify the Terminal group matches
  await app.press("id:settings-nav-appearance");
  await app.type("id:settings-search-input", "terminal");
  await app.waitFor("id:terminal-settings-group");
  await app.press("label:Clear setting search");

  // Restore back to System default
  await app.press("id:settings-nav-general");
  await app.press("id:terminal-app-trigger");
  await app.press("label:System default");
  await app.waitUntil(() => {
    const raw = app.storage()["explorer.prefs.v1"];
    return typeof raw === "string" && JSON.parse(raw).terminalApp === "system";
  });
});

test("switches design without losing appearance or file manager state", async () => {
  const app = await open(APP_ENTRY, DESKTOP);
  await app.waitFor("App.tsx");
  await app.press("label:Settings");
  await app.press("id:settings-nav-appearance");
  await app.waitFor("id:design-theme-winui");
  await app.waitFor("id:design-theme-native", { state: "gone" });
  expect(DESIGNS).toEqual(["winui", "material", "heroui", "shadcn", "apple", "classic"]);
  expect(app.accessibility("id:design-theme-winui")?.selected).toBe(true);
  await app.press("label:Dark Gray theme");
  await app.press("label:Purple accent");
  for (const id of ["classic", "apple", "material", "shadcn", "heroui", "winui"]) {
    await app.press("id:design-theme-" + id);
    await app.waitUntil(() => {
      const stored = app.storage()["explorer.prefs.v1"];
      return typeof stored === "string" && JSON.parse(stored).designTheme === id;
    });
    expect(app.accessibility("id:design-theme-" + id)?.selected).toBe(true);
    expect(app.accessibility("label:Dark Gray theme")?.selected).toBe(true);
    expect(app.accessibility("label:Purple accent")?.selected).toBe(true);
    // Switching a button recipe must not import a preset's default touch height.
    expect(app.layout("label:Dark Gray theme")!.height).toBe(32);
    expect(app.layout("id:accent-option-theme")!.height).toBe(32);
    expect(app.layout("id:color-style-dropdown")!.height).toBe(32);
    expect(app.layout("id:accent-option-system")!.height).toBe(36);
    expect(app.layout("id:sidebar-settings")!.height).toBe(32);
    const body = app.spanStyle("text:Home");
    expect(body.fontSize).toBe(13);
    expect(body.letterSpacing).toBe(id === "material" ? 0.25 : 0);
    const page = app.spanStyle("id:settings-content-column >> text:Appearance");
    expect(page.fontWeight).toBe(id === "material" ? 400 : 600);
    const control = app.spanStyle("text:System default");
    expect(control.fontSize).toBe(13);
    expect(control.fontWeight).toBe(id === "winui" || id === "apple" ? 400 : 500);
    expect(Math.abs(control.letterSpacing - (id === "material" ? 0.1 : 0))).toBeLessThan(0.01);
  }
  await app.press("id:accent-option-theme");
  await app.waitUntil(() => {
    const stored = app.storage()["explorer.prefs.v1"];
    return typeof stored === "string" && JSON.parse(stored).accentColor === "theme";
  });
});

test("rejects invalid design names", () => {
  expect(isDesignTheme("toString")).toBe(false);
  expect(isDesignTheme("native")).toBe(false);
  expect(isDesignTheme(null)).toBe(false);
});

test("Classic enlarges the desktop slider thumb and preserves touch sizing", () => {
  const theme = resolveDesignTheme("classic", "system", "theme", "bundled", null, "#0067c0", "vibrant");
  const { thumb } = theme.spec.controls.slider;
  expect(thumb.size).toEqual({ pointer: 18, touch: 20 });
  expect(thumb.dragging).toEqual({ pointer: 20, touch: 32 });
});

test("shadcn keeps a neutral slider thumb edge with a custom accent", () => {
  const theme = resolveDesignTheme("shadcn", "system", "custom", "bundled", null, "#0067c0", "vibrant");
  expect(theme.spec.controls.slider.thumb.edge).toBe("border");
});

test("HeroUI keeps a thin slider rail and a neutral thumb edge with a custom accent", () => {
  const theme = resolveDesignTheme("heroui", "system", "custom", "bundled", null, "#0067c0", "vibrant");
  const { slider } = theme.spec.controls;
  expect(slider.height).toEqual({ pointer: 6, touch: 8 });
  expect(slider.band).toEqual({ pointer: 28, touch: 32 });
  expect(slider.thumb.edge).toBe("border");
});

for (const id of DESIGNS) {
  test(id + " keeps classic palettes and explorer roles across color styles", () => {
    for (const style of ["vibrant", "soft", "ambient", "monochrome"] as const) {
      const result = resolveDesignTheme(id, "dark-gray", "custom", "system", null, "#0d9488", style);
      const original = buildExplorerTheme("dark-gray", "custom", "system", null, "#0d9488", style);
      expect(result.id).toBe(id);
      const typography = result.theme.cssVars.theme;
      const sizes = { caption: 11, detail: 12, body: 13, label: 13, title: 14, headline: 18, display: 20 };
      for (const [role, size] of Object.entries(sizes)) {
        expect(typography[`text-${role}`]).toBe(`${size}px`);
      }
      for (const scheme of ["light", "dark"] as const) {
        const tokens = result.theme.cssVars[scheme];
        const previous = original.cssVars[scheme];
        for (const role of ["folder", "archive", "code", "git-clean", "git-conflict", "official"]) {
          expect(tokens[role]).toBe(previous[role]);
        }
        if (id === "classic") {
          for (const [key, value] of Object.entries(previous)) expect(tokens[key]).toBe(value);
        } else {
          expect(tokens["sidebar-primary"]).toBe(tokens.primary);
        }
      }
    }
  });
}

test("restores VeloFiles Classic and falls back to WinUI for an unknown design", async () => {
  for (const designTheme of ["classic", "native", "unknown"]) {
    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      storage: {
        "explorer.prefs.v1": JSON.stringify({ designTheme, theme: "dark", accentColor: "blue" }),
      },
    });
    await app.waitFor("App.tsx");
    await app.keyboard.press("mod+,");
    await app.waitFor("id:settings-view");
    await app.press("id:settings-nav-appearance");
    const id = designTheme === "classic" ? "classic" : "winui";
    await app.waitFor("id:design-theme-" + id);
    expect(app.accessibility("id:design-theme-" + id)?.selected).toBe(true);
    expect(app.accessibility("label:Dark theme")?.selected).toBe(true);
    expect(app.accessibility("label:Blue accent")?.selected).toBe(true);
  }
});

test("preserves compact file rows, toolbar targets and selection across design switches", async () => {
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    storage: {
      "explorer.prefs.v1": JSON.stringify({ compactView: true, language: "en" }),
    },
  });
  const file = "label:App.tsx";
  await app.waitFor(file);
  await app.press(file);
  const height = (selector: string) => app.layout(selector)!.height;
  const row = height(file);
  const tabs = height("id:top-tab-bar");
  const favorites = height("id:sidebar-favorites-tab-btn");
  const shelf = height("id:statusbar-shelf-btn");
  expect(row).toBe(24);
  for (const id of DESIGNS) {
    await app.keyboard.press("mod+,");
    await app.waitFor("id:settings-view");
    await app.press("id:settings-nav-appearance");
    await app.waitFor("id:design-theme-" + id);
    await app.press("id:design-theme-" + id);
    expect(app.accessibility("id:design-theme-" + id)?.selected).toBe(true);
    await app.keyboard.press("mod+w");
    await app.waitFor(file);
    expect(height(file)).toBe(row);
    expect(height("id:top-tab-bar")).toBe(tabs);
    expect(height("id:sidebar-favorites-tab-btn")).toBe(favorites);
    expect(height("id:statusbar-shelf-btn")).toBe(shelf);
    expect(app.accessibility(file)?.selected).toBe(true);
  }
});
