import { expect, test } from "nsh/test";
import type { FileEntry } from "explorer-fs";
import {
  activeTransfersForWindow,
  askConflictResolution,
  createWindowActionUi,
  dismissToast,
  registerWindowActionUi,
  removeActiveTransfer,
  resolveConflictPrompt,
  showNotice,
  showToast,
  unregisterWindowActionUi,
  upsertActiveTransfer,
  type ActiveTransferProgress,
} from "./actionsCore";
import { openExplorerWindow, removeExplorerWindow } from "./windows";

function sampleEntry(name: string): FileEntry {
  return {
    name,
    path: `C:\\tmp\\${name}`,
    isDir: false,
    isHidden: false,
    size: 128,
    modifiedMs: 1,
    extension: "txt",
    kind: "document",
  };
}

test("isolates per-window notices, conflict prompts, and concurrent transfer queues with orphan fallback", async () => {
  const uiA = createWindowActionUi();
  const uiB = createWindowActionUi();
  const winB = openExplorerWindow();
  registerWindowActionUi("main", uiA);
  registerWindowActionUi(winB, uiB);

  try {
    // 1. Pinned origin UI keeps toasts/notices isolated, preserves errors over routine evictions, and deduplicates
    showNotice("Copied in main", false, uiA);
    expect(uiA.notice()?.message).toBe("Copied in main");
    expect(uiA.toasts().length).toBe(1);
    expect(uiB.notice()).toBeNull();
    expect(uiB.toasts().length).toBe(0);

    showNotice("Disk write failed", true, uiA);
    showToast("Renamed item", "success", uiA);
    showToast("Pinned folder", "info", uiA);
    // Queue caps at 3 and evicts oldest non-error toast before the error toast
    expect(uiA.toasts().map((item) => item.message)).toEqual([
      "Disk write failed",
      "Renamed item",
      "Pinned folder",
    ]);
    // Duplicate identical toast refreshes rather than duplicating
    showToast("Pinned folder", "info", uiA);
    expect(uiA.toasts().length).toBe(3);
    dismissToast(uiA.toasts()[0].id, uiA);
    expect(uiA.toasts().some((item) => item.message === "Disk write failed")).toBe(false);

    // 2. Conflict prompt in Window A stays isolated from Window B
    const promptPromise = askConflictResolution(
      {
        kind: "copy",
        destDir: "C:\\dst",
        source: sampleEntry("a.txt"),
        existing: sampleEntry("a.txt"),
        conflictIndex: 1,
        totalConflicts: 2,
      },
      uiA,
    );
    expect(uiA.conflictPrompt()).not.toBeNull();
    expect(uiB.conflictPrompt()).toBeNull();
    resolveConflictPrompt("keepBoth", true, uiA);
    expect(await promptPromise).toEqual({ choice: "keepBoth", applyAll: true });
    expect(uiA.conflictPrompt()).toBeNull();

    // 3. Concurrent transfer jobs route to their owning window and fall back to primary if closed
    const txA: ActiveTransferProgress = {
      taskKey: "transfer:101",
      windowId: "main",
      jobId: 101,
      kind: "copy",
      destDir: "C:\\destA",
      totalBytes: 1000,
      transferredBytes: 400,
      totalItems: 2,
      processedItems: 1,
      currentName: "one.bin",
      bytesPerSec: 100,
      cancelling: false,
    };
    const txB: ActiveTransferProgress = {
      taskKey: "archive:202",
      windowId: winB,
      jobId: 202,
      kind: "compress",
      destDir: "C:\\destB",
      targetLabel: "ZIP",
      totalBytes: 2000,
      transferredBytes: 500,
      totalItems: 4,
      processedItems: 1,
      currentName: "two.bin",
      bytesPerSec: 250,
      cancelling: true,
    };

    upsertActiveTransfer(txA);
    upsertActiveTransfer(txB);
    // Upserting a fresh poll snapshot must preserve `cancelling: true`
    upsertActiveTransfer({ ...txB, transferredBytes: 900, cancelling: false });

    expect(activeTransfersForWindow("main").map((t) => t.taskKey)).toEqual(["transfer:101"]);
    expect(activeTransfersForWindow(winB).map((t) => t.taskKey)).toEqual(["archive:202"]);
    expect(activeTransfersForWindow(winB)[0].cancelling).toBe(true);

    // Closing winB migrates visibility of its still-running job to the remaining primary window
    removeExplorerWindow(winB);
    expect(activeTransfersForWindow("main").map((t) => t.taskKey)).toEqual([
      "transfer:101",
      "archive:202",
    ]);

    // Unregistering a window with an active conflict prompt auto-cancels its pending promise
    const orphanConflict = askConflictResolution(
      {
        kind: "move",
        destDir: "C:\\dst",
        source: sampleEntry("b.txt"),
        existing: sampleEntry("b.txt"),
        conflictIndex: 1,
        totalConflicts: 1,
      },
      uiB,
    );
    unregisterWindowActionUi(winB, uiB);
    expect(await orphanConflict).toEqual({ choice: "cancel", applyAll: false });
  } finally {
    removeActiveTransfer("transfer:101");
    removeActiveTransfer("archive:202");
    removeExplorerWindow(winB);
    unregisterWindowActionUi("main", uiA);
    unregisterWindowActionUi(winB, uiB);
  }
});
