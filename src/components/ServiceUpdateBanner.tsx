// Non-blocking main-window banner prompting users when the bundled VeloFilesIndexService.exe is newer than the installed service.
import { View } from "nsh";
import { t } from "../i18n";
import {
  dismissServiceUpdateBanner,
  indexStatus,
  installIndexService,
  quickSearchEnabled,
  serviceUpdateDismissed,
  serviceUpdating,
} from "../store";
import { Button, Icon, Text } from "../ui";

export function ServiceUpdateBanner() {
  const shouldShow = () =>
    quickSearchEnabled() &&
    indexStatus().serviceInstalled &&
    indexStatus().serviceUpdateAvailable &&
    !serviceUpdateDismissed();

  return (
    <If when={shouldShow()}>
      <View
        testID="service-update-banner"
        accessibilityLabel={t("launcher.updateServiceBannerA11y")}
        class="flex-row items-center gap-3 border-t border-primary/25 bg-accent/60 px-3 py-1.5"
      >
        <Icon name="shield" size={14} tone="primary" />
        <Text class="flex-1 truncate text-xs font-medium text-foreground">
          {t("launcher.updateServiceHint")}
        </Text>
        <View class="shrink-0 flex-row items-center gap-1.5">
          <Button
            label={
              serviceUpdating()
                ? t("launcher.updatingServiceBtn")
                : t("launcher.updateServiceNow")
            }
            icon="download"
            variant="primary"
            size="xs"
            disabled={serviceUpdating()}
            testID="service-update-banner-action"
            onPress={installIndexService}
          />
          <Button
            label={t("launcher.updateServiceLater")}
            variant="ghost"
            size="xs"
            disabled={serviceUpdating()}
            testID="service-update-banner-dismiss"
            onPress={dismissServiceUpdateBanner}
          />
        </View>
      </View>
    </If>
  );
}
