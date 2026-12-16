// Centralized i18n helpers built on NSH's reactive `nsh/i18n` engine (`locales/en.json`, `locales/zh.json`).
import { locale } from "nsh";
import { setLocale, t } from "nsh/i18n";
import type { AccentColor } from "./ui";

export { locale, setLocale, t };

export type LanguagePreference = "system" | "en" | "zh-CN";

export function isLanguagePreference(value: unknown): value is LanguagePreference {
  return value === "system" || value === "en" || value === "zh-CN";
}

export function applyLanguagePreference(pref: LanguagePreference) {
  if (pref === "system") {
    setLocale(null);
  } else {
    setLocale(pref);
  }
}

/** Localizes built-in system Quick Access folder names while preserving custom pinned folder names. */
export function localizedQuickAccessLabel(id: string | undefined, fallback: string): string {
  switch (id) {
    case "home":
      return t("quickAccess.home");
    case "desktop":
      return t("quickAccess.desktop");
    case "downloads":
      return t("quickAccess.downloads");
    case "documents":
      return t("quickAccess.documents");
    case "pictures":
      return t("quickAccess.pictures");
    case "music":
      return t("quickAccess.music");
    case "videos":
      return t("quickAccess.videos");
    default:
      return fallback;
  }
}

/** Localizes default unnamed Windows drive labels (`Local Disk (C:)`) while preserving custom volume names. */
export function localizedDriveLabel(label: string): string {
  const m = /^Local Disk \(([A-Z]:)\)$/i.exec(label.trim());
  if (m) {
    return `${t("common.localDisk")} (${m[1].toUpperCase()})`;
  }
  return label;
}

/** Localizes a built-in colored tag label by its stable color ID. */
export function localizedTagLabel(id: string): string {
  switch (id) {
    case "red":
      return t("tags.red");
    case "orange":
      return t("tags.orange");
    case "yellow":
      return t("tags.yellow");
    case "green":
      return t("tags.green");
    case "blue":
      return t("tags.blue");
    case "purple":
      return t("tags.purple");
    default:
      return id;
  }
}

/** Localizes an accent color preset label by its stable ID. */
export function localizedAccentLabel(id: AccentColor): string {
  switch (id) {
    case "system":
      return t("accents.system");
    case "blue":
      return t("accents.blue");
    case "purple":
      return t("accents.purple");
    case "green":
      return t("accents.green");
    case "orange":
      return t("accents.orange");
    case "rose":
      return t("accents.rose");
    case "slate":
      return t("accents.slate");
  }
}

/** Localizes a DiskTree file category name returned by Rust. */
export function localizedDiskCategoryLabel(category: string, fallback: string): string {
  switch (category.toLowerCase()) {
    case "media":
      return t("diskTree.catMedia");
    case "code":
      return t("diskTree.catCode");
    case "archive":
      return t("diskTree.catArchive");
    case "document":
      return t("diskTree.catDocument");
    case "app":
      return t("diskTree.catApp");
    case "other":
      return t("diskTree.catOther");
    default:
      return fallback;
  }
}

/** Localizes common native Rust filesystem/shell error messages while preserving OS details. */
export function localizeNativeError(raw: string): string {
  const msg = raw.trim();
  if (!msg) return msg;

  if (msg.startsWith("ARCHIVE_INVALID_PASSWORD:")) {
    return t("nativeErrors.archiveInvalidPassword");
  }
  if (msg.startsWith("ARCHIVE_PASSWORD_REQUIRED:")) {
    return t("nativeErrors.archivePasswordRequired");
  }
  if (msg === "Name cannot be empty.") return t("nativeErrors.nameEmpty");
  if (msg === "Invalid name.") return t("nativeErrors.invalidName");
  if (
    msg === "Name cannot contain path separators." ||
    msg === "Archive name cannot contain path separators."
  ) {
    return t("nativeErrors.pathSeparators");
  }
  if (msg === 'Name cannot contain invalid characters (\\ / : * ? " < > |).') {
    return t("nativeErrors.invalidChars");
  }
  if (msg === "Name cannot end with a space or period.") {
    return t("nativeErrors.trailingDotOrSpace");
  }
  if (msg === "Cannot rename a root directory.") {
    return t("nativeErrors.cannotRenameRoot");
  }

  let m: RegExpExecArray | null;
  if ((m = /^“(.+)” is a reserved device name\.$/.exec(msg))) {
    return t("nativeErrors.reservedDeviceName", { name: m[1] });
  }
  if ((m = /^“(.+)” already exists\.$/.exec(msg))) {
    return t("nativeErrors.alreadyExists", { name: m[1] });
  }
  if ((m = /^Destination “(.+)” already exists\.$/.exec(msg))) {
    return t("nativeErrors.destAlreadyExists", { name: m[1] });
  }
  if ((m = /^Could not rename:\s*(.+)$/.exec(msg))) {
    return t("nativeErrors.renameFailed", { error: m[1] });
  }
  if ((m = /^Could not create (?:folder|directory):\s*(.+)$/.exec(msg))) {
    return t("nativeErrors.createFolderFailed", { error: m[1] });
  }
  if ((m = /^Could not create file:\s*(.+)$/.exec(msg))) {
    return t("nativeErrors.createFileFailed", { error: m[1] });
  }
  if ((m = /^Could not delete “(.+)”:\s*(.+)$/.exec(msg))) {
    return t("nativeErrors.deleteFailedNamed", { name: m[1], error: m[2] });
  }
  if ((m = /^Could not move “(.+)”:\s*(.+)$/.exec(msg))) {
    return t("nativeErrors.moveFailedNamed", { name: m[1], error: m[2] });
  }
  if ((m = /^Could not read “(.+)”:\s*(.+)$/.exec(msg))) {
    return t("nativeErrors.readFailedNamed", { name: m[1], error: m[2] });
  }
  if ((m = /^Could not read file:\s*(.+)$/.exec(msg))) {
    return t("nativeErrors.readFailed", { error: m[1] });
  }
  if ((m = /^Could not write file:\s*(.+)$/.exec(msg))) {
    return t("nativeErrors.writeFailed", { error: m[1] });
  }
  if ((m = /^“(.+)” no longer exists\.$/.exec(msg))) {
    return t("nativeErrors.noLongerExists", { name: m[1] });
  }
  if ((m = /^“(.+)” does not exist\.$/.exec(msg))) {
    return t("nativeErrors.doesNotExist", { name: m[1] });
  }
  if ((m = /^Folder “(.+)” does not exist\.$/.exec(msg))) {
    return t("nativeErrors.folderNotExist", { name: m[1] });
  }
  if ((m = /^Destination folder “(.+)” does not exist\.$/.exec(msg))) {
    return t("nativeErrors.destFolderNotExist", { name: m[1] });
  }
  if ((m = /^Destination “(.+)” is not a directory\.$/.exec(msg))) {
    return t("nativeErrors.destNotDir", { name: m[1] });
  }
  if ((m = /^Image “(.+)” does not exist\.$/.exec(msg))) {
    return t("nativeErrors.imageNotExist", { name: m[1] });
  }

  return msg;
}
