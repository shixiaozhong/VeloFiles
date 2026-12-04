import { TablePreviewBody } from "./TablePreview";
import { computed, effect, Image, resource, Scroll, signal, Text, View } from "nsh";
import { Button as BaseButton, Editor, TextView } from "nsh/base";
import { FilePreview, type ArchiveEntryInfo } from "file-preview";
import { OsShell } from "os-shell";
import { formatBytes } from "../../format";
import { Badge, Button, ContextMenu, Icon, MenuItem, MOTION_CLASSES, type IconName } from "../../ui";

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

interface VisibleArchiveRow {
  id: string;
  label: string;
  depth: number;
  isDir: boolean;
  size: number;
  rawName: string;
}

function buildArchiveTree(entries: ArchiveEntryInfo[]): ArchiveTreeNode[] {
  const roots: ArchiveTreeNode[] = [];
  const dirMap = new Map<string, ArchiveTreeNode>();

  const ensureDir = (dirPath: string): ArchiveTreeNode => {
    const existing = dirMap.get(dirPath);
    if (existing) return existing;
    const parts = dirPath.split("/");
    const label = parts[parts.length - 1];
    const id = `dir:${dirPath}`;
    const node: ArchiveTreeNode = {
      id,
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
    const id = `file:${entry.name}`;
    const fileNode: ArchiveTreeNode = {
      id,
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

export function ArchivePreviewBody(props: {
  archivePath: string;
  textLimit: number;
  thumbnailUrl: string;
  entries: ArchiveEntryInfo[];
  totalEntries: number;
  truncated: boolean;
}) {
  const selectedName = signal<string | null>(null);
  const selectedTreeId = signal<string | null>(null);
  const expandedIds = signal<string[]>([]);
  const entryWrap = signal(false);
  let lastClickId = "";
  let lastClickAt = 0;

  const treeRoots = computed(() => buildArchiveTree(props.entries));

  const toggleExpand = (id: string) => {
    expandedIds.update((list) =>
      list.includes(id) ? list.filter((item) => item !== id) : [...list, id],
    );
  };

  const visibleRows = computed<VisibleArchiveRow[]>(() => {
    const expandedSet = new Set(expandedIds());
    const out: VisibleArchiveRow[] = [];
    const visit = (nodes: ArchiveTreeNode[], depth: number) => {
      for (const node of nodes) {
        out.push({
          id: node.id,
          label: node.label,
          depth,
          isDir: node.isDir,
          size: node.size,
          rawName: node.rawName,
        });
        if (node.isDir && expandedSet.has(node.id) && node.children.length > 0) {
          visit(node.children, depth + 1);
        }
      }
    };
    visit(treeRoots(), 0);
    return out;
  });

  effect(() => {
    props.archivePath;
    selectedName.set(null);
    selectedTreeId.set(null);
    expandedIds.set([]);
    lastClickId = "";
    lastClickAt = 0;
  });

  const entryRes = resource(
    () => {
      const name = selectedName();
      if (!name) return undefined;
      return { archivePath: props.archivePath, entryName: name };
    },
    async (req) =>
      FilePreview.inspectArchiveEntry(req.archivePath, req.entryName, props.textLimit),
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
      {/* Left pane: flat reactive archive contents tree */}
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
        <Scroll class="flex-1 min-h-0" contentClass="p-1.5 gap-0.5">
          <Each of={visibleRows()} key={(row) => row.id}>
            {(row) => {
              const isSelected = () => selectedTreeId() === row().id;
              const isExpanded = () => expandedIds().includes(row().id);
              const isActive = () => !row().isDir && selectedName() === row().rawName;

              return (
                <If
                  when={!row().isDir}
                  else={
                    <BaseButton
                      selected={isSelected()}
                      accessibilityLabel={row().label}
                      onPress={() => {
                        selectedTreeId.set(row().id);
                        toggleExpand(row().id);
                      }}
                      style={{ paddingLeft: 8 + row().depth * 14 }}
                      class={`min-h-7 flex-row items-center gap-1.5 rounded-(--radius) pe-2 py-1 focus-visible:outline-none ${
                        isSelected()
                          ? "bg-accent"
                          : "hover:bg-muted active:bg-accent"
                      } ${MOTION_CLASSES.hoverWash}`}
                    >
                      <View class="w-3.5 shrink-0 items-center justify-center">
                        <Icon
                          name={isExpanded() ? "chevron-down" : "chevron-right"}
                          size={12}
                          tone="muted"
                        />
                      </View>
                      <Icon
                        name={archiveEntryIcon(true, row().label)}
                        size={14}
                        tone="folder"
                      />
                      <Text class="flex-1 truncate text-xs font-medium text-foreground">
                        {row().label}
                      </Text>
                    </BaseButton>
                  }
                >
                  <ContextMenu
                    trigger={
                      <BaseButton
                        selected={isActive()}
                        accessibilityLabel={row().label}
                        onPress={() => {
                          const id = row().id;
                          const rawName = row().rawName;
                          const now = Date.now();
                          selectedTreeId.set(id);
                          openError.set("");
                          selectedName.set(rawName);
                          if (lastClickId === id && now - lastClickAt <= 350) {
                            lastClickId = "";
                            lastClickAt = 0;
                            void openArchiveItemExternally(rawName, false);
                          } else {
                            lastClickId = id;
                            lastClickAt = now;
                          }
                        }}
                        style={{ paddingLeft: 8 + row().depth * 14 }}
                        class={`min-h-7 flex-row items-center gap-1.5 rounded-(--radius) pe-2 py-1 focus-visible:outline-none ${
                          isActive()
                            ? "bg-accent"
                            : "hover:bg-muted active:bg-accent"
                        } ${MOTION_CLASSES.hoverWash}`}
                      >
                        <View class="w-3.5 shrink-0" />
                        <Icon
                          name={archiveEntryIcon(false, row().label)}
                          size={14}
                          tone={isActive() ? "primary" : "muted"}
                        />
                        <Text
                          class={`flex-1 truncate text-xs ${
                            isActive() ? "font-medium text-foreground" : "text-foreground"
                          }`}
                        >
                          {row().label}
                        </Text>
                        <Text class="shrink-0 text-xs text-muted-foreground tabular-nums">
                          {formatBytes(row().size)}
                        </Text>
                      </BaseButton>
                    }
                  >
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
