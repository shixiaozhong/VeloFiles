import {
  getSavedPluginSettingValue,
  OFFICIAL_SMART_ORGANIZE_PLUGIN_ID as PLUGIN_ID,
  setPluginSettingValue,
} from "./plugins";

export const tidyAutoWatchEnabled = () =>
  getSavedPluginSettingValue(PLUGIN_ID, "autoWatchEnabled") === true;
export const setTidyAutoWatchEnabled = (value: boolean) =>
  setPluginSettingValue(PLUGIN_ID, "autoWatchEnabled", value);
export const tidyBannerEnabled = () =>
  getSavedPluginSettingValue(PLUGIN_ID, "bannerEnabled") !== false;
export const setTidyBannerEnabled = (value: boolean) =>
  setPluginSettingValue(PLUGIN_ID, "bannerEnabled", value);
export const tidyAutoWatchNotify = () =>
  getSavedPluginSettingValue(PLUGIN_ID, "autoWatchNotify") !== false;
export const setTidyAutoWatchNotify = (value: boolean) =>
  setPluginSettingValue(PLUGIN_ID, "autoWatchNotify", value);
export const tidyAutoWatchDebounceSec = () =>
  Math.min(60, Math.max(1, Number(getSavedPluginSettingValue(PLUGIN_ID, "autoWatchDebounceSec")) || 4));
export const setTidyAutoWatchDebounceSec = (value: number) =>
  setPluginSettingValue(PLUGIN_ID, "autoWatchDebounceSec", value);

function quickFolders(key: string) {
  const list = (): string[] => {
    try {
      const saved = JSON.parse(String(getSavedPluginSettingValue(PLUGIN_ID, key) || "[]"));
      return Array.isArray(saved) ? saved.filter((v): v is string => typeof v === "string") : [];
    } catch {
      return [];
    }
  };
  const save = (paths: string[]) => setPluginSettingValue(PLUGIN_ID, key, JSON.stringify(paths));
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
