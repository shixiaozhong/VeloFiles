import type { FileEntry } from "explorer-fs";
import { t } from "./i18n";

export type BatchRenameMode = "replace" | "affix" | "number" | "case";
export type CaseTransform = "keep" | "lower" | "upper" | "title" | "kebab" | "snake";
export type BatchRenameStatus = "unchanged" | "ready" | "conflict" | "invalid";

export interface BatchRenameOptions {
  mode: BatchRenameMode;
  find: string;
  replace: string;
  caseSensitive: boolean;
  includeExtension: boolean;
  prefix: string;
  suffix: string;
  baseName: string;
  startNumber: number;
  padDigits: number;
  numberPosition: "suffix" | "prefix";
  separator: string;
  caseTransform: CaseTransform;
  newExtension: string;
}

export interface BatchRenamePreviewItem {
  entry: FileEntry;
  originalName: string;
  nextName: string;
  status: BatchRenameStatus;
  reason?: string;
}

export interface BatchRenamePlan {
  items: BatchRenamePreviewItem[];
  changedCount: number;
  errorCount: number;
}

export const DEFAULT_BATCH_RENAME_OPTIONS: BatchRenameOptions = {
  mode: "replace",
  find: "",
  replace: "",
  caseSensitive: false,
  includeExtension: false,
  prefix: "",
  suffix: "",
  baseName: "",
  startNumber: 1,
  padDigits: 2,
  numberPosition: "suffix",
  separator: "_",
  caseTransform: "lower",
  newExtension: "",
};

/** Splits `name` into stem and dotted extension (treating dotfiles & folders as extensionless). */
export function splitEntryName(name: string, isDir: boolean): { stem: string; ext: string } {
  if (isDir) return { stem: name, ext: "" };
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return { stem: name, ext: "" };
  return { stem: name.slice(0, dot), ext: name.slice(dot) };
}

/** Transforms a filename stem according to the chosen casing style. */
export function applyCaseTransform(text: string, mode: CaseTransform): string {
  switch (mode) {
    case "keep":
      return text;
    case "lower":
      return text.toLowerCase();
    case "upper":
      return text.toUpperCase();
    case "title":
      return text.replace(/(^|[\s_-]+)([^\s_-])/g, (_, sep: string, ch: string) => `${sep}${ch.toUpperCase()}`);
    case "kebab":
    case "snake": {
      const joiner = mode === "kebab" ? "-" : "_";
      const tokens = text
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .split(/[\s_-]+/)
        .filter(Boolean)
        .map((t) => t.toLowerCase());
      return tokens.length > 0 ? tokens.join(joiner) : text.toLowerCase();
    }
  }
}

/** Checks Windows filename validity, returning an error reason or `null` if valid. */
export function validateWindowsFileName(name: string): string | null {
  if (!name) return t("batchRename.errEmpty");
  if (name === "." || name === "..") return t("batchRename.errInvalid");
  if (/[ .]$/.test(name)) return t("batchRename.errTrailing");
  if (/[\\/:*?"<>|\x00]/.test(name)) return t("batchRename.errInvalidChars");
  return null;
}

function replaceLiteral(
  source: string,
  find: string,
  replace: string,
  caseSensitive: boolean,
): string {
  if (!find) return source;
  if (caseSensitive) {
    return source.split(find).join(replace);
  }
  const haystackLower = source.toLowerCase();
  const needleLower = find.toLowerCase();
  let out = "";
  let pos = 0;
  while (pos < source.length) {
    const idx = haystackLower.indexOf(needleLower, pos);
    if (idx === -1) {
      out += source.slice(pos);
      break;
    }
    out += source.slice(pos, idx) + replace;
    pos = idx + find.length;
  }
  return out;
}

/** Computes target names and per-item collision/validity status for a batch rename operation. */
export function computeBatchRenamePlan(
  entries: FileEntry[],
  options: BatchRenameOptions,
  siblingNames?: readonly string[],
): BatchRenamePlan {
  const padWidth = Math.max(1, Math.min(6, Math.floor(options.padDigits || 1)));
  const baseStart = Math.max(0, Math.floor(Number.isFinite(options.startNumber) ? options.startNumber : 0));

  const rawTargets = entries.map((entry, idx) => {
    const { stem, ext } = splitEntryName(entry.name, entry.isDir);
    switch (options.mode) {
      case "replace": {
        if (!options.find) return entry.name;
        if (options.includeExtension || entry.isDir) {
          return replaceLiteral(entry.name, options.find, options.replace, options.caseSensitive);
        }
        return `${replaceLiteral(stem, options.find, options.replace, options.caseSensitive)}${ext}`;
      }
      case "affix":
        return `${options.prefix}${stem}${options.suffix}${ext}`;
      case "number": {
        const numStr = String(baseStart + idx).padStart(padWidth, "0");
        const core = options.baseName.length > 0 ? options.baseName : stem;
        const sep = options.separator;
        return options.numberPosition === "prefix"
          ? `${numStr}${sep}${core}${ext}`
          : `${core}${sep}${numStr}${ext}`;
      }
      case "case": {
        const nextStem = applyCaseTransform(stem, options.caseTransform);
        const cleanExt = options.newExtension.trim().replace(/^\.+/, "");
        const nextExt = !entry.isDir && cleanExt.length > 0 ? `.${cleanExt}` : ext;
        return `${nextStem}${nextExt}`;
      }
    }
  });

  const batchOriginalKeys = new Set(entries.map((e) => e.name.toLowerCase()));
  const externalKeys = new Set(
    (siblingNames ?? [])
      .map((n) => n.toLowerCase())
      .filter((k) => !batchOriginalKeys.has(k)),
  );

  const targetCounts = new Map<string, number>();
  for (const name of rawTargets) {
    const key = name.toLowerCase();
    targetCounts.set(key, (targetCounts.get(key) ?? 0) + 1);
  }

  let changedCount = 0;
  let errorCount = 0;

  const items: BatchRenamePreviewItem[] = entries.map((entry, idx) => {
    const originalName = entry.name;
    const nextName = rawTargets[idx];
    const invalidReason = validateWindowsFileName(nextName);
    if (invalidReason) {
      errorCount += 1;
      return { entry, originalName, nextName, status: "invalid", reason: invalidReason };
    }
    const key = nextName.toLowerCase();
    if ((targetCounts.get(key) ?? 0) > 1) {
      errorCount += 1;
      return {
        entry,
        originalName,
        nextName,
        status: "conflict",
        reason: t("batchRename.errDuplicateBatch"),
      };
    }
    if (externalKeys.has(key)) {
      errorCount += 1;
      return {
        entry,
        originalName,
        nextName,
        status: "conflict",
        reason: t("batchRename.errAlreadyExists"),
      };
    }
    if (nextName === originalName) {
      return { entry, originalName, nextName, status: "unchanged" };
    }
    changedCount += 1;
    return { entry, originalName, nextName, status: "ready" };
  });

  return { items, changedCount, errorCount };
}
