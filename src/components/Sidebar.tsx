import { colorScheme, computed, Scroll, setColorScheme, signal, Text, View } from "nsh";
import { Button as BaseButton, Tree, type TreeItem } from "nsh/base";
import { FileSystem, type DriveInfo } from "nsh-file-explorer-native";
import { formatBytes, quickAccessIcon } from "../format";
import {
  currentPath,
  drives,
  HOME_VIEW_PATH,
  isHomeView,
  navigate,
  quickAccessItems,
  showHidden,
} from "../store";
import { Icon, type IconTone, MOTION_CLASSES, ProgressBar, Separator } from "../ui";

const LOADING_SUFFIX = "::__loading";

function quickTone(id: string): IconTone {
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
      return "muted";
  }
}

function SectionHeader(props: {
  title: string;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <BaseButton
      accessibilityLabel={`${props.title} section`}
      onPress={props.onToggle}
      class={`h-7 flex-1 flex-row items-center gap-1.5 rounded-(--radius) px-2 hover:bg-sidebar-accent focus-visible:outline-2 focus-visible:outline-sidebar-ring ${MOTION_CLASSES.hoverWash}`}
    >
      <Icon
        name={props.expanded ? "chevron-down" : "chevron-right"}
        size={12}
        tone="muted"
      />
      <Text class="text-xs font-semibold text-muted-foreground">{props.title}</Text>
    </BaseButton>
  );
}

export function Sidebar() {
  const drivesOpen = signal(true);
  const subdirsByPath = signal<Record<string, { name: string; path: string }[]>>({});
  const expandedIds = signal<string[]>([]);
  const loadingPaths = new Set<string>();

  const driveByPath = computed<Record<string, DriveInfo>>(() => {
    const map: Record<string, DriveInfo> = {};
    for (const d of drives()) {
      map[d.path] = d;
    }
    return map;
  });

  const loadChildren = async (dirPath: string) => {
    if (dirPath.endsWith(LOADING_SUFFIX)) return;
    if (subdirsByPath()[dirPath] !== undefined || loadingPaths.has(dirPath)) return;
    loadingPaths.add(dirPath);
    try {
      const listing = await FileSystem.listDir(dirPath, showHidden());
      const dirs = listing.entries
        .filter((e) => e.isDir)
        .sort((a, b) =>
          a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }),
        )
        .map((e) => ({ name: e.name, path: e.path }));
      subdirsByPath.update((map) => ({ ...map, [dirPath]: dirs }));
    } catch {
      subdirsByPath.update((map) => ({ ...map, [dirPath]: [] }));
    } finally {
      loadingPaths.delete(dirPath);
    }
  };

  const toggleExpand = (dirPath: string) => {
    const currentlyOpen = expandedIds().includes(dirPath);
    if (currentlyOpen) {
      expandedIds.update((list) => list.filter((id) => id !== dirPath));
    } else {
      expandedIds.update((list) => [...list, dirPath]);
      void loadChildren(dirPath);
    }
  };

  const buildNode = (path: string, label: string, depth: number): TreeItem => {
    const loaded = subdirsByPath()[path];
    if (loaded === undefined) {
      return {
        id: path,
        label,
        children:
          depth < 8
            ? [{ id: `${path}${LOADING_SUFFIX}`, label: "Loading…", disabled: true }]
            : undefined,
      };
    }
    return {
      id: path,
      label,
      children:
        loaded.length > 0 && depth < 8
          ? loaded.map((child) => buildNode(child.path, child.name, depth + 1))
          : undefined,
    };
  };

  const thisPcItems = computed<TreeItem[]>(() => {
    const home = FileSystem.homeDir();
    const homeName = home.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || "Home";
    return [
      buildNode(home, homeName, 0),
      ...drives().map((d) => buildNode(d.path, d.label, 0)),
    ];
  });

  // Quick access 3x2 grid items (Desktop, Downloads, Documents, Pictures, Music, Videos)
  const quickGrid = computed(() =>
    quickAccessItems().filter((i) => i.id !== "home").slice(0, 6),
  );
  const quickRow1 = computed(() => quickGrid().slice(0, 3));
  const quickRow2 = computed(() => quickGrid().slice(3, 6));

  const normalize = (p: string) => p.replace(/[\\/]+$/, "").toLowerCase();
  const isDark = () => colorScheme() === "dark";

  return (
    <View class="flex-1 bg-sidebar">
      <Scroll class="flex-1" contentClass="p-2 gap-2.5">
        {/* Arke-style Home pill button */}
        <BaseButton
          selected={isHomeView(currentPath())}
          accessibilityLabel="Home"
          onPress={() => navigate(HOME_VIEW_PATH)}
          class={`h-9 flex-row items-center gap-2.5 rounded-lg px-3 hover:bg-sidebar-accent active:bg-accent selected:bg-sidebar-accent focus-visible:outline-2 focus-visible:outline-sidebar-ring ${MOTION_CLASSES.hoverWash}`}
        >
          <Icon
            name="home"
            size={16}
            tone={isHomeView(currentPath()) ? "primary" : "folder"}
          />
          <Text
            class={`text-sm ${
              isHomeView(currentPath())
                ? "font-semibold text-foreground"
                : "text-sidebar-foreground"
            }`}
          >
            Home
          </Text>
        </BaseButton>

        {/* Arke-style 3x2 Quick Access Icon Grid */}
        <If when={quickGrid().length > 0}>
          <View class="gap-1">
            <View class="flex-row gap-1">
              <Each of={quickRow1()} key={(item) => item.id}>
                {(item) => {
                  const active = () => normalize(currentPath()) === normalize(item().path);
                  return (
                    <BaseButton
                      selected={active()}
                      accessibilityLabel={item().label}
                      onPress={() => navigate(item().path)}
                      class={`flex-1 min-w-0 items-center justify-center gap-1 rounded-(--radius) py-2 hover:bg-sidebar-accent active:bg-accent selected:bg-accent focus-visible:outline-2 focus-visible:outline-sidebar-ring ${MOTION_CLASSES.hoverWash}`}
                    >
                      <Icon name={quickAccessIcon(item().id)} size={18} tone={quickTone(item().id)} />
                      <Text class="truncate text-xs text-sidebar-foreground">{item().label}</Text>
                    </BaseButton>
                  );
                }}
              </Each>
            </View>
            <If when={quickRow2().length > 0}>
              <View class="flex-row gap-1">
                <Each of={quickRow2()} key={(item) => item.id}>
                  {(item) => {
                    const active = () => normalize(currentPath()) === normalize(item().path);
                    return (
                      <BaseButton
                        selected={active()}
                        accessibilityLabel={item().label}
                        onPress={() => navigate(item().path)}
                        class={`flex-1 min-w-0 items-center justify-center gap-1 rounded-(--radius) py-2 hover:bg-sidebar-accent active:bg-accent selected:bg-accent focus-visible:outline-2 focus-visible:outline-sidebar-ring ${MOTION_CLASSES.hoverWash}`}
                      >
                        <Icon name={quickAccessIcon(item().id)} size={18} tone={quickTone(item().id)} />
                        <Text class="truncate text-xs text-sidebar-foreground">{item().label}</Text>
                      </BaseButton>
                    );
                  }}
                </Each>
              </View>
            </If>
          </View>
        </If>

        <Separator class="my-0" />

        {/* This PC (user home + drives expandable folder tree) */}
        <View class="flex-1 gap-0.5">
          <View class="flex-row items-center">
            <SectionHeader
              title="This PC"
              expanded={drivesOpen()}
              onToggle={() => drivesOpen.update((v) => !v)}
            />
          </View>
          <If when={drivesOpen()}>
            <Tree
              items={thisPcItems()}
              expanded={expandedIds()}
              selected={currentPath()}
              reveal
              accessibilityLabel="Drives and folders"
              onSelectedChange={({ selected }) => {
                if (!selected.endsWith(LOADING_SUFFIX)) {
                  navigate(selected);
                }
              }}
              class="min-h-64 flex-1 pt-0.5"
              listClass="gap-0.5"
              itemClass={`group min-h-7 rounded-(--radius) px-1.5 py-1 hover:bg-sidebar-accent active:bg-accent selected:bg-accent focus-visible:outline-2 focus-visible:outline-sidebar-ring disabled:opacity-60 ${MOTION_CLASSES.hoverWash}`}
              renderItem={(entry) => {
                const drive = () => (entry.depth === 0 ? driveByPath()[entry.id] : undefined);
                const isExpanded = () => expandedIds().includes(entry.id);
                const usedRatio = () => {
                  const d = drive();
                  if (!d || d.totalBytes <= 0) return 0;
                  return Math.max(0, Math.min(1, (d.totalBytes - d.freeBytes) / d.totalBytes));
                };
                return (
                  <View
                    class="flex-1 min-w-0 gap-1"
                    style={{ paddingLeft: entry.depth * 14 }}
                  >
                    <View class="flex-row items-center gap-1.5">
                      <View class="w-4 items-center justify-center">
                        <If when={entry.folder}>
                          <BaseButton
                            accessibilityLabel={
                              isExpanded() ? `Collapse ${entry.label}` : `Expand ${entry.label}`
                            }
                            onPress={() => toggleExpand(entry.id)}
                            class="size-4 items-center justify-center rounded-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-sidebar-ring"
                          >
                            <View class="transition-transform duration-150 group-aria-expanded:rotate-90">
                              <Icon name="chevron-right" size={12} tone="muted" />
                            </View>
                          </BaseButton>
                        </If>
                      </View>
                      <If when={!entry.disabled}>
                        <Icon
                          name={drive() ? "hard-drive" : "folder"}
                          size={14}
                          tone={drive() ? "primary" : "folder"}
                        />
                      </If>
                      <Text
                        class={`flex-1 truncate text-xs ${
                          entry.disabled ? "text-muted-foreground" : "text-sidebar-foreground"
                        }`}
                      >
                        {entry.label}
                      </Text>
                      <If when={drive() && (drive()?.totalBytes ?? 0) > 0}>
                        <Text class="text-xs text-muted-foreground tabular-nums">
                          {formatBytes(drive()!.freeBytes)}
                        </Text>
                      </If>
                    </View>
                    <If when={drive() && (drive()?.totalBytes ?? 0) > 0}>
                      <View class="ps-5 pe-0.5">
                        <ProgressBar value={usedRatio()} class="h-1" />
                      </View>
                    </If>
                  </View>
                );
              }}
            />
          </If>
        </View>
      </Scroll>

      {/* Bottom Appearance Footer (Arke Settings strip) */}
      <View class="border-t border-sidebar-border p-1.5">
        <BaseButton
          accessibilityLabel={isDark() ? "Switch to light mode" : "Switch to dark mode"}
          onPress={() => setColorScheme(isDark() ? "light" : "dark")}
          class={`h-8 flex-row items-center gap-2 rounded-(--radius) px-2.5 hover:bg-sidebar-accent active:bg-accent focus-visible:outline-2 focus-visible:outline-sidebar-ring ${MOTION_CLASSES.hoverWash}`}
        >
          <Icon name={isDark() ? "sun" : "moon"} size={14} tone="muted" />
          <Text class="text-xs text-muted-foreground">
            {isDark() ? "Light mode" : "Dark mode"}
          </Text>
        </BaseButton>
      </View>
    </View>
  );
}
