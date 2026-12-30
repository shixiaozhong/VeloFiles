import { dropFeedback, focusRing, navigationStyle, rowFeedback } from "../../ui/chrome";
// Cloud Drives section (OneDrive, iCloud, Dropbox, Google Drive, Nutstore, etc.) in the Sidebar.
import { signal, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { t } from "../../i18n";
import {
  cloudDrives,
  currentPath,
  isFavorite,
  navigate,
  openNewTab,
  toggleFavorite,
} from "../../store";
import {
  Icon,
  MenuItem,
  Separator,
  TooltipBubble,
  TruncatedText,
} from "../../ui";
import { createFolderDropTarget } from "../fileDrag";
import { createExternalFolderTarget } from "../externalDrop";
import { cloudTone, normalizeSidebarPath, SectionHeader } from "./sidebarShared";
import { isMiddleAuxClick } from "../explorerMouseInteractions";
import { SidebarFolderContextMenu } from "./SidebarFolderContextMenu";

export function SidebarCloudSection() {
  const cloudOpen = signal(true);

  return (
    <If when={cloudDrives().length > 0}>
      <View testID="sidebar-cloud-section" class="gap-0.5">
        <View class="flex-row items-center">
          <SectionHeader
            title={t("sidebar.cloudDrives")}
            expanded={cloudOpen()}
            onToggle={() => cloudOpen.update((v) => !v)}
          />
        </View>
        <If when={cloudOpen()}>
          <View class="gap-0.5 pt-0.5">
            <Each of={cloudDrives()} key={(item) => item.path.toLowerCase()}>
              {(item) => {
                const active = () =>
                  normalizeSidebarPath(currentPath()) === normalizeSidebarPath(item().path);
                const dropId = `sidebar-cloud:${item().path.toLowerCase()}`;
                const drop = createFolderDropTarget(
                  dropId, () => item().path, () => item().label, "sidebar",
                );
                const external = createExternalFolderTarget(() => item().path, () => item().label);
                const isDropHovered = () => drop.hovered() || external.hovered();
                return (
                  <SidebarFolderContextMenu
                    path={() => item().path}
                    label={() => item().label}
                    trigger={(onContextMenu) => (
                      <View
                        canDrop={drop.canDrop}
                        onDragEnter={drop.enter}
                        onDragLeave={drop.leave}
                        onDrop={drop.drop}
                        onFileDragEnter={external.enter}
                        onFileDragOver={external.over}
                        onFileDragLeave={external.leave}
                        onFileDrop={external.drop}
                        onContextMenu={onContextMenu}
                        onAuxClick={(e) => {
                          if (isMiddleAuxClick(e)) openNewTab(item().path);
                        }}
                      >
                        <BaseButton
                          selected={active()}
                          accessibilityLabel={item().label}
                          testID={`sidebar-cloud-${item().provider}`}
                          onPress={() => navigate(item().path)}
                          style={navigationStyle()}
                          focusVisibleStyle={focusRing()}
                          class={`h-7 flex-row items-center gap-2 px-2 ${isDropHovered() ? `outline-1 outline-primary ${dropFeedback()}` : rowFeedback(active())}`}
                        >
                          <Icon
                            name="cloud"
                            size={14}
                            tone={active() ? "primary" : cloudTone(item().provider)}
                          />
                          <TruncatedText
                            text={item().label}
                            class={`flex-1 truncate ${
                              active()
                                ? "font-semibold text-foreground"
                                : "text-sidebar-foreground"
                            }`}
                          />
                          <TooltipBubble label={item().path} />
                        </BaseButton>
                      </View>
                    )}
                    extraItems={
                      <MenuItem
                        label={
                          isFavorite(item().path)
                            ? t("commandBar.unpinFromFavorites")
                            : t("commandBar.pinToFavorites")
                        }
                        icon={isFavorite(item().path) ? "pin-off" : "pin"}
                        onSelect={() => toggleFavorite(item().path)}
                      />
                    }
                  />
                );
              }}
            </Each>
          </View>
        </If>
      </View>
      <Separator class="my-0" />
    </If>
  );
}
