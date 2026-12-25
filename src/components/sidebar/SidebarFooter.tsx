import { compactPress, focusRing, navigationStyle, rowFeedback, rowShape } from "../../ui/chrome";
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
        style={navigationStyle()}
        activeStyle={compactPress().activeStyle}
        focusVisibleStyle={focusRing()}
        class={`mx-2 h-8 flex-1 min-w-0 flex-row items-center gap-2.5 px-3 ${rowFeedback(selected())}`}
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

      <If when={updateIcon() !== null}>
        <View class="h-8 shrink-0 flex-row items-center px-1.5">
          <BaseButton
            testID="sidebar-update-btn"
            accessibilityLabel={updateLabel()}
            tooltip={<TooltipBubble placement="top" label={updateTooltip()} />}
            onPress={handleUpdatePress}
            style={{ ...rowShape(), ...compactPress().transition }}
            activeStyle={compactPress().activeStyle}
            focusVisibleStyle={focusRing()}
            class={`size-6 shrink-0 items-center justify-center bg-transparent ${rowFeedback()}`}
          >
            <Icon
              name={updateIcon()!}
              size={14}
              tone="primary"
              class={updateStatus() === "downloading" ? "animate-spin motion-reduce:animate-none" : ""}
            />
          </BaseButton>
        </View>
      </If>
    </View>
  );
}

function updateIcon() {
  switch (updateStatus()) {
    case "available": return "circle-arrow-down";
    case "downloading": return "loader-circle";
    case "ready": return "refresh-cw";
    default: return null;
  }
}

function updateLabel() {
  const version = availableUpdate()?.version ?? "";
  switch (updateStatus()) {
    case "ready":
      return t("sidebar.updateReadyA11y", { version });
    case "downloading":
      return t("sidebar.updateDownloadingA11y", { version });
    default:
      return t("sidebar.updateAvailableA11y", { version });
  }
}

function updateTooltip() {
  const version = availableUpdate()?.version ?? "";
  switch (updateStatus()) {
    case "ready":
      return t("sidebar.updateReadyTooltip", { version });
    case "downloading": {
      const pct = updateProgressPercent();
      return pct === null
        ? t("sidebar.updateDownloadingTooltip", { version })
        : t("sidebar.updateDownloadingPctTooltip", { version, pct });
    }
    default:
      return t("sidebar.updateAvailableTooltip", { version });
  }
}

function handleUpdatePress() {
  switch (updateStatus()) {
    case "available":
      if (availableUpdate()?.canInstall) {
        void downloadAvailableUpdate({ autoQueueOnQuit: true });
      } else {
        openUpdateDownloadPage();
      }
      break;
    case "downloading":
      requestSettingsSection("about");
      openSettings();
      break;
    case "ready":
      void applyUpdateNow();
      break;
  }
}
