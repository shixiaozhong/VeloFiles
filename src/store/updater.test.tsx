// Unit tests for updater AbortSignal download cancellation and state transitions.
import { expect, test } from "nsh/test";
import {
  cancelUpdateDownload,
  downloadAvailableUpdate,
  resetUpdaterStateForTest,
  setDownloadUpdateImplForTest,
  updateCancelling,
  updateError,
  updateProgress,
  updateProgressPercent,
  updateStatus,
} from "./updater";

test("cancels an in-flight download via live AbortSignal and recovers cleanly for retry", async () => {
  resetUpdaterStateForTest();
  let capturedSignal: AbortSignal | null = null;
  let abortEvents = 0;
  let calls = 0;

  setDownloadUpdateImplForTest(
    (onProgress, options) => {
      calls += 1;
      const sig = options?.signal ?? null;
      capturedSignal = sig;
      if (calls === 1) {
        onProgress?.({ received: 512 * 1024, total: 2 * 1024 * 1024 });
        return new Promise<void>((_resolve, reject) => {
          sig?.addEventListener(
            "abort",
            () => {
              abortEvents += 1;
              const err = new Error("Aborted");
              err.name = "AbortError";
              (err as Error & { code?: string }).code = "ABORT_ERR";
              reject(err);
            },
            { once: true },
          );
        });
      }
      onProgress?.({ received: 2 * 1024 * 1024, total: 2 * 1024 * 1024 });
      return Promise.resolve();
    },
    {
      version: "0.4.0",
      notes: "Release notes",
      url: "https://github.com/shixiaozhong/VeloFiles/releases/tag/v0.4.0",
      canInstall: true,
      shell: false,
    },
  );

  try {
    expect(updateStatus()).toBe("available");

    // 1. Start download -> enters downloading state with live AbortSignal and 25% progress
    const firstRun = downloadAvailableUpdate({ autoQueueOnQuit: false });
    expect(updateStatus()).toBe("downloading");
    expect(updateProgressPercent()).toBe(25);
    expect(capturedSignal).not.toBeNull();
    expect(capturedSignal!.aborted).toBe(false);

    // 2. Cancel via cancelUpdateDownload() -> aborts signal and returns cleanly to available
    cancelUpdateDownload();
    expect(capturedSignal!.aborted).toBe(true);
    expect(abortEvents).toBe(1);
    const firstOk = await firstRun;
    expect(firstOk).toBe(false);
    expect(updateStatus()).toBe("available");
    expect(updateError()).toBeNull();
    expect(updateProgress()).toBeNull();
    expect(updateCancelling()).toBe(false);

    // 3. Retry download -> completes cleanly and transitions to ready
    const secondOk = await downloadAvailableUpdate({ autoQueueOnQuit: false });
    expect(secondOk).toBe(true);
    expect(updateStatus()).toBe("ready");
    expect(updateProgressPercent()).toBe(100);
    expect(calls).toBe(2);
  } finally {
    resetUpdaterStateForTest();
  }
});
