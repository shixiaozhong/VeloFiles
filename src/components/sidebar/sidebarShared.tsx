// Shared types, tone helpers, section header, and keyboard navigation keymaps for Sidebar.
import { keymap, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { t } from "../../i18n";
import {
  currentPath,
  customFavorites,
  keyboardZone,
  navigate,
  quickGridItems,
  type FavoriteFolder,
  type ShortcutZone,
} from "../../store";
import { Icon, type IconTone, MOTION_CLASSES, Text } from "../../ui";

export const LOADING_SUFFIX = "::__loading";

export interface ActiveDrag {
  zone: ShortcutZone;
  item: FavoriteFolder;
  x: number;
  y: number;
}

export interface DropTarget {
  zone: ShortcutZone;
  index: number;
}

export interface MeasuredRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface MeasuredItemRect extends MeasuredRect {
  zone: ShortcutZone;
  index: number;
  path: string;
}

export interface VisibleTreeRow {
  id: string;
  label: string;
  depth: number;
  parentId: string | null;
  folder: boolean;
  disabled?: boolean;
}

export function normalizeSidebarPath(path: string): string {
  return path.replace(/[\\/]+$/, "").toLowerCase();
}

export function sidebarShortcutRefKey(zone: ShortcutZone, path: string): string {
  return `${zone}::${normalizeSidebarPath(path)}`;
}

export function quickTone(id?: string): IconTone {
  switch (id) {
    case "desktop":
      return "primary";
    case "downloads":
      return "success";
    case "documents":
      return "code";
    case "pictures":
      return "archive";
    case "music":
      return "media";
    case "videos":
      return "destructive";
    default:
      return "folder";
  }
}

export function cloudTone(provider: string): IconTone {
  switch (provider) {
    case "onedrive":
    case "icloud":
    case "dropbox":
    case "baidu":
      return "primary";
    case "google-drive":
    case "synology":
      return "success";
    case "proton":
    case "nextcloud":
    case "owncloud":
    case "aliyun":
      return "code";
    case "mega":
    case "nutstore":
      return "archive";
    default:
      return "primary";
  }
}

export function pointInRect(x: number, y: number, r: MeasuredRect): boolean {
  return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
}

export function SectionHeader(props: {
  title: string;
  expanded: boolean;
  onToggle: () => void;
  onPressTitle?: () => void;
  toggleTestID?: string;
  titleTestID?: string;
}) {
  return (
    <If
      when={Boolean(props.onPressTitle)}
      else={
        <BaseButton
          accessibilityLabel={t("sidebar.section", { title: props.title })}
          onPress={props.onToggle}
          class={`h-7 flex-1 flex-row items-center gap-1.5 rounded-(--radius) px-2 hover:bg-sidebar-accent focus-visible:outline-none ${MOTION_CLASSES.hoverWash}`}
        >
          <Icon
            name={props.expanded ? "chevron-down" : "chevron-right"}
            size={12}
            tone="muted"
          />
          <Text class="text-xs font-semibold text-muted-foreground">{props.title}</Text>
        </BaseButton>
      }
    >
      <View
        class={`h-7 flex-1 flex-row items-stretch rounded-(--radius) border border-transparent hover:bg-sidebar-accent active:bg-accent ${MOTION_CLASSES.hoverWash}`}
      >
        <BaseButton
          testID={props.toggleTestID}
          accessibilityLabel={t("sidebar.section", { title: props.title })}
          onPress={props.onToggle}
          class="w-6 shrink-0 items-center justify-center ps-1 focus-visible:outline-none"
        >
          <View class="size-4 items-center justify-center rounded-sm hover:bg-muted">
            <Icon
              name={props.expanded ? "chevron-down" : "chevron-right"}
              size={12}
              tone="muted"
            />
          </View>
        </BaseButton>
        <BaseButton
          testID={props.titleTestID}
          accessibilityLabel={props.title}
          onPress={() => props.onPressTitle?.()}
          class="flex-1 min-w-0 flex-row items-center ps-0.5 pe-2 focus-visible:outline-none"
        >
          <Text class="text-xs font-semibold text-muted-foreground">{props.title}</Text>
        </BaseButton>
      </View>
    </If>
  );
}

export function SidebarShortcutsKeymap(props: {
  focusedPath: () => string | null;
  setFocusedPath: (path: string | null) => void;
}) {
  const stepList = (items: FavoriteFolder[], delta: number) => {
    if (items.length === 0) return;
    const anchor = props.focusedPath() ?? currentPath();
    const cur = normalizeSidebarPath(anchor);
    const idx = items.findIndex((item) => normalizeSidebarPath(item.path) === cur);
    const nextIdx =
      idx === -1
        ? delta >= 0
          ? 0
          : items.length - 1
        : Math.max(0, Math.min(items.length - 1, idx + delta));
    const target = items[nextIdx];
    if (target) props.setFocusedPath(target.path);
  };

  const jumpToEdge = (items: FavoriteFolder[], edge: "first" | "last") => {
    if (items.length === 0) return;
    const target = edge === "first" ? items[0] : items[items.length - 1];
    if (target) props.setFocusedPath(target.path);
  };

  const openFocused = () => {
    const target = props.focusedPath();
    if (target) {
      navigate(target, undefined, { keepZone: true });
    }
  };

  keymap.bind(
    {
      up: () => {
        if (keyboardZone() === "sidebar-favorites") {
          stepList(customFavorites(), -1);
        } else if (keyboardZone() === "sidebar-grid") {
          stepList(quickGridItems(), -3);
        }
      },
      down: () => {
        if (keyboardZone() === "sidebar-favorites") {
          stepList(customFavorites(), 1);
        } else if (keyboardZone() === "sidebar-grid") {
          stepList(quickGridItems(), 3);
        }
      },
      left: () => {
        if (keyboardZone() === "sidebar-grid") {
          stepList(quickGridItems(), -1);
        }
      },
      right: () => {
        if (keyboardZone() === "sidebar-grid") {
          stepList(quickGridItems(), 1);
        }
      },
    },
    { when: "notEditing", repeat: true, overFocused: true },
  );

  keymap.bind(
    {
      home: () => {
        if (keyboardZone() === "sidebar-favorites") {
          jumpToEdge(customFavorites(), "first");
        } else if (keyboardZone() === "sidebar-grid") {
          jumpToEdge(quickGridItems(), "first");
        }
      },
      end: () => {
        if (keyboardZone() === "sidebar-favorites") {
          jumpToEdge(customFavorites(), "last");
        } else if (keyboardZone() === "sidebar-grid") {
          jumpToEdge(quickGridItems(), "last");
        }
      },
      enter: () => openFocused(),
    },
    { when: "notEditing", forFocus: true, overFocused: true },
  );

  return null;
}

export function SidebarTreeKeymap(props: {
  rows: () => VisibleTreeRow[];
  getSelected: () => string;
  setSelected: (id: string) => void;
  isExpanded: (id: string) => boolean;
  setExpanded: (id: string, open: boolean) => void;
}) {
  const navigable = () => props.rows().filter((r) => !r.disabled);

  const step = (delta: number) => {
    const list = navigable();
    if (list.length === 0) return;
    const cur = normalizeSidebarPath(props.getSelected());
    const idx = list.findIndex((r) => normalizeSidebarPath(r.id) === cur);
    const next = idx < 0 ? 0 : Math.max(0, Math.min(list.length - 1, idx + delta));
    props.setSelected(list[next].id);
  };

  const jump = (edge: "first" | "last") => {
    const list = navigable();
    if (list.length === 0) return;
    props.setSelected(edge === "first" ? list[0].id : list[list.length - 1].id);
  };

  const currentRow = () => {
    const cur = normalizeSidebarPath(props.getSelected());
    return navigable().find((r) => normalizeSidebarPath(r.id) === cur) ?? null;
  };

  keymap.bind(
    {
      up: () => step(-1),
      down: () => step(1),
    },
    { when: "notEditing", repeat: true, overFocused: true },
  );

  keymap.bind(
    {
      home: () => jump("first"),
      end: () => jump("last"),
      right: () => {
        const row = currentRow();
        if (!row) return;
        if (row.folder && !props.isExpanded(row.id)) {
          props.setExpanded(row.id, true);
        } else if (row.folder) {
          const list = navigable();
          const idx = list.findIndex((r) => r.id === row.id);
          const child = idx >= 0 ? list[idx + 1] : undefined;
          if (child && child.parentId === row.id) {
            props.setSelected(child.id);
          }
        }
      },
      left: () => {
        const row = currentRow();
        if (!row) return;
        if (row.folder && props.isExpanded(row.id)) {
          props.setExpanded(row.id, false);
        } else if (row.parentId) {
          props.setSelected(row.parentId);
        }
      },
      enter: () => {
        const target = props.getSelected();
        if (target && !target.endsWith(LOADING_SUFFIX)) {
          navigate(target, undefined, { keepZone: true });
        }
      },
    },
    { when: "notEditing", forFocus: true, overFocused: true },
  );

  return null;
}
