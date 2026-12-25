import { Overlay, View } from "nsh";
import { t } from "../i18n";
import {
  activeFileDrag,
  activePaneDrag,
  activeTabDrag,
  hoveredDropTarget,
  hoveredPaneDropTarget,
  hoveredTabDropTarget,
  isArchiveView,
  type ActiveFileDrag,
  type PaneId,
  type ShortcutZone,
} from "../store";
import { Badge, Icon, Text } from "../ui";

function FileDragBadge(props: { drag: ActiveFileDrag }) {
  const drag = () => props.drag;
  const fromArchive = () => drag().paths.every((p) => isArchiveView(p));
  const label = () =>
    drag().paths.length === 1
      ? drag().source.name
      : t("statusBar.countMany", { count: drag().paths.length });
  const actionBadge = () => {
    const target = hoveredDropTarget();
    if (!target || target.kind === "shortcut") return null;
    if (target.kind === "shelf") return t("dragGhost.addToShelf");
    if (target.kind === "favorites") return t("dragGhost.pinToFavorites");
    if (target.kind === "tab-bar") return t("dragGhost.openInNewTab");
    if (target.kind === "tag") return t("dragGhost.addTag", { label: target.label });
    if (target.kind === "tags-tab") return t("dragGhost.dropOnTag");
    if (!("label" in target)) return null;
    if (fromArchive()) return t("dragGhost.extractTo", { label: target.label });
    return drag().mode === "copy"
      ? t("dragGhost.copyTo", { label: target.label })
      : t("dragGhost.moveTo", { label: target.label });
  };
  const dragIcon = () => {
    const kind = hoveredDropTarget()?.kind;
    if (kind === "shelf") return "inbox";
    if (kind === "favorites") return "pin";
    if (kind === "tab-bar") return "plus";
    if (kind === "tag" || kind === "tags-tab") return "tag";
    if (fromArchive()) return "folder-plus";
    if (drag().source.kind === "sidebar-shortcut" && (!kind || kind === "shortcut")) return "folder";
    return drag().mode === "copy" ? "copy" : "file";
  };

  return (
    <View
      testID="file-drag-ghost"
      class="pointer-events-none flex-row items-center gap-2 rounded-lg border border-primary/60 bg-popover px-2.5 py-1.5 shadow-lg"
    >
      <Icon name={dragIcon()} size={14} tone="primary" />
      <Text class="text-xs font-medium text-popover-foreground">{label()}</Text>
      <If when={actionBadge()}>
        {(badge) => <Badge label={badge()} />}
      </If>
    </View>
  );
}

/** NSH anchors and clips the preview of the source. */
export function FileDragPreview(props: { path: string; pane?: PaneId; zone?: ShortcutZone }) {
  const source = () => {
    const drag = activeFileDrag();
    if (!drag || drag.source.path !== props.path) return null;
    const source = drag.source;
    if (source.kind === "file-entry") return source.pane === props.pane ? drag : null;
    if (source.kind === "sidebar-shortcut") return source.zone === props.zone ? drag : null;
    return !props.pane && !props.zone ? drag : null;
  };
  return (
    <View
      class="pointer-events-none pl-3.5 pt-3.5"
      style={hoveredDropTarget()?.kind === "shelf" ? { transform: [{ translateY: -58 }] } : undefined}
    >
      <If when={source()}>{(drag) => <FileDragBadge drag={drag()} />}</If>
    </View>
  );
}

/** NSH moves the preview. Reordering uses only the insertion line. */
export function TabDragPreview(props: { tabId: string; title: string }) {
  const action = () => {
    if (activeTabDrag()?.sourceTabId !== props.tabId) return null;
    const target = hoveredTabDropTarget();
    return target?.kind === "reorder" ? null : target;
  };
  return (
    <View class="pointer-events-none pl-3.5 pt-3.5">
      <If when={action()}>
        {(target) => (
          <View
            testID="tab-drag-ghost"
            class="flex-row items-center gap-2 rounded-lg border border-primary/60 bg-popover px-2.5 py-1.5 shadow-lg"
          >
            <Icon
              name={target().kind === "other-window" ? "app-window"
                : target().kind === "detach-window" ? "external-link" : "columns-2"}
              size={14}
              tone="primary"
            />
            <Text class="text-xs font-medium text-popover-foreground">{props.title}</Text>
            <If when={target().label}>{(label) => <Badge label={label()} />}</If>
          </View>
        )}
      </If>
    </View>
  );
}

export function FileDragGhost() {
  return (
    <>
      <If when={activePaneDrag()}>
        {(drag) => {
          const actionBadge = () => hoveredPaneDropTarget()?.label ?? null;

          return (
            <Overlay
              anchor={{ x: drag().x + 14, y: drag().y + 14 }}
              placement="bottom"
              align="start"
            >
              <View
                testID="pane-drag-ghost"
                class="pointer-events-none flex-row items-center gap-2 rounded-lg border border-primary/60 bg-popover px-2.5 py-1.5 shadow-lg"
              >
                <Icon name="columns-2" size={14} tone="primary" />
                <Text class="text-xs font-medium text-popover-foreground">{drag().title}</Text>
                <If when={actionBadge()}>
                  {(badge) => <Badge label={badge()} />}
                </If>
              </View>
            </Overlay>
          );
        }}
      </If>
    </>
  );
}
