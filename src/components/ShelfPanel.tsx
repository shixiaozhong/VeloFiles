// Collapsible bottom File Shelf dock for collecting files across folders before moving or copying.
import { cleanup, Scroll, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { folderTitleFromPath, formatBytes } from "../format";
import { t } from "../i18n";
import {
  activePane,
  cancelFileDrag,
  clearShelf,
  closeShelf,
  currentPath,
  finishFileDrag,
  isDropTargetHovered,
  isNonDirectoryPath,
  navigateAndSelect,
  registerDropTarget,
  removeFromShelf,
  SHELF_DROP_SENTINEL,
  shelfCount,
  shelfItems,
  shelfOpen,
  shelfTotalBytes,
  startFileDrag,
  transferShelfToCurrentDir,
  unregisterDropTarget,
  updateFileDrag,
} from "../store";
import {
  Badge,
  Button,
  Icon,
  IconButton,
  MOTION_CLASSES,
  Text,
  TooltipBubble,
  TruncatedText,
} from "../ui";
import { FileEntryIcon } from "./FileEntryIcon";

const SHELF_PANEL_DROP_ID = "shelf:panel";

function ShelfDropSurface(props: {
  dropHovered: () => boolean;
  children: unknown;
}) {
  cleanup(() => unregisterDropTarget(SHELF_PANEL_DROP_ID));

  return (
    <View
      ref={(r) =>
        registerDropTarget({
          id: SHELF_PANEL_DROP_ID,
          kind: "shelf",
          priority: 60,
          ref: r,
          getDestPath: () => SHELF_DROP_SENTINEL,
          getLabel: () => t("shelf.title"),
        })
      }
      testID="shelf-panel"
      class={`w-full border-t px-3 py-2 gap-2 ${
        props.dropHovered()
          ? "border-primary bg-primary/10"
          : "border-border bg-background"
      } ${MOTION_CLASSES.hoverWash}`}
    >
      {props.children as any}
    </View>
  );
}

export function ShelfPanel() {
  const dropHovered = () => isDropTargetHovered(SHELF_PANEL_DROP_ID);
  const canDropToCurrentDir = () => {
    const dest = currentPath();
    return Boolean(dest) && !isNonDirectoryPath(dest);
  };
  const hasItems = () => shelfCount() > 0;

  return (
    <If when={shelfOpen()}>
      <ShelfDropSurface dropHovered={dropHovered}>
        <View class="flex-row items-center justify-between gap-2">
          <View class="flex-row items-center gap-1.5 min-w-0">
            <Icon
              name="inbox"
              size={14}
              tone={dropHovered() || hasItems() ? "primary" : "muted"}
            />
            <Text class="text-xs font-semibold text-foreground">{t("shelf.title")}</Text>
            <If when={hasItems()}>
              <Badge label={String(shelfCount())} tone="default" />
            </If>
            <If when={shelfTotalBytes() > 0}>
              <Text class="text-xs text-muted-foreground tabular-nums">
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
              class={`h-9 items-center justify-center rounded-(--radius) border border-dashed px-3 ${
                dropHovered() ? "border-primary bg-primary/10" : "border-border bg-card/60"
              }`}
            >
              <Text class="text-xs text-muted-foreground">
                {dropHovered() ? t("shelf.dropToStage") : t("shelf.emptyHint")}
              </Text>
            </View>
          }
        >
          <Scroll horizontal class="w-full">
            <View class="flex-row items-center gap-1.5 pb-0.5">
              <Each of={shelfItems()} key={(item) => item.entry.path.toLowerCase()}>
                {(item) => {
                  const parentLabel = () =>
                    item().parentPath ? folderTitleFromPath(item().parentPath) : "";
                  return (
                    <View
                      testID={`shelf-item-${item().entry.name}`}
                      onMoveShouldSetResponder={(_e, g) => Math.hypot(g.dx, g.dy) > 6}
                      onResponderGrant={(e) => {
                        startFileDrag(
                          [item().entry.path],
                          item().entry.name,
                          activePane(),
                          e.pageX,
                          e.pageY,
                          false,
                          item().entry.isDir ? [item().entry.path] : [],
                        );
                        return true;
                      }}
                      onResponderMove={(e) =>
                        updateFileDrag(e.pageX, e.pageY, Boolean(e.modifiers?.control))
                      }
                      onResponderRelease={finishFileDrag}
                      onResponderTerminate={cancelFileDrag}
                      onResponderTerminationRequest={() => false}
                      class={`h-8 max-w-56 flex-row items-center gap-1.5 rounded-(--radius) border border-border bg-card ps-2 pe-1 hover:border-primary/40 ${MOTION_CLASSES.hoverWash}`}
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
                        <FileEntryIcon entry={item().entry} size={14} showGitBadge={false} />
                        <TruncatedText
                          text={item().entry.name}
                          class="max-w-36 truncate text-xs font-medium text-foreground"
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
            </View>
          </Scroll>
        </If>
      </ShelfDropSurface>
    </If>
  );
}
