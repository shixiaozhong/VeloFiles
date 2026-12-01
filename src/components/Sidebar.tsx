import { computed, Scroll, signal, Text, View } from "nsh";
import { Button as BaseButton, Tree, type TreeItem } from "nsh/base";
import { FileSystem, type DriveInfo } from "nsh-file-explorer-native";
import { formatBytes, quickAccessIcon } from "../format";
import {
  currentPath,
  drives,
  navigate,
  quickAccessItems,
  showHidden,
} from "../store";
import { Icon, MOTION_CLASSES, ProgressBar } from "../ui";

const LOADING_SUFFIX = "::__loading";

function SectionHeader(props: {
  title: string;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <BaseButton
      accessibilityLabel={`${props.title} section`}
      onPress={props.onToggle}
      class={`h-7 flex-row items-center gap-1.5 rounded-(--radius) px-2 hover:bg-sidebar-accent focus-visible:outline-2 focus-visible:outline-sidebar-ring ${MOTION_CLASSES.hoverWash}`}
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
  const favoritesOpen = signal(true);
  const drivesOpen = signal(true);

  // Lazy-loaded subdirectories for the drive folder tree, keyed by parent path.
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
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }))
        .map((e) => ({ name: e.name, path: e.path }));
      subdirsByPath.update((map) => ({ ...map, [dirPath]: dirs }));
    } catch {
      subdirsByPath.update((map) => ({ ...map, [dirPath]: [] }));
    } finally {
      loadingPaths.delete(dirPath);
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

  const driveTreeItems = computed<TreeItem[]>(() =>
    drives().map((d) => buildNode(d.path, d.label, 0)),
  );

  const normalize = (p: string) => p.replace(/[\\/]+$/, "").toLowerCase();

  return (
    <View class="flex-1 bg-sidebar">
      <Scroll class="flex-1" contentClass="p-2 gap-3">
        {/* Favorites / Quick Access */}
        <View class="gap-0.5">
          <SectionHeader
            title="Favorites"
            expanded={favoritesOpen()}
            onToggle={() => favoritesOpen.update((v) => !v)}
          />
          <If when={favoritesOpen()}>
            <View class="gap-0.5 pt-0.5">
              <Each of={quickAccessItems()} key={(item) => item.id}>
                {(item) => {
                  const isSelected = () => normalize(currentPath()) === normalize(item().path);
                  return (
                    <BaseButton
                      selected={isSelected()}
                      accessibilityLabel={item().label}
                      onPress={() => navigate(item().path)}
                      class={`h-8 flex-row items-center gap-2.5 rounded-(--radius) px-2.5 hover:bg-sidebar-accent active:bg-accent selected:bg-accent focus-visible:outline-2 focus-visible:outline-sidebar-ring ${MOTION_CLASSES.hoverWash}`}
                    >
                      <Icon
                        name={quickAccessIcon(item().id)}
                        size={15}
                        tone={isSelected() ? "primary" : "muted"}
                      />
                      <Text
                        class={`flex-1 truncate text-sm ${
                          isSelected()
                            ? "font-medium text-foreground"
                            : "text-sidebar-foreground"
                        }`}
                      >
                        {item().label}
                      </Text>
                    </BaseButton>
                  );
                }}
              </Each>
            </View>
          </If>
        </View>

        {/* Drives (with expandable folder tree & storage usage) */}
        <View class="flex-1 gap-0.5">
          <SectionHeader
            title="Drives"
            expanded={drivesOpen()}
            onToggle={() => drivesOpen.update((v) => !v)}
          />
          <If when={drivesOpen()}>
            <Tree
              items={driveTreeItems()}
              expanded={expandedIds()}
              selected={currentPath()}
              reveal
              accessibilityLabel="Drives and folders"
              onExpandedChange={({ expanded }) => expandedIds.set(expanded)}
              onExpand={({ id }) => void loadChildren(id)}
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
                      <View class="w-3.5 items-center justify-center">
                        <If when={entry.folder}>
                          <View class="transition-transform duration-150 group-aria-expanded:rotate-90">
                            <Icon name="chevron-right" size={12} tone="muted" />
                          </View>
                        </If>
                      </View>
                      <If when={!entry.disabled}>
                        <Icon
                          name={entry.depth === 0 ? "hard-drive" : "folder"}
                          size={entry.depth === 0 ? 15 : 14}
                          tone={entry.depth === 0 ? "muted" : "folder"}
                        />
                      </If>
                      <Text
                        class={`flex-1 truncate ${
                          entry.depth === 0
                            ? "text-sm text-sidebar-foreground"
                            : entry.disabled
                              ? "text-xs text-muted-foreground"
                              : "text-xs text-sidebar-foreground"
                        }`}
                      >
                        {entry.label}
                      </Text>
                    </View>
                    <If when={drive() && (drive()?.totalBytes ?? 0) > 0}>
                      <View class="gap-0.5 ps-5 pe-1 pb-0.5">
                        <ProgressBar value={usedRatio()} />
                        <Text class="text-xs text-muted-foreground tabular-nums">
                          {formatBytes(drive()!.freeBytes)} free of {formatBytes(drive()!.totalBytes)}
                        </Text>
                      </View>
                    </If>
                  </View>
                );
              }}
            />
          </If>
        </View>
      </Scroll>
    </View>
  );
}
