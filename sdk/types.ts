export type { InstalledPlugin } from "./manifest";
export type TagColor = "red" | "orange" | "yellow" | "green" | "blue" | "purple";
export type PaneId = "left" | "right";
export interface DirListing { path: string; entries: FileEntry[] }

export interface FileEntry {
  /** Display file name. */
  name: string;
  /** Full canonical or normalized path. */
  path: string;
  /** Whether this entry is a directory. */
  isDir: boolean;
  /** Whether this entry is hidden (dotfile or Windows hidden attribute). */
  isHidden: boolean;
  /** File size in bytes (0 for directories). */
  size: number;
  /** Last modified time in Unix epoch milliseconds (0 if unavailable). */
  modifiedMs: number;
  /** Lowercase file extension without leading dot, empty for folders or extensionless files. */
  extension: string;
  /** Semantic category for icon and type display. */
  kind: FileKind;
  /** `Some(true)` on Windows when a directory carries `READONLY` or `SYSTEM` attributes (indicating Windows Shell / `desktop.ini` / cloud provider custom folder icons). */
  hasCustomIcon?: boolean | null;
}

/** High-level category of a file system entry, used for icons and type labels. */
export type FileKind = "folder" | "image" | "code" | "document" | "archive" | "audio" | "video" | "executable" | "file";

export type IconName =
  | "arrow-left"
  | "arrow-left-right"
  | "arrow-right"
  | "arrow-up"
  | "arrow-up-down"
  | "refresh-cw"
  | "chevron-left"
  | "chevron-right"
  | "chevron-down"
  | "chevron-up"
  | "home"
  | "hard-drive"
  | "monitor"
  | "download"
  | "file-text"
  | "image"
  | "music"
  | "film"
  | "plus"
  | "folder-plus"
  | "file-plus"
  | "scissors"
  | "copy"
  | "cpu"
  | "clipboard-paste"
  | "pencil"
  | "trash-2"
  | "search"
  | "x"
  | "check"
  | "more-horizontal"
  | "external-link"
  | "eye"
  | "eye-off"
  | "list"
  | "layout-list"
  | "layout-grid"
  | "columns-2"
  | "columns-3"
  | "panel-left"
  | "panel-right"
  | "sun"
  | "moon"
  | "contrast"
  | "folder"
  | "file"
  | "file-code"
  | "file-braces"
  | "file-cog"
  | "file-lock"
  | "file-terminal"
  | "file-spreadsheet"
  | "file-diff"
  | "file-type"
  | "file-image"
  | "file-audio"
  | "file-video"
  | "file-archive"
  | "book-open"
  | "database"
  | "git-branch"
  | "globe"
  | "grip-vertical"
  | "minus"
  | "terminal"
  | "timer"
  | "bell"
  | "scroll-text"
  | "info"
  | "alert-circle"
  | "pin"
  | "pin-off"
  | "settings"
  | "zap"
  | "calculator"
  | "shield"
  | "badge-check"
  | "shield-check"
  | "command"
  | "corner-down-left"
  | "app-window"
  | "folder-open"
  | "folder-input"
  | "folder-symlink"
  | "inbox"
  | "link-2"
  | "keyboard"
  | "star"
  | "undo-2"
  | "redo-2"
  | "play"
  | "play-filled"
  | "pause"
  | "volume-2"
  | "volume-x"
  | "repeat"
  | "rotate-ccw"
  | "rotate-cw"
  | "tag"
  | "chart-pie"
  | "circle-arrow-down"
  | "circle-arrow-up"
  | "cloud"
  | "cloud-download"
  | "loader-circle"
  | "lock"
  | "box"
  | "package"
  | "puzzle"
  | "linux"
  | "sparkles"
  | "clock"
  | "filter"
  | "sliders-horizontal";

export type ConflictPolicy = "keepBoth" | "overwrite" | "skip";
export interface TransferPair {
  /** Original path before the operation. */
  from: string;
  /** Resulting destination path after the operation. */
  to: string;
  /** Opaque destination fingerprint. Missing means copy undo must be refused. */
  copySnapshot?: string | null;
  /** Present if the destination is valid but cleanup was incomplete. Do not replay the transfer. */
  cleanup?: TransferCleanup | null;
}

export type CleanupStage = "source" | "backup";
export interface TransferCleanup {
  stage: CleanupStage;
  /** The previous destination, retained when cleanup failed during an overwrite. */
  backupPath?: string | null;
  /** Original OS diagnostic, without application-level text. */
  detail: string;
}
