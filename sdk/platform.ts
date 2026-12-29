import type { Controls, Theme } from "./controls";
import type { FileOperations, FileFilter, JobChannels, NoticeOptions, Operation, Tags, UndoStep } from "./capabilities";
import type { PluginActionContext, PluginSettingSchema, PluginPermission } from "./manifest";
import type { PaneId } from "./types";
import type { JSX } from "nsh";
import type { DirListing, FileEntry } from "./types";
import type { Command, Render } from "./velofiles";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Dispose = () => void;
export const VIEW_SLOTS = [
  "titlebar.left", "titlebar.right", "toolbar.leading", "toolbar.trailing",
  "addressbar.leading", "addressbar.trailing", "sidebar.sections", "sidebar.footer",
  "explorer.header", "explorer.footer", "explorer.overlay", "details.sections",
  "statusbar.left", "statusbar.right", "window.background", "window.dialogs",
  "home.sections", "settings.sections", "search.actions", "explorer.banner",
] as const;
export type ViewSlot = typeof VIEW_SLOTS[number];
export interface ViewContext {
  path?: string;
  iconSize?: number;
  pane?: PaneId;
  entries?: readonly FileEntry[];
}
export interface View {
  id: string;
  slot: ViewSlot;
  priority?: number;
  when?: (context: ViewContext) => boolean;
  render(context: ViewContext): JSX.Element;
}
export interface Events {
  "workspace.selectionChanged": readonly FileEntry[];
  "workspace.directoryChanged": string;
  "workspace.directoriesDirty": readonly string[];
  "tab.activated": string;
  "window.focused": string;
  "theme.changed": string;
  "locale.changed": string;
  "file.created": string;
  "file.renamed": { from: string; to: string };
  "file.deleted": readonly string[];
}
export interface Platform {
  readonly id: string;
  enabled(): boolean;
  hasPermission(permission: PluginPermission): boolean;
  supportsFolder(scheme: string, protocol: string): boolean;
  readonly theme: Theme;
  readonly tags: Tags;
  readonly format: {
    date(ms: number): string;
    quickAccessLabel(id: string, fallback: string): string;
    fileUrl(path: string): string;
    archiveStem(name: string): string;
    pathKey(path: string): string;
    numberedCopy(path: string, index: number): string;
  };
  readonly ui: {
    readonly controls: Controls;
    registerToolbar(command: Command): void;
    registerSidebar(command: Command): void;
    registerContextMenu(command: Command, contexts: PluginActionContext[]): void;
    registerPreview(extensions: string[], render: (entry: FileEntry) => JSX.Element): void;
    registerView(view: View): void;
    openDialog(title: () => string, render: (close: Dispose) => JSX.Element): void;
    registerSettings(render: Render, replaces?: string[]): void;
  };
  readonly workspace: {
    getSelection(): readonly FileEntry[];
    currentDirectory(): string;
    openTab(path?: string, selectPath?: string): void;
    navigate(path: string, pane?: PaneId): void;
    visibleDirectories(): string[];
    refresh(pane?: PaneId): void;
    refreshAll(): void;
    refreshDrives(): void;
    refreshTrash(): void;
    isVirtual(path: string): boolean;
    home: string;
    searchQuery(): string;
    searchScope(): "folder" | "global";
  };
  readonly fs: FileOperations & { readDirectory(path: string, includeHidden?: boolean): Promise<DirListing> };
  readonly clipboard: {
    readText(): Promise<string>;
    writeText(text: string): Promise<void>;
  };
  readonly history: {
    canUndo(): boolean;
    canRedo(): boolean;
    push(step: UndoStep | null): void;
    discard(historyId?: string): void;
  };
  readonly tasks: {
    begin(): Operation;
    channels(interval: number): JobChannels;
    run<T>(label: string, work: () => Promise<T>): Promise<T> };
  readonly window: {
    notify(text: string, error?: boolean, options?: NoticeOptions): void;
    warn(message: string, error?: unknown): void;
    open(options: { initialPath?: string; selectPath?: string }): void;
    openSettings(): void;
    picking(): boolean;
    pickFolder(initial: string, title: string): Promise<string | null>;
    pickFile(initial: string, title: string, filter?: FileFilter): Promise<string | null>;
  };
  readonly i18n: { locale(): string; text(en?: string, zh?: string): string };
  readonly commands: {
    register(command: Command): void;
    execute(id: string): Promise<void>;
  };
  readonly events: { on<K extends keyof Events>(name: K, handler: (data: Events[K]) => void): Dispose };
  readonly storage: {
    get(key: string): Promise<Json | undefined>;
    set(key: string, value: Json): Promise<void>;
    remove(key: string): Promise<void>;
  };
  readonly settings: {
    schema(): readonly PluginSettingSchema[];
    saved(key: string): string | number | boolean | undefined;
    read(): Record<string, string | number | boolean>;
    set(key: string, value: string | number | boolean, options?: { persist?: boolean }): void;
  };
  readonly native: {
    invoke(method: string, params?: Json, timeoutMs?: number): Promise<Json>;
    request<T>(message: object): Promise<T>;
    stop(): void;
    runAction(id: string): Promise<void>;
  };
  readonly services: {
    provide(name: string, version: string, implementation: object): void;
    require(name: string, range: string): void;
    resolve<T extends object>(name: string, range: string): T | undefined;
  };
}
