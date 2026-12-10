// Linux (WSL) distributions section detected from HKCU Registry in the Sidebar.
import { cleanup, signal, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { t } from "../../i18n";
import {
  currentPath,
  isDropTargetHovered,
  isFavorite,
  navigate,
  openExplorerWindow,
  openInTerminal,
  openNewTab,
  registerDropTarget,
  toggleFavorite,
  unregisterDropTarget,
  wslDistros,
} from "../../store";
import {
  ContextMenu,
  Icon,
  MenuItem,
  MenuSeparator,
  MOTION_CLASSES,
  Separator,
  Text,
  TooltipBubble,
  TruncatedText,
} from "../../ui";
import { normalizeSidebarPath, SectionHeader } from "./sidebarShared";

export function SidebarWslSection() {
  const wslOpen = signal(true);

  return (
    <If when={wslDistros().length > 0}>
      <View class="pt-1.5">
        <Separator class="my-0 mb-1" />
        <View testID="sidebar-wsl-section" class="gap-0.5">
          <View class="flex-row items-center">
            <SectionHeader
              title={t("sidebar.wsl")}
              expanded={wslOpen()}
              onToggle={() => wslOpen.update((v) => !v)}
            />
          </View>
          <If when={wslOpen()}>
            <View class="gap-0.5 pt-0.5">
              <Each of={wslDistros()} key={(d) => d.name.toLowerCase()}>
                {(distro) => {
                  const active = () =>
                    normalizeSidebarPath(currentPath()) === normalizeSidebarPath(distro().path) ||
                    normalizeSidebarPath(currentPath()).startsWith(
                      `${normalizeSidebarPath(distro().path)}\\`,
                    );
                  const dropId = `sidebar-wsl:${distro().name.toLowerCase()}`;
                  cleanup(() => unregisterDropTarget(dropId));
                  const dropHovered = () => isDropTargetHovered(dropId);
                  const tooltipText = () =>
                    distro().isDefault
                      ? t("sidebar.wslDefaultTooltip", {
                          name: distro().name,
                          version: distro().version,
                        })
                      : t("sidebar.wslTooltip", {
                          name: distro().name,
                          version: distro().version,
                        });
                  return (
                    <ContextMenu
                      trigger={
                        <BaseButton
                          ref={(r) =>
                            registerDropTarget({
                              id: dropId,
                              kind: "sidebar",
                              priority: 20,
                              ref: r,
                              getDestPath: () => distro().path,
                              getLabel: () => distro().name,
                            })
                          }
                          selected={active()}
                          accessibilityLabel={distro().name}
                          testID={`sidebar-wsl-${distro().name}`}
                          onPress={() => navigate(distro().path)}
                          class={`h-7 flex-row items-center gap-2 rounded-(--radius) px-2 focus-visible:outline-none ${
                            dropHovered()
                              ? "bg-primary/20 outline-1 outline-primary"
                              : active()
                                ? "bg-accent"
                                : "hover:bg-sidebar-accent active:bg-accent"
                          } ${MOTION_CLASSES.hoverWash}`}
                        >
                          <Icon
                            name="terminal"
                            size={14}
                            tone={active() ? "primary" : "code"}
                          />
                          <TruncatedText
                            text={distro().name}
                            class={`flex-1 truncate text-xs ${
                              active()
                                ? "font-semibold text-foreground"
                                : "text-sidebar-foreground"
                            }`}
                          />
                          <Text class="shrink-0 text-xs text-muted-foreground tabular-nums">
                            {`WSL ${distro().version}`}
                          </Text>
                          <TooltipBubble label={tooltipText()} />
                        </BaseButton>
                      }
                    >
                      <MenuItem
                        label={t("common.open")}
                        icon="folder"
                        onSelect={() => navigate(distro().path)}
                      />
                      <MenuItem
                        label={t("common.openInNewTab")}
                        icon="plus"
                        onSelect={() => openNewTab(distro().path)}
                      />
                      <MenuItem
                        label={t("common.openInNewWindow")}
                        icon="app-window"
                        onSelect={() => openExplorerWindow({ initialPath: distro().path })}
                      />
                      <MenuItem
                        label={t("sidebar.openInTerminal")}
                        icon="terminal"
                        onSelect={() => openInTerminal(distro().path)}
                      />
                      <MenuSeparator />
                      <MenuItem
                        label={
                          isFavorite(distro().path)
                            ? t("commandBar.unpinFromFavorites")
                            : t("commandBar.pinToFavorites")
                        }
                        icon={isFavorite(distro().path) ? "pin-off" : "pin"}
                        onSelect={() => toggleFavorite(distro().path)}
                      />
                    </ContextMenu>
                  );
                }}
              </Each>
            </View>
          </If>
        </View>
      </View>
    </If>
  );
}
