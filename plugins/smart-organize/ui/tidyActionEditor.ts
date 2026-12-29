import type { ConflictPolicy } from "../../../sdk/types";
import { t } from "./i18n";
import type { TagColor } from "../../../sdk/types";
import type { TidyAction, TidyActionKind } from "./tidyRules";
type MoveSubfolderMode = "none" | "custom" | "date" | "ext";
type MoveDateSource = "now" | "modified";
type MoveDateFormat = "ym" | "ymd";

export const MOVE_SUBFOLDER_OPTIONS = [
  { id: "none", labelKey: "tidyRules.editor.subModeNone", requireBase: true },
  { id: "custom", labelKey: "tidyRules.editor.subModeCustom", requireBase: false },
  { id: "date", labelKey: "tidyRules.editor.subModeDate", requireBase: false },
  { id: "ext", labelKey: "tidyRules.editor.tplExt", requireBase: false },
] as const;

const DYNAMIC_SUBFOLDER_SUFFIXES: readonly {
  mode: MoveSubfolderMode;
  token: string;
  dateSource?: MoveDateSource;
  dateFormat?: MoveDateFormat;
}[] = [
  { mode: "date", token: "{nowYear}-{nowMonth}-{nowDay}", dateSource: "now", dateFormat: "ymd" },
  { mode: "date", token: "{nowYear}-{nowMonth}", dateSource: "now", dateFormat: "ym" },
  { mode: "date", token: "{year}-{month}-{day}", dateSource: "modified", dateFormat: "ymd" },
  { mode: "date", token: "{year}-{month}", dateSource: "modified", dateFormat: "ym" },
  { mode: "ext", token: "{ext}" },
];

function isAbsoluteDestPath(p: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith("\\\\");
}

function parseMoveDestTemplate(raw: string): {
  baseDir: string;
  subMode: MoveSubfolderMode;
  dateSource: MoveDateSource;
  dateFormat: MoveDateFormat;
  customSubfolder: string;
} {
  const normalized = raw.trim().replace(/\//g, "\\");
  const s = /^[a-z]:\\+$/i.test(normalized) ? normalized.slice(0, 3) : normalized.replace(/\\+$/, "");
  if (!s) {
    return {
      baseDir: "",
      subMode: "custom",
      dateSource: "now",
      dateFormat: "ym",
      customSubfolder: "",
    };
  }
  for (const spec of DYNAMIC_SUBFOLDER_SUFFIXES) {
    const dateSource = spec.dateSource ?? "now";
    const dateFormat = spec.dateFormat ?? "ym";
    if (s === spec.token) {
      return { baseDir: "", subMode: spec.mode, dateSource, dateFormat, customSubfolder: "" };
    }
    const suffix = `\\${spec.token}`;
    if (s.endsWith(suffix)) {
      const head = s.slice(0, -suffix.length);
      const prefix = /^[a-z]:$/i.test(head) ? head + "\\" : head;
      if (isAbsoluteDestPath(prefix)) {
        return {
          baseDir: prefix,
          subMode: spec.mode,
          dateSource,
          dateFormat,
          customSubfolder: "",
        };
      }
      return {
        baseDir: "",
        subMode: "custom",
        dateSource: "now",
        dateFormat: "ym",
        customSubfolder: s,
      };
    }
  }
  if (isAbsoluteDestPath(s)) {
    return {
      baseDir: s,
      subMode: "none",
      dateSource: "now",
      dateFormat: "ym",
      customSubfolder: "",
    };
  }
  return {
    baseDir: "",
    subMode: "custom",
    dateSource: "now",
    dateFormat: "ym",
    customSubfolder: s,
  };
}

function composeMoveDestTemplate(
  baseDir: string,
  subMode: MoveSubfolderMode,
  dateSource: MoveDateSource,
  dateFormat: MoveDateFormat,
  customSubfolder: string,
): string {
  const base = baseDir.trim().replace(/\//g, "\\").replace(/\\+$/, "");
  let sub = "";
  switch (subMode) {
    case "none":
      sub = "";
      break;
    case "date":
      if (dateSource === "now") {
        sub = dateFormat === "ymd" ? "{nowYear}-{nowMonth}-{nowDay}" : "{nowYear}-{nowMonth}";
      } else {
        sub = dateFormat === "ymd" ? "{year}-{month}-{day}" : "{year}-{month}";
      }
      break;
    case "ext":
      sub = "{ext}";
      break;
    case "custom":
      sub = customSubfolder.trim().replace(/\//g, "\\").replace(/\\+$/, "");
      if (base) sub = sub.replace(/^\\+/, "");
      break;
  }
  if (base && sub) return `${base}\\${sub}`;
  if (base) return /^[a-z]:$/i.test(base) && /[\\/]$/.test(baseDir.trim()) ? base + "\\" : base;
  return sub;
}
let actionStepSeq = 0;
function nextActionStepId(): string {
  actionStepSeq += 1;
  return `step-${Date.now().toString(36)}-${actionStepSeq}`;
}

export interface ActionStepDraft {
  id: string;
  kind: TidyActionKind;
  moveBaseDir: string;
  moveSubMode: MoveSubfolderMode;
  moveDateSource: MoveDateSource;
  moveDateFormat: MoveDateFormat;
  moveCustomSubfolder: string;
  conflictPolicy: ConflictPolicy;
  tagColor: TagColor;
  renameTemplate: string;
  extractDestTemplate: string;
  trashArchiveAfter: boolean;
}

export function createDefaultActionStep(kind: TidyActionKind = "move"): ActionStepDraft {
  return {
    id: nextActionStepId(),
    kind,
    moveBaseDir: "",
    moveSubMode: "custom",
    moveDateSource: "now",
    moveDateFormat: "ym",
    moveCustomSubfolder: "",
    conflictPolicy: "keepBoth",
    tagColor: "blue",
    renameTemplate: "{year}-{month}_{name}",
    extractDestTemplate: "{name}",
    trashArchiveAfter: false,
  };
}

export function actionToStepDraft(act: TidyAction): ActionStepDraft {
  const base = createDefaultActionStep(act.kind);
  if (act.kind === "move") {
    const parsed = parseMoveDestTemplate(act.destTemplate);
    return {
      ...base,
      moveBaseDir: parsed.baseDir,
      moveSubMode: parsed.subMode,
      moveDateSource: parsed.dateSource,
      moveDateFormat: parsed.dateFormat,
      moveCustomSubfolder: parsed.customSubfolder,
      conflictPolicy: act.conflictPolicy,
    };
  }
  if (act.kind === "tag") {
    return { ...base, tagColor: act.color };
  }
  if (act.kind === "rename") {
    return { ...base, renameTemplate: act.nameTemplate };
  }
  if (act.kind === "extract") {
    return {
      ...base,
      extractDestTemplate: act.destTemplate,
      trashArchiveAfter: act.trashArchiveAfter,
    };
  }
  return base;
}

export function stepDraftToAction(step: ActionStepDraft): TidyAction {
  switch (step.kind) {
    case "move":
      return {
        kind: "move",
        destTemplate: composeMoveDestTemplate(
          step.moveBaseDir,
          step.moveSubMode,
          step.moveDateSource,
          step.moveDateFormat,
          step.moveCustomSubfolder,
        ),
        conflictPolicy: step.conflictPolicy,
      };
    case "tag":
      return { kind: "tag", color: step.tagColor };
    case "rename":
      return { kind: "rename", nameTemplate: step.renameTemplate.trim() };
    case "extract":
      return {
        kind: "extract",
        destTemplate: step.extractDestTemplate.trim() || "{name}",
        trashArchiveAfter: step.trashArchiveAfter,
      };
    case "trash":
      return { kind: "trash" };
  }
}

export function moveHintKeyForStep(step: ActionStepDraft): string {
  if (step.moveSubMode === "date") {
    if (step.moveDateSource === "now") {
      return step.moveDateFormat === "ymd"
        ? t("tidyRules.editor.subModeHint.dateNowYmd")
        : t("tidyRules.editor.subModeHint.dateNowYm");
    }
    return step.moveDateFormat === "ymd"
      ? t("tidyRules.editor.subModeHint.dateModYmd")
      : t("tidyRules.editor.subModeHint.dateModYm");
  }
  return t(`tidyRules.editor.subModeHint.${step.moveSubMode}`);
}

export function formatActionStepSummary(step: ActionStepDraft): string {
  switch (step.kind) {
    case "move": {
      const baseLabel = step.moveBaseDir.trim()
        ? step.moveBaseDir.trim()
        : t("tidyRules.editor.currentFolderShort");
      let subLabel = "";
      if (step.moveSubMode === "custom") {
        subLabel = step.moveCustomSubfolder.trim() || t("tidyRules.editor.unsetSubfolder");
      } else if (step.moveSubMode === "date") {
        const src = t(
          step.moveDateSource === "now"
            ? "tidyRules.editor.dateSourceNow"
            : "tidyRules.editor.dateSourceModified",
        );
        const fmt = t(
          step.moveDateFormat === "ymd"
            ? "tidyRules.editor.dateFormatYmd"
            : "tidyRules.editor.dateFormatYm",
        );
        subLabel = `${src} ${fmt}`;
      } else if (step.moveSubMode === "ext") {
        subLabel = t("tidyRules.editor.tplExt");
      }
      return subLabel ? `${baseLabel} · ${subLabel}` : baseLabel;
    }
    case "tag":
      return t("tidyRules.actionSummary.tag", { color: t(`tags.${step.tagColor}`) });
    case "rename":
      return step.renameTemplate.trim() || t("tidyRules.editor.unsetTemplate");
    case "extract": {
      const rawDest = step.extractDestTemplate.trim() || "{name}";
      const destLabel =
        rawDest === "{name}"
          ? t("tidyRules.editor.tplExtractSameName")
          : rawDest === "{category}\\{name}"
            ? t("tidyRules.editor.tplExtractCategory")
            : rawDest;
      return step.trashArchiveAfter
        ? `${destLabel} · ${t("tidyRules.editor.extractTrashShort")}`
        : destLabel;
    }
    case "trash":
      return t("tidyRules.actionSummary.trash");
  }
}

export function validateActionStepDraft(step: ActionStepDraft): string | null {
  const act = stepDraftToAction(step);
  if (act.kind === "move" && !act.destTemplate.trim()) {
    return t("tidyRules.errors.destRequired");
  }
  if (act.kind === "rename" && !act.nameTemplate.trim()) {
    return t("tidyRules.errors.renameTemplateRequired");
  }
  return null;
}
