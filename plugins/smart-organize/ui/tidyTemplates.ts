import type { FileEntry, FileKind } from "../../../sdk/types";
import { t } from "./i18n";
import type { TidyAction, TidyRule } from "./tidyRules";
const TEMP_DOWNLOAD_EXTS = new Set<string>([
  "crdownload",
  "part",
  "tmp",
  "download",
  "!qb",
  "opdownload",
  "partial",
  "aria2",
]);

const CATEGORY_FOLDER_NAME: Record<FileKind, string> = {
  folder: "Folders",
  image: "Images",
  code: "Code",
  document: "Documents",
  archive: "Archives",
  audio: "Audio",
  video: "Videos",
  executable: "Installers",
  file: "Other",
};

export function sanitizeSegment(raw: string): string {
  return raw
    .replace(/[<>:"|?*]/g, "_")
    .replace(/[\r\n\t]/g, " ")
    .trim()
    .replace(/[. ]+$/, "");
}

function splitFileStemAndExt(entry: FileEntry): { stem: string; ext: string } {
  if (entry.isDir) return { stem: entry.name, ext: "" };
  const idx = entry.name.lastIndexOf(".");
  if (idx <= 0) return { stem: entry.name, ext: "" };
  return {
    stem: entry.name.slice(0, idx),
    ext: entry.name.slice(idx + 1).toLowerCase(),
  };
}

function expandTemplateTokens(template: string, entry: FileEntry, now: Date): string {
  const nowYear = String(now.getFullYear());
  const nowMonth = String(now.getMonth() + 1).padStart(2, "0");
  const nowDay = String(now.getDate()).padStart(2, "0");
  const date = entry.modifiedMs > 0 ? new Date(entry.modifiedMs) : now;
  const year = String(date.getFullYear());
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const { stem, ext } = splitFileStemAndExt(entry);
  const category = CATEGORY_FOLDER_NAME[entry.kind] ?? "Other";

  // Substitute once so dollar sequences and token-like text in a file
  // name remain literal, even when another token follows it.
  const values: Record<string, string> = {
    nowyear: nowYear, nowmonth: nowMonth, nowday: nowDay, year, month, day,
    category, ext: ext || "no-ext", name: stem, filename: entry.name,
  };
  return template.replace(/\{(nowYear|nowMonth|nowDay|year|month|day|category|ext|name|filename)\}/gi,
    (_, token: string) => values[token.toLowerCase()]);
}

export function isAbsoluteWindowsPath(p: string): boolean {
  return /^[a-z]:[\\/]/i.test(p) || /^\\\\(?![.?]\\)[^\\/:?*]+\\[^\\/:?*]+(?:\\|$)/.test(p.replace(/\//g, "\\"));
}

export function joinPath(base: string, rel: string): string {
  const cleanBase = base.replace(/\//g, "\\").replace(/\\+$/, "");
  const cleanRel = rel.replace(/\//g, "\\").replace(/^\\+/, "");
  if (!cleanRel) return cleanBase;
  return `${cleanBase}\\${cleanRel}`;
}

export class InvalidTidyDestination extends Error {
  constructor() {
    super(t("tidyRules.errors.destRequired"));
  }
}

export function resolveTidyDestDir(template: string, entry: FileEntry, baseDir: string, now = new Date()): string {
  const expanded = expandTemplateTokens(template.trim(), entry, now);
  const normalized = expanded.replace(/\//g, "\\");
  const absolute = isAbsoluteWindowsPath(normalized);
  if (!absolute && /^(?:\\|[a-z]:)/i.test(normalized)) throw new InvalidTidyDestination();
  const unc = normalized.startsWith("\\\\");
  const parts = normalized.slice(unc ? 2 : absolute ? 3 : 0).split("\\");
  if (parts.some((part) => /^\.{1,2}$/.test(part.trim()))) throw new InvalidTidyDestination();
  const clean = parts.map(sanitizeSegment).filter(Boolean);
  if (unc) {
    if (clean[0] !== parts[0] || clean[1] !== parts[1]) throw new InvalidTidyDestination();
    return "\\\\" + clean.join("\\");
  }
  if (absolute) return normalized.slice(0, 3) + clean.join("\\");
  if (!clean.length) throw new InvalidTidyDestination();
  return joinPath(baseDir, clean.join("\\"));
}

export function resolveTidyRenameTarget(nameTemplate: string, entry: FileEntry, now = new Date()): string {
  const rawTemplate = nameTemplate.trim();
  if (!rawTemplate) return entry.name;
  const { stem, ext } = splitFileStemAndExt(entry);

  // Idempotency guard: if the template wraps `{name}` with a fixed prefix/suffix
  // (e.g. `{year}-{month}_{name}` or `done_{name}`) and the file already matches it,
  // skip re-applying so repeated or auto-watch runs never stack prefixes endlessly.
  const nameTokenMatches = rawTemplate.match(/\{name\}/gi);
  if (nameTokenMatches && nameTokenMatches.length === 1) {
    const tokenIdx = rawTemplate.toLowerCase().indexOf("{name}");
    const rawPrefix = rawTemplate.slice(0, tokenIdx);
    // Compare against the stem, which excludes the final extension.
    const rawSuffix = rawTemplate.slice(tokenIdx + "{name}".length).replace(/\.\{ext\}$/i, "");
    const resolvedPrefix = sanitizeSegment(
      expandTemplateTokens(rawPrefix, entry, now).replace(/[\\/]/g, "_"),
    );
    const resolvedSuffix = sanitizeSegment(
      expandTemplateTokens(rawSuffix, entry, now).replace(/[\\/]/g, "_"),
    );
    const lowerStem = stem.toLowerCase();
    const hasPrefix = !resolvedPrefix || lowerStem.startsWith(resolvedPrefix.toLowerCase());
    const hasSuffix = !resolvedSuffix || lowerStem.endsWith(resolvedSuffix.toLowerCase());
    if ((resolvedPrefix || resolvedSuffix) && hasPrefix && hasSuffix) {
      return entry.name;
    }
  }

  const hasExtToken = /\{ext\}|\{filename\}/i.test(rawTemplate);
  const expanded = expandTemplateTokens(rawTemplate, entry, now);
  let clean = sanitizeSegment(expanded.replace(/[\\/]/g, "_"));
  if (!clean) return entry.name;
  if (!entry.isDir && ext && !hasExtToken && !clean.toLowerCase().endsWith(`.${ext}`)) {
    clean = `${clean}.${ext}`;
  }
  return clean;
}

export function isTempDownloadEntry(entry: FileEntry): boolean {
  if (entry.isDir) return false;
  if (TEMP_DOWNLOAD_EXTS.has(entry.extension.toLowerCase())) return true;
  const lower = entry.name.toLowerCase();
  return lower.endsWith(".crdownload") || lower.endsWith(".!qb") || lower.endsWith(".part");
}

export function tidyRuleDisplayName(rule: TidyRule): string {
  return rule.presetNameKey ? t(rule.presetNameKey) : rule.name;
}

export function getTidyRuleActions(rule: Pick<TidyRule, "action" | "actions">): TidyAction[] {
  if (rule.actions && rule.actions.length > 0) return rule.actions;
  return [rule.action];
}
