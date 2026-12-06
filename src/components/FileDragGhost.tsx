import { Overlay, Text, View } from "nsh";
import {
  activeFileDrag,
  activePaneDrag,
  activeTabDrag,
  hoveredDropTarget,
  hoveredPaneDropTarget,
  hoveredTabDropTarget,
  isArchiveView,
} from "../store";
import { Badge, Icon } from "../ui";

/** Floating ghost pill that follows the pointer while dragging file(s), folder(s), or tabs. */
export function FileDragGhost() {
  return (
    <>
      <If when={activeFileDrag()}>
        {(drag) => {
          const fromArchive = () => drag().paths.every((p) => isArchiveView(p));
          const label = () =>
            drag().paths.length === 1
              ? drag().primaryName
              : `${drag().paths.length} items`;
          const actionBadge = () => {
            const target = hoveredDropTarget();
            if (!target) return null;
            if (fromArchive()) return `Extract to ${target.label}`;
            return drag().mode === "copy"
              ? `Copy to ${target.label}`
              : `Move to ${target.label}`;
          };

          return (
            <Overlay
              anchor={{ x: drag().x + 14, y: drag().y + 14 }}
              placement="bottom"
              align="start"
            >
              <View
                testID="file-drag-ghost"
                class="pointer-events-none flex-row items-center gap-2 rounded-lg border border-primary/60 bg-popover px-2.5 py-1.5 shadow-lg"
              >
                <Icon
                  name={
                    fromArchive()
                      ? "folder-plus"
                      : drag().mode === "copy"
                        ? "copy"
                        : "file"
                  }
                  size={14}
                  tone="primary"
                />
                <Text class="text-xs font-medium text-popover-foreground">{label()}</Text>
                <If when={actionBadge()}>
                  {(badge) => <Badge label={badge()} />}
                </If>
              </View>
            </Overlay>
          );
        }}
      </If>

      <If when={activeTabDrag()}>
        {(drag) => {
          const actionBadge = () => {
            const target = hoveredTabDropTarget();
            if (!target) return null;
            if (target.kind === "tab") return `Split with ${target.label}`;
            return target.label;
          };

          return (
            <Overlay
              anchor={{ x: drag().x + 14, y: drag().y + 14 }}
              placement="bottom"
              align="start"
            >
              <View
                testID="tab-drag-ghost"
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
