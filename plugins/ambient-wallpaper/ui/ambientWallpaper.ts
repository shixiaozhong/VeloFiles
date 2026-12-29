import { extension } from "./plugin";
import { isAmbientWallpaperPluginEnabled } from "./provider";
// Reactive store for the optional `official.ambient-wallpaper` plugin.
// Zero work, zero timers, and zero wallpaper layers run when the plugin is not installed or disabled.
import { batch, signal } from "nsh";

export type AmbientWallpaperSourceMode = "image" | "folder";
export type AmbientWallpaperFit = "cover" | "contain" | "fill";

export const DEFAULT_WALLPAPER_IMAGE_OPACITY = 32;
export const DEFAULT_WALLPAPER_IMAGE_BLUR = 0;
export const DEFAULT_WALLPAPER_IMAGE_FIT: AmbientWallpaperFit = "cover";
export const DEFAULT_WALLPAPER_SURFACE_OPACITY = 18;
export const DEFAULT_WALLPAPER_ROTATE_MINUTES = 15;
export const WALLPAPER_ROTATE_INTERVAL_OPTIONS: readonly number[] = [5, 15, 30, 60] as const;

export const WALLPAPER_IMAGE_EXTS: ReadonlySet<string> = new Set(["png", "jpg", "jpeg", "webp", "bmp", "gif", "avif"]);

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
  return extension.api.settings.saved(key);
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
  return extension.api.format.fileUrl(p);
}

/** True when a valid custom wallpaper image is actively rendered behind the window. */
export function wallpaperHasImage(): boolean {
  return wallpaperActiveImageUri() !== null;
}

async function scanWallpaperFolder(dir: string): Promise<string[]> {
  const trimmed = dir.trim();
  if (!trimmed) return [];
  try {
    const listing = await extension.api.fs.readDirectory(trimmed, false);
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
  if (!force && dir === _lastScannedFolder) {
    return _folderImages().length;
  }
  const seq = ++_folderScanSeq;
  _lastScannedFolder = dir;
  const found = await scanWallpaperFolder(dir);
  if (seq !== _folderScanSeq || wallpaperFolderPath() !== dir) {
    return _folderImages().length;
  }
  if (found.length === 0 && _folderImages().length === 0 && _folderActivePath() === "") {
    return 0;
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
  extension.api.settings.set("sourceMode", mode);
  if (mode === "folder") {
    void rescanWallpaperFolder(true);
  }
}

export function setWallpaperImagePath(path: string) {
  const trimmed = path.trim();
  batch(() => {
    extension.api.settings.set("imagePath", trimmed);
    if (trimmed) {
      extension.api.settings.set("sourceMode", "image");
    }
  });
}

export function setWallpaperFolderPath(folderPath: string) {
  const trimmed = folderPath.trim();
  batch(() => {
    extension.api.settings.set("folderPath", trimmed);
    if (trimmed) {
      extension.api.settings.set("sourceMode", "folder");
    }
  });
  void rescanWallpaperFolder(true);
}

export function setWallpaperImageOpacity(val: number, persist = true) {
  extension.api.settings.set("imageOpacity",
    clampNumber(val, 0, 100),
    { persist },
  );
}

export function setWallpaperImageBlur(val: number, persist = true) {
  extension.api.settings.set("imageBlur",
    clampNumber(val, 0, 24),
    { persist },
  );
}

export function setWallpaperImageFit(fit: AmbientWallpaperFit) {
  extension.api.settings.set("imageFit", fit);
}

export function setWallpaperSurfaceOpacity(val: number, persist = true) {
  extension.api.settings.set("surfaceOpacity",
    clampNumber(val, 0, 100),
    { persist },
  );
}

export function setWallpaperAutoRotate(enabled: boolean) {
  extension.api.settings.set("autoRotate", enabled);
}

export function setWallpaperRotateMinutes(minutes: number) {
  const safe = WALLPAPER_ROTATE_INTERVAL_OPTIONS.includes(minutes)
    ? minutes
    : DEFAULT_WALLPAPER_ROTATE_MINUTES;
  extension.api.settings.set("rotateMinutes", safe);
}

export function clearWallpaperImage() {
  if (wallpaperSourceMode() === "folder") {
    extension.api.settings.set("folderPath", "");
    _lastScannedFolder = "";
    batch(() => {
      _folderImages.set([]);
      _folderActivePath.set("");
    });
  } else {
    extension.api.settings.set("imagePath", "");
  }
}

export function resetWallpaperDefaults() {
  batch(() => {
    extension.api.settings.set("imageOpacity",
      DEFAULT_WALLPAPER_IMAGE_OPACITY,
      { persist: false },
    );
    extension.api.settings.set("imageBlur",
      DEFAULT_WALLPAPER_IMAGE_BLUR,
      { persist: false },
    );
    extension.api.settings.set("imageFit",
      DEFAULT_WALLPAPER_IMAGE_FIT,
      { persist: false },
    );
    extension.api.settings.set("surfaceOpacity",
      DEFAULT_WALLPAPER_SURFACE_OPACITY,
      { persist: false },
    );
    extension.api.settings.set("autoRotate", false, {
      persist: false,
    });
    extension.api.settings.set("rotateMinutes",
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
  _folderScanSeq++;
  _lastScannedFolder = "";
  _folderImages.set([]);
  _folderActivePath.set("");
}

// Keep folder image list & auto-rotation timer strictly synced with plugin lifecycle.
export function syncWallpaper(background = false) {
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

  if (dir !== _lastScannedFolder) {
    void rescanWallpaperFolder(false);
  }
  if (!background && auto && _folderImages().length > 1) {
    _rotationTimer = setInterval(() => {
      if (wallpaperPluginActive() && wallpaperSourceMode() === "folder") {
        nextRandomWallpaperImage();
      }
    }, mins * 60 * 1000);
  }
}
