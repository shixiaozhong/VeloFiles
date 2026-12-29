import { dropFeedback, panelStyle, rowFeedback, rowShape } from "../ui/chrome";
// Collapsible bottom File Shelf dock for collecting files across folders before moving or copying.
import { Scroll, signal, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { folderTitleFromPath, formatBytes } from "../format";
import { t } from "../i18n";
import {
  addDroppedUrisToShelf,
  clearShelf,
  closeShelf,
  currentPath,
  isDraggingForShelf,
  isNonDirectoryPath,
  navigateAndSelect,
  removeFromShelf,
  shelfCount,
  shelfItems,
  shelfOpen,
  shelfTotalBytes,
  transferShelfToCurrentDir,
} from "../store";
import {
  Badge,
  Button,
  Icon,
  IconButton,
  Text,
  TooltipBubble,
  TruncatedText,
} from "../ui";
import { createShelfDropTarget, shelfDragValue } from "./fileDrag";
import { FileEntryIcon } from "./FileEntryIcon";

function ShelfDropSurface(props: {
  dropHovered: () => boolean;
  draggingForShelf: () => boolean;
  children: unknown;
}) {
  return (
    <View
      testID="shelf-panel"
      class={`w-full border-t px-3 py-2 gap-2 ${
        props.dropHovered()
          ? dropFeedback()
          : props.draggingForShelf()
            ? dropFeedback(false)
            : "border-border bg-background"
      }`}
    >
      {props.children as any}
    </View>
  );
}

function ShelfCollapsedDropHint(props: { dropHovered: () => boolean }) {
  return (
    <View
      testID="shelf-drag-drop-hint"
      class={`w-full border-t px-3 py-1.5 ${
        props.dropHovered()
          ? dropFeedback()
          : dropFeedback(false)
      }`}
    >
      <View
        style={rowShape()}
        class={`h-8 w-full flex-row items-center justify-center gap-1.5 border border-dashed px-3 ${
          props.dropHovered()
            ? dropFeedback()
            : dropFeedback(false)
        }`}
      >
        <Icon name="inbox" size={13} tone="primary" />
        <Text variant="control" class="font-medium text-primary">
          {props.dropHovered() ? t("shelf.dropToStage") : t("shelf.dropHere")}
        </Text>
      </View>
    </View>
  );
}

export function ShelfPanel() {
  const drop = createShelfDropTarget("shelf:panel");
  const extHovered = signal(false);
  const dropHovered = () => drop.hovered() || extHovered();
  const draggingForShelf = () => isDraggingForShelf();
  const canDropToCurrentDir = () => {
    const dest = currentPath();
    return Boolean(dest) && !isNonDirectoryPath(dest);
  };
  const hasItems = () => shelfCount() > 0;

  // Keep the target mounted before the collapsed hint appears mid-drag.
  return (
    <View
      canDrop={drop.canDrop}
      onDragEnter={drop.enter}
      onDragLeave={drop.leave}
      onDrop={drop.drop}
      onFileDragEnter={() => extHovered.set(true)}
      onFileDragLeave={() => extHovered.set(false)}
      onFileDrop={(e) => {
        extHovered.set(false);
        addDroppedUrisToShelf(e.uris);
      }}
      class="w-full shrink-0"
    >
      <If
        when={shelfOpen()}
        else={
          <If when={draggingForShelf()}>
            <ShelfCollapsedDropHint dropHovered={dropHovered} />
          </If>
        }
      >
        <ShelfDropSurface dropHovered={dropHovered} draggingForShelf={draggingForShelf}>
          <View class="flex-row items-center justify-between gap-2">
            <View class="flex-row items-center gap-1.5 min-w-0">
              <Icon
                name="inbox"
                size={14}
                tone={dropHovered() || draggingForShelf() || hasItems() ? "primary" : "muted"}
              />
              <Text class="font-semibold text-foreground">{t("shelf.title")}</Text>
              <If when={hasItems()}>
                <Badge label={String(shelfCount())} tone="default" />
              </If>
              <If when={shelfTotalBytes() > 0}>
                <Text variant="detail" class="text-muted-foreground tabular-nums">
                  {formatBytes(shelfTotalBytes())}
                </Text>
              </If>
            </View>

            <View class="flex-row items-center gap-1.5 shrink-0">
              <Button
                label={t("shelf.moveHere")}
                icon="folder-input"
                variant="primary"
                size="xs"
                disabled={!hasItems() || !canDropToCurrentDir()}
                testID="shelf-move-here-btn"
                onPress={() => void transferShelfToCurrentDir("move")}
              />
              <Button
                label={t("shelf.copyHere")}
                icon="copy"
                variant="outline"
                size="xs"
                disabled={!hasItems() || !canDropToCurrentDir()}
                testID="shelf-copy-here-btn"
                onPress={() => void transferShelfToCurrentDir("copy")}
              />
              <Button
                label={t("shelf.clear")}
                icon="trash-2"
                variant="ghost"
                size="xs"
                disabled={!hasItems()}
                testID="shelf-clear-btn"
                onPress={clearShelf}
              />
              <IconButton
                icon="x"
                size="xs"
                accessibilityLabel={t("shelf.hide")}
                tooltip={t("shelf.hide")}
                testID="shelf-close-btn"
                onPress={closeShelf}
              />
            </View>
          </View>

          <If
            when={hasItems()}
            else={
              <View
                testID="shelf-empty-hint"
                style={rowShape()}
                class={`h-9 flex-row items-center justify-center gap-1.5 border border-dashed px-3 ${
                  drop.hovered()
                    ? dropFeedback()
                    : draggingForShelf()
                      ? dropFeedback(false)
                      : "border-border bg-card/60"
                }`}
              >
                <If when={draggingForShelf() || drop.hovered()}>
                  <Icon name="inbox" size={13} tone="primary" />
                </If>
                <Text
                  variant="control" class={`${
                    draggingForShelf() || drop.hovered()
                      ? "font-medium text-primary"
                      : "text-muted-foreground"
                  }`}
                >
                  {drop.hovered()
                    ? t("shelf.dropToStage")
                    : draggingForShelf()
                      ? t("shelf.dropHere")
                      : t("shelf.emptyHint")}
                </Text>
              </View>
            }
          >
            <Scroll horizontal fadingEdgeLength={16} class="w-full">
              <View class="flex-row items-center gap-1.5 pb-0.5">
                <Each of={shelfItems()} key={(item) => item.entry.path.toLowerCase()}>
                  {(item) => {
                    const parentLabel = () =>
                      item().parentPath ? folderTitleFromPath(item().parentPath) : "";
                    return (
                      <View
                        testID={`shelf-item-${item().entry.name}`}
                        dragValue={shelfDragValue(item().entry)}
                        style={panelStyle("card")}
                        class={`h-8 max-w-56 flex-row items-center gap-1.5 border bg-card ps-2 pe-1 ${rowFeedback()}`}
                      >
                        <BaseButton
                          accessibilityLabel={item().entry.path}
                          onPress={() => {
                            if (item().parentPath) {
                              navigateAndSelect(item().parentPath, item().entry.path);
                            }
                          }}
                          class="min-w-0 flex-1 flex-row items-center gap-1.5 focus-visible:outline-2 focus-visible:outline-ring"
                        >
                          <FileEntryIcon entry={item().entry} size={16} showOverlays={false} />
                          <TruncatedText
                            text={item().entry.name}
                            class="max-w-36 truncate font-medium text-foreground"
                          />
                          <TooltipBubble
                            label={
                              parentLabel()
                                ? `${item().entry.name} · ${parentLabel()}`
                                : item().entry.path
                            }
                            placement="top"
                          />
                        </BaseButton>
                        <IconButton
                          icon="x"
                          size="xs"
                          accessibilityLabel={t("shelf.removeItem", { name: item().entry.name })}
                          tooltip={t("shelf.remove")}
                          onPress={() => removeFromShelf(item().entry.path)}
                          class="size-5 shrink-0"
                        />
                      </View>
                    );
                  }}
                </Each>
                <If when={draggingForShelf()}>
                  <View
                    testID="shelf-inline-drop-hint"
                    style={rowShape()}
                    class={`h-8 shrink-0 flex-row items-center gap-1.5 border border-dashed px-2.5 ${
                      drop.hovered()
                        ? dropFeedback()
                        : dropFeedback(false)
                    }`}
                  >
                    <Icon name="plus" size={12} tone="primary" />
                    <Text variant="control" class="font-medium text-primary">
                      {drop.hovered() ? t("shelf.dropToStage") : t("shelf.dropHere")}
                    </Text>
                  </View>
                </If>
              </View>
            </Scroll>
          </If>
        </ShelfDropSurface>
      </If>
    </View>
  );
}
