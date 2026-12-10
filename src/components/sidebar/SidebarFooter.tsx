// Bottom Settings footer aligned with StatusBar (h-8) and quiet update status pill.
import { View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { t } from "../../i18n";
import {
  applyUpdateNow,
  availableUpdate,
  currentPath,
  downloadAvailableUpdate,
  isSettingsView,
  openSettings,
  openUpdateDownloadPage,
  updateProgressPercent,
  updateStatus,
} from "../../store";
import { requestSettingsSection } from "../settings/settingsShared";
import { Icon, MOTION_CLASSES, Text, TooltipBubble } from "../../ui";

export function SidebarFooter() {
  return (
    <View class="h-8 flex-row items-center border-t border-border">
      <BaseButton
        selected={isSettingsView(currentPath())}
        accessibilityLabel={t("common.settings")}
        onPress={openSettings}
        class={`h-full flex-1 min-w-0 flex-row items-center gap-2 px-4 focus-visible:outline-2 focus-visible:outline-ring ${
          isSettingsView(currentPath())
            ? "bg-accent"
            : "hover:bg-sidebar-accent active:bg-accent"
        } ${MOTION_CLASSES.hoverWash}`}
      >
        <Icon
          name="settings"
          size={14}
          tone={isSettingsView(currentPath()) ? "primary" : "muted"}
        />
        <Text
          class={`truncate text-[13px] ${
            isSettingsView(currentPath())
              ? "font-semibold text-foreground"
              : "text-muted-foreground"
          }`}
        >
          {t("common.settings")}
        </Text>
      </BaseButton>

      <If when={updateStatus() === "available"}>
        <View class="h-full shrink-0 flex-row items-center px-1.5">
          <BaseButton
            testID="sidebar-update-btn"
            accessibilityLabel={t("sidebar.updateAvailableA11y", {
              version: availableUpdate()?.version ?? "",
            })}
            tooltip={
              <TooltipBubble
                placement="top"
                label={t("sidebar.updateAvailableTooltip", {
                  version: availableUpdate()?.version ?? "",
                })}
              />
            }
            onPress={() => {
              const upd = availableUpdate();
              if (upd?.canInstall) {
                void downloadAvailableUpdate({ autoQueueOnQuit: true });
              } else {
                openUpdateDownloadPage();
              }
            }}
            class={`h-6 shrink-0 flex-row items-center gap-1 rounded-full border border-border bg-transparent px-2 hover:bg-sidebar-accent active:bg-accent focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.buttonPress}`}
          >
            <Icon name="cloud-download" size={12} tone="primary" />
            <Text class="text-xs font-medium text-muted-foreground">
              {t("sidebar.updateBtn")}
            </Text>
          </BaseButton>
        </View>
      </If>

      <If when={updateStatus() === "downloading"}>
        <View class="h-full shrink-0 flex-row items-center px-1.5">
          <BaseButton
            testID="sidebar-update-btn"
            accessibilityLabel={t("sidebar.updateDownloadingA11y", {
              version: availableUpdate()?.version ?? "",
            })}
            tooltip={
              <TooltipBubble
                placement="top"
                label={
                  updateProgressPercent() !== null
                    ? t("sidebar.updateDownloadingPctTooltip", {
                        version: availableUpdate()?.version ?? "",
                        pct: updateProgressPercent() ?? 0,
                      })
                    : t("sidebar.updateDownloadingTooltip", {
                        version: availableUpdate()?.version ?? "",
                      })
                }
              />
            }
            onPress={() => {
              requestSettingsSection("about");
              openSettings();
            }}
            class={`h-6 shrink-0 flex-row items-center gap-1 rounded-full bg-transparent px-1.5 hover:bg-sidebar-accent active:bg-accent focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.buttonPress}`}
          >
            <Icon
              name="loader-circle"
              size={12}
              tone="primary"
              class="animate-spin motion-reduce:animate-none"
            />
            <Text class="text-xs text-muted-foreground tabular-nums">
              {updateProgressPercent() !== null
                ? `${updateProgressPercent()}%`
                : t("sidebar.updateDownloadingShort")}
            </Text>
          </BaseButton>
        </View>
      </If>

      <If when={updateStatus() === "ready"}>
        <View class="h-full shrink-0 flex-row items-center px-1.5">
          <BaseButton
            testID="sidebar-update-btn"
            accessibilityLabel={t("sidebar.updateReadyA11y", {
              version: availableUpdate()?.version ?? "",
            })}
            tooltip={
              <TooltipBubble
                placement="top"
                label={t("sidebar.updateReadyTooltip", {
                  version: availableUpdate()?.version ?? "",
                })}
              />
            }
            onPress={() => void applyUpdateNow()}
            class={`h-6 shrink-0 flex-row items-center gap-1 rounded-full border border-primary/25 bg-primary/10 px-2 hover:bg-primary/20 active:bg-primary/30 focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.buttonPress}`}
          >
            <Icon name="arrow-up" size={12} tone="primary" />
            <Text class="text-xs font-medium text-primary">
              {t("sidebar.updateRestartBtn")}
            </Text>
          </BaseButton>
        </View>
      </If>
    </View>
  );
}
