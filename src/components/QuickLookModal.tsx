import { computed, effect, Image, platform, resource, Scroll, signal, Text, View } from "nsh";
import { Button as BaseButton, Dialog as BaseDialog, Editor, TextView } from "nsh/base";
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

interface ArchiveTreeNode {
  id: string;
  label: string;
  isDir: boolean;
  size: number;
  rawName: string;
  children: ArchiveTreeNode[];
}

interface FlatTreeRow {
  id: string;
  label: string;
  isDir: boolean;
  size: number;
  rawName: string;
  depth: number;
  expanded: boolean;
}

function buildArchiveTree(entries: ArchiveEntryInfo[]): ArchiveTreeNode[] {
  const roots: ArchiveTreeNode[] = [];
  const dirMap = new Map<string, ArchiveTreeNode>();

  const ensureDir = (dirPath: string): ArchiveTreeNode => {
    const existing = dirMap.get(dirPath);
    if (existing) return existing;
    const parts = dirPath.split("/");
    const label = parts[parts.length - 1];
    const node: ArchiveTreeNode = {
      id: `dir:${dirPath}`,
      label,
      isDir: true,
      size: 0,
      rawName: dirPath,
      children: [],
    };
    dirMap.set(dirPath, node);
    if (parts.length === 1) {
      roots.push(node);
    } else {
      const parent = ensureDir(parts.slice(0, -1).join("/"));
      parent.children.push(node);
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
    const fileNode: ArchiveTreeNode = {
      id: `file:${entry.name}`,
      label,
      isDir: false,
      size: entry.size,
      rawName: entry.name,
      children: [],
    };
    if (parts.length === 1) {
      roots.push(fileNode);
    } else {
      const parent = ensureDir(parts.slice(0, -1).join("/"));
      parent.children.push(fileNode);
    }
  }

  const sortNodes = (list: ArchiveTreeNode[]) => {
    list.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      return a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: "base" });
    });
    for (const node of list) {
      if (node.children.length > 0) sortNodes(node.children);
    }
  };
  sortNodes(roots);
  return roots;
}

function ArchivePreviewBody(props: {
  archivePath: string;
  thumbnailUrl: string;
  entries: ArchiveEntryInfo[];
  totalEntries: number;
  truncated: boolean;
}) {
  const selectedName = signal<string | null>(null);
  const expandedDirs = signal<Record<string, boolean>>({});

  const tree = computed(() => buildArchiveTree(props.entries));

  effect(() => {
    props.archivePath;
    selectedName.set(null);
    expandedDirs.set({});
  });

  const visibleRows = computed<FlatTreeRow[]>(() => {
    const exp = expandedDirs();
    const out: FlatTreeRow[] = [];
    const walk = (nodes: ArchiveTreeNode[], depth: number) => {
      for (const node of nodes) {
        const isExpanded = Boolean(exp[node.id]);
        out.push({
          id: node.id,
          label: node.label,
          isDir: node.isDir,
          size: node.size,
          rawName: node.rawName,
          depth,
          expanded: isExpanded,
        });
        if (node.isDir && isExpanded) {
          walk(node.children, depth + 1);
        }
      }
    };
    walk(tree(), 0);
    return out;
  });

  const toggleDir = (id: string) => {
    expandedDirs.update((map) => ({ ...map, [id]: !map[id] }));
  };

  const entryRes = resource(
    () => {
      const name = selectedName();
      if (!name) return undefined;
      return { archivePath: props.archivePath, entryName: name };
    },
    async (req) => FilePreview.inspectArchiveEntry(req.archivePath, req.entryName, 128 * 1024),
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
      {/* Left pane: collapsible folder tree */}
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
        <Scroll class="flex-1" contentClass="p-1.5 gap-0.5">
          <Each of={visibleRows()} key={(row) => row.id}>
            {(row) => {
              const active = () => !row().isDir && selectedName() === row().rawName;
              const rowButton = (
                <BaseButton
                  selected={active()}
                  accessibilityLabel={row().label}
                  onPress={() => {
                    if (row().isDir) {
                      toggleDir(row().id);
                    } else {
                      openError.set("");
                      selectedName.set(row().rawName);
                    }
                  }}
                  class={`min-h-7 flex-row items-center gap-1.5 rounded-(--radius) px-2 py-1 hover:bg-muted active:bg-accent selected:bg-accent focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.hoverWash}`}
                  style={{ paddingLeft: 8 + row().depth * 14 }}
                >
                  <View class="w-3.5 shrink-0 items-center justify-center">
                    <If when={row().isDir}>
                      <Icon
                        name={row().expanded ? "chevron-down" : "chevron-right"}
                        size={12}
                        tone="muted"
                      />
                    </If>
                  </View>
                  <Icon
                    name={archiveEntryIcon(row().isDir, row().label)}
                    size={14}
                    tone={row().isDir ? "folder" : active() ? "primary" : "muted"}
                  />
                  <Text
                    class={`flex-1 truncate text-xs ${
                      row().isDir || active()
                        ? "font-medium text-foreground"
                        : "text-foreground"
                    }`}
                  >
                    {row().label}
                  </Text>
                  <If when={!row().isDir}>
                    <Text class="shrink-0 text-xs text-muted-foreground tabular-nums">
                      {formatBytes(row().size)}
                    </Text>
                  </If>
                </BaseButton>
              );
              return (
                <If when={!row().isDir} else={rowButton}>
                  <ContextMenu trigger={rowButton}>
                    <MenuItem
                      label="Open with default app"
                      icon="external-link"
                      onSelect={() => void openArchiveItemExternally(row().rawName, false)}
                    />
                    <MenuItem
                      label="Open with…"
                      icon="settings"
                      onSelect={() => void openArchiveItemExternally(row().rawName, true)}
                    />
                  </ContextMenu>
                </If>
              );
            }}
          </Each>
        </Scroll>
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
                          : "First 128 KB"
                      }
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
      <Scroll horizontal class="flex-1" contentClass="min-w-full">
        <Scroll class="flex-1" contentClass="min-w-full">
          {/* Header row */}
          <View class="flex-row border-b border-border bg-muted/60 px-2">
            <Each of={props.table.headers.map((h, i) => ({ h, i }))} key={(c) => String(c.i)}>
              {(col) => (
                <View class="w-36 shrink-0 border-r border-border/50 px-2.5 py-2">
                  <Text class="truncate text-xs font-semibold text-foreground">
                    {col().h || `Col ${col().i + 1}`}
                  </Text>
                </View>
              )}
            </Each>
          </View>
          {/* Data rows */}
          <Each of={props.table.rows.map((r, i) => ({ r, i }))} key={(row) => String(row.i)}>
            {(row) => (
              <View
                class={`flex-row border-b border-border/40 px-2 ${
                  row().i % 2 === 1 ? "bg-muted/25" : "bg-background"
                }`}
              >
                <Each of={row().r.map((val, c) => ({ val, c }))} key={(cell) => String(cell.c)}>
                  {(cell) => (
                    <View class="w-36 shrink-0 border-r border-border/30 px-2.5 py-1.5">
                      <Text class="select-text truncate text-xs text-foreground">
                        {cell().val}
                      </Text>
                    </View>
                  )}
                </Each>
              </View>
            )}
          </Each>
        </Scroll>
      </Scroll>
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

export function QuickLookModal() {
  const imageDims = signal<Record<string, { width: number; height: number }>>({});
  const imageFailed = signal<Record<string, boolean>>({});

  const previewRes = resource(
    () => quickLookEntry()?.path,
    async (path) => FilePreview.inspect(path, 128 * 1024),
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
          <View testID="quick-look-modal" class="flex-1 min-h-0">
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
                                                    Showing first 128 KB of{" "}
                                                    {formatBytes(entry().size)}
                                                  </Text>
                                                </View>
                                              </If>
                                              <Editor
                                                value={previewRes()?.content ?? ""}
                                                language={previewRes()?.language || entry().name}
                                                readOnly
                                                lineNumbers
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
