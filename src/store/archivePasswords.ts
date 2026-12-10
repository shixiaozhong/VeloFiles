// Session-only in-memory password cache and structured error parser for encrypted archives.
import { signal } from "nsh";

const _passwords = new Map<string, string>();
const _version = signal(0);

function normalizeArchiveKey(archivePath: string): string {
  return archivePath.replace(/\//g, "\\").trim().toLowerCase();
}

/** Reactive tick incremented whenever a cached archive password changes. */
export function archivePasswordsVersion(): number {
  return _version();
}

/** Returns the session-cached password for `archivePath`, or `null` if not unlocked yet. */
export function getArchivePassword(archivePath: string): string | null {
  return _passwords.get(normalizeArchiveKey(archivePath)) ?? null;
}

/** Caches a verified or user-entered password in memory for the current session only. */
export function setArchivePassword(archivePath: string, password: string): void {
  const key = normalizeArchiveKey(archivePath);
  if (!key || !password) return;
  _passwords.set(key, password);
  _version.update((v) => v + 1);
}

/** Clears a cached password (for example, after an invalid password error). */
export function clearArchivePassword(archivePath: string): void {
  const key = normalizeArchiveKey(archivePath);
  if (_passwords.delete(key)) {
    _version.update((v) => v + 1);
  }
}

/** Clears all session-cached archive passwords (called on app cleanup). */
export function clearAllArchivePasswords(): void {
  if (_passwords.size > 0) {
    _passwords.clear();
    _version.update((v) => v + 1);
  }
}

export type ArchivePasswordErrorKind = "required" | "invalid";

/** Classifies native Rust archive password errors (`ARCHIVE_PASSWORD_REQUIRED:` / `ARCHIVE_INVALID_PASSWORD:`). */
export function classifyArchivePasswordError(err: unknown): ArchivePasswordErrorKind | null {
  const msg = err instanceof Error ? err.message : typeof err === "string" ? err : String(err ?? "");
  if (msg.includes("ARCHIVE_INVALID_PASSWORD:")) return "invalid";
  if (msg.includes("ARCHIVE_PASSWORD_REQUIRED:")) return "required";
  return null;
}
