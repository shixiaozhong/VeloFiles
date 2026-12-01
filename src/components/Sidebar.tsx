import { computed, Scroll, signal, Text, View } from "nsh";
import { Button as BaseButton, Tree, type TreeItem } from "nsh/base";
import { FileSystem } from "nsh-file-explorer-native";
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
  const treeOpen = signal(true);

  // Lazy-loaded subdirectories for the folder tree, keyed by parent path.
  const subdirsByPath = signal<Record<string, { name: string; path: string }[]>>({});
  const expandedIds = signal<string[]>([]);
  const loadingPaths = new Set<string>();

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
      // Unloaded folder: provide a placeholder child so Tree shows an expand chevron.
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

  const treeItems = computed<TreeItem[]>(() => {
    const home = FileSystem.homeDir();
    const roots: TreeItem[] = [buildNode(home, "Home", 0)];
    for (const d of drives()) {
      roots.push(buildNode(d.path, d.label, 0));
    }
    return roots;
  });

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

        {/* Drives */}
        <View class="gap-0.5">
          <SectionHeader
            title="Drives"
            expanded={drivesOpen()}
            onToggle={() => drivesOpen.update((v) => !v)}
          />
          <If when={drivesOpen()}>
            <View class="gap-1 pt-0.5">
              <Each of={drives()} key={(d) => d.path}>
                {(drive) => {
                  const isSelected = () => normalize(currentPath()) === normalize(drive().path);
                  const usedRatio = () => {
                    const total = drive().totalBytes;
                    const free = drive().freeBytes;
                    if (!total || total <= 0) return 0;
                    return Math.max(0, Math.min(1, (total - free) / total));
                  };
                  return (
                    <BaseButton
                      selected={isSelected()}
                      accessibilityLabel={drive().label}
                      onPress={() => navigate(drive().path)}
                      class={`gap-1.5 rounded-(--radius) px-2.5 py-2 hover:bg-sidebar-accent active:bg-accent selected:bg-accent focus-visible:outline-2 focus-visible:outline-sidebar-ring ${MOTION_CLASSES.hoverWash}`}
                    >
                      <View class="flex-row items-center gap-2.5">
                        <Icon
                          name="hard-drive"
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
                          {drive().label}
                        </Text>
                      </View>
                      <If when={drive().totalBytes > 0}>
                        <View class="gap-1 ps-6">
                          <ProgressBar value={usedRatio()} />
                          <Text class="text-xs text-muted-foreground tabular-nums">
                            {formatBytes(drive().freeBytes)} free of {formatBytes(drive().totalBytes)}
                          </Text>
                        </View>
                      </If>
                    </BaseButton>
                  );
                }}
              </Each>
            </View>
          </If>
        </View>

        {/* Folder Tree */}
        <View class="gap-0.5">
          <SectionHeader
            title="Folders"
            expanded={treeOpen()}
            onToggle={() => treeOpen.update((v) => !v)}
          />
          <If when={treeOpen()}>
            <Tree
              items={treeItems()}
              expanded={expandedIds()}
              selected={currentPath()}
              reveal
              accessibilityLabel="Folder tree"
              onExpandedChange={({ expanded }) => expandedIds.set(expanded)}
              onExpand={({ id }) => void loadChildren(id)}
              onSelectedChange={({ selected }) => {
                if (!selected.endsWith(LOADING_SUFFIX)) {
                  navigate(selected);
                }
              }}
              class="h-60 pt-0.5"
              listClass="gap-0.5"
              itemClass={`group h-7 flex-row items-center rounded-(--radius) px-1.5 hover:bg-sidebar-accent active:bg-accent selected:bg-accent focus-visible:outline-2 focus-visible:outline-sidebar-ring disabled:opacity-60 ${MOTION_CLASSES.hoverWash}`}
              renderItem={(entry) => (
                <View
                  class="flex-1 min-w-0 flex-row items-center gap-1.5"
                  style={{ paddingLeft: entry.depth * 14 }}
                >
                  <View class="w-3.5 items-center justify-center">
                    <If when={entry.folder}>
                      <View class="transition-transform duration-150 group-aria-expanded:rotate-90">
                        <Icon name="chevron-right" size={12} tone="muted" />
                      </View>
                    </If>
                  </View>
                  <If when={!entry.disabled}>
                    <Icon
                      name={entry.depth === 0 && entry.label !== "Home" ? "hard-drive" : "folder"}
                      size={14}
                      tone={entry.depth === 0 && entry.label !== "Home" ? "muted" : "folder"}
                    />
                  </If>
                  <Text
                    class={`flex-1 truncate text-xs ${
                      entry.disabled ? "text-muted-foreground" : "text-sidebar-foreground"
                    }`}
                  >
                    {entry.label}
                  </Text>
                </View>
              )}
            />
          </If>
        </View>
      </Scroll>
    </View>
  );
}
