import { Image, Scroll, signal, Text, View } from "nsh";
import {
  folderTitleFromPath,
  formatBytes,
  formatDate,
  isPreviewableImage,
  kindLabel,
  pathToFileUrl,
} from "../format";
import { FileEntryIcon } from "./FileEntryIcon";
import {
  currentPath,
  openEntry,
  openQuickLook,
  primarySelectedEntry,
  rawEntries,
  selectedEntries,
  textPreview,
  textPreviewState,
} from "../store";
import { Badge, Button, Icon, Separator } from "../ui";

function PropertyRow(props: { label: string; value: string; mono?: boolean }) {
  return (
    <View class="gap-0.5">
      <Text class="text-xs text-muted-foreground">{props.label}</Text>
      <Text
        class={`select-text line-clamp-3 text-xs text-foreground ${props.mono ? "font-mono" : ""}`}
      >
        {props.value}
      </Text>
    </View>
  );
}

export function DetailsPane() {
  const imageMeta = signal<Record<string, { width: number; height: number }>>({});
  const imageFailed = signal<Record<string, boolean>>({});

  const folderCount = () => rawEntries().filter((e) => e.isDir).length;
  const fileCount = () => rawEntries().filter((e) => !e.isDir).length;
  const totalBytes = () =>
    rawEntries().reduce((acc, e) => acc + (e.isDir ? 0 : e.size), 0);

  return (
    <Scroll class="flex-1 bg-card" contentClass="p-4 gap-4">
      <If
        when={primarySelectedEntry()}
        else={
          /* Current directory summary when nothing is selected */
          <View class="gap-4">
            <View class="items-center gap-2 pt-2">
              <View class="size-16 items-center justify-center rounded-xl bg-muted/60">
                <Icon name="folder" size={34} tone="folder" />
              </View>
              <Text class="text-center text-sm font-semibold text-foreground">
                {folderTitleFromPath(currentPath())}
              </Text>
              <Badge label="Current folder" />
            </View>
            <Separator />
            <View class="gap-3">
              <PropertyRow label="Location" value={currentPath()} mono />
              <PropertyRow
                label="Contents"
                value={`${folderCount()} folders, ${fileCount()} files`}
              />
              <PropertyRow label="Files total size" value={formatBytes(totalBytes())} />
            </View>
          </View>
        }
      >
        {(entry) => {
          const extraCount = () => selectedEntries().length - 1;
          return (
            <View class="gap-4">
              {/* Header icon / image thumbnail & name */}
              <View class="items-center gap-2 pt-2">
                <If
                  when={isPreviewableImage(entry()) && !imageFailed()[entry().path]}
                  else={
                    <View class="size-16 items-center justify-center rounded-xl bg-muted/60">
                      <FileEntryIcon entry={entry()} size={34} />
                    </View>
                  }
                >
                  <View
                    testID="details-image-preview"
                    class="h-44 w-full items-center justify-center overflow-hidden rounded-lg border border-border bg-background p-2"
                  >
                    <Image
                      src={pathToFileUrl(entry().path)}
                      onLoad={({ size }) => {
                        const p = entry().path;
                        if (size.width > 0 && size.height > 0) {
                          imageMeta.update((m) => ({ ...m, [p]: size }));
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
                <Text
                  class="select-text text-center text-sm font-semibold text-foreground"
                >
                  {entry().name}
                </Text>
                <View class="flex-row items-center gap-1.5">
                  <Badge label={kindLabel(entry())} />
                  <If when={extraCount() > 0}>
                    <Badge label={`+${extraCount()} more`} />
                  </If>
                </View>
              </View>

              <View class="flex-row gap-2">
                <Button
                  label="Quick Look"
                  icon="eye"
                  variant="outline"
                  size="sm"
                  class="flex-1"
                  onPress={() => openQuickLook(entry())}
                />
                <Button
                  label="Open"
                  icon={entry().isDir ? "folder" : "external-link"}
                  variant="secondary"
                  size="sm"
                  class="flex-1"
                  onPress={() => openEntry(entry())}
                />
              </View>

              <Separator />

              {/* Metadata */}
              <View class="gap-3">
                <If when={imageMeta()[entry().path]}>
                  {(dims) => (
                    <PropertyRow
                      label="Dimensions"
                      value={`${dims().width} × ${dims().height} px`}
                    />
                  )}
                </If>
                <If when={!entry().isDir}>
                  <PropertyRow label="Size" value={formatBytes(entry().size)} />
                </If>
                <PropertyRow label="Date modified" value={formatDate(entry().modifiedMs)} />
                <PropertyRow label="Path" value={entry().path} mono />
              </View>

              {/* Quick text preview for code/document files */}
              <If when={!entry().isDir && (textPreview() || textPreviewState() === "pending")}>
                <View class="gap-2">
                  <Separator />
                  <View class="flex-row items-center justify-between">
                    <Text class="text-xs font-medium text-muted-foreground">Preview</Text>
                    <If when={textPreview()?.truncated}>
                      <Text class="text-xs text-muted-foreground">First 8 KB</Text>
                    </If>
                  </View>
                  <If
                    when={textPreviewState() === "pending" && !textPreview()}
                    else={
                      <If
                        when={textPreview()?.isBinary}
                        else={
                          <View class="max-h-64 rounded-(--radius) border border-border bg-background p-2.5 overflow-hidden">
                            <Text
                              class="select-text font-mono text-xs text-foreground"
                            >
                              {textPreview()?.content ?? ""}
                            </Text>
                          </View>
                        }
                      >
                        <Text class="text-xs text-muted-foreground">
                          Binary file — preview unavailable.
                        </Text>
                      </If>
                    }
                  >
                    <Text class="text-xs text-muted-foreground">Reading preview…</Text>
                  </If>
                </View>
              </If>
            </View>
          );
        }}
      </If>
    </Scroll>
  );
}
