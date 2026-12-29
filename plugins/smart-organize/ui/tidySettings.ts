import { extension } from "./plugin";
export const tidyAutoWatchEnabled = () =>
  extension.api.settings.saved("autoWatchEnabled") === true;
export const setTidyAutoWatchEnabled = (value: boolean) =>
  extension.api.settings.set("autoWatchEnabled", value);
export const tidyBannerEnabled = () =>
  extension.api.settings.saved("bannerEnabled") !== false;
export const setTidyBannerEnabled = (value: boolean) =>
  extension.api.settings.set("bannerEnabled", value);
export const tidyAutoWatchNotify = () =>
  extension.api.settings.saved("autoWatchNotify") !== false;
export const setTidyAutoWatchNotify = (value: boolean) =>
  extension.api.settings.set("autoWatchNotify", value);
export const tidyAutoWatchDebounceSec = () =>
  Math.min(60, Math.max(1, Number(extension.api.settings.saved("autoWatchDebounceSec")) || 4));
export const setTidyAutoWatchDebounceSec = (value: number) =>
  extension.api.settings.set("autoWatchDebounceSec", value);

function quickFolders(key: string) {
  const list = (): string[] => {
    try {
      const saved = JSON.parse(String(extension.api.settings.saved(key) || "[]"));
      return Array.isArray(saved) ? saved.filter((v): v is string => typeof v === "string") : [];
    } catch {
      return [];
    }
  };
  const save = (paths: string[]) => extension.api.settings.set(key, JSON.stringify(paths));
  return {
    list,
    add: (path: string) => save([...new Set([...list(), path])]),
    remove: (path: string) => save(list().filter((item) => item !== path)),
  };
}

export const {
  list: tidyDestQuickFolders,
  add: addTidyDestQuickFolder,
  remove: removeTidyDestQuickFolder,
} = quickFolders("destinationFolders");
export const {
  list: tidySourceQuickFolders,
  add: addTidySourceQuickFolder,
  remove: removeTidySourceQuickFolder,
} = quickFolders("sourceFolders");
