// Unit tests for updater AbortSignal download cancellation and state transitions.
import { expect, test } from "nsh/test";
import {
  availableUpdate,
  buildUpdateCheckCandidates,
  cancelUpdateDownload,
  checkUpdatesManually,
  cleanupUpdaterTimers,
  downloadAvailableUpdate,
  lastUpdateCheckSource,
  normalizeUpdateProxyBase,
  resetUpdaterStateForTest,
  scheduleStartupUpdateCheck,
  setCheckForUpdateImplForTest,
  setDownloadUpdateImplForTest,
  updateCancelling,
  updateError,
  updateProgress,
  updateProgressPercent,
  updateStatus,
} from "./updater";
import {
  setAutoDownloadUpdates,
  setUpdateCustomProxyUrl,
  setUpdateProxyPreset,
  setUpdateRouteMode,
} from "./prefs";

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

    // Cancellation before admission must leave the native download untouched.
    const early = downloadAvailableUpdate({ autoQueueOnQuit: false });
    cancelUpdateDownload();
    expect(await early).toBe(false);
    expect(calls).toBe(0);
    expect(updateStatus()).toBe("available");
    expect(updateCancelling()).toBe(false);

    // 1. Start download -> enters downloading state with live AbortSignal and 25% progress
    const firstRun = downloadAvailableUpdate({ autoQueueOnQuit: false });
    expect(updateStatus()).toBe("downloading");
    await waitUntil(() => updateProgressPercent() === 25);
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

async function waitUntil(predicate: () => boolean, timeoutMs = 1500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
}

test("retries startup silent update check up to 2 times after transient failures and recovers", async () => {
  resetUpdaterStateForTest();
  setUpdateRouteMode("github");
  setAutoDownloadUpdates(false);
  let attempts = 0;

  setCheckForUpdateImplForTest(
    async () => {
      attempts += 1;
      if (attempts <= 2) {
        throw new Error("timeout: receive response");
      }
      return {
        version: "0.4.2",
        notes: "Retry success notes",
        url: "https://github.com/shixiaozhong/VeloFiles/releases/tag/v0.4.2",
        canInstall: true,
        shell: false,
      };
    },
    {
      packaged: true,
      startupDelayMs: 15,
      retryDelaysMs: [20, 20],
      periodicIntervalMs: 60_000,
    },
  );

  try {
    scheduleStartupUpdateCheck();
    await waitUntil(() => updateStatus() === "available");
    expect(attempts).toBe(3);
    expect(updateStatus()).toBe("available");
    expect(availableUpdate()?.version).toBe("0.4.2");

    // No extra retries once a check succeeds.
    await new Promise((r) => setTimeout(r, 60));
    expect(attempts).toBe(3);
  } finally {
    resetUpdaterStateForTest();
  }
});

test("caps startup silent update check retries at configured limit and cancels pending retry on cleanup", async () => {
  resetUpdaterStateForTest();
  setUpdateRouteMode("github");
  let attempts = 0;

  setCheckForUpdateImplForTest(
    async () => {
      attempts += 1;
      throw new Error("network unreachable");
    },
    {
      packaged: true,
      startupDelayMs: 10,
      retryDelaysMs: [15, 15],
      periodicIntervalMs: 60_000,
    },
  );

  try {
    scheduleStartupUpdateCheck();
    await waitUntil(() => attempts === 3);
    await new Promise((r) => setTimeout(r, 60));
    expect(attempts).toBe(3);
    expect(updateStatus()).toBe("idle");

    // Verify cleanup cancels a pending retry before it fires.
    resetUpdaterStateForTest();
    let cancelledAttempts = 0;
    setCheckForUpdateImplForTest(
      async () => {
        cancelledAttempts += 1;
        throw new Error("temporary failure");
      },
      {
        packaged: true,
        startupDelayMs: 10,
        retryDelaysMs: [80, 80],
        periodicIntervalMs: 60_000,
      },
    );
    scheduleStartupUpdateCheck();
    await waitUntil(() => cancelledAttempts === 1);
    cleanupUpdaterTimers();
    await new Promise((r) => setTimeout(r, 120));
    expect(cancelledAttempts).toBe(1);
  } finally {
    setUpdateRouteMode("auto");
    resetUpdaterStateForTest();
  }
});

test("falls back across GitHub and configured acceleration proxies and records winning source", async () => {
  resetUpdaterStateForTest();
  setAutoDownloadUpdates(false);
  setUpdateRouteMode("auto");
  setUpdateProxyPreset("gh-proxy.org");

  expect(normalizeUpdateProxyBase("gh-proxy.com")).toBe("https://gh-proxy.com/");
  expect(normalizeUpdateProxyBase("https://mirror.example.com/prefix///")).toBe(
    "https://mirror.example.com/prefix/",
  );
  expect(normalizeUpdateProxyBase("http://insecure.example.com")).toBeNull();
  expect(normalizeUpdateProxyBase("not a url")).toBeNull();

  const customCandidates = buildUpdateCheckCandidates("proxy", "custom", "https://my-proxy.dev");
  expect(customCandidates.map((c) => c.label)).toEqual([
    "my-proxy.dev",
    "gh-proxy.com",
    "gh-proxy.org",
    "ghfast.top",
  ]);
  expect(customCandidates[0].url).toBe(
    "https://my-proxy.dev/https://github.com/shixiaozhong/VeloFiles/releases/latest/download/latest.json",
  );

  const triedUrls: Array<string | null | undefined> = [];
  setCheckForUpdateImplForTest(
    async (opts) => {
      triedUrls.push(opts?.url);
      if (!opts?.url || opts.url.includes("gh-proxy.org")) {
        throw new Error("connection reset");
      }
      return {
        version: "0.5.0",
        notes: "Proxy update notes",
        url: "https://gh-proxy.com/https://github.com/shixiaozhong/VeloFiles/releases/latest/download/VeloFiles-0.5.0-windows-x86_64.zip",
        canInstall: true,
        shell: false,
      };
    },
    { packaged: true },
  );

  try {
    const found = await checkUpdatesManually();
    expect(found?.version).toBe("0.5.0");
    expect(lastUpdateCheckSource()).toBe("gh-proxy.com");
    expect(triedUrls).toEqual([
      undefined,
      "https://gh-proxy.org/https://github.com/shixiaozhong/VeloFiles/releases/latest/download/latest.json",
      "https://gh-proxy.com/https://github.com/shixiaozhong/VeloFiles/releases/latest/download/latest.json",
    ]);
  } finally {
    setUpdateRouteMode("auto");
    setUpdateProxyPreset("gh-proxy.com");
    setUpdateCustomProxyUrl("");
    resetUpdaterStateForTest();
  }
});
