import { Image, platform, resource, Scroll, signal, Text, View } from "nsh";
import { Dialog as BaseDialog, TextView } from "nsh/base";
import { FilePreview, type ArchiveEntryInfo, type TablePreview } from "file-preview";
import { formatBytes, formatDate, kindLabel } from "../format";
import {
  closeQuickLook,
  openEntry,
  quickLookEntry,
  stepQuickLook,
  visibleEntries,
} from "../store";
import { Badge, Button, Icon, IconButton } from "../ui";
import { FileEntryIcon } from "./FileEntryIcon";

function ArchivePreviewBody(props: {
  entries: ArchiveEntryInfo[];
  totalEntries: number;
  truncated: boolean;
}) {
  return (
    <View class="flex-1 min-h-0">
      <View class="h-8 flex-row items-center justify-between border-b border-border bg-card px-4">
        <Text class="text-xs font-medium text-muted-foreground">
          Archive contents ({props.totalEntries}{" "}
          {props.totalEntries === 1 ? "entry" : "entries"})
        </Text>
        <If when={props.truncated}>
          <Text class="text-xs text-muted-foreground">
            Showing first {props.entries.length}
          </Text>
        </If>
      </View>
      <Scroll class="flex-1" contentClass="p-2 gap-0.5">
        <Each of={props.entries} key={(item) => item.name}>
          {(item) => (
            <View class="h-7 flex-row items-center gap-2 rounded-(--radius) px-2.5 hover:bg-muted/60">
              <Icon
                name={item().isDir ? "folder" : "file"}
                size={14}
                tone={item().isDir ? "folder" : "muted"}
              />
              <Text class="flex-1 truncate font-mono text-xs text-foreground">
                {item().name}
              </Text>
              <Text class="text-xs text-muted-foreground tabular-nums">
                {item().isDir ? "—" : formatBytes(item().size)}
              </Text>
            </View>
          )}
        </Each>
      </Scroll>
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
      class="m-auto w-[840px] max-w-[92%] h-[600px] max-h-[86%] overflow-hidden rounded-xl border border-border bg-popover shadow-2xl"
    >
      <If when={quickLookEntry()}>
        {(entry) => (
          <View testID="quick-look-modal" class="flex-1 min-h-0">
            {/* Header bar */}
            <View class="h-12 flex-row items-center justify-between gap-3 border-b border-border bg-card px-4">
              <View class="flex-1 min-w-0 flex-row items-center gap-2.5">
                <FileEntryIcon entry={entry()} size={18} />
                <Text class="truncate text-sm font-semibold text-foreground">
                  {entry().name}
                </Text>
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

              <View class="flex-row items-center gap-1">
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
                        when={previewRes()?.mode === "archive"}
                        else={
                          <If
                            when={previewRes()?.mode === "table" && previewRes()?.table !== null}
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
                                {/* Markdown or Code / Plain Text */}
                                <Scroll class="flex-1" contentClass="p-5">
                                  <If
                                    when={previewRes()?.mode === "markdown"}
                                    else={
                                      <View class="gap-2">
                                        <If when={previewRes()?.truncated}>
                                          <Text class="text-xs text-muted-foreground">
                                            Showing first 128 KB of {formatBytes(entry().size)}
                                          </Text>
                                        </If>
                                        <Text class="select-text font-mono text-xs text-foreground">
                                          {previewRes()?.content ?? ""}
                                        </Text>
                                      </View>
                                    }
                                  >
                                    <TextView
                                      markdown={previewRes()?.content ?? ""}
                                      selectable
                                      class="text-foreground"
                                    />
                                  </If>
                                </Scroll>
                              </If>
                            }
                          >
                            <TablePreviewBody table={previewRes()!.table!} />
                          </If>
                        }
                      >
                        <ArchivePreviewBody
                          entries={previewRes()?.archiveEntries ?? []}
                          totalEntries={previewRes()?.archiveTotalEntries ?? 0}
                          truncated={previewRes()?.truncated ?? false}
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
