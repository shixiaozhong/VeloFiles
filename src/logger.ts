// Lightweight structured logger backed by `os-shell`'s size-rotating local log file.
// Safe in headless/mocked runtimes: never throws and never runs on high-frequency hot paths.
import { platform } from "nsh";
import { OsShell } from "os-shell";

export type LogLevel = "info" | "warn" | "error" | "debug";

interface OsShellLogApi {
  writeLog?: (level: string, scope: string, message: string) => void;
  logDirPath?: () => string;
  recentLogs?: (maxLines: number, errorsOnly: boolean) => string;
  osVersionLabel?: () => string | null;
}

function logApi(): OsShellLogApi {
  return OsShell as unknown as OsShellLogApi;
}

/** Formats any thrown value into a concise diagnostic string (including top stack frames). */
export function formatError(err: unknown): string {
  if (err instanceof Error) {
    const header = err.name && err.name !== "Error" ? `${err.name}: ${err.message}` : err.message;
    if (err.stack) {
      const frames = err.stack
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && line !== header && line !== `${err.name}: ${err.message}`)
        .slice(0, 4);
      if (frames.length > 0) {
        return `${header} | ${frames.join(" <- ")}`;
      }
    }
    return header || err.name || "Error";
  }
  if (typeof err === "string") return err.trim() || "Unknown error";
  try {
    return JSON.stringify(err) ?? String(err);
  } catch {
    return String(err);
  }
}

function writeRaw(level: LogLevel, scope: string, message: string, err?: unknown): void {
  const full = err !== undefined ? `${message}: ${formatError(err)}` : message;
  try {
    logApi().writeLog?.(level, scope, full);
  } catch {
    // Logging must never crash caller workflows.
  }
}

export function logInfo(scope: string, message: string): void {
  writeRaw("info", scope, message);
}

export function logWarn(scope: string, message: string, err?: unknown): void {
  writeRaw("warn", scope, message, err);
}

export function logError(scope: string, message: string, err?: unknown): void {
  writeRaw("error", scope, message, err);
}

/** Ensures the local logs directory exists and returns its path (or empty string if unavailable). */
export function getLogDirPath(): string {
  try {
    return logApi().logDirPath?.() ?? "";
  } catch {
    return "";
  }
}

/** Returns recent WARN/ERROR lines from the local log file for diagnostic reports. */
export function getRecentErrorLogs(maxLines = 25): string {
  try {
    return logApi().recentLogs?.(maxLines, true) ?? "";
  } catch {
    return "";
  }
}

let globalHandlersInstalled = false;

/** Installs once-per-process global uncaught error hooks and writes a concise startup log line. */
export function installGlobalErrorLogging(appVersion: string): void {
  if (globalHandlersInstalled) return;
  globalHandlersInstalled = true;

  let osLabel = `${platform.os}${platform.version ? ` ${platform.version}` : ""}`;
  try {
    const detailed = logApi().osVersionLabel?.();
    if (detailed) osLabel = detailed;
  } catch {
    // ignore on non-desktop runtimes
  }
  logInfo("app", `VeloFiles v${appVersion} started (${osLabel})`);

  const g = globalThis as unknown as {
    addEventListener?: (type: string, listener: (event: Record<string, unknown>) => void) => void;
  };
  if (typeof g.addEventListener === "function") {
    try {
      g.addEventListener("error", (ev) => {
        const err = ev?.error ?? ev?.message ?? "Uncaught runtime error";
        logError("global", "Uncaught error event", err);
      });
      g.addEventListener("unhandledrejection", (ev) => {
        const reason = ev?.reason ?? "Unhandled promise rejection";
        logError("global", "Unhandled promise rejection", reason);
      });
    } catch {
      // ignore if runtime does not support global error listeners
    }
  }
}
