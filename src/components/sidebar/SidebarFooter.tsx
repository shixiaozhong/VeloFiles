import { CompactButton } from "../../ui/Button";
import { compactPress, focusRing, navigationFeedback, navigationStyle, rowFeedback, rowShape } from "../../ui/chrome";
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
import { Icon, Text, TooltipBubble } from "../../ui";

export function SidebarFooter() {
  const selected = () => isSettingsView(currentPath());
  return (
    <View class="shrink-0 flex-row items-center pb-2 pt-1">
      <BaseButton
        testID="sidebar-settings"
        selected={selected()}
        accessibilityLabel={t("common.settings")}
        onPress={openSettings}
        hitSlop={{ left: 8, right: 8, top: 4, bottom: 4 }}
        style={navigationStyle(selected())}
        activeStyle={compactPress().activeStyle}
        focusVisibleStyle={focusRing()}
        class={`mx-2 h-8 flex-1 min-w-0 flex-row items-center gap-2.5 px-3 ${navigationFeedback(selected())}`}
      >
        <Icon
          name="settings"
          size={14}
          tone={selected() ? "primary" : "muted"}
        />
        <Text
          class={`truncate text-[13px] ${
            selected()
              ? "font-semibold text-foreground"
              : "text-muted-foreground"
          }`}
        >
          {t("common.settings")}
        </Text>
      </BaseButton>

      <If when={updateStatus() === "available"}>
        <View class="h-8 shrink-0 flex-row items-center px-1.5">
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
            style={{ ...rowShape(), ...compactPress().transition }}
            activeStyle={compactPress().activeStyle}
            focusVisibleStyle={focusRing()}
            class={`size-6 shrink-0 items-center justify-center bg-transparent ${rowFeedback()}`}
          >
            <Icon name="circle-arrow-down" size={14} tone="primary" />
          </BaseButton>
        </View>
      </If>

      <If when={updateStatus() === "downloading"}>
        <View class="h-8 shrink-0 flex-row items-center px-1.5">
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
            style={{ ...rowShape(), ...compactPress().transition }}
            activeStyle={compactPress().activeStyle}
            focusVisibleStyle={focusRing()}
            class={`h-6 shrink-0 flex-row items-center gap-1 bg-transparent px-1.5 ${rowFeedback()}`}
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
        <View class="h-8 shrink-0 flex-row items-center px-1.5">
          <CompactButton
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
            kind="action"
            class="h-6 shrink-0 flex-row items-center gap-1 border px-2"
          >
            <Icon name="arrow-up" size={12} tone="primary" />
            <Text class="text-xs font-medium text-primary">
              {t("sidebar.updateRestartBtn")}
            </Text>
          </CompactButton>
        </View>
      </If>
    </View>
  );
}
