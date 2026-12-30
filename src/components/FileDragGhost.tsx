import { panelStyle } from "../ui/chrome";
import { cleanup, computed, createAnimatedValue, signal, View, type GestureResponderEvent } from "nsh";
import { OsShell } from "os-shell";
import { t } from "../i18n";
import {
  activeFileDrag,
  activeTabDrag,
  bindExternalDragPointer,
  currentWindowId,
  externalFilePreview,
  hoveredDropTarget,
  hoveredTabDropTarget,
  isArchiveView,
  nativeDragMode,
  type ActiveFileDrag,
  type ResolvedDropTarget,
} from "../store";
import { Badge, Icon, Text } from "../ui";

// Remember the press and first move even before NSH resolves the first destination.
// Position changes must never invalidate the rows subscribed to activeFileDrag.
export function createFileDragPointer() {
  let x = 0, y = 0;
  let move: ((x: number, y: number) => void) | undefined;
  return {
    track(e: GestureResponderEvent) {
      x = e.pageX;
      y = e.pageY;
      move?.(x, y);
    },
    bind(update: (x: number, y: number) => void) {
      move = update;
      update(x, y);
      cleanup(() => {
        if (move === update) move = undefined;
      });
      return () => update(x, y);
    },
  };
}

type FilePointer = ReturnType<typeof createFileDragPointer>;

function FileDragBadge(props: {
  drag: ActiveFileDrag;
  pointer: FilePointer;
  target: ResolvedDropTarget | null;
  native?: boolean;
}) {
  const x = createAnimatedValue();
  const y = createAnimatedValue();
  let width = Infinity, height = Infinity;
  let badgeWidth = 0, badgeHeight = 0;
  // Only translation changes during a drag. Re-clamp when the window or action label resizes.
  const position = (px: number, py: number) => {
    x.set(Math.max(0, Math.min(px + 14, width - badgeWidth)));
    y.set(Math.max(0, Math.min(py + 14, height - badgeHeight)));
  };
  const control = signal(props.drag.mode === "copy");
  const visible = signal(!props.native);
  let lastNativePos: { x: number; y: number } | null = null;
  let pollingFrame: number | null = null;
  const stopPolling = () => {
    if (pollingFrame !== null) {
      cancelAnimationFrame(pollingFrame);
      pollingFrame = null;
    }
  };
  // Prefer NSH's native onFileDragOver events (logical coordinates + stationary Ctrl updates).
  // Fall back to OsShell.externalDragPointer() only until the first onFileDragOver arrives.
  const sample = () => {
    if (lastNativePos) {
      position(lastNativePos.x, lastNativePos.y);
      return;
    }
    const pt = OsShell.externalDragPointer?.();
    if (!pt || !(pt.x >= 0 && pt.x < 1 && pt.y >= 0 && pt.y < 1)
      || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      visible.set(false);
      return;
    }
    control.set(pt.control);
    position(pt.x * width, pt.y * height);
    visible.set(true);
  };
  const place = props.native ? sample : props.pointer.bind(position);
  if (props.native) {
    const unbind = bindExternalDragPointer(currentWindowId(), (px, py, ctrl) => {
      stopPolling();
      lastNativePos = { x: px, y: py };
      control.set(ctrl);
      position(px, py);
      visible.set(true);
    });
    const follow = () => {
      if (lastNativePos) {
        pollingFrame = null;
        return;
      }
      sample();
      pollingFrame = requestAnimationFrame(follow);
    };
    if (!lastNativePos) follow();
    cleanup(() => {
      unbind();
      stopPolling();
    });
  }
  const drag = () => props.drag;
  const mode = computed(() => {
    if (!props.native) return drag().mode;
    const target = props.target;
    return target && "destPath" in target
      ? nativeDragMode(drag().paths, target.destPath, control())
      : control() ? "copy" : "move";
  });
  const fromArchive = () => drag().paths.every((p) => isArchiveView(p));
  const label = () =>
    drag().paths.length === 1
      ? drag().source.name
      : t("statusBar.countMany", { count: drag().paths.length });
  const actionBadge = () => {
    const target = props.target;
    if (!target || target.kind === "shortcut") return null;
    if (target.kind === "shelf") return t("dragGhost.addToShelf");
    if (target.kind === "favorites") return t("dragGhost.pinToFavorites");
    if (target.kind === "tab-bar") return t("dragGhost.openInNewTab");
    if (target.kind === "tag") return t("dragGhost.addTag", { label: target.label });
    if (target.kind === "tags-tab") return t("dragGhost.dropOnTag");
    if (!("label" in target)) return null;
    if (fromArchive()) return t("dragGhost.extractTo", { label: target.label });
    return mode() === "copy"
      ? t("dragGhost.copyTo", { label: target.label })
      : t("dragGhost.moveTo", { label: target.label });
  };
  const dragIcon = () => {
    const kind = props.target?.kind;
    if (kind === "shelf") return "inbox";
    if (kind === "favorites") return "pin";
    if (kind === "tab-bar") return "plus";
    if (kind === "tag" || kind === "tags-tab") return "tag";
    if (fromArchive()) return "folder-plus";
    if (drag().source.kind === "sidebar-shortcut" && (!kind || kind === "shortcut")) return "folder";
    return mode() === "copy" ? "copy" : drag().source.isDir ? "folder" : "file";
  };

  return (
    <View
      class="pointer-events-none absolute inset-0 z-50 items-start"
      onLayout={({ bounds }) => {
        width = bounds.size.width;
        height = bounds.size.height;
        place();
      }}
    >
      <View
        testID="file-drag-ghost"
        onLayout={({ bounds }) => {
          badgeWidth = bounds.size.width;
          badgeHeight = bounds.size.height;
          place();
        }}
        style={{
          ...panelStyle("popover", true),
          opacity: visible() ? 1 : 0,
          transform: [
            { translateX: x },
            { translateY: y },
            { translateY: props.target?.kind === "shelf" ? -58 : 0 },
          ],
        }}
        class="pointer-events-none flex-row items-center gap-2 border border-primary/60 bg-popover px-2.5 py-1.5"
      >
        <Icon name={dragIcon()} size={14} tone="primary" />
        <Text class="min-w-0 shrink truncate font-medium text-popover-foreground">{label()}</Text>
        <If when={actionBadge()}>
          {(badge) => <Badge label={badge()} />}
        </If>
      </View>
    </View>
  );
}

/** Keep a single preview outside scrolling and recycled drag sources. */
export function FileDragPreview(props: { pointer: FilePointer }) {
  return (
    <If when={activeFileDrag()} else={
      <If when={externalFilePreview()}>
        {(preview) => (
          <FileDragBadge native drag={preview().drag} target={preview().target} pointer={props.pointer} />
        )}
      </If>
    }>
      {(drag) => <FileDragBadge drag={drag()} target={hoveredDropTarget()} pointer={props.pointer} />}
    </If>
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
            style={panelStyle("popover", true)}
            class="flex-row items-center gap-2 border border-primary/60 bg-popover px-2.5 py-1.5"
          >
            <Icon
              name={target().kind === "other-window" ? "app-window"
                : target().kind === "detach-window" ? "external-link" : "columns-2"}
              size={14}
              tone="primary"
            />
            <Text class="font-medium text-popover-foreground">{props.title}</Text>
            <If when={target().label}>{(label) => <Badge label={label()} />}</If>
          </View>
        )}
      </If>
    </View>
  );
}
