import { Scroll, Text, View } from "nsh";
import { fileIconFor, folderTitleFromPath, formatBytes, formatDate, kindLabel } from "../format";
import {
  currentPath,
  openEntry,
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
          const icon = () => fileIconFor(entry().kind);
          const extraCount = () => selectedEntries().length - 1;
          return (
            <View class="gap-4">
              {/* Header icon & name */}
              <View class="items-center gap-2 pt-2">
                <View class="size-16 items-center justify-center rounded-xl bg-muted/60">
                  <Icon name={icon().name} size={34} tone={icon().tone} />
                </View>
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

              <Button
                label={entry().isDir ? "Open folder" : "Open file"}
                icon={entry().isDir ? "folder" : "external-link"}
                variant="outline"
                size="sm"
                onPress={() => openEntry(entry())}
              />

              <Separator />

              {/* Metadata */}
              <View class="gap-3">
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
