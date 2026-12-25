import { containerShape, panelStyle } from "../ui/chrome";
import { View } from "nsh";
import { t } from "../i18n";
import {
  activeTabId,
  cancelPaneDrag,
  currentWindowId,
  finishPaneDrag,
  hoverPaneDrop,
  isTabBarDetachHovered,
  workspaceSwapDropSide,
  type PaneDragSource,
  type PaneDropZone,
  type PaneId,
} from "../store";
import { Badge, Icon, Text } from "../ui";

export function paneDragValue(sourcePane: PaneId): PaneDragSource {
  return { kind: "explorer-pane", windowId: currentWindowId(), tabId: activeTabId(), sourcePane };
}

function isPane(value: unknown): value is PaneDragSource {
  return !!value && typeof value === "object" && "kind" in value && value.kind === "explorer-pane";
}

// The neutral surface keeps the preview active between the panes and the
// title bar. Each pane owns its actual resized bounds, excluding Details.
export function PaneDropSurface(props: { zone: PaneDropZone }) {
  const swap = () => props.zone !== null && workspaceSwapDropSide() === props.zone;
  return (
    <View
      style={{ pointerEvents: "none" }}
      class={props.zone === "tabbar" ? "absolute inset-x-0 top-0 h-16" : "absolute inset-0"}
      canDrop={isPane}
      onDragEnter={({ value }) => {
        if (isPane(value)) hoverPaneDrop(value, props.zone);
      }}
      onDragLeave={cancelPaneDrag}
      onDrop={({ value }) => {
        if (isPane(value)) finishPaneDrag(value, props.zone);
      }}
    >
      <If when={swap()}>
        <View
          testID={`pane-swap-preview-${props.zone}`}
          style={containerShape()}
          class="absolute inset-2 z-20 items-center justify-center border-2 border-dashed border-primary bg-primary/10"
        >
          <View style={panelStyle("popover", true)} class="flex-row items-center gap-2 border border-primary/40 bg-popover px-4 py-2.5">
            <Icon name="arrow-left-right" size={16} tone="primary" />
            <Text class="text-xs font-semibold text-foreground">{t("app.dropSwapPanes")}</Text>
          </View>
        </View>
      </If>
    </View>
  );
}

export function PaneDragPreview(props: { title: string }) {
  const label = () => isTabBarDetachHovered() ? t("dragGhost.detachToNewTab")
    : workspaceSwapDropSide() ? t("dragGhost.swapPanes") : null;
  return (
    <View class="pointer-events-none pl-3.5 pt-3.5">
      <View
        testID="pane-drag-ghost"
        style={panelStyle("popover", true)}
        class="flex-row items-center gap-2 border border-primary/60 bg-popover px-2.5 py-1.5"
      >
        <Icon name="columns-2" size={14} tone="primary" />
        <Text class="text-xs font-medium text-popover-foreground">{props.title}</Text>
        <If when={label()}>{(badge) => <Badge label={badge()} />}</If>
      </View>
    </View>
  );
}
