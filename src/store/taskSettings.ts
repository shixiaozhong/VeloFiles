import { signal, Storage } from "nsh";
import { logWarn } from "../logger";
import { saveLocalSetting } from "./localSettings";
import { DEFAULT_TASKS, MAX_TASKS, MIN_TASKS } from "./taskScheduler";

const KEY = "explorer.tasks.v1";
const limit = signal(DEFAULT_TASKS);
export const taskLimit = () => limit();

let changed = false;

function persistLimit(n: number) {
  // NSH 0.12 applies Storage operations in call order, even when not awaited.
  void saveLocalSetting(KEY, { limit: n });
}

export function saveTaskLimit(n: number) {
  changed = true;
  limit.set(n);
  persistLimit(n);
}

export async function loadTaskLimit(applyLimit: (n: number) => void) {
  try {
    const raw = await Storage.getItem(KEY);
    if (!raw || changed) return;
    const data = JSON.parse(raw);
    const n = data?.limit;
    if (Number.isInteger(n) && n >= MIN_TASKS && n <= MAX_TASKS) {
      limit.set(n);
      applyLimit(n);
    }
    // Earlier versions stored a task log alongside this preference.
    if (data?.records !== undefined) persistLimit(limit());
  } catch (err) {
    logWarn("tasks", "Failed to read the task limit", err);
  }
}
