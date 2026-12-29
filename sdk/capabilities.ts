import type { FileEntry, TagColor, TransferPair } from "./types";

export interface PathAccess {
  read?: readonly string[];
  write?: readonly string[];
  numbered?: readonly string[];
  trash?: "add" | "manage";
}
export interface FileOperations {
  homeDirectory(): string;
  quickAccess(): { id: string; path: string; label: string }[];
  parentDirectory(path: string): string | null;
  statEntries(paths: string[]): Promise<FileEntry[]>;
  statScopedFile(root: string, path: string): Promise<FileEntry[]>;
  directoryIdentity(path: string): Promise<string | null>;
  fileStamps(paths: string[]): Promise<string[]>;
  confirmedMissingPaths(paths: string[]): Promise<string[]>;
  createDirectory(path: string): Promise<string | null>;
  removeCreatedDirectory(path: string, identity: string): Promise<boolean>;
  moveFile(from: string, to: string, identity: string): Promise<string | null>;
  writeTextFile(path: string, text: string): void;
  isSupportedArchive(path: string): boolean;
  extractArchiveFresh(archive: string, destination: string): Promise<void>;
  trash(paths: string[]): Promise<number>;
  renameBatch(entries: { entry: FileEntry; newName: string }[]): string | null;
  conflict(access: PathAccess): string | null;
  reserve(access: PathAccess): string | (() => void);
  invalidateSizes(paths: string[]): void;
}
interface TagDefinition { id: TagColor; label: string; hex: string }
export interface Tags {
  readonly colors: readonly TagDefinition[];
  definition(color: TagColor): TagDefinition;
  version(): number;
  list(path: string): TagColor[];
  has(path: string, color: TagColor): boolean;
  records(): { path: string; tags: TagColor[] }[];
  add(paths: readonly string[], color: TagColor): number;
  remove(paths: readonly string[], color: TagColor): number;
  clear(paths: readonly string[]): void;
  move(pairs: TransferPair[], retained?: ReadonlySet<string>): void;
}
type TaskResult = "completed" | "failed" | "cancelled";
export interface Operation {
  readonly ready: Promise<boolean>;
  readonly disposed: boolean;
  finish(result: TaskResult): void;
}
export interface JobChannels {
  start(key: string, job: {
    open(): number | Promise<number>;
    label?: string;
    hidden?: boolean;
    poll(task: Operation, id: number): TaskResult | null | Promise<TaskResult | null>;
    release(id: number | undefined): void;
    immediate?: boolean;
  }): void;
  stop(key: string): void;
  stopAll(): void;
}
export interface UndoStep {
  pairs: TransferPair[];
  historyId?: string;
  label: string;
  replay(undo: boolean): Promise<boolean>;
}
export interface FileFilter {
  label: string;
  extensions: ReadonlySet<string>;
  allowAll: false;
  mismatchMessage: string;
}
export interface NoticeOptions {
  tone?: "success" | "warning" | "error";
  action?: { label: string; onPress: () => void };
  durationMs?: number;
}
