import { Overlay, Text, View } from "nsh";
import { t } from "../i18n";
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
              : t("statusBar.countMany", { count: drag().paths.length });
          const actionBadge = () => {
            const target = hoveredDropTarget();
            if (!target) return null;
            if (fromArchive()) return t("dragGhost.extractTo", { label: target.label });
            return drag().mode === "copy"
              ? t("dragGhost.copyTo", { label: target.label })
              : t("dragGhost.moveTo", { label: target.label });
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
            if (target.kind === "tab") return t("dragGhost.splitWith", { label: target.label });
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
