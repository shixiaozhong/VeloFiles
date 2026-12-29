import type { JSX } from "nsh";
import type { DirListing, FileEntry } from "./types";
import type { FilePreviewResult } from "./preview";
import type { PluginActionContribution } from "./manifest";
import type { Render } from "./velofiles";

export interface FolderProvider {
  prefix: string;
  describe(path: string): {
    title: string; icon: import("./types").IconName; version: number; usesTags: boolean;
    roots: string[]; recursive: boolean;
  };
  list(id: string, hidden: boolean, current: () => boolean): Promise<DirListing>;
  empty(props: { path: string }): JSX.Element;
  sidebar: Render;
  title(): string;
  label(): string;
  addLabel(): string;
  add(): void;
}

export interface PreviewProvider {
  matches(entry: FileEntry): boolean;
  detailsEnabled(): boolean;
  revision(): unknown;
  options(): { maxBytes?: number; maxTris?: number };
  supports(data?: FilePreviewResult | null): boolean;
  render(props: { data: FilePreviewResult }): JSX.Element;
  compact(props: { data?: FilePreviewResult | null; pending: boolean }): JSX.Element;
  metadata(data?: FilePreviewResult | null): { label: string; value: string }[];
}

interface ActionRequest {
  action: PluginActionContribution;
  entries: FileEntry[];
  currentDir: string;
  settings: Record<string, string | number | boolean>;
}

export interface Features {
  available?(): boolean;
  start?(): void | Promise<void>;
  sync?(background: boolean): void;
  stop?(): void;
  focus?(): void;
  cancelJobs?(): void;
  modals?: [() => unknown, () => void][];
  translucent?(): boolean;
  tint?(): number | undefined;
  folder?: FolderProvider;
  preview?: PreviewProvider;
  compareEntries?(left: FileEntry, right: FileEntry): number;
  onAction?(request: ActionRequest): Promise<boolean>;
  onResult?(request: ActionRequest, result: Record<string, unknown>): void;
  beforeDelete?(paths: string[]): Promise<void>;
  invalidate?(path: string): void;
  watches?(): { path: string; recursive: boolean }[];
  changed?(keys: ReadonlySet<string>): void;
  rebound?(paths: string[]): void;
  observeDirectory?(path: string, entries: FileEntry[], channel: string): () => void;
}
