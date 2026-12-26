import { t } from "./i18n";
import type { IconName } from "./ui";

export const newFileTypes = {
  lnk: { label: () => t("commandBar.newShortcut"), icon: "external-link" },
  bmp: { label: () => t("commandBar.newBitmap"), icon: "file-image" },
  docx: { label: () => t("commandBar.newWord"), icon: "file-text" },
  pptx: { label: () => t("commandBar.newPresentation"), icon: "file-type" },
  xlsx: { label: () => t("commandBar.newWorkbook"), icon: "file-spreadsheet" },
  txt: { label: () => t("commandBar.newTextFile"), icon: "file-text" },
  md: { label: () => t("commandBar.newMarkdown"), icon: "file-code" },
  csv: { label: () => t("commandBar.newCsv"), icon: "file-spreadsheet" },
  json: { label: () => t("commandBar.newJson"), icon: "file-braces" },
} satisfies Record<string, { label: () => string; icon: IconName }>;

export type NewFileType = keyof typeof newFileTypes;

export function newFileTitle(ext: NewFileType) {
  return t("dialogs.newDocument", { type: newFileTypes[ext].label() });
}

export function suggestedFileName(stem: string, ext: NewFileType, entries: readonly { name: string }[]) {
  const used = new Set(entries.map((entry) => entry.name.toLowerCase()));
  let name = `${stem}.${ext}`;
  for (let i = 2; used.has(name.toLowerCase()); i++) name = `${stem} (${i}).${ext}`;
  return name;
}
