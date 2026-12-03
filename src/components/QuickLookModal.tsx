import type { VideoRef } from "nsh";
import {
  AudioPlayer,
  cleanup,
  computed,
  effect,
  Image,
  platform,
  resource,
  Scroll,
  signal,
  Text,
  Video,
  View,
} from "nsh";
import {
  DataTable,
  Dialog as BaseDialog,
  Editor,
  Slider,
  TextView,
  Tree,
  type DataTableColumn,
  type DataTableSort,
  type TreeItem,
} from "nsh/base";
import { FilePreview, type ArchiveEntryInfo, type TablePreview } from "file-preview";
import { OsShell } from "os-shell";
import { formatBytes, formatDate, kindLabel } from "../format";
import {
  closeQuickLook,
  openEntry,
  quickLookEntry,
  stepQuickLook,
  visibleEntries,
} from "../store";
import {
  Badge,
  Button,
  ContextMenu,
  Icon,
  IconButton,
  MenuItem,
  MOTION_CLASSES,
  type IconName,
} from "../ui";
import { FileEntryIcon } from "./FileEntryIcon";
import { Model3dViewer } from "./Model3dViewer";

function archiveEntryIcon(isDir: boolean, name: string): IconName {
  if (isDir) return "folder";
  const lower = name.toLowerCase();
  if (/\.(png|jpe?g|gif|webp|bmp|ico)$/.test(lower)) return "file-image";
  if (/\.(xml|model|rels|json|config|toml|ya?ml|html|css|js|ts|rs|py)$/.test(lower)) {
    return "file-code";
  }
  if (/\.(md|txt|gcode|csv|tsv)$/.test(lower)) return "file-text";
  return "file";
}

const TEXT_PREVIEW_LIMIT_BYTES = 512 * 1024;

interface ArchiveNodeMeta {
  id: string;
  label: string;
  isDir: boolean;
  size: number;
  rawName: string;
}

interface ArchiveTreeBuild {
  items: TreeItem[];
  metaById: Map<string, ArchiveNodeMeta>;
}

function buildArchiveTree(entries: ArchiveEntryInfo[]): ArchiveTreeBuild {
  const roots: TreeItem[] = [];
  const dirMap = new Map<string, TreeItem>();
  const metaById = new Map<string, ArchiveNodeMeta>();

  const ensureDir = (dirPath: string): TreeItem => {
    const existing = dirMap.get(dirPath);
    if (existing) return existing;
    const parts = dirPath.split("/");
    const label = parts[parts.length - 1];
    const id = `dir:${dirPath}`;
    const node: TreeItem = { id, label, children: [] };
    dirMap.set(dirPath, node);
    metaById.set(id, { id, label, isDir: true, size: 0, rawName: dirPath });
    if (parts.length === 1) {
      roots.push(node);
    } else {
      const parent = ensureDir(parts.slice(0, -1).join("/"));
      parent.children!.push(node);
    }
    return node;
  };

  for (const entry of entries) {
    const clean = entry.name.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    if (!clean) continue;
    const parts = clean.split("/").filter(Boolean);
    if (parts.length === 0) continue;

    if (entry.isDir) {
      ensureDir(parts.join("/"));
      continue;
    }

    const label = parts[parts.length - 1];
    const id = `file:${entry.name}`;
    const fileNode: TreeItem = { id, label };
    metaById.set(id, { id, label, isDir: false, size: entry.size, rawName: entry.name });
    if (parts.length === 1) {
      roots.push(fileNode);
    } else {
      const parent = ensureDir(parts.slice(0, -1).join("/"));
      parent.children!.push(fileNode);
    }
  }

  const sortNodes = (list: TreeItem[]) => {
    list.sort((a, b) => {
      const aDir = Boolean(metaById.get(a.id)?.isDir);
      const bDir = Boolean(metaById.get(b.id)?.isDir);
      if (aDir !== bDir) return aDir ? -1 : 1;
      return a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: "base" });
    });
    for (const node of list) {
      if (node.children && node.children.length > 0) sortNodes(node.children);
    }
  };
  sortNodes(roots);
  return { items: roots, metaById };
}

function ArchivePreviewBody(props: {
  archivePath: string;
  thumbnailUrl: string;
  entries: ArchiveEntryInfo[];
  totalEntries: number;
  truncated: boolean;
}) {
  const selectedName = signal<string | null>(null);
  const selectedTreeId = signal<string | null>(null);
  const expandedIds = signal<string[]>([]);
  const entryWrap = signal(false);

  const treeData = computed(() => buildArchiveTree(props.entries));

  effect(() => {
    props.archivePath;
    selectedName.set(null);
    selectedTreeId.set(null);
    expandedIds.set([]);
  });

  const entryRes = resource(
    () => {
      const name = selectedName();
      if (!name) return undefined;
      return { archivePath: props.archivePath, entryName: name };
    },
    async (req) =>
      FilePreview.inspectArchiveEntry(req.archivePath, req.entryName, TEXT_PREVIEW_LIMIT_BYTES),
  );

  const selectedItem = () => {
    const name = selectedName();
    if (!name) return null;
    return props.entries.find((e) => e.name === name) ?? null;
  };

  const openError = signal<string>("");
  const opening = signal(false);

  const openArchiveItemExternally = async (entryName: string, chooseApp: boolean) => {
    if (opening()) return;
    opening.set(true);
    openError.set("");
    try {
      const tempPath = await FilePreview.extractEntryToTemp(props.archivePath, entryName);
      if (chooseApp) {
        OsShell.openWithDialog(tempPath);
      } else {
        OsShell.openExternal(tempPath);
      }
    } catch (err) {
      openError.set(err instanceof Error ? err.message : String(err));
    } finally {
      opening.set(false);
    }
  };

  return (
    <View class="flex-1 min-h-0 flex-row">
      {/* Left pane: virtualized native Tree with keyboard navigation & spring reveal */}
      <View class="w-72 shrink-0 min-h-0 border-r border-border bg-card">
        <View class="h-8 flex-row items-center justify-between border-b border-border px-3">
          <Text class="text-xs font-medium text-muted-foreground tabular-nums">
            {props.totalEntries} {props.totalEntries === 1 ? "entry" : "entries"}
          </Text>
          <If when={props.truncated}>
            <Text class="text-xs text-muted-foreground">
              First {props.entries.length}
            </Text>
          </If>
        </View>
        <Tree
          items={treeData().items}
          expanded={expandedIds()}
          selected={selectedTreeId()}
          reveal
          accessibilityLabel="Archive contents tree"
          onExpandedChange={({ expanded }) => expandedIds.set(expanded)}
          onSelectedChange={({ selected }) => {
            selectedTreeId.set(selected);
            const meta = treeData().metaById.get(selected);
            if (meta && !meta.isDir) {
              openError.set("");
              selectedName.set(meta.rawName);
            }
          }}
          onAction={({ id }) => {
            const meta = treeData().metaById.get(id);
            if (meta && !meta.isDir) {
              void openArchiveItemExternally(meta.rawName, false);
            }
          }}
          class="flex-1"
          listClass="p-1.5 gap-0.5"
          itemClass={`group min-h-7 rounded-(--radius) hover:bg-muted active:bg-accent selected:bg-accent focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.hoverWash}`}
          renderItem={(node) => {
            const meta = treeData().metaById.get(node.id);
            const isDir = meta ? meta.isDir : node.folder;
            const size = meta?.size ?? 0;
            const rawName = meta?.rawName ?? node.label;
            const isActive = () => !isDir && selectedName() === rawName;

            const rowContent = (
              <View
                class="flex-1 flex-row items-center gap-1.5 pe-2 py-1"
                style={{ paddingLeft: 8 + node.depth * 14 }}
              >
                <View class="w-3.5 shrink-0 items-center justify-center">
                  <If when={isDir}>
                    <View class="transition-transform group-aria-expanded:rotate-90">
                      <Icon name="chevron-right" size={12} tone="muted" />
                    </View>
                  </If>
                </View>
                <Icon
                  name={archiveEntryIcon(isDir, node.label)}
                  size={14}
                  tone={isDir ? "folder" : isActive() ? "primary" : "muted"}
                />
                <Text
                  class={`flex-1 truncate text-xs ${
                    isDir || isActive() ? "font-medium text-foreground" : "text-foreground"
                  }`}
                >
                  {node.label}
                </Text>
                <If when={!isDir}>
                  <Text class="shrink-0 text-xs text-muted-foreground tabular-nums">
                    {formatBytes(size)}
                  </Text>
                </If>
              </View>
            );

            if (isDir) return rowContent;
            return (
              <ContextMenu trigger={rowContent}>
                <MenuItem
                  label="Open with default app"
                  icon="external-link"
                  onSelect={() => void openArchiveItemExternally(rawName, false)}
                />
                <MenuItem
                  label="Open with…"
                  icon="settings"
                  onSelect={() => void openArchiveItemExternally(rawName, true)}
                />
              </ContextMenu>
            );
          }}
        />
      </View>

      {/* Right pane: selected entry viewer (or 3MF thumbnail overview) */}
      <View class="flex-1 min-w-0 min-h-0 bg-background">
        <If
          when={selectedItem()}
          else={
            <View class="flex-1 items-center justify-center gap-4 p-6">
              <If
                when={props.thumbnailUrl.length > 0}
                else={
                  <View class="items-center gap-2">
                    <Icon name="file-archive" size={40} tone="muted" />
                    <Text class="text-sm font-medium text-foreground">
                      Archive contents
                    </Text>
                    <Text class="text-xs text-muted-foreground">
                      Click any file on the left to inspect its contents.
                    </Text>
                  </View>
                }
              >
                <View class="h-64 w-64 items-center justify-center overflow-hidden rounded-xl border border-border bg-card p-3">
                  <Image src={props.thumbnailUrl} class="size-full object-contain" />
                </View>
                <Text class="text-xs text-muted-foreground">
                  Click any file on the left to inspect its contents.
                </Text>
              </If>
            </View>
          }
        >
          {(sel) => (
            <View class="flex-1 min-h-0">
              <View class="h-9 flex-row items-center justify-between gap-2 border-b border-border bg-card px-3">
                <Text class="min-w-0 flex-1 truncate font-mono text-xs font-medium text-foreground">
                  {sel().name}
                </Text>
                <View class="shrink-0 flex-row items-center gap-1.5">
                  <Text class="text-xs text-muted-foreground tabular-nums">
                    {formatBytes(sel().size)}
                  </Text>
                  <If when={(entryRes()?.lineCount ?? 0) > 0 && entryRes()?.mode !== "table"}>
                    <Text class="text-xs text-muted-foreground tabular-nums">
                      {entryRes()?.lineCount.toLocaleString()} lines
                    </Text>
                  </If>
                  <If when={entryRes()?.truncated}>
                    <Badge
                      label={
                        sel().name.toLowerCase().endsWith(".model")
                          ? "Structure summary"
                          : "First 512 KB"
                      }
                    />
                  </If>
                  <If when={entryRes()?.mode === "code" || entryRes()?.mode === "text"}>
                    <Button
                      label="Wrap"
                      variant="outline"
                      size="xs"
                      selected={entryWrap()}
                      onPress={() => entryWrap.update((w) => !w)}
                    />
                  </If>
                  <Button
                    label="Open"
                    icon="external-link"
                    variant="outline"
                    size="xs"
                    disabled={opening()}
                    onPress={() => void openArchiveItemExternally(sel().name, false)}
                  />
                  <Button
                    label="Open with…"
                    variant="ghost"
                    size="xs"
                    disabled={opening()}
                    onPress={() => void openArchiveItemExternally(sel().name, true)}
                  />
                </View>
              </View>
              <If when={openError().length > 0}>
                <View class="border-b border-border bg-card px-3 py-1">
                  <Text class="text-xs text-destructive">{openError()}</Text>
                </View>
              </If>

              <View class="flex-1 min-h-0">
                <If
                  when={entryRes.state() === "pending" && !entryRes()}
                  else={
                    <If
                      when={entryRes.error()}
                      else={
                        <If
                          when={entryRes()?.mode === "image"}
                          else={
                            <If
                              when={entryRes()?.mode === "table" && entryRes()?.table !== null}
                              else={
                                <If
                                  when={entryRes()?.mode === "markdown"}
                                  else={
                                    <If
                                      when={
                                        entryRes()?.mode === "code" || entryRes()?.mode === "text"
                                      }
                                      else={
                                        <View class="flex-1 items-center justify-center gap-2 p-6">
                                          <Icon name="file" size={36} tone="muted" />
                                          <Text class="text-sm font-medium text-foreground">
                                            Binary entry
                                          </Text>
                                          <Text class="text-xs text-muted-foreground">
                                            Preview unavailable for this binary file inside the
                                            archive.
                                          </Text>
                                        </View>
                                      }
                                    >
                                      <Editor
                                        value={entryRes()?.content ?? ""}
                                        language={entryRes()?.language || sel().name}
                                        readOnly
                                        lineNumbers
                                        softWrap={entryWrap()}
                                        folding
                                        indentGuides
                                        activeLine={false}
                                        scrollBeyondLastLine={false}
                                        fontSize={12}
                                        lineHeight={18}
                                        class="flex-1"
                                      />
                                    </If>
                                  }
                                >
                                  <Scroll class="flex-1" contentClass="p-4">
                                    <TextView
                                      markdown={entryRes()?.content ?? ""}
                                      selectable
                                      class="text-foreground"
                                    />
                                  </Scroll>
                                </If>
                              }
                            >
                              <TablePreviewBody table={entryRes()!.table!} />
                            </If>
                          }
                        >
                          <View class="flex-1 items-center justify-center p-4">
                            <Image
                              src={entryRes()?.fileUrl ?? ""}
                              class="size-full object-contain"
                            />
                          </View>
                        </If>
                      }
                    >
                      {(err) => (
                        <View class="flex-1 items-center justify-center p-6">
                          <Text class="text-xs text-destructive">{String(err())}</Text>
                        </View>
                      )}
                    </If>
                  }
                >
                  <View class="flex-1 items-center justify-center">
                    <Text class="text-xs text-muted-foreground">Reading entry…</Text>
                  </View>
                </If>
              </View>
            </View>
          )}
        </If>
      </View>
    </View>
  );
}

function TablePreviewBody(props: { table: TablePreview }) {
  const sort = signal<DataTableSort | null>(null);

  effect(() => {
    props.table;
    sort.set(null);
  });

  const columns = computed<DataTableColumn[]>(() =>
    props.table.headers.map((h, i) => ({
      key: String(i),
      title: h || `Col ${i + 1}`,
      width: 140,
      minWidth: 64,
      maxWidth: 480,
      sortable: true,
      autoFit: true,
      resizable: true,
      movable: true,
    })),
  );

  const sortedRows = computed<string[][]>(() => {
    const s = sort();
    const base = props.table.rows;
    if (!s) return base;
    const colIdx = Number(s.key);
    if (!Number.isFinite(colIdx) || colIdx < 0) return base;
    const factor = s.direction === "descending" ? -1 : 1;
    return [...base].sort((a, b) => {
      const av = a[colIdx] ?? "";
      const bv = b[colIdx] ?? "";
      return av.localeCompare(bv, undefined, { numeric: true, sensitivity: "base" }) * factor;
    });
  });

  return (
    <View class="flex-1 min-h-0">
      <View class="h-8 flex-row items-center justify-between border-b border-border bg-card px-4">
        <Text class="text-xs font-medium text-muted-foreground tabular-nums">
          {props.table.headers.length} columns • {props.table.totalRows} rows
        </Text>
        <If when={props.table.truncated}>
          <Text class="text-xs text-muted-foreground">
            Showing first {props.table.rows.length} rows
          </Text>
        </If>
      </View>
      <DataTable
        columns={columns()}
        data={sortedRows()}
        sort={sort()}
        onSortChange={(e) => sort.set(e.sort)}
        stripe
        rowHeader
        cellSelectable
        cellRangeSelectable
        resizableColumns
        movableColumns
        rowHeight={28}
        headerHeight={32}
        fontSize={12}
        accessibilityLabel="Table preview"
        classes={{
          root: "bg-background",
          header: "border-b border-border bg-muted/60",
          headerCell: "border-r border-border/50 px-2.5 text-xs font-semibold text-foreground",
          row: "border-b border-border/40 bg-background",
          rowOdd: "bg-muted/25",
          rowHover: "bg-muted/50",
          rowSelected: "bg-accent",
          cell: "border-r border-border/30 px-2.5 text-xs text-foreground",
          cellSelected: "bg-accent",
          rowHeader: "border-r border-border/50 bg-card text-xs text-muted-foreground tabular-nums",
          rowHeaderCorner: "border-r border-b border-border bg-muted/60",
          resizeHandle: "bg-border hover:bg-primary",
        }}
        class="flex-1"
      />
    </View>
  );
}

function PdfPreviewBody(props: {
  path: string;
  initialUrl: string;
  pageCount: number;
}) {
  const pageIndex = signal(0);

  effect(() => {
    props.path;
    pageIndex.set(0);
  });

  const pageRes = resource(
    () => {
      const idx = pageIndex();
      if (idx === 0) return undefined;
      return { path: props.path, idx };
    },
    async (req) => FilePreview.renderPdfPage(req.path, req.idx, 1200),
  );

  const currentUrl = () => (pageIndex() === 0 ? props.initialUrl : pageRes()?.imageUrl ?? "");
  const totalPages = () => Math.max(1, props.pageCount);
  const canPrev = () => pageIndex() > 0;
  const canNext = () => pageIndex() + 1 < totalPages();

  return (
    <View class="flex-1 min-h-0">
      <If when={totalPages() > 1}>
        <View class="h-9 flex-row items-center justify-center gap-3 border-b border-border bg-card px-4">
          <Button
            label="Prev"
            icon="arrow-left"
            variant="outline"
            size="xs"
            disabled={!canPrev()}
            onPress={() => pageIndex.update((i) => Math.max(0, i - 1))}
          />
          <Text class="text-xs font-medium text-foreground tabular-nums">
            Page {pageIndex() + 1} of {totalPages()}
          </Text>
          <Button
            label="Next"
            trailingIcon="arrow-right"
            variant="outline"
            size="xs"
            disabled={!canNext()}
            onPress={() => pageIndex.update((i) => Math.min(totalPages() - 1, i + 1))}
          />
        </View>
      </If>

      <View class="flex-1 min-h-0 items-center justify-center bg-muted/35 p-4">
        <If
          when={pageIndex() > 0 && pageRes.state() === "pending" && !currentUrl()}
          else={
            <If when={currentUrl().length > 0}>
              <View class="size-full items-center justify-center">
                <Image
                  src={currentUrl()}
                  class="size-full object-contain"
                />
              </View>
            </If>
          }
        >
          <Text class="text-sm text-muted-foreground">Rendering page {pageIndex() + 1}…</Text>
        </If>
      </View>
    </View>
  );
}

const MEDIA_RATES = [0.75, 1, 1.25, 1.5, 2] as const;

function formatMediaTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const whole = Math.floor(seconds);
  const hrs = Math.floor(whole / 3600);
  const mins = Math.floor((whole % 3600) / 60);
  const secs = whole % 60;
  const pad = (n: number) => (n < 10 ? `0${n}` : `${n}`);
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${mins}:${pad(secs)}`;
}

function VideoPreviewBody(props: {
  path: string;
  name: string;
  fileUrl: string;
  onOpenExternal: () => void;
}) {
  let videoRef: VideoRef | undefined;
  const paused = signal(false);
  const muted = signal(false);
  const loop = signal(false);
  const rateIdx = signal(1); // 1x
  const duration = signal(0);
  const currentTime = signal(0);
  const videoSize = signal<{ width: number; height: number } | null>(null);
  const errorMsg = signal<string | null>(null);

  effect(() => {
    void props.fileUrl;
    paused.set(false);
    duration.set(0);
    currentTime.set(0);
    videoSize.set(null);
    errorMsg.set(null);
  });

  const rate = () => MEDIA_RATES[rateIdx()] ?? 1;
  const cycleRate = () => rateIdx.update((i) => (i + 1) % MEDIA_RATES.length);
  const skip = (delta: number) => {
    const dur = duration();
    const next = Math.max(0, Math.min(dur > 0 ? dur : currentTime() + delta, currentTime() + delta));
    currentTime.set(next);
    videoRef?.seek(next);
  };

  return (
    <View testID="video-preview" class="flex-1 min-h-0">
      <If
        when={errorMsg()}
        else={
          <View class="flex-1 min-h-0">
            <View class="flex-1 min-h-0 items-center justify-center bg-black">
              <Video
                ref={(r) => (videoRef = r)}
                src={props.fileUrl}
                controls
                paused={paused()}
                muted={muted()}
                repeat={loop()}
                rate={rate()}
                onLoad={(e) => {
                  duration.set(Number.isFinite(e.duration) ? e.duration : 0);
                  if (e.size.width > 0 && e.size.height > 0) {
                    videoSize.set(e.size);
                  }
                }}
                onProgress={(e) => {
                  if (Number.isFinite(e.currentTime)) currentTime.set(e.currentTime);
                  if (Number.isFinite(e.duration) && e.duration > 0) duration.set(e.duration);
                }}
                onEnd={() => {
                  if (!loop()) paused.set(true);
                }}
                onError={(e) => {
                  errorMsg.set(e.message || "Unsupported video codec or container.");
                }}
                class="size-full"
              />
            </View>
            <View class="h-11 flex-row items-center justify-between gap-3 border-t border-border bg-card px-4">
              <View class="flex-row items-center gap-1.5">
                <IconButton
                  icon={paused() ? "play" : "pause"}
                  size="sm"
                  accessibilityLabel={paused() ? "Play video" : "Pause video"}
                  tooltip={paused() ? "Play" : "Pause"}
                  onPress={() => paused.update((p) => !p)}
                />
                <IconButton
                  icon="rotate-ccw"
                  size="xs"
                  accessibilityLabel="Seek back 10 seconds"
                  tooltip="Back 10s"
                  onPress={() => skip(-10)}
                />
                <IconButton
                  icon="rotate-cw"
                  size="xs"
                  accessibilityLabel="Seek forward 10 seconds"
                  tooltip="Forward 10s"
                  onPress={() => skip(10)}
                />
                <IconButton
                  icon={muted() ? "volume-x" : "volume-2"}
                  size="xs"
                  accessibilityLabel={muted() ? "Unmute" : "Mute"}
                  tooltip={muted() ? "Unmute" : "Mute"}
                  onPress={() => muted.update((m) => !m)}
                />
                <IconButton
                  icon="repeat"
                  size="xs"
                  accessibilityLabel="Toggle loop"
                  tooltip={loop() ? "Loop on" : "Loop off"}
                  selected={loop()}
                  onPress={() => loop.update((l) => !l)}
                />
                <Button
                  label={`${rate()}×`}
                  variant="ghost"
                  size="xs"
                  onPress={cycleRate}
                />
              </View>
              <View class="flex-row items-center gap-3">
                <If when={videoSize()}>
                  {(sz) => (
                    <Text class="text-xs text-muted-foreground tabular-nums">
                      {sz().width} × {sz().height}
                    </Text>
                  )}
                </If>
                <Text class="text-xs font-medium text-foreground tabular-nums">
                  {formatMediaTime(currentTime())} / {formatMediaTime(duration())}
                </Text>
              </View>
            </View>
          </View>
        }
      >
        {(err) => (
          <View class="flex-1 items-center justify-center gap-4 p-8">
            <View class="size-20 items-center justify-center rounded-2xl border border-border bg-card">
              <Icon name="film" size={40} tone="media" />
            </View>
            <View class="items-center gap-1">
              <Text class="text-sm font-semibold text-foreground">{props.name}</Text>
              <Text class="text-xs text-muted-foreground">{err()}</Text>
            </View>
            <Button
              label="Open with default app"
              icon="external-link"
              variant="outline"
              size="sm"
              onPress={props.onOpenExternal}
            />
          </View>
        )}
      </If>
    </View>
  );
}

function AudioPreviewBody(props: {
  path: string;
  name: string;
  size: number;
  kind: string;
  fileUrl: string;
  onOpenExternal: () => void;
}) {
  let player: AudioPlayer | null = null;
  const playing = signal(false);
  const duration = signal(0);
  const currentTime = signal(0);
  const volume = signal(0.85);
  const muted = signal(false);
  const loop = signal(false);
  const rateIdx = signal(1); // 1x
  const errorMsg = signal<string | null>(null);

  const disposePlayer = () => {
    if (!player) return;
    const p = player;
    player = null;
    try {
      p.pause();
      p.dispose();
    } catch {
      // Ignore already-disposed player
    }
  };

  cleanup(() => disposePlayer());

  effect(() => {
    const url = props.fileUrl;
    disposePlayer();
    playing.set(false);
    duration.set(0);
    currentTime.set(0);
    errorMsg.set(null);
    if (!url) return;

    try {
      const next = new AudioPlayer(url, {
        volume: muted() ? 0 : volume(),
        rate: MEDIA_RATES[rateIdx()] ?? 1,
        loop: loop(),
      });
      player = next;

      next.on("load", (e) => {
        if (player !== next) return;
        duration.set(Number.isFinite(e.duration) ? e.duration : 0);
      });
      next.on("progress", (e) => {
        if (player !== next) return;
        if (Number.isFinite(e.currentTime)) currentTime.set(e.currentTime);
        if (Number.isFinite(e.duration) && e.duration > 0) duration.set(e.duration);
      });
      next.on("end", () => {
        if (player !== next) return;
        playing.set(false);
      });
      next.on("error", (e) => {
        if (player !== next) return;
        playing.set(false);
        errorMsg.set(e.message || `Audio decode error (${e.code})`);
      });

      next.preload();
      playing.set(true);
      void next.play().catch((err) => {
        if (player !== next) return;
        playing.set(false);
        errorMsg.set(err instanceof Error ? err.message : String(err));
      });
    } catch (err) {
      errorMsg.set(err instanceof Error ? err.message : String(err));
    }
  });

  const rate = () => MEDIA_RATES[rateIdx()] ?? 1;

  const togglePlay = () => {
    if (!player) return;
    if (playing()) {
      player.pause();
      playing.set(false);
    } else {
      if (duration() > 0 && currentTime() >= duration() - 0.1) {
        player.seek(0);
        currentTime.set(0);
      }
      playing.set(true);
      void player.play().catch((err) => {
        playing.set(false);
        errorMsg.set(err instanceof Error ? err.message : String(err));
      });
    }
  };

  const seekTo = (secs: number) => {
    const dur = duration();
    const clamped = Math.max(0, dur > 0 ? Math.min(dur, secs) : Math.max(0, secs));
    currentTime.set(clamped);
    try {
      player?.seek(clamped);
    } catch {
      // Ignore seek before ready
    }
  };

  const applyVolume = (nextVol: number) => {
    const clamped = Math.max(0, Math.min(1, nextVol));
    volume.set(clamped);
    muted.set(clamped === 0);
    if (player) player.volume = clamped;
  };

  const toggleMute = () => {
    const nextMuted = !muted();
    muted.set(nextMuted);
    if (player) player.volume = nextMuted ? 0 : volume();
  };

  const toggleLoop = () => {
    const nextLoop = !loop();
    loop.set(nextLoop);
    if (player) player.loop = nextLoop;
  };

  const cycleRate = () => {
    const nextIdx = (rateIdx() + 1) % MEDIA_RATES.length;
    rateIdx.set(nextIdx);
    if (player) player.rate = MEDIA_RATES[nextIdx];
  };

  return (
    <View testID="audio-preview" class="flex-1 items-center justify-center p-8">
      <View class="w-[520px] max-w-[94%] gap-6 rounded-2xl border border-border bg-card p-6 shadow-lg">
        {/* Track artwork & metadata */}
        <View class="flex-row items-center gap-4">
          <View
            class={`size-16 shrink-0 items-center justify-center rounded-2xl border ${
              playing() ? "border-primary/50 bg-primary/12" : "border-border bg-muted/60"
            }`}
          >
            <Icon name="music" size={30} tone={playing() ? "primary" : "media"} />
          </View>
          <View class="flex-1 min-w-0 gap-1">
            <Text class="truncate text-base font-semibold text-foreground">{props.name}</Text>
            <Text class="text-xs text-muted-foreground tabular-nums">
              {props.kind} • {formatBytes(props.size)}
              {duration() > 0 ? ` • ${formatMediaTime(duration())}` : ""}
            </Text>
          </View>
        </View>

        <If
          when={errorMsg()}
          else={
            <>
              {/* Scrubber bar */}
              <View class="gap-1.5">
                <Slider
                  accessibilityLabel="Playback position"
                  value={currentTime()}
                  min={0}
                  max={Math.max(1, duration())}
                  step={0.1}
                  disabled={duration() <= 0}
                  onChange={({ value }) => {
                    const v = typeof value === "number" ? value : value[0];
                    seekTo(v);
                  }}
                  trackClass="h-5 justify-center"
                  indicatorClass="h-1.5 rounded-full bg-muted"
                  rangeClass="rounded-full bg-primary"
                  thumbClass="size-3.5 rounded-full border-2 border-primary bg-background shadow-sm"
                />
                <View class="flex-row items-center justify-between">
                  <Text class="text-xs text-muted-foreground tabular-nums">
                    {formatMediaTime(currentTime())}
                  </Text>
                  <Text class="text-xs text-muted-foreground tabular-nums">
                    {formatMediaTime(duration())}
                  </Text>
                </View>
              </View>

              {/* Transport controls */}
              <View class="flex-row items-center justify-between gap-2">
                <View class="flex-row items-center gap-1">
                  <IconButton
                    icon="repeat"
                    size="sm"
                    accessibilityLabel="Loop audio"
                    tooltip={loop() ? "Loop on" : "Loop off"}
                    selected={loop()}
                    onPress={toggleLoop}
                  />
                  <Button
                    label={`${rate()}×`}
                    variant="ghost"
                    size="xs"
                    onPress={cycleRate}
                  />
                </View>

                <View class="flex-row items-center gap-2">
                  <IconButton
                    icon="rotate-ccw"
                    size="sm"
                    accessibilityLabel="Seek back 10 seconds"
                    tooltip="Back 10s"
                    onPress={() => seekTo(currentTime() - 10)}
                  />
                  <Button
                    label={playing() ? "Pause" : "Play"}
                    icon={playing() ? "pause" : "play"}
                    variant="primary"
                    size="md"
                    testID="audio-play-toggle"
                    onPress={togglePlay}
                  />
                  <IconButton
                    icon="rotate-cw"
                    size="sm"
                    accessibilityLabel="Seek forward 10 seconds"
                    tooltip="Forward 10s"
                    onPress={() => seekTo(currentTime() + 10)}
                  />
                </View>

                <View class="w-28 flex-row items-center gap-1.5">
                  <IconButton
                    icon={muted() ? "volume-x" : "volume-2"}
                    size="xs"
                    accessibilityLabel={muted() ? "Unmute audio" : "Mute audio"}
                    tooltip={muted() ? "Unmute" : "Mute"}
                    onPress={toggleMute}
                  />
                  <Slider
                    accessibilityLabel="Volume"
                    value={muted() ? 0 : Math.round(volume() * 100)}
                    min={0}
                    max={100}
                    step={1}
                    onChange={({ value }) => {
                      const v = typeof value === "number" ? value : value[0];
                      applyVolume(v / 100);
                    }}
                    class="flex-1"
                    trackClass="h-5 justify-center"
                    indicatorClass="h-1.5 rounded-full bg-muted"
                    rangeClass="rounded-full bg-primary"
                    thumbClass="size-3 rounded-full border-2 border-primary bg-background"
                  />
                </View>
              </View>
            </>
          }
        >
          {(err) => (
            <View class="items-center gap-3 rounded-xl border border-border bg-background/60 p-4">
              <Text class="text-xs text-muted-foreground">{err()}</Text>
              <Button
                label="Open with default app"
                icon="external-link"
                variant="outline"
                size="sm"
                onPress={props.onOpenExternal}
              />
            </View>
          )}
        </If>
      </View>
    </View>
  );
}

export function QuickLookModal() {
  const imageDims = signal<Record<string, { width: number; height: number }>>({});
  const imageFailed = signal<Record<string, boolean>>({});
  const codeWrap = signal(false);

  const previewRes = resource(
    () => quickLookEntry()?.path,
    async (path) => FilePreview.inspect(path, TEXT_PREVIEW_LIMIT_BYTES),
  );

  const canStep = () => visibleEntries().length > 1;

  return (
    <BaseDialog
      open={quickLookEntry() !== null}
      onOpenChange={(e) => {
        if (!e.open) closeQuickLook();
      }}
      accessibilityLabel={quickLookEntry()?.name ?? "Quick Look"}
      animation="fade"
      backdropClass={platform.desktop ? "bg-black/35" : "bg-black/55"}
      class="m-auto w-[860px] max-w-[92%] h-[620px] max-h-[88%] overflow-hidden rounded-xl border border-border bg-popover shadow-2xl"
    >
      <If when={quickLookEntry()}>
        {(entry) => (
          <View
            testID="quick-look-modal"
            focusable
            class="flex-1 min-h-0 focus-visible:outline-none"
          >
            {/* Header bar */}
            <View class="h-12 flex-row items-center justify-between gap-3 border-b border-border bg-card px-4">
              <View class="flex-1 min-w-0 flex-row items-center gap-2 overflow-hidden">
                <View class="shrink-0">
                  <FileEntryIcon entry={entry()} size={18} />
                </View>
                <Text class="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">
                  {entry().name}
                </Text>
                <View class="shrink-0 flex-row items-center gap-2">
                  <Badge label={kindLabel(entry())} />
                  <If when={!entry().isDir}>
                    <Text class="text-xs text-muted-foreground tabular-nums">
                      {formatBytes(entry().size)}
                    </Text>
                  </If>
                  <If when={previewRes()?.mode === "directory"}>
                    <Text class="text-xs text-muted-foreground tabular-nums">
                      {previewRes()?.childCount ?? 0} items
                    </Text>
                  </If>
                  <If when={previewRes()?.mode === "archive"}>
                    <Text class="text-xs text-muted-foreground tabular-nums">
                      {previewRes()?.archiveTotalEntries ?? 0} entries
                    </Text>
                  </If>
                  <If when={previewRes()?.mode === "pdf" && (previewRes()?.pdfPageCount ?? 1) === 1}>
                    <Text class="text-xs text-muted-foreground tabular-nums">1 page</Text>
                  </If>
                  <If
                    when={
                      (previewRes()?.lineCount ?? 0) > 0 &&
                      previewRes()?.mode !== "table"
                    }
                  >
                    <Text class="text-xs text-muted-foreground tabular-nums">
                      {previewRes()?.lineCount} lines
                    </Text>
                  </If>
                  <If when={imageDims()[entry().path]}>
                    {(dims) => (
                      <Text class="text-xs text-muted-foreground tabular-nums">
                        {dims().width} × {dims().height} px
                      </Text>
                    )}
                  </If>
                </View>
              </View>

              <View class="shrink-0 flex-row items-center gap-1">
                <If when={canStep()}>
                  <IconButton
                    icon="arrow-left"
                    size="sm"
                    accessibilityLabel="Previous item"
                    tooltip="Previous item"
                    shortcut="Left"
                    onPress={() => stepQuickLook(-1)}
                  />
                  <IconButton
                    icon="arrow-right"
                    size="sm"
                    accessibilityLabel="Next item"
                    tooltip="Next item"
                    shortcut="Right"
                    onPress={() => stepQuickLook(1)}
                  />
                </If>
                  <If when={previewRes()?.mode === "code" || previewRes()?.mode === "text"}>
                    <Button
                      label="Wrap"
                      variant="outline"
                      size="xs"
                      selected={codeWrap()}
                      onPress={() => codeWrap.update((w) => !w)}
                    />
                  </If>
                  <Button
                    label="Open"
                  icon={entry().isDir ? "folder" : "external-link"}
                  variant="outline"
                  size="sm"
                  onPress={() => {
                    const target = entry();
                    closeQuickLook();
                    openEntry(target);
                  }}
                />
                <IconButton
                  icon="x"
                  size="sm"
                  accessibilityLabel="Close Quick Look"
                  tooltip="Close"
                  shortcut="Esc"
                  onPress={closeQuickLook}
                />
              </View>
            </View>

            {/* Preview Body */}
            <View class="flex-1 min-h-0 bg-background">
              <If
                when={previewRes.state() === "pending" && !previewRes()}
                else={
                  <If
                    when={previewRes()?.mode === "image" && !imageFailed()[entry().path]}
                    else={
                      <If
                        when={previewRes()?.mode === "video"}
                        else={
                          <If
                            when={previewRes()?.mode === "audio"}
                            else={
                              <If
                                when={previewRes()?.mode === "pdf"}
                                else={
                                  <If
                                    when={previewRes()?.mode === "model3d" && previewRes()?.model3d !== null}
                                    else={
                                      <If
                                        when={previewRes()?.mode === "archive"}
                                        else={
                                          <If
                                            when={
                                              previewRes()?.mode === "table" &&
                                              previewRes()?.table !== null
                                            }
                                            else={
                                              <If
                                                when={
                                                  previewRes()?.mode === "markdown" ||
                                                  previewRes()?.mode === "code" ||
                                                  previewRes()?.mode === "text"
                                                }
                                                else={
                                                  /* Folder / Binary summary card */
                                                  <View class="flex-1 items-center justify-center gap-4 p-8">
                                                    <View class="size-24 items-center justify-center rounded-2xl bg-card border border-border">
                                                      <FileEntryIcon entry={entry()} size={52} />
                                                    </View>
                                                    <View class="items-center gap-1">
                                                      <Text class="text-base font-semibold text-foreground">
                                                        {entry().name}
                                                      </Text>
                                                      <Text class="text-xs text-muted-foreground">
                                                        {kindLabel(entry())}
                                                        {entry().isDir
                                                          ? ` • ${previewRes()?.childCount ?? 0} items`
                                                          : ` • ${formatBytes(entry().size)}`}
                                                        {` • Modified ${formatDate(entry().modifiedMs)}`}
                                                      </Text>
                                                      <Text class="select-text pt-1 font-mono text-xs text-muted-foreground">
                                                        {entry().path}
                                                      </Text>
                                                    </View>
                                                  </View>
                                                }
                                              >
                                                {/* Markdown or Syntax-Highlighted Code / Text with Line Numbers */}
                                                <If
                                                  when={previewRes()?.mode === "markdown"}
                                                  else={
                                                    <View class="flex-1 min-h-0">
                                                      <If when={previewRes()?.truncated}>
                                                        <View class="h-7 flex-row items-center border-b border-border bg-card px-4">
                                                          <Text class="text-xs text-muted-foreground">
                                                            Showing first 512 KB of{" "}
                                                            {formatBytes(entry().size)}
                                                          </Text>
                                                        </View>
                                                      </If>
                                                      <Editor
                                                        value={previewRes()?.content ?? ""}
                                                        language={previewRes()?.language || entry().name}
                                                        readOnly
                                                        lineNumbers
                                                        softWrap={codeWrap()}
                                                        folding
                                                        indentGuides
                                                        activeLine={false}
                                                        scrollBeyondLastLine={false}
                                                        fontSize={12.5}
                                                        lineHeight={19}
                                                        class="flex-1"
                                                      />
                                                    </View>
                                                  }
                                                >
                                                  <Scroll class="flex-1" contentClass="p-5">
                                                    <TextView
                                                      markdown={previewRes()?.content ?? ""}
                                                      selectable
                                                      class="text-foreground"
                                                    />
                                                  </Scroll>
                                                </If>
                                              </If>
                                            }
                                          >
                                            <TablePreviewBody table={previewRes()!.table!} />
                                          </If>
                                        }
                                      >
                                        <ArchivePreviewBody
                                          archivePath={entry().path}
                                          thumbnailUrl={previewRes()?.fileUrl ?? ""}
                                          entries={previewRes()?.archiveEntries ?? []}
                                          totalEntries={previewRes()?.archiveTotalEntries ?? 0}
                                          truncated={previewRes()?.truncated ?? false}
                                        />
                                      </If>
                                    }
                                  >
                                    <Model3dViewer model={previewRes()!.model3d!} />
                                  </If>
                                }
                              >
                                <PdfPreviewBody
                                  path={entry().path}
                                  initialUrl={previewRes()?.fileUrl ?? ""}
                                  pageCount={previewRes()?.pdfPageCount ?? 1}
                                />
                              </If>
                            }
                          >
                            <AudioPreviewBody
                              path={entry().path}
                              name={entry().name}
                              size={entry().size}
                              kind={kindLabel(entry())}
                              fileUrl={previewRes()?.fileUrl ?? ""}
                              onOpenExternal={() => {
                                const target = entry();
                                closeQuickLook();
                                openEntry(target);
                              }}
                            />
                          </If>
                        }
                      >
                        <VideoPreviewBody
                          path={entry().path}
                          name={entry().name}
                          fileUrl={previewRes()?.fileUrl ?? ""}
                          onOpenExternal={() => {
                            const target = entry();
                            closeQuickLook();
                            openEntry(target);
                          }}
                        />
                      </If>
                    }
                  >
                    {/* Full-size Image Preview */}
                    <View class="flex-1 items-center justify-center p-4">
                      <Image
                        src={previewRes()?.fileUrl ?? ""}
                        onLoad={({ size }) => {
                          const p = entry().path;
                          if (size.width > 0 && size.height > 0) {
                            imageDims.update((m) => ({ ...m, [p]: size }));
                          }
                        }}
                        onError={() => {
                          const p = entry().path;
                          imageFailed.update((m) => ({ ...m, [p]: true }));
                        }}
                        class="size-full object-contain"
                      />
                    </View>
                  </If>
                }
              >
                <View class="flex-1 items-center justify-center">
                  <Text class="text-sm text-muted-foreground">Loading preview…</Text>
                </View>
              </If>
            </View>
          </View>
        )}
      </If>
    </BaseDialog>
  );
}
