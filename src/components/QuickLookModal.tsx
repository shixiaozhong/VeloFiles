import { Image, platform, resource, Scroll, signal, Text, View } from "nsh";
import { Dialog as BaseDialog, TextView } from "nsh/base";
import { FileSystem, type FileEntry } from "explorer-fs";
import {
  formatBytes,
  formatDate,
  isPreviewableImage,
  kindLabel,
  pathToFileUrl,
} from "../format";
import {
  closeQuickLook,
  openEntry,
  quickLookEntry,
  stepQuickLook,
  visibleEntries,
} from "../store";
import { Badge, Button, IconButton } from "../ui";
import { FileEntryIcon } from "./FileEntryIcon";

function isMarkdown(entry: FileEntry): boolean {
  const ext = entry.extension.toLowerCase();
  return !entry.isDir && (ext === "md" || ext === "mdx");
}

function shouldLoadText(entry: FileEntry): boolean {
  if (entry.isDir || entry.size === 0) return false;
  if (isPreviewableImage(entry)) return false;
  return (
    entry.kind !== "audio" &&
    entry.kind !== "video" &&
    entry.kind !== "archive" &&
    entry.kind !== "executable"
  );
}

export function QuickLookModal() {
  const imageDims = signal<Record<string, { width: number; height: number }>>({});
  const imageFailed = signal<Record<string, boolean>>({});

  const textRes = resource(
    () => {
      const entry = quickLookEntry();
      if (!entry || !shouldLoadText(entry)) return undefined;
      return entry.path;
    },
    async (path) => FileSystem.readTextPreview(path, 128 * 1024),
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
      class="m-auto w-[800px] max-w-[92%] h-[580px] max-h-[86%] overflow-hidden rounded-xl border border-border bg-popover shadow-2xl"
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
                when={isPreviewableImage(entry()) && !imageFailed()[entry().path]}
                else={
                  <If
                    when={shouldLoadText(entry())}
                    else={
                      /* Folder / Binary / Media summary card */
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
                            {!entry().isDir ? ` • ${formatBytes(entry().size)}` : ""}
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
                    <If
                      when={textRes.state() === "pending" && !textRes()}
                      else={
                        <If
                          when={textRes()?.isBinary}
                          else={
                            <Scroll class="flex-1" contentClass="p-5">
                              <If
                                when={isMarkdown(entry())}
                                else={
                                  <View class="gap-2">
                                    <If when={textRes()?.truncated}>
                                      <Text class="text-xs text-muted-foreground">
                                        Showing first 128 KB of {formatBytes(entry().size)}
                                      </Text>
                                    </If>
                                    <Text class="select-text font-mono text-xs text-foreground">
                                      {textRes()?.content ?? ""}
                                    </Text>
                                  </View>
                                }
                              >
                                <TextView
                                  markdown={textRes()?.content ?? ""}
                                  selectable
                                  class="text-foreground"
                                />
                              </If>
                            </Scroll>
                          }
                        >
                          <View class="flex-1 items-center justify-center gap-2 p-8">
                            <FileEntryIcon entry={entry()} size={48} />
                            <Text class="text-sm font-medium text-foreground">
                              Binary file — text preview unavailable
                            </Text>
                            <Text class="text-xs text-muted-foreground">
                              Use Open to launch with your default application.
                            </Text>
                          </View>
                        </If>
                      }
                    >
                      <View class="flex-1 items-center justify-center">
                        <Text class="text-sm text-muted-foreground">Loading preview…</Text>
                      </View>
                    </If>
                  </If>
                }
              >
                {/* Full-size Image Preview */}
                <View class="flex-1 items-center justify-center p-4">
                  <Image
                    src={pathToFileUrl(entry().path)}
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
            </View>
          </View>
        )}
      </If>
    </BaseDialog>
  );
}
