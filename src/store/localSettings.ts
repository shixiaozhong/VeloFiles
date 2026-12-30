import { Storage } from "nsh";
import { logWarn } from "../logger";

let notifyFailure: (() => void) | undefined;

// The application owns the notification UI. Stores also run without a window in tests.
export function onSettingsWriteFailure(notify: () => void) {
  notifyFailure = notify;
  return () => {
    if (notifyFailure === notify) notifyFailure = undefined;
  };
}

/** Save a JSON setting, or remove its key when the user turns persistence off. */
export async function saveLocalSetting(key: string, value: object | null) {
  try {
    if (value === null) await Storage.removeItem(key);
    else await Storage.setItem(key, JSON.stringify(value));
  } catch (err) {
    logWarn("storage", `Failed to save ${key}`, err);
    notifyFailure?.();
  }
}
