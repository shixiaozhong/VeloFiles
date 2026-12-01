import { Scroll, signal, Text, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { formatBytes, quickAccessIcon } from "../format";
import { currentPath, drives, navigate, quickAccessItems } from "../store";
import { Icon, MOTION_CLASSES, ProgressBar } from "../ui";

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

  const normalize = (p: string) => p.replace(/[\\/]+$/, "").toLowerCase();

  return (
    <Scroll class="flex-1 bg-sidebar" contentClass="p-2 gap-3">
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
    </Scroll>
  );
}
