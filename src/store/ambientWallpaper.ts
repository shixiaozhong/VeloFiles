// Reactive store for the optional `official.ambient-wallpaper` plugin.
// Zero work, zero timers, and zero wallpaper layers run when the plugin is not installed or disabled.
import { batch, effect, signal } from "nsh";
import { FileSystem } from "explorer-fs";
import { pathToFileUrl } from "../format";
import { surfaceBackdropTranslucent } from "./prefs";
import {
  getSavedPluginSettingValue,
  isAmbientWallpaperPluginEnabled,
  OFFICIAL_AMBIENT_WALLPAPER_PLUGIN_ID,
  setPluginSettingValue,
} from "./plugins";

export type AmbientWallpaperSourceMode = "image" | "folder";
export type AmbientWallpaperFit = "cover" | "contain" | "fill";

export const DEFAULT_WALLPAPER_IMAGE_OPACITY = 32;
export const DEFAULT_WALLPAPER_IMAGE_BLUR = 0;
export const DEFAULT_WALLPAPER_IMAGE_FIT: AmbientWallpaperFit = "cover";
export const DEFAULT_WALLPAPER_SURFACE_OPACITY = 18;
export const DEFAULT_WALLPAPER_ROTATE_MINUTES = 15;
export const WALLPAPER_ROTATE_INTERVAL_OPTIONS: readonly number[] = [5, 15, 30, 60] as const;

const WALLPAPER_IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "bmp", "gif", "avif"]);

const _folderImages = signal<string[]>([]);
const _folderActivePath = signal<string>("");
let _lastScannedFolder = "";
let _folderScanSeq = 0;
let _rotationTimer: ReturnType<typeof setInterval> | null = null;

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function readSetting(key: string): string | number | boolean | undefined {
  return getSavedPluginSettingValue(OFFICIAL_AMBIENT_WALLPAPER_PLUGIN_ID, key);
}

/** True when `official.ambient-wallpaper` is installed and enabled. */
export function wallpaperPluginActive(): boolean {
  return isAmbientWallpaperPluginEnabled();
}

export function wallpaperSourceMode(): AmbientWallpaperSourceMode {
  return readSetting("sourceMode") === "folder" ? "folder" : "image";
}

export function wallpaperImagePath(): string {
  const val = readSetting("imagePath");
  return typeof val === "string" ? val.trim() : "";
}

export function wallpaperFolderPath(): string {
  const val = readSetting("folderPath");
  return typeof val === "string" ? val.trim() : "";
}

export function wallpaperImageOpacity(): number {
  const val = readSetting("imageOpacity");
  return typeof val === "number" ? clampNumber(val, 0, 100) : DEFAULT_WALLPAPER_IMAGE_OPACITY;
}

export function wallpaperImageBlur(): number {
  const val = readSetting("imageBlur");
  return typeof val === "number" ? clampNumber(val, 0, 24) : DEFAULT_WALLPAPER_IMAGE_BLUR;
}

export function wallpaperImageFit(): AmbientWallpaperFit {
  const val = readSetting("imageFit");
  return val === "contain" || val === "fill" || val === "cover"
    ? val
    : DEFAULT_WALLPAPER_IMAGE_FIT;
}

export function wallpaperSurfaceOpacity(): number {
  const val = readSetting("surfaceOpacity");
  return typeof val === "number" ? clampNumber(val, 0, 100) : DEFAULT_WALLPAPER_SURFACE_OPACITY;
}

export function wallpaperAutoRotate(): boolean {
  return readSetting("autoRotate") === true;
}

export function wallpaperRotateMinutes(): number {
  const val = readSetting("rotateMinutes");
  return typeof val === "number" && WALLPAPER_ROTATE_INTERVAL_OPTIONS.includes(val)
    ? val
    : DEFAULT_WALLPAPER_ROTATE_MINUTES;
}

export function wallpaperFolderImagesCount(): number {
  return _folderImages().length;
}

export function wallpaperActiveImagePath(): string {
  if (!wallpaperPluginActive()) return "";
  if (wallpaperSourceMode() === "folder") {
    return _folderActivePath().trim();
  }
  return wallpaperImagePath();
}

export function wallpaperActiveImageUri(): string | null {
  const p = wallpaperActiveImagePath();
  if (!p) return null;
  return pathToFileUrl(p);
}

/** True when a valid custom wallpaper image is actively rendered behind the window. */
export function wallpaperHasImage(): boolean {
  return wallpaperActiveImageUri() !== null;
}

/**
 * True when outer window chrome (TitleBar, AddressBar, Sidebar, StatusBar) should render
 * transparently — either because DWM Mica/Acrylic is active OR a custom wallpaper image is shown.
 */
export function chromeTranslucent(): boolean {
  return surfaceBackdropTranslucent() || wallpaperHasImage();
}

async function scanWallpaperFolder(dir: string): Promise<string[]> {
  const trimmed = dir.trim();
  if (!trimmed) return [];
  try {
    const listing = await FileSystem.listDir(trimmed, false);
    return listing.entries
      .filter((e) => !e.isDir && WALLPAPER_IMAGE_EXTS.has((e.extension || "").toLowerCase()))
      .map((e) => e.path);
  } catch {
    return [];
  }
}

function pickRandomFrom(list: string[], exclude?: string): string {
  if (list.length === 0) return "";
  if (list.length === 1) return list[0];
  const candidates = exclude ? list.filter((p) => p !== exclude) : list;
  const pool = candidates.length > 0 ? candidates : list;
  return pool[Math.floor(Math.random() * pool.length)];
}

export async function rescanWallpaperFolder(force = false): Promise<number> {
  const dir = wallpaperFolderPath();
  if (!dir) {
    _lastScannedFolder = "";
    _folderScanSeq++;
    batch(() => {
      _folderImages.set([]);
      _folderActivePath.set("");
    });
    return 0;
  }
  if (!force && dir === _lastScannedFolder && _folderImages().length > 0) {
    return _folderImages().length;
  }
  const seq = ++_folderScanSeq;
  _lastScannedFolder = dir;
  const found = await scanWallpaperFolder(dir);
  if (seq !== _folderScanSeq || wallpaperFolderPath() !== dir) {
    return _folderImages().length;
  }
  const current = _folderActivePath();
  const nextActive = found.includes(current) ? current : pickRandomFrom(found);
  batch(() => {
    _folderImages.set(found);
    _folderActivePath.set(nextActive);
  });
  return found.length;
}

export function nextRandomWallpaperImage(): string {
  const dir = wallpaperFolderPath();
  if (!dir) return "";
  const list = _folderImages();
  if (list.length === 0) {
    void rescanWallpaperFolder(true);
    return "";
  }
  const next = pickRandomFrom(list, _folderActivePath());
  _folderActivePath.set(next);
  return next;
}

export function setWallpaperSourceMode(mode: AmbientWallpaperSourceMode) {
  setPluginSettingValue(OFFICIAL_AMBIENT_WALLPAPER_PLUGIN_ID, "sourceMode", mode);
  if (mode === "folder") {
    void rescanWallpaperFolder(true);
  }
}

export function setWallpaperImagePath(path: string) {
  const trimmed = path.trim();
  batch(() => {
    setPluginSettingValue(OFFICIAL_AMBIENT_WALLPAPER_PLUGIN_ID, "imagePath", trimmed);
    if (trimmed) {
      setPluginSettingValue(OFFICIAL_AMBIENT_WALLPAPER_PLUGIN_ID, "sourceMode", "image");
    }
  });
}

export function setWallpaperFolderPath(folderPath: string) {
  const trimmed = folderPath.trim();
  batch(() => {
    setPluginSettingValue(OFFICIAL_AMBIENT_WALLPAPER_PLUGIN_ID, "folderPath", trimmed);
    if (trimmed) {
      setPluginSettingValue(OFFICIAL_AMBIENT_WALLPAPER_PLUGIN_ID, "sourceMode", "folder");
    }
  });
  void rescanWallpaperFolder(true);
}

export function setWallpaperImageOpacity(val: number, persist = true) {
  setPluginSettingValue(
    OFFICIAL_AMBIENT_WALLPAPER_PLUGIN_ID,
    "imageOpacity",
    clampNumber(val, 0, 100),
    { persist },
  );
}

export function setWallpaperImageBlur(val: number, persist = true) {
  setPluginSettingValue(
    OFFICIAL_AMBIENT_WALLPAPER_PLUGIN_ID,
    "imageBlur",
    clampNumber(val, 0, 24),
    { persist },
  );
}

export function setWallpaperImageFit(fit: AmbientWallpaperFit) {
  setPluginSettingValue(OFFICIAL_AMBIENT_WALLPAPER_PLUGIN_ID, "imageFit", fit);
}

export function setWallpaperSurfaceOpacity(val: number, persist = true) {
  setPluginSettingValue(
    OFFICIAL_AMBIENT_WALLPAPER_PLUGIN_ID,
    "surfaceOpacity",
    clampNumber(val, 0, 100),
    { persist },
  );
}

export function setWallpaperAutoRotate(enabled: boolean) {
  setPluginSettingValue(OFFICIAL_AMBIENT_WALLPAPER_PLUGIN_ID, "autoRotate", enabled);
}

export function setWallpaperRotateMinutes(minutes: number) {
  const safe = WALLPAPER_ROTATE_INTERVAL_OPTIONS.includes(minutes)
    ? minutes
    : DEFAULT_WALLPAPER_ROTATE_MINUTES;
  setPluginSettingValue(OFFICIAL_AMBIENT_WALLPAPER_PLUGIN_ID, "rotateMinutes", safe);
}

export function clearWallpaperImage() {
  if (wallpaperSourceMode() === "folder") {
    setPluginSettingValue(OFFICIAL_AMBIENT_WALLPAPER_PLUGIN_ID, "folderPath", "");
    _lastScannedFolder = "";
    batch(() => {
      _folderImages.set([]);
      _folderActivePath.set("");
    });
  } else {
    setPluginSettingValue(OFFICIAL_AMBIENT_WALLPAPER_PLUGIN_ID, "imagePath", "");
  }
}

export function resetWallpaperDefaults() {
  batch(() => {
    setPluginSettingValue(
      OFFICIAL_AMBIENT_WALLPAPER_PLUGIN_ID,
      "imageOpacity",
      DEFAULT_WALLPAPER_IMAGE_OPACITY,
      { persist: false },
    );
    setPluginSettingValue(
      OFFICIAL_AMBIENT_WALLPAPER_PLUGIN_ID,
      "imageBlur",
      DEFAULT_WALLPAPER_IMAGE_BLUR,
      { persist: false },
    );
    setPluginSettingValue(
      OFFICIAL_AMBIENT_WALLPAPER_PLUGIN_ID,
      "imageFit",
      DEFAULT_WALLPAPER_IMAGE_FIT,
      { persist: false },
    );
    setPluginSettingValue(
      OFFICIAL_AMBIENT_WALLPAPER_PLUGIN_ID,
      "surfaceOpacity",
      DEFAULT_WALLPAPER_SURFACE_OPACITY,
      { persist: false },
    );
    setPluginSettingValue(OFFICIAL_AMBIENT_WALLPAPER_PLUGIN_ID, "autoRotate", false, {
      persist: false,
    });
    setPluginSettingValue(
      OFFICIAL_AMBIENT_WALLPAPER_PLUGIN_ID,
      "rotateMinutes",
      DEFAULT_WALLPAPER_ROTATE_MINUTES,
      { persist: true },
    );
  });
}

function stopRotationTimer() {
  if (_rotationTimer !== null) {
    clearInterval(_rotationTimer);
    _rotationTimer = null;
  }
}

export function cleanupAmbientWallpaperTimers() {
  stopRotationTimer();
}

// Keep folder image list & auto-rotation timer strictly synced with plugin lifecycle.
effect(() => {
  const active = wallpaperPluginActive();
  const mode = wallpaperSourceMode();
  const dir = wallpaperFolderPath();
  const auto = wallpaperAutoRotate();
  const mins = wallpaperRotateMinutes();

  stopRotationTimer();

  if (!active || mode !== "folder" || !dir) {
    if (!active || mode !== "folder") {
      _lastScannedFolder = "";
      if (_folderImages().length > 0 || _folderActivePath()) {
        batch(() => {
          _folderImages.set([]);
          _folderActivePath.set("");
        });
      }
    }
    return;
  }

  if (dir !== _lastScannedFolder || _folderImages().length === 0) {
    void rescanWallpaperFolder(false);
  }
  if (auto && _folderImages().length > 1) {
    _rotationTimer = setInterval(() => {
      if (wallpaperPluginActive() && wallpaperSourceMode() === "folder") {
        nextRandomWallpaperImage();
      }
    }, mins * 60 * 1000);
  }
});
